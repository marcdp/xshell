import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

import Resolver from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/resolver.js";
import modulesPage from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/pages/preferences/modules.js";
import { fillResolverRules } from "./helpers/manifest-composition.mjs";

const resources = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/", import.meta.url);
const bootstrapPath = new URL("bootstrap/index.js", resources);
// Substitute only the browser's final network import so the bootstrap runs in Node without a real host.
const bootstrapSource = readFileSync(bootstrapPath, "utf8").replace("await import(xshellUrl)", "await importXShell(xshellUrl)");
const origin = "https://example.test";
const repositoryUrl = "https://repository.test/catalog/index.json";
const plain = value => JSON.parse(JSON.stringify(value));
const readManifest = id => JSON.parse(readFileSync(new URL(id + "/manifest.jsonc", resources), "utf8")
    .replace(/^\s*\/\/[^\r\n]*/gm, "").replace(/,(?=\s*[}\]])/g, ""));

function repository(modules, repositoryIndexUrl = repositoryUrl) {
    // Serve the same three documents emitted by the repository publisher.
    const catalog = { modules: {} };
    const documents = new Map([[repositoryIndexUrl, catalog]]);
    for (const [id, versions] of Object.entries(modules)) {
        const index = { module: id, versions: {} };
        const indexPath = id + "/index.json";
        catalog.modules[id] = { url: indexPath };
        const indexUrl = new URL(indexPath, repositoryIndexUrl);
        documents.set(indexUrl.href, index);
        for (const [version, { manifest, hash, dependencies = {} }] of Object.entries(versions)) {
            const url = version + "/manifest.json";
            index.versions[version] = { url, hash, dependencies };
            documents.set(new URL(url, indexUrl).href, manifest);
        }
    }
    return documents;
}

const entry = (id, version = "1.0.0", { hash = id + "-hash", dependencies, ...definition } = {}) => ({
    hash, dependencies, manifest: { modules: { [id]: { version, files: [], ...definition } } }
});
const framework = () => ({
    hash: "framework-hash",
    manifest: readManifest("xshell")
});
function application(root = {}, modules = {}) {
    return repository({
        xshell: { "0.9.0": framework() },
        app: { "1.0.0": entry("app", "1.0.0", { ...root, dependencies: { xshell: "module:xshell:latest", ...root.dependencies } }) },
        ...modules
    });
}

async function start(documents, { repositories = [repositoryUrl], root = "module:app:latest", basePath = "/app", environment = "Development",
    controller = true, reply = { type: "registered" } } = {}) {
    const calls = [], errors = [], worker = { reloads: 0 };
    const metadata = {
        "xshell:app.module": root, "xshell:app.basePath": basePath,
        "xshell:app.environment": environment, "xshell:app.params": "mode=host&theme=dark",
        "xshell:services.temp.options.url": JSON.stringify(basePath + "/api/temp")
    };
    let config, imported;
    const context = vm.createContext({
        URL, URLSearchParams, performance, structuredClone,
        console: { log() {}, warn() {}, error(label, error) { errors.push(error); } },
        document: {
            baseURI: origin + basePath + "/", location: { origin }, readyState: "loading",
            querySelector(selector) {
                const name = selector.match(/meta\[name="(.+)"\]/)?.[1];
                return Object.hasOwn(metadata, name) ? { content: metadata[name] } : null;
            },
            querySelectorAll(selector) {
                if (selector === 'meta[name="xshell:app.repository"]') return repositories.map(content => ({ content }));
                assert.equal(selector, 'meta[name^="xshell:"]');
                return Object.entries(metadata).map(([name, content]) => ({ name, content }));
            },
            addEventListener() {}
        },
        async fetch(url) {
            calls.push(url);
            const value = documents.get(url);
            return { ok: value !== undefined, status: value === undefined ? 404 : 200, json: async () => structuredClone(value) };
        },
        navigator: { serviceWorker: {
            controller: controller ? {} : null, ready: Promise.resolve(),
            async register(url, options) {
                worker.registration = [url, plain(options)];
                return { active: { postMessage(message, [respond]) {
                    worker.message = plain(message);
                    if (reply) queueMicrotask(() => respond(reply));
                } } };
            }
        } },
        location: { reload() { worker.reloads++; } },
        // Deliver replies asynchronously and expire a silent worker without a real five-second wait.
        MessageChannel: class {
            port1 = { close() {} };
            port2 = data => this.port1.onmessage({ data });
        },
        setTimeout(callback, timeout) { worker.timeout = timeout; return setImmediate(callback); },
        clearTimeout: clearImmediate,
        async importXShell(url) {
            imported = url;
            return { default: class { async init(value) { config = value; } } };
        }
    });
    await new vm.Script(bootstrapSource, { filename: bootstrapPath.pathname }).runInContext(context);
    return { calls, errors, worker, config, imported };
}

