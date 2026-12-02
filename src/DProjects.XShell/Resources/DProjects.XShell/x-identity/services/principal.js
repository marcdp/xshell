import {identityMetadata, isClaimsSnapshot} from "../utils/identity.js";
import {matchesRealm, normalizeRealm, requestTarget} from "../utils/realm.js";
import {validateRequest} from "../utils/request.js";

const PREFIX = "x-identity:";

function unavailable(realm) {
    return new Error(`Identity for realm '${realm}' is unavailable.`);
}

// class
export default class Principal {
    // options schema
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
                    properties: {
                        implementation: {type: "string", minLength: 1}, label: {type: "string", minLength: 1},
                        description: {type: "string"}, options: {type: "object"}
                    },
                    additionalProperties: false
                }
            }
        },
        additionalProperties: false
    };

    // fields
    #preferences;
    #jsonValidator;
    #providerContext;
    #lockName;
    #definitions = new Map();
    #implementations = new Map();
    #providers = new Map();
    #entries;

    // ctor
    constructor({config, preferences, services, jsonValidator}, options = {}) {
        // Resolve configured provider modules in the application asset namespace, like named Filesystems providers.
        this.#preferences = preferences;
        this.#jsonValidator = jsonValidator;
        this.#providerContext = Object.freeze({services, allowInsecureLocalhost: options.allowInsecureLocalhost ?? false});
        this.#lockName = "xshell:x-identity:" + (config.app.basePath ?? "").replace(/\/+$/, "");
        for (const [type, definition] of Object.entries(options.providers ?? {})) {
            const implementation = new URL(definition.implementation.replace(/^\/+/, ""), config.app.baseUrl).href;
            this.#definitions.set(type, {implementation, label: definition.label ?? type, description: definition.description ?? "",
                options: structuredClone(definition.options ?? {})});
        }
    }

    // props
    get identities() {
        // Enumerate registrations with valid public metadata even if their credentials are unavailable.
        this.#assertReady();
        return Object.freeze([...this.#entries.values()].filter(entry => entry.metadata).map(entry => this.#expose(entry)));
    }

    // methods
    async ready() {
        // Retry interrupted removals under the write lock, then restore each remaining Identity independently.
        const entries = await this.#lock(async () => {
            await this.#readRegistry();
            for (const entry of this.#entries.values()) {
                if (!entry.removing) continue;
                try { await this.#finishRemoval(entry); }
                catch {
                    // Keep the marked realm reserved for a later retry.
                }
            }
            return [...this.#entries.values()];
        });
        await Promise.all(entries.map(entry => this.#restoreIdentity(entry)));
    }

    getIdentity(url) {
        this.#assertReady();
        const entry = this.#match(requestTarget(url, this.#providerContext.allowInsecureLocalhost));
        return entry ? this.#expose(entry) : null;
    }

    async authenticate(request, {required = false} = {}) {
        // Match registered realms before attempting to restore any provider or credential.
        if (!(request instanceof Request)) throw new TypeError("Principal authentication requires a native Request.");
        if (typeof required !== "boolean") throw new TypeError("Authentication required must be a boolean.");
        const target = requestTarget(request.url, this.#providerContext.allowInsecureLocalhost);
        const entry = await this.#lock(async () => {
            await this.#readRegistry();
            return this.#match(target);
        });
        if (entry) return this.#authenticateEntry(entry, request);
        if (required) throw new Error("No Identity matches the required request realm.");
        return request;
    }

    async listProviders() {
        // Import static descriptions without constructing providers or accessing credential stores.
        return Promise.all([...this.#definitions.keys()].sort().map(async id => {
            const {label, description, options: defaults} = this.#definitions.get(id);
            const {optionsSchema, credentialsSchema} = await this.#implementation(id);
            return structuredClone({id, label, description, optionsSchema, credentialsSchema, defaults});
        }));
    }

    async addIdentity(definition, credentials) {
        // Normalize flat legacy options and snapshot both inputs before waiting for storage.
        if (!definition || typeof definition !== "object" || Array.isArray(definition)) throw new TypeError("Identity definition must be an object.");
        const {realm, authenticationType, claims, options, ...legacyOptions} = definition;
        const structured = Object.hasOwn(definition, "options");
        if (structured && Object.keys(legacyOptions).length) throw new TypeError("Identity definition mixes structured and flat provider options.");
        const metadata = identityMetadata({authenticationType, claims}, normalizeRealm(realm, this.#providerContext.allowInsecureLocalhost));
        const suppliedOptions = this.#cloneInput(structured ? options : legacyOptions, "options");
        const suppliedCredentials = credentials === undefined ? undefined : this.#cloneInput(credentials, "credentials");
        return this.#lock(async () => {
            await this.#readRegistry();
            if (this.#entries.has(metadata.realm)) throw new Error("An Identity already exists for this realm.");
            const {optionsSchema, credentialsSchema} = await this.#implementation(authenticationType);
            const effectiveOptions = {...structuredClone(this.#definitions.get(authenticationType).options), ...suppliedOptions};
            this.#validateInput(effectiveOptions, optionsSchema, "options");
            if (suppliedCredentials !== undefined) {
                if (!credentialsSchema) throw new TypeError("Identity provider does not accept supplied credentials.");
                this.#validateInput(suppliedCredentials, credentialsSchema, "credentials");
            }
            const provider = await this.#provider(authenticationType);
            const {identity, config} = await provider.create(metadata, effectiveOptions, suppliedCredentials);
            const name = PREFIX + metadata.realm;

            // Commit the provider-owned reference and roll back its credential if Preferences cannot commit.
            try {
                this.#checkIdentity(identity, metadata);
                if (!config || typeof config !== "object" || Array.isArray(config)) throw new TypeError("Identity provider configuration must be an object.");
                await this.#preferences.set(name, {...metadata, config});
            } catch (error) {
                try { await provider.remove(metadata, config); }
                catch { throw new Error("Identity registration and credential cleanup failed."); }
                throw error;
            }
            // Associate the created instance with its committed record so managed claims survive subsequent reads.
            try {
                const [record] = await this.#preferences.list(name);
                if (record?.name !== name) throw unavailable(metadata.realm);
                this.#entries.set(metadata.realm, {...this.#readEntry(record), identity});
            } catch {
                // The commit already succeeded. Refresh the snapshot on the next registry operation.
                this.#entries = undefined;
            }
            return identity;
        });
    }

    async removeIdentity(realm) {
        // Use the stored definition for exact cleanup. Credential restoration is unnecessary for removal.
        const normalized = normalizeRealm(realm, this.#providerContext.allowInsecureLocalhost);
        return this.#lock(async () => {
            await this.#readRegistry();
            let entry = this.#entries.get(normalized);
            if (!entry) return false;
            if (!entry.valid) throw unavailable(normalized);

            // Record the intent before loading the provider, so its credential reference survives a failed cleanup.
            if (!entry.removing) {
                const value = {...entry.value, removing: true};
                await this.#preferences.set(entry.name, value);
                entry = this.#readEntry({name: entry.name, value});
                this.#entries.set(normalized, entry);
            }
            await this.#finishRemoval(entry);
            return true;
        });
    }

    // methods private
    #cloneInput(value, label) {
        // Keep clone diagnostics and credential values out of the public error.
        if (!value || typeof value !== "object" || Array.isArray(value)) throw new TypeError(`Identity provider ${label} must be an object.`);
        try { return structuredClone(value); }
        catch { throw new TypeError(`Identity provider ${label} could not be copied.`); }
    }

    #validateInput(value, schema, label) {
        // Schema errors may contain input values. Expose only which input was invalid.
        try {
            if (this.#jsonValidator.validate(value, schema).valid) return;
        } catch {
            // Report the same safe error when a schema cannot validate the supplied value.
        }
        throw new TypeError(`Invalid Identity provider ${label}.`);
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
        for (const entry of this.#entries.values()) {
            if (matchesRealm(target, entry.realm) && (!match || entry.realm.length > match.realm.length)) match = entry;
        }
        return match;
    }

    async #implementation(type) {
        // Cache descriptions independently of provider instances so discovery has no credential lifecycle effects.
        const definition = this.#definitions.get(type);
        if (!definition) throw new Error("Identity authentication type has no configured provider.");
        let loading = this.#implementations.get(type);
        if (!loading) {
            loading = import(definition.implementation).catch(() => {
                throw new Error(`Identity provider '${type}' implementation could not be loaded.`);
            }).then(({default: Implementation}) => {
                if (typeof Implementation !== "function") throw new TypeError(`Identity provider '${type}' must export a class.`);
                return {
                    Implementation,
                    optionsSchema: this.#readProviderSchema(Implementation, type, "optionsDefinition"),
                    credentialsSchema: this.#readProviderSchema(Implementation, type, "credentialsDefinition", true)
                };
            });
            this.#implementations.set(type, loading);
        }
        try { return await loading; }
        catch (error) {
            if (this.#implementations.get(type) === loading) this.#implementations.delete(type);
            throw error;
        }
    }

    #readProviderSchema(Implementation, type, name, optional = false) {
        // Check the definition shape and compile a detached schema with the shared JsonValidator.
        try {
            const definition = Implementation[name];
            if (definition === undefined && optional) return null;
            if (!definition || typeof definition !== "object" || Array.isArray(definition)) throw new TypeError();
            const schema = structuredClone(definition.schema);
            if (!schema || typeof schema !== "object" || Array.isArray(schema)) throw new TypeError();
            this.#jsonValidator.validate({}, schema);
            return schema;
        } catch {
            throw new TypeError(`Identity provider '${type}' has an invalid static ${name}.schema.`);
        }
    }

    async #provider(type) {
        // Construct a single provider per type only for creation, restoration or cleanup.
        const {Implementation} = await this.#implementation(type);
        if (!this.#providers.has(type)) {
            let provider;
            try { provider = new Implementation(this.#providerContext); }
            catch { throw new Error(`Identity provider '${type}' could not be constructed.`); }
            if (["create", "restore", "remove"].some(method => typeof provider[method] !== "function")) {
                throw new TypeError("Identity provider must implement create, restore and remove.");
            }
            this.#providers.set(type, provider);
        }
        return this.#providers.get(type);
    }

    #readEntry({id, revision, name, value}) {
        // The canonical Preference key reserves the realm even when the value is missing or malformed.
        const allowInsecureLocalhost = this.#providerContext.allowInsecureLocalhost;
        const boundaryError = "Principal registry contains an ambiguous realm boundary.";
        if (typeof name !== "string" || !name.startsWith(PREFIX)) throw new Error(boundaryError);
        let realm, storedRealm;
        try { realm = normalizeRealm(name.slice(PREFIX.length), allowInsecureLocalhost); }
        catch { throw new Error(boundaryError); }
        try { storedRealm = normalizeRealm(value?.realm, allowInsecureLocalhost); }
        catch {
            // A valid key still reserves an otherwise malformed record.
        }
        if (name !== PREFIX + realm || (storedRealm && storedRealm !== realm)) throw new Error(boundaryError);

        // Project common metadata independently of provider settings and removal state.
        let metadata;
        if (Array.isArray(value?.claims)) {
            try { metadata = identityMetadata(value, realm); }
            catch {
                // Keep the realm reserved without exposing invalid metadata.
            }
        }
        const valid = Boolean(metadata && value.realm === realm && value.config && typeof value.config === "object" &&
            !Array.isArray(value.config) && (value.removing === undefined || value.removing === true));
        return {id, revision, name, value, realm, metadata, valid, removing: value?.removing === true};
    }

    #checkIdentity(identity, metadata) {
        // Require stable common identifiers and accept a getter backed by the provider's own claims snapshot.
        if (!identity || !Object.isFrozen(identity) ||
            Object.getOwnPropertyDescriptor(identity, "realm")?.value !== metadata.realm ||
            Object.getOwnPropertyDescriptor(identity, "authenticationType")?.value !== metadata.authenticationType ||
            !isClaimsSnapshot(identity.claims) || typeof identity.authenticate !== "function") {
            throw new Error("Identity provider returned an invalid Identity.");
        }
    }

    async #readRegistry() {
        // Replace the registry only when every stored realm boundary can be determined.
        let records;
        try { records = await this.#preferences.list(PREFIX); }
        catch {
            this.#entries = undefined;
            throw new Error("Principal registry could not be read.");
        }
        const entries = new Map();
        try {
            for (const record of records) {
                const entry = this.#readEntry(record);
                if (entries.has(entry.realm)) throw new Error("Principal registry contains a duplicate realm.");
                const cached = this.#entries?.get(entry.realm);
                const unchanged = entry.id !== undefined && cached?.id === entry.id && cached.revision === entry.revision &&
                    cached.valid === entry.valid && cached.removing === entry.removing;
                entries.set(entry.realm, unchanged ? cached : entry);
            }
        } catch (error) {
            this.#entries = undefined;
            throw error;
        }
        this.#entries = entries;
    }

    #expose(entry) {
        // Provide the common API for a registered realm whose provider has yet to restore successfully.
        if (!entry.metadata) throw unavailable(entry.realm);
        return entry.identity ?? (entry.placeholder ??= Object.freeze({
            ...entry.metadata,
            get claims() { return entry.identity?.claims ?? entry.metadata.claims; },
            authenticate: async request => {
                validateRequest(request, entry.realm, this.#providerContext.allowInsecureLocalhost);
                await this.#lock(() => this.#readRegistry());
                if (this.#entries?.get(entry.realm) !== entry) throw unavailable(entry.realm);
                return this.#authenticateEntry(entry, request);
            }
        }));
    }

    async #authenticateEntry(entry, request) {
        // A selected registration owns the outcome even if its provider or credentials cannot be loaded.
        const identity = await this.#restoreIdentity(entry);
        if (!identity) throw unavailable(entry.realm);
        return identity.authenticate(request);
    }

    async #restoreIdentity(entry) {
        // Share in-flight restoration per record. Keep provider errors and configuration out of the public snapshot.
        if (!entry.valid || entry.removing) return null;
        if (entry.identity) return entry.identity;
        const restoring = entry.restoring ??= (async () => {
            try {
                const provider = await this.#provider(entry.metadata.authenticationType);
                const identity = await provider.restore(entry.metadata, structuredClone(entry.value.config));
                this.#checkIdentity(identity, entry.metadata);
                return entry.identity = identity;
            } catch {
                return null;
            }
        })();
        try { return await restoring; }
        finally { if (entry.restoring === restoring) entry.restoring = undefined; }
    }

    async #finishRemoval(entry) {
        // Retain the marker and configuration until provider cleanup and the final delete both commit.
        try {
            if (!entry.valid) throw unavailable(entry.realm);
            const provider = await this.#provider(entry.metadata.authenticationType);
            await provider.remove(entry.metadata, structuredClone(entry.value.config));
            await this.#preferences.delete(entry.name);
            this.#entries.delete(entry.realm);
        } catch {
            throw new Error(`Identity cleanup could not be completed for realm '${entry.realm}'.`);
        }
    }
}
