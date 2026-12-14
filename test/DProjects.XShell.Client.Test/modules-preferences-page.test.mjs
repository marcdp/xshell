import assert from "node:assert/strict";
import test from "node:test";

import ModulesPage from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/pages/preferences/modules.js";
import ModuleDetailsPage from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/pages/preferences/modules-detail.js";
import RepositoryDetailsPage from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/pages/preferences/modules-repository.js";
import { createModuleSelection } from "./helpers/module-index-composition.mjs";

const first = {id: "first", url: "https://example.test/first/catalog/index.json", label: "First repository", tags: ["local"]};
const noActiveAssets = () => null;
const second = {id: "second", url: "https://example.test/second/index.json"};

test("activating repository rows opens stacked details by configured position, including zero", async t => {
    const repositories = [first, { ...second, id: first.id }];
    const state = structuredClone(ModulesPage.state), page = {};
    const navigation = { navigate: t.mock.fn() };
    const modules = { getActiveModuleAssets: noActiveAssets, registry: [], getAvailableModules: async () => ({ modules: [] }) };
    const controller = ModulesPage.controller({ state, page, navigation, config: { app: { repositories }, xshell: {} }, modules });
    const discover = t.mock.method(controller, "discoverAvailableModules");
    controller.load();
    assert.deepEqual(state.repositories.map(({ id, position, url }) => [id, position, url]), [
        [first.id, 0, first.url], [first.id, 1, second.url]
    ]);
    for (const value of [0, 1, null, undefined, -1, "0", 2]) await controller.openRepository({ event: { detail: { value } } });
    assert.deepEqual(navigation.navigate.mock.calls.map(call => call.arguments[0]), [0, 1].map(position => ({
        href: "page:x:/pages/preferences/modules-repository.js", page, open: "stack", params: { position }
    })));
    await discover.mock.calls[0].result;
});

test("repository details retain bootstrap metadata while loading and show current metadata and module status on success", async t => {
    const configured = Object.freeze({ ...first, description: "Bootstrap summary", author: "Bootstrap author",
        website: "https://example.test/bootstrap", icon: "x-module", tags: Object.freeze(["local"]) });
    const config = { app: { repositories: [configured], installedModules: ["module:saved:1.0.0"], safeMode: true },
        modules: { orders: { repositoryId: second.id } }, xshell: { repositoryId: second.id } };
    const state = { ...structuredClone(RepositoryDetailsPage.state), position: 0 }, page = {};
    const response = Promise.withResolvers();
    const modules = { getRepository: t.mock.fn(() => response.promise) };
    const navigation = { navigate: t.mock.fn() };
    const controller = RepositoryDetailsPage.controller({ state, page, config, modules, navigation });
    const readRepository = t.mock.method(controller, "readRepository");
    controller.load();
    assert.equal(state.loading, true);
    assert.equal(state.catalog, null);
    assert.equal(page.label, configured.label);
    assert.deepEqual(state.repository, { ...configured, websiteUrl: configured.website });
    assert.equal(modules.getRepository.mock.calls[0].arguments[0], 0);

    response.resolve({ id: first.id, url: first.url, position: 0, label: "Fresh label", description: "Fresh summary",
        author: "Fresh author", website: "/about", icon: "x-check", tags: ["catalog"], modules: [
            { id: "xshell", url: first.url },
            { id: "saved", url: first.url },
            { id: "orders", url: first.url }
        ]
    });
    await readRepository.mock.calls[0].result;
    assert.equal(state.loading, false);
    assert.equal(page.label, "Fresh label");
    assert.deepEqual(state.repository, { id: first.id, url: first.url, label: "Fresh label", description: "Fresh summary",
        author: "Fresh author", website: "/about", websiteUrl: "https://example.test/about", icon: "x-check", tags: ["catalog"] });
    assert.deepEqual(state.catalog.modules.map(({ id, active }) => [id, active]), [["orders", true], ["saved", false], ["xshell", true]]);
    assert.equal(configured.label, first.label);
    await controller.openModule({ event: { detail: { value: "orders" } } });
    assert.deepEqual(navigation.navigate.mock.calls[0].arguments, [{
        href: "page:x:/pages/preferences/modules-detail.js", page, open: "stack", params: { id: "orders", "repository-position": 0 }
    }]);
});

