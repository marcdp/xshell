import assert from "node:assert/strict";
import {setTimeout as delay} from "node:timers/promises";
import test from "node:test";
import LoginClient, {LoginClientError} from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-accounts-login-native/utils/login-client.js";
import {passwordSchema, verificationSchema} from "./fixtures/login-challenge-schemas.mjs";

const endpoint = "https://login.example.test:8443/apps/demo/Login";
const json = (value, {status = 200, headers = {}} = {}) =>
    new Response(JSON.stringify(value), {status, headers:{"Content-Type":"application/json", ...headers}});
const form = (schema, transaction) => ({status:"challenge", challenge:{type:"form", schema}, ...(transaction === undefined ? {} : {transaction})});
const access = {value:" sample opaque access value ", expiresAt:"2026-12-15T10:15:00.1234567Z"};
const refresh = {value:"sample opaque refresh value", expiresAt:"2026-12-22T10:15:00Z"};
const rejectCode = (promise, code) => assert.rejects(promise, {name:"LoginClientError", code});

function fixture(replies, options) {
    // Record local Fetch calls and return the supplied responses in order.
    const calls = [];
    const client = new LoginClient({endpoint, ...options, async fetch(url, request) {
        calls.push({url:new URL(url), request});
        assert.ok(replies.length, "Unexpected extra Fetch dispatch");
        const reply = replies.shift();
        return typeof reply === "function" ? reply(url, request) : reply;
    }});
    return {client, calls};
}

test("derives operations from the configured HTTPS mount and preserves provider ID case", async () => {
    for (const [base, expected] of [[endpoint, endpoint], [endpoint + "/", endpoint],
        ["https://login.example.test", "https://login.example.test"],
        ["https://login.example.test/caf%C3%A9/v1", "https://login.example.test/caf%C3%A9/v1"],
        ["https://[::1]:8443/", "https://[::1]:8443"]]) {
        const {client, calls} = fixture([json([]), json({status:"failure"})], {endpoint:base});
        await client.listProviders();
        await client.exchange("Case.Sensitive_ID-1");
        assert.deepEqual(calls.map(call => call.url.href), [expected + "/providers", expected + "/providers/Case.Sensitive_ID-1"]);
        assert.equal(calls[0].request.method, "GET");
        assert.equal(calls[1].request.method, "POST");
    }

    // Refuse ambiguous configurations and IDs before sending any request.
    for (const invalid of ["http://localhost", "http://login.example.test", "https:/login.example.test", "https://",
        "https://user:example@login.example.test", "https://@login.example.test", endpoint + "?", endpoint + "#",
        endpoint + "?source=a", endpoint + "#top", endpoint + "/..", endpoint + "/./login", endpoint + "/%2E%2E",
        endpoint + "/%2fother", endpoint + "/%5Cother", endpoint + "/%252f", endpoint + "/%00", endpoint + "/%not-an-escape",
        endpoint + "//other", endpoint + "\\other", " https://login.example.test", "https://0177.0.0.1",
        "https://login.example.test:", "https://login.example.test:65536", new URL(endpoint)]) {
        assert.throws(() => new LoginClient({endpoint:invalid}), {name:"LoginClientError", code:"invalid-endpoint"});
    }
    const {client, calls} = fixture([]);
    for (const id of ["", ".", "..", "Bad/ID", "Bad\\ID", "https://other.example.test", "%2e%2e", "Ab?", "Ab#",
        "White Space", "Lower\n", "a".repeat(129), null]) await rejectCode(client.exchange(id), "invalid-request");
    assert.equal(calls.length, 0);
});

test("discovery preserves order, display text and case-sensitive IDs", async () => {
    const catalog = [{id:"Local", label:"  Username and password  ", description:"Example <display text>"},
        {id:"local", label:"Local account", description:"Second provider"}];
    const {client, calls} = fixture([json(catalog), json([])]);
    const result = await client.listProviders();
    assert.deepEqual(result, catalog);
    result[0].label = "Changed locally";
    assert.equal(catalog[0].label, "  Username and password  ");
    assert.deepEqual(await client.listProviders(), []);
    assert.equal(calls.length, 2);

    for (const bad of [null, {}, [{...catalog[0], handler:"private"}], [catalog[0], catalog[0]],
        [{...catalog[0], id:"."}], [{...catalog[0], label:" "}], [{...catalog[0], label:4}],
        [{...catalog[0], description:null}], [{...catalog[0], description:"a".repeat(2049)}],
        Array.from({length:129}, (_, index) => ({...catalog[0], id:String(index)}))]) {
        await rejectCode(fixture([json(bad)]).client.listProviders(), "invalid-response");
    }
});

