import {prepareRequest} from "../utils/request.js";
import {createOwnedSecret, removeOwnedSecret, requireOwnedSecret} from "../utils/secret-credentials.js";

const conflictingHeaders = ["authorization", "proxy-authorization", "cookie", "cookie2", "signature", "signature-input", "content-digest", "digest"];
const secretNamespace = "httpBearer";

function secretName(options) {
    // Accept a reference only. The Secrets entry owns the token.
    if (typeof options.secret !== "string" || !options.secret.trim()) {
        throw new TypeError("A bearer Identity requires a named Secrets entry.");
    }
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
            properties: {secret: {type: "string", title: "Secret", description: "Name of an existing Secrets entry containing a bearer token.",
                minLength: 1, pattern: "\\S"}},
            additionalProperties: false
        }
    };

    // credentials definition
    static credentialsDefinition = {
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
        // Require exactly one source and store supplied tokens in a dedicated vault entry.
        const referenced = Object.hasOwn(options, "secret");
        if (referenced === (credentials !== undefined)) throw new TypeError("Bearer Identity requires exactly one credential source.");
        const secrets = this.#services.resolve("secrets");
        let config;
        if (referenced) {
            const secret = secretName(options);
            validateToken(await secrets.get(secret));
            config = {secret};
        } else {
            const secret = await createOwnedSecret(secrets, secretNamespace, validateToken(credentials.token));
            config = {secret, owned: true};
        }
        return {config, identity: this.#identity(metadata, config.secret)};
    }

    async restore(metadata, config) {
        // Check the reference without unlocking or decrypting the vault during restoration.
        const name = this.#reference(config);
        if (!await this.#services.resolve("secrets").has(name)) throw new Error("Bearer credential is missing.");
        return this.#identity(metadata, name);
    }

    async remove(metadata, config) {
        // A shared reference remains independently owned.
        const name = this.#reference(config);
        if (config.owned) await removeOwnedSecret(this.#services.resolve("secrets"), secretNamespace, name);
    }

    // methods private
    #reference(config) {
        if (Object.keys(config).some(name => name !== "secret" && name !== "owned") || (config.owned !== undefined && typeof config.owned !== "boolean")) {
            throw new Error("Bearer Identity has invalid credential reference or ownership.");
        }
        return config.owned ? requireOwnedSecret(secretNamespace, config.secret) : secretName(config);
    }

    #identity(metadata, name) {
        // Assemble a credential-free Identity and resolve the current secret on each request.
        const services = this.#services;
        const allowInsecureLocalhost = this.#allowInsecureLocalhost;
        return Object.freeze({
            ...metadata,
            async authenticate(request) {
                const prepared = prepareRequest(request, metadata.realm, allowInsecureLocalhost, {conflictingHeaders});
                const token = validateToken(await services.resolve("secrets").get(name));
                prepared.signal.throwIfAborted();
                prepared.headers.set("Authorization", `Bearer ${token}`);
                return prepared;
            }
        });
    }
}
