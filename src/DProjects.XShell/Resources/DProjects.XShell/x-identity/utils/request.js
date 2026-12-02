import {matchesRealm, requestTarget} from "./realm.js";

export function copyRequest(request, options) {
    // Supplying RequestInit resets referrer settings unless they are supplied explicitly.
    const copy = new Request(request, {...options, referrer: request.referrer, referrerPolicy: request.referrerPolicy});
    for (const [name, value] of request.headers) {
        if (copy.headers.get(name) !== value) throw new Error(`Request header '${name}' changed during preparation.`);
    }
    return copy;
}

export function validateRequest(request, realm, allowInsecureLocalhost) {
    // Enforce realm and transport policy even when the Identity is called directly.
    if (!(request instanceof Request)) throw new TypeError("Identity authentication requires a native Request.");
    if (!matchesRealm(requestTarget(request.url, allowInsecureLocalhost), realm)) throw new Error("Request is outside the Identity realm.");
    if (request.mode === "no-cors" || request.mode === "navigate") throw new TypeError(`Identity authentication does not support ${request.mode} requests.`);
    if (request.bodyUsed || request.body?.locked) throw new TypeError("Request body is consumed or locked.");
    request.signal.throwIfAborted();
}

export function prepareRequest(request, realm, allowInsecureLocalhost, {credentials = "omit", conflictingHeaders = []} = {}) {
    // Validate the transport first, then apply the provider's header and credential policy without allowing redirects.
    validateRequest(request, realm, allowInsecureLocalhost);
    if (conflictingHeaders.some(name => request.headers.has(name))) throw new TypeError("Request already has authentication or signature headers.");
    return copyRequest(request, {credentials, redirect: "error"});
}
