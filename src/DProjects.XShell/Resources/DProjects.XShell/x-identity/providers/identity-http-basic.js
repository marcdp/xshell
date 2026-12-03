import {prepareRequest} from "../utils/request.js";
import {createOwnedSecret, removeOwnedSecret, requireOwnedSecret} from "../utils/secret-credentials.js";

const conflictingHeaders = ["authorization", "proxy-authorization", "cookie", "cookie2", "signature", "signature-input", "dpop"];
const controls = /[\x00-\x1f\x7f]/;
const encoder = new TextEncoder();
const secretNamespace = "httpBasic";

function validateCredentials(credentials) {
    // Keep whitespace and password colons while rejecting invalid Basic delimiters and character data.
    const {username, password} = credentials ?? {};
    if (typeof username !== "string" || !username || username.includes(":") || controls.test(username) || !username.isWellFormed() ||
        typeof password !== "string" || controls.test(password) || !password.isWellFormed()) {
        throw new TypeError("HTTP Basic requires a valid username and password.");
    }
    return {username, password};
}

function encodeCredentials({username, password}) {
    // Apply the RFC 7617 UTF-8 convention, then encode the bytes using standard Base64.
    const bytes = encoder.encode(`${username}:${password}`.normalize("NFC"));
    let binary = "";
    for (let offset = 0; offset < bytes.length; offset += 8192) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
    }
    return btoa(binary);
}

// class
export default class HttpBasicProvider {
    // options definition
    static optionsDefinition = {schema: {type: "object", properties: {}, additionalProperties: false}};

    // credentials definition
    static credentialsDefinition = {
        schema: {
            type: "object",
            required: ["username", "password"],
            properties: {
                username: {type: "string", title: "Username", minLength: 1},
                password: {type: "string", title: "Password", writeOnly: true, default: "", description: "An empty password is allowed."}
            },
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
        // Commit only the vault reference to Preferences through Principal.
        const value = validateCredentials(credentials);
        const secret = await createOwnedSecret(this.#services.resolve("vault"), secretNamespace, value);
        return {config: {secret}, identity: this.#identity(metadata, secret)};
    }

    async restore(metadata, config) {
        // A locked vault can confirm the credential name without decrypting its contents.
        const secret = requireOwnedSecret(secretNamespace, config.secret, "basic");
        if (!await this.#services.resolve("vault").secrets.has(secret)) throw new Error("HTTP Basic credential is missing.");
        return this.#identity(metadata, secret);
    }

    async remove(metadata, config, {retainedConfig} = {}) {
        if (config.secret === retainedConfig?.secret) return;
        await removeOwnedSecret(this.#services.resolve("vault"), secretNamespace, config.secret, "basic");
    }

    async describe(config) {
        const secret = requireOwnedSecret(secretNamespace, config.secret, "basic");
        return {options: {}, credentialSource: "owned", available: await this.#services.resolve("vault").secrets.has(secret)};
    }

    async prepareUpdate(metadata, config, options, credentials) {
        if (credentials === undefined) return {config};
        // Stage a replacement independently of the committed vault reference.
        requireOwnedSecret(secretNamespace, config.secret, "basic");
        const secret = await createOwnedSecret(this.#services.resolve("vault"), secretNamespace, validateCredentials(credentials));
        return {config: {secret}, replacesCredential: true};
    }

    // methods private
    #identity(metadata, secret) {
        // Keep only the reference in the Identity and retrieve current credentials after checking the request.
        const services = this.#services;
        const allowInsecureLocalhost = this.#allowInsecureLocalhost;
        return Object.freeze({
            ...metadata,
            async authenticate(request) {
                const prepared = prepareRequest(request, metadata.realm, allowInsecureLocalhost, {conflictingHeaders});
                const credentials = validateCredentials(await services.resolve("vault").secrets.get(secret));
                prepared.signal.throwIfAborted();
                prepared.headers.set("Authorization", `Basic ${encodeCredentials(credentials)}`);
                return prepared;
            }
        });
    }
}
