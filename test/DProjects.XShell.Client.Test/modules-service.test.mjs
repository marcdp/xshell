import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import Logger from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/logger.js";
import Modules from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/modules.js";
import Services from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services.js";
import { createModuleSelection, moduleSelectionKey } from "./helpers/module-index-composition.mjs";

const frameworkUrl = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/", import.meta.url);
const baseUrl = "https://example.test/app/";
const rawHash = integrity => Buffer.from(integrity.slice(7), "base64").toString("hex");
const physicalFile = (path, integrity, size = 10) => ({ path, size, hash: rawHash(integrity) });
const generation = (path, dependencies = {}) => ({ baseUrl: path + ".dev/", dependencies, files: [{ path: "/index.json", size: null, hash: null }] });

function useSelection(t, value) {
    // Expose the browser storage contract without a real application host.
    const descriptorLocks = Object.getOwnPropertyDescriptor(navigator, "locks");
    Object.defineProperty(navigator, "locks", {configurable:true, value:{async request(_, operation) { return operation(); }}});
    t.after(() => descriptorLocks ? Object.defineProperty(navigator, "locks", descriptorLocks) : delete navigator.locks);
    const key = moduleSelectionKey("/app", "orders");
    const entries = new Map(value ? [[key, JSON.stringify(value)]] : []);
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
        getItem(name) { return entries.get(name) ?? null; },
        setItem(name, json) { entries.set(name, json); }
    } });
    t.after(() => {
        if (descriptor) Object.defineProperty(globalThis, "localStorage", descriptor);
        else delete globalThis.localStorage;
    });
    return () => JSON.parse(entries.get(key), (name, value) => name === "revision" ? undefined : value);
}

test("Modules prepares and persists the highest stable version in configured precedence without changing runtime", async t => {
    const saved = useSelection(t);
    const first = "https://first.test/index.json", second = "https://second.test/index.json";
    const nodes = {
        [first]: { type: "repository", modules: {
            addon: { versions: Object.fromEntries(["1.9.0", "1.10.0", "2.0.0-rc.1"].map(version => [version, generation("addon/" + version)])) },
            fallback: { versions: { "1.0.0-rc.1": generation("fallback/preview") } },
            orders: { versions: { "1.0.0": generation("orders/1.0.0") } },
            xshell: { versions: { "1.0.0": generation("xshell/1.0.0") } }
        } },
        [second]: { type: "repository", modules: {
            addon: { versions: { "3.0.0": generation("addon/3.0.0") } },
            fallback: { versions: { "1.0.0": generation("fallback/1.0.0") } }
        } }
    };
    const fetch = t.mock.method(globalThis, "fetch", async url => new Response(JSON.stringify(nodes[url]), { status: Object.hasOwn(nodes, url) ? 200 : 404 }));
    const config = Object.freeze({ app: { id: "orders", basePath: "/app", baseUrl, repositories: [{ id: "first", url: first }, { id: "second", url: second }] },
        modules: Object.freeze({ orders: { version: "1.0.0" } }) });
    const { services } = createServices(undefined, createModuleSelection(config));
    await services.init();
    const modules = services.beginScope({ context: { moduleSelection: {} } }).resolve("modules");
    assert.deepEqual(await modules.getInstalledModules(), []);
    const available = await modules.getAvailableModules();
    assert.deepEqual(available, { modules: [
        { id: "addon", repository: "first", url: first },
        { id: "fallback", repository: "first", url: first }
    ], loadedRepositories: 2, failedRepositories: 0 });
    assert.deepEqual(fetch.mock.calls.map(call => call.arguments[0]), [first, second]);
    const confirmed = await modules.resolveInstallation("addon");
    assert.deepEqual(confirmed, {
        id: "addon", reference: "module:addon:1.10.0", version: "1.10.0", repository: { id: "first", url: first },
        configUrl: "https://first.test/addon/1.10.0.dev/index.json", hash: "dev"
    });
    const request = new AbortController();
    assert.deepEqual(await modules.resolveInstallation("fallback", { signal: request.signal }), {
        id: "fallback", reference: "module:fallback:1.0.0", version: "1.0.0", repository: { id: "second", url: second },
        configUrl: "https://second.test/fallback/1.0.0.dev/index.json", hash: "dev"
    });
    assert.deepEqual(fetch.mock.calls.map(call => call.arguments[0]), [
        first, second, first, second, first, second
    ]);
    assert.ok(fetch.mock.calls.slice(-2).every(call => call.arguments[1].signal === request.signal));
    const versions = nodes[first].modules.addon.versions;
    versions["1.11.0"] = generation("addon/1.11.0");
    assert.equal((await modules.resolveInstallation("addon")).reference, "module:addon:1.11.0");

    await assert.rejects(modules.install("module:addon:latest"), /exact stable module version/);
    await assert.rejects(modules.install("module:xshell:1.0.0"), /Cannot select/);
    await assert.rejects(modules.install("module:orders:1.0.0"), /Cannot select/);
    await assert.rejects(modules.install("https://external.test/index.json"), /Invalid module reference/);
    // A changed module index or repository requires fresh confirmation even for the same exact version.
    const initial = versions["1.10.0"];
    versions["1.10.0"] = generation("new/addon/1.10.0");
    await assert.rejects(modules.install(confirmed.reference, confirmed), /Confirm installation again/);
    delete versions["1.10.0"];
    nodes[second].modules.addon.versions["1.10.0"] = { ...initial, baseUrl: new URL("./", confirmed.configUrl).href };
    await assert.rejects(modules.install(confirmed.reference, confirmed), /Confirm installation again/);
    delete nodes[second].modules.addon.versions["1.10.0"];
    await assert.rejects(modules.install(confirmed.reference, confirmed), /Confirm installation again/);
    assert.throws(saved, SyntaxError);
    versions["1.10.0"] = initial;
    const attempts = await Promise.allSettled([modules.install(confirmed.reference, confirmed), modules.install(confirmed.reference)]);
    assert.deepEqual(attempts.map(result => result.status), ["fulfilled", "rejected"]);
    assert.match(attempts[1].reason.message, /awaiting initialization|selection changed/);
    assert.deepEqual(saved(), { modules: [], pending: ["module:addon:1.10.0"] });
    assert.ok(fetch.mock.calls.every(call => [first, second].includes(call.arguments[0])));
    assert.equal(modules.getModuleById("addon"), null);
    assert.deepEqual(Object.keys(config.modules), ["orders"]);
});

