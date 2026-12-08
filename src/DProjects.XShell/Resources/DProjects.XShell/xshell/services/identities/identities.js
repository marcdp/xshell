import {checkIdentityName, hasOnlyIdentityFields, identityMetadata, validIdentityId, validRevision} from "./metadata.js";
import IdentitiesRegistry, {IDENTITIES_CHANGED, identityChangeChannelName} from "./registry.js";
import {activeProfileId} from "../profiles/startup.js";
import {indexedDBName} from "../../utils/storage-names.js";
import {removeIndependentIdentity} from "../vault/vault.js";
import {identityResources} from "./resources.js";
import IdentityGeneration from "./generation.js";

const changed = IDENTITIES_CHANGED;
const actions = ["created", "updated", "removed"];
const contexts = new WeakMap();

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

// class
export default class Identities {
    // options schema
    static optionsSchema = {type:"object", additionalProperties:false};

    // fields
    #registry;
    #name;
    #bus;
    #channel;
    #services;
    #generation;
    #lifetime = new AbortController();
    #writes = 0;

    // ctor
    constructor({bus, config, services}) {
        // Capture the admitted storage scope once and defer Vault resolution until restricted removal.
        const basePath = config.app.basePath ?? "", profileId = activeProfileId(services);
        this.#name = indexedDBName("identities", basePath, profileId);
        this.#bus = bus;
        this.#services = services;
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
        // Secure random generation is the only cryptographic capability needed by the registry.
        const fields = identityMetadata(options, true);
        if (typeof globalThis.crypto?.randomUUID !== "function") throw new Error("Identities requires crypto.randomUUID().");
        const id = identityId(crypto.randomUUID());
        const now = new Date().toISOString();
        await this.#write(id, "created", async () => {
            await this.#registry.insert({id, ...fields, createdAt:now, modifiedAt:now, lastUsedAt:null, revision:1});
            return {changed:true};
        });
        return this.#handle(id);
    }

    async get(id) {
        const info = await this.getInfo(id);
        this.#generation.signal.throwIfAborted();
        return info ? this.#handle(id) : undefined;
    }

    async getByName(name) {
        // Resolve via the registry, then bind the handle to the UUID in this generation.
        checkIdentityName(name);
        const info = await this.#generation.run(() => this.#registry.getByName(name));
        this.#generation.signal.throwIfAborted();
        return info ? this.#handle(info.id) : undefined;
    }

    async getInfo(id) {
        identityId(id);
        const info = await this.#generation.run(() => this.#registry.get(id));
        this.#generation.signal.throwIfAborted();
        return info;
    }

    async list() {
        // Use the framework's label ordering convention and resolve ties by UUID.
        const records = await this.#generation.run(() => this.#registry.list());
        this.#generation.signal.throwIfAborted();
        return records.sort((left, right) => left.label.localeCompare(right.label) || left.id.localeCompare(right.id));
    }

    async has(id) {
        const info = await this.getInfo(id);
        this.#generation.signal.throwIfAborted();
        return info !== undefined;
    }

    async update(id, options, preconditions) {
        identityId(id);
        const fields = identityMetadata(options, false), revision = expectedRevision(preconditions);
        return this.#write(id, "updated", () => this.#registry.update(id, fields, revision));
    }

    async remove(id, preconditions) {
        identityId(id);
        const revision = expectedRevision(preconditions);
        const {signal} = this.#generation;
        await this.#generation.admit();
        signal.throwIfAborted();
        // The worker owns admission, both database checks, and the post-commit notification.
        await removeIndependentIdentity(this.#services?.resolve?.("vault"), this.#name, id, revision, signal);
    }

    // methods private
    #handle(id) {
        // Each handle retains its original Service and reads live metadata within that generation.
        const {signal} = this.#generation;
        return Object.freeze({id, getInfo:() => this.getInfo(id),
            ...identityResources(() => this.#services?.resolve?.("vault"), this.#name, id, signal)});
    }

    async #write(id, action, operation) {
        // Publish externally after commit even if the initiating runtime was disposed during the write.
        const {signal} = this.#generation;
        signal.throwIfAborted();
        this.#writes++;
        try {
            const result = await this.#generation.run(operation);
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
