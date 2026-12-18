const text = {type:"string", minLength:1};
const scopePattern = /^(?:[\x21\x23-\x5b\x5d-\x7e]+)(?: [\x21\x23-\x5b\x5d-\x7e]+)*$(?![\s\S])/u;
const mountedCallback = new URL("../callback/return.htm", import.meta.url);

export const optionsSchema = {
    type:"object", additionalProperties:false, required:["authority", "clientId"],
    properties:{authority:text, clientId:{type:"string", pattern:"^\\S+$(?![\\s\\S])"}, scope:text, redirectUri:text, provisioningUrl:text,
        provisioningResource:text},
    dependentRequired:{provisioningUrl:["provisioningResource"], provisioningResource:["provisioningUrl"]}
};

function endpoint(value, development) {
    // Limit discovery and configured destinations to direct URLs with the required transport.
    if (typeof value !== "string" || !/^https?:\/\/[^/?#@\s\\]+(?:[/?][^#\s\\]*)?$(?![\s\S])/u.test(value)) {
        throw new TypeError("Invalid OpenID Connect endpoint.");
    }
    const url = new URL(value);
    const local = development && url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname);
    if ((!local && url.protocol !== "https:") || url.username || url.password) throw new TypeError("Invalid OpenID Connect endpoint.");
    return url;
}

export function oidcOptions(options, {baseUrl, development}) {
    // Bind both contexts to the same exact issuer and selected callback generation.
    const {authority, clientId, scope = "openid profile", provisioningResource} = options;
    const root = endpoint(baseUrl, development);
    const issuer = endpoint(authority, development);
    if (authority.includes("?") || (authority !== issuer.href && authority + "/" !== issuer.href)) {
        throw new TypeError("Use the exact issuer URL as the OpenID Connect authority.");
    }
    if (!scopePattern.test(scope) || !scope.split(" ").includes("openid") || scope.split(" ").includes("offline_access")) {
        throw new TypeError("OpenID Connect scopes must include openid and exclude offline_access.");
    }
    const redirect = endpoint(options.redirectUri ?? mountedCallback.href, development);
    if (redirect.origin !== root.origin || !redirect.pathname.startsWith(root.pathname) || redirect.pathname === root.pathname ||
        redirect.href.includes("?") || /%2f|%5c/iu.test(redirect.pathname)) {
        throw new TypeError("The OpenID Connect callback must be within the application mount.");
    }
    if ((options.provisioningUrl === undefined) !== (provisioningResource === undefined)) {
        throw new TypeError("OpenID Connect provisioning requires a URL and resource.");
    }
    let provisioningUrl;
    if (options.provisioningUrl !== undefined) {
        provisioningUrl = endpoint(options.provisioningUrl, development).href;
        endpoint(provisioningResource, development);
    }
    return {authority, clientId, scope, redirectUri:redirect.href, provisioningUrl, provisioningResource, development};
}

export async function discover({authority, development}, signal) {
    // Resolve only the configured issuer's discovery document and validate every required destination before use.
    const url = authority.replace(/\/?$/u, "/") + ".well-known/openid-configuration";
    const response = await fetch(url, {headers:{Accept:"application/json"}, credentials:"omit", redirect:"error",
        signal:AbortSignal.any([signal, AbortSignal.timeout(15_000)])});
    const type = response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
    if (!response.ok || (type !== undefined && type !== "application/json")) throw new Error("OpenID Connect discovery failed.");
    const metadata = await response.json();
    if (metadata?.issuer !== authority) throw new Error("Unexpected OpenID Connect issuer.");
    for (const value of [metadata.authorization_endpoint, metadata.token_endpoint, metadata.jwks_uri]) endpoint(value, development);
    return metadata;
}