test("repository details distinguish invalid positions, an unavailable index and an empty catalog", async t => {
    const config = { app: { repositories: [first, second] }, modules: {} };
    const modules = { getRepository: t.mock.fn(async position => {
        if (position === 0) throw new Error("Repository index is unavailable or invalid");
        return { ...second, website: "javascript:void(0)", modules: [] };
    }) };
    const read = async position => {
        const state = { ...structuredClone(RepositoryDetailsPage.state), position }, page = {};
        await RepositoryDetailsPage.controller({ state, page, config, modules }).readRepository();
        return { state, page };
    };
    for (const position of [undefined, null, -1, 0.5, 2, "0"]) {
        const { state } = await read(position);
        assert.match(state.error, /invalid repository position/);
        assert.equal(state.repository, null);
    }
    assert.equal(modules.getRepository.mock.callCount(), 0);
    const unavailable = await read(0);
    assert.match(unavailable.state.error, /unavailable or invalid/);
    assert.equal(unavailable.page.label, first.label);
    assert.equal(unavailable.state.catalog, null);
    assert.equal(unavailable.state.loading, false);
    const empty = await read(1);
    assert.equal(empty.state.error, "");
    assert.equal(empty.page.label, second.id);
    assert.equal(empty.state.repository.websiteUrl, "");
    assert.deepEqual(empty.state.catalog, { modules: [] });
});

test("repository details aborts on unload and does not apply a late response", async t => {
    const response = Promise.withResolvers();
    const state = { ...structuredClone(RepositoryDetailsPage.state), position: 0 }, page = {};
    const modules = { getRepository: t.mock.fn(() => response.promise) };
    const controller = RepositoryDetailsPage.controller({ state, page, config: { app: { repositories: [first] } }, modules });
    const reading = controller.readRepository();
    controller.unload();
    assert.equal(modules.getRepository.mock.calls[0].arguments[1].signal.aborted, true);
    response.resolve({ ...first, label: "Late metadata", modules: [] });
    await reading;
    assert.equal(page.label, first.label);
    assert.equal(state.catalog, null);
    assert.equal(state.error, "");
});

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
            { href: "page:x:/pages/preferences/modules-detail.js", page, open: "stack", params }
        ]);
    }
});

test("module details show effective metadata, inventoried files and the ZIP download size", async t => {
    const zip = "https://example.test/packages/orders/module.zip";
    const fetch = t.mock.method(globalThis, "fetch", async () => assert.fail("Unexpected size request"));
    const state = { ...structuredClone(ModuleDetailsPage.state), id: "orders" };
    const page = {};
    const config = { app: { repositories: [first] }, modules: { orders: {
        version: "1.0.0", label: "Orders", description: "Ordering", tags: ["business"], repositoryId: first.id,
        configUrl: "https://example.test/packages/orders/index.json", assets: { path: "/_assets/orders/1.0.0.hash" },
        dependencies: { x: "module:x:latest" }, files: [
            { path: "/_assets/orders/1.0.0.hash/pages/index.js", size: 400 },
            { path: "/_assets/orders/1.0.0.hash/empty.txt", size: 0 }
        ]
    } } };
    let assets = Object.freeze({ url: zip, hash: "a".repeat(64), size: 120 });
    const modules = { getActiveModuleAssets(id) { assert.equal(id, "orders"); return assets; } };
    const controller = ModuleDetailsPage.controller({ state, page, config, modules });
    await controller.readDetails();
    assert.equal(page.label, "Orders");
    assert.equal(state.details.repositoryUrl, first.url);
    assert.equal(state.details.repositoryPosition, 0);
    assert.equal(state.details.description, "Ordering");
    assert.deepEqual(state.details.tags, ["business"]);
    assert.equal(state.details.dependencyLabel, "Effective definition dependencies");
    assert.deepEqual(state.details.dependencies, [{ id: "x", reference: "module:x:latest" }]);
    assert.deepEqual(state.details.files, [{ path: "pages/index.js", size: 400 }, { path: "empty.txt", size: 0 }]);
    assert.equal(state.details.fileSize, 400);
    assert.equal(state.details.archiveSize, 120);

    assert.equal(state.details.packageType, "ZIP archive");
    assets = Object.freeze({ url: "https://example.test/orders/1.0.0.dev/" });
    await controller.readDetails();
    assert.equal(state.details.archiveSize, null);
    assert.equal(state.details.packageType, "Directory");
    assert.equal(state.details.fileSize, 400);
    assert.equal(fetch.mock.callCount(), 0);
});

