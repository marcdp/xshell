import assert from "node:assert/strict";
import test from "node:test";
import AuthFetch from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-accounts/services/auth-fetch.js";
import {makeAccountHandle} from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-accounts/services/accounts/resources/handle.js";

test("Auth Fetch delegates the original Request and options and preserves the streamed Response", async () => {
    const url = "https://example.test/data";
    const input = new Request(url, {method:"PUT", body:"original"});
    const headers = new Headers({"x-request-id":"fixture"});
    const body = new Blob(["override"]);
    const {signal} = new AbortController();
    const options = {connection:"api", method:"POST", headers, body, signal, interactive:false};
    const init = Object.freeze({account:"work", ...options});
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
    const service = new AuthFetch({accounts:{async getByName(name) {
        assert.equal(name, "work");
        return {connections};
    }}});

    const result = await service.fetch(input, init);
    assert.equal(result, response);
    assert.equal(result.status, 503);
    assert.equal(await result.text(), "unavailable");
    assert.equal(input.bodyUsed, false);
});

test("Auth Fetch rejects invalid selectors before lookup and never falls back when a selection is missing", async t => {
    const network = t.mock.method(globalThis, "fetch", () => assert.fail("Unexpected ordinary Fetch"));
    const notFound = Object.assign(new Error("Connection not found"), {code:"connection-not-found"});
    const dependencies = {
        get vault() { assert.fail("Unexpected legacy Vault lookup"); },
        get authenticatedFetch() { assert.fail("Unexpected legacy authenticatedFetch lookup"); },
        accounts: {async getByName(name) {
            if (name === "work") return {connections:{async fetch() { throw notFound; }}};
        }}
    };
    const lookup = t.mock.method(dependencies.accounts, "getByName");
    const service = new AuthFetch(dependencies);
    const url = "https://example.test/data";

    for (const init of [undefined, null, [], {}, {account:"work"}, {connection:"api"}]) {
        await assert.rejects(service.fetch(url, init), TypeError);
    }
    for (const name of [undefined, null, "", 42, "API", " api", "api\n", "my--api", "work:api"]) {
        await assert.rejects(service.fetch(url, {account:name, connection:"api"}), TypeError);
        await assert.rejects(service.fetch(url, {account:"work", connection:name}), TypeError);
    }
    assert.equal(lookup.mock.callCount(), 0);
    await assert.rejects(service.fetch(url, {account:"missing", connection:"api"}), {code:"account-not-found"});
    await assert.rejects(service.fetch(url, {account:"work", connection:"missing"}), error => error === notFound);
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
    const service = new AuthFetch({accounts:{async getByName(name) {
        assert.equal(name, "work");
        return handles.shift();
    }}});
    const init = {account:"work", connection:"api"};
    await assert.rejects(service.fetch(input, {...init, signal:controller.signal}), error => error === aborted);
    await assert.rejects(service.fetch(input, init), error => error === indeterminate);
    assert.equal(handles.length, 0);
});

test("Auth Fetch leaves validation of forwarded options to Connection Fetch", async () => {
    const handle = makeAccountHandle("00000000-0000-0000-0000-000000000001", () => {}, () => assert.fail("Unexpected transport"));
    const service = new AuthFetch({accounts:{async getByName() { return handle; }}});
    const init = Object.defineProperty({account:"work", connection:"api"}, "method", {
        enumerable:true,
        get() { assert.fail("Unexpected option getter access"); }
    });
    await assert.rejects(service.fetch("https://example.test/data", init), /Unsupported Connection Fetch options/);
});
