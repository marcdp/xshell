import assert from "node:assert/strict";
import {setImmediate} from "node:timers/promises";
import test from "node:test";

import Loader from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/loader.js";
import Resolver from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/resolver.js";

const framework = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/xshell", import.meta.url).href;
const fixtures = new URL("./fixtures", import.meta.url).href;
const moduleUrl = source => "data:text/javascript," + encodeURIComponent(source);

function createLoader(rules, appBasePath = framework) {
    // Use real resolution so error context includes application paths and normalized URLs.
    const config = {app: {baseUrl: "https://example.test/"}, xshell: {resolver: {}}};
    const resolver = new Resolver({config});
    for (const [resource, definition] of Object.entries(rules)) resolver.addDefinition(resource, definition);
    const events = [];
    const bus = {emit(name, detail) { events.push({name, detail}); }};
    const loader = new Loader({bus, resolver}, {appBasePath, xshellAssetsPath: "", componentLazy: null});
    return {loader, events, resolver};
}

async function statefulHandler(name) {
    // Isolate fixture module state without sharing handler instances between tests.
    const reference = `/stateful-loader.mjs?${name}`;
    const url = fixtures + reference;
    return {reference, url, fixture: await import(url)};
}

for (const setup of ["unresolved", "import failure"]) {
    test(`a slow rejection and a later ${setup} both settle in one batch`, async t => {
        t.mock.method(console, "error", () => {});
        const {url, fixture} = await statefulHandler(setup.replaceAll(" ", "-"));
        const missingHandler = fixtures + "/not-a-loader.mjs";
        const rules = {
            "resource:warm": {src: "/warm", loader: url},
            "resource:slow": {src: "/slow", loader: url, cache: true}
        };
        if (setup === "import failure") rules["resource:later"] = {src: "/later", loader: missingHandler};
        const {loader, events} = createLoader(rules);
        await loader.load("resource:warm");

        // Gate the concrete failure until after setup has had a chance to fail.
        const started = Promise.withResolvers();
        const gate = Promise.withResolvers();
        const cause = Object.assign(new Error("materialization failed"), {code: "TEST_FAILURE", details: {reason: "fixture"}});
        fixture.handleLoads(() => { started.resolve(); return gate.promise; });
        let settled = false;
        const batch = loader.load(["resource:slow", "resource:later"]);
        const rejection = assert.rejects(batch, error => {
            assert.ok(error instanceof AggregateError);
            const [slow, later] = error.errors;
            assert.equal(error.errors.length, 2);
            assert.equal(slow.name, "ResourceError");
            assert.equal(slow.resource, "resource:slow");
            assert.equal(slow.path, "/slow");
            assert.equal(slow.url, "https://example.test/slow");
            assert.equal(slow.code, cause.code);
            assert.strictEqual(slow.details, cause.details);
            assert.strictEqual(slow.cause, cause);
            assert.equal(later.resource, "resource:later");
            assert.equal(later.name, "ResourceError");
            if (setup === "import failure") {
                assert.equal(later.loader, missingHandler);
                assert.equal(later.path, "/later");
                assert.equal(later.url, "https://example.test/later");
                assert.equal(later.cause.code, "ERR_MODULE_NOT_FOUND");
            } else {
                assert.equal(later.code, "RESOURCE_NOT_FOUND");
                assert.equal(later.cause, undefined);
            }
            return true;
        });
        // Observe the batch and the test assertion immediately, even when running against a broken implementation.
        const checked = rejection.finally(() => { settled = true; });
        void checked.catch(() => {});
        await started.promise;
        await setImmediate();
        const settledEarly = settled;
        gate.reject(cause);
        await checked;
        assert.equal(settledEarly, false);
        assert.deepEqual(loader.registry.map(({resource, status}) => [resource, status]), [
            ["resource:warm", "loaded"], ["resource:slow", "error"]
        ]);
        assert.deepEqual(events.filter(({name}) => name.endsWith(":error")).map(({detail}) => detail.code), [cause.code]);

        // A failed pending cache entry can still be retried after an aggregate failure.
        fixture.handleLoads(() => "retried");
        assert.equal(await loader.load("resource:slow"), "retried");
    });
}

