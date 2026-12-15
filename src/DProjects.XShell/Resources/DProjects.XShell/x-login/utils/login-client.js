import {admitAuthenticationChallengeSchema} from "./authentication-challenge-schema.js";

const requestLimit = 64 * 1024;
const discoveryLimit = 256 * 1024;
const exchangeLimit = 1024 * 1024;
const transactionLimit = 8192;
const credentialLimit = 128 * 1024;
const jsonType = "application/json";
const messages = {
    "invalid-endpoint": "Expected an unambiguous HTTPS LoginEndpoint URL.",
    "invalid-options": "Invalid LoginEndpoint client options.",
    "invalid-request": "Invalid login request.",
    "request-too-large": "The login request exceeds the client size limit.",
    "invalid-response": "Invalid LoginEndpoint response.",
    "response-too-large": "The LoginEndpoint response exceeds the client size limit.",
    "unsupported-challenge": "The login form schema is unsupported.",
    http: "The LoginEndpoint rejected the HTTP request.",
    network: "The LoginEndpoint request could not be completed.",
    timeout: "The LoginEndpoint request timed out.",
    cancelled: "The LoginEndpoint request was cancelled."
};

const isString = (value, limit) => typeof value === "string" && value.length <= limit;
const isNonblank = (value, limit) => isString(value, limit) && value.trim().length > 0;
const isProviderId = id => isString(id, 128) && /^[A-Za-z0-9._-]+$/u.test(id) && id !== "." && id !== "..";
const isRecord = value => value !== null && typeof value === "object" &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
const hasOnlyKeys = (value, keys) => isRecord(value) && Object.keys(value).every(key => keys.includes(key));

// class
export class LoginClientError extends Error {
    // ctor
    constructor(code, status) {
        super(messages[code]);
        this.name = "LoginClientError";
        this.code = code;
        if (status !== undefined) this.status = status;
    }
}

