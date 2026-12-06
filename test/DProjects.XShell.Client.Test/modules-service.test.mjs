import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import Logger from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/logger.js";
import Modules from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/modules.js";
import Services from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services.js";
import { createModuleSelection, moduleSelectionKey } from "./helpers/manifest-composition.mjs";

const frameworkUrl = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/", import.meta.url);
const baseUrl = "https://example.test/app/";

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
        [first]: { modules: { addon: { url: "addon/index.json" }, fallback: { url: "fallback/index.json" },
            orders: { url: "orders/index.json" }, xshell: { url: "xshell/index.json" } } },
        [second]: { modules: { addon: { url: "addon/index.json" }, fallback: { url: "fallback/index.json" } } },
        "https://first.test/addon/index.json": { module: "addon", versions: Object.fromEntries(
            ["1.9.0", "1.10.0", "2.0.0-rc.1"].map(version => [version, { url: version + "/manifest.json" }])
        ) },
        "https://second.test/addon/index.json": { module: "addon", versions: { "3.0.0": { url: "3.0.0/manifest.json" } } },
        "https://first.test/fallback/index.json": { module: "fallback", versions: { "1.0.0-rc.1": { url: "preview/manifest.json" } } },
        "https://second.test/fallback/index.json": { module: "fallback", versions: { "1.0.0": { url: "1.0.0/manifest.json" } } }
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
        { id: "addon", repository: "first", url: "https://first.test/addon/index.json" },
        { id: "fallback", repository: "first", url: "https://first.test/fallback/index.json" }
    ], loadedRepositories: 2, failedRepositories: 0 });
    assert.deepEqual(fetch.mock.calls.map(call => call.arguments[0]), [first, second]);
    const confirmed = await modules.resolveInstallation("addon");
    assert.deepEqual(confirmed, {
        id: "addon", reference: "module:addon:1.10.0", version: "1.10.0", repository: { id: "first", url: first },
        configUrl: "https://first.test/addon/1.10.0/manifest.json"
    });
    const request = new AbortController();
    assert.deepEqual(await modules.resolveInstallation("fallback", { signal: request.signal }), {
        id: "fallback", reference: "module:fallback:1.0.0", version: "1.0.0", repository: { id: "second", url: second },
        configUrl: "https://second.test/fallback/1.0.0/manifest.json"
    });
    assert.deepEqual(fetch.mock.calls.map(call => call.arguments[0]), [
        first, second, first, second, "https://first.test/addon/index.json",
        first, second, "https://first.test/fallback/index.json", "https://second.test/fallback/index.json"
    ]);
    assert.ok(fetch.mock.calls.slice(-4).every(call => call.arguments[1].signal === request.signal));
    const versions = nodes["https://first.test/addon/index.json"].versions;
    versions["1.11.0"] = { url: "1.11.0/manifest.json" };
    assert.equal((await modules.resolveInstallation("addon")).reference, "module:addon:1.11.0");

    await assert.rejects(modules.install("module:addon:latest"), /exact stable module version/);
    await assert.rejects(modules.install("module:xshell:1.0.0"), /Cannot select/);
    await assert.rejects(modules.install("module:orders:1.0.0"), /Cannot select/);
    await assert.rejects(modules.install("https://external.test/manifest.json"), /Invalid module reference/);
    // A changed manifest or repository requires fresh confirmation even for the same exact version.
    const initial = versions["1.10.0"];
    versions["1.10.0"] = { url: "replaced/manifest.json" };
    await assert.rejects(modules.install(confirmed.reference, confirmed), /Confirm installation again/);
    delete versions["1.10.0"];
    nodes["https://second.test/addon/index.json"].versions["1.10.0"] = { url: confirmed.configUrl };
    await assert.rejects(modules.install(confirmed.reference, confirmed), /Confirm installation again/);
    delete nodes["https://second.test/addon/index.json"].versions["1.10.0"];
    await assert.rejects(modules.install(confirmed.reference, confirmed), /Confirm installation again/);
    assert.throws(saved, SyntaxError);
    versions["1.10.0"] = initial;
    const attempts = await Promise.allSettled([modules.install(confirmed.reference, confirmed), modules.install(confirmed.reference)]);
    assert.deepEqual(attempts.map(result => result.status), ["fulfilled", "rejected"]);
    assert.match(attempts[1].reason.message, /awaiting initialization|selection changed/);
    assert.deepEqual(saved(), { modules: [], pending: ["module:addon:1.10.0"] });
    assert.ok(fetch.mock.calls.every(call => !call.arguments[0].endsWith("/manifest.json")));
    assert.equal(modules.getModuleById("addon"), null);
    assert.deepEqual(Object.keys(config.modules), ["orders"]);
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
    const indexUrl = "https://packages.test/addon/index.json";
    const manifestUrl = "https://packages.test/addon/1.0.0/manifest.json";
    const dependencies = { x: "module:x:latest" };
    const definition = { label: "Add-on", version: "1.0.0", assets: { url: "url:./module.zip" }, files: [{ path: "/index.js", size: 12 }] };
    const responses = new Map([
        [repository.url, { modules: { addon: { url: "addon/index.json" } } }],
        [indexUrl, { module: "addon", versions: { "1.0.0": { url: "1.0.0/manifest.json", dependencies }, "2.0.0": { url: "2.0.0/manifest.json" } } }],
        [manifestUrl, { modules: { addon: definition } }]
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
        definition, dependencies, repository, repositoryPosition: 0, assetsUrl: "https://packages.test/addon/1.0.0/module.zip", configUrl: manifestUrl
    });
    assert.deepEqual(fetch.mock.calls.map(call => call.arguments[0]), [repository.url, indexUrl, manifestUrl]);
    assert.ok(fetch.mock.calls.every(call => call.arguments[1].signal === request.signal));
    await assert.rejects(modules.getRepositoryModule("https://external.test/manifest.json"), /Invalid module ID/);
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
        if (url === first.url) return Response.json({ modules: {} });
        assert.equal(url, secondUrl);
        return Response.json({
            id: "new-advertised-id", label: "Fresh label", description: "Products", author: "Example", website: "https://example.test/",
            icon: "x-module", tags: ["catalog", "ui"], modules: {
                xshell: { url: "xshell/index.json" }, orders: { url: "../orders/index.json" },
                external: { url: "https://cdn.test/external/index.json" }, "Invalid ID": { url: "bad/index.json" },
                missing: {}, blank: { url: " " }, wrong: { url: 123 }, protocol: { url: "file:///index.json" }
            }
        });
    });
    t.mock.method(console, "warn", () => {});

    // The catalog contains framework and active module entries and uses the selected catalog as its relative base.
    assert.deepEqual(await modules.getRepository(1, { signal: request.signal }), {
        id: "shared", position: 1, url: secondUrl, label: "Fresh label", description: "Products", author: "Example",
        website: "https://example.test/", icon: "x-module", tags: ["catalog", "ui"],
        modules: [
            { id: "xshell", url: new URL("xshell/index.json", secondUrl).href },
            { id: "orders", url: new URL("../orders/index.json", secondUrl).href },
            { id: "external", url: "https://cdn.test/external/index.json" }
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
        () => Response.json({ modules: [] }),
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
    const firstIndex = new URL("addon/index.json", first.url).href, secondIndex = new URL("addon/index.json", second.url).href;
    const firstManifest = new URL("2.0.0/manifest.json", firstIndex).href, secondManifest = new URL("1.0.0/manifest.json", secondIndex).href;
    const responses = new Map([
        [first.url, { modules: { addon: { url: "addon/index.json" }, missing: { url: "missing/index.json" } } }],
        [second.url, { id: first.id, label: "Secondary now", modules: { addon: { url: "addon/index.json" } } }],
        [firstIndex, { module: "addon", versions: { "2.0.0": { url: "2.0.0/manifest.json" } } }],
        [secondIndex, { module: "addon", versions: { "1.0.0": { url: "1.0.0/manifest.json" } } }],
        [firstManifest, { modules: { addon: { version: "2.0.0" } } }],
        [secondManifest, { modules: { addon: { version: "1.0.0", label: "Alternate add-on" } } }]
    ]);
    const fetch = t.mock.method(globalThis, "fetch", async url => {
        assert.ok(responses.has(url), `Unexpected request: ${url}`);
        return Response.json(responses.get(url));
    });
    const config = { app: { id: "orders", baseUrl, repositories: [first, second] }, modules: { addon: { version: "2.0.0" } } };
    const modules = new Modules({ config, moduleSelection: createModuleSelection(config) });
    const paths = () => fetch.mock.calls.map(call => call.arguments[0]);

    const preferred = await modules.getRepositoryModule("addon");
    assert.equal(preferred.definition.version, "2.0.0");
    assert.equal(preferred.repositoryPosition, 0);
    assert.strictEqual(preferred.repository, first);
    assert.deepEqual(paths(), [first.url, second.url, firstIndex, firstManifest]);
    fetch.mock.resetCalls();

    const request = new AbortController();
    const alternate = await modules.getRepositoryModule("addon", { repositoryPosition: 1, version: "1.0.0", signal: request.signal });
    assert.equal(alternate.definition.version, "1.0.0");
    assert.equal(alternate.repositoryPosition, 1);
    assert.deepEqual(alternate.repository, { ...second, label: "Secondary now", tags: [] });
    assert.equal(alternate.configUrl, secondManifest);
    assert.deepEqual(paths(), [second.url, secondIndex, secondManifest]);
    assert.ok(fetch.mock.calls.every(call => call.arguments[1].signal === request.signal));
    fetch.mock.resetCalls();

    await assert.rejects(modules.getRepositoryModule("addon", { repositoryPosition: 1, version: "2.0.0" }), /Cannot resolve module/);
    await assert.rejects(modules.getRepositoryModule("missing", { repositoryPosition: 1 }), /not advertised/);
    await assert.rejects(modules.getRepositoryModule("addon", { repositoryPosition: 2 }), /Invalid repository position/);
    assert.deepEqual(paths(), [second.url, secondIndex, second.url]);
    fetch.mock.resetCalls();

    const restrictedToFirst = await modules.getRepositoryModule("addon", { repositoryPosition: 0 });
    assert.equal(restrictedToFirst.repositoryPosition, 0);
    assert.deepEqual(paths(), [first.url, firstIndex, firstManifest]);
});

function createServices(options, moduleSelection = null) {
    // Create the declarative registration with effective module definitions kept at the configuration root.
    const bus = { emit() {} };
    const resolver = { resolve() { return { definition: { moduleId: "xshell" } }; } };
    const config = {
        app: { baseUrl: "https://example.test/" },
        modules: { orders: { label: "Orders", assets: { path: "/_assets/orders", url: "https://example.test/orders/" }, files: [] } },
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

test("framework manifest registers Modules declaratively without service options", async () => {
    const source = await readFile(new URL("manifest.jsonc", frameworkUrl), "utf8");

    assert.match(source, /"modules"\s*:\s*\{\s*"contract"\s*:\s*"modules",\s*"implementation"\s*:\s*"\/services\/modules\.js",\s*"lifetime"\s*:\s*"singleton"\s*\}/s);
    assert.equal((source.match(/"modules"\s*:/g) ?? []).length, 2);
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

    await dependencies.services.init();
    assert.throws(() => dependencies.services.resolve("modules"), /Invalid options for service 'modules'/);
    assert.equal(dependencies.services.getServiceInfo("modules").state, "registered");
});

test("XShell delegates its Modules accessor and explicit initialization to the configured singleton", async () => {
    const source = await readFile(new URL("xshell.js", frameworkUrl), "utf8");

    assert.doesNotMatch(source, /import Modules from|new Modules\s*\(|register\("modules"|_modules/);
    assert.match(source, /await this\._services\.initialize\("modules"\);/);
    assert.match(source, /areas\.init\(\{ menus \}\);/);
});
