import {identityMetadata, isClaimsSnapshot} from "../utils/identity.js";
import {matchesRealm, normalizeRealm, requestTarget} from "../utils/realm.js";
import {validateRequest} from "../utils/request.js";

const PREFIX = "x-identity:";
const LEGACY_TYPES = new Map([["basic", "httpBasic"], ["bearer", "httpBearer"], ["publicKey", "httpSignature"]]);
const isConfig = value => Boolean(value && typeof value === "object" && !Array.isArray(value));
const sameRevision = (entry, expected) => Boolean(entry && expected && entry.id === expected.id && entry.revision === expected.revision);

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
    #bus;
    #providerContext;
    #lockName;
    #profileLock;
    #definitions = new Map();
    #implementations = new Map();
    #providers = new Map();
    #entries;

    // ctor
    constructor({config, preferences, services, jsonValidator, bus}, options = {}) {
        // Resolve configured provider modules in the application asset namespace, like named Filesystems providers.
        this.#preferences = preferences;
        this.#jsonValidator = jsonValidator;
        this.#bus = bus;
        this.#providerContext = Object.freeze({services, allowInsecureLocalhost: options.allowInsecureLocalhost ?? false});
        this.#lockName = "xshell:x-identity:" + (config.app.basePath ?? "").replace(/\/+$/, "");
        const profileId = services?.has?.("profiles") ? services.resolve("profiles").current.id : "default";
        if (profileId !== "default") this.#profileLock = {config, profileId};
        for (const [type, definition] of Object.entries(options.providers ?? {})) {
            if (LEGACY_TYPES.has(type)) continue;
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
                if (entry.removing) {
                    try { await this.#finishRemoval(entry); }
                    catch {
                        // Keep the marked realm reserved for a later retry.
                    }
                } else if (entry.valid && entry.value.retiredConfigs?.length && !await this.#finishRetired(entry)) {
                    this.#notify(entry.realm, "cleaned");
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

    async listProviders({availableOnly = false} = {}) {
        // Import static descriptions without constructing providers or accessing credential stores.
        const providers = await Promise.all([...this.#definitions.keys()].sort().map(async id => {
            try {
                const {label, description, options: defaults} = this.#definitions.get(id);
                const {optionsSchema, credentialsSchema, referenceOption, generatesPublicKey} = await this.#implementation(id);
                return structuredClone({id, label, description, optionsSchema, credentialsSchema, defaults, referenceOption, generatesPublicKey});
            } catch (error) {
                if (!availableOnly) throw error;
                return null;
            }
        }));
        return providers.filter(Boolean);
    }

    async listDefinitions() {
        // Check local provider metadata outside the registry lock and without restoring credentials.
        const entries = await this.#lock(async () => {
            await this.#readRegistry();
            return [...this.#entries.values()];
        });
        return Promise.all(entries.map(entry => this.#describe(entry, false)));
    }

    async getDefinition(realm) {
        const normalized = normalizeRealm(realm, this.#providerContext.allowInsecureLocalhost);
        const entry = await this.#lock(async () => {
            await this.#readRegistry();
            return this.#entries.get(normalized);
        });
        return entry ? this.#describe(entry, true) : null;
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
            // An explicitly omitted field can clear a configured default, including a default credential reference.
            for (const key of Object.keys(effectiveOptions)) {
                if (effectiveOptions[key] === undefined) delete effectiveOptions[key];
            }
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
                if (!isConfig(config)) throw new TypeError("Identity provider configuration must be an object.");
                await this.#preferences.set(name, {...metadata, config});
            } catch (error) {
                try { await provider.remove(metadata, config); }
                catch { throw new Error("Identity registration and credential cleanup failed."); }
                throw error;
            }
            // Associate the created instance with its committed record so managed claims survive subsequent reads.
            try {
                const entry = await this.#readExactEntry(name);
                if (!entry?.valid || entry.removing || entry.metadata.authenticationType !== authenticationType) throw unavailable(metadata.realm);
                entry.identity = identity;
                this.#entries.set(metadata.realm, entry);
                return this.#expose(entry);
            } catch {
                // Keep the committed registration and fail closed if its Identity cannot be bound to the persisted revision.
                this.#entries = undefined;
                throw new Error("Identity was saved, but its registration could not be read. Resolve the Identity again.");
            } finally {
                this.#notify(metadata.realm, "added");
            }
        });
    }

    async updateIdentity(realm, definition, credentials) {
        // Capture editor input before taking the write lock and preserve omitted fields.
        const normalized = normalizeRealm(realm, this.#providerContext.allowInsecureLocalhost);
        const {realm: incomingRealm, authenticationType, claims, options, revision} = this.#cloneInput(definition, "definition");
        const suppliedOptions = options === undefined ? undefined : this.#cloneInput(options, "options");
        const suppliedCredentials = credentials === undefined ? undefined : this.#cloneInput(credentials, "credentials");
        return this.#lock(async () => {
            await this.#readRegistry();
            const entry = this.#entries.get(normalized);
            if (!entry?.valid || entry.removing) throw unavailable(normalized);
            if (!sameRevision(entry, revision)) {
                throw new Error("Identity changed since it was opened. Reopen it before saving.");
            }
            const type = entry.metadata.authenticationType;
            if ((incomingRealm !== undefined && normalizeRealm(incomingRealm, this.#providerContext.allowInsecureLocalhost) !== normalized) ||
                (authenticationType !== undefined && authenticationType !== type)) {
                throw new TypeError("Identity realm and authentication type are fixed.");
            }
            const metadata = identityMetadata({authenticationType: type, claims: claims === undefined ? entry.metadata.claims : claims}, normalized);
            const previous = entry.value.config;
            let provider, prepared = {config: previous};
            if (suppliedOptions !== undefined || suppliedCredentials !== undefined) {
                const {optionsSchema, credentialsSchema} = await this.#implementation(type);
                if (suppliedOptions !== undefined) this.#validateInput(suppliedOptions, optionsSchema, "options");
                if (suppliedCredentials !== undefined) {
                    if (!credentialsSchema) throw new TypeError("Identity provider does not accept supplied credentials.");
                    this.#validateInput(suppliedCredentials, credentialsSchema, "credentials");
                }
                provider = await this.#provider(type);
                if (typeof provider.prepareUpdate === "function") {
                    prepared = await provider.prepareUpdate(metadata, structuredClone(previous), suppliedOptions, suppliedCredentials);
                } else if (suppliedCredentials !== undefined || Object.keys(suppliedOptions ?? {}).length) {
                    throw new Error("Identity provider does not support editing its configuration.");
                }
            }

            // Commit the new registration and its cleanup journal before retiring any prior credentials.
            const {config, replacesCredential} = prepared;
            const value = {...entry.value, ...metadata, config};
            if (replacesCredential) value.retiredConfigs = [...value.retiredConfigs ?? [], previous];
            let updated;
            try {
                if (!isConfig(config)) throw new TypeError("Identity provider configuration must be an object.");
                updated = await this.#storeEntry(entry, value);
            } catch (error) {
                if (replacesCredential) {
                    try { await provider.remove(metadata, config, {retainedConfig: structuredClone(previous)}); }
                    catch { throw new Error("Identity update failed and the staged credential could not be cleaned up."); }
                }
                throw error;
            }
            const cleanupPending = await this.#finishRetired(updated);
            this.#notify(normalized, "updated");
            return {cleanupPending};
        });
    }

    async removeIdentity(realm, {revision} = {}) {
        // Use the stored definition for exact cleanup. Credential restoration is unnecessary for removal.
        const normalized = normalizeRealm(realm, this.#providerContext.allowInsecureLocalhost);
        const expected = revision === undefined ? undefined : {id: revision?.id, revision: revision?.revision};
        return this.#lock(async () => {
            // Compare the persisted token before a registry read can perform any migrations.
            if (expected && !sameRevision(await this.#readExactEntry(PREFIX + normalized), expected)) {
                throw Object.assign(new Error("Identity changed since it was opened. Refresh the list before removing it."),
                    {code: "IDENTITY_REMOVAL_CONFLICT"});
            }
            await this.#readRegistry();
            let entry = this.#entries.get(normalized);
            if (!entry) return false;
            if (!entry.valid) throw unavailable(normalized);

            // Record the intent before loading the provider, so its credential reference survives a failed cleanup.
            if (!entry.removing) {
                const value = {...entry.value, removing: true};
                entry = await this.#storeEntry(entry, value);
                this.#notify(normalized, "removing");
            }
            await this.#finishRemoval(entry);
            return true;
        });
    }

    // methods private
    async #describe(entry, detail) {
        // Project only public management fields. Internal references remain in the provider's configuration.
        const {realm, metadata, value} = entry;
        const definition = {realm, authenticationType: metadata?.authenticationType ?? null, claims: metadata?.claims ?? [],
            revision: {id: entry.id, revision: entry.revision},
            status: entry.removing ? "removing" : entry.migrationFailed ? "unavailable" : entry.valid ? "registered" : "invalid",
            cleanupPending: Boolean(value?.retiredConfigs?.length)};
        if (detail) Object.assign(definition, {options: null, editable: entry.valid && !entry.removing});
        if (definition.status === "registered") {
            try {
                const provider = await this.#provider(metadata.authenticationType);
                const projection = await provider.describe?.(structuredClone(value.config), detail);
                if (projection) {
                    definition.status = projection.available ? "available" : "unavailable";
                    if (detail) Object.assign(definition, {options: projection.options ?? null, credentialSource: projection.credentialSource,
                        publicKey: projection.publicKey});
                }
            } catch {
                definition.status = "unavailable";
            }
        }
        return structuredClone(definition);
    }

    async #storeEntry(entry, value) {
        await this.#preferences.set(entry.name, value);
        const stored = this.#readEntry({...entry, value, revision: entry.revision + 1});
        this.#entries.set(entry.realm, stored);
        return stored;
    }

    async #finishRetired(entry) {
        // Retry idempotent provider cleanup. Keep the journal if deletion or the journal write fails.
        if (!entry.value.retiredConfigs?.length) return false;
        try {
            const {retiredConfigs, ...value} = entry.value;
            const provider = await this.#provider(entry.metadata.authenticationType);
            for (const config of retiredConfigs) {
                await provider.remove(entry.metadata, structuredClone(config), {retainedConfig: structuredClone(value.config)});
            }
            await this.#storeEntry(entry, value);
            return false;
        } catch {
            return true;
        }
    }

    #notify(realm, action) {
        try { this.#bus?.emit("identity:definitions-changed", {realm, action}); }
        catch {
            // Notification failures cannot roll back a committed registration.
        }
    }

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

    async #lock(operation) {
        // Preferences and provider stores commit separately. Serialize registry operations across tabs.
        if (!globalThis.navigator?.locks) throw new Error("Identity persistence requires Web Locks in a secure context.");
        if (this.#profileLock) {
            const {config, profileId} = this.#profileLock;
            const resolver = this.#providerContext.services.resolve("resolver");
            const resource = resolver.resolve(`esm:${config.xshell.assets.path}/utils/urls.js`);
            const {indexedDBName} = await import(resource.url);
            this.#lockName = "xshell:identity-registry:" + indexedDBName("x-identity", config.app.basePath ?? "", profileId);
            this.#profileLock = undefined;
        }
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
                const options = this.#readProviderDefinition(Implementation, type, "optionsDefinition");
                const credentials = this.#readProviderDefinition(Implementation, type, "credentialsDefinition", true);
                const referenceOption = credentials?.referenceOption;
                if (referenceOption !== undefined && (typeof referenceOption !== "string" ||
                    !Object.hasOwn(options.schema.properties ?? {}, referenceOption))) throw new TypeError("Invalid provider credential reference option.");
                return {Implementation, optionsSchema: options.schema, credentialsSchema: credentials?.schema ?? null,
                    referenceOption, generatesPublicKey: options.generatesPublicKey};
            });
            this.#implementations.set(type, loading);
        }
        try { return await loading; }
        catch (error) {
            if (this.#implementations.get(type) === loading) this.#implementations.delete(type);
            throw error;
        }
    }

    #readProviderDefinition(Implementation, type, name, optional = false) {
        // Check the definition shape and compile a detached schema with the shared JsonValidator.
        try {
            const definition = Implementation[name];
            if (definition === undefined && optional) return null;
            if (!definition || typeof definition !== "object" || Array.isArray(definition)) throw new TypeError();
            const schema = structuredClone(definition.schema);
            if (!schema || typeof schema !== "object" || Array.isArray(schema)) throw new TypeError();
            this.#jsonValidator.validate({}, schema);
            return {schema, referenceOption: definition.referenceOption, generatesPublicKey: definition.generatesPublicKey === true};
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
        const valid = Boolean(typeof id === "string" && id && Number.isSafeInteger(revision) && revision > 0 &&
            metadata && value.realm === realm && isConfig(value.config) &&
            (value.retiredConfigs === undefined || Array.isArray(value.retiredConfigs) && value.retiredConfigs.every(isConfig)) &&
            (value.removing === undefined || value.removing === true));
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
                const unchanged = entry.id !== undefined && sameRevision(cached, entry) && cached.valid === entry.valid &&
                    cached.removing === entry.removing && cached.metadata?.authenticationType === entry.metadata?.authenticationType;
                entries.set(entry.realm, unchanged ? cached : entry);
            }
        } catch (error) {
            this.#entries = undefined;
            throw error;
        }
        this.#entries = entries;
        // Rewrite only provider IDs after validating realm boundaries. Failed writes leave the matching realm reserved.
        for (const entry of entries.values()) {
            const authenticationType = LEGACY_TYPES.get(entry.metadata?.authenticationType);
            if (!entry.valid || !authenticationType) continue;
            try { await this.#storeEntry(entry, {...entry.value, authenticationType}); }
            catch { this.#entries.set(entry.realm, {...entry, valid: false, migrationFailed: true}); }
        }
    }

    #expose(entry) {
        // Keep the common API available before restoration and preserve provider capabilities once restored.
        if (!entry.metadata) throw unavailable(entry.realm);
        const identity = entry.identity;
        if (entry.exposed && entry.exposedIdentity === identity) return entry.exposed;
        const exposed = {
            ...entry.metadata,
            get claims() { return entry.identity?.claims ?? entry.metadata.claims; },
            authenticate: request => this.#authenticateEntry(entry, request)
        };
        // Project public members from the provider's frozen object or class without changing their receivers.
        const methods = new Map();
        for (let source = identity; source && source !== Object.prototype; source = Object.getPrototypeOf(source)) {
            for (const key of Reflect.ownKeys(source)) {
                if (key === "constructor" || Object.hasOwn(exposed, key)) continue;
                const {enumerable} = Object.getOwnPropertyDescriptor(source, key);
                Object.defineProperty(exposed, key, {enumerable, get: () => {
                    const member = Reflect.get(identity, key);
                    if (member === identity) return exposed;
                    if (member === identity.authenticate) return exposed.authenticate;
                    if (typeof member !== "function") return member;
                    // Keep fluent methods and authentication aliases on the guarded facade.
                    if (!methods.has(member)) methods.set(member, (...args) => {
                        const result = Reflect.apply(member, identity, args);
                        if (result instanceof Promise) return result.then(value => value === identity ? exposed : value);
                        return result === identity ? exposed : result;
                    });
                    return methods.get(member);
                }});
            }
        }
        entry.exposedIdentity = identity;
        return entry.exposed = Object.freeze(exposed);
    }

    async #readExactEntry(name) {
        // Preferences lists by prefix, so require the exact persisted name.
        let records;
        try { records = await this.#preferences.list(name); }
        catch { throw new Error("Principal registry could not be read."); }
        const record = records.find(item => item.name === name);
        return record ? this.#readEntry(record) : null;
    }

    async #assertCurrent(entry) {
        // Read a fresh Preferences snapshot without blocking other realms during credential preparation.
        const current = await this.#readExactEntry(entry.name);
        if (!sameRevision(current, entry) || !current.valid || current.removing ||
            current.metadata.authenticationType !== entry.metadata.authenticationType) {
            throw new Error("Identity registration has changed or been removed. Resolve the Identity again.");
        }
    }

    async #authenticateEntry(entry, request) {
        // A selected registration owns the outcome even if its provider or credentials cannot be loaded.
        if (!entry.valid || entry.removing) throw unavailable(entry.realm);
        validateRequest(request, entry.realm, this.#providerContext.allowInsecureLocalhost);
        await this.#assertCurrent(entry);
        let identity = entry.identity;
        if (!identity) {
            identity = await this.#restoreIdentity(entry);
            await this.#assertCurrent(entry);
            if (!identity) throw unavailable(entry.realm);
        }
        // Discard requests prepared while another registry operation invalidated this version.
        try { return await identity.authenticate(request); }
        finally { await this.#assertCurrent(entry); }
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
            for (const config of entry.value.retiredConfigs ?? []) await provider.remove(entry.metadata, structuredClone(config));
            await provider.remove(entry.metadata, structuredClone(entry.value.config));
            await this.#preferences.delete(entry.name);
            this.#entries.delete(entry.realm);
            this.#notify(entry.realm, "removed");
        } catch {
            throw new Error(`Identity cleanup could not be completed for realm '${entry.realm}'.`);
        }
    }
}