function endpointBase(endpoint) {
    // Inspect the original path before URL can normalize relative segments.
    const raw = typeof endpoint === "string" && endpoint.isWellFormed() && !/[\p{Cc}\p{Cf}]/u.test(endpoint) &&
        /^https:\/\/([^/?#@\s\\]+)(\/[^?#\s\\]*)?$/iu.exec(endpoint);
    if (!raw) throw new LoginClientError("invalid-endpoint");
    const [, authority, path = ""] = raw;
    try {
        const url = new URL(endpoint);
        const ambiguousPath = path.includes("//") || path.split("/").some(segment => {
            const decoded = decodeURIComponent(segment);
            return decoded === "." || decoded === ".." || /[/\\%?#\s\p{Cc}\p{Cf}]/u.test(decoded);
        });
        const alias = /^[0-9.]+$/.test(url.hostname) && authority.split(":")[0] !== url.hostname;
        if (ambiguousPath || alias || authority.includes("%") || authority.endsWith(":") || url.username || url.password) {
            throw new LoginClientError("invalid-endpoint");
        }
        if (!url.pathname.endsWith("/")) url.pathname += "/";
        return url.href;
    } catch {
        throw new LoginClientError("invalid-endpoint");
    }
}

function jsonValue(value, budget, depth = 1) {
    // Validate bounded JSON trees and copy caller data without invoking accessors or toJSON.
    const {copy, code} = budget;
    if (--budget.nodes < 0) throw new LoginClientError(code);
    if (typeof value === "string") {
        budget.characters -= value.length;
        if (budget.characters < 0) throw new LoginClientError("request-too-large");
        return value;
    }
    if (value === null || typeof value === "boolean" || Number.isFinite(value)) return value;
    if (depth > 32) throw new LoginClientError(code);

    if (Array.isArray(value)) {
        // Sparse arrays and extra members would be silently changed by JSON.stringify.
        if (value.length > budget.nodes || Reflect.ownKeys(value).length !== value.length + 1) throw new LoginClientError(code);
        const result = copy ? [] : value;
        for (let index = 0; index < value.length; index++) {
            const descriptor = Object.getOwnPropertyDescriptor(value, index);
            if (!descriptor || !Object.hasOwn(descriptor, "value")) throw new LoginClientError(code);
            const entry = jsonValue(descriptor.value, budget, depth + 1);
            if (copy) result.push(entry);
        }
        return result;
    }

    if (!isRecord(value)) throw new LoginClientError(code);
    const result = copy ? Object.create(null) : value;
    for (const key of Reflect.ownKeys(value)) {
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        if (typeof key !== "string" || !descriptor?.enumerable || !Object.hasOwn(descriptor, "value")) throw new LoginClientError(code);
        budget.characters -= key.length;
        if (budget.characters < 0) throw new LoginClientError("request-too-large");
        const entry = jsonValue(descriptor.value, budget, depth + 1);
        if (copy) result[key] = entry;
    }
    return result;
}

function exchangeBody(request) {
    // Enforce the server envelope and cap encoded bytes before dispatch.
    try {
        if (!hasOnlyKeys(request, ["transaction", "data"])) throw new LoginClientError("invalid-request");
        const copy = jsonValue(request, {copy:true, code:"invalid-request", nodes:16384, characters:requestLimit});
        if ((Object.hasOwn(copy, "transaction") && !isString(copy.transaction, transactionLimit)) ||
            (Object.hasOwn(copy, "data") && !isRecord(copy.data))) throw new LoginClientError("invalid-request");
        const body = JSON.stringify(copy);
        if (new TextEncoder().encode(body).length > requestLimit) throw new LoginClientError("request-too-large");
        return body;
    } catch (error) {
        if (error instanceof LoginClientError) throw error;
        throw new LoginClientError("invalid-request");
    }
}

async function readJson(response, limit, signal) {
    // Check HTTP metadata early, then cap the bytes read from Fetch even without Content-Length.
    let reader;
    let finished = false;
    const cancel = () => { void (reader ?? response.body)?.cancel().catch(() => {}); };
    try {
        signal.throwIfAborted();
        if (response.redirected) throw new LoginClientError("network");
        if (response.status !== 200) throw new LoginClientError("http", response.status);
        const mediaType = response.headers.get("content-type") ?? "";
        if (!/^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/iu.test(mediaType) || !response.body) {
            throw new LoginClientError("invalid-response");
        }
        const encoding = response.headers.get("content-encoding");
        if (encoding !== null && !encoding.split(",").every(value => /^(?:identity|gzip|deflate|br|zstd)$/i.test(value.trim()))) {
            throw new LoginClientError("invalid-response");
        }
        const length = response.headers.get("content-length");
        if (length !== null && !/^\d+$/u.test(length)) throw new LoginClientError("invalid-response");
        if (length !== null && Number(length) > limit) throw new LoginClientError("response-too-large");

        // Decode strict UTF-8 once and release the reader on completion, rejection or cancellation.
        reader = response.body.getReader();
        signal.addEventListener("abort", cancel, {once:true});
        const decoder = new TextDecoder("utf-8", {fatal:true});
        let bytes = 0;
        let text = "";
        for (;;) {
            signal.throwIfAborted();
            const {done, value} = await reader.read().catch(() => { throw new LoginClientError("network"); });
            signal.throwIfAborted();
            finished = done;
            if (value) bytes += value.byteLength;
            if (bytes > limit) throw new LoginClientError("response-too-large");
            try {
                text += decoder.decode(value, {stream:!done});
                if (done) return JSON.parse(text);
            } catch {
                throw new LoginClientError("invalid-response");
            }
        }
    } finally {
        signal.removeEventListener("abort", cancel);
        if (!finished) cancel();
        reader?.releaseLock();
    }
}

function providersFrom(data) {
    // Validate all display metadata before returning the ordered catalog.
    if (!Array.isArray(data) || data.length > 128) throw new LoginClientError("invalid-response");
    const ids = new Set();
    for (const provider of data) {
        if (!hasOnlyKeys(provider, ["id", "label", "description"]) || !isProviderId(provider.id) || ids.has(provider.id) ||
            !isNonblank(provider.label, 256) || !isNonblank(provider.description, 2048)) {
            throw new LoginClientError("invalid-response");
        }
        ids.add(provider.id);
    }
    return data;
}

function expiryKey(value) {
    // Compare canonical UTC instants at the server's full seven-digit fractional precision.
    const match = typeof value === "string" && /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,7}))?Z$/u.exec(value);
    if (!match) throw new LoginClientError("invalid-response");
    const [, seconds, fraction = ""] = match;
    const milliseconds = Date.parse(seconds + "Z");
    const fractionalTicks = fraction.padEnd(7, "0");
    if (seconds.startsWith("0000") || (seconds === "0001-01-01T00:00:00" && fractionalTicks === "0000000") || !Number.isFinite(milliseconds) ||
        new Date(milliseconds).toISOString().slice(0, 19) !== seconds) throw new LoginClientError("invalid-response");
    return seconds + fractionalTicks;
}

function credentialExpiry(credential) {
    // Validate opaque values and the wire timestamp without decoding the credential.
    if (!hasOnlyKeys(credential, ["value", "expiresAt"]) || !isNonblank(credential.value, credentialLimit)) {
        throw new LoginClientError("invalid-response");
    }
    return expiryKey(credential.expiresAt);
}