test("module details use a specified repository even for an active ID and cancel on unload", async t => {
    const state = { ...structuredClone(ModuleDetailsPage.state), id: "orders", repositoryPosition: 0, version: "1.0.0" };
    const config = { app: { repositories: [first, { ...second, id: first.id }] }, modules: {
        orders: { label: "Active orders", version: "2.0.0", repositoryId: first.id }
    } };
    const repositoryResponse = { definition: { label: "Repository orders", version: "1.0.0" },
        assetsUrl: "https://example.test/first/orders/1.0.0/module.zip", assetsSize: 64,
        repository: { ...first, label: "Current repository" }, repositoryPosition: 0 };
    const modules = { getRepositoryModule: t.mock.fn(async () => repositoryResponse) };
    const controller = ModuleDetailsPage.controller({ state, page: {}, config, modules });
    await controller.readDetails();
    assert.equal(state.details.version, "1.0.0");
    assert.equal(state.details.archiveSize, 64);
    assert.equal(state.details.repositoryPosition, 0);
    assert.equal(state.details.repositoryUrl, first.url);
    assert.equal(state.details.repositoryLabel, `Current repository (${first.id})`);
    const [id, options] = modules.getRepositoryModule.mock.calls[0].arguments;
    assert.equal(id, "orders");
    assert.equal(options.repositoryPosition, 0);
    assert.equal(options.version, "1.0.0");

    const response = Promise.withResolvers();
    modules.getRepositoryModule.mock.mockImplementation(() => response.promise);
    const nextState = { ...structuredClone(ModuleDetailsPage.state), id: "orders", repositoryPosition: 0 };
    const next = ModuleDetailsPage.controller({ state: nextState, page: {}, config, modules });
    const reading = next.readDetails();
    next.unload();
    assert.equal(modules.getRepositoryModule.mock.calls[1].arguments[1].signal.aborted, true);
    response.resolve(repositoryResponse);
    await reading;
    assert.equal(nextState.details, null);
    assert.equal(nextState.error, "");
});

