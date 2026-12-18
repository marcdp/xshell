import {discover, oidcOptions, optionsSchema} from "../utils/oidc.js";
import {createRemoteJWKSet, jwtVerify} from "../vendor/jose/jose.js";
import {provisioning} from "./provisioning.js";

const algorithms = ["RS256", "RS384", "RS512", "PS256", "PS384", "PS512", "ES256", "ES384", "ES512", "EdDSA", "Ed25519"];
const displayClaims = ["name", "preferred_username", "given_name", "family_name", "email"];

// class
export default class OidcAccountProvider {
    // options schema
    static optionsSchema = optionsSchema;

    // fields
    #options;
    #validator;

    // ctor
    constructor(services, options) {
        // Use the owning worker's deployment and the registered Provider options.
        this.#options = oidcOptions(options, services.resolve("deployment"));
        this.#validator = services.resolve("jsonValidator");
    }

    // methods
    async create({input, signal}) {
        // Verify identity and obtain any requested resources before giving Accounts a publication plan.
        const metadata = await this.#verify(input, signal);
        const {provisioningUrl} = this.#options;
        const provision = provisioningUrl && await provisioning(provisioningUrl, input, this.#validator, signal);
        return {metadata:{...metadata, name:"oidc-" + crypto.randomUUID()}, ...(provision && {provision})};
    }

    async manage(account, {input, signal}) {
        // Bind reauthentication to the original owner and the revision observed when the Page opened.
        const original = await account.getInfo();
        if (input?.expectedRevision !== original.revision) throw new Error("The Account changed before reauthentication.");
        const {issuer, subject, label, claims} = await this.#verify(input, signal);
        if (issuer !== original.issuer || subject !== original.subject) throw new Error("Sign in with the original identity for this Account.");

        // Recheck identity after verification. The update also compares the revision in the writing transaction.
        const current = await account.getInfo();
        if (current.revision !== original.revision || current.issuer !== issuer || current.subject !== subject) {
            throw new Error("The Account changed during reauthentication.");
        }
        signal.throwIfAborted();
        await account.update({label, claims}, {expectedRevision:original.revision});
        return true;
    }

    // methods private
    async #verify(input, signal) {
        // Treat the nonce as attempt context. Only verification keys discovered through the configured issuer are trusted.
        signal.throwIfAborted();
        const {idToken, nonce, accessToken} = input ?? {};
        if (typeof idToken !== "string" || !idToken || typeof nonce !== "string" || !nonce.trim()) throw new Error("Missing OpenID Connect evidence.");
        const {authority, clientId} = this.#options;
        const metadata = await discover(this.#options, signal);
        const advertised = metadata.id_token_signing_alg_values_supported;
        const allowed = advertised === undefined ? ["RS256"] : algorithms.filter(algorithm => Array.isArray(advertised) && advertised.includes(algorithm));
        if (!allowed.length) throw new Error("No supported OpenID Connect signing algorithm.");
        const keys = createRemoteJWKSet(new URL(metadata.jwks_uri), {timeoutDuration:15_000});
        const {payload} = await jwtVerify(idToken, keys, {issuer:authority, audience:clientId, algorithms:allowed,
            requiredClaims:["sub", "iat", "exp", "nonce"], maxTokenAge:"5 minutes", clockTolerance:30});
        signal.throwIfAborted();

        // Require an explicit authorized party for tokens issued to multiple clients.
        const {iss:issuer, sub:subject, aud, azp} = payload;
        if (payload.nonce !== nonce || typeof subject !== "string" || !subject.trim() ||
            (azp !== undefined || Array.isArray(aud) && aud.length > 1) && azp !== clientId) {
            throw new Error("Invalid OpenID Connect account.");
        }

        // Project a small informational claim set and exclude any reflected credentials.
        const confidential = [idToken, accessToken].filter(value => typeof value === "string" && value);
        const safe = value => !confidential.some(credential => value.includes(credential));
        if (!safe(issuer) || !safe(subject)) throw new Error("Invalid OpenID Connect identity.");
        const claims = [];
        for (const type of displayClaims) {
            const value = payload[type];
            if (typeof value === "string" && value.trim() && safe(value)) claims.push({type, value});
        }
        if (claims.some(claim => claim.type === "email") && typeof payload.email_verified === "boolean") {
            claims.push({type:"email_verified", value:String(payload.email_verified)});
        }
        const label = claims.find(claim => claim.type === "name" || claim.type === "preferred_username")?.value ?? "OpenID Connect";
        return {issuer, subject, claims, label};
    }
}