test("Modules exposes immutable active physical metadata without repository requests", t => {
    const fetch = t.mock.method(globalThis, "fetch", () => assert.fail("Active inspection must use the startup snapshot"));
    const config = { app: { id: "orders", basePath: "/app", baseUrl, repositories: [] } };
    const zip = Object.freeze({ url: "https://cdn.test/orders/module.zip", hash: "a".repeat(64), size: 125 });
    const directory = Object.freeze({ url: "https://example.test/xshell/1.0.0.dev/" });
    const moduleSelection = createModuleSelection(config, "default", new Map([["xshell", directory], ["orders", zip]]));
    const modules = new Modules({ config, moduleSelection });
    assert.equal(modules.getActiveModuleAssets("orders"), zip);
    assert.equal(modules.getActiveModuleAssets("xshell"), directory);
    assert.equal(modules.getActiveModuleAssets("inactive"), null);
    assert.equal(new Modules({ config }).getActiveModuleAssets("orders"), null);
    assert.throws(() => { modules.getActiveModuleAssets("orders").size = 1; }, TypeError);
    assert.equal(fetch.mock.callCount(), 0);
});

test("Modules requires fresh confirmation when the generation directory or module index digest changes", async t => {
    const saved = useSelection(t);
    const repository = { id: "packages", url: "https://packages.test/index.json" };
    const hash = "a".repeat(64), integrity = "sha256-" + Buffer.alloc(32, 1).toString("base64");
    const current = { baseUrl: `addon/1.0.0.${hash}/`, dependencies: {}, files: [physicalFile("/index.json", integrity), physicalFile("/module.zip", integrity)] };
    const versions = { "1.0.0": current };
    const fetch = t.mock.method(globalThis, "fetch", async url => {
        assert.equal(url, repository.url);
        return Response.json({ type: "repository", modules: { addon: { versions } } });
    });
    const config = { app: { id: "orders", basePath: "/app", baseUrl, repositories: [repository] } };
    const modules = new Modules({ config, moduleSelection: createModuleSelection(config) });
    const candidate = await modules.resolveInstallation("addon");
    assert.equal(candidate.hash, hash);
    assert.equal(candidate.indexHash, rawHash(integrity));

    for (const change of [{ baseUrl: `addon/1.0.0.${"b".repeat(64)}/` }, { files: [physicalFile("/index.json", "sha256-" + Buffer.alloc(32, 2).toString("base64")), current.files[1]] }]) {
        versions["1.0.0"] = { ...current, ...change };
        await assert.rejects(modules.install(candidate.reference, candidate), /Confirm installation again/);
        assert.throws(saved, SyntaxError);
    }
    const confirmed = await modules.resolveInstallation("addon");
    assert.equal(confirmed.configUrl, candidate.configUrl);
    await modules.install(confirmed.reference, confirmed);
    assert.deepEqual(saved(), { modules: [], pending: [candidate.reference] });
    assert.equal(fetch.mock.callCount(), 5);
});

