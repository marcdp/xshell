import assert from "node:assert/strict";
import test from "node:test";

import ModulesPage from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/pages/preferences/modules.js";

const first = {id: "first", url: "https://example.test/first/catalog/index.json", label: "First repository", tags: ["local"]};
const second = {id: "second", url: "https://example.test/second/index.json"};

function loadPage(t, repositories, fetchIndex) {
    // Exercise the load hook and capture its background work separately from Page startup.
    const fetch = t.mock.method(globalThis, "fetch", fetchIndex);
    const state = structuredClone(ModulesPage.state);
    const modules = {registry: [{id: "x", label: "X"}, {id: "x-test", label: "XShell Test"}]};
    const config = {app: {repositories}, xshell: {label: "XShell"}};
    const controller = ModulesPage.controller({state, config, modules});
    const discover = t.mock.method(controller, "discoverAvailableModules");
    assert.equal(controller.load(), undefined);
    return {state, controller, fetch, completed: discover.mock.calls[0].result};
}

test("Modules Preferences lists only uninstalled modules in alphabetical order using repository precedence", async t => {
    // Hold back the first response so completion order differs from configured precedence.
    const pending = Promise.withResolvers();
    const {state, fetch, completed} = loadPage(t, [first, second], async url => url === first.url ? pending.promise : Response.json({modules: {
        beta: {url: "beta/index.json"}, shared: {url: "duplicate/index.json"}
    }}));
    assert.deepEqual(state.repositories.map(repo => [repo.id, repo.label, repo.tags]), [
        [first.id, first.label, first.tags], [second.id, second.url, []]
    ]);
    assert.deepEqual(state.modules.map(module => module.id), ["x", "x-test", "xshell"]);
    assert.match(state.availableModulesMessage, /loading/i);
    assert.deepEqual(fetch.mock.calls.map(call => call.arguments[0]), [first.url, second.url]);

    pending.resolve(Response.json({id: "ignored-catalog-id", modules: {
        xshell: {url: "xshell/index.json"}, x: {url: "x/index.json"}, "x-test": {url: "x-test/index.json"},
        shared: {url: "../shared/index.json"}, alpha: {url: "/modules/alpha/index.json"}
    }}));
    await completed;

    assert.deepEqual(state.availableModules, [
        {id: "alpha", repository: first.id, url: "https://example.test/modules/alpha/index.json"},
        {id: "beta", repository: second.id, url: "https://example.test/second/beta/index.json"},
        {id: "shared", repository: first.id, url: "https://example.test/first/shared/index.json"}
    ]);
    assert.equal(state.availableModulesMessage, "");
    assert.deepEqual(fetch.mock.calls.map(call => call.arguments[0]), [first.url, second.url]);
});

test("Modules Preferences keeps successful catalog results when other indexes fail", async t => {
    // Cover network failure, HTTP failure, invalid JSON, and invalid index shapes and links.
    const responses = [
        () => { throw new TypeError("Network unavailable"); },
        () => new Response(null, {status: 503}),
        () => new Response("broken JSON"),
        () => Response.json({modules: []}),
        () => Response.json({modules: {invalid: {url: "javascript:void(0)"}}}),
        () => Response.json({modules: {available: {url: "available/index.json"}}})
    ];
    const repositories = responses.map((_, index) => ({id: `repo-${index}`, url: `https://example.test/${index}/index.json`}));
    const {state, completed} = loadPage(t, repositories, url => responses[repositories.findIndex(repo => repo.url === url)]());
    await completed;

    assert.equal(state.repositories.length, responses.length);
    assert.equal(state.modules.length, 3);
    assert.deepEqual(state.availableModules, [{id: "available", repository: "repo-5", url: "https://example.test/5/available/index.json"}]);
    assert.match(state.availableModulesMessage, /some repository indexes could not be loaded/i);
});

test("Modules Preferences distinguishes an empty list from unavailable catalogs", async t => {
    await t.test("no configured repositories", async t => {
        const {state, fetch, completed} = loadPage(t, [], () => assert.fail("No repositories to fetch"));
        await completed;
        assert.deepEqual(state.availableModules, []);
        assert.match(state.availableModulesMessage, /no available modules/i);
        assert.equal(fetch.mock.callCount(), 0);
    });

    await t.test("only installed modules are advertised", async t => {
        const {state, completed} = loadPage(t, [first], async () => Response.json({modules: {x: {url: "x/index.json"}}}));
        await completed;
        assert.deepEqual(state.availableModules, []);
        assert.match(state.availableModulesMessage, /no available modules/i);
    });

    await t.test("all configured repositories fail", async t => {
        const {state, completed} = loadPage(t, [first], async () => new Response(null, {status: 404}));
        await completed;
        assert.deepEqual(state.availableModules, []);
        assert.match(state.availableModulesMessage, /no repository indexes could be loaded/i);
    });
});

test("Modules Preferences cancels discovery when the Page is unloaded", async t => {
    const pending = Promise.withResolvers();
    const {state, controller, fetch, completed} = loadPage(t, [first], () => pending.promise);
    controller.unload();
    assert.equal(fetch.mock.calls[0].arguments[1].signal.aborted, true);
    pending.resolve(Response.json({modules: {available: {url: "available/index.json"}}}));
    await completed;
    assert.deepEqual(state.availableModules, []);
});
