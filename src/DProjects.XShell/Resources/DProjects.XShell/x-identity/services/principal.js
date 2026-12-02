import {identityMetadata} from "../utils/identity.js";
import {matchesRealm, normalizeRealm, requestTarget} from "../utils/realm.js";

const PREFIX = "x-identity:";
const MISSING = Symbol();

export default class Principal {
    static optionsSchema = {
        type: "object",
        properties: {
            allowInsecureLocalhost: {type: "boolean"},
            providers: {
                type: "object",
                propertyNames: {pattern: "^[A-Za-z][A-Za-z0-9-]*$"},
                additionalProperties: {
                    type: "object",
                    required: ["implementation"],
                    properties: {implementation: {type: "string", minLength: 1}, options: {type: "object"}},
                    additionalProperties: false
                }
            }
        },
        additionalProperties: false
    };

    #preferences;
    #providerContext;
    #lockName;
    #definitions = new Map();
    #providers = new Map();
    #entries;

    constructor({config, preferences, services}, options = {}) {
        // Resolve configured provider modules in the application asset namespace, like named Filesystems providers.
        this.#preferences = preferences;
        this.#providerContext = Object.freeze({services, allowInsecureLocalhost: options.allowInsecureLocalhost ?? false});
        this.#lockName = "xshell:x-identity:" + (config.app.basePath ?? "").replace(/\/+$/, "");
        for (const [type, definition] of Object.entries(options.providers ?? {})) {
            const implementation = new URL(definition.implementation.replace(/^\/+/, ""), config.app.baseUrl).href;
            this.#definitions.set(type, {implementation, options: structuredClone(definition.options ?? {})});
        }
    }

    get identities() {
        // Return a read-only snapshot of a fully restored registry.
        this.#assertReady();
        return Object.freeze([...this.#entries.values()].map(entry => entry.identity));
    }

    async ready() {
        // Use the same persisted snapshot for explicit readiness and the async operation entry points.
        await this.#lock(() => this.#restore());
    }

    getIdentity(url) {
        this.#assertReady();
        return this.#match(requestTarget(url, this.#providerContext.allowInsecureLocalhost));
    }

    async authenticate(request, {required = false} = {}) {
        // Resolve against current persistent state before applying an optional fallback.
        if (!(request instanceof Request)) throw new TypeError("Principal authentication requires a native Request.");
        if (typeof required !== "boolean") throw new TypeError("Authentication required must be a boolean.");
        const target = requestTarget(request.url, this.#providerContext.allowInsecureLocalhost);
        const identity = await this.#lock(async () => {
            await this.#restore();
            return this.#match(target);
        });
        if (identity) return identity.authenticate(request);
        if (required) throw new Error("No Identity matches the required request realm.");
        return request;
    }

    async addIdentity(options) {
        // Snapshot caller-owned claims and provider configuration before waiting for storage.
        if (!options || typeof options !== "object" || Array.isArray(options)) throw new TypeError("Identity options must be an object.");
        const {realm, authenticationType, claims, ...providerOptions} = options;
        const metadata = identityMetadata({authenticationType, claims}, normalizeRealm(realm, this.#providerContext.allowInsecureLocalhost));
        const suppliedOptions = structuredClone(providerOptions);
        return this.#lock(async () => {
            await this.#restore();
            if (this.#entries.has(metadata.realm)) throw new Error("An Identity already exists for this realm.");
            const definition = this.#definitions.get(authenticationType);
            const provider = await this.#provider(authenticationType);
            const {identity, config} = await provider.create(metadata, {...structuredClone(definition.options), ...suppliedOptions});
            const name = PREFIX + metadata.realm;

            // Commit the provider-owned reference and roll back its credential if Preferences cannot commit.
            try {
                this.#checkIdentity(identity, metadata);
                if (!config || typeof config !== "object" || Array.isArray(config)) throw new TypeError("Identity provider configuration must be an object.");
                await this.#preferences.set(name, {...metadata, config});
            } catch (error) {
                try { await provider.remove(metadata, config); }
                catch (cleanup) { throw new AggregateError([error, cleanup], "Identity registration and credential cleanup failed."); }
                throw error;
            }
            this.#entries.set(metadata.realm, {identity});
            return identity;
        });
    }

    async removeIdentity(realm) {
        // Normalize the exact realm and allow its removal even when its own credential is missing.
        const normalized = normalizeRealm(realm, this.#providerContext.allowInsecureLocalhost);
        return this.#lock(async () => {
            const entries = await this.#restore(normalized);
            const name = PREFIX + normalized;
            const record = await this.#preferences.get(name, MISSING);
            if (record === MISSING) {
                this.#entries = entries;
                return false;
            }
            const metadata = this.#metadata(name, record);
            const provider = await this.#provider(metadata.authenticationType);

            // Persist a removal marker first so a later restore can finish interrupted credential cleanup.
            await this.#preferences.set(name, {...record, removing: true});
            this.#entries = undefined;
            await this.#finishRemoval(name, provider, metadata, record.config);
            this.#entries = entries;
            return true;
        });
    }

    #lock(operation) {
        // Preferences and provider stores commit separately. Serialize registry operations across tabs.
        if (!globalThis.navigator?.locks) throw new Error("Identity persistence requires Web Locks in a secure context.");
        return navigator.locks.request(this.#lockName, operation);
    }

    #assertReady() {
        if (!this.#entries) throw new Error("Principal is unavailable. Await principal.ready() before reading identities.");
    }

    #match(target) {
        // Compare normalized realm lengths after exact origin and segment-boundary matching.
        let match = null;
        for (const {identity} of this.#entries.values()) {
            if (matchesRealm(target, identity.realm) && (!match || identity.realm.length > match.realm.length)) match = identity;
        }
        return match;
    }