test("Modules removes only explicit references and permits removing pending selections in safe mode", async t => {
    const first = "module:addon:1.0.0", second = "module:other:1.0.0";
    const saved = useSelection(t, { modules: [first, second] });
    const config = { app: { id: "orders", basePath: "/app", baseUrl, requiredModules: ["addon", "required"] } };
    const modules = new Modules({ config, moduleSelection: createModuleSelection(config) });
    assert.ok(Object.isFrozen(await modules.getInstalledModules()));
    await assert.rejects(modules.uninstall("required"), /not explicitly selected/);
    await assert.rejects(modules.uninstall("orders"), /Cannot select/);
    await assert.rejects(modules.uninstall("xshell"), /Cannot select/);
    await modules.uninstall("addon");
    assert.deepEqual(saved(), { modules: [first, second], pending: [second] });
    await assert.rejects(modules.uninstall("other"), /awaiting initialization/);
    const recoveryConfig = { app: { ...config.app, safeMode: true } };
    const recovery = new Modules({ config: recoveryConfig, moduleSelection: createModuleSelection(recoveryConfig) });
    assert.deepEqual(await recovery.getInstalledModules(), [second]);
    await assert.rejects(recovery.resolveInstallation("other"), /Exit safe mode/);
    await recovery.uninstall("other");
    assert.deepEqual(saved(), { modules: [first, second], pending: [] });
});

test("Modules inspects only the requested repository descriptor and its indexed dependencies", async t => {
    const repository = { id: "packages", url: "https://packages.test/index.json" };
    const indexUrl = "https://packages.test/addon/1.0.0.dev/index.json";
    const dependencies = { x: "module:x:latest" };
    const definition = { label: "Add-on", version: "1.0.0", dependencies: { ...dependencies },
        files: [{ path: "/index.js", size: 12, hash: "a".repeat(64) }] };
    const responses = new Map([
        [repository.url, { type: "repository", modules: { addon: { versions: {
            "1.0.0": generation("addon/1.0.0", dependencies), "2.0.0": generation("addon/2.0.0")
        } } } }],
        [indexUrl, { type: "module", id: "addon", ...definition }]
    ]);
    const fetch = t.mock.method(globalThis, "fetch", async url => {
        assert.ok(responses.has(url), `Unexpected request: ${url}`);
        return Response.json(responses.get(url));
    });
    const config = { app: { id: "orders", basePath: "/app", baseUrl, safeMode: true, repositories: [repository] }, modules: {} };
    const { services } = createServices(undefined, createModuleSelection(config));
    await services.init();
    const modules = services.resolve("modules");
    const request = new AbortController();
    assert.deepEqual(await modules.getRepositoryModule("addon", { version: "1.0.0", signal: request.signal }), {
        definition, dependencies, repository, repositoryPosition: 0, assetsUrl: "https://packages.test/addon/1.0.0.dev/", configUrl: indexUrl
    });
    assert.deepEqual(fetch.mock.calls.map(call => call.arguments[0]), [repository.url, indexUrl]);
    assert.ok(fetch.mock.calls.every(call => call.arguments[1].signal === request.signal));

    // A later inspection uses a fresh catalog even when the physical Development URL is unchanged.
    const updated = responses.get(repository.url).modules.addon.versions["1.0.0"];
    updated.dependencies = { x: "module:x:^1.0.0" };
    await assert.rejects(modules.getRepositoryModule("addon", { version: "1.0.0", repositoryPosition: 0 }),
        /addon@1\.0\.0.*module:x:latest.*module:x:\^1\.0\.0/);
    assert.deepEqual(fetch.mock.calls.slice(2).map(call => call.arguments[0]), [repository.url, indexUrl]);
    await assert.rejects(modules.getRepositoryModule("https://external.test/index.json"), /Invalid module ID/);
    await assert.rejects(modules.getRepositoryModule("addon", { version: "latest" }), /exact stable version/);
});