test("repository indexes select the root and dependencies before bootstrapping effective configuration", async () => {
    const docs = application({
        label: "Orders", params: { authored: true },
        dependencies: { left: "module:left:^1.0.0", right: "module:right:~2.0.0" },
        files: [{ path: "/pages/index.js", size: 12, hash: "page", resource: { type: "page", title: "/literal" } }]
    }, {
        left: {
            "1.2.0": entry("left", "1.2.0", { dependencies: { shared: "module:shared:1.0.0" } }),
            "2.0.0": entry("left", "2.0.0")
        },
        right: {
            "2.0.1": entry("right", "2.0.1", { dependencies: { shared: "module:shared:latest" } }),
            "2.1.0": entry("right", "2.1.0")
        },
        shared: { "1.0.0": entry("shared") }
    });
    const rootUrl = new URL("app/1.0.0/manifest.json", repositoryUrl).href;
    const rootManifest = docs.get(rootUrl);
    rootManifest.modules.app.configUrl = "https://unused.test/manifest.jsonc";
    rootManifest.xshell = { services: { temp: { implementation: "/services/custom-temp.js" } } };
    const { config, errors, calls, imported } = await start(docs);
    assert.deepEqual(errors, []);
    assert.deepEqual(plain(config.app), {
        id: "app", label: "Orders", version: "1.0.0", copyright: "", icon: "", basePath: "/app", baseUrl: origin + "/app/",
        params: { mode: "host", theme: "dark" }, repositories: [{ id: repositoryUrl, url: repositoryUrl, tags: [] }], environment: "Development"
    });
    assert.equal(config.app.params, config.modules.app.params);
    assert.equal(config.modules.app.configUrl, rootUrl);
    assert.deepEqual(Object.keys(config.modules), ["shared", "left", "right", "app"]);
    assert.equal(config.modules.left.version, "1.2.0");
    assert.equal(config.modules.right.version, "2.0.1");
    assert.equal(calls.filter(url => url.includes("/shared/")).length, 2);
    assert.equal(calls.includes("https://unused.test/manifest.jsonc"), false);
    assert.equal(config.xshell.assets.basePath, "/_assets");
    assert.equal(config.xshell.assets.path, "/_assets/xshell/0.9.0.dev");
    assert.equal(config.xshell.services.temp.implementation, "/_assets/app/1.0.0.dev/services/custom-temp.js");
    assert.equal(config.xshell.services.temp.options.url, "/app/api/temp");
    assert.deepEqual(plain(config.modules.app.files), [
        { path: "/_assets/app/1.0.0.dev/pages/index.js", size: 12, hash: "page", resource: { type: "page", title: "/literal" } }
    ]);
    assert.ok(Object.isFrozen(config.modules.app.files[0].resource));
    assert.equal(imported, origin + "/app/_assets/xshell/0.9.0.dev/xshell.js");
});

