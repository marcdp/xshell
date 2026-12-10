import {identityRemovalOptions, checkIdentityName, hasOnlyIdentityFields, identityMetadata, validIdentityId, validRevision, MANUAL_PROVIDER} from "./metadata.js";
import IdentitiesRegistry, {IDENTITIES_CHANGED, identityChangeChannelName} from "./registry.js";
import {activeProfileId} from "../profiles/startup.js";
import {indexedDBName} from "../../utils/storage-names.js";
import {removeIndependentIdentity} from "../vault/vault.js";
import {identityResources} from "./resources.js";
import IdentityGeneration from "./generation.js";
import {identityProviders, optionsSchema} from "./providers.js";
import {identityProvisioningName, withIdentityLifecycle} from "../../utils/identity.js";
import {isSlug} from "../../utils/slugs.js";

const changed = IDENTITIES_CHANGED;
const actions = ["created", "updated", "removed"];
const contexts = new WeakMap();
const managementPermits = new WeakMap();

export function identityManagementScope(permit, database, id) {
    // Only the Identities orchestrator mints authority. The Vault proxy authenticates this object before crossing the worker boundary.
    const scope = managementPermits.get(permit);
    if (!scope || scope.database !== database || scope.id !== id) throw new Error("Identity Provider management is required.");
    scope.signal.throwIfAborted();
    return {id:scope.id, provider:scope.provider, pending:scope.pending};
}

export function identityReplacementContext(service) {
    // Internal maintenance accepts a real Service's immutable scope, not caller-selected database names.
    const context = contexts.get(service);
    if (!context) throw new TypeError("Identity replacement requires an admitted Identities Service.");
    return context;
}

function identityId(id) {
    if (!validIdentityId(id)) throw new TypeError("Invalid Identity UUID.");
    return id;
}

function expectedRevision(value) {
    if (value === undefined) return undefined;
    if (!hasOnlyIdentityFields(value, ["expectedRevision"]) ||
        !Object.hasOwn(value, "expectedRevision")) {
        throw new TypeError("Invalid Identity preconditions. Supply expectedRevision.");
    }
    const revision = value.expectedRevision;
    if (!validRevision(revision)) throw new TypeError("Identity expectedRevision must be a positive safe integer.");
    return revision;
}

async function runWorkflow(signal, operation, failure) {
    // Drop provider exceptions at the boundary and retire the scope even if provider code is slow to cancel.
    const stopped = Promise.withResolvers();
    const abort = () => stopped.reject(signal.reason);
    signal.throwIfAborted();
    signal.addEventListener("abort", abort, {once:true});
    try { return await Promise.race([operation(), stopped.promise]); }
    catch {
        signal.throwIfAborted();
        throw new Error(failure);
    } finally { signal.removeEventListener("abort", abort); }
}

// class
export default class Identities {
    // options schema
    static optionsSchema = optionsSchema;

    // fields
    #registry;
    #name;
    #bus;
    #channel;
    #services;
    #generation;
    #providers;
    #lifetime = new AbortController();
    #writes = 0;

