import LoginClient from "./login-client.js";

// consts
const responseLimit = 256 * 1024;
const bearerPattern = /^[A-Za-z0-9._~+/\-]+=*(?![\s\S])/u;
const jsonType = /^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/iu;
const utcTimestamp = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.\d{1,7})?Z$/u;

// class
export default class MeClient {
    // fields
    #endpoint;
    #fetch;
    #timeoutMs;

    // ctor
    constructor({endpoint, fetch:fetchRequest = globalThis.fetch, timeoutMs = 15_000} = {}) {
        // Reuse LoginClient's HTTPS admission and retain the exact endpoint path.
        try {
            new LoginClient({endpoint, fetch:fetchRequest, timeoutMs});
        } catch {
            throw new TypeError("Invalid MeEndpoint client configuration.");
        }
        this.#endpoint = new URL(endpoint).href;
        this.#fetch = fetchRequest;
        this.#timeoutMs = timeoutMs;
    }

    // methods
    async getIdentity(accessToken, {signal} = {}) {
        // Use the credential syntax accepted by the Accounts Bearer Connection.
        if (!this.#boundedString(accessToken, 128 * 1024) || !bearerPattern.test(accessToken) ||
            (signal !== undefined && !(signal instanceof AbortSignal))) throw new TypeError("Invalid MeEndpoint request.");
        const deadline = AbortSignal.timeout(this.#timeoutMs);
        const active = signal ? AbortSignal.any([signal, deadline]) : deadline;
        try {
            // Send only the access credential to the configured endpoint.
            active.throwIfAborted();
            const fetchRequest = this.#fetch;
            const response = await fetchRequest(this.#endpoint, {method:"GET", credentials:"omit", redirect:"error", cache:"no-store",
                referrerPolicy:"no-referrer", headers:{Accept:"application/json", Authorization:"Bearer " + accessToken}, signal:active});
            return await this.#readAccount(response, active);
        } catch {
            // Preserve fixed diagnostics even when the network or caller provides an arbitrary error.
            if (signal?.aborted) throw new DOMException("The MeEndpoint request was cancelled.", "AbortError");
            if (deadline.aborted) throw new DOMException("The MeEndpoint request timed out.", "TimeoutError");
            throw new Error("MeEndpoint did not return valid authenticated account information.");
        }
    }

    // methods private
    #exactFields(value, fields) {
        // Parsed JSON must contain exactly the members declared by MeEndpoint.
        return value !== null && typeof value === "object" && !Array.isArray(value) &&
            Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field));
    }

    #validExpiration(value) {
        // MeEndpoint serializes a UTC DateTime with up to seven fractional digits.
        const seconds = typeof value === "string" && utcTimestamp.exec(value)?.[1];
        if (!seconds || seconds.startsWith("0000")) return false;
        const instant = new Date(seconds + "Z");
        return Number.isFinite(instant.getTime()) && instant.toISOString().slice(0, 19) === seconds;
    }

    async #readAccount(response, signal) {
        // Reject redirects and cap decoded bytes even when no Content-Length is available.
        const cancel = () => { void (reader ?? response.body)?.cancel().catch(() => {}); };
        let reader, finished = false;
        try {
            signal.throwIfAborted();
            const length = response.headers.get("content-length");
            if (response.redirected || response.status !== 200 || !jsonType.test(response.headers.get("content-type") ?? "") ||
                !response.body || (length !== null && (!/^\d+$/u.test(length) || Number(length) > responseLimit))) throw new Error();
            reader = response.body.getReader();
            signal.addEventListener("abort", cancel, {once:true});
            const decoder = new TextDecoder("utf-8", {fatal:true});
            let size = 0, text = "";
            for (;;) {
                const {done, value} = await reader.read();
                signal.throwIfAborted();
                if (done) {
                    finished = true;
                    break;
                }
                size += value.byteLength;
                if (size > responseLimit) throw new Error();
                text += decoder.decode(value, {stream:true});
            }

            // Keep nullable fields and repeated claims exactly as received.
            const account = JSON.parse(text + decoder.decode());
            if (!this.#exactFields(account, ["issuer", "subject", "expiresAt", "claims"]) ||
                ![account.issuer, account.subject].every(value => value === null || this.#boundedString(value, 4096)) ||
                (account.expiresAt !== null && !this.#validExpiration(account.expiresAt)) ||
                !Array.isArray(account.claims) || account.claims.length > 128 ||
                !account.claims.every(claim => this.#exactFields(claim, ["type", "value"]) &&
                    this.#boundedString(claim.type, 256) && claim.type.trim() && this.#boundedString(claim.value, 4096))) throw new Error();
            return account;
        } finally {
            signal.removeEventListener("abort", cancel);
            if (!finished) cancel();
            reader?.releaseLock();
        }
    }

    #boundedString(value, limit) {
        return typeof value === "string" && value.length <= limit && value.isWellFormed();
    }
}