test("repository priority wins when an earlier repository satisfies a requested version", async t => {
    const fallbackUrl = "https://fallback.test/index.json";
    const externalIndexUrl = "https://packages.test/app/index.json";
    const docs = new Map([...application({ label: "First" }),
        ...repository({ app: { "2.0.0": entry("app", "2.0.0", { label: "Later", dependencies: { xshell: "module:xshell:latest" } }) } }, fallbackUrl)]);
    // Let the fallback repository advertise a module whose artifacts are hosted elsewhere.
    docs.get(fallbackUrl).modules.app.url = externalIndexUrl;
    docs.set(externalIndexUrl, docs.get("https://fallback.test/app/index.json"));
    docs.set("https://packages.test/app/2.0.0/manifest.json", docs.get("https://fallback.test/app/2.0.0/manifest.json"));
    const metadata = { id: "primary", label: "Primary modules", description: "Preferred repository.", author: "XShell Team",
        website: "https://example.test", icon: "x-module", tags: ["ui", "core-framework"] };
    Object.assign(docs.get(repositoryUrl), metadata);
    Object.assign(docs.get(fallbackUrl), { id: " ", label: 123, description: "Alternate repository." });
    const unavailable = origin + "/unavailable/index.json";
    const repositories = ["/unavailable/index.json", repositoryUrl, fallbackUrl, repositoryUrl];
    const first = await start(docs, { repositories });
    assert.deepEqual(first.errors, []);
    assert.equal(first.config.app.label, "First");
    assert.equal(first.config.modules.app.repositoryId, "primary");
    assert.deepEqual(plain(first.config.app.repositories), [
        { id: unavailable, url: unavailable, tags: [] },
        { url: repositoryUrl, ...metadata },
        { id: fallbackUrl, url: fallbackUrl, description: "Alternate repository.", tags: [] },
        { url: repositoryUrl, ...metadata }
    ]);
    assert.deepEqual(first.calls.filter(url => first.config.app.repositories.some(repository => repository.url === url)),
        [unavailable, repositoryUrl, fallbackUrl]);

    // The Repositories section keeps unavailable and duplicate entries in their configured positions.
    t.mock.method(globalThis, "fetch", async url => docs.has(url) ? Response.json(docs.get(url)) : new Response(null, {status: 404}));
    const state = {};
    modulesPage.controller({ state, config: first.config, modules: { registry: [] } }).load();
    assert.deepEqual(plain(state.repositories), [
        { id: unavailable, position: 0, url: unavailable, label: unavailable, description: "", tags: [] },
        { id: "primary", position: 1, url: repositoryUrl, label: "Primary modules", description: "Preferred repository.", tags: metadata.tags },
        { id: fallbackUrl, position: 2, url: fallbackUrl, label: fallbackUrl, description: "Alternate repository.", tags: [] },
        { id: "primary", position: 3, url: repositoryUrl, label: "Primary modules", description: "Preferred repository.", tags: metadata.tags }
    ]);

    const later = await start(docs, { repositories, root: "module:app:2.0.0" });
    assert.deepEqual(later.errors, []);
    assert.equal(later.config.app.label, "Later");
    assert.equal(later.config.modules.app.configUrl, "https://packages.test/app/2.0.0/manifest.json");

    // The Installed modules rows display the selected repositories for both the application and the framework.
    const installedState = {};
    const registry = [{ id: "app", version: later.config.modules.app.version }];
    modulesPage.controller({ state: installedState, config: later.config, modules: { registry } }).load();
    assert.deepEqual(installedState.modules.map(({id, repository}) => [id, repository]), [["app", fallbackUrl], ["xshell", "primary"]]);
});

test("malformed repository tags fall back to an empty array while modules still resolve", async () => {
    const docs = application({ label: "Available" });
    const catalog = docs.get(repositoryUrl);
    for (const tags of [null, "ui", ["ui", 1], ["ui", "UI"], ["ui", "ui"], ["core--ui"], ["ui\n"]]) {
        catalog.tags = tags;
        const { config, errors } = await start(docs);
        assert.deepEqual(errors, [], JSON.stringify(tags));
        assert.equal(config.app.label, "Available");
        assert.deepEqual(plain(config.app.repositories[0].tags), []);
    }
});

test("production uses indexed hashes and sends the generated application-relative mappings", async () => {
    const docs = application({ assets: { url: "url:./app.zip" } });
    const rootUrl = new URL("app/1.0.0/manifest.json", repositoryUrl).href;
    const frameworkUrl = new URL("xshell/0.9.0/manifest.json", repositoryUrl).href;
    for (const basePath of ["", "/app"]) {
        const { config, worker, errors } = await start(docs, { basePath, environment: "Production" });
        assert.deepEqual(errors, []);
        assert.deepEqual(worker.registration, [basePath + "/sw.js", { scope: basePath + "/" }]);
        const rules = [
            { src: origin + basePath + "/_assets/xshell/0.9.0.framework-hash", dst: new URL(".", frameworkUrl).href,
                version: "0.9.0", name: "xshell", exceptions: [frameworkUrl] },
            { src: origin + basePath + "/_assets/app/1.0.0.app-hash", dst: new URL("app.zip", rootUrl).href,
                version: "1.0.0", name: "app", exceptions: [rootUrl] }
        ];
        assert.deepEqual(worker.message, { type: "registerMappings", payload: { rules } });
        assert.deepEqual(plain(config.xshell.serviceWorker.mappings), rules);
        assert.equal(config.modules.app.assets.url, new URL("app.zip", rootUrl).href);
    }
});

