import {hasOnlyIdentityFields, identityMetadata, validIdentityId, validRevision} from "./metadata.js";
import IdentitiesRegistry, {IDENTITIES_CHANGED, identityChangeChannelName} from "./registry.js";
import {activeProfileId} from "../profiles/startup.js";
import {indexedDBName} from "../../utils/storage-names.js";
import {removeIndependentIdentity} from "../vault/vault.js";
import {identityResources} from "./resources.js";

const changed = IDENTITIES_CHANGED;
const actions = ["created", "updated", "removed"];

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
    #generation = new AbortController();
    #writes = 0;

    // ctor
    constructor({bus, config, services}) {
        // Capture the admitted storage scope once and defer Vault resolution until restricted removal.
        this.#name = indexedDBName("identities", config.app.basePath ?? "", activeProfileId(services));
        this.#bus = bus;
        this.#services = services;
        const {signal} = this.#generation;
        this.#registry = new IdentitiesRegistry(this.#name, signal, this.#dispose);
        globalThis.addEventListener?.("pagehide", event => { if (!event.persisted) this.#dispose(); }, {signal});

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

    // methods
    dispose() {
        // Use the same cleanup path as registry invalidation and document exit.
        this.#dispose();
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
        const info = await this.#registry.get(identityId(id));
        this.#generation.signal.throwIfAborted();
        return info ? this.#handle(id) : undefined;
    }

    async getInfo(id) {
        const info = await this.#registry.get(identityId(id));
        this.#generation.signal.throwIfAborted();
        return info;
    }

    async list() {
        // Use the framework's label ordering convention and resolve ties by UUID.
        const records = await this.#registry.list();
        this.#generation.signal.throwIfAborted();
        return records.sort((left, right) => left.label.localeCompare(right.label) || left.id.localeCompare(right.id));
    }

    async has(id) {
        const info = await this.#registry.get(identityId(id));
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
        signal.throwIfAborted();
        // The worker owns admission, both database checks, and the post-commit notification.
        await removeIndependentIdentity(this.#services?.resolve?.("vault"), id, revision, signal);
    }

    // methods private
    #handle(id) {
        // Each handle retains its original Service and reads live metadata within that generation.
        const {signal} = this.#generation;
        signal.throwIfAborted();
        return Object.freeze({id, getInfo:() => this.getInfo(id),
            ...identityResources(() => this.#services?.resolve?.("vault"), this.#name, id, signal)});
    }

    async #write(id, action, operation) {
        // Publish externally after commit even if the initiating runtime was disposed during the write.
        const {signal} = this.#generation;
        signal.throwIfAborted();
        this.#writes++;
        try {
            const result = await operation();
            if (result.changed) {
                const detail = {id, action};
                try { this.#channel?.postMessage(detail); } catch { /* Notification failure cannot undo the commit. */ }
                if (!signal.aborted) this.#bus.emit(changed, detail);
            }
            signal.throwIfAborted();
            return result.info;
        } finally {
            this.#writes--;
            if (signal.aborted && !this.#writes) this.#channel?.close();
        }
    }

    #dispose = () => {
        // Cancel queued work and invalidate this generation without releasing an admitted transaction early.
        if (this.#generation.signal.aborted) return;
        this.#generation.abort(Object.assign(new Error("The Identity storage context is no longer active."), {code:"identity-context-invalid"}));
        if (!this.#writes) this.#channel?.close();
    };
}
