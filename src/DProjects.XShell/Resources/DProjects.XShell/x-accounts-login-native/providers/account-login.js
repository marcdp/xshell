import LoginClient from "../utils/login-client.js";
import MeClient from "../utils/me-client.js";

// consts
const connectionName = "login-bearer";
const displayClaims = new Set(["name", "preferred_username", "given_name", "family_name", "email"]);

// class
export default class LoginAccountProvider {
    // options schema
    static optionsSchema = {
        type:"object", additionalProperties:false, required:["endpoint", "meEndpoint", "resource"],
        properties:{endpoint:{type:"string", minLength:1}, meEndpoint:{type:"string", minLength:1}, resource:{type:"string", minLength:1}}
    };

    // fields
    #login;
    #me;
    #realm;
    #refreshEndpoint;

    // ctor
    constructor(services, {endpoint, meEndpoint, resource}) {
        // Admit the three destinations and use the owning Accounts generation's realm rules.
        try {
            this.#login = new LoginClient({endpoint});
            this.#me = new MeClient({endpoint:meEndpoint});
            new LoginClient({endpoint:resource});
            this.#realm = services.resolve("normalizeRealm")(resource);
            this.#refreshEndpoint = new URL("refresh", endpoint.replace(/\/?$/u, "/")).href;
        } catch {
            throw new TypeError("Invalid Login Account Provider destinations.");
        }
        const {origin} = new URL(endpoint);
        if (new URL(meEndpoint).origin !== origin || new URL(this.#realm).origin !== origin) {
            throw new TypeError("Login Account Provider destinations must share one HTTPS origin.");
        }
    }

    // methods
    async create({input, signal}) {
        // Verify the identity before reserving an Account. Accounts owns publication and rollback.
        const {metadata, authInfo} = await this.#authenticate(input?.tokens, signal);
        const realm = this.#realm;
        return {metadata:{...metadata, name:"login-" + crypto.randomUUID()}, async provision(account, {signal}) {
            // Write the credentials only through the pending Account handle.
            await account.connections.create(connectionName, {label:"Login API", realm, authType:"httpBearer", authInfo, signal});
        }};
    }

    async manage(account, {input, signal}) {
        // Read authoritative snapshots before verifying the new credentials.
        const info = await account.getInfo();
        if (!info.issuer?.trim() || !info.subject?.trim()) throw new Error("The Account has no associated Login identity.");
        const connection = await account.connections.getInfo(connectionName, {interactive:false, signal});
        if (connection?.authType !== "httpBearer" || connection.realm !== this.#realm) {
            throw new Error("The Account's Login Connection is unavailable or its destination changed.");
        }
        const expected = input?.expected;
        if (expected !== undefined && (expected?.accountRevision !== info.revision ||
            expected.connectionId !== connection.id || expected.connectionRevision !== connection.revision)) {
            throw new Error("The Account or its Login Connection changed during sign-in.");
        }

        // Match the exact original identity and use the snapshots as mutation preconditions.
        const {metadata, authInfo} = await this.#authenticate(input?.tokens, signal);
        if (metadata.issuer !== info.issuer || metadata.subject !== info.subject) {
            throw new Error("Sign in with the original identity for this Account.");
        }
        const current = await account.getInfo();
        if (current.revision !== info.revision || current.issuer !== info.issuer || current.subject !== info.subject) {
            throw new Error("The Account changed during authentication.");
        }
        await account.connections.update(connectionName, {authInfo},
            {expectedId:connection.id, expectedRevision:connection.revision, signal, interactive:false});

        // Refresh display metadata when possible. The committed credentials determine success.
        const {label, claims} = metadata;
        if (!signal.aborted && (label !== info.label || JSON.stringify(claims) !== JSON.stringify(info.claims))) {
            try { await account.update({label, claims}, {expectedRevision:info.revision}, {bestEffort:true}); }
            catch { /* Display metadata can be refreshed on a later sign-in. */ }
        }
        return true;
    }

    // methods private
    async #authenticate(tokens, signal) {
        // Use the existing protocol validators across the document-to-worker boundary.
        signal.throwIfAborted();
        this.#login.validateCredentials(tokens);
        const identity = await this.#me.getIdentity(tokens.access.value, {signal});
        signal.throwIfAborted();
        return {metadata:this.#accountMetadata(identity, tokens), authInfo:this.#credentials(tokens)};
    }

    #accountMetadata(account, tokens) {
        // Keep exact account identifiers and a small set of display claims, excluding reflected credentials.
        const confidential = [tokens.access.value, tokens.refresh?.value].filter(Boolean);
        const safe = value => !confidential.some(credential => value.includes(credential));
        const {issuer, subject} = account;
        if (!issuer?.trim() || !subject?.trim() || !safe(issuer) || !safe(subject)) {
            throw new Error("MeEndpoint must supply a stable issuer and subject.");
        }
        const claims = account.claims.filter(({type, value}) =>
            displayClaims.has(type) && value.length <= 256 && value.trim() && !/[\p{Cc}\p{Cf}]/u.test(value) && safe(value));
        const label = claims.find(claim => claim.type === "name")?.value ??
            claims.find(claim => claim.type === "preferred_username")?.value ?? "Login account";
        return {issuer, subject, label, claims};
    }

    #credentials({access, refresh}) {
        // Project only issued credential fields into the Connection's confidential configuration.
        return {token:access.value, expiresAt:access.expiresAt,
            ...(refresh && {refresh:{value:refresh.value, expiresAt:refresh.expiresAt,
                endpoint:this.#refreshEndpoint}})};
    }
}