test("one setup failure does not roll back successful materialization or wrap a single error in an aggregate", async () => {
    const {url, fixture} = await statefulHandler("successful-cache");
    const value = {ok: true};
    fixture.handleLoads(() => value);
    const {loader, events, resolver} = createLoader({
        "resource:cached": {src: "/good", loader: url, cache: true},
        "resource:resolve-only": {src: "/resolve-only"}
    });
    assert.ok(resolver.has("resource:resolve-only"));
    await assert.rejects(loader.load({good: "resource:cached", bad: "resource:resolve-only"}), error => {
        assert.equal(error.name, "ResourceError");
        assert.equal(error.resource, "resource:resolve-only");
        assert.equal(error.path, "/resolve-only");
        assert.equal(error.url, "https://example.test/resolve-only");
        assert.match(error.message, /resource:resolve-only.*missing/i);
        assert.ok(error.cause instanceof TypeError);
        return true;
    });

    assert.strictEqual(await loader.load("resource:cached"), value);
    assert.deepEqual(events.map(({name}) => name), ["xshell:loader:resource:fetch", "xshell:loader:resource:loaded"]);
});

test("resolution exceptions and single materialization failures keep the original cause", async t => {
    const {url, fixture} = await statefulHandler("failure-causes");
    const {loader, resolver} = createLoader({
        "resource:good": {src: "/good", loader: url},
        "resource:bad": {src: "/bad", loader: url}
    });
    const resolve = resolver.resolve.bind(resolver);
    const resolutionCause = new Error("resolution failed");
    t.mock.method(resolver, "resolve", resource => {
        if (resource === "resource:throw") throw resolutionCause;
        return resolve(resource);
    });
    const cause = new Error("load failed");
    fixture.handleLoads(url => {
        if (url.endsWith("/bad")) throw cause;
        return true;
    });
    await assert.rejects(loader.load(["resource:good", "resource:throw"]), {name: "ResourceError", resource: "resource:throw", cause: resolutionCause});
    await assert.rejects(loader.load(["resource:bad", "resource:good"]), {name: "ResourceError", resource: "resource:bad", cause});
    assert.equal(loader.registry.filter(item => item.status === "loaded").length, 2);
});

test("ordered and named results are independent of completion order, including duplicate cached requests", async () => {
    const {url, fixture} = await statefulHandler("ordering");
    const started = Promise.withResolvers();
    const gate = Promise.withResolvers();
    fixture.handleLoads((url, {resource}) => {
        if (resource === "resource:first") { started.resolve(); return gate.promise; }
        return {url};
    });
    const {loader, events} = createLoader({
        "resource:first": {src: "/first", loader: url, cache: true},
        "resource:second": {src: "/second", loader: url, cache: true}
    });
    const pending = loader.load(["resource:first", "resource:second", "resource:first"]);
    await started.promise;
    const second = await loader.load("resource:second");
    gate.resolve(42);
    assert.deepEqual(await pending, [42, second, 42]);
    assert.deepEqual(events.filter(({name}) => name.endsWith(":loaded")).map(({detail}) => detail.resource), ["resource:second", "resource:first"]);
    const named = await loader.load({last: "resource:second", ["__proto__"]: "resource:first", first: "resource:first"});
    assert.deepEqual(named, {last: second, ["__proto__"]: 42, first: 42});
    assert.deepEqual(Object.keys(named), ["last", "__proto__", "first"]);
});

test("concurrent cold requests share one stateful handler by effective implementation URL, but runtimes stay isolated", async () => {
    const {reference, url, fixture} = await statefulHandler("identity");
    const rules = {
        "resource:one": {src: "/one", loader: reference},
        "resource:two": {src: "/two", loader: url},
        "resource:three": {src: "/three", loader: reference}
    };
    const {loader} = createLoader(rules, fixtures);
    const [{one, two}, three] = await Promise.all([
        loader.load({one: "resource:one", two: "resource:two"}),
        loader.load("resource:three")
    ]);
    assert.deepEqual([one, two, three], [1, 2, 3]);
    assert.equal(fixture.constructions, 1);
    assert.equal(await loader.load("resource:one"), 4);

    const {loader: other} = createLoader(rules, fixtures);
    assert.equal(await other.load("resource:two"), 1);
    assert.equal(await loader.load("resource:two"), 5);
    assert.equal(fixture.constructions, 2);
});

