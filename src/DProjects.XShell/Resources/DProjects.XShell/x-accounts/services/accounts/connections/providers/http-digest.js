import {ENCODER} from "../../vault/crypto.js";
import {ConnectionDiagnosticError} from "../transport.js";

const TOKEN = "[!#$%&'*+.^_`|~0-9A-Za-z-]+";
const qopToken = new RegExp(`^${TOKEN}(?![\\s\\S])`);
const printable = /^[\x20-\x7e]*(?![\s\S])/;
const charsetDecoder = new TextDecoder("utf-8", {fatal:true, ignoreBOM:true});

function parseChallenges(header) {
    // Bound a combined header before parsing the RFC 9110 challenge and parameter lists.
    const invalid = () => new ConnectionDiagnosticError("The server returned a malformed WWW-Authenticate challenge.");
    if (header.length > 8192) throw invalid();
    const token = new RegExp(TOKEN, "y");
    const parameter = new RegExp(TOKEN + "[ \\t]*=", "y");
    const token68 = /[A-Za-z0-9._~+/\-]+=*(?=[ \t]*(?:,|$))/y;
    const quoted = /"((?:[\t !#-\[\]-~\x80-\xff]|\\[\t \x21-\x7e\x80-\xff])*)"/y;
    const spaces = /[ \t]*/y;
    const separators = /[ \t,]*/y;
    let offset = 0;
    const read = pattern => {
        pattern.lastIndex = offset;
        const match = pattern.exec(header);
        if (match) offset = pattern.lastIndex;
        return match;
    };

    // A token followed by '=' after a comma continues the current challenge's parameters.
    const challenges = [];
    read(separators);
    while (offset < header.length) {
        const scheme = read(token)?.[0].toLowerCase();
        if (!scheme) throw invalid();
        const hasSpace = header[offset] === " ";
        read(spaces);
        const fields = new Map();
        if (offset < header.length && header[offset] !== ",") {
            if (!hasSpace) throw invalid();
            if (!read(token68)) {
                while (true) {
                    const name = read(token)?.[0].toLowerCase();
                    read(spaces);
                    if (!name || header[offset++] !== "=" || fields.has(name)) throw invalid();
                    read(spaces);
                    const value = header[offset] === '"' ? read(quoted)?.[1].replace(/\\(.)/g, "$1") : read(token)?.[0];
                    if (value === undefined) throw invalid();
                    fields.set(name, value);
                    read(spaces);
                    if (offset === header.length) break;
                    if (header[offset] !== ",") throw invalid();
                    read(separators);
                    parameter.lastIndex = offset;
                    if (!parameter.test(header)) break;
                }
            } else {
                read(spaces);
                if (offset < header.length && header[offset] !== ",") throw invalid();
            }
        }
        challenges.push({scheme, fields});
        read(separators);
    }
    return challenges;
}

function selectChallenge(header) {
    // Select SHA-256 with qop=auth from the offered schemes without accepting a weaker fallback.
    if (!header) throw new ConnectionDiagnosticError(
        "No Digest challenge is visible. Check the endpoint and expose WWW-Authenticate in the server's CORS response.");
    for (const {scheme, fields} of parseChallenges(header)) {
        if (scheme !== "digest" || fields.get("algorithm")?.toLowerCase() !== "sha-256") continue;
        const qop = fields.get("qop")?.split(",").map(value => value.replace(/^[ \t]+|[ \t]+$/g, ""));
        const userhash = fields.get("userhash")?.toLowerCase() ?? "false";
        const charset = fields.get("charset")?.toLowerCase();
        const realm = fields.get("realm"), nonce = fields.get("nonce"), opaque = fields.get("opaque");
        if (!qop?.includes("auth") || !qop.every(value => qopToken.test(value)) || userhash !== "false" ||
            (charset !== undefined && charset !== "utf-8") || realm === undefined || !nonce || !printable.test(nonce) ||
            (opaque !== undefined && !printable.test(opaque))) continue;

        // Fetch exposes original header octets as a ByteString. Decode the realm only for hashing.
        let realmText = realm;
        if (charset === "utf-8") {
            try { realmText = charsetDecoder.decode(Uint8Array.from(realm, char => char.charCodeAt(0))); }
            catch { continue; }
        } else if (!printable.test(realm)) continue;
        if (/[\x00-\x1f\x7f-\x9f]/.test(realmText)) continue;
        return {realm, realmText, nonce, opaque};
    }
    throw new ConnectionDiagnosticError("The server did not offer a supported HTTP Digest challenge (SHA-256 with qop=auth).");
}

