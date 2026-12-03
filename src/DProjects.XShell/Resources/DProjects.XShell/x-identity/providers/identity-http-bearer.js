import {prepareRequest} from "../utils/request.js";
import {createOwnedSecret, isOwnedSecretName, removeOwnedSecret, requireOwnedSecret} from "../utils/secret-credentials.js";

const conflictingHeaders = ["authorization", "proxy-authorization", "cookie", "cookie2", "signature", "signature-input", "content-digest", "digest"];
const secretNamespace = "httpBearer";

function secretName(options) {
    // Accept a reference only. The Vault secret owns the token.
    if (typeof options.secret !== "string" || !options.secret.trim()) {
        throw new TypeError("A bearer Identity requires a named Vault secret.");
    }
    if (isOwnedSecretName(options.secret)) throw new TypeError("Select an independently managed Vault secret.");
    return options.secret;
}

function validateToken(token) {
    // Validate the same RFC 6750 bearer-token syntax for supplied and stored credentials.
    if (typeof token !== "string" || token.trim() !== token || !/^[A-Za-z0-9._~+\/-]+=*$/.test(token)) {
        throw new Error("Bearer credential is missing or invalid.");
    }
    return token;
}

// class
export default class HttpBearerProvider {
    // options definition
    static optionsDefinition = {
        schema: {
            type: "object",
            properties: {secret: {type: "string", title: "Secret", description: "Name of an existing Vault secret containing a bearer token.",
                minLength: 1, pattern: "\\S"}},
            additionalProperties: false
        }
    };

    // credentials definition
    static credentialsDefinition = {
        referenceOption: "secret",
        schema: {
            type: "object",
            required: ["token"],
            properties: {token: {type: "string", title: "Access token", minLength: 1, writeOnly: true}},
            additionalProperties: false
        }
    };

    // fields
    #services;
    #allowInsecureLocalhost;

    // ctor
    constructor({services, allowInsecureLocalhost}) {
        this.#services = services;
        this.#allowInsecureLocalhost = allowInsecureLocalhost;
    }

    // methods
    async create(metadata, options, credentials) {
        const config = await this.#createConfig(options, credentials);
        return {config, identity: this.#identity(metadata, config.secret)};
    }

    async restore(metadata, config) {
        // Check the reference without unlocking or decrypting the vault during restoration.
        const name = this.#reference(config);
        if (!await this.#services.resolve("vault").secrets.has(name)) throw new Error("Bearer credential is missing.");
        return this.#identity(metadata, name);
    }

    async remove(metadata, config, {retainedConfig} = {}) {
        // A shared reference remains independently owned.
        if (config.secret === retainedConfig?.secret) return;
        const name = this.#reference(config);
        if (config.owned) await removeOwnedSecret(this.#services.resolve("vault"), secretNamespace, name, "bearer");
    }

    async describe(config) {
        const name = this.#reference(config);
        return {options: config.owned ? {} : {secret: name}, credentialSource: config.owned ? "owned" : "reference",
            available: await this.#services.resolve("vault").secrets.has(name)};
    }

    async prepareUpdate(metadata, config, options, credentials) {
        const name = this.#reference(config);
        if (credentials === undefined && (options === undefined || !config.owned && options.secret === name)) return {config};
        // Validate the new source before retiring the previous credential.
        return {config: await this.#createConfig(options ?? {}, credentials), replacesCredential: true};
    }

    // methods private
    async #createConfig(options, credentials) {
        // Require exactly one source and store supplied tokens in a dedicated vault entry.
        const referenced = Object.hasOwn(options, "secret");
        if (referenced === (credentials !== undefined)) throw new TypeError("Bearer Identity requires exactly one credential source.");
        const vault = this.#services.resolve("vault");
        if (referenced) {
            const secret = secretName(options);
            validateToken(await vault.secrets.get(secret));
            return {secret};
        }
        const secret = await createOwnedSecret(vault, secretNamespace, validateToken(credentials.token));
        return {secret, owned: true};
    }

    #reference(config) {
        if (Object.keys(config).some(name => name !== "secret" && name !== "owned") || (config.owned !== undefined && typeof config.owned !== "boolean")) {
            throw new Error("Bearer Identity has invalid credential reference or ownership.");
        }
        return config.owned ? requireOwnedSecret(secretNamespace, config.secret, "bearer") : secretName(config);
    }

    #identity(metadata, name) {
        // Assemble a credential-free Identity and resolve the current secret on each request.
        const services = this.#services;
        const allowInsecureLocalhost = this.#allowInsecureLocalhost;
        return Object.freeze({
            ...metadata,
            async authenticate(request) {
                const prepared = prepareRequest(request, metadata.realm, allowInsecureLocalhost, {conflictingHeaders});
                const token = validateToken(await services.resolve("vault").secrets.get(name));
                prepared.signal.throwIfAborted();
                prepared.headers.set("Authorization", `Bearer ${token}`);
                return prepared;
            }
        });
    }
}
