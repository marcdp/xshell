import {prepareRequest} from "../utils/request.js";

function secretName(options) {
    // Accept a reference only. The Secrets entry owns the token.
    if (Object.keys(options).length !== 1 || typeof options.secret !== "string" || !options.secret.trim()) {
        throw new TypeError("A bearer Identity requires a named Secrets entry.");
    }
    return options.secret;
}

async function getToken(secrets, name) {
    // Read through the vault's normal unlock flow and validate RFC 6750 bearer-token syntax.
    const token = await secrets.get(name);
    if (typeof token !== "string" || token.trim() !== token || !/^[A-Za-z0-9._~+\/-]+=*$/.test(token)) {
        throw new Error("Bearer credential is missing or invalid.");
    }
    return token;
}

export default class BearerProvider {
    #services;
    #allowInsecureLocalhost;

    constructor({services, allowInsecureLocalhost}) {
        this.#services = services;
        this.#allowInsecureLocalhost = allowInsecureLocalhost;
    }

    async create(metadata, options) {
        // Confirm the named credential before committing the Identity definition.
        const secret = secretName(options);
        await getToken(this.#services.resolve("secrets"), secret);
        return {config: {secret}, identity: this.#identity(metadata, secret)};
    }

    async restore(metadata, config) {
        // Check the reference without unlocking or decrypting the vault during restoration.
        const name = secretName(config);
        if (!await this.#services.resolve("secrets").has(name)) throw new Error("Bearer credential is missing.");
        return this.#identity(metadata, name);
    }

    #identity(metadata, name) {
        // Assemble a credential-free Identity and resolve the current secret on each request.
        const services = this.#services;
        const allowInsecureLocalhost = this.#allowInsecureLocalhost;
        return Object.freeze({
            ...metadata,
            async authenticate(request) {
                const prepared = prepareRequest(request, metadata.realm, allowInsecureLocalhost);
                const token = await getToken(services.resolve("secrets"), name);
                prepared.signal.throwIfAborted();
                prepared.headers.set("Authorization", `Bearer ${token}`);
                return prepared;
            }
        });
    }

    async remove() {
        // Named Secrets entries can be shared and are owned by the vault.
    }
}
