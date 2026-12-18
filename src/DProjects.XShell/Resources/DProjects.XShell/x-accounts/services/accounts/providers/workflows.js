import {hasOnlyAccountFields} from "../metadata.js";
import {accountsError} from "../protocol.js";
import {checkAccountId, createAccount, pendingAccounts, publishAccount, readAccounts, removeAccount, requireAccount, updateAccount} from "../registry.js";
import {makeAccountHandle} from "../resources/handle.js";
import {ACCOUNT_STORE} from "../storage.js";
import {connectionOperation} from "../connections/operation.js";
import {readBody} from "../connections/transport.js";

function untilCanceled(promise, signal) {
    // Release the workflow even if a Provider ignores its cancellation signal.
    if (signal.aborted) {
        void promise.catch(() => {});
        throw signal.reason;
    }
    const {promise:canceled, reject} = Promise.withResolvers();
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, {once:true});
    return Promise.race([promise, canceled]).finally(() => signal.removeEventListener("abort", abort));
}

// class
export default class AccountWorkflows {
    // fields
    #storage;
    #vault;
    #providers;
    #resource;
    #notify;
    #generation;
    #resourceEvent;
    #track;
    #live = new Set();

    // ctor
    constructor(storage, vault, providers, resource, notify, generation, resourceEvent, track) {
        this.#storage = storage;
        this.#vault = vault;
        this.#providers = providers;
        this.#resource = resource;
        this.#notify = notify;
        this.#generation = generation;
        this.#resourceEvent = resourceEvent;
        this.#track = track;
    }