test("bootstrap reports malformed roots, invalid assets and unresolved dependencies before starting XShell", async () => {
    const cases = [
        [application(), { root: "module:bad/id:latest" }, /Invalid module reference/],
        [application({ dependencies: { missing: "module:missing:latest" } }), {}, /Cannot resolve module: module:missing:latest/],
        [application({ assets: { url: "app:/assets" } }), {}, /Invalid assets\.url: app/],
        [application({ assets: { path: "/forged" } }), {}, /must not define generated assets\.path/],
        [application({ hash: "" }), { environment: "Production" }, /Missing package hash: app@1.0.0/],
        [application({ controller: "../outside.js" }), {}, /Module URL escapes asset root/],
        [application({ dependencies: { child: "module:child:latest" } },
            { child: { "1.0.0": entry("child", "1.0.0", { dependencies: { app: "module:app:latest" } }) } }), {},
            /Circular module dependency: app -> child -> app/],
        [application({ dependencies: { one: "module:one:latest", two: "module:two:latest" } }, {
            one: { "1.0.0": entry("one", "1.0.0", { dependencies: { shared: "module:shared:1.0.0" } }) },
            two: { "1.0.0": entry("two", "1.0.0", { dependencies: { shared: "module:shared:2.0.0" } }) },
            shared: { "1.0.0": entry("shared"), "2.0.0": entry("shared", "2.0.0") }
        }), {}, /Conflicting module generations: shared/]
    ];
    for (const [docs, options, expected] of cases) {
        const { config, errors, imported } = await start(docs, options);
        assert.equal(errors.length, 1, String(expected));
        assert.match(errors[0].message, expected);
        assert.equal(imported, undefined);
        assert.equal(config, undefined);
    }
});

test("mapping registration prevents startup on worker errors and reloads an uncontrolled page", async () => {
    const docs = application();
    for (const [reply, expected] of [
        [{ type: "error", message: "Invalid mapping" }, /Invalid mapping/],
        [{ type: "unexpected" }, /Unexpected Service Worker mapping registration response/],
        [null, /Service Worker did not reply in time/]
    ]) {
        const { errors, imported, worker } = await start(docs, { reply });
        assert.equal(errors.length, 1);
        assert.match(errors[0].message, expected);
        assert.equal(worker.timeout, 5000);
        assert.equal(imported, undefined);
    }
    const { errors, imported, worker } = await start(docs, { controller: false });
    assert.deepEqual(errors, []);
    assert.equal(worker.reloads, 1);
    assert.equal(worker.message, undefined);
    assert.equal(imported, undefined);
});

test("generated Markdown Page rules preserve document URLs and cache classes by path", () => {
    const config = {
        app: { basePath: "/app", baseUrl: "https://example.test/app/" },
        modules: { "xshell-docs": { assets: { path: "/_assets/xshell-docs" }, files: [] }, sample: { assets: { path: "/_assets/sample" }, files: [] } },
        xshell: { resolver: {} }
    };
    fillResolverRules(config);
    const resolver = new Resolver({ config });
    for (const moduleId of ["xshell-docs", "sample"]) {
        const path = `/_assets/${moduleId}/pages/10-architecture/100-services.md`;
        const result = resolver.resolve(`page:${path}?mode=one#section`);
        assert.equal(result.path, path);
        assert.equal(result.url, "https://example.test/app" + path);
        assert.equal(result.definition.loader, "page-md");
        assert.equal(result.definition.cache, true);
        assert.equal(result.definition.cacheMode, "path");
        assert.equal(result.definition.cacheMode, config.xshell.resolver.page[`/_assets/${moduleId}/{path}.js`].cacheMode);
    }
});

test("generated ESM resolver rules distinguish names from module-root-relative paths", () => {
    const config = {
        app: { basePath: "/app", baseUrl: "https://example.test/app/" },
        modules: {
            x: { assets: { path: "/_assets/x" }, files: [] },
            "x-demo": { assets: { path: "/_assets/x-demo" }, files: [] }
        },
        xshell: { resolver: {} }
    };
    fillResolverRules(config);
    const resolver = new Resolver({ config });

    assert.equal(resolver.resolve("dataset:x-demo:countries").path, "/_assets/x-demo/datasets/countries.json");
    assert.equal(resolver.resolve("dataset:x-demo:/datasets/countries.json").path, "/_assets/x-demo/datasets/countries.json");
    assert.equal(resolver.resolve("dataset:x-demo:/crm/customers.json").path, "/_assets/x-demo/crm/customers.json");
    assert.equal(resolver.resolve("page:x-demo:/pages/index.js").path, "/_assets/x-demo/pages/index.js");
    assert.equal(resolver.resolve("component:x:x-button").path, "/_assets/x/components/x-button.js");
    assert.equal(resolver.resolve("esm:x-utils").path, "/_assets/x/x-utils.js");
    const esm = resolver.resolve("esm:x-demo:/utils/formatter.js");
    assert.equal(esm.path, "/_assets/x-demo/utils/formatter.js");
    assert.equal(esm.definition.loader, "esm-js");
    assert.equal(resolver.has("module:x-demo:/utils/formatter.js"), false);
});

