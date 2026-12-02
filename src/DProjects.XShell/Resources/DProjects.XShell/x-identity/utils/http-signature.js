import {copyRequest} from "./request.js";

const MAX_BODY_SIZE = 8 * 1024 * 1024;
const encoder = new TextEncoder();
const unstableHeaders = new Set([
    "accept-charset", "accept-encoding", "access-control-request-headers", "access-control-request-method", "connection",
    "content-length", "date", "dnt", "expect", "host", "keep-alive", "origin", "priority", "referer", "set-cookie",
    "te", "trailer", "transfer-encoding", "upgrade", "user-agent", "via"
]);

export function base64(bytes) {
    // Encode only small cryptographic values and public-key exports.
    return btoa(String.fromCharCode(...new Uint8Array(bytes)));
}

function base64url(bytes) {
    return base64(bytes).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

export async function fingerprint(publicKey) {
    // RFC 7638 uses the required EC JWK members in lexicographic order and UTF-8.
    const {crv, kty, x, y} = await crypto.subtle.exportKey("jwk", publicKey);
    return base64url(await crypto.subtle.digest("SHA-256", encoder.encode(JSON.stringify({crv, kty, x, y}))));
}

async function readContent(request) {
    // Read the native serialized stream and check the bound before copying each chunk.
    if (!request.body) return new Uint8Array();
    const reader = request.body.getReader();
    const cancel = () => { void reader.cancel().catch(() => {}); };
    request.signal.addEventListener("abort", cancel, {once: true});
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
            if (end > MAX_BODY_SIZE) throw new RangeError("Request body exceeds the 8 MiB signing limit.");
            if (end > buffer.length) {
                const larger = new Uint8Array(Math.min(MAX_BODY_SIZE, Math.max(end, buffer.length * 2)));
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

function applicationFields(headers) {
    // Fetch exposes combined field values with outer whitespace removed. V0 supports ASCII and HTAB.
    for (const [name, value] of headers) {
        if (unstableHeaders.has(name) || name.startsWith("sec-") || name.startsWith("proxy-") || /[^\t\x20-\x7e]/.test(value)) {
            throw new TypeError(`Request header '${name}' cannot be covered by the XShell signature profile.`);
        }
    }
    return [...headers.keys()].filter(name => name !== "content-type").sort();
}

export async function signRequest(request, privateKey, keyId) {
    // Preserve all covered field values and replace the stream with the exact bytes that are digested.
    const fields = applicationFields(request.headers);
    const content = await readContent(request);
    const prepared = request.body ? copyRequest(request, {body: content}) : request;
    const digest = base64(await crypto.subtle.digest("SHA-256", content));
    prepared.headers.set("Content-Digest", `sha-256=:${digest}:`);

    // Serialize the restricted RFC 9421 inner list and signature base. All string parameters use safe ASCII.
    const components = [["@method", prepared.method], ["@target-uri", prepared.url], ["content-digest", prepared.headers.get("content-digest")]];
    if (prepared.headers.has("content-type")) components.push(["content-type", prepared.headers.get("content-type")]);
    for (const name of fields) components.push([name, prepared.headers.get(name)]);
    const created = Math.floor(Date.now() / 1000);
    const nonce = base64url(crypto.getRandomValues(new Uint8Array(16)));
    const identifiers = components.map(([name]) => `"${name}"`).join(" ");
    const parameters = `(${identifiers});created=${created};expires=${created + 60};nonce="${nonce}";alg="ecdsa-p256-sha256";keyid="${keyId}";tag="xshell-v1"`;
    const base = [...components, ["@signature-params", parameters]].map(([name, value]) => `"${name}": ${value}`).join("\n");

    // Web Crypto hashes the signature base and returns fixed-width r || s.
    prepared.signal.throwIfAborted();
    const signature = await crypto.subtle.sign({name: "ECDSA", hash: "SHA-256"}, privateKey, encoder.encode(base));
    prepared.signal.throwIfAborted();
    if (signature.byteLength !== 64) throw new Error("Unexpected ECDSA P-256 signature length.");
    prepared.headers.set("Signature-Input", `xshell=${parameters}`);
    prepared.headers.set("Signature", `xshell=:${base64(signature)}:`);
    return prepared;
}
