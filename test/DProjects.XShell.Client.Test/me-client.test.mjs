import assert from "node:assert/strict";
import test from "node:test";
import MeClient from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-accounts-login-native/utils/me-client.js";
import HttpBearerProvider from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-accounts/services/accounts/connections/providers/http-bearer.js";

const endpoint = "https://login.example.test/api/me";
const token = "fixture.+/_~-token==";
const account = {issuer:" https://Auth.example ", subject:"Account-123", expiresAt:"2026-12-15T12:15:00.1234567Z",
    claims:[{type:"name", value:"Example"}, {type:"group", value:"One"}, {type:"group", value:"One"}, {type:"other", value:""}]};
const error = {message:"MeEndpoint did not return valid authenticated account information."};

test("MeClient pins its HTTPS endpoint and applies the Account Connection Bearer syntax with restrictive Fetch options", async () => {
    const calls = [];
    const client = new MeClient({endpoint, fetch:async (...args) => {
        calls.push(args);
        return Response.json(account);
    }});
    const pattern = new RegExp(HttpBearerProvider.optionsSchema.properties.token.pattern, "u");
    for (const invalid of ["http://login.example.test/api/me", "https://name@login.example.test/api/me", endpoint + "#fragment",
        endpoint + "?next=elsewhere", endpoint + "/%2E%2E", endpoint + "/%2Fother", "https://127.1/me"]) {
        assert.throws(() => new MeClient({endpoint:invalid}), {message:"Invalid MeEndpoint client configuration."});
    }
    for (const invalid of ["", "Bearer value", "value\r\nx-header: value", "a=b", "="]) {
        assert.equal(pattern.test(invalid), false);
        await assert.rejects(client.getIdentity(invalid), {message:"Invalid MeEndpoint request."});
    }
    assert.deepEqual(calls, []);
    assert.equal(pattern.test(token), true);
    assert.deepEqual(await client.getIdentity(token), account);
    const [[url, {signal, ...request}]] = calls;
    assert.equal(calls.length, 1);
    assert.equal(url, endpoint);
    assert.ok(signal instanceof AbortSignal);
    assert.deepEqual(request, {method:"GET", credentials:"omit", redirect:"error", cache:"no-store", referrerPolicy:"no-referrer",
        headers:{Accept:"application/json", Authorization:"Bearer " + token}});
});

test("MeClient preserves nullable identifiers and rejects malformed and oversized responses without retries", async () => {
    let response, requests = 0;
    const client = new MeClient({endpoint, fetch:async () => { requests++; return response; }});
    const missing = {issuer:null, subject:null, expiresAt:null, claims:[]};
    response = Response.json(missing);
    assert.deepEqual(await client.getIdentity(token), missing);
    const redirected = Response.json(account);
    Object.defineProperty(redirected, "redirected", {value:true});
    const oversize = new ReadableStream({start(controller) {
        for (let index = 0; index < 5; index++) controller.enqueue(new Uint8Array(64 * 1024).fill(32));
        controller.close();
    }});
    for (const invalid of [
        Response.json({...account, subject:42}), Response.json({...account, extra:true}),
        Response.json({issuer:null, claims:[], expiresAt:null}),
        Response.json({...account, expiresAt:"2026-02-31T12:00:00Z"}),
        Response.json({...account, claims:[{type:" ", value:"sample"}]}),
        Response.json({...account, claims:[{type:"name", value:"a".repeat(4097)}]}),
        Response.json({...account, claims:Array(129).fill(account.claims[0])}),
        Response.json({message:"private fixture diagnostic"}, {status:401}), redirected,
        new Response("{}", {headers:{"Content-Type":"text/plain"}}),
        new Response(Uint8Array.of(0xff), {headers:{"Content-Type":"application/json"}}),
        new Response("{}", {headers:{"Content-Type":"application/json", "Content-Length":"262145"}}),
        new Response(oversize, {headers:{"Content-Type":"application/json"}})
    ]) {
        response = invalid;
        const before = requests;
        await assert.rejects(client.getIdentity(token), error);
        assert.equal(requests, before + 1);
    }
});

test("MeClient bounds the request and cancels body reads without exposing caller or network diagnostics", async () => {
    const reason = new Error("private fixture diagnostic");
    const caller = new AbortController();
    let requests = 0;
    const streamStarted = Promise.withResolvers(), streamCancelled = Promise.withResolvers();
    const client = new MeClient({endpoint, fetch:async () => {
        requests++;
        const body = new ReadableStream({
            pull() { streamStarted.resolve(); },
            cancel() { streamCancelled.resolve(); }
        });
        return new Response(body, {headers:{"Content-Type":"application/json"}});
    }});
    const aborted = {name:"AbortError", message:"The MeEndpoint request was cancelled."};
    await assert.rejects(client.getIdentity(token, {signal:AbortSignal.abort(reason)}), aborted);
    assert.equal(requests, 0);
    const reading = client.getIdentity(token, {signal:caller.signal});
    await streamStarted.promise;
    caller.abort(reason);
    await assert.rejects(reading, aborted);
    await streamCancelled.promise;
    assert.equal(requests, 1);

    const timed = new MeClient({endpoint, timeoutMs:15, fetch:async (_url, {signal}) =>
        new Promise((_, reject) => signal.addEventListener("abort", () => reject(reason), {once:true}))});
    const keepAlive = setTimeout(() => {}, 1000);
    try {
        await assert.rejects(timed.getIdentity(token), {name:"TimeoutError", message:"The MeEndpoint request timed out."});
    } finally { clearTimeout(keepAlive); }
    await assert.rejects(new MeClient({endpoint, fetch:async () => { throw reason; }}).getIdentity(token),
        actual => actual.message === error.message && actual.cause === undefined);
});
