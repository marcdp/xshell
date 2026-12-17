import {record, routingError} from "../../resources/protocol.js";
import {normalizeRealm, requestTarget} from "../realm.js";
import {guardedFetch, makeRequest} from "../transport.js";

const utcTimestamp = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,7}))?Z$(?![\s\S])/u;
const expiresAtSchema = {type:"string", title:"Expiration (UTC)", pattern:utcTimestamp.source};
const bearerPattern = /^[A-Za-z0-9._~+\/\-]+=*(?![\s\S])/u;
const credentialLimit = 128 * 1024;
const renewalLimit = 1024 * 1024;
const renewalTimeout = 15_000;

// class
export default class HttpBearerProvider {
    // options schema
    static optionsSchema = {
        type:"object", required:["token"], additionalProperties:false, dependentRequired:{refresh:["expiresAt"]},
        properties:{
            token:{type:"string", title:"Access token", minLength:1, pattern:bearerPattern.source, writeOnly:true,
                description:"Enter the access token itself, without the Bearer prefix or whitespace."},
            expiresAt:expiresAtSchema,
            refresh:{type:"object", title:"Refresh credential", minProperties:1, additionalProperties:false,
                dependentRequired:{value:["expiresAt"], expiresAt:["value"]}, properties:{
                value:{type:"string", title:"Refresh credential value", maxLength:credentialLimit, pattern:"\\S", writeOnly:true},
                expiresAt:expiresAtSchema,
                endpoint:{type:"string", title:"Refresh endpoint", minLength:1, description:"Exact HTTPS renewal URL on the resource origin."}
            }}
        }
    };

    // methods
    static validate({expiresAt, refresh}, realm) {
        // Validate the issued deadlines and any separately authorized refresh destination.
        if (expiresAt === undefined) return;
        const access = HttpBearerProvider.#expiryKey(expiresAt);
        if (refresh?.expiresAt !== undefined && HttpBearerProvider.#expiryKey(refresh.expiresAt) < access) {
            throw new TypeError("The Bearer refresh expiration cannot precede the access expiration.");
        }
        if (refresh?.endpoint !== undefined) HttpBearerProvider.#refreshTarget(refresh.endpoint, realm);
    }

    static accessExpired({expiresAt}) {
        // Token-only Connections have no deadline.
        return expiresAt !== undefined && HttpBearerProvider.#expired(expiresAt);
    }

    static assertAccess(data) {
        // Never dispatch an explicitly expired access credential.
        if (HttpBearerProvider.accessExpired(data)) throw routingError("connection-authentication-required");
    }

    static async renew({refresh}, {realm, signal, check}) {
        // Only the configured endpoint receives the refresh value, in the JSON body.
        check();
        if (!refresh?.endpoint || refresh.value === undefined || HttpBearerProvider.#expired(refresh.expiresAt)) {
            throw routingError("connection-authentication-required");
        }
        const endpoint = HttpBearerProvider.#refreshTarget(refresh.endpoint, realm);
        const deadline = AbortSignal.timeout(renewalTimeout);
        const active = AbortSignal.any([signal, deadline]);
        const checkRefresh = () => { check(); active.throwIfAborted(); };
        let response;
        try {
            const request = makeRequest({url:endpoint.href, method:"POST", mode:"cors",
                headers:{"Content-Type":"application/json", Accept:"application/json"}},
                JSON.stringify({refreshToken:refresh.value}), active);
            if (request.url !== endpoint.href) throw new Error();
            response = await guardedFetch(request, normalizeRealm(endpoint.href), active, checkRefresh);
        } catch {
            check();
            throw routingError(deadline.aborted ? "connection-refresh-timeout" : "connection-refresh-unavailable");
        }

        try {
            checkRefresh();
            if (response.redirected || (response.url && response.url !== endpoint.href)) throw routingError("connection-refresh-unavailable");
            if (response.status === 401 || response.status === 403 || response.status === 404) throw routingError("connection-authentication-required");
            if (response.status === 429 || response.status >= 500) throw routingError("connection-refresh-unavailable");
            if (response.status !== 200) throw routingError("connection-refresh-invalid");
            const body = await HttpBearerProvider.#readRenewal(response, active);
            checkRefresh();
            return HttpBearerProvider.#replacement(body, refresh.endpoint, realm);
        } catch (error) {
            check();
            if (deadline.aborted) throw routingError("connection-refresh-timeout");
            if (error?.code === "connection-authentication-required" || error?.code === "connection-refresh-unavailable") throw error;
            throw routingError("connection-refresh-invalid");
        } finally {
            if (!response.body?.locked && !response.bodyUsed) void response.body?.cancel().catch(() => {});
        }
    }

