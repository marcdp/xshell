import assert from "node:assert/strict";
import test from "node:test";
import AuthFetch from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-accounts/services/auth-fetch.js";
import {makeAccountHandle} from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-accounts/services/accounts/resources/handle.js";

function authFetch(accounts) {
    // Resolve the shared parser from the framework generation used by this fixture.
    const config = {xshell:{assets:{path:"/_assets/xshell"}}};
    const resolver = {resolve(id) {
        assert.equal(id, "esm:/_assets/xshell/utils/connection.js");
        return {url:new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/utils/connection.js", import.meta.url).href};
    }};
    return new AuthFetch({accounts, config, resolver});
}

test("Auth Fetch delegates ordinary requests with their native options intact", async t => {
    const input = new Request("https://example.test/data");
    const response = new Response("ordinary");
    const network = t.mock.method(globalThis, "fetch", async () => response);
    const service = authFetch({getByName() { assert.fail("Unexpected Account lookup"); }});
    const options = {headers:new Headers(), signal:new AbortController().signal, keepalive:true, redirect:"manual"};
    for (const init of [undefined, null, options, {...options, connection:undefined}, {...options, connection:null}, {...options, connection:""}]) {
        assert.equal(await service.fetch(input, init), response);
        assert.deepEqual(network.mock.calls.at(-1).arguments, [input, init]);
    }
});

test("Auth Fetch delegates the original Request and options and preserves the streamed Response", async () => {
    const url = "https://example.test/data";
    const input = new Request(url, {method:"PUT", body:"original"});
    const headers = new Headers({"x-request-id":"fixture"});
    const body = new Blob(["override"]);
    const {signal} = new AbortController();
    const options = {connection:"api", method:"POST", headers, body, signal, interactive:false};
    const init = Object.freeze({...options, connection:"work:api"});
    const response = new Response(new Blob(["unavailable"]).stream(), {status:503});
    const connections = {
        fetch(request, forwarded) {
            assert.equal(this, connections);
            assert.equal(request, input);
            assert.deepEqual(forwarded, options);
            for (const field of ["headers", "body", "signal"]) assert.equal(forwarded[field], options[field]);
            return response;
        }
    };
    const service = authFetch({async getByName(name) {
        assert.equal(name, "work");
        return {connections};
    }});

    const result = await service.fetch(input, init);
    assert.equal(result, response);
    assert.equal(result.status, 503);
    assert.equal(await result.text(), "unavailable");
    assert.equal(input.bodyUsed, false);
});

test("Auth Fetch leaves automatic realm selection to the named Account", async () => {
    const response = new Response("automatic");
    const service = authFetch({async getByName(name) {
        assert.equal(name, "work");
        return {connections:{async fetch(input, init) {
            assert.equal(input, "https://example.test/data");
            assert.deepEqual(init, {interactive:false});
            return response;
        }}};
    }});
    assert.equal(await service.fetch("https://example.test/data", {connection:"work", interactive:false}), response);
});

test("Auth Fetch rejects invalid selectors before lookup and never falls back when a selection is missing", async t => {
    const network = t.mock.method(globalThis, "fetch", () => assert.fail("Unexpected ordinary Fetch"));
    const notFound = Object.assign(new Error("Connection not found"), {code:"connection-not-found"});
    const ambiguous = Object.assign(new Error("Multiple Connections match"), {code:"connection-ambiguous"});
    const accounts = {async getByName(name) {
        if (name === "work") return {connections:{async fetch(input, init) { throw init.connection ? notFound : ambiguous; }}};
    }};
    const lookup = t.mock.method(accounts, "getByName");
    const service = authFetch(accounts);
    const url = "https://example.test/data";

    for (const init of [[], {account:"work"}, {account:undefined, connection:"work:api"},
        Object.defineProperty({}, "connection", {get() { assert.fail("Unexpected option getter access"); }, enumerable:true})]) {
        await assert.rejects(service.fetch(url, init), TypeError);
    }
    for (const connection of [42, false, {}, "API", " api", "api\n", "my--api", ":api", "work:", "work:API", "work:api:extra"]) {
        await assert.rejects(service.fetch(url, {connection}), TypeError);
    }
    assert.equal(lookup.mock.callCount(), 0);
    await assert.rejects(service.fetch(url, {connection:"missing:api"}), {code:"account-not-found"});
    await assert.rejects(service.fetch(url, {connection:"work:missing"}), error => error === notFound);
    await assert.rejects(service.fetch(url, {connection:"work"}), error => error === ambiguous);
    assert.equal(network.mock.callCount(), 0);
});

test("Auth Fetch resolves a fresh Account handle and propagates cancellation and request outcomes", async () => {
    const input = new URL("https://example.test/data");
    const controller = new AbortController();
    const aborted = new DOMException("Cancelled", "AbortError");
    const indeterminate = Object.assign(new Error("Reply lost"), {code:"connection-outcome-indeterminate"});
    const handles = [
        {connections:{fetch(url, {signal}) {
            assert.equal(url, input);
            assert.equal(signal, controller.signal);
            return new Promise((resolve, reject) => {
                signal.addEventListener("abort", () => reject(signal.reason), {once:true});
                controller.abort(aborted);
            });
        }}},
        {connections:{async fetch() { throw indeterminate; }}}
    ];
    const service = authFetch({async getByName(name) {
        assert.equal(name, "work");
        return handles.shift();
    }});
    const init = {connection:"work:api"};
    await assert.rejects(service.fetch(input, {...init, signal:controller.signal}), error => error === aborted);
    await assert.rejects(service.fetch(input, init), error => error === indeterminate);
    assert.equal(handles.length, 0);
});

test("Auth Fetch leaves validation of forwarded options to Connection Fetch", async () => {
    const handle = makeAccountHandle("00000000-0000-0000-0000-000000000001", () => {}, () => assert.fail("Unexpected transport"));
    const service = authFetch({async getByName() { return handle; }});
    const init = Object.defineProperty({connection:"work:api"}, "method", {
        enumerable:true,
        get() { assert.fail("Unexpected option getter access"); }
    });
    await assert.rejects(service.fetch("https://example.test/data", init), /Unsupported Connection Fetch options/);
});
