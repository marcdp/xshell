import assert from "node:assert/strict";
import test from "node:test";

import ModulesPage from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/pages/preferences/modules.js";
import ModuleDetailsPage from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/pages/preferences/modules-module.js";
import { createModuleSelection } from "./helpers/manifest-composition.mjs";

const first = {id: "first", url: "https://example.test/first/catalog/index.json", label: "First repository", tags: ["local"]};
const second = {id: "second", url: "https://example.test/second/index.json"};

test("activating an installed, saved or available module opens its stacked details", async t => {
    const page = {};
    const state = structuredClone(ModulesPage.state);
    const navigation = { navigate: t.mock.fn() };
    const controller = ModulesPage.controller({ state, page, navigation });
    for (const [value, params] of [
        [{ id: "x", active: true }, { id: "x" }],
        [{ id: "saved", active: false, selectedVersion: "1.0.0" }, { id: "saved", version: "1.0.0" }],
        [{ id: "available" }, { id: "available", catalog: true }]
    ]) {
        await controller.openDetails({ event: { detail: { value } } });
        assert.deepEqual(navigation.navigate.mock.calls.at(-1).arguments, [
            { href: "page:x:/pages/preferences/modules-module.js", page, open: "stack", params }
        ]);
    }
});

test("module details show effective metadata, inventoried files and the ZIP download size", async t => {
    const zip = "https://example.test/packages/orders/module.zip";
    const fetch = t.mock.method(globalThis, "fetch", async () => new Response(null, { headers: { "content-length": "120" } }));
    const state = { ...structuredClone(ModuleDetailsPage.state), id: "orders" };
    const page = {};
    const config = { app: { repositories: [first] }, modules: { orders: {
        version: "1.0.0", label: "Orders", description: "Ordering", tags: ["business"], repositoryId: first.id,
        configUrl: "https://example.test/packages/orders/manifest.json", assets: { path: "/_assets/orders/1.0.0.hash", url: zip },
        dependencies: { x: "module:x:latest" }, files: [
            { path: "/_assets/orders/1.0.0.hash/pages/index.js", size: 400 },
            { path: "/_assets/orders/1.0.0.hash/empty.txt", size: 0 }
        ]
    } } };
    const controller = ModuleDetailsPage.controller({ state, page, config });
    const archive = t.mock.method(controller, "readArchiveSize");
    await controller.readDetails();
    await archive.mock.calls[0].result;
    assert.equal(page.label, "Orders");
    assert.equal(state.details.repositoryUrl, first.url);
    assert.equal(state.details.description, "Ordering");
    assert.deepEqual(state.details.tags, ["business"]);
    assert.equal(state.details.dependencyLabel, "Effective definition dependencies");
    assert.deepEqual(state.details.dependencies, [{ id: "x", reference: "module:x:latest" }]);
    assert.deepEqual(state.details.files, [{ path: "pages/index.js", size: 400 }, { path: "empty.txt", size: 0 }]);
    assert.equal(state.details.fileSize, 400);
    assert.equal(state.archiveSize, 120);
    assert.equal(fetch.mock.callCount(), 1);
    assert.deepEqual([fetch.mock.calls[0].arguments[0], fetch.mock.calls[0].arguments[1].method], [zip, "HEAD"]);
});

test("module details load an inactive exact version from its repository without probing directory assets", async t => {
    const state = { ...structuredClone(ModuleDetailsPage.state), id: "orders", version: "1.0.0" };
    const fetch = t.mock.method(globalThis, "fetch", () => assert.fail("Directory assets should not be requested"));
    const modules = { getRepositoryModule: t.mock.fn(async () => ({
        definition: { version: "1.0.0", label: "Saved orders", files: [] }, repository: second,
        assetsUrl: "https://example.test/packages/orders/", dependencies: {}
    })) };
    const config = { app: {}, modules: { orders: { version: "2.0.0", label: "Active orders" } } };
    const controller = ModuleDetailsPage.controller({ state, page: {}, config, modules });
    await controller.readDetails();
    assert.deepEqual(modules.getRepositoryModule.mock.calls[0].arguments.slice(0, 1), ["orders"]);
    assert.equal(modules.getRepositoryModule.mock.calls[0].arguments[1].version, "1.0.0");
    assert.equal(state.details.label, "Saved orders");
    assert.equal(state.details.dependencyLabel, "Repository index dependencies");
    assert.equal(state.details.fileSize, 0);
    assert.equal(fetch.mock.callCount(), 0);
});