test("generated style rules route module CSS through the standard cached style-css loader", () => {
    const config = {
        app: { basePath: "/app", baseUrl: "https://example.test/app/" },
        modules: { sample: { assets: { path: "/_assets/sample" }, files: [{ path: "/_assets/sample/styles/index.css" }] } },
        xshell: { resolver: {} }
    };
    fillResolverRules(config);

    const result = new Resolver({ config }).resolve("style:/_assets/sample/styles/index.css");
    assert.equal(result.path, "/_assets/sample/styles/index.css");
    assert.equal(result.url, "https://example.test/app/_assets/sample/styles/index.css");
    assert.equal(result.definition.loader, "style-css");
    assert.equal(result.definition.cache, true);
    assert.equal(result.definition.moduleId, "sample");
    assert.equal(result.definition.modulePath, "/_assets/sample");
});

test("representative normal module authors stable classification tags", () => {
    const manifest = readManifest("x-filesystem");

    assert.deepEqual(manifest.modules["x-filesystem"].tags, ["filesystem", "files", "storage"]);
});

test("fillResolverRules discovers only JSON files inside the contracts directory", () => {
    const config = {
        modules: {
            x: {
                assets: { path: "/_assets/x" },
                files: [
                    { path: "/_assets/x/contracts/toast.json" },
                    { path: "/_assets/x/contracts/readme.txt" },
                    { path: "/_assets/x/contracts-old/legacy.json" }
                ]
            }
        },
        xshell: { resolver: {} }
    };

    fillResolverRules(config);

    assert.deepEqual(plain(config.xshell.resolver.contract), {
        "x:{name}": {
            src: "/_assets/x/contracts/{name}.json",
            loader: "object-json",
            cache: true,
            moduleId: "x",
            modulePath: "/_assets/x/contracts"
        },
        toast: {
            src: "/_assets/x/contracts/toast.json",
            loader: "object-json",
            cache: true,
            moduleId: "x",
            modulePath: "/_assets/x"
        }
    });
});

test("fillResolverRules discovers framework contracts from the XShell inventory", () => {
    const config = {
        modules: {},
        xshell: {
            assets: { path: "/_assets/xshell" },
            files: [
                { path: "/_assets/xshell/contracts/temp.json" },
                { path: "/_assets/xshell/contracts/readme.txt" }
            ],
            resolver: {}
        }
    };

    fillResolverRules(config);

    assert.deepEqual(plain(config.xshell.resolver.contract), {
        temp: {
            src: "/_assets/xshell/contracts/temp.json",
            loader: "object-json",
            cache: true,
            moduleId: "xshell",
            modulePath: "/_assets/xshell"
        }
    });
});

test("fillResolverRules exposes framework-owned JavaScript through the ESM loader", () => {
    const config = {
        app: { basePath: "/app", baseUrl: "https://example.test/app/" },
        modules: {},
        xshell: { assets: { path: "/_assets/xshell" }, files: [], resolver: {} }
    };

    fillResolverRules(config);
    const result = new Resolver({ config }).resolve("esm:/_assets/xshell/temp.js");

    assert.equal(result.url, "https://example.test/app/_assets/xshell/temp.js");
    assert.equal(result.definition.loader, "esm-js");
    assert.equal(result.definition.moduleId, "xshell");
    assert.equal(result.definition.modulePath, "/_assets/xshell");
});

test("fillResolverRules rejects duplicate global contract IDs with both declarations", () => {
    const config = {
        modules: {
            x: { assets: { path: "/_assets/x" }, files: [{ path: "/_assets/x/contracts/identity.json" }] },
            auth: { assets: { path: "/_assets/auth" }, files: [{ path: "/_assets/auth/contracts/identity.json" }] }
        },
        xshell: { resolver: {} }
    };

    assert.throws(
        () => fillResolverRules(config),
        error => error.message.includes("Duplicate contract 'identity'") && error.message.includes("module 'x'") &&
            error.message.includes("/_assets/x/contracts/identity.json") && error.message.includes("module 'auth'") &&
            error.message.includes("/_assets/auth/contracts/identity.json")
    );
});
