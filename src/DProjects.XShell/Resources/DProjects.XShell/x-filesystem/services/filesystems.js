import {DEFINITION_NAME_PATTERN} from "../utils/path.js";
import {readConnectionReference} from "../utils/connection-reference.js";
import {EntryType, checkAbort} from "../providers/filesystem.js";

const DEFINITION_PREFIX = "x-filesystem:filesystem:";
const NAMED_SCHEME = "named";
const TEST_TIMEOUT = 10000;
const bundledProviders = new Set(["file", "http", "mem", "opfs"].map(name => new URL(`../providers/filesystem-${name}.js`, import.meta.url).href));
const routingErrors = Object.freeze({
    "identity-not-found": "The selected Vault Identity does not exist.",
    "connection-not-found": "No eligible Vault Connection matches the filesystem root.",
    "connection-ambiguous": "Multiple Vault Connections match the filesystem root. Select a specific Connection.",
    "connection-realm-mismatch": "The filesystem root is outside the selected Vault Connection's realm."
});

// class
export default class Filesystems {

    // options schema
    static optionsSchema = {
        type: "object",
        properties: {
            commands: {
                type: "array",
                items: {
                    type: "object",
                    required: ["id", "label", "type"],
                    properties: {
                        id: { type: "string", minLength: 1 },
                        label: { type: "string", minLength: 1 },
                        icon: { type: "string" },
                        type: { type: "string", enum: ["file", "directory", "entry"] },
                        extensions: {
                            type: "array",
                            items: { type: "string", minLength: 1 },
                        },
                        actions: {
                            type: "array",
                            items: { type: "string", minLength: 1 },
                            uniqueItems: true
                        }
                    },
                    additionalProperties: false
                }
            },
            editors: {
                type: "object",
                propertyNames: { minLength: 1 },
                additionalProperties: {
                    type: "object",
                    required: ["page", "label", "extensions"],
                    properties: {
                        page: { type: "string", minLength: 1 },
                        label: { type: "string", minLength: 1 },
                        icon: { type: "string" },
                        extensions: {
                            type: "array",
                            minItems: 1,
                            items: { type: "string", minLength: 1, pattern: "^[A-Za-z0-9]+(?:\\.[A-Za-z0-9]+)*$" },
                            uniqueItems: true
                        }
                    },
                    additionalProperties: false
                }
            },
            filters: {
                type: "object",
                propertyNames: {minLength: 1},
                additionalProperties: {
                    type: "object",
                    required: ["implementation"],
                    properties: {
                        implementation: {type: "string", minLength: 1},
                        extensions: {
                            type: "array",
                            items: {type: "string", pattern: "^[^./\\\\\\s]+(?:\\.[^./\\\\\\s]+)*$"},
                            uniqueItems: true
                        },
                        order: {type: "number"},
                        options: {type: "object"}
                    },
                    additionalProperties: false
                }
            },
            providers: {
                type: "object",
                propertyNames: { pattern: "^(?!named$)[a-z][a-z0-9+.-]*$" },
                additionalProperties: {
                    type: "object",
                    required: ["implementation"],
                    properties: {
                        implementation: { type: "string", minLength: 1 },
                        options: { type: "object" }
                    },
                    additionalProperties: false
                }
            },
            definitions: {
                type: "object",
                propertyNames: {pattern: DEFINITION_NAME_PATTERN.source},
                additionalProperties: {
                    type: "object",
                    required: ["provider"],
                    properties: {
                        label: {type: "string"},
                        description: {type: "string"},
                        provider: {type: "string", minLength: 1},
                        connection: {type: ["string", "null"]},
                        options: {type: "object"}
                    },
                    additionalProperties: false
                }
            }
        },
        additionalProperties: false
    };

    // fields
    #bus;
    #jsonValidator;
    #preferences;
    #config;
    #resolver;
    #services;
    #logger;
    #providers = new Map();
    #configured = new Map();
    #instances = new Map();
    #namedInstances = new Map();
    #commands;
    #editors;

