import {binaryView, checkResourceName, isJsonValue, record} from "../resources/protocol.js";
import {matchesRealm, requestTarget} from "./realm.js";

const initFields = ["method", "headers", "body", "signal", "mode", "credentials", "redirect", "cache", "referrer", "referrerPolicy",
    "integrity", "keepalive", "duplex", "interactive", "connection"];
const metaFields = ["url", "method", "headers", "mode", "integrity", "interactive"];
const conflicts = new Set(["authorization", "proxy-authorization", "cookie", "cookie2", "signature", "signature-input", "dpop",
    "content-digest", "digest", "host", "forwarded"]);
const routingHeader = /^x-(?:http|method|forwarded|original|rewrite|real-ip|remote|host|url|route|routing|proxy|envoy|accel)(?:-|$)/i;
const reservedCustom = /^x-(?:request(?:ed-with|-uri|-url|-host|-method)|auth(?:entication|orization)(?:-|$)|(?:cookie|signature|csrf|xsrf|cors|browser|client-data|sendfile)(?:-|$))/i;

// class
export class ConnectionDiagnosticError extends Error {
    // fields
    code = "connection-diagnostic";
}

export function reservedApiKeyHeader(name) {
    // Keep application credentials out of headers that can modify routing, authentication, or browser behavior.
    return routingHeader.test(name) || reservedCustom.test(name);
}

function assertMode(mode) {
    if (mode !== "cors" && mode !== "same-origin") throw new TypeError("Connections require cors or same-origin request mode.");
}

function headerPairs(value) {
    return Array.isArray(value) && [...value].every(pair =>
        Array.isArray(pair) && pair.length === 2 && typeof pair[0] === "string" && typeof pair[1] === "string");
}

function assertUnusedStream(stream) {
    // Let the native BodyInit check detect a disturbed stream without reading or locking it.
    try { new Response(stream); }
    catch { throw new TypeError("Connection Request body is consumed or locked."); }
}

export function prepareFetch(input, init = {}) {
    // Validate RequestInit before preparing a metadata-only native Request; leave the caller's body untouched.
    if (!record(init, [], initFields) || Reflect.ownKeys(init).some(key => {
        const field = Object.getOwnPropertyDescriptor(init, key);
        return !initFields.includes(key) || !field.enumerable || !Object.hasOwn(field, "value");
    })) {
        throw new TypeError("Unsupported Connection Fetch options; use connection as the only selection option.");
    }
    if (Object.hasOwn(init, "interactive") && typeof init.interactive !== "boolean") {
        throw new TypeError("Connection interactive must be a boolean.");
    }
    // Web IDL treats undefined dictionary members as absent, but null is an explicit value.
    const overrides = Object.fromEntries(initFields.filter(key => Object.hasOwn(init, key)).map(key => [key, init[key]])
        .filter(([, value]) => value !== undefined));
    const {connection, body, interactive, headers:headerInit, ...requestInit} = overrides;
    if (connection !== undefined) checkResourceName(connection, "Connection");
    const source = input instanceof Request ? input : null;
    const url = source?.url ?? (input instanceof URL ? input.href : input);
    requestTarget(url);
    if (requestInit.keepalive || source?.keepalive) throw new TypeError("Connections do not support keepalive requests.");
    assertMode(requestInit.mode === undefined ? source?.mode ?? "cors" : requestInit.mode);
    // Keep unguarded header names for the worker's conflict checks, even if the native Request would discard them.
    const headers = new Headers(headerInit === undefined ? source?.headers : headerInit);
    const probe = new Request(url, {method:source?.method, mode:source?.mode, signal:source?.signal,
        integrity:source?.integrity, ...requestInit, headers});
    const signal = probe.signal;
    signal.throwIfAborted();
    const inherited = body == null && source?.body != null;
    if (inherited && source.bodyUsed) throw new TypeError("Connection Request body is consumed or locked.");
    const payload = inherited ? source.body : body;
    if (payload != null && ["GET", "HEAD"].includes(probe.method)) throw new TypeError("GET and HEAD requests cannot have a body.");
    if (!inherited && payload instanceof ReadableStream && requestInit.duplex !== "half") {
        throw new TypeError("A Connection streaming upload requires duplex: 'half'.");
    }
    const handoff = prepareBody(payload);
    return {signal, handoff, connection, metadata:{url, method:probe.method, headers:[...headers], mode:probe.mode,
        integrity:probe.integrity, interactive:interactive !== false}};
}