function validateCredentials(tokens) {
    // Apply the shared token-set invariants used for both issuance and renewal on the server.
    if (!hasOnlyKeys(tokens, ["access", "refresh"])) throw new LoginClientError("invalid-response");
    const access = credentialExpiry(tokens.access);
    if (Object.hasOwn(tokens, "refresh") && access > credentialExpiry(tokens.refresh)) throw new LoginClientError("invalid-response");
}

function admitChallenge(challenge) {
    // Validate the generic challenge shape and admit form schemas before exposing them to a caller.
    if (!hasOnlyKeys(challenge, ["type", "schema", "data"]) || !isNonblank(challenge.type, 256) ||
        (Object.hasOwn(challenge, "schema") && typeof challenge.schema !== "boolean" && !isRecord(challenge.schema))) {
        throw new LoginClientError("invalid-response");
    }
    if (challenge.type !== "form") return;
    if (!isRecord(challenge.schema) || challenge.schema.type !== "object") throw new LoginClientError("invalid-response");
    try {
        challenge.schema = admitAuthenticationChallengeSchema(challenge.schema);
    } catch {
        throw new LoginClientError("unsupported-challenge");
    }
}

function exchangeFrom(data) {
    // Check the public envelope and accept success or failure as terminal protocol outcomes.
    if (!hasOnlyKeys(data, ["status", "transaction", "message", "challenge", "data", "tokens"]) ||
        !["challenge", "success", "failure"].includes(data.status) ||
        (Object.hasOwn(data, "message") && !isString(data.message, 4096)) ||
        (Object.hasOwn(data, "data") && !isRecord(data.data))) throw new LoginClientError("invalid-response");

    if (data.status === "challenge") {
        if (Object.hasOwn(data, "tokens") || (Object.hasOwn(data, "transaction") && !isString(data.transaction, transactionLimit))) {
            throw new LoginClientError("invalid-response");
        }
        admitChallenge(data.challenge);
    } else {
        if (Object.hasOwn(data, "transaction") || Object.hasOwn(data, "challenge")) throw new LoginClientError("invalid-response");
        if (Object.hasOwn(data, "tokens")) {
            if (data.status !== "success") throw new LoginClientError("invalid-response");
            validateCredentials(data.tokens);
        }
    }
    return data;
}

// class
export default class LoginClient {
    // fields
    #endpoint;
    #fetch;
    #timeoutMs;

    // ctor
    constructor({endpoint, timeoutMs = 15_000, fetch: fetchRequest = globalThis.fetch} = {}) {
        this.#endpoint = endpointBase(endpoint);
        if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60_000 || typeof fetchRequest !== "function") {
            throw new LoginClientError("invalid-options");
        }
        this.#timeoutMs = timeoutMs;
        this.#fetch = fetchRequest;
    }

    // methods
    async listProviders({signal} = {}) {
        // Discover the configured providers without selecting one.
        return this.#request("providers", "GET", undefined, signal, discoveryLimit, providersFrom);
    }

    async exchange(providerId, request = {}, {signal} = {}) {
        // Send one caller-owned interaction to the exact provider path segment.
        if (!isProviderId(providerId)) throw new LoginClientError("invalid-request");
        return this.#request("providers/" + encodeURIComponent(providerId), "POST", request, signal, exchangeLimit, exchangeFrom);
    }

    // methods private
    async #request(path, method, request, signal, limit, validate) {
        // Bind TLS destination, anonymous Fetch policy, and a deadline to this operation.
        const deadline = AbortSignal.timeout(this.#timeoutMs);
        let active;
        try {
            active = signal === undefined ? deadline : AbortSignal.any([signal, deadline]);
        } catch {
            throw new LoginClientError("invalid-options");
        }
        try {
            active.throwIfAborted();
            const body = method === "POST" ? exchangeBody(request) : undefined;
            const headers = {Accept:jsonType};
            if (body !== undefined) headers["Content-Type"] = jsonType;
            const fetchRequest = this.#fetch;
            active.throwIfAborted();
            let response;
            try {
                response = await fetchRequest(new URL(path, this.#endpoint), {
                    method, headers, body, signal:active, credentials:"omit", redirect:"error", cache:"no-store", referrerPolicy:"no-referrer"
                });
            } catch {
                throw new LoginClientError("network");
            }
            const data = await readJson(response, limit, active);
            active.throwIfAborted();
            jsonValue(data, {copy:false, code:"invalid-response", nodes:16384, characters:Infinity});
            return validate(data);
        } catch (error) {
            // Report cancellation without leaking the caller's abort reason or transport diagnostics.
            if (active.aborted) throw new LoginClientError(deadline.aborted && active.reason === deadline.reason ? "timeout" : "cancelled");
            if (error instanceof LoginClientError) throw error;
            throw new LoginClientError("invalid-response");
        }
    }
}