test("active module details do not infer a repository position from a duplicate ID", async () => {
    for (const alternate of [{ ...second, id: first.id }, first]) {
        const state = { ...structuredClone(ModuleDetailsPage.state), id: "orders" };
        const config = { app: { repositories: [first, alternate] },
            modules: { orders: { label: "Active orders", version: "2.0.0", repositoryId: first.id } } };
        await ModuleDetailsPage.controller({ state, page: {}, config, modules: { getActiveModuleAssets: noActiveAssets } }).readDetails();
        assert.equal(state.details.repositoryPosition, null);
        assert.equal(state.details.repositoryUrl, first.url === alternate.url ? first.url : undefined);
    }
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

const developmentModule = directory => ({ versions: { "1.0.0": { baseUrl: directory + "/1.0.0.dev/", dependencies: {}, files: [{ path: "/index.json", size: null, hash: null }] } } });

function loadPage(t, repositories, fetchIndex) {
    // Exercise the load hook and capture its background work separately from Page startup.
    const fetch = t.mock.method(globalThis, "fetch", fetchIndex);
    const state = structuredClone(ModulesPage.state);
    t.mock.method(console, "warn", () => {});
    const config = { app: { id: "x-test", baseUrl: "https://example.test/", repositories }, modules: { x: {}, "x-test": {} }, xshell: { label: "XShell" } };
    const modules = { getActiveModuleAssets: noActiveAssets, registry: [{ id: "x", label: "X" }, { id: "x-test", label: "XShell Test" }],
        getAvailableModules: createModuleSelection(config).getAvailableModules };
    const controller = ModulesPage.controller({state, config, modules});
    const discover = t.mock.method(controller, "discoverAvailableModules");
    assert.equal(controller.load(), undefined);
    return {state, controller, fetch, completed: discover.mock.calls[0].result};
}

test("Modules Preferences lists only uninstalled modules in alphabetical order using repository precedence", async t => {
    // Hold back the first response so completion order differs from configured precedence.
    const pending = Promise.withResolvers();
    const hash = "a".repeat(64), alphaIndex = "https://example.test/modules/alpha/1.0.0.dev/index.json";
    const sharedIndex = "https://example.test/first/shared/1.0.0.dev/index.json";
    const packed = (id, version, zipSize, files = []) => ({ baseUrl: `${id}/${version}.${hash}/`, dependencies: {}, files: [
        { path: "/index.json", size: 16, hash }, { path: "/module.zip", size: zipSize, hash }, ...files
    ] });
    const {state, fetch, completed} = loadPage(t, [first, second], async url => {
        if (url === first.url) return pending.promise;
        if (url === alphaIndex) return Response.json({ type: "module", id: "alpha", version: "1.0.0", files: [
            { path: "/index.html", size: 31, hash }, { path: "/icon.png", size: 450, hash }
        ] });
        if (url === second.url) return Response.json({ type: "repository", modules: {
            beta: { versions: {
                "1.0.0": packed("beta", "1.0.0", 256),
                "0.9.0": packed("beta", "0.9.0", 100, [{ path: "/preview.png", size: 64, hash }])
            } },
            shared: { versions: { "1.0.0": packed("shared", "1.0.0", 32) } }
        } });
        return new Response(null, { status: 404 });
    });
    assert.deepEqual(state.repositories.map(repo => [repo.id, repo.label, repo.tags]), [
        [first.id, first.label, first.tags], [second.id, second.url, []]
    ]);
    assert.deepEqual(state.modules.map(module => module.id), ["x", "x-test", "xshell"]);
    assert.match(state.availableModulesMessage, /loading/i);
    assert.deepEqual(fetch.mock.calls.map(call => call.arguments[0]), [first.url, second.url]);

    pending.resolve(Response.json({type: "repository", id: "ignored-catalog-id", modules: {
        xshell: developmentModule("xshell"), x: developmentModule("x"), "x-test": developmentModule("x-test"),
        shared: developmentModule("../shared"), alpha: developmentModule("/modules/alpha")
    }}));
    await completed;

    assert.deepEqual(state.availableModules, [
        {id: "alpha", repository: first.id, url: first.url, size: 481},
        {id: "beta", repository: second.id, url: second.url, size: 256},
        {id: "shared", repository: first.id, url: first.url, size: null}
    ]);
    assert.equal(state.availableModulesMessage, "");
    assert.deepEqual(state.repositories.map(repo => [repo.position, repo.size]), [[0, null], [1, 500]]);
    assert.deepEqual(fetch.mock.calls.map(call => call.arguments[0]), [first.url, second.url, sharedIndex, alphaIndex]);
    assert.ok(fetch.mock.calls.every(call => call.arguments[1].signal === fetch.mock.calls[0].arguments[1].signal));
});

test("Modules Preferences keeps successful catalog results when other indexes fail", async t => {
    // Cover network failure, HTTP failure, invalid JSON, and invalid index shapes and links.
    const responses = [
        () => { throw new TypeError("Network unavailable"); },
        () => new Response(null, {status: 503}),
        () => new Response("broken JSON"),
        () => Response.json({type: "repository", modules: []}),
        () => Response.json({type: "repository", modules: {invalid: {url: "javascript:void(0)"}}}),
        () => Response.json({type: "repository", modules: {available: developmentModule("available")}})
    ];
    const repositories = responses.map((_, index) => ({id: `repo-${index}`, url: `https://example.test/${index}/index.json`}));
    const {state, completed} = loadPage(t, repositories, url => responses[repositories.findIndex(repo => repo.url === url)]?.() ?? new Response(null, { status: 404 }));
    await completed;

    assert.equal(state.repositories.length, responses.length);
    assert.ok(state.repositories.every(repo => repo.size === null));
    assert.equal(state.modules.length, 3);
    assert.deepEqual(state.availableModules, [{id: "available", repository: "repo-5", url: repositories[5].url, size: null}]);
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

    await t.test("only installed modules are advertised and an empty catalog has zero bytes", async t => {
        const {state, completed} = loadPage(t, [first, second], async url => Response.json({type: "repository", modules: url === first.url ? {x: developmentModule("x")} : {}}));
        await completed;
        assert.deepEqual(state.availableModules, []);
        assert.deepEqual(state.repositories.map(repo => repo.size), [null, 0]);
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
    pending.resolve(Response.json({type: "repository", modules: {available: developmentModule("available")}}));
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
        configUrl: new URL("addon/1.0.0/index.json", second.url).href, hash: "a".repeat(64),
        manifestHash: "01".repeat(32) };
    loaded.resolve(candidate);
    await installing;
    const { message } = confirm.mock.calls[0].arguments[0];
    assert.match(message, /addon 1\.0\.0 from second.*second\/index\.json.*execute.*reload/is);
    assert.ok(message.includes(candidate.hash));
    assert.ok(message.includes(candidate.manifestHash));
    assert.ok(modules.resolveInstallation.mock.calls[0].arguments[1].signal instanceof AbortSignal);
    assert.deepEqual(modules.install.mock.calls[0].arguments, [exact, candidate]);
    assert.equal(globalThis.location.reload.mock.callCount(), 1);
});

test("Modules Preferences follows active profile metadata without changing the module capability", () => {
    const state = structuredClone(ModulesPage.state);
    const profiles = {current:{id:"development", label:"Development"}};
    const modules = {getActiveModuleAssets: noActiveAssets, registry:[], async getAvailableModules() { return {modules:[], loadedRepositories:0, failedRepositories:0}; }};
    const bus = {};
    let change;
    const events = {on(emitter, type, method) {
        assert.equal(emitter, bus);
        assert.equal(type, "profiles:changed");
        change = () => controller[method]();
    }};
    const controller = ModulesPage.controller({state, config:{app:{}, xshell:{}}, modules, profiles, bus, events});
    controller.load();
    assert.equal(state.profileLabel, "Development");
    profiles.current = {...profiles.current, label:"Dev"};
    change();
    assert.equal(state.profileLabel, "Dev");
    controller.unload();
});

test("Modules Preferences uses registry rows during normal startup", () => {
    const state = structuredClone(ModulesPage.state);
    const config = { app: { id: "app" }, xshell: { assets: { path: "/_assets/xshell" }, files: [{ size: 78 }] }, modules: { empty: { files: [] } } };
    const modules = { getActiveModuleAssets: id => id === "xshell" ? { url: "https://example.test/module.zip", size: 33 } : null, registry: [
        { id: "app", files: [{ size: 10 }, { size: 50 }] }, { id: "addon", version: "1.0.0", files: [{ size: null }] }, { id: "empty" }
    ] };
    const controller = ModulesPage.controller({ state, config, modules });
    controller.showInstalledModules(["module:addon:1.0.0", "module:missing:1.0.0"]);
    assert.deepEqual(state.modules.map(({ id, removable, size }) => [id, removable, size]), [
        ["addon", true, null], ["app", false, 60], ["empty", false, 0], ["xshell", false, 33]
    ]);
});

test("Modules Preferences distinguishes root dependencies, explicit selections and inactive safe mode selections", async t => {
    const state = structuredClone(ModulesPage.state), references = ["module:required:1.0.0", "module:missing:1.0.0", "module:advertised:1.0.0"];
    const config = { app: { id: "app", requiredModules: ["required", "indirect"], safeMode: true }, xshell: {} };
    const registry = ["app", "required", "indirect"].map(id => ({ id, version: "2.0.0" }));
    const selections = Promise.withResolvers();
    const modules = {
        registry, getActiveModuleAssets: noActiveAssets, getInstalledModules: () => selections.promise,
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
    assert.match(confirm.mock.calls[0].arguments[0].message, /required 1\.0\.0.*continue loading.*exit safe mode/is);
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
    const modules = { getActiveModuleAssets: noActiveAssets, registry: [{ id: "required", version: "1.0.0" }], uninstall: t.mock.fn() };
    const confirm = t.mock.fn(async () => "yes");
    const controller = ModulesPage.controller({ state, config, modules, dialog: { confirm } });
    controller.showInstalledModules(["module:required:1.0.0"]);
    await controller.changeSelection("required", false);
    assert.equal(confirm.mock.calls[0].arguments[0].title, "Remove explicit selection");
    assert.match(confirm.mock.calls[0].arguments[0].message, /continue loading/);
    assert.deepEqual(modules.uninstall.mock.calls[0].arguments, ["required"]);
    assert.equal(globalThis.location.reload.mock.callCount(), 1);
});
