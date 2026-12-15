import {provisioning} from "./provisioning.js";

const workflowPage = "page:x-login-oidc:/pages/identity-oidc.js";
const text = {type:"string", minLength:1};
const scopePattern = /^(?:[\x21\x23-\x5b\x5d-\x7e]+)(?: [\x21\x23-\x5b\x5d-\x7e]+)*$(?![\s\S])/u;
const algorithms = ["RS256", "RS384", "RS512", "PS256", "PS384", "PS512", "ES256", "ES384", "ES512", "EdDSA", "Ed25519"];
const mountedCallback = new URL("../callback/return.htm", import.meta.url);

function endpoint(value, development) {
    // Restrict transport and credentials before passing discovery or configuration URLs to a client.
    if (typeof value !== "string" || !/^https?:\/\/[^/?#@\s\\]+(?:[/?][^#\s\\]*)?$(?![\s\S])/u.test(value)) {
        throw new TypeError("Invalid OpenID Connect endpoint.");
    }
    const url = new URL(value);
    const local = development && url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname);
    if ((!local && url.protocol !== "https:") || url.username || url.password) throw new TypeError("Invalid OpenID Connect endpoint.");
    return url;
}

function identityMetadata(profile) {
    // Keep only selected display claims. Email is informational even when the issuer verifies it.
    const claims = [];
    for (const type of ["name", "preferred_username", "given_name", "family_name", "email"]) {
        if (typeof profile[type] === "string" && profile[type].trim()) claims.push({type, value:profile[type]});
    }
    if (claims.some(claim => claim.type === "email") && typeof profile.email_verified === "boolean") {
        claims.push({type:"email_verified", value:String(profile.email_verified)});
    }
    const label = claims.find(claim => claim.type === "name" || claim.type === "preferred_username")?.value ?? "OpenID Connect";
    return {issuer:profile.iss, subject:profile.sub, claims, label};
}

async function untilAborted(work, signal) {
    // The library bounds its own Fetch calls. Retire the local workflow immediately on cancellation.
    const stopped = Promise.withResolvers();
    const abort = () => stopped.reject(signal.reason);
    signal.addEventListener("abort", abort, {once:true});
    if (signal.aborted) abort();
    try { return await Promise.race([stopped.promise, work]); }
    finally { signal.removeEventListener("abort", abort); }
}

// class
export default class OidcIdentityProvider {
    // options schema
    static optionsSchema = {
        type:"object", additionalProperties:false, required:["authority", "clientId"],
        properties:{authority:text, clientId:{type:"string", pattern:"^\\S+$(?![\\s\\S])"}, scope:text, redirectUri:text, provisioningUrl:text,
            provisioningResource:text},
        dependentRequired:{provisioningUrl:["provisioningResource"], provisioningResource:["provisioningUrl"]}
    };

    // fields
    #services;
    #authority;
    #clientId;
    #scope;
    #redirectUri;
    #development;
    #provisioningUrl;
    #provisioningResource;