test("independent cold handlers can materialize while another module is still initializing", {timeout: 5000}, async t => {
    const {url, fixture} = await statefulHandler("independent");
    const entered = Promise.withResolvers();
    const gate = Promise.withResolvers();
    const fast = Promise.withResolvers();
    fixture.handleLoads(() => { fast.resolve(); return "fast"; });
    const key = "xshell-loader-test-import-gate";
    globalThis[key] = {entered, gate};
    t.after(() => { gate.resolve(); delete globalThis[key]; });
    const slow = moduleUrl(`const control = globalThis[${JSON.stringify(key)}];
        control.entered.resolve(); await control.gate.promise; export default class { load() { return "slow"; } }`);
    const {loader, events} = createLoader({
        "resource:slow": {src: "/slow", loader: slow},
        "resource:fast": {src: "/fast", loader: url}
    });
    const pending = loader.load(["resource:slow", "resource:fast"]);
    const result = pending.then(value => ({value}), error => ({error}));
    await Promise.race([Promise.all([entered.promise, fast.promise]), result.then(() => assert.fail("Batch settled before both handlers started"))]);
    assert.deepEqual(events.map(({detail}) => detail.resource), ["resource:fast", "resource:fast"]);
    gate.resolve();
    assert.deepEqual(await pending, ["slow", "fast"]);
});

test("concurrent construction failure retains the shared cause and a later request retries initialization", async () => {
    const {url, fixture} = await statefulHandler("retry");
    const cause = new Error("constructor failed");
    fixture.failNextConstruction(cause);
    const {loader, events} = createLoader({
        "resource:one": {src: "/one", loader: url, cache: true},
        "resource:two": {src: "/two", loader: url}
    });
    const results = await Promise.allSettled([loader.load("resource:one"), loader.load("resource:two")]);
    for (const [index, resource] of ["resource:one", "resource:two"].entries()) {
        const {status, reason} = results[index];
        assert.equal(status, "rejected");
        assert.equal(reason.resource, resource);
        assert.equal(reason.loader, url);
        assert.equal(reason.message.includes("constructor failed"), true);
        assert.strictEqual(reason.cause, cause);
    }
    assert.equal(fixture.constructions, 1);
    assert.deepEqual(loader.registry, []);
    assert.deepEqual(events, []);
    assert.equal(await loader.load("resource:one"), 1);
    assert.equal(await loader.load("resource:two"), 2);
    assert.equal(fixture.constructions, 2);
});

test("invalid handler identifiers and implementations report dispatch context without a concrete attempt", async () => {
    const cases = [
        [false, /identifier/i],
        ["", /identifier/i],
        ["not a handler", /identifier/i],
        [moduleUrl("export const other = 1;"), /default export/i],
        [moduleUrl("export default () => {};"), /constructor/i],
        [moduleUrl("export default class { load = true; }"), /callable load/i]
    ];
    for (const [identifier, message] of cases) {
        const {loader, events} = createLoader({"resource:invalid": {src: "/invalid", loader: identifier}});
        await assert.rejects(loader.load("resource:invalid"), error => {
            assert.equal(error.name, "ResourceError");
            assert.equal(error.resource, "resource:invalid");
            assert.equal(error.path, "/invalid");
            assert.equal(error.url, "https://example.test/invalid");
            assert.equal(error.loader, identifier);
            assert.ok(error.cause instanceof TypeError);
            assert.match(error.cause.message, message);
            return true;
        });
        assert.deepEqual(loader.registry, []);
        assert.deepEqual(events, []);
    }
});