    // methods
    async create(provider, input, signal, unlock) {
        // The workflow starts with the originating port, generation and current Vault session.
        if (provider !== "manual") await this.recover(signal);
        const run = this.#workflow(provider, signal, unlock);
        this.#live.add(run);
        try {
            const result = await this.#invoke(provider, "create", [Object.freeze({input, providerId:provider, signal:run.signal})], run);
            run.check();
            if (result === undefined || result === null) return;
            if (!hasOnlyAccountFields(result, ["metadata", "provision"]) ||
                (result.provision !== undefined && typeof result.provision !== "function")) throw new TypeError("Invalid Account Provider creation result.");
            run.pending = Boolean(result.provision);
            const created = await createAccount(this.#storage, run.signal, provider, result.metadata, run);
            if (!run.pending) return this.#result(created);

            // A hidden reservation stays live until all admitted resource operations settle.
            try {
                await untilCanceled(Promise.resolve().then(() => result.provision(this.#handle(run), Object.freeze({signal:run.signal}))), run.signal);
                await run.finish();
                const published = this.#result(await publishAccount(this.#storage, run.signal, run));
                for (const detail of run.changes) this.#resourceEvent(detail);
                return published;
            } catch (error) {
                run.revoke();
                await run.settle();
                try { await this.#discard(run.id, this.#generation.signal); }
                catch { /* Leave the name reserved until the next safe recovery. */ }
                if (signal.aborted) throw signal.reason;
                throw accountsError("account-provisioning-failed", "Account provisioning failed.");
            }
        } finally {
            run.revoke();
            this.#live.delete(run);
        }
    }

    async manage(id, input, expected, signal, unlock) {
        // Resolve the authoritative Provider from the admitted Account record.
        const context = this.#vault.workflowContext(signal);
        const account = await readAccounts(this.#storage, context.signal, "id", checkAccountId(id));
        if (!account) throw accountsError("account-not-found", "Account not found.");
        if (expected !== undefined && expected !== account.provider) throw accountsError("account-provider-mismatch", "The Account belongs to a different Provider.");
        this.#check(context);
        const run = this.#workflow(account.provider, signal, unlock);
        run.id = id;
        try {
            const result = await this.#invoke(run.provider, "manage", [this.#handle(run),
                Object.freeze({input, providerId:run.provider, signal:run.signal})], run);
            await run.finish();
            return structuredClone(result);
        } finally {
            run.revoke();
            await run.settle();
        }
    }

    async recover(signal) {
        // This worker holds the sole writer lease. Skip reservations still owned by its live workflows.
        const status = await this.#vault.ready(signal);
        if (status === "locked") return;
        for (const id of await pendingAccounts(this.#storage, signal)) {
            if (![...this.#live].some(run => run.id === id)) await this.#discard(id, signal);
        }
    }

    async remove(id, options, signal) {
        // Removal never prompts. A session, when required, guards the native cascade transaction.
        await this.#vault.ready(signal);
        const context = this.#vault.workflowContext(signal);
        if (context.status === "locked") throw accountsError("account-removal-locked", "Vault is locked.");
        const result = await removeAccount(this.#storage, context.signal, id, options, () => this.#check(context), this.#track);
        this.#result(result);
        for (const collection of result.removed) this.#resourceEvent({kind:collection.slice(0, -1), action:"removed", accountId:id});
    }

    // methods private
    #workflow(provider, source, unlock) {
        // Only this closure can admit new operations or construct management handles.
        const retired = new AbortController();
        const signal = AbortSignal.any([source, retired.signal]);
        const active = new Set();
        let context = this.#vault.workflowContext(signal);
        let accepting = true, failure, authenticating;
        const check = () => this.#check(context);
        const revoke = () => { accepting = false; retired.abort(); };
        const watch = () => context.signal.addEventListener("abort", () => {
            if (!authenticating || context.status === "unlocked") revoke();
        }, {once:true});
        watch();
        const settle = () => Promise.all(active);
        return {provider, pending:false, signal, check, settle, changes:[], track:this.#track,
            authenticate: async (interactive, caller) => {
                // Upgrade an initially locked workflow once. An already authenticated workflow never switches epochs.
                caller?.throwIfAborted();
                if (context.status === "unlocked") { check(); return context; }
                if (interactive === false) throw accountsError("authentication-required", "Vault is locked.");
                if (!authenticating) {
                    check();
                    const prior = context;
                    authenticating = unlock(signal).then(() => {
                        signal.throwIfAborted();
                        const admitted = this.#vault.workflowContext(signal);
                        if (admitted.status !== "unlocked" || admitted.instance !== prior.instance || admitted.epoch !== prior.epoch + 1) {
                            throw accountsError("stale-session", "The Vault session changed during Account authentication.");
                        }
                        context = admitted;
                        watch();
                        return context;
                    });
                    void authenticating.catch(() => { if (prior.signal.aborted) revoke(); });
                }
                return caller ? untilCanceled(authenticating, caller) : authenticating;
            },
            run(operation, required = true) {
                if (!accepting || signal.aborted) return Promise.reject(accountsError("account-management-required", "Account Provider workflow has ended."));
                const result = Promise.resolve().then(operation);
                const tracked = result.catch(error => { if (required) failure ??= error; });
                active.add(tracked);
                void tracked.then(() => active.delete(tracked));
                return result;
            },
            async finish() {
                accepting = false;
                await settle();
                check();
                if (failure) throw failure;
            },
            revoke
        };
    }

    #handle(run) {
        const {id} = run;
        return makeAccountHandle(id, () => run.run(() => this.#storage.read((transaction, observe, result) => {
            observe(transaction.objectStore(ACCOUNT_STORE).get(id), record => result(requireAccount(record, undefined, run)));
        }, run.signal)), (method, args, signal, interactive, handoff) => run.run(async () => {
            const admitted = await run.authenticate(interactive, signal);
            const request = {...admitted, signal:signal ? AbortSignal.any([admitted.signal, signal]) : admitted.signal};
            if (method !== "connections.fetch" && method !== "connections.test") return this.#resource(id, method, args, request, run);
            const network = connectionOperation(request);
            if (handoff) network.body = () => readBody(handoff().body);
            if (handoff) network.signal.addEventListener("abort", network.finish, {once:true});
            try { return await this.#resource(id, method, args, network, run); }
            finally { if (!handoff) network.finish(); }
        }), {
            management:true, pending:run.pending,
            update:(options, preconditions, behavior) => {
                // Require a Provider opt-in. The manual Provider forwards arguments from the document.
                const bestEffort = run.provider !== "manual" && hasOnlyAccountFields(behavior, ["bestEffort"]) &&
                    Object.hasOwn(behavior, "bestEffort") && behavior.bestEffort === true;
                return run.run(async () => {
                    if (behavior !== undefined && !bestEffort) throw new TypeError("Invalid Account metadata update behavior.");
                    return this.#result(await updateAccount(this.#storage, run.signal, run, options, preconditions));
                }, !bestEffort);
            }
        });
    }

    #check(context) {
        context.signal.throwIfAborted();
        if (context.epoch !== this.#vault.snapshot.epoch || context.instance !== this.#vault.snapshot.instance) {
            throw accountsError("stale-session", "The Vault session changed during the Account workflow.");
        }
        if (context.status === "unlocked") this.#vault.assertSession(context);
    }

    async #invoke(id, method, args, run) {
        const load = this.#providers.get(id);
        if (!load) throw accountsError("account-provider-unavailable", "Account Provider is unavailable.");
        const provider = await untilCanceled(Promise.resolve().then(load), run.signal);
        try {
            return await untilCanceled(Promise.resolve().then(() => { run.check(); return provider[method](...args); }), run.signal);
        } catch (error) {
            if (id === "manual" || run.signal.aborted) throw error;
            throw accountsError("account-provider-failed", "Account Provider workflow failed.");
        }
    }

    async #discard(id, signal) {
        await this.#vault.ready(signal);
        const context = this.#vault.workflowContext(signal);
        if (context.status === "locked" || context.status === "unknown") return;
        await removeAccount(this.#storage, context.signal, id, {cascade:true}, () => this.#check(context), this.#track, true);
    }

    #result({account, change}) {
        if (change) this.#notify(change);
        return account;
    }
}
