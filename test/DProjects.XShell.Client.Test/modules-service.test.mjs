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
    return () => JSON.parse(entries.get(key));
}

test("Modules prepares and persists the highest stable version in configured precedence without changing runtime", async t => {
    const saved = useSelection(t);
    const first = "https://first.test/index.json", second = "https://second.test/index.json";
    const nodes = {
        [first]: { modules: { addon: { url: "addon/index.json" }, fallback: { url: "fallback/index.json" } } },
        [second]: { modules: { addon: { url: "addon/index.json" }, fallback: { url: "fallback/index.json" } } },
        "https://first.test/addon/index.json": { module: "addon", versions: Object.fromEntries(
            ["1.9.0", "1.10.0", "2.0.0-rc.1"].map(version => [version, { url: version + "/manifest.json" }])
        ) },
        "https://second.test/addon/index.json": { module: "addon", versions: { "3.0.0": { url: "3.0.0/manifest.json" } } },
        "https://first.test/fallback/index.json": { module: "fallback", versions: { "1.0.0-rc.1": { url: "preview/manifest.json" } } },
        "https://second.test/fallback/index.json": { module: "fallback", versions: { "1.0.0": { url: "1.0.0/manifest.json" } } }
    };
    const fetch = t.mock.method(globalThis, "fetch", async url => new Response(JSON.stringify(nodes[url]), { status: Object.hasOwn(nodes, url) ? 200 : 404 }));
    const config = Object.freeze({ app: { id: "orders", basePath: "/app", baseUrl, repositories: [{ url: first }, { url: second }] },
        modules: Object.freeze({ orders: { version: "1.0.0" } }) });
    const { services } = createServices(undefined, { moduleSelection: createModuleSelection(config) });
    await services.init();
    const modules = services.resolve("modules");
    assert.deepEqual(await modules.getInstalledModules(), []);
    assert.equal(await modules.resolveInstallation("addon"), "module:addon:1.10.0");
    assert.equal(await modules.resolveInstallation("fallback"), "module:fallback:1.0.0");
    assert.deepEqual(fetch.mock.calls.map(call => call.arguments[0]), [
        first, second, "https://first.test/addon/index.json", "https://first.test/fallback/index.json", "https://second.test/fallback/index.json"
    ]);

    await assert.rejects(modules.install("module:addon:latest"), /exact stable module version/);
    await assert.rejects(modules.install("module:xshell:1.0.0"), /Cannot select/);
    await assert.rejects(modules.install("module:orders:1.0.0"), /Cannot select/);
    await assert.rejects(modules.install("https://external.test/manifest.json"), /Invalid module reference/);
    const attempts = await Promise.allSettled([modules.install("module:addon:1.10.0"), modules.install("module:addon:1.10.0")]);
    assert.deepEqual(attempts.map(result => result.status), ["fulfilled", "rejected"]);
    assert.match(attempts[1].reason.message, /awaiting initialization|selection changed/);
    assert.deepEqual(saved(), { modules: [], pending: ["module:addon:1.10.0"] });
    assert.equal(fetch.mock.callCount(), 5);
    assert.equal(modules.getModuleById("addon"), null);
    assert.deepEqual(Object.keys(config.modules), ["orders"]);
});

test("Modules removes only explicit references and permits removing pending selections in safe mode", async t => {
    const first = "module:addon:1.0.0", second = "module:other:1.0.0";
    const saved = useSelection(t, { modules: [first, second] });
    const config = { app: { id: "orders", basePath: "/app", baseUrl, requiredModules: ["addon", "required"] } };
    const modules = new Modules({ config, scopeContext: { moduleSelection: createModuleSelection(config) } });
    assert.ok(Object.isFrozen(await modules.getInstalledModules()));
    await assert.rejects(modules.uninstall("required"), /not explicitly selected/);
    await modules.uninstall("addon");
    assert.deepEqual(saved(), { modules: [first, second], pending: [second] });
    await assert.rejects(modules.uninstall("other"), /awaiting initialization/);
    const recoveryConfig = { app: { ...config.app, safeMode: true } };
    const recovery = new Modules({ config: recoveryConfig, scopeContext: { moduleSelection: createModuleSelection(recoveryConfig) } });
    assert.deepEqual(await recovery.getInstalledModules(), [second]);
    await assert.rejects(recovery.resolveInstallation("other"), /Exit safe mode/);
    await recovery.uninstall("other");
    assert.deepEqual(saved(), { modules: [first, second], pending: [] });
});

function createServices(options, context) {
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
    const services = new Services({ config, loader, contracts: { getContractItemById() { return contractItem; } }, resolver, bus, context });

    // Register the constructor dependencies supplied by the normal service injection proxy.
    services.register("logger", new Logger({}));
    services.register("bus", bus);
    services.register("config", config);
    services.register("document", globalThis.document);
    services.register("loader", loader);
    services.register("resolver", resolver);
    services.register("services", services);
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
