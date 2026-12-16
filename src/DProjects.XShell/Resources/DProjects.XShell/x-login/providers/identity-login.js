import LoginClient from "../utils/login-client.js";
import MeClient from "../utils/me-client.js";

// consts
const connectionName = "login-bearer";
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
    async create({signal, providerId}) {
        // Return a pending Identity draft. The Identities service owns publication and rollback.
        const realm = await this.#realm(signal);
        const authentication = await this.#authenticate(providerId, signal);
        if (!authentication) return;
        const {metadata} = authentication;
        let issued = this.#credentials(authentication.tokens);
        return {metadata:{...metadata, name:"login-" + crypto.randomUUID()}, provision:async (identity, {signal}) => {
            // Hand the credentials to the one pending provisioning operation.
            const authInfo = issued;
            issued = undefined;
            signal.throwIfAborted();
            await identity.connections.create(connectionName, {label:"Login API", realm, authType:"httpBearer", authInfo, signal});
            signal.throwIfAborted();
        }};
    }

    async manage(identity, {signal, providerId}) {
        // Observe the exact Identity and Connection before authentication so obsolete workflows cannot replace them.
        const realm = await this.#realm(signal);
        const info = await identity.getInfo();
        if (!info?.issuer?.trim() || !info.subject?.trim()) throw new Error("The Identity has no associated Login account.");
        const connection = await identity.connections.getInfo(connectionName);
        if (connection?.authType !== "httpBearer" || connection.realm !== realm) {
            throw new Error("The Identity's Login Connection is unavailable or its destination changed.");
        }
        // Keep all management reads and writes in the Vault session that admitted the Connection.
        const session = this.#services.resolve("vault").sessionSignal;
        const active = AbortSignal.any([signal, session]);

        // Confirm the original account before writing any resources or descriptive metadata.
        const authentication = await this.#authenticate(providerId, active);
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
        // Replace the complete encrypted credential set in one revision-checked Connection write.
        active.throwIfAborted();
        await identity.connections.update(connectionName, {authInfo:this.#credentials(tokens)},
            {expectedId:connection.id, expectedRevision:connection.revision, signal:active, interactive:false});

        // A metadata conflict cannot undo or invalidate the committed credentials.
        if (!active.aborted) {
            try { await identity.update(metadata, {expectedRevision:info.revision}); }
            catch { /* Informational metadata can be refreshed on a later sign-in. */ }
        }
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

    async #authenticate(providerId, signal) {
        // Keep the dialog result private until Navigation acknowledges successful closure.
        signal.throwIfAborted();
        let accepting = true, authentication, tokens;
        const retire = () => {
            accepting = false;
            authentication = undefined;
        };
        signal.addEventListener("abort", retire, {once:true});
        try {
            const completed = await this.#services.resolve("navigation").navigate({
                href:"page:x-login:/pages/login.js",
                params:{provider:providerId},
                open:"dialog",
                context:{providerId, signal, onAuthenticated(result, {signal:deliverySignal}) {
                    // Acknowledge only the first delivery while both lifetimes permit it.
                    if (!accepting || signal.aborted || deliverySignal.aborted || authentication !== undefined) return false;
                    authentication = result;
                    return true;
                }}
            });
            signal.throwIfAborted();
            if (completed !== true) return;
            if (!authentication) throw new Error();
            ({tokens} = authentication.response);
        } catch {
            // Navigation exceptions may contain private data.
            signal.throwIfAborted();
            throw new Error("The sign-in workflow could not be completed.");
        } finally {
            signal.removeEventListener("abort", retire);
            retire();
        }

        // Use the outer lifetime for MeEndpoint after the dialog has disposed its own signal.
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

    #credentials({access, refresh}) {
        // Project only issued credential fields into the Connection's confidential configuration.
        return {token:access.value, expiresAt:access.expiresAt,
            ...(refresh && {refresh:{value:refresh.value, expiresAt:refresh.expiresAt,
                endpoint:new URL("refresh", this.#endpoint.replace(/\/?$/u, "/")).href}})};
    }
}
