import {matchesRealm, requestTarget} from "./realm.js";

const conflictingHeaders = ["authorization", "proxy-authorization", "cookie", "cookie2", "signature", "signature-input", "content-digest", "digest"];

export function copyRequest(request, options) {
    // Supplying RequestInit resets referrer settings unless they are supplied explicitly.
    const copy = new Request(request, {...options, referrer: request.referrer, referrerPolicy: request.referrerPolicy});
    for (const [name, value] of request.headers) {
        if (copy.headers.get(name) !== value) throw new Error(`Request header '${name}' changed during preparation.`);
    }
    return copy;
}

export function prepareRequest(request, realm, allowInsecureLocalhost) {
    // Enforce realm and transport policy even when the Identity is called directly.
    if (!(request instanceof Request)) throw new TypeError("Identity authentication requires a native Request.");
    if (!matchesRealm(requestTarget(request.url, allowInsecureLocalhost), realm)) throw new Error("Request is outside the Identity realm.");
    if (request.mode === "no-cors" || request.mode === "navigate") throw new TypeError(`Identity authentication does not support ${request.mode} requests.`);
    if (conflictingHeaders.some(name => request.headers.has(name))) throw new TypeError("Request already has authentication or signature headers.");
    if (request.bodyUsed || request.body?.locked) throw new TypeError("Request body is consumed or locked.");
    request.signal.throwIfAborted();

    // Snapshot the Request before asynchronous credential access, retaining its native Fetch options.
    return copyRequest(request, {credentials: "omit", redirect: "error"});
}