function prepareBody(body) {
    // Snapshot reusable input without buffering File or Blob contents or transferring a stream before admission.
    if (body == null) return () => ({body:{kind:"none"}, transfer:[]});
    if (typeof body === "string") return () => ({body:{kind:"text", value:body}, transfer:[]});
    if (body instanceof URLSearchParams) {
        const value = body.toString();
        return () => ({body:{kind:"params", value}, transfer:[]});
    }
    if (body instanceof Blob) return () => ({body:{kind:"blob", value:body}, transfer:[]});
    if (body instanceof FormData) {
        const value = [...body].map(([key, item]) => typeof item === "string" ? [key, item] : [key, item, item.name]);
        return () => ({body:{kind:"form", value}, transfer:[]});
    }
    const view = binaryView(body);
    if (view) {
        const value = view.slice().buffer;
        return () => ({body:{kind:"bytes", value}, transfer:[value]});
    }
    if (body instanceof ReadableStream) {
        assertUnusedStream(body);
        return () => {
            assertUnusedStream(body);
            return {body:{kind:"stream", value:body}, transfer:[body]};
        };
    }
    throw new TypeError("Unsupported Connection Fetch body.");
}

export function checkFetchMetadata(metadata) {
    // Strict wire validation precedes authentication and admission.
    if (!record(metadata, metaFields) || !isJsonValue(metadata) || typeof metadata.method !== "string" || typeof metadata.integrity !== "string" ||
        typeof metadata.interactive !== "boolean" || !headerPairs(metadata.headers)) {
        throw new TypeError("Invalid Connection Fetch metadata.");
    }
    const target = requestTarget(metadata.url);
    assertMode(metadata.mode);
    const headers = new Headers(metadata.headers);
    if ([...headers.keys()].some(name => conflicts.has(name) || routingHeader.test(name))) {
        throw new TypeError("Request already has authentication or routing headers.");
    }
    makeRequest(metadata);
    return target;
}

export function readBody(body) {
    // Reconstruct native BodyInit and reject malformed input instead of coercing it.
    if (record(body, ["kind"]) && body.kind === "none") return undefined;
    if (record(body, ["kind", "value"])) {
        const {kind, value} = body;
        if (kind === "text" && typeof value === "string") return value;
        if (kind === "params" && typeof value === "string") return new URLSearchParams(value);
        if (kind === "bytes" && value instanceof ArrayBuffer && binaryView(value)) return value;
        if (kind === "blob" && value instanceof Blob) return value;
        if (kind === "stream" && value instanceof ReadableStream) { assertUnusedStream(value); return value; }
        if (kind === "form" && Array.isArray(value)) {
            const form = new FormData();
            for (const pair of value) {
                if (!Array.isArray(pair) || typeof pair[0] !== "string") throw new TypeError("Invalid Connection form data.");
                if (pair.length === 2 && typeof pair[1] === "string") form.append(...pair);
                else if (pair.length === 3 && pair[1] instanceof Blob && typeof pair[2] === "string") form.append(...pair);
                else throw new TypeError("Invalid Connection form data.");
            }
            return form;
        }
    }
    throw new TypeError("Invalid Connection Fetch body.");
}

const policy = {credentials:"omit", redirect:"error", cache:"no-store", referrer:"", referrerPolicy:"no-referrer", keepalive:false};