    // ctor
    constructor(dependencies, options = {}) {
        // Capture the admitted storage scope once and defer Vault resolution until restricted removal.
        const {bus, config, services} = dependencies;
        const basePath = config.app.basePath ?? "", profileId = activeProfileId(services);
        this.#name = indexedDBName("identities", basePath, profileId);
        this.#bus = bus;
        this.#services = services;
        this.#providers = identityProviders(options, dependencies);
        this.#generation = new IdentityGeneration(this.#name);
        const {signal} = this.#generation;
        this.#registry = new IdentitiesRegistry(this.#name, signal, this.#generation.invalidate);
        contexts.set(this, Object.freeze({basePath, profileId, generationSignal:signal, lifetime:this.#lifetime.signal,
            admit:() => this.#generation.admit()}));
        globalThis.addEventListener?.("pagehide", () => this.dispose(), {signal:this.#lifetime.signal});
        signal.addEventListener("abort", () => { if (!this.#writes) this.#channel?.close(); }, {once:true});

        // Broadcasts are refresh hints and carry only the fields accepted by the local event contract.
        if (typeof globalThis.BroadcastChannel === "function") try {
            this.#channel = new BroadcastChannel(identityChangeChannelName(this.#name));
            this.#channel.onmessage = ({data}) => {
                if (!signal.aborted && validIdentityId(data?.id) && actions.includes(data.action)) {
                    this.#bus.emit(changed, {id:data.id, action:data.action});
                }
            };
        } catch { /* IndexedDB remains authoritative if notifications cannot be opened. */ }
    }

    // props
    get generationSignal() { return this.#generation.signal; }

    // methods
    async ready() {
        // Establish runtime admission without opening IndexedDB or resolving Vault.
        await this.#generation.admit();
    }

    dispose() {
        // A BFCache restore never reactivates this Service. Cancel unsubmitted maintenance as well.
        this.#generation.invalidate();
        this.#lifetime.abort(this.#generation.signal.reason);
    }

    async create(options) {
        // Keep programmatic manual creation on the same workflow as Preferences.
        return this.createWithProvider(MANUAL_PROVIDER, {metadata:identityMetadata(options, true)});
    }

    async listProviders() {
        // Unavailable implementations cannot participate in selection, or obscure existing local identities.
        const registrations = [...this.#providers.values()];
        const results = await Promise.allSettled(registrations.map(item => item.load()));
        this.generationSignal.throwIfAborted();
        return registrations.flatMap((item, index) => results[index].status === "fulfilled" ? [{...item.metadata}] : []);
    }

    async createWithProvider(provider, input) {
        const instance = await this.#provider(provider);
        await this.ready();
        const lifetime = new AbortController();
        const signal = AbortSignal.any([this.generationSignal, lifetime.signal]);
        const plans = new WeakMap();
        const context = Object.freeze({signal, input, stage(metadata, provision) {
            // Validate and detach metadata before any storage or confidential work begins.
            signal.throwIfAborted();
            if (provision !== undefined && typeof provision !== "function") throw new TypeError("Identity provisioning requires a function.");
            const plan = Object.freeze({});
            plans.set(plan, {fields:identityMetadata(metadata, true), provision});
            return plan;
        }});
        let plan;
        try { plan = await runWorkflow(signal, () => instance.create(context), "The Identity Provider could not complete creation."); }
        finally { lifetime.abort(); }
        this.generationSignal.throwIfAborted();
        if (plan === undefined || plan === null) return;
        const staged = plans.get(plan);
        if (!staged) throw new TypeError("The Identity Provider must return its staged creation plan.");
        const id = identityId(crypto.randomUUID()), now = new Date().toISOString();
        const record = {id, ...staged.fields, provider, createdAt:now, modifiedAt:now, lastUsedAt:null, revision:1};
        if (staged.provision) await this.#provision(record, staged.provision);
        else await this.#write(id, "created", async () => {
            await this.#registry.insert(record);
            return {changed:true};
        });
        return this.#handle(id);
    }

    async manage(id, input, {provider, signal:callerSignal} = {}) {
        // Resolve the authoritative provider before issuing a permit bound to this exact record.
        const lifetime = new AbortController();
        const signal = AbortSignal.any([this.generationSignal, lifetime.signal, ...(callerSignal === undefined ? [] : [callerSignal])]);
        signal.throwIfAborted();
        const info = await this.getInfo(id);
        signal.throwIfAborted();
        if (!info) throw Object.assign(new Error("Identity not found."), {code:"identity-not-found"});
        if (provider !== undefined && provider !== info.provider) {
            throw new Error(`The Identity belongs to provider '${info.provider}'.`);
        }
        const instance = await this.#provider(info.provider);
        signal.throwIfAborted();
        const identity = this.#managedHandle(info, signal);
        try {
            const result = await runWorkflow(signal, () => instance.manage(identity, Object.freeze({signal, input})), "The Identity Provider could not complete management.");
            signal.throwIfAborted();
            return result;
        } finally { lifetime.abort(); }
    }

    async get(id) {
        const info = await this.getInfo(id);
        this.#generation.signal.throwIfAborted();
        return info ? this.#handle(id) : undefined;
    }

    async getByName(name) {
        // Resolve via the registry, then bind the handle to the UUID in this generation.
        checkIdentityName(name);
        const info = await this.#run(() => this.#registry.getByName(name));
        this.#generation.signal.throwIfAborted();
        return info ? this.#handle(info.id) : undefined;
    }

    async getInfo(id) {
        identityId(id);
        const info = await this.#run(() => this.#registry.get(id));
        this.#generation.signal.throwIfAborted();
        return info;
    }

    async list() {
        // Order the inventory by its unique programmatic names.
        const records = await this.#run(() => this.#registry.list());
        this.#generation.signal.throwIfAborted();
        return records.sort((left, right) => left.name.localeCompare(right.name));
    }

    async has(id) {
        const info = await this.getInfo(id);
        this.#generation.signal.throwIfAborted();
        return info !== undefined;
    }

    async remove(id, options) {
        identityId(id);
        const removal = identityRemovalOptions(options);
        const {signal} = this.#generation;
        await this.#generation.admit();
        signal.throwIfAborted();
        // The worker owns admission, both database checks, and the post-commit notification.
        const info = await removeIndependentIdentity(this.#services?.resolve?.("vault"), this.#name, id, removal, signal);
        // Remote cleanup receives the removed snapshot and cannot delay or undo the local commit.
        if (info) void this.#providers.get(info.provider)?.load().then(instance =>
            instance.remove?.(info, Object.freeze({signal}))).catch(() => {});
    }

    // methods private
    async #provider(id) {
        if (!isSlug(id)) throw new TypeError("Invalid Identity Provider identifier.");
        const registration = this.#providers.get(id);
        if (!registration) throw Object.assign(new Error(`Identity Provider '${id}' is unavailable.`), {code:"identity-provider-unavailable"});
        return registration.load();
    }

    async #run(operation) {
        return this.#generation.run(async () => {
            await this.#registry.prepare();
            return operation();
        });
    }

    async #provision(record, provision) {
        const {id, provider} = record;
        const generation = this.generationSignal;
        const lock = identityProvisioningName(this.#name, id);
        await navigator.locks.request(lock, {signal:generation}, async () => {
            // A pending record is never exposed to ordinary reads or resource consumption.
            await this.#run(() => this.#registry.insert(record, true));
            const lifetime = new AbortController(), signal = AbortSignal.any([generation, lifetime.signal]);
            const work = [];
            let session;
            const track = operation => {
                work.push(operation.then(() => undefined, error => ({error})));
                return operation;
            };
            const observe = vault => {
                session ??= vault.sessionSignal;
                session.throwIfAborted();
            };
            try {
                const handle = this.#managedHandle(record, signal, {track, observe, check:() => session?.throwIfAborted(), pending:true});
                await runWorkflow(signal, () => provision(handle, Object.freeze({signal})), "The Identity Provider could not provision resources.");
                // Seal the resource scope, then verify every admitted operation and the original Vault session.
                lifetime.abort();
                const results = await Promise.all(work);
                const failure = results.find(Boolean);
                if (failure) throw new Error("The Identity Provider could not provision resources.");
                await this.#write(id, "created", async () => {
                    await withIdentityLifecycle(this.#name, "exclusive", generation, () =>
                        this.#registry.publish(id, provider, generation, () => session?.throwIfAborted()));
                    return {changed:true};
                });
            } catch (error) {
                lifetime.abort();
                await Promise.all(work);
                // If Vault is unavailable, the next unlock retries the cascade while the record remains hidden.
                try { await removeIndependentIdentity(this.#services?.resolve?.("vault"), this.#name, id, {cascade:true}, generation, true); }
                catch { /* The durable pending record reserves ownership for recovery. */ }
                throw error;
            }
        });
    }

    #managedHandle(info, signal, provisioning) {
        const {id, provider} = info, pending = provisioning?.pending ?? false;
        const permit = {};
        managementPermits.set(permit, {database:this.#name, id, provider, pending, signal});
        const handle = this.#handle(id, signal, permit, provisioning);
        if (pending) return Object.freeze({...handle, getInfo:async () => { signal.throwIfAborted(); return structuredClone(info); }});
        return Object.freeze({...handle, update:async (options, preconditions) => {
            const fields = identityMetadata(options, false), revision = expectedRevision(preconditions);
            signal.throwIfAborted();
            return this.#write(id, "updated", () => withIdentityLifecycle(this.#name, "shared", signal,
                () => this.#registry.update(id, fields, revision, provider, signal)));
        }});
    }

    #handle(id, signal = this.#generation.signal, permit, provisioning) {
        // Each handle retains its original Service and reads live metadata within that generation.
        return Object.freeze({id, getInfo:async () => {
            signal.throwIfAborted();
            const info = await this.getInfo(id);
            signal.throwIfAborted();
            return info;
        }, ...identityResources(() => this.#services?.resolve?.("vault"), this.#name, id, signal, permit, provisioning)});
    }

    async #write(id, action, operation) {
        // Publish externally after commit even if the initiating runtime was disposed during the write.
        const {signal} = this.#generation;
        signal.throwIfAborted();
        this.#writes++;
        try {
            const result = await this.#run(operation);
            if (result.changed) {
                const detail = {id, action};
                try { this.#channel?.postMessage(detail); } catch { /* Notification failure cannot undo the commit. */ }
                if (!signal.aborted) this.#bus.emit(changed, detail);
            }
            return result.info;
        } finally {
            this.#writes--;
            if (signal.aborted && !this.#writes) this.#channel?.close();
        }
    }
}