test("JSON and default ESM values include null, scalars and ordinary objects with non-callable cloning properties", async () => {
    const json = value => "data:application/json," + encodeURIComponent(JSON.stringify(value));
    const value = {clone: true, cloneNode: "plain value"};
    const {loader} = createLoader({
        "resource:json-null": {src: json(null), loader: "object-json", cache: true},
        "resource:esm-null": {src: moduleUrl("export default null;"), loader: "esm-js"},
        "resource:no-esm-default": {src: moduleUrl("export const other = 1;"), loader: "esm-js"},
        "resource:boolean": {src: json(false), loader: "object-json"},
        "resource:number": {src: json(0), loader: "object-json"},
        "resource:string": {src: json(""), loader: "object-json"},
        "resource:object": {src: json(value), loader: "object-json", cache: true},
        "resource:class": {src: moduleUrl("export default class Example {}"), loader: "esm-js", cache: true}
    });
    assert.deepEqual(await loader.load([
        "resource:json-null", "resource:esm-null", "resource:no-esm-default",
        "resource:boolean", "resource:number", "resource:string", "resource:object"
    ]), [null, null, undefined, false, 0, "", value]);
    assert.strictEqual(await loader.load("resource:json-null"), null);
    const object = await loader.load("resource:object");
    assert.strictEqual(await loader.load("resource:object"), object);
    const Class = await loader.load("resource:class");
    assert.equal(Class.name, "Example");
    assert.strictEqual(await loader.load("resource:class"), Class);
});

test("empty request shapes remain distinct from omitted, null and empty-string inputs", async () => {
    const {loader} = createLoader({});
    assert.deepEqual(await loader.load([]), []);
    assert.deepEqual(await loader.load({}), {});
    assert.strictEqual(await loader.load(), null);
    assert.strictEqual(await loader.load(null), null);
    assert.strictEqual(await loader.load(""), null);
});

test("clone methods retain their receiver and failures, and cached Responses provide independent bodies", async () => {
    const {url, fixture} = await statefulHandler("cloning");
    const cloneFailure = new Error("clone failed");
    const node = {
        cloneNode(deep) { assert.strictEqual(this, node); assert.equal(deep, true); return {deep}; },
        clone() { assert.fail("cloneNode must take precedence"); }
    };
    fixture.handleLoads((url, {resource}) => resource === "resource:node" ? node : {clone() { throw cloneFailure; }});
    const {loader, events} = createLoader({
        "resource:node": {src: "/node", loader: url, cache: true},
        "resource:broken": {src: "/broken", loader: url, cache: true},
        "resource:response": {src: "data:text/plain,body", loader: "response-http", cache: true}
    });
    const [first, second] = await loader.load(["resource:node", "resource:node"]);
    assert.deepEqual(first, {deep: true});
    assert.notStrictEqual(first, second);
    assert.notStrictEqual(first, node);
    await assert.rejects(loader.load("resource:broken"), error => error === cloneFailure);
    const a = await loader.load("resource:response");
    assert.equal(await a.text(), "body");
    const b = await loader.load("resource:response");
    assert.notStrictEqual(a, b);
    assert.equal(await b.text(), "body");
    assert.equal(loader.registry.length, 3);
    assert.equal(events.filter(({name}) => name.endsWith(":loaded")).length, 3);
});

test("uncached attempts retain only diagnostic metadata and contract descriptions", async () => {
    const {url, fixture} = await statefulHandler("metadata-only");
    fixture.handleLoads(() => ({contract: {description: "Test description"}}));
    const {loader, events} = createLoader({
        "page:uncached": {src: "/uncached", loader: url, cache: false, moduleId: "test"},
        "resource:json": {src: "data:application/json,%7B%7D", loader: "object-json", cache: false},
        "resource:bytes": {src: "data:application/octet-stream,a", loader: "bytes-any", cache: false},
        "resource:response": {src: "data:text/plain,b", loader: "response-http", cache: false}
    });
    const first = await loader.load("page:uncached");
    const second = await loader.load("page:uncached");
    assert.notStrictEqual(first, second);
    const values = await loader.load(["resource:json", "resource:bytes", "resource:response"]);
    assert.deepEqual(values[0], {});
    assert.deepEqual(values[1], Uint8Array.of(97));
    assert.ok(values[2] instanceof Response);
    assert.deepEqual(loader.registry[0], {
        resource: "page:uncached", url: "https://example.test/uncached", path: "/uncached",
        status: "loaded", time: loader.registry[0].time, moduleId: "test", description: "Test description"
    });
    for (const item of loader.registry) {
        assert.equal(typeof item.time, "number");
        assert.equal(Object.hasOwn(item, "value"), false);
        assert.equal(Object.hasOwn(item, "definition"), false);
        assert.equal(Object.isFrozen(item), true);
    }
    assert.equal(loader.registry.length, 5);
    assert.equal(events.length, 10);
});
