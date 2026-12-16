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
const provisionFailure = "The Identity Provider could not provision resources.";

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

async function runWorkflow(parentSignal, operation, failure) {
    // Keep cancellation and scope retirement together for every provider call.
    const lifetime = new AbortController();
    const signal = AbortSignal.any([parentSignal, lifetime.signal]);
    const stopped = Promise.withResolvers();
    const abort = () => stopped.reject(signal.reason);
    signal.throwIfAborted();
    signal.addEventListener("abort", abort, {once:true});
    try {
        const result = await Promise.race([stopped.promise, Promise.resolve().then(() => {
            signal.throwIfAborted();
            return operation(signal);
        })]);
        signal.throwIfAborted();
        return result;
    } catch {
        // Provider exceptions may contain credentials. Expose only cancellation or the workflow failure.
        signal.throwIfAborted();
        throw new Error(failure);
    } finally {
        signal.removeEventListener("abort", abort);
        lifetime.abort();
    }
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
        // Creation returns a local draft. Validate it before admitting any storage writes.
        const instance = await this.#provider(provider);
        await this.ready();
        const draft = await runWorkflow(this.generationSignal, signal => instance.create(Object.freeze({signal, input, providerId:provider})),
            "The Identity Provider could not complete creation.");
        this.generationSignal.throwIfAborted();
        if (draft === undefined || draft === null) return;
        if (!hasOnlyIdentityFields(draft, ["metadata", "provision"]) || !Object.hasOwn(draft, "metadata") ||
            (draft.provision !== undefined && typeof draft.provision !== "function")) {
            throw new TypeError("The Identity Provider must return metadata and may supply a provisioning function.");
        }
        const fields = identityMetadata(draft.metadata, true), {provision} = draft;
        const id = identityId(crypto.randomUUID()), now = new Date().toISOString();
        const record = {id, ...fields, provider, createdAt:now, modifiedAt:now, lastUsedAt:null, revision:1};
        if (provision) await this.#provision(record, provision);
        else await this.#write(id, "created", async () => {
            await this.#registry.insert(record);
            return {changed:true};
        });
        return this.#handle(id);
    }

    async manage(id, input, {provider, signal:callerSignal} = {}) {
        // Resolve the authoritative provider before issuing a permit bound to this exact record.
        const signal = callerSignal === undefined ? this.generationSignal : AbortSignal.any([this.generationSignal, callerSignal]);
        signal.throwIfAborted();
        const info = await this.getInfo(id);
        signal.throwIfAborted();
        if (!info) throw Object.assign(new Error("Identity not found."), {code:"identity-not-found"});
        if (provider !== undefined && provider !== info.provider) {
            throw new Error(`The Identity belongs to provider '${info.provider}'.`);
        }
        const instance = await this.#provider(info.provider);
        return runWorkflow(signal, workflowSignal => instance.manage(this.#handle(id, {signal:workflowSignal, info}),
            Object.freeze({signal:workflowSignal, input, providerId:info.provider})), "The Identity Provider could not complete management.");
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
        await removeIndependentIdentity(this.#services?.resolve?.("vault"), this.#name, id, removal, signal);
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
            const work = [];
            let session;
            const track = operation => {
                work.push(operation.then(() => true, () => false));
                return operation;
            };
            const observe = vault => {
                session ??= vault.sessionSignal;
                session.throwIfAborted();
            };
            try {
                await runWorkflow(generation, signal => provision(this.#handle(id, {signal, info:record,
                    provisioning:{track, observe, check:() => session?.throwIfAborted()}}), Object.freeze({signal})), provisionFailure);
                // Verify all admitted operations and the original Vault session before publishing.
                if (!(await Promise.all(work)).every(Boolean)) throw new Error(provisionFailure);
                await this.#write(id, "created", async () => {
                    await withIdentityLifecycle(this.#name, "exclusive", generation, () =>
                        this.#registry.publish(id, provider, generation, () => session?.throwIfAborted()));
                    return {changed:true};
                });
            } catch (error) {
                await Promise.all(work);
                // If Vault is unavailable, the next unlock retries the cascade while the record remains hidden.
                try { await removeIndependentIdentity(this.#services?.resolve?.("vault"), this.#name, id, {cascade:true}, generation, true); }
                catch { /* The durable pending record reserves ownership for recovery. */ }
                throw error;
            }
        });
    }

    #handle(id, {signal = this.generationSignal, info, provisioning} = {}) {
        // Extend the same Identity handle only when a provider workflow supplies the owner record.
        const provider = info?.provider, pending = Boolean(provisioning);
        const permit = info ? {} : undefined;
        if (permit) managementPermits.set(permit, {database:this.#name, id, provider, pending, signal});
        const handle = {id, getInfo:async () => {
            signal.throwIfAborted();
            if (pending) return structuredClone(info);
            const current = await this.getInfo(id);
            signal.throwIfAborted();
            return current;
        }, ...identityResources(() => this.#services?.resolve?.("vault"), this.#name, id, signal, permit, provisioning)};

        // Publish metadata changes only after checking owner and revision in the write transaction.
        if (permit && !pending) handle.update = async (options, preconditions) => {
            const fields = identityMetadata(options, false), revision = expectedRevision(preconditions);
            signal.throwIfAborted();
            return this.#write(id, "updated", () => withIdentityLifecycle(this.#name, "shared", signal,
                () => this.#registry.update(id, fields, revision, provider, signal)));
        };
        return Object.freeze(handle);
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
