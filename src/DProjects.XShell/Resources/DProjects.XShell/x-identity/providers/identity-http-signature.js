import {base64, fingerprint} from "../utils/http-signature.js";
import KeyDatabase from "../utils/key-database.js";
import {prepareRequest} from "../utils/request.js";

const algorithm = {name: "ECDSA", namedCurve: "P-256"};
const conflictingHeaders = ["authorization", "proxy-authorization", "cookie", "cookie2", "signature", "signature-input", "content-digest", "digest"];

function checkReference(config) {
    // Validate the persisted credential reference before using it as a storage key.
    if (!config || typeof config.key !== "string" || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(config.key) ||
        typeof config.fingerprint !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(config.fingerprint)) {
        throw new Error("HTTP Message Signature Identity has an invalid credential reference.");
    }
}

function matchesKey(key, type, extractable, usage) {
    return key instanceof CryptoKey && key.type === type && key.extractable === extractable && key.algorithm.name === algorithm.name &&
        key.algorithm.namedCurve === algorithm.namedCurve && key.usages.length === 1 && key.usages[0] === usage;
}

async function exportPublicKey(publicKey, format) {
    if (format === "jwk") return crypto.subtle.exportKey("jwk", publicKey);
    if (format !== "pem") throw new TypeError("Public key format must be 'jwk' or 'pem'.");
    const spki = base64(await crypto.subtle.exportKey("spki", publicKey));
    return `-----BEGIN PUBLIC KEY-----\n${spki.match(/.{1,64}/g).join("\n")}\n-----END PUBLIC KEY-----\n`;
}

// class
class HttpSignatureIdentity {
    // fields
    #publicKey;
    #sign;
    #allowInsecureLocalhost;

    // ctor
    constructor(metadata, publicKey, keyId, sign, allowInsecureLocalhost) {
        // Expose public metadata only and keep signing access behind the provider.
        Object.assign(this, metadata, {fingerprint: keyId});
        this.#publicKey = publicKey;
        this.#sign = sign;
        this.#allowInsecureLocalhost = allowInsecureLocalhost;
        Object.freeze(this);
    }

    // methods
    async authenticate(request) {
        const prepared = prepareRequest(request, this.realm, this.#allowInsecureLocalhost, {conflictingHeaders});
        return this.#sign(prepared);
    }

    async exportPublicKey(format) {
        // Export only the public key in the caller's requested representation.
        return exportPublicKey(this.#publicKey, format);
    }
}

// class
export default class HttpSignatureProvider {
    // options definition
    static optionsDefinition = {schema: {type: "object", properties: {}, additionalProperties: false}, generatesPublicKey: true};

    // fields
    #database;
    #services;
    #allowInsecureLocalhost;

    // ctor
    constructor({services, allowInsecureLocalhost}) {
        this.#database = new KeyDatabase(services);
        this.#services = services;
        this.#allowInsecureLocalhost = allowInsecureLocalhost;
    }

    // methods
    async create(metadata, options) {
        // Generate a separate key pair and commit its native CryptoKeys before publishing the definition.
        if (Object.keys(options).length) throw new TypeError("The httpSignature provider does not accept additional creation options.");
        const pair = await crypto.subtle.generateKey(algorithm, false, ["sign", "verify"]);
        const config = {key: crypto.randomUUID(), fingerprint: await fingerprint(pair.publicKey)};
        await this.#database.add(config.key, pair);
        return {config, identity: this.#identity(metadata, config, pair.publicKey)};
    }

    async restore(metadata, config) {
        // Treat lost or changed key material as an error without generating a new credential.
        checkReference(config);
        const {publicKey} = await this.#readKeys(config);
        return this.#identity(metadata, config, publicKey);
    }

    async remove(metadata, config) {
        // Only this provider owns the pair referenced by its persisted definition.
        checkReference(config);
        await this.#database.delete(config.key);
    }

    async describe(config, detail) {
        // Share key validation and expose formats only for the public key in the detail view.
        checkReference(config);
        const {publicKey} = await this.#readKeys(config);
        const result = {options: {}, credentialSource: "generated", available: true};
        if (detail) result.publicKey = {
            fingerprint: config.fingerprint, pem: await exportPublicKey(publicKey, "pem"), jwk: await exportPublicKey(publicKey, "jwk")
        };
        return result;
    }

    // methods private
    #identity(metadata, config, publicKey) {
        return new HttpSignatureIdentity(metadata, publicKey, config.fingerprint, request => this.#sign(request, config), this.#allowInsecureLocalhost);
    }

    async #sign(request, config) {
        // Resolve the shared signer from the active framework generation and keep using Identity's own key store.
        const {privateKey} = await this.#readKeys(config);
        const {xshell} = this.#services.resolve("config");
        const resolver = this.#services.resolve("resolver");
        const resource = resolver.resolve(`esm:${xshell.assets.path}/utils/http-signature.js`);
        const {signRequest} = await import(resource.url);
        return signRequest(request, privateKey, config.fingerprint);
    }

    async #readKeys(config) {
        // Read again at signing time so an old Identity reference cannot use a removed private key.
        const pair = await this.#database.get(config.key);
        if (!matchesKey(pair?.privateKey, "private", false, "sign") || !matchesKey(pair?.publicKey, "public", true, "verify") ||
            await fingerprint(pair.publicKey) !== config.fingerprint) {
            throw new Error("HTTP Message Signature Identity credential is missing or damaged.");
        }
        return pair;
    }
}