test("Modules reads only the selected catalog and retains its configured identity when IDs repeat", async t => {
    const first = Object.freeze({ id: "shared", url: "https://first.test/index.json" });
    const second = Object.freeze({ id: "shared", url: "./products/index.json", label: "Bootstrap label", tags: Object.freeze(["old"]) });
    const secondUrl = new URL(second.url, baseUrl).href;
    const repositories = Object.freeze([first, second]);
    const config = { app: { id: "orders", baseUrl, repositories }, modules: { orders: {} } };
    const { services } = createServices(undefined, createModuleSelection(config));
    await services.init();
    const modules = services.resolve("modules");
    const request = new AbortController();
    const fetch = t.mock.method(globalThis, "fetch", async url => {
        if (url === first.url) return Response.json({ type: "repository", modules: {} });
        assert.equal(url, secondUrl);
        return Response.json({
            id: "new-advertised-id", label: "Fresh label", description: "Products", author: "Example", website: "https://example.test/",
            type: "repository", icon: "x-module", tags: ["catalog", "ui"], modules: {
                xshell: { versions: { "1.0.0": generation("xshell/1.0.0") } },
                orders: { versions: { "1.9.0": generation("../orders/1.9.0"), "1.10.0": generation("../orders/1.10.0"),
                    "2.0.0-rc.1": generation("../orders/2.0.0-rc.1") } },
                external: { versions: { "1.0.0": generation("https://cdn.test/external/1.0.0") } },
                preview: { versions: { "2.0.0-rc.1": generation("preview/2.0.0-rc.1") } },
                "broken-link": { versions: { "1.0.0": generation("ftp://cdn.test/broken-link/1.0.0") } },
                "Invalid ID": { versions: {} }, missing: {}, wrong: { versions: 123 }, legacy: { url: "legacy/index.json" }
            }
        });
    });
    t.mock.method(console, "warn", () => {});

    // The catalog contains framework and active module entries and uses the selected catalog as its relative base.
    assert.deepEqual(await modules.getRepository(1, { signal: request.signal }), {
        id: "shared", position: 1, url: secondUrl, label: "Fresh label", description: "Products", author: "Example",
        website: "https://example.test/", icon: "x-module", tags: ["catalog", "ui"],
        modules: [
            { id: "xshell", version: "1.0.0", url: secondUrl, indexUrl: new URL("xshell/1.0.0.dev/index.json", secondUrl).href },
            { id: "orders", version: "1.10.0", url: secondUrl, indexUrl: new URL("../orders/1.10.0.dev/index.json", secondUrl).href },
            { id: "external", version: "1.0.0", url: secondUrl, indexUrl: "https://cdn.test/external/1.0.0.dev/index.json" },
            { id: "preview", version: null, url: secondUrl, indexUrl: null },
            { id: "broken-link", version: "1.0.0", url: secondUrl, indexUrl: null }
        ]
    });
    assert.deepEqual(fetch.mock.calls.map(call => call.arguments), [[secondUrl, { signal: request.signal }]]);
    assert.deepEqual(await modules.getRepository(0), { ...first, position: 0, tags: [], modules: [] });
    assert.equal(second.label, "Bootstrap label");
    assert.deepEqual(second.tags, ["old"]);
    for (const position of [undefined, null, "", "0", -1, 0.5, 2, NaN, Infinity, first.url]) {
        await assert.rejects(modules.getRepository(position), /Invalid repository position/);
    }
    assert.equal(fetch.mock.callCount(), 2);
});