    async #provider(type) {
        // Import a configured provider on demand and share its persistence utilities for this Principal.
        if (this.#providers.has(type)) return this.#providers.get(type);
        const definition = this.#definitions.get(type);
        if (!definition) throw new Error("Identity authentication type has no configured provider.");
        const {default: Implementation} = await import(definition.implementation);
        const provider = new Implementation(this.#providerContext);
        if (["create", "restore", "remove"].some(method => typeof provider[method] !== "function")) {
            throw new TypeError("Identity provider must implement create, restore and remove.");
        }
        this.#providers.set(type, provider);
        return provider;
    }

    #metadata(name, value) {
        // Reject incomplete definitions and bind stored metadata to its exact Preference key.
        if (!value || typeof value !== "object" || !value.config || typeof value.config !== "object" || Array.isArray(value.config) ||
            !Array.isArray(value.claims) || (value.removing !== undefined && value.removing !== true)) {
            throw new Error("Persisted Identity definition is incomplete.");
        }
        const realm = normalizeRealm(value.realm, this.#providerContext.allowInsecureLocalhost);
        if (realm !== value.realm || name !== PREFIX + realm) throw new Error("Persisted Identity realm does not match its registry key.");
        return identityMetadata(value, realm);
    }

    #checkIdentity(identity, metadata) {
        if (!identity || !Object.isFrozen(identity) || identity.realm !== metadata.realm ||
            identity.authenticationType !== metadata.authenticationType || identity.claims !== metadata.claims ||
            typeof identity.authenticate !== "function") {
            throw new Error("Identity provider returned an invalid Identity.");
        }
    }

    async #restore(skipRealm) {
        // Publish a complete snapshot only after every retained record has been restored.
        const entries = new Map();
        let complete = true;
        try {
            for (const {id, revision, name, value} of await this.#preferences.list(PREFIX)) {
                if (name === PREFIX + skipRealm) continue;
                const cached = this.#entries?.get(value?.realm);
                if (cached?.id === id && cached?.revision === revision && cached?.name === name) {
                    entries.set(value.realm, cached);
                    continue;
                }
                const metadata = this.#metadata(name, value);
                const provider = await this.#provider(metadata.authenticationType);
                if (value.removing) {
                    await this.#finishRemoval(name, provider, metadata, value.config);
                    continue;
                }
                let identity;
                try { identity = await provider.restore(metadata, value.config); }
                catch (error) {
                    // Permit an exact removal during credential recovery while keeping synchronous reads unavailable.
                    if (skipRealm === undefined) throw error;
                    complete = false;
                    continue;
                }
                this.#checkIdentity(identity, metadata);
                entries.set(metadata.realm, {identity, id, revision, name});
            }
        } catch (error) {
            this.#entries = undefined;
            throw error;
        }
        const snapshot = complete ? entries : undefined;
        if (skipRealm === undefined || !complete) this.#entries = snapshot;
        return snapshot;
    }

    async #finishRemoval(name, provider, metadata, config) {
        // Provider cleanup must be idempotent so the marker survives even a failed final delete.
        await provider.remove(metadata, config);
        await this.#preferences.delete(name);
    }
}