    // ctor
    constructor({bus, config, jsonValidator, preferences, resolver, services, logger}, options = {}) {
        // Normalize the scheme-keyed provider configuration and resolve implementation URLs once.
        for (const [scheme, provider] of Object.entries(options.providers ?? {})) {
            if (scheme.toLowerCase() === NAMED_SCHEME) throw new Error(`Filesystem provider scheme is reserved: ${NAMED_SCHEME}`);
            const isAbsoluteUrl = /^[A-Za-z][A-Za-z0-9+.-]*:/.test(provider.implementation);
            const definition = {implementation: isAbsoluteUrl ? provider.implementation
                : new URL(provider.implementation.replace(/^\/+/, ""), config.app.baseUrl).href};
            if (Object.hasOwn(provider, "options")) definition.options = structuredClone(provider.options);
            this.#providers.set(scheme.toLowerCase(), definition);
        }
        for (const [name, definition] of Object.entries(options.definitions ?? {})) {
            this.#validateDefinitionName(name);
            this.#configured.set(name, {...structuredClone(definition), name});
        }

        // Retain the owning Services context and snapshot configured Commands and editors.
        this.#bus = bus;
        this.#jsonValidator = jsonValidator;
        this.#preferences = preferences;
        this.#config = config;
        this.#resolver = resolver;
        this.#services = services;
        this.#logger = logger;
        this.#commands = structuredClone(options.commands ?? []);
        this.#editors = structuredClone(options.editors ?? {});
    }