    static async fetch(request, data, context) {
        // Apply the validated RFC 6750 bearer token only to the guarded request.
        HttpBearerProvider.assertAccess(data);
        request.headers.set("Authorization", "Bearer " + data.token);
        return context.fetch(request);
    }

    // methods private
    static #expired(value) {
        // Match the server's fractional precision with the native millisecond clock.
        return HttpBearerProvider.#expiryKey(value) <= HttpBearerProvider.#expiryKey(new Date(Date.now()).toISOString());
    }

    static #refreshTarget(value, realm) {
        // Reject ambiguous spellings before URL can normalize them. The resource realm never expands.
        const raw = typeof value === "string" && value.isWellFormed() && !/[\p{Cc}\p{Cf}]/u.test(value) &&
            /^https:\/\/([^/?#@\s\\]+)(\/[^?#\s\\]*)?$/iu.exec(value);
        if (raw) {
            const [, authority, path = ""] = raw;
            const target = requestTarget(value);
            if (!authority.includes("%") && !authority.endsWith(":") && !path.split("/").some(part => part === "." || part === "..") &&
                !(/^[0-9.]+$/.test(target.hostname) && authority.split(":")[0] !== target.hostname) &&
                !/[\p{Cc}\p{Cf}]/u.test(decodeURI(target.pathname)) && target.origin === new URL(realm).origin) return target;
        }
        throw new TypeError("Invalid Bearer refresh endpoint. Use an unambiguous HTTPS URL on the Connection origin.");
    }

    static async #readRenewal(response, signal) {
        // Cap decoded bytes and reject malformed UTF-8 before parsing the confidential response.
        const contentType = response.headers.get("content-type") ?? "";
        const length = response.headers.get("content-length");
        if (!/^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/iu.test(contentType) || !response.body ||
            (length !== null && (!/^\d+$/u.test(length) || Number(length) > renewalLimit))) throw new Error();
        const reader = response.body.getReader();
        const cancel = () => { void reader.cancel().catch(() => {}); };
        signal.addEventListener("abort", cancel, {once:true});
        let complete = false, size = 0, text = "";
        const decoder = new TextDecoder("utf-8", {fatal:true});
        try {
            for (;;) {
                signal.throwIfAborted();
                const {done, value} = await reader.read().catch(() => { throw routingError("connection-refresh-unavailable"); });
                signal.throwIfAborted();
                if (done) {
                    complete = true;
                    return JSON.parse(text + decoder.decode());
                }
                size += value.byteLength;
                if (size > renewalLimit) throw new Error();
                text += decoder.decode(value, {stream:true});
            }
        } finally {
            signal.removeEventListener("abort", cancel);
            if (!complete) cancel();
            reader.releaseLock();
        }
    }

    static #replacement(body, endpoint, realm) {
        // Replace the credentials while preserving the original destination as configuration.
        if (!record(body, ["tokens"]) || !record(body.tokens, ["access"], ["refresh"])) throw new Error();
        const {access, refresh} = body.tokens;
        if (!record(access, ["value", "expiresAt"]) || typeof access.value !== "string" ||
            access.value.length > credentialLimit || !bearerPattern.test(access.value) || HttpBearerProvider.#expired(access.expiresAt)) {
            throw new Error();
        }
        const replacement = {token:access.value, expiresAt:access.expiresAt, refresh:{endpoint}};
        if (Object.hasOwn(body.tokens, "refresh")) {
            if (!record(refresh, ["value", "expiresAt"]) || typeof refresh.value !== "string" ||
                refresh.value.length > credentialLimit || !refresh.value.trim()) throw new Error();
            replacement.refresh = {endpoint, value:refresh.value, expiresAt:refresh.expiresAt};
        }
        HttpBearerProvider.validate(replacement, realm);
        return replacement;
    }

    static #expiryKey(value) {
        // Validate the calendar date and compare without dropping fractional precision.
        const match = typeof value === "string" && utcTimestamp.exec(value);
        if (match) {
            const [, seconds, fraction = ""] = match;
            const instant = new Date(seconds + "Z");
            if (!seconds.startsWith("0000") && Number.isFinite(instant.getTime()) && instant.toISOString().slice(0, 19) === seconds) {
                return seconds + fraction.padEnd(7, "0");
            }
        }
        throw new TypeError("Invalid Bearer credential expiration.");
    }
}