function hex(bytes) {
    return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
}

async function sha256(value) {
    // Clear the encoded input, including the username and password used to calculate HA1.
    const bytes = ENCODER.encode(value);
    try { return hex(await crypto.subtle.digest("SHA-256", bytes)); }
    finally { bytes.fill(0); }
}

export async function digestResponse({username, password, realm, method, uri, nonce, cnonce, nc}, check) {
    // RFC 7616 SHA-256 with qop=auth hashes the unquoted credentials and origin-form request target.
    const [ha1, ha2] = await Promise.all([sha256(`${username}:${realm}:${password}`), sha256(`${method}:${uri}`)]);
    check();
    return sha256(`${ha1}:${nonce}:${nc}:${cnonce}:auth:${ha2}`);
}

function quote(value) {
    return `"${value.replace(/["\\]/g, "\\$&")}"`;
}

// class
export default class HttpDigestProvider {
    // options schema
    static optionsSchema = {
        type:"object", required:["username", "password"], additionalProperties:false,
        properties:{
            username:{type:"string", title:"Username", minLength:1, pattern:"^[ -9;-~]+(?![\\s\\S])",
                description:"The username for HTTP Digest with SHA-256 and qop=auth. Use printable ASCII without colons.",
                examples:["service-user", "digest-client"]},
            password:{type:"string", title:"Password", minLength:1, pattern:"^[ -~]+(?![\\s\\S])", writeOnly:true,
                description:"The remote service password. Use printable ASCII. Spaces and colons are allowed, and spaces are preserved."}
        }
    };

    // methods
    static validateMethod(method, body) {
        // Reject unsupported methods during initial routing, before requesting a body.
        if (body || !["GET", "HEAD"].includes(method)) throw new ConnectionDiagnosticError("HTTP Digest supports only bodyless GET and HEAD requests.");
    }

    static async fetch(request, {username, password}, context) {
        // The anonymous request can only probe a bodyless read and has no final response integrity requirement.
        this.validateMethod(request.method, request.body);
        const probe = new Request(request, {integrity:""});
        const challenge = await context.fetch(probe);
        let fields;
        try {
            context.check();
            if (challenge.status !== 401) throw new ConnectionDiagnosticError("HTTP Digest requires an HTTP 401 challenge from the endpoint.");
            fields = selectChallenge(challenge.headers.get("WWW-Authenticate"));
        } finally { void challenge.body?.cancel().catch(() => {}); }

        // Allocate before hashing so concurrent requests and failed exchanges cannot reuse a count.
        context.check();
        const {realm, realmText, nonce, opaque} = fields;
        const nonceCount = context.allocateDigestNonceCount?.(realmText, nonce);
        if (!nonceCount) throw new ConnectionDiagnosticError("The HTTP Digest nonce state is invalid.");

        // Bind the response to the exact origin-form target, method, and a fresh client nonce.
        const uri = request.url.slice(new URL(request.url).origin.length);
        const cnonce = hex(crypto.getRandomValues(new Uint8Array(16)));
        const response = await digestResponse({username, password, realm:realmText, method:request.method, uri, nonce, cnonce, nc:nonceCount}, context.check);
        context.check();
        const parameters = [`username=${quote(username)}`, `realm=${quote(realm)}`, `nonce=${quote(nonce)}`, `uri=${quote(uri)}`,
            "algorithm=SHA-256", `response=${quote(response)}`, "qop=auth", `nc=${nonceCount}`, `cnonce=${quote(cnonce)}`];
        if (opaque !== undefined) parameters.push(`opaque=${quote(opaque)}`);
        request.headers.set("Authorization", "Digest " + parameters.join(", "));
        return context.fetch(request);
    }
}