test("exchanges are explicit, admit each form and preserve submitted strings and transactions", async () => {
    const first = "  sample transaction with spaces/and? punctuation  ";
    const second = "";
    const {client, calls} = fixture([
        json(form(passwordSchema, first)), json(form(verificationSchema, second)),
        json({status:"success", tokens:{access, refresh}}),
        json({status:"success", tokens:{access}}), json({status:"success", data:{welcome:true}}),
        json({status:"failure", message:"Try again", data:{canRetry:true}})
    ]);
    assert.deepEqual(await client.exchange("Local"), form(passwordSchema, first));
    const password = {transaction:first, data:{username:"Sample.User", password:"  demo only  "}};
    assert.deepEqual(await client.exchange("Local", password), form(verificationSchema, second));
    const verification = {transaction:second, data:{code:"001234"}};
    assert.deepEqual(await client.exchange("Local", verification), {status:"success", tokens:{access, refresh}});
    assert.deepEqual(await client.exchange("Local"), {status:"success", tokens:{access}});
    assert.deepEqual(await client.exchange("Local"), {status:"success", data:{welcome:true}});
    assert.deepEqual(await client.exchange("Local"), {status:"failure", message:"Try again", data:{canRetry:true}});
    assert.deepEqual(calls.slice(0, 3).map(({request}) => JSON.parse(request.body)), [{}, password, verification]);
    for (const {request, url} of calls) {
        assert.equal(request.credentials, "omit");
        assert.equal(request.redirect, "error");
        assert.equal(request.cache, "no-store");
        assert.equal(request.referrerPolicy, "no-referrer");
        assert.deepEqual(request.headers, {Accept:"application/json", "Content-Type":"application/json"});
        assert.equal(url.href, endpoint + "/providers/Local");
    }
});

test("rejects malformed or oversized input without invoking accessors or serializing non-JSON values", async () => {
    const {client, calls} = fixture([]);
    let read = false;
    const accessor = {get password() { read = true; return "sample"; }};
    const circular = {};
    circular.self = circular;
    let nested = {};
    for (let index = 0; index < 32; index++) nested = {nested};
    for (const request of [null, [], {extra:true}, {transaction:null}, {transaction:undefined},
        {transaction:"a".repeat(8193)}, {data:[]}, {data:null}, {data:{field:undefined}}, {data:{field:Infinity}},
        {data:{field:42n}}, {data:{field:new Date()}}, {data:{field:[, "sample"]}}, {data:{field:() => true}},
        {data:{[Symbol()]:true}}, {data:accessor}, {data:circular}, {data:nested}]) {
        await rejectCode(client.exchange("Local", request), "invalid-request");
    }
    // Check both the traversal limit and the final UTF-8 byte limit.
    await rejectCode(client.exchange("Local", {data:{note:"a".repeat(64 * 1024)}}), "request-too-large");
    await rejectCode(client.exchange("Local", {data:{note:"é".repeat(36_000)}}), "request-too-large");
    assert.equal(read, false);
    assert.equal(calls.length, 0);
});

test("enforces public response shapes and status-dependent invariants", async () => {
    for (const bad of [
        null, [], {}, {status:"other"}, {status:"success", privateResult:{}}, {status:"success", data:[]},
        {status:"success", message:42}, {status:"failure", transaction:""}, {status:"success", challenge:{}},
        {status:"failure", challenge:{}}, {status:"challenge", tokens:{access}, challenge:{type:"future"}},
        {status:"challenge"}, {status:"challenge", transaction:null, challenge:{type:"future"}},
        {status:"challenge", challenge:{type:" "}}, {status:"challenge", challenge:{type:"future", schema:null}},
        {status:"challenge", challenge:{type:"future", schema:[], url:"/example"}},
        {status:"challenge", challenge:{type:"form", schema:true}}, {status:"challenge", challenge:{type:"form", schema:{type:"string"}}},
        {status:"failure", tokens:{access}}, {status:"success", tokens:null}
    ]) await rejectCode(fixture([json(bad)]).client.exchange("Local"), "invalid-response");

    let nested = {};
    for (let index = 0; index < 32; index++) nested = {nested};
    for (const data of [{nested}, {items:Array(16384).fill(null)}]) {
        await rejectCode(fixture([json({status:"failure", data})]).client.exchange("Local"), "invalid-response");
    }
    const overflow = new Response('{"status":"failure","data":{"number":1e999}}', {headers:{"Content-Type":"application/json"}});
    await rejectCode(fixture([overflow]).client.exchange("Local"), "invalid-response");
});