test("Modules rejects unavailable and invalid catalogs and honors repository request cancellation", async t => {
    const url = "https://example.test/index.json";
    const config = { app: { id: "orders", baseUrl, repositories: [{ id: "test", url }] }, modules: {} };
    const modules = new Modules({ config, moduleSelection: createModuleSelection(config) });
    t.mock.method(console, "warn", () => {});
    const responses = [
        () => { throw new TypeError("Network unavailable"); },
        () => new Response(null, { status: 503 }),
        () => new Response("broken JSON"),
        () => Response.json({ type: "repository", modules: [] }),
        () => Response.json({ id: "missing-modules" })
    ];
    const fetch = t.mock.method(globalThis, "fetch", async (requested, { signal }) => {
        assert.equal(requested, url);
        if (responses.length) return responses.shift()();
        return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
    });
    for (let attempt = 0; attempt < 5; attempt++) {
        await assert.rejects(modules.getRepository(0), /Repository index is unavailable or invalid/);
    }
    const request = new AbortController();
    const pending = modules.getRepository(0, { signal: request.signal });
    request.abort();
    await assert.rejects(pending, { name: "AbortError" });
    await assert.rejects(modules.getRepository(0, { signal: request.signal }), { name: "AbortError" });
    assert.equal(fetch.mock.callCount(), 6);
});

test("Modules inspects the chosen repository generation without fallback and keeps default precedence", async t => {
    const first = { id: "duplicate", url: "https://first.test/index.json", label: "Preferred" };
    const second = { id: "duplicate", url: "https://second.test/index.json", label: "Secondary at bootstrap" };
    const firstIndex = new URL("addon/2.0.0.dev/index.json", first.url).href;
    const hash = "a".repeat(64), integrity = "sha256-" + Buffer.alloc(32, 1).toString("base64");
    const production = { baseUrl: `addon/1.0.0.${hash}/`, dependencies: {}, files: [physicalFile("/index.json", integrity), physicalFile("/module.zip", integrity)] };
    const secondIndex = new URL(production.baseUrl + "index.json", second.url).href;
    const responses = new Map([
        [first.url, { type: "repository", modules: { addon: { versions: { "2.0.0": generation("addon/2.0.0") } },
            missing: { versions: { "1.0.0": generation("missing/1.0.0") } } } }],
        [second.url, { type: "repository", id: first.id, label: "Secondary now", modules: { addon: { versions: { "1.0.0": production } } } }],
        [firstIndex, { type: "module", id: "addon", version: "2.0.0", files: [] }],
        [secondIndex, { type: "module", id: "addon", version: "1.0.0", hash, files: [], label: "Alternate add-on" }]
    ]);
    production.files[0].size = Buffer.byteLength(JSON.stringify(responses.get(secondIndex)));
    const fetch = t.mock.method(globalThis, "fetch", async url => {
        assert.ok(responses.has(url), `Unexpected request: ${url}`);
        return Response.json(responses.get(url));
    });
    const config = { app: { id: "orders", baseUrl, repositories: [first, second] }, modules: { addon: { version: "2.0.0" } } };
    const modules = new Modules({ config, moduleSelection: createModuleSelection(config) });
    const paths = () => fetch.mock.calls.map(call => call.arguments[0]);

    const preferred = await modules.getRepositoryModule("addon");
    assert.equal(preferred.definition.version, "2.0.0");
    assert.equal(Object.hasOwn(preferred, "assetsSize"), false);
    assert.equal(preferred.repositoryPosition, 0);
    assert.strictEqual(preferred.repository, first);
    assert.deepEqual(paths(), [first.url, second.url, firstIndex]);
    assert.deepEqual(fetch.mock.calls.at(-1).arguments[1], { signal: undefined });
    fetch.mock.resetCalls();

    const request = new AbortController();
    const alternate = await modules.getRepositoryModule("addon", { repositoryPosition: 1, version: "1.0.0", signal: request.signal });
    assert.equal(alternate.definition.version, "1.0.0");
    assert.equal(alternate.repositoryPosition, 1);
    assert.deepEqual(alternate.repository, { ...second, label: "Secondary now", tags: [] });
    assert.equal(alternate.configUrl, secondIndex);
    assert.equal(alternate.assetsSize, production.files[1].size);
    assert.deepEqual(paths(), [second.url, secondIndex]);
    assert.deepEqual(fetch.mock.calls.map(call => call.arguments[1]), [{ signal: request.signal }, { signal: request.signal, integrity }]);
    fetch.mock.resetCalls();

    await assert.rejects(modules.getRepositoryModule("addon", { repositoryPosition: 1, version: "2.0.0" }), /Cannot resolve module/);
    await assert.rejects(modules.getRepositoryModule("missing", { repositoryPosition: 1 }), /not advertised/);
    await assert.rejects(modules.getRepositoryModule("addon", { repositoryPosition: 2 }), /Invalid repository position/);
    assert.deepEqual(paths(), [second.url, second.url]);
    fetch.mock.resetCalls();

    const restrictedToFirst = await modules.getRepositoryModule("addon", { repositoryPosition: 0 });
    assert.equal(restrictedToFirst.repositoryPosition, 0);
    assert.deepEqual(paths(), [first.url, firstIndex]);

    // Keep an aborted module index request's original reason after the catalog has been read.
    fetch.mock.resetCalls();
    const reason = new Error("Inspection cancelled");
    fetch.mock.mockImplementation(async (url, { signal }) => {
        if (url !== secondIndex) return Response.json(responses.get(url));
        request.abort(reason);
        signal.throwIfAborted();
    });
    await assert.rejects(modules.getRepositoryModule("addon", { repositoryPosition: 1, signal: request.signal }), error => error === reason);
    assert.deepEqual(paths(), [second.url, secondIndex]);
});

