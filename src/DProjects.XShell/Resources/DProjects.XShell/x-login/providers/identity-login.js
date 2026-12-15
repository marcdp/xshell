import LoginClient from "../utils/login-client.js";
import MeClient from "../utils/me-client.js";

// consts
const connectionName = "login-bearer";
const secretPrefix = "login-credential-details-";
const secretDescription = "Login credential details: ";
const referencePattern = /^Login credential details: (login-credential-details-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})(?![\s\S])/u;
const displayClaims = new Set(["name", "preferred_username", "given_name", "family_name", "email"]);

// class
export default class LoginIdentityProvider {
    // options schema
    static optionsSchema = {
        type:"object", additionalProperties:false, required:["endpoint", "meEndpoint", "resource"],
        properties:{endpoint:{type:"string", minLength:1}, meEndpoint:{type:"string", minLength:1}, resource:{type:"string", minLength:1}}
    };

    // fields
    #services;
    #endpoint;
    #me;
    #resource;

    // ctor
    constructor(services, {endpoint, meEndpoint, resource}) {
        // Admit the three destinations before the provider can start an authentication workflow.
        try {
            new LoginClient({endpoint});
            new LoginClient({endpoint:resource});
            this.#me = new MeClient({endpoint:meEndpoint});
        } catch {
            throw new TypeError("Invalid Login Identity Provider destinations.");
        }
        const {origin} = new URL(endpoint);
        if (new URL(meEndpoint).origin !== origin || new URL(resource).origin !== origin) {
            throw new TypeError("Login Identity Provider destinations must share one HTTPS origin.");
        }
        this.#endpoint = endpoint;
        this.#resource = resource;
        this.#services = services;
    }

    // methods
    async create({signal}) {
        // Return a pending Identity draft. The Identities service owns publication and rollback.
        const realm = await this.#realm(signal);
        const authentication = await this.#authenticate("Create Identity", signal);
        if (!authentication) return;
        const {metadata} = authentication;
        let issued = authentication.tokens;
        return {metadata:{...metadata, name:"login-" + crypto.randomUUID()}, provision:async (identity, {signal}) => {
            // Hand the credentials to the one pending provisioning operation.
            const tokens = issued;
            issued = undefined;
            const secret = await this.#storeCredentialDetails(identity, tokens, {signal});
            await identity.connections.create(connectionName, {label:"Login API", description:secretDescription + secret,
                realm, authType:"httpBearer", authInfo:{token:tokens.access.value}});
            signal.throwIfAborted();
        }};
    }

    async manage(identity, {signal}) {
        // Observe the exact Identity and Connection before authentication so obsolete workflows cannot replace them.
        const realm = await this.#realm(signal);
        const info = await identity.getInfo();
        if (!info?.issuer?.trim() || !info.subject?.trim()) throw new Error("The Identity has no associated Login account.");
        const connection = await identity.connections.getInfo(connectionName);
        const oldSecretName = referencePattern.exec(connection?.description)?.[1];
        if (!oldSecretName || connection.authType !== "httpBearer" || connection.realm !== realm) {
            throw new Error("The Identity's Login Connection is unavailable or its destination changed.");
        }
        // Keep all management reads and writes in the Vault session that admitted the Connection.
        const session = this.#services.resolve("vault").sessionSignal;
        const active = AbortSignal.any([signal, session]);
        const access = {signal:active, interactive:false};
        const oldSecret = await identity.secrets.getInfo(oldSecretName, access);
        if (!oldSecret) throw new Error("The Identity's Login credential details are unavailable.");

        // Confirm the original account before writing any resources or descriptive metadata.
        const authentication = await this.#authenticate("Reauthenticate Identity", active);
        if (!authentication) return;
        const {metadata, tokens} = authentication;
        if (metadata.issuer !== info.issuer || metadata.subject !== info.subject) {
            throw new Error("Sign in with the original account for this Identity.");
        }
        active.throwIfAborted();
        const current = await identity.getInfo();
        if (current?.revision !== info.revision || current.issuer !== info.issuer || current.subject !== info.subject) {
            throw new Error("The Identity changed during authentication.");
        }
        const currentConnection = await identity.connections.getInfo(connectionName, access);
        if (currentConnection?.id !== connection.id || currentConnection.revision !== connection.revision) {
            throw new Error("The Identity's Login Connection changed during authentication.");
        }
        const currentSecret = await identity.secrets.getInfo(oldSecretName, access);
        if (currentSecret?.id !== oldSecret.id || currentSecret.revision !== oldSecret.revision) {
            throw new Error("The Identity's Login credential details changed during authentication.");
        }

        // Switch both the token and its Secret reference in the same revision-checked Connection write.
        const secret = await this.#storeCredentialDetails(identity, tokens, access);
        await identity.connections.update(connectionName, {authInfo:{token:tokens.access.value}, description:secretDescription + secret},
            {...this.#preconditions(connection), ...access});
        active.throwIfAborted();
        await identity.secrets.remove(oldSecretName, {...this.#preconditions(oldSecret), ...access});
        active.throwIfAborted();
        await identity.update(metadata, {expectedRevision:info.revision});
        active.throwIfAborted();
        return true;
    }

    // methods private
    async #realm(signal) {
        // Resolve the framework helper across module generations through the ordinary resource loader.
        signal.throwIfAborted();
        const {xshell:{assets:{path}}} = this.#services.resolve("config");
        const normalizeRealm = await this.#services.resolve("loader").load("esm:" + path + "/services/vault/connections/realm.js");
        signal.throwIfAborted();
        return normalizeRealm(this.#resource);
    }

    async #authenticate(label, signal) {
        // The outer workflow signal governs account discovery after the Login Page closes.
        signal.throwIfAborted();
        const authentication = await this.#services.resolve("login").authenticate({endpoint:this.#endpoint, label, signal});
        signal.throwIfAborted();
        if (!authentication) return;
        const {tokens} = authentication.response;
        if (!tokens?.access) throw new Error("Login did not issue an access credential for this account.");
        const account = await this.#me.getIdentity(tokens.access.value, {signal});
        signal.throwIfAborted();
        return {metadata:this.#accountMetadata(account, tokens), tokens};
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

    async #storeCredentialDetails(identity, tokens, {signal, interactive = true}) {
        // Give each issuance its own Secret so changing the Connection can publish the pair together.
        const name = secretPrefix + crypto.randomUUID();
        signal.throwIfAborted();
        await identity.secrets.set(name, {accessExpiresAt:tokens.access.expiresAt, ...(tokens.refresh && {refresh:tokens.refresh})},
            {label:"Login credential details", createOnly:true, interactive, signal});
        signal.throwIfAborted();
        return name;
    }

    #preconditions({id, revision}) {
        // Bind a resource write to the observed record and revision.
        return {expectedId:id, expectedRevision:revision};
    }
}