test("rejects unsupported form schemas and keeps other challenge types inert", async () => {
    for (const schema of [
        {...passwordSchema, $ref:"/example"}, {...passwordSchema, allOf:[]},
        {...passwordSchema, properties:{note:{type:"string", maxLength:12, title:"<em>Sample</em>"}}}
    ]) await rejectCode(fixture([json(form(schema))]).client.exchange("Local"), "unsupported-challenge");

    const unknown = {status:"challenge", challenge:{type:"provider-specific",
        schema:false, data:["https://unused.example.test/next", null, {mode:"example"}]}};
    const withoutSchema = {status:"challenge", challenge:{type:"another-type", data:null}};
    const {client, calls} = fixture([json(unknown), json(withoutSchema)]);
    assert.deepEqual(await client.exchange("Local"), unknown);
    assert.deepEqual(await client.exchange("Local"), withoutSchema);
    assert.equal(calls.length, 2);
});

test("checks opaque credentials and compares UTC expirations without losing fractional precision", async () => {
    const equal = {...refresh, expiresAt:access.expiresAt};
    const {client} = fixture([json({status:"success", tokens:{access, refresh:equal}})]);
    assert.deepEqual(await client.exchange("Local"), {status:"success", tokens:{access, refresh:equal}});
    for (const tokens of [{}, {refresh}, {access:null}, {access, refresh:null}, {access, other:"value"},
        {access:{...access, type:"Bearer"}}, {access:{...access, value:" "}}, {access:{...access, value:"x".repeat(131073)}},
        {access:{...access, expiresAt:"2026-12-15T10:15:00+00:00"}},
        {access:{...access, expiresAt:"2026-02-29T10:15:00Z"}},
        {access:{...access, expiresAt:"2026-12-15T24:00:00Z"}},
        {access:{...access, expiresAt:"2026-12-15T10:15:00.12345678Z"}},
        {access:{...access, expiresAt:"0001-01-01T00:00:00Z"}},
        {access, refresh:{...refresh, expiresAt:"2026-12-15T10:15:00.1234566Z"}}]) {
        await rejectCode(fixture([json({status:"success", tokens})]).client.exchange("Local"), "invalid-response");
    }
});

test("uses anonymous Fetch policies for both methods and reports HTTP and network errors without retries or bodies", async () => {
    const marker = "sample confidential diagnostic";
    const {client, calls} = fixture([json([]), new Response(marker, {status:429}),
        Response.redirect("https://unused.example.test/next"), () => { throw new TypeError(marker); }]);
    await client.listProviders();
    const [{request}] = calls;
    assert.deepEqual(request.headers, {Accept:"application/json"});
    assert.equal(request.body, undefined);
    assert.equal(request.credentials, "omit");
    assert.equal(request.redirect, "error");
    assert.equal(request.cache, "no-store");
    assert.equal(request.referrerPolicy, "no-referrer");
    for (const [code, status] of [["http", 429], ["http", 302], ["network", undefined]]) {
        await assert.rejects(client.exchange("Local", {transaction:marker, data:{password:marker}}), error => {
            assert.ok(error instanceof LoginClientError);
            assert.equal(error.code, code);
            assert.equal(error.status, status);
            assert.doesNotMatch(String(error) + JSON.stringify(error), /confidential diagnostic/);
            assert.equal(error.cause, undefined);
            return true;
        });
    }
    assert.equal(calls.length, 4);
});

test("requires UTF-8 JSON and enforces declared and streamed response limits", async () => {
    const {client: accepted} = fixture([json([], {headers:{"Content-Type":'Application/JSON; charset="UTF-8"'}})]);
    assert.deepEqual(await accepted.listProviders(), []);
    for (const response of [new Response("[]"), new Response("[]", {headers:{"Content-Type":"application/problem+json"}}),
        json([], {headers:{"Content-Type":"application/json; charset=utf-16"}}), json([], {headers:{"Content-Encoding":"unknown"}}),
        new Response("{", {headers:{"Content-Type":"application/json"}}),
        new Response(Uint8Array.of(0xff), {headers:{"Content-Type":"application/json"}})]) {
        await rejectCode(fixture([response]).client.listProviders(), "invalid-response");
    }
    const oversized = json([], {headers:{"Content-Length":String(256 * 1024 + 1)}});
    await rejectCode(fixture([oversized]).client.listProviders(), "response-too-large");
    assert.equal(oversized.bodyUsed, true);

    for (const length of [undefined, "1"]) {
        let cancelled = false;
        const chunks = new ReadableStream({
            pull(controller) { controller.enqueue(new Uint8Array(128 * 1024).fill(32)); },
            cancel() { cancelled = true; }
        });
        const headers = {"Content-Type":"application/json"};
        if (length !== undefined) headers["Content-Length"] = length;
        const response = new Response(chunks, {headers});
        await rejectCode(fixture([response]).client.exchange("Local"), "response-too-large");
        assert.equal(cancelled, true);
        assert.equal(response.body.locked, false);
    }
});

