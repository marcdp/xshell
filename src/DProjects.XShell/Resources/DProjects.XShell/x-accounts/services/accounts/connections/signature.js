import {ML_DSA_HTTP, runMlDsaOperation} from "../vault/ml-dsa.js";

const MAX_SIGNED_BODY_SIZE = 8 * 1024 * 1024;
const encoder = new TextEncoder();
const algorithms = new Map([
    ["ecdsa-p256-sha256", {
        operation:{name:"ECDSA", hash:"SHA-256"}, signatureLength:64,
        matchesKey:key => key.type === "private" && key.algorithm.name === "ECDSA" && key.algorithm.namedCurve === "P-256"
    }],
    ["hmac-sha256", {
        operation:{name:"HMAC"}, signatureLength:32,
        matchesKey:key => key.type === "secret" && key.algorithm.name === "HMAC" && key.algorithm.hash.name === "SHA-256"
    }],
    ...Object.entries(ML_DSA_HTTP).map(([id, {name, signatureLength}]) => [id, {
        operation:{name}, signatureLength, matchesKey:key => key.type === "private" && key.algorithm.name === name, mlDsa:true
    }])
]);
const unstableHeaders = new Set([
    "accept-charset", "accept-encoding", "access-control-request-headers", "access-control-request-method", "connection",
    "content-length", "date", "dnt", "expect", "host", "keep-alive", "origin", "priority", "referer", "set-cookie",
    "te", "trailer", "transfer-encoding", "upgrade", "user-agent", "via"
]);

function base64(bytes) {
    // Encode only small cryptographic values.
    return btoa(String.fromCharCode(...new Uint8Array(bytes)));
}

async function readContent(request) {
    // Read the native serialization and check the bound before copying each chunk.
    if (!request.body) return new Uint8Array();
    const reader = request.body.getReader();
    const cancel = () => { void reader.cancel().catch(() => {}); };
    request.signal.addEventListener("abort", cancel, {once:true});
    let buffer = new Uint8Array();
    let length = 0;
    try {
        request.signal.throwIfAborted();
        while (true) {
            const {done, value} = await reader.read();
            request.signal.throwIfAborted();
            if (done) return buffer.subarray(0, length);
            if (!(value instanceof Uint8Array)) throw new TypeError("Unreadable request body. Expected a byte stream.");
            const end = length + value.byteLength;
            if (end > MAX_SIGNED_BODY_SIZE) throw new RangeError("Request body exceeds the 8 MiB signing limit.");
            if (end > buffer.length) {
                const larger = new Uint8Array(Math.min(MAX_SIGNED_BODY_SIZE, Math.max(end, buffer.length * 2)));
                larger.set(buffer);
                buffer = larger;
            }
            buffer.set(value, length);
            length = end;
        }
    } catch (error) {
        cancel();
        throw error;
    } finally {
        request.signal.removeEventListener("abort", cancel);
        reader.releaseLock();
    }
}

export function checkSignatureHeaders(headers, additionallyUnstable = () => false) {
    // Fetch exposes combined values with outer whitespace removed. This profile covers ASCII and HTAB.
    for (const [name, value] of headers) {
        if (unstableHeaders.has(name) || name.startsWith("sec-") || name.startsWith("proxy-") ||
            additionallyUnstable(name) || /[^\t\x20-\x7e]/.test(value)) {
            throw new TypeError(`Request header '${name}' cannot be covered by the XShell signature profile.`);
        }
    }
}

function sfString(value) {
    // RFC 9421 identifiers and string parameters use Structured Fields string serialization.
    if (/[^\x20-\x7e]/.test(value)) throw new TypeError("Invalid HTTP signature string parameter.");
    return `"${value.replace(/["\\]/g, "\\$&")}"`;
}

export async function signRequest(request, key, keyId, check = () => request.signal.throwIfAborted(), algorithm = "ecdsa-p256-sha256") {
    // Validate the selected algorithm and key before touching the request body.
    const profile = algorithms.get(algorithm);
    if (!profile) throw new TypeError("Unsupported HTTP Message Signature algorithm.");
    if (!(key instanceof CryptoKey) || !profile.matchesKey(key) || !key.usages.includes("sign")) {
        throw new TypeError("The signing key does not match the HTTP Message Signature algorithm.");
    }

    // Preserve all covered field values and replace the body with the exact bytes that are digested.
    checkSignatureHeaders(request.headers);
    check();
    const content = await readContent(request);
    check();
    const prepared = request.body ? new Request(request, {body:content, referrer:request.referrer, referrerPolicy:request.referrerPolicy}) : request;
    for (const [name, value] of request.headers) {
        if (prepared.headers.get(name) !== value) throw new TypeError(`Request header '${name}' changed during preparation.`);
    }
    const digest = base64(await crypto.subtle.digest("SHA-256", content));
    check();
    prepared.headers.set("Content-Digest", `sha-256=:${digest}:`);

    // Serialize the RFC 9421 signature base using fields from the final Request.
    const components = [["@method", prepared.method], ["@target-uri", prepared.url], ["content-digest", prepared.headers.get("content-digest")]];
    if (prepared.headers.has("content-type")) components.push(["content-type", prepared.headers.get("content-type")]);
    for (const name of [...request.headers.keys()].sort()) {
        if (name !== "content-type" && name !== "content-digest") components.push([name, prepared.headers.get(name)]);
    }
    const created = Math.floor(Date.now() / 1000);
    const nonce = base64(crypto.getRandomValues(new Uint8Array(16))).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
    const identifiers = components.map(([name]) => sfString(name)).join(" ");
    const parameters = `(${identifiers});created=${created};expires=${created + 60};nonce=${sfString(nonce)};alg=${sfString(algorithm)};keyid=${sfString(keyId)};tag="xshell-v1"`;
    const base = [...components, ["@signature-params", parameters]].map(([name, value]) => `${sfString(name)}: ${value}`).join("\n");

    // Sign the base directly and require the complete algorithm-specific output.
    const message = encoder.encode(base);
    const signature = profile.mlDsa ? await runMlDsaOperation(profile.operation.name, () => crypto.subtle.sign(profile.operation, key, message))
        : await crypto.subtle.sign(profile.operation, key, message);
    check();
    if (signature.byteLength !== profile.signatureLength) throw new Error(`Unexpected ${algorithm} signature length.`);
    prepared.headers.set("Signature-Input", `xshell=${parameters}`);
    prepared.headers.set("Signature", `xshell=:${base64(signature)}:`);
    return prepared;
}