export function makeRequest(metadata, body, signal) {
    // Construct the worker-owned Request with its cancellation and transport policy already installed.
    return new Request(metadata.url, {method:metadata.method, mode:metadata.mode, headers:metadata.headers, integrity:metadata.integrity,
        ...policy, body, signal, ...(body instanceof ReadableStream && {duplex:"half"})});
}

export function guardedFetch(request, realm, signal, check) {
    // Validate the actual destination and enforce policy again after provider preparation.
    check();
    if (!(request instanceof Request) || !matchesRealm(requestTarget(request.url), realm)) throw new Error("Request is outside the Connection realm.");
    assertMode(request.mode);
    if (request.keepalive || request.bodyUsed || request.body?.locked) throw new TypeError("Invalid Connection provider request.");
    const outbound = new Request(request, {...policy, signal});
    for (const [name, value] of request.headers) {
        if (outbound.headers.get(name) !== value) throw new Error("A request header changed during Connection preparation.");
    }
    // Do not forward native Fetch errors that could carry credential-bearing details.
    return fetch(outbound).catch(() => {
        check();
        throw new TypeError("Connection network request failed.");
    });
}

export function isHttpResponse(response) {
    // Recognize only native, visible HTTP responses, including HTTP error statuses.
    return response instanceof Response && response.status >= 200 && response.status <= 599 &&
        ["basic", "cors", "default"].includes(response.type);
}

export function transferResponse(response, signal, check, finish, head = false) {
    // Return only native filtered response metadata and a bounded, pull-driven stream.
    if (!isHttpResponse(response)) {
        void response?.body?.cancel().catch(() => {});
        throw new TypeError("Unsupported Connection response.");
    }
    const value = {status:response.status, statusText:response.statusText, headers:[...response.headers],
        url:response.url, redirected:response.redirected, type:response.type, body:null};
    if (!response.body) return value;
    // Some browser Fetch implementations expose an empty stream for null-body responses.
    if (head || [204, 205, 304].includes(response.status)) {
        void response.body.cancel().catch(() => {});
        return value;
    }
    const reader = response.body.getReader();
    let active = true;
    let stream;
    const clear = reason => {
        if (!active) return;
        active = false;
        signal.removeEventListener("abort", abort);
        if (reason !== undefined) void reader.cancel(reason).catch(() => {});
        reader.releaseLock();
        finish();
    };
    const abort = () => {
        const error = new DOMException("Connection operation cancelled.", "AbortError");
        stream.error(error);
        clear(error);
    };
    value.body = new ReadableStream({
        start(controller) {
            stream = controller;
            if (signal.aborted) abort();
            else signal.addEventListener("abort", abort, {once:true});
        },
        async pull(controller) {
            try {
                check();
                const chunk = await reader.read();
                if (!active) return;
                check();
                if (!chunk.done) controller.enqueue(chunk.value);
                else { controller.close(); clear(); }
            } catch {
                if (!active) return;
                const error = new TypeError("Connection response stream failed.");
                controller.error(error);
                clear(error);
            }
        },
        cancel() { clear(new DOMException("Connection response cancelled.", "AbortError")); }
    }, {highWaterMark:0});
    return value;
}

export function readResponse(value) {
    // A native Response can carry the status, headers and body but not Fetch's internal URL/type slots.
    if (!record(value, ["status", "statusText", "headers", "url", "redirected", "type", "body"]) ||
        (value.body !== null && !(value.body instanceof ReadableStream)) || typeof value.url !== "string" ||
        !Number.isInteger(value.status) || value.status < 200 || value.status > 599 || typeof value.statusText !== "string" ||
        typeof value.redirected !== "boolean" || !["basic", "cors", "default"].includes(value.type) || !headerPairs(value.headers)) {
        throw new TypeError("Invalid Connection response.");
    }
    const response = new Response(value.body, {status:value.status, statusText:value.statusText, headers:value.headers});
    Object.defineProperties(response, {
        url:{value:value.url}, redirected:{value:value.redirected}, type:{value:value.type}
    });
    return response;
}