test("honors cancellation before dispatch and during Fetch and reading, without returning a late result", async () => {
    const unused = fixture([]);
    const stopped = AbortSignal.abort(new Error("sample sensitive abort reason"));
    await rejectCode(unused.client.listProviders({signal:stopped}), "cancelled");
    await rejectCode(unused.client.exchange("Local", {}, {signal:stopped}), "cancelled");
    await assert.rejects(unused.client.listProviders({signal:"sample sensitive abort reason"}), {
        name:"LoginClientError", code:"invalid-options", message:"Invalid LoginEndpoint client options."
    });
    assert.equal(unused.calls.length, 0);

    // Exercise both an abort-aware Fetch and a late response from an injected implementation.
    const controller = new AbortController();
    const pending = fixture([(_url, {signal}) => new Promise((_resolve, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason), {once:true}))]);
    const fetchRejection = pending.client.listProviders({signal:controller.signal});
    controller.abort(new Error("sample sensitive abort reason"));
    await rejectCode(fetchRejection, "cancelled");

    const lateControl = new AbortController();
    const response = Promise.withResolvers();
    const late = fixture([() => response.promise]);
    const lateResult = late.client.exchange("Local", {}, {signal:lateControl.signal});
    lateControl.abort();
    response.resolve(json({status:"success", tokens:{access}}));
    await rejectCode(lateResult, "cancelled");

    const reading = Promise.withResolvers();
    const readControl = new AbortController();
    let released = false;
    const stream = new ReadableStream({pull() { reading.resolve(); }, cancel() { released = true; }}, {highWaterMark:0});
    const streaming = fixture([new Response(stream, {headers:{"Content-Type":"application/json"}})]);
    const read = streaming.client.exchange("Local", {}, {signal:readControl.signal});
    await reading.promise;
    readControl.abort();
    await rejectCode(read, "cancelled");
    assert.equal(released, true);
    for (const scenario of [pending, late, streaming]) assert.equal(scenario.calls.length, 1);
});

test("times out without retrying an exchange whose dispatch may have succeeded", async () => {
    const {client, calls} = fixture([(_url, {signal}) => new Promise((_resolve, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason), {once:true}))], {timeoutMs:5});
    await Promise.all([rejectCode(client.exchange("Local", {data:{password:"sample"}}), "timeout"), delay(30)]);
    assert.equal(calls.length, 1);
});

test("simultaneous exchanges have independent state and avoid global storage, cookies and events", async t => {
    // Detect any accidental use of the usual persistent or global authentication surfaces.
    for (const name of ["localStorage", "sessionStorage", "indexedDB", "document", "dispatchEvent"]) {
        const previous = Object.getOwnPropertyDescriptor(globalThis, name);
        Object.defineProperty(globalThis, name, {configurable:true, get() { assert.fail("Unexpected access to " + name); }});
        t.after(() => previous ? Object.defineProperty(globalThis, name, previous) : delete globalThis[name]);
    }
    const first = Promise.withResolvers();
    const second = Promise.withResolvers();
    const {client, calls} = fixture([() => first.promise, () => second.promise]);
    const a = client.exchange("First", {transaction:"first draft", data:{code:"001234"}});
    const b = client.exchange("Second", {transaction:"second draft", data:{code:"000042"}});
    second.resolve(json({status:"success", tokens:{access:{...access, value:"second opaque value"}}}));
    first.resolve(json(form(verificationSchema, "continue first")));
    assert.equal((await b).tokens.access.value, "second opaque value");
    assert.equal((await a).transaction, "continue first");
    assert.deepEqual(calls.map(({url, request}) => [url.pathname.split("/").at(-1), JSON.parse(request.body)]),
        [["First", {transaction:"first draft", data:{code:"001234"}}], ["Second", {transaction:"second draft", data:{code:"000042"}}]]);
    assert.equal(JSON.stringify(client), "{}");
});