    // ctor
    constructor(services, options) {
        // Bind the registration to its exact issuer and the current application mount.
        const {app} = services.resolve("config");
        this.#services = services;
        this.#development = app.environment?.toLowerCase() === "development";
        const root = endpoint(app.baseUrl, this.#development);
        const authority = endpoint(options.authority, this.#development);
        if (options.authority.includes("?") || (options.authority !== authority.href && options.authority + "/" !== authority.href)) {
            throw new TypeError("Use the exact issuer URL as the OpenID Connect authority.");
        }
        this.#authority = options.authority;
        this.#clientId = options.clientId;
        this.#scope = options.scope ?? "openid profile";
        if (!scopePattern.test(this.#scope) || !this.#scope.split(" ").includes("openid") || this.#scope.split(" ").includes("offline_access")) {
            throw new TypeError("OpenID Connect scopes must include openid and exclude offline_access.");
        }
        const redirect = endpoint(options.redirectUri ?? mountedCallback.href, this.#development);
        if (redirect.origin !== root.origin || !redirect.pathname.startsWith(root.pathname) || redirect.pathname === root.pathname ||
            redirect.href.includes("?") || /%2f|%5c/iu.test(redirect.pathname)) {
            throw new TypeError("The OpenID Connect callback must be within the application mount.");
        }
        this.#redirectUri = redirect.href;
        if ((options.provisioningUrl === undefined) !== (options.provisioningResource === undefined)) {
            throw new TypeError("OpenID Connect provisioning requires a URL and resource.");
        }
        if (options.provisioningUrl !== undefined) {
            this.#provisioningUrl = endpoint(options.provisioningUrl, this.#development).href;
            endpoint(options.provisioningResource, this.#development);
            this.#provisioningResource = options.provisioningResource;
        }
    }

    // methods
    async create({signal}) {
        // Give every enrollment a fresh local name. The registry admits and enforces the name.
        return this.#open(signal, undefined, async (client, verifier, attempt) => {
            const result = await this.#authenticate(client, verifier, false, attempt);
            if (!result) return;
            const metadata = {...identityMetadata(result.profile), name:"oidc-" + crypto.randomUUID()};
            const provision = this.#provisioningUrl && await provisioning(this.#provisioningUrl, result.user,
                this.#services.resolve("jsonValidator"), attempt);
            return {metadata, ...(provision && {provision})};
        });
    }

    async manage(identity, {signal}) {
        // Confirm the original account before refreshing its display metadata under its observed revision.
        const info = await identity.getInfo();
        signal.throwIfAborted();
        return this.#open(signal, info, async (client, verifier, attempt) => {
            const result = await this.#authenticate(client, verifier, true, attempt);
            if (!result) return;
            if (info.issuer !== result.profile.iss || info.subject !== result.profile.sub) {
                throw new Error("Sign in with the original account for this Identity.");
            }
            attempt.throwIfAborted();
            await identity.update(identityMetadata(result.profile), {expectedRevision:info.revision});
            return true;
        });
    }

    // methods private
    #open(signal, info, complete) {
        // Resolve local code only as this workflow opens. Discovery starts when the user clicks Sign in.
        return this.#services.resolve("navigation").navigate({href:workflowPage, open:"stack", waitForClose:true, context:{
            info, authority:this.#authority, signal,
            prepare:async () => {
                const [client, verifier] = await Promise.all([import("../vendor/oidc-client-ts/oidc-client-ts.js"), import("../vendor/jose/jose.js")]);
                return attempt => complete(client, verifier, attempt);
            }
        }});
    }

    async #authenticate(client, verifier, reauthenticate, signal) {
        // Reserve an isolated popup in the click handler. The library then reuses that window after checked discovery.
        signal.throwIfAborted();
        const target = "xshell-oidc-" + crypto.randomUUID();
        const popup = window.open("about:blank", target, "popup,width=600,height=640");
        if (!popup) throw new Error("Allow popups for this application and try again.");
        const active = AbortSignal.any([signal, AbortSignal.timeout(300_000)]);
        const {Log, UserManager, WebStorageStateStore, InMemoryWebStorage} = client;
        Log.setLevel(Log.NONE);
        const transaction = new InMemoryWebStorage(), session = new InMemoryWebStorage();
        let manager;
        try {
            manager = new UserManager({
                authority:this.#authority, client_id:this.#clientId, scope:this.#scope, redirect_uri:this.#redirectUri,
                popup_redirect_uri:this.#redirectUri, response_type:"code", response_mode:"fragment", loadUserInfo:false,
                stateStore:new WebStorageStateStore({store:transaction}), userStore:new WebStorageStateStore({store:session}),
                automaticSilentRenew:false, monitorSession:false, requestTimeoutInSeconds:15, fetchRequestCredentials:"omit"
            });
            const metadata = await untilAborted(manager.metadataService.getMetadata(), active);
            if (popup.closed) return;
            if (metadata.issuer !== this.#authority) throw new Error("Unexpected OpenID Connect issuer.");
            for (const value of [metadata.authorization_endpoint, metadata.token_endpoint, metadata.jwks_uri]) endpoint(value, this.#development);
            active.throwIfAborted();

            // Ask the library to generate the code challenge and state, and to bind our nonce to the transaction.
            const resource = !reauthenticate && this.#provisioningResource;
            const work = manager.signinPopup({
                popupWindowTarget:target, popupSignal:active, popupAbortOnClose:true, nonce:crypto.randomUUID(),
                ...(reauthenticate && {prompt:"login"}), ...(resource && {resource, extraTokenParams:{resource}})
            }).finally(() => manager.removeUser());
            const user = await untilAborted(work, active);
            active.throwIfAborted();

            // Require a signed ID token from the configured issuer and for this public client.
            const advertised = metadata.id_token_signing_alg_values_supported;
            const allowed = Array.isArray(advertised) ? algorithms.filter(algorithm => advertised.includes(algorithm)) : ["RS256"];
            const keys = verifier.createRemoteJWKSet(new URL(metadata.jwks_uri), {timeoutDuration:15_000});
            const {payload:profile} = await untilAborted(verifier.jwtVerify(user.id_token, keys, {
                issuer:this.#authority, audience:this.#clientId, algorithms:allowed,
                requiredClaims:["sub", "iat", "exp"], maxTokenAge:"5 minutes", clockTolerance:30
            }), active);
            active.throwIfAborted();
            if (typeof profile.sub !== "string" || !profile.sub.trim() ||
                (profile.azp !== undefined || Array.isArray(profile.aud) && profile.aud.length > 1) && profile.azp !== this.#clientId) {
                throw new Error("Invalid OpenID Connect account.");
            }
            return {profile, user};
        } catch (error) {
            signal.throwIfAborted();
            if (error?.error === "access_denied" || error?.message === "Popup closed by user") return;
            if (active.aborted) throw new Error("OpenID Connect sign-in timed out.");
            throw new Error("OpenID Connect sign-in could not be verified. Check the provider configuration and try again.");
        } finally {
            // Retire local transaction and user storage even when the window closes before responding.
            transaction.clear();
            session.clear();
            popup.close();
        }
    }
}