function loadPage(t, repositories, fetchIndex) {
    // Exercise the load hook and capture its background work separately from Page startup.
    const fetch = t.mock.method(globalThis, "fetch", fetchIndex);
    const state = structuredClone(ModulesPage.state);
    t.mock.method(console, "warn", () => {});
    const config = { app: { id: "x-test", baseUrl: "https://example.test/", repositories }, modules: { x: {}, "x-test": {} }, xshell: { label: "XShell" } };
    const modules = { registry: [{ id: "x", label: "X" }, { id: "x-test", label: "XShell Test" }],
        getAvailableModules: createModuleSelection(config).getAvailableModules };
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

test("Modules Preferences confirms installation once, stages the selected version and reloads", async t => {
    const loaded = Promise.withResolvers();
    const previousLocation = globalThis.location;
    globalThis.location = { reload: t.mock.fn() };
    t.after(() => { globalThis.location = previousLocation; });
    const state = structuredClone(ModulesPage.state);
    const exact = "module:addon:1.0.0";
    const modules = { resolveInstallation: t.mock.fn(() => loaded.promise), install: t.mock.fn() };
    const confirm = t.mock.fn(async () => "yes");
    const controller = ModulesPage.controller({ state, config: {}, modules, dialog: { confirm } });
    const event = { currentTarget: { dataset: { id: "addon" } } };
    const installing = controller.install({ event });
    await controller.install({ event });
    assert.equal(state.busy, true);
    assert.equal(modules.resolveInstallation.mock.callCount(), 1);
    const candidate = { id: "addon", reference: exact, version: "1.0.0", repository: second,
        configUrl: new URL("addon/1.0.0/manifest.json", second.url).href };
    loaded.resolve(candidate);
    await installing;
    assert.match(confirm.mock.calls[0].arguments[0].message, /addon 1\.0\.0 from second.*second\/index\.json.*execute.*reload/i);
    assert.ok(modules.resolveInstallation.mock.calls[0].arguments[1].signal instanceof AbortSignal);
    assert.deepEqual(modules.install.mock.calls[0].arguments, [exact, candidate]);
    assert.equal(globalThis.location.reload.mock.callCount(), 1);
});

test("Modules Preferences uses registry rows during normal startup", () => {
    const state = structuredClone(ModulesPage.state);
    const config = { app: { id: "app" }, xshell: {} };
    const modules = { registry: [{ id: "app" }, { id: "addon", version: "1.0.0" }] };
    const controller = ModulesPage.controller({ state, config, modules });
    controller.showInstalledModules(["module:addon:1.0.0", "module:missing:1.0.0"]);
    assert.deepEqual(state.modules.map(({ id, removable }) => [id, removable]), [
        ["addon", true], ["app", false], ["xshell", false]
    ]);
});

test("Modules Preferences distinguishes root dependencies, explicit selections and inactive safe mode selections", async t => {
    const state = structuredClone(ModulesPage.state), references = ["module:required:1.0.0", "module:missing:1.0.0", "module:advertised:1.0.0"];
    const config = { app: { id: "app", requiredModules: ["required", "indirect"], safeMode: true }, xshell: {} };
    const registry = ["app", "required", "indirect"].map(id => ({ id, version: "2.0.0" }));
    const selections = Promise.withResolvers();
    const modules = {
        registry, getInstalledModules: () => selections.promise,
        getAvailableModules: async () => ({ modules: [{ id: "advertised" }, { id: "other" }], loadedRepositories: 1, failedRepositories: 0 }),
        uninstall: t.mock.fn(async id => references.splice(references.findIndex(reference => reference.startsWith(`module:${id}:`)), 1))
    };
    const confirm = t.mock.fn(async () => "yes");
    const controller = ModulesPage.controller({ state, config, modules, dialog: { confirm } });
    const discover = t.mock.method(controller, "discoverAvailableModules");
    controller.load();
    // Let the catalog arrive while the safe mode storage read is still pending.
    await Promise.resolve();
    assert.deepEqual(state.availableModules, []);
    selections.resolve(references);
    await discover.mock.calls[0].result;
    assert.deepEqual(state.availableModules.map(({ id }) => id), ["other"]);
    assert.deepEqual(state.modules.map(({ id, statuses, removable }) => [id, statuses, removable]), [
        ["advertised", ["User selected", "Inactive"], true], ["app", ["Application root", "Active"], false],
        ["indirect", ["Required by application", "Active"], false], ["missing", ["User selected", "Inactive"], true],
        ["required", ["Required by application", "User selected", "Active"], true], ["xshell", ["XShell framework", "Active"], false]
    ]);
    const required = state.modules.find(module => module.id === "required");
    assert.equal(required.version, "2.0.0");
    assert.equal(required.selectedVersion, "1.0.0");
    await controller.changeSelection("indirect", false);
    assert.equal(confirm.mock.callCount(), 0);
    assert.equal(modules.uninstall.mock.callCount(), 0);
    await controller.changeSelection("required", false);
    assert.match(confirm.mock.calls[0].arguments[0].message, /required 1\.0\.0.*continue loading.*exit safe mode/i);
    assert.deepEqual(state.modules.find(module => module.id === "required").statuses, ["Required by application", "Active"]);
    await controller.changeSelection("missing", false);
    assert.match(confirm.mock.calls[1].arguments[0].message, /exit safe mode/i);
    assert.match(state.operationMessage, /Removal saved/);
    assert.equal(state.modules.some(module => module.id === "missing"), false);
    await controller.changeSelection("advertised", false);
    assert.deepEqual(state.availableModules.map(({ id }) => id), ["advertised", "other"]);
});

test("Modules Preferences removes a redundant explicit selection and reloads in normal mode", async t => {
    const previousLocation = globalThis.location;
    globalThis.location = { reload: t.mock.fn() };
    t.after(() => { globalThis.location = previousLocation; });
    const state = structuredClone(ModulesPage.state);
    const config = { app: { id: "app", requiredModules: ["required"] }, xshell: {} };
    const modules = { registry: [{ id: "required", version: "1.0.0" }], uninstall: t.mock.fn() };
    const confirm = t.mock.fn(async () => "yes");
    const controller = ModulesPage.controller({ state, config, modules, dialog: { confirm } });
    controller.showInstalledModules(["module:required:1.0.0"]);
    await controller.changeSelection("required", false);
    assert.equal(confirm.mock.calls[0].arguments[0].title, "Remove explicit selection");
    assert.match(confirm.mock.calls[0].arguments[0].message, /continue loading/);
    assert.deepEqual(modules.uninstall.mock.calls[0].arguments, ["required"]);
    assert.equal(globalThis.location.reload.mock.callCount(), 1);
});