function createServices(options, moduleSelection = null) {
    // Create the declarative registration with effective module definitions kept at the configuration root.
    const bus = { emit() {} };
    const resolver = { resolve() { return { definition: { moduleId: "xshell" } }; } };
    const config = {
        app: { baseUrl: "https://example.test/" },
        modules: { orders: { label: "Orders", assets: { path: "/_assets/orders" }, files: [] } },
        xshell: {
            files: [{ path: "/services/modules.js", size: 1 }],
            services: { modules: { contract: "modules", implementation: "/services/modules.js", lifetime: "singleton", ...(options === undefined ? {} : { options }) } }
        }
    };
    const loader = { async load(resource) { assert.equal(resource, "esm:/services/modules.js"); return Modules; } };
    const contractItem = {
        id: "modules",
        contract: { properties: { registry: { type: "array" } }, methods: { resolveModuleId: {}, getModuleById: {} } }
    };
    const services = new Services({ config, loader, contracts: { getContractItemById() { return contractItem; } }, resolver, bus });

    // Register the constructor dependencies supplied by the normal service injection proxy.
    services.register("logger", new Logger({}));
    services.register("bus", bus);
    services.register("config", config);
    services.register("document", globalThis.document);
    services.register("loader", loader);
    services.register("resolver", resolver);
    services.register("services", services);
    if (moduleSelection) services.register("moduleSelection", moduleSelection);
    return { bus, config, loader, resolver, services };
}

test("framework module index registers Modules declaratively without service options", async () => {
    const source = await readFile(new URL("index.jsonc", frameworkUrl), "utf8");

    assert.match(source, /"modules"\s*:\s*\{\s*"contract"\s*:\s*"modules",\s*"implementation"\s*:\s*"\/services\/modules\.js",\s*"lifetime"\s*:\s*"singleton"\s*\}/s);
    assert.equal((source.match(/"modules"\s*:/g) ?? []).length, 1);
});

test("Services resolves Modules lazily as one injected singleton", async () => {
    globalThis.document = { adoptedStyleSheets: [] };
    const dependencies = createServices();

    await dependencies.services.init();
    assert.equal(dependencies.services.getServiceInfo("modules").state, "");

    const modules = dependencies.services.resolve("modules");
    assert.ok(modules instanceof Modules);
    assert.strictEqual(dependencies.services.resolve("modules"), modules);
    assert.deepEqual(modules.registry, []);
    await assert.rejects(modules.getAvailableModules(), /The host did not provide module selection/);
    await assert.rejects(modules.install("module:addon:1.0.0"), /The host did not provide module selection/);
    assert.ok(["_bus", "_config", "_loader", "_resolver", "_services", "_document", "_modules", "_controllerScopes"].every(name => !(name in modules)));
});

test("Modules accepts omitted options and rejects unknown options before construction", async () => {
    assert.deepEqual(Modules.optionsSchema, { type: "object", additionalProperties: false });
    globalThis.document = { adoptedStyleSheets: [] };
    const dependencies = createServices({ unknown: true });

    await assert.rejects(dependencies.services.init(), /Invalid options for service 'modules'/);
    assert.equal(dependencies.services.has("modules"), false);
});

test("XShell delegates its Modules accessor and explicit initialization to the configured singleton", async () => {
    const source = await readFile(new URL("xshell.js", frameworkUrl), "utf8");

    assert.doesNotMatch(source, /import Modules from|new Modules\s*\(|register\("modules"|_modules/);
    assert.match(source, /await this\._services\.initialize\("modules"\);/);
    assert.match(source, /areas\.init\(\{ menus \}\);/);
});