    // props
    get commands() {
        return structuredClone(this.#commands);
    }
    get editors() {
        return structuredClone(this.#editors);
    }

    // methods
    async listProviders() {
        // Import configured providers and expose only cloned schemas and authored defaults for management UI.
        return await Promise.all([...this.#providers.keys()].sort().map(async id => {
            const provider = this.#providers.get(id);
            const Implementation = await this.#importProvider(id, provider);
            const optionsDefinition = this.#getProviderOptionsDefinition(id, Implementation);
            const optionsSchema = this.#getProviderOptionsSchema(id, optionsDefinition);
            return {
                id,
                label: id,
                optionsSchema: structuredClone(optionsSchema),
                authentication: this.#getProviderAuthentication(id, Implementation),
                defaults: structuredClone(provider.options ?? {})
            };
        }));
    }
    async listDefinitions() {
        // Configured names take precedence and preserve any shadowed Preferences record.
        const records = await this.#preferences.list(DEFINITION_PREFIX);
        const stored = new Map(records.map(record => [record.name.slice(DEFINITION_PREFIX.length), record.value]));
        const names = [...new Set([...this.#configured.keys(), ...stored.keys()])].sort();
        return Promise.all(names.map(name => this.#describeDefinition(name, stored.get(name))));
    }
    async getDefinition(name) {
        // Read registration metadata without constructing a provider or entering Vault.
        this.#validateDefinitionName(name);
        const stored = await this.#preferences.get(DEFINITION_PREFIX + name, null);
        return this.#describeDefinition(name, stored);
    }
    async saveDefinition(definition) {
        // Validate the complete registration before writing Preferences.
        if (arguments.length !== 1) throw new TypeError("Save a Filesystem using one definition with a top-level connection reference.");
        const normalized = await this.#normalizeDefinition(definition);
        const {name} = normalized;
        this.#assertWritableDefinition(name);
        if (definition.connection === undefined && (await this.getDefinition(name))?.needsConnectionReview) {
            throw new Error(`Choose a Connection reference or explicitly select no authentication for Filesystem '${name}'.`);
        }
        await this.#resolveDefinition(normalized);

        // Invalidate only the matching named runtime identity after the registration commits.
        await this.#preferences.set(DEFINITION_PREFIX + name, normalized);
        this.#namedInstances.delete(name);
        this.#notifyDefinitionsChanged(name, "saved");
    }
    async removeDefinition(name) {
        // Remove the registration without resolving a provider or touching Vault.
        this.#validateDefinitionName(name);
        this.#assertWritableDefinition(name);
        const stored = await this.#preferences.get(DEFINITION_PREFIX + name, null);

        // Delete the registration and invalidate its separate runtime identity.
        await this.#preferences.delete(DEFINITION_PREFIX + name);
        this.#namedInstances.delete(name);
        if (stored !== null) this.#notifyDefinitionsChanged(name, "removed");
    }
    async openNamed(name) {
        // Share all lookup and construction work by registration name, independently from raw URL cache identity.
        this.#validateDefinitionName(name);
        if (this.#namedInstances.has(name)) return await this.#namedInstances.get(name);

        const creation = (async () => {
            const definition = this.#configured.has(name) ? await this.#normalizeDefinition(this.#configured.get(name)) : await this.getDefinition(name);
            if (!definition) throw new Error(`Filesystem definition not found: ${name}`);
            if (definition.needsConnectionReview) {
                throw new Error(`Review and re-save Filesystem '${name}' with a Connection reference or explicitly select no authentication.`);
            }
            const {Implementation, options} = await this.#resolveDefinition(definition);
            return this.#createProvider(definition.provider, options, Implementation, definition.connection);
        })();
        this.#namedInstances.set(name, creation);
        try {
            const instance = await creation;
            if (this.#namedInstances.get(name) === creation) this.#namedInstances.set(name, instance);
            return instance;
        } catch (error) {
            if (this.#namedInstances.get(name) === creation) this.#namedInstances.delete(name);
            throw error;
        }
    }
    async getUrl(provider, options) {
        // Project non-secret provider options without opening an instance.
        const providerId = this.#normalizeProviderId(provider);
        const resolved = await this.#resolveProviderOptions(providerId, options);
        const canonicalUrl = this.#getCanonicalUrl(providerId, resolved.optionsDefinition, resolved.options);
        this.#validatePreviewUrl(canonicalUrl);
        return canonicalUrl;
    }
    async test(provider, options, connection = null, {signal} = {}) {
        // Use fixed diagnostics so validation details, provider errors, and abort reasons stay private.
        const started = performance.now();
        let failure = "Select a configured filesystem provider.";
        let timeout;
        try {
            checkAbort(signal);
            const providerId = this.#normalizeProviderId(provider);
            if (!this.#providers.has(providerId)) throw new Error(failure);

            // Resolve the same effective configuration used for opening and previewing filesystems.
            failure = "Filesystem provider options are invalid.";
            const resolved = await this.#resolveProviderOptions(providerId, options);
            failure = "Filesystem Connection reference is invalid.";
            await this.#checkReference(connection);
            failure = "Filesystem provider does not support this authentication configuration.";
            this.#validateAuthentication(providerId, resolved.Implementation, connection);
            failure = "Filesystem provider options are invalid.";
            const canonicalUrl = this.#getCanonicalUrl(providerId, resolved.optionsDefinition, resolved.options);
            this.#validatePreviewUrl(canonicalUrl);
            checkAbort(signal);

            // Own a temporary instance directly so it never participates in runtime caching.
            failure = "Unable to initialize the filesystem provider.";
            const instance = this.#constructProvider(resolved.options, resolved.Implementation, connection);
            try {
                await instance.start?.();
                checkAbort(signal);

                // Give local directory selection its normal interactive permission workflow before timing the root lookup.
                if (providerId === "file" && typeof instance.selectDirectory === "function") {
                    failure = "Unable to select a local directory. Check browser support and permissions.";
                    await instance.selectDirectory();
                    checkAbort(signal);
                }

                // Read root metadata through the provider's cancellable filesystem API.
                failure = "Unable to access the filesystem root directory.";
                timeout = AbortSignal.timeout(TEST_TIMEOUT);
                const rootSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
                const entry = await instance.getEntry("/", {signal: rootSignal});
                checkAbort(rootSignal);
                timeout = undefined;
                if (!entry || typeof entry !== "object" || Array.isArray(entry) || entry.path !== "/" || entry.type !== EntryType.Directory) {
                    failure = "The filesystem root is missing or is not a directory.";
                    throw new Error(failure);
                }
                failure = "Unable to dispose of the temporary filesystem.";
            } finally {
                await instance.dispose();
            }
            checkAbort(signal);
            return {success: true, url: canonicalUrl, duration: Math.round(performance.now() - started)};
        } catch (error) {
            if (signal?.aborted) failure = "Filesystem test was cancelled.";
            else if (timeout?.aborted) failure = "Filesystem test timed out.";
            else if (error?.name === "AbortError" && error.message === "Vault access cancelled.") failure = "Vault authentication was cancelled.";
            else if (error instanceof DOMException && error.name === "AbortError") failure = "Filesystem test was cancelled.";
            else if (connection !== null && Object.hasOwn(routingErrors, error?.code)) failure = routingErrors[error.code];
            else if (connection !== null && (/^vault-/.test(error?.code ?? "") ||
                /^Vault |^Incompatible Vault /.test(error?.message ?? ""))) failure = "Vault authentication failed. Check Vault access and try again.";
            return {success: false, error: failure, duration: Math.round(performance.now() - started)};
        }
    }
    async open(url) {
        // Resolve and materialize the provider entirely within the Filesystems domain.
        if (typeof url !== "string" || !url.trim()) {
            throw new TypeError("Filesystem URL must be a non-empty string.");
        }
        const scheme = this.#getScheme(url);
        if (scheme === NAMED_SCHEME) {
            // Resolve named filesystem references through the existing registration boundary.
            return this.openNamed(url.substring(url.indexOf(":") + 1));
        }
        const definition = scheme ? this.#providers.get(scheme) : null;
        const diagnosticUrl = this.#getDiagnosticUrl(url);
        if (!definition) throw new Error(`Filesystem provider not found: ${diagnosticUrl}`);

        const Implementation = await this.#importProvider(scheme, definition, diagnosticUrl);
        const optionsDefinition = this.#getProviderOptionsDefinition(diagnosticUrl, Implementation);
        this.#validateAuthentication(scheme, Implementation, null);
        const parsedOptions = this.#parseProviderUrl(url, diagnosticUrl, optionsDefinition);
        const options = this.#mergeProviderOptions(definition, parsedOptions);
        this.#validateProviderOptions(diagnosticUrl, optionsDefinition, options);
        const canonicalUrl = this.#getProviderUrl(diagnosticUrl, optionsDefinition, options);
        const cacheKey = this.#getCacheKey(canonicalUrl, Implementation);
        if (cacheKey !== null && this.#instances.has(cacheKey)) return await this.#instances.get(cacheKey);

        const creation = this.#createProvider(scheme, options, Implementation, null);
        if (cacheKey !== null) this.#instances.set(cacheKey, creation);
        try {
            const instance = await creation;
            if (cacheKey !== null && this.#instances.get(cacheKey) === creation) this.#instances.set(cacheKey, instance);
            return instance;
        } catch (error) {
            if (cacheKey !== null && this.#instances.get(cacheKey) === creation) this.#instances.delete(cacheKey);
            throw error;
        }
    }
    getEditor(path) {
        // Select the longest real extension match, then use the stable editor ID to break ties.
        if (typeof path !== "string" || !path) return null;
        const normalizedPath = path.toLowerCase();
        const matches = [];
        for (const [id, editor] of Object.entries(this.#editors)) {
            for (const extension of editor.extensions) {
                if (normalizedPath.endsWith(`.${extension.toLowerCase()}`)) matches.push({ id, extension, editor });
            }
        }
        matches.sort((a, b) => b.extension.length - a.extension.length || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
        return matches.length ? structuredClone(matches[0].editor) : null;
    }

    // methods private
    #validateDefinitionName(name) {
        // Keep the storage-key suffix constrained by the public definition naming rule.
        if (typeof name !== "string" || !DEFINITION_NAME_PATTERN.test(name)) throw new TypeError("Filesystem definition name is invalid.");
    }
    #normalizeProviderId(provider) {
        // Use the same scheme normalization for authored provider selections.
        if (typeof provider !== "string" || !provider.trim()) throw new TypeError("Filesystem provider must be a non-empty string.");
        return provider.trim().toLowerCase();
    }
    #validatePreviewUrl(canonicalUrl) {
        // Keep URL user information out of previews and connection test results.
        const url = new URL(canonicalUrl);
        if (url.username || url.password) throw new Error("Filesystem preview URLs cannot contain credentials.");
    }
    #formatValidationFailure(errors) {
        // Select the most specific validation detail using the same conventions as Services.
        const wrappers = new Set(["$ref", "anyOf", "oneOf", "allOf", "properties", "items", "false"]);
        const detail = errors?.findLast(error => error.instanceLocation && error.error && !wrappers.has(error.keyword)) ?? errors?.at(-1);
        return detail ? ` at '${detail.instanceLocation ?? "#"}': ${detail.error}` : "";
    }
    #getDiagnosticUrl(url) {
        // Remove URL user information before a provider identifier reaches diagnostics.
        try {
            const parsed = new URL(url);
            if (!parsed.username && !parsed.password) return url;
            parsed.username = "";
            parsed.password = "";
            return parsed.href;
        } catch {
            return url;
        }
    }
    #getProviderAuthentication(provider, Implementation) {
        // Providers without an authentication declaration use ordinary execution.
        const authentication = Implementation.authentication === undefined ? "none" : Implementation.authentication;
        if (!["none", "optional", "required"].includes(authentication)) {
            throw new Error(`Filesystem provider '${provider}' has an invalid authentication capability.`);
        }
        return authentication;
    }
    #validateAuthentication(provider, Implementation, connection) {
        // Refuse to construct a legacy credential-dependent provider with a different argument contract.
        if ("credentialsDefinition" in Implementation) {
            throw new Error(`Filesystem provider '${provider}' uses retired credentials. Update the provider and reconfigure its registrations.`);
        }
        const authentication = this.#getProviderAuthentication(provider, Implementation);
        if (connection !== null && authentication === "none") throw new Error(`Filesystem provider '${provider}' does not support Vault authentication.`);
        if (connection === null && authentication === "required") throw new Error(`Filesystem provider '${provider}' requires a Connection reference.`);
    }
    async #checkReference(connection) {
        // Omission means ordinary execution. All other references use the shared framework grammar.
        if (connection !== null) await readConnectionReference(connection, this.#config, this.#resolver);
    }
    #assertWritableDefinition(name) {
        if (this.#configured.has(name)) throw new Error(`Filesystem '${name}' is configured and read-only.`);
    }
    async #describeDefinition(name, stored) {
        // Older custom registrations did not record whether they depended on a Vault Secret.
        const configured = this.#configured.has(name);
        const value = configured ? this.#configured.get(name) : stored;
        if (value == null) return null;
        const definition = await this.#normalizeDefinition(value);
        const needsConnectionReview = !configured && value.connection === undefined &&
            !bundledProviders.has(this.#providers.get(definition.provider)?.implementation);
        return {...definition, source: configured ? "configured" : "preferences",
            ...(configured && stored != null && {conflict: true}), ...(needsConnectionReview && {needsConnectionReview: true})};
    }
    async #importProvider(providerId, definition, url = providerId) {
        // Import the implementation class before asking it to deserialize provider configuration.
        try {
            return (await import(definition.implementation)).default;
        } catch (cause) {
            this.#logger.error("Filesystems: provider import failed", {providerId});
            throw new Error(`Filesystem provider '${url}' could not import implementation '${definition.implementation}': ${cause.message}`, {cause});
        }
    }
    #getProviderOptionsDefinition(url, Implementation) {
        // Resolve and validate the provider-owned options definition once per materialization.
        let optionsDefinition;
        try {
            optionsDefinition = Implementation?.optionsDefinition;
        } catch (cause) {
            throw new Error(`Filesystem provider '${url}' has an invalid static optionsDefinition: ${cause.message}`, {cause});
        }
        if (optionsDefinition === undefined) throw new Error(`Filesystem provider '${url}' must define a static optionsDefinition object.`);
        if (!optionsDefinition || typeof optionsDefinition !== "object" || Array.isArray(optionsDefinition)) {
            throw new Error(`Filesystem provider '${url}' has an invalid static optionsDefinition: expected an object.`);
        }
        return optionsDefinition;
    }
    #getProviderOptionsSchema(url, optionsDefinition) {
        // Resolve and compile the provider-owned options schema without validating a partial defaults object.
        let schema;
        try {
            schema = optionsDefinition.schema;
        } catch (cause) {
            throw new Error(`Filesystem provider '${url}' has an invalid static optionsDefinition.schema: ${cause.message}`, {cause});
        }
        if (schema === undefined) throw new Error(`Filesystem provider '${url}' must define static optionsDefinition.schema.`);
        if (!schema || typeof schema !== "object" || Array.isArray(schema)) {
            throw new Error(`Filesystem provider '${url}' has an invalid static optionsDefinition.schema: expected a JSON Schema object.`);
        }
        try {
            this.#jsonValidator.validate({}, schema);
        } catch (cause) {
            throw new Error(`Filesystem provider '${url}' has an invalid static optionsDefinition.schema: ${cause.message}`, {cause});
        }
        return schema;
    }
    #parseProviderUrl(url, diagnosticUrl, optionsDefinition) {
        // Require provider-owned URL deserialization to return one declarative options object.
        let parseUrl;
        try {
            parseUrl = optionsDefinition.parseUrl;
        } catch (cause) {
            throw new Error(`Filesystem provider '${diagnosticUrl}' has an invalid static optionsDefinition.parseUrl: ${cause.message}`, {cause});
        }
        if (parseUrl === undefined) throw new Error(`Filesystem provider '${diagnosticUrl}' must define static optionsDefinition.parseUrl().`);
        if (typeof parseUrl !== "function") throw new Error(`Filesystem provider '${diagnosticUrl}' has an invalid static optionsDefinition.parseUrl: expected a function.`);

        let options;
        try {
            options = optionsDefinition.parseUrl(url);
        } catch (cause) {
            throw new Error(`Filesystem provider '${diagnosticUrl}' static optionsDefinition.parseUrl() failed: ${cause.message}`, {cause});
        }
        if (!options || typeof options !== "object" || Array.isArray(options)) {
            throw new Error(`Filesystem provider '${diagnosticUrl}' static optionsDefinition.parseUrl() must return a non-null options object.`);
        }

        try {
            return structuredClone(options);
        } catch (cause) {
            throw new Error(`Filesystem provider '${diagnosticUrl}' static optionsDefinition.parseUrl() returned options that cannot be cloned: ${cause.message}`, {cause});
        }
    }
    #mergeProviderOptions(definition, parsedOptions) {
        // Merge private snapshots so URL-derived configuration wins without mutating authored defaults.
        return {...structuredClone(definition.options ?? {}), ...structuredClone(parsedOptions)};
    }
    #validateProviderOptions(url, optionsDefinition, options) {
        // Require the definition-owned configuration schema before URL projection or construction.
        if (Object.hasOwn(options, "connection")) throw new TypeError("Place the Connection reference on the Filesystem definition, outside provider options.");
        const schema = this.#getProviderOptionsSchema(url, optionsDefinition);

        // Validate the merged declarative configuration before projecting its canonical URL.
        let result;
        try {
            result = this.#jsonValidator.validate(options, schema);
        } catch (cause) {
            throw new Error(`Filesystem provider '${url}' has an invalid static optionsDefinition.schema: ${cause.message}`, {cause});
        }
        if (!result.valid) {
            throw new Error(`Invalid Filesystem provider options for '${url}'${this.#formatValidationFailure(result.errors)}.`, {cause: result.errors});
        }
    }
    #getProviderUrl(url, optionsDefinition, options) {
        // Project validated configuration into the single canonical runtime URL.
        let getUrl;
        try {
            getUrl = optionsDefinition.getUrl;
        } catch (cause) {
            throw new Error(`Filesystem provider '${url}' has an invalid static optionsDefinition.getUrl: ${cause.message}`, {cause});
        }
        if (getUrl === undefined) throw new Error(`Filesystem provider '${url}' must define static optionsDefinition.getUrl().`);
        if (typeof getUrl !== "function") throw new Error(`Filesystem provider '${url}' has an invalid static optionsDefinition.getUrl: expected a function.`);

        let canonicalUrl;
        try {
            canonicalUrl = optionsDefinition.getUrl(structuredClone(options));
        } catch (cause) {
            throw new Error(`Filesystem provider '${url}' static optionsDefinition.getUrl() failed: ${cause.message}`, {cause});
        }
        if (typeof canonicalUrl !== "string" || !canonicalUrl.trim()) {
            throw new Error(`Filesystem provider '${url}' static optionsDefinition.getUrl() must return a non-empty string.`);
        }
        return canonicalUrl;
    }
    async #createProvider(providerId, options, Implementation, connection) {
        // Log instance materialization with the scheme only.
        try {
            const provider = this.#constructProvider(options, Implementation, connection);
            this.#logger.debug("Filesystems: provider initialized", {providerId});
            return provider;
        } catch (error) {
            this.#logger.error("Filesystems: provider initialization failed", {providerId});
            throw error;
        }
    }
    #constructProvider(options, Implementation, connection) {
        // Resolve provider dependencies lazily and construct from private configuration snapshots.
        const services = this.#services;
        const dependencies = new Proxy({}, {
            get(target, property) {
                if (property === "services") return services;
                return typeof property === "string" ? services.resolve(property) : undefined;
            }
        });
        // Bind the qualified reference to this instance and resolve AuthenticatedFetch only when it sends a request.
        const request = connection === null ? (url, init) => fetch(url, init)
            : (url, init) => services.resolve("authenticatedFetch").fetch(url, {...init, connection});
        return new Implementation(dependencies, structuredClone(options), Object.freeze({request, authenticated: connection !== null}));
    }
    #getScheme(url) {
        // Treat provider identity as a domain URL and dispatch only by its normalized scheme.
        return url.match(/^([A-Za-z][A-Za-z0-9+.-]*):/)?.[1].toLowerCase() ?? null;
    }
    #getCacheKey(url, Implementation) {
        // Raw URL opening uses provider-defined canonical URL identity independently from named registration identity.
        let getCacheKey;
        try {
            getCacheKey = Implementation?.getCacheKey;
        } catch (cause) {
            throw new Error(`Filesystem provider '${url}' has an invalid static getCacheKey: ${cause.message}`, {cause});
        }
        if (getCacheKey === undefined) return null;
        if (typeof getCacheKey !== "function") throw new Error(`Filesystem provider '${url}' has an invalid static getCacheKey: expected a function.`);
        let cacheKey;
        try {
            cacheKey = getCacheKey.call(Implementation, url);
        } catch (cause) {
            throw new Error(`Filesystem provider '${url}' static getCacheKey failed: ${cause.message}`, {cause});
        }
        if (cacheKey === null) return null;
        if (typeof cacheKey !== "string" || !cacheKey) {
            throw new Error(`Filesystem provider '${url}' static getCacheKey must return a non-empty string or null.`);
        }
        return cacheKey;
    }
    #notifyDefinitionsChanged(name, action) {
        // Keep committed persistence successful when a notification listener fails.
        try { this.#bus?.emit("filesystems:definitions-changed", {name, action}); }
        catch {
            this.#logger.warn("Filesystems: change notification failed", {action});
        }
    }
    async #normalizeDefinition(definition) {
        // Normalize the persisted shape without mutating the caller or retaining non-domain fields.
        if (!definition || typeof definition !== "object" || Array.isArray(definition)) {
            throw new TypeError("Filesystem definition must be a non-null object.");
        }
        this.#validateDefinitionName(definition.name);
        if (Object.hasOwn(definition, "credentials")) throw new TypeError("Filesystem credentials are retired. Configure a Vault Connection reference.");
        if (definition.label !== undefined && typeof definition.label !== "string") {
            throw new TypeError("Filesystem definition label must be a string.");
        }
        if (definition.description !== undefined && typeof definition.description !== "string") {
            throw new TypeError("Filesystem definition description must be a string.");
        }
        if (typeof definition.provider !== "string" || !definition.provider.trim()) {
            throw new TypeError("Filesystem definition provider must be a non-empty string.");
        }
        const sourceOptions = definition.options === undefined ? {} : definition.options;
        if (!sourceOptions || typeof sourceOptions !== "object" || Array.isArray(sourceOptions)) {
            throw new TypeError("Filesystem definition options must be a non-null object.");
        }

        let ownOptions;
        try {
            ownOptions = structuredClone(sourceOptions);
        } catch (cause) {
            throw new TypeError(`Filesystem definition options cannot be cloned: ${cause.message}`, {cause});
        }
        const provider = definition.provider.trim().toLowerCase();
        const connection = definition.connection === undefined ? null : definition.connection;
        await this.#checkReference(connection);
        return {
            name: definition.name,
            label: definition.label?.trim() ? definition.label : "",
            description: definition.description?.trim() || "",
            provider,
            connection,
            options: ownOptions
        };
    }

    async #resolveDefinition({provider, options: ownOptions, connection}) {
        // Apply provider-specific validation without resolving the referenced Vault entities.
        const resolved = await this.#resolveProviderOptions(provider, ownOptions);
        this.#validateAuthentication(provider, resolved.Implementation, connection);
        this.#getCanonicalUrl(provider, resolved.optionsDefinition, resolved.options);
        return resolved;
    }

    async #resolveProviderOptions(provider, ownOptions) {
        // Resolve the selected provider and validate its effective options.
        if (!ownOptions || typeof ownOptions !== "object" || Array.isArray(ownOptions)) {
            throw new TypeError("Filesystem provider options must be a non-null object.");
        }
        const providerDefinition = this.#providers.get(provider);
        if (!providerDefinition) throw new Error(`Filesystem provider not found: ${provider}`);
        const options = this.#mergeProviderOptions(providerDefinition, ownOptions);
        const Implementation = await this.#importProvider(provider, providerDefinition);
        const optionsDefinition = this.#getProviderOptionsDefinition(provider, Implementation);
        this.#validateProviderOptions(provider, optionsDefinition, options);
        return {Implementation, options, optionsDefinition};
    }

    #getCanonicalUrl(provider, optionsDefinition, options) {
        // Require the canonical URL to dispatch back to the selected provider.
        const canonicalUrl = this.#getProviderUrl(provider, optionsDefinition, options);
        if (this.#getScheme(canonicalUrl) !== provider) {
            throw new Error(`Filesystem provider '${provider}' generated a URL for a different provider: ${canonicalUrl}`);
        }
        return canonicalUrl;
    }
}
