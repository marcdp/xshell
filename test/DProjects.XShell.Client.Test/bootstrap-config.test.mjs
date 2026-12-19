import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

import Resolver from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/resolver.js";
import Contracts from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/contracts.js";
import Services from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services.js";
import { indexedDBName, lastActiveProfileKey, profileLifecycleName, tabProfileKey } from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/utils/storage-names.js";
import modulesPage from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/pages/preferences/modules.js";
import { frameworkPath, frameworkScript, extendModuleGraph, fillResolverRules, loadModuleIndex, loadRepositories, moduleSelectionKey, normalizeConfiguration } from "./helpers/module-index-composition.mjs";
import { chromiumOnly, runInChromium } from "./helpers/chromium.mjs";
import dependencyRequirements from "./fixtures/dependency-requirements.json" with { type: "json" };
import repositoryReferences from "./fixtures/repository-references.json" with { type: "json" };

import ConfigSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/config.schema.json" with { type: "json" };
import ContractSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/contract.schema.json" with { type: "json" };
import ModuleSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/module.schema.json" with { type: "json" };
import ServiceSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/service.schema.json" with { type: "json" };
import JsonValidator from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/json-validator.js";

const resources = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/", import.meta.url);
const bootstrapPath = new URL("xshell/bootstrap/templates/index.js", resources);
// Replace the two browser imports with fixtures, and isolate Profile admission for composition scenarios.
const bootstrapSource = readFileSync(bootstrapPath, "utf8").replace("import.meta.url", "bootstrapUrl")
    .replace("await import(url)", "await importBootstrap(url.split('#')[0])");
const loadHostRepositories = vm.compileFunction(bootstrapSource.replace(/main\(\);\s*$/, "return loadRepositories;"),
    ["document"])({ querySelectorAll: () => [] });
const startupSource = frameworkScript.replace("await initializeProfile(appBasePath)", "await admitFixture(appBasePath)")
    .replace("await import(xshellUrl)", "await importXShell(xshellUrl)");
const origin = "https://example.test";
const repositoryUrl = "https://repository.test/catalog/index.json";
const generationHash = (id, version) => createHash("sha256").update(id + "@" + version).digest("hex");
const assetPath = (id, version, hash = generationHash(id, version)) => `/_assets/${id}/${version}.${hash}`;
const indexIntegrity = "sha256-" + Buffer.alloc(32, 1).toString("base64");
const zipIntegrity = "sha256-" + Buffer.alloc(32, 2).toString("base64");
const moduleIndexHref = (id, version, repo = repositoryUrl, hash = generationHash(id, version)) =>
    new URL(`${id}/${version}.${hash}/index.json`, repo).href;
const rawHash = integrity => Buffer.from(integrity.slice(7), "base64").toString("hex");
const fileEntry = (path, integrity, size = 10) => ({ path, size: integrity === null ? null : size, hash: integrity === null ? null : rawHash(integrity) });
const fixtureFiles = (...entries) => new Map(entries.map(file => [file.path, file]));
const indexBytes = value => Buffer.from(JSON.stringify(value));
const plain = value => JSON.parse(JSON.stringify(value));
const readModuleIndex = id => JSON.parse(readFileSync(new URL(id + "/index.jsonc", resources), "utf8")
    .replace(/^\s*\/\/[^\r\n]*/gm, "").replace(/,(?=\s*[}\]])/g, ""));

function inventoryFile(id, path) {
    // Measure authored files for the fixture's generated resource inventory.
    const content = readFileSync(new URL(id + path, resources));
    return { path, size: content.length, hash: createHash("sha256").update(content).digest("hex") };
}

function repository(modules, repositoryIndexUrl = repositoryUrl) {
    // Publish one catalog plus every generation's module index.
    const catalog = { type: "repository", modules: {} };
    const documents = new Map([[repositoryIndexUrl, catalog]]);
    for (const [id, versions] of Object.entries(modules)) {
        const entries = [];
        catalog.modules[id] = { versions: entries };
        const history = Array.isArray(versions) ? versions : Object.entries(versions);
        for (const [version, { moduleIndex, hash, dependencies = {} }] of history) {
            const owner = moduleIndex;
            owner.files ??= [];
            const files = [fileEntry("/index.json", hash === "dev" ? null : indexIntegrity)];
            const published = [...(owner?.package?.publish ?? []),
                ...(hash === "dev" ? [] : Object.keys(owner?.package?.bootstraps ?? {}).map(name => `/bootstrap.${name}.zip`))];
            for (const path of published) {
                const file = (owner.files ??= []).find(item => item.path === path);
                const digest = file?.hash ?? generationHash(id, path);
                if (!file) owner.files.push({ path, size: 10, hash: digest });
                files.push({ path, size: hash === "dev" ? null : (file?.size ?? 10), hash: hash === "dev" ? null : digest });
            }
            entries.push({ version: `${version}.${hash}`, dependencies, files });
            if (hash !== "dev") {
                if (owner) {
                    owner.hash ??= hash;
                    files.push(fileEntry("/module.zip", zipIntegrity));
                }
            }
            documents.set(moduleIndexHref(id, version, repositoryIndexUrl, hash), moduleIndex);
        }
    }
    return documents;
}

const entry = (id, version = "1.0.0", { hash = generationHash(id, version), dependencies, ...definition } = {}) => ({
    hash, dependencies, moduleIndex: { type: "module", id, version, files: [], ...(dependencies && { dependencies: { ...dependencies } }), ...definition }
});
const framework = () => ({
    hash: generationHash("xshell", "0.9.0"),
    moduleIndex: readModuleIndex("xshell")
});
function application(root = {}, modules = {}) {
    return repository({
        xshell: { "0.9.0": framework() },
        app: { "1.0.0": entry("app", "1.0.0", { ...root, dependencies: { xshell: "module:xshell:latest", ...root.dependencies } }) },
        ...modules
    });
}

async function start(documents, { repositories = [repositoryUrl], root = "module:app:latest", basePath = "/app", environment = "Development",
    controller = true, reply = { type: "registered", mappingVersion: 2 }, storage = new Map(), history = { state: null }, unavailable = false,
    href = origin + basePath + "/", profileId = "default", profileError, runtimeVersion = 1, initialize = async () => {}, fetchFailure, applicationXShell, bootstrapError, bootstrapVersion = 10, missingStart = false, preserveIndexSize = false,
    workerResponse, existingRegistration, updateFailure, registrationFailure, separateController = false,
    params = { mode: "host", theme: "dark" }, application, applicationJson } = {}) {
    const calls = [], requests = [], errors = [], warnings = [], worker = { reloads: 0 };
    const xshell = applicationXShell ?? {};
    const embedded = applicationJson ?? JSON.stringify(application === undefined ? { root, environment, repositories, params, xshell } : application);
    let config, imported, delegated, errorPage, notice, moduleSelection, handoff;
    const phases = [], frameworkResolutions = [];
    const listeners = [];
    const appScope = origin + basePath + "/";
    const createActive = scriptURL => ({ scriptURL, state: "activated", postMessage(message, [respond]) {
        worker.message = plain(message);
        if (reply) queueMicrotask(() => respond(reply));
    } });
    const previousController = typeof controller === "string" ? createActive(controller) : null;
    const update = async () => {
        worker.updates = (worker.updates ?? 0) + 1;
        if (updateFailure) throw updateFailure;
    };
    let registration;
    if (existingRegistration || previousController) {
        registration = { scope: appScope, active: previousController, update, ...existingRegistration };
        if (registration.active?.scriptURL === previousController?.scriptURL && previousController && !separateController) {
            registration.active = Object.assign(previousController, registration.active);
        }
    }
    function element(tag) {
        return { tag, relList: { supports: () => true }, children: [], append(...children) { this.children.push(...children); },
            setAttribute() {}, addEventListener() {}, remove() {} };
    }
    const context = vm.createContext({
        URL, performance, structuredClone, crypto, btoa, TextDecoder,
        bootstrapUrl: origin + basePath + "/index.js?cache=1#host",
        async admitFixture() {
            phases.push("profile");
            if (profileError) throw profileError;
            return Object.freeze({ profile: Object.freeze({ id: profileId }) });
        },
        console: { log() {}, warn(label) { warnings.push(label); }, error(label, error) { if (label === "bootstrap: error") errors.push(error); } },
        document: {
            get baseURI() { assert.fail("Startup must not use document.baseURI"); },
            location: { origin }, readyState: "loading",
            querySelector(selector) { assert.ok(!selector.startsWith("meta"), "Startup must not read HTML metadata"); return null; },
            querySelectorAll() { assert.fail("Startup must not read HTML metadata"); },
            addEventListener(name, callback) {
                if (name === "DOMContentLoaded" && callback.name === "render") listeners.push(callback);
            },
            createElement: element,
            head: { append(link) { queueMicrotask(() => link.onload()); } },
            adoptedStyleSheets: [],
            body: { append(value) { notice = value; }, replaceChildren(value) { errorPage = value; } }
        },
        async fetch(url, options) {
            phases.push(url);
            requests.push({ url, options });
            if (url === origin + basePath + "/index.json") {
                assert.equal(documents.get(url)?.type, "repository", "Only an explicitly configured repository may use the application's index.json URL.");
            }
            calls.push(url);
            fetchFailure?.(url);
            if (url.endsWith("/bootstrap/sw.js")) return workerResponse ? workerResponse(url, options) : new Response(" ".repeat(10));
            const value = structuredClone(documents.get(url));
            if (!preserveIndexSize && value?.modules && url.endsWith("/index.json")) {
                // These in-memory fixtures can edit their module indexes between startup attempts.
                for (const [id, module] of Object.entries(value.modules)) {
                    for (const generation of Array.isArray(module?.versions) ? module.versions : []) {
                        const file = generation.files?.find(file => file.path === "/index.json");
                        const base = URL.parse(id + "/" + generation.version + "/", url);
                        const moduleIndex = base && documents.get(new URL("index.json", base).href);
                        if (file?.size !== null && file && moduleIndex !== undefined && moduleIndex !== false && moduleIndex !== null) {
                            file.size = indexBytes(moduleIndex).byteLength;
                        }
                    }
                }
            }
            return { ok: value !== undefined, status: value === undefined ? 404 : 200, json: async () => value,
                arrayBuffer: async () => indexBytes(value) };
        },
        navigator: { locks: { async request(_, operation) { return operation(); } }, serviceWorker: {
            get controller() { return previousController ?? (controller ? registration?.active ?? null : null); },
            get ready() { return Promise.resolve(registration); },
            async getRegistration() { return registration; },
            async register(url, options) {
                worker.registration = [url, plain(options)];
                if (registrationFailure) throw registrationFailure;
                if (registration?.scope === options.scope && registration.active) {
                    registration.waiting = { scriptURL: url, state: "installed" };
                } else {
                    registration = { scope: options.scope, active: createActive(url), update };
                }
                return registration;
            }
        } },
        location: { href, reload() { worker.reloads++; } },
        history: { get state() { return history.state; }, replaceState(state) { history.state = state; } },
        get localStorage() {
            if (unavailable) throw new Error("Storage is disabled");
            return { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) };
        },
        CSSStyleSheet: class { replaceSync() {} },
        // Deliver replies asynchronously and expire a silent worker without a real five-second wait.
        MessageChannel: class {
            port1 = { close() {} };
            port2 = data => this.port1.onmessage({ data });
        },
        setTimeout(callback, timeout) { worker.timeout = timeout; return setImmediate(callback); },
        clearTimeout: clearImmediate,
        async importBootstrap(url) {
            delegated = url;
            phases.push(url);
            if (bootstrapError) throw bootstrapError;
            const globals = Object.create(context);
            const start = missingStart ? undefined : new vm.Script(startupSource + "\nstart;", { filename: frameworkPath.pathname })
                .runInContext(vm.createContext(globals));
            return { bootstrapVersion, start: start && (context => {
                handoff = context;
                return start({ ...context, resolveVersion(reference) {
                    frameworkResolutions.push(reference);
                    return context.resolveVersion(reference);
                } });
            }) };
        },
        async importXShell(url) {
            imported = url;
            return { profileStartupVersion: runtimeVersion, default: class { async init(value, timings, startupContext) {
                await initialize(value, startupContext);
                config = value;
                moduleSelection = startupContext.moduleSelection;
            } } };
        }
    });
    const source = bootstrapSource.replace('/* xshell-application */ "{}"', () => JSON.stringify(embedded));
    await new vm.Script(source, { filename: bootstrapPath.pathname }).runInContext(context);
    for (const listener of listeners) listener();
    return { calls, requests, errors, warnings, worker, config, imported, delegated, phases, errorPage, notice, moduleSelection, handoff, frameworkResolutions };
}

test("the Bootstrap URL anchors all embedded repository URL forms", async () => {
    const repositories = [...repositoryReferences.valid, "repository/index.json"];
    for (const basePath of ["", "/apps/demo%20shop"]) {
        const baseUrl = origin + basePath + "/";
        const urls = repositories.map(reference => new URL(reference, baseUrl).href);
        const distinct = [...new Set(urls)];
        const docs = application();
        for (const url of distinct) if (!docs.has(url)) docs.set(url, { type: "repository", modules: {} });

        for (const route of ["/", "/orders/details/123?category=retail#details"]) {
            const result = await start(docs, { basePath, repositories, href: origin + basePath + route });
            assert.deepEqual(result.errors, []);
            assert.deepEqual(result.calls.slice(0, distinct.length), distinct);
            assert.deepEqual(plain(result.config.app.repositories.map(repo => repo.url)), urls);
            assert.equal(result.config.app.basePath, basePath);
            assert.equal(result.config.app.baseUrl, baseUrl);
            assert.ok(result.calls.includes(moduleIndexHref("app", "1.0.0")));
        }
    }
});

test("framework repository discovery uses the same catalog URL syntax", async t => {
    // Profile and module inspection discovery can call the framework's loader again.
    const urls = [];
    t.mock.method(globalThis, "fetch", async url => {
        urls.push(url);
        return Response.json({ type: "repository", modules: {} });
    });
    t.mock.method(console, "warn", () => {});
    for (const baseUrl of [origin + "/", origin + "/apps/demo%20shop/"]) {
        urls.length = 0;
        const references = [...repositoryReferences.valid, ...repositoryReferences.invalid, repositoryReferences.valid[0]];
        const result = await loadRepositories(references, baseUrl);
        const resolved = repositoryReferences.valid.map(reference => new URL(reference, baseUrl).href);
        assert.deepEqual(urls, [...new Set(resolved)]);
        assert.deepEqual([...result.repositoriesByPosition.values()].map(({url}) => url), [...resolved, resolved[0]]);
        assert.equal(result.failedRepositories, repositoryReferences.invalid.length);
    }
});

test("invalid embedded configuration fails before repository discovery without reading HTML metadata", async () => {
    const startup = { root: "module:app:latest", environment: "Development", repositories: [repositoryUrl] };
    const fixtures = [
        [[], /Invalid application configuration/],
        [null, /Invalid application configuration/],
        [1, /Invalid application configuration/],
        [{ ...startup, graph: {} }, /Invalid application configuration/],
        [{ ...startup, type: "application" }, /Invalid application configuration/],
        ...[
            [{ root: undefined, module: startup.root }, /Invalid application configuration/],
            [{ module: null }, /Invalid application configuration/],
            [{ root: undefined }, /module reference/i], [{ root: "module:app:^1" }, /Invalid version requirement/],
            [{ root: "module:APP:latest" }, /module reference/i], [{ environment: " " }, /environment/],
            [{ repositories: undefined }, /repositories/], [{ repositories: [] }, /repositories/], [{ repositories: "repo" }, /repositories/],
            [{ repositories: [repositoryUrl, "file:///repo/index.json"] }, /repositories\[1\]/],
            ...repositoryReferences.invalid.map(reference => [{ repositories: [repositoryUrl, reference] }, /repositories\[1\]/]),
            [{ repositories: [null] }, /repositories/], [{ params: { count: 1 } }, /params/], [{ params: [] }, /params/],
            [{ client: { "services.logger.options.provider": "console" } }, /Invalid application configuration/],
            [{ xshell: null }, /xshell must be an object/], [{ xshell: [] }, /xshell must be an object/],
            [{ xshell: { services: [JSON.parse('{"__proto__":{}}')] } }, /safe property names/],
            [{ xshell: { services: JSON.parse('{"nested":{"constructor":{}}}') } }, /safe property names/],
            [{ xshell: { services: JSON.parse('{"nested":{"prototype":{}}}') } }, /safe property names/]
        ].map(([properties, error]) => [{ ...startup, ...properties }, error]),
        ...dependencyRequirements.filter(([, , outcome]) => outcome === "invalidReference").map(([, root]) =>
            [{ ...startup, root }, /(?:module reference|version requirement).*application root/i])
    ];

    for (const [configuration, diagnostic] of fixtures) {
        const result = await start(application(), { application: configuration });
        assert.match(result.errors[0]?.message ?? "", diagnostic);
        assert.deepEqual(result.phases, []);
        assert.equal(result.delegated, undefined);
    }

    const malformed = await start(application(), { applicationJson: "{" });
    assert.equal(malformed.errors[0]?.name, "SyntaxError");
    assert.deepEqual(malformed.phases, []);
});

test("the host checks whether a repository inherits an ambiguous public mount", async () => {
    for (const [basePath, reference, valid] of repositoryReferences.publicMountCases) {
        const docs = application();
        const catalogUrl = new URL(reference, origin + basePath + "/").href;
        if (valid && !docs.has(catalogUrl)) docs.set(catalogUrl, { type: "repository", modules: {} });
        const result = await start(docs, { basePath, repositories: [reference, repositoryUrl] });
        if (valid) {
            assert.deepEqual(result.errors, []);
            assert.equal(result.calls[0], catalogUrl);
        } else {
            assert.match(result.errors[0]?.message, /repositories\[0\]/);
            assert.deepEqual(result.calls, []);
        }
    }
});

test("both Bootstraps exclude repositories with missing or incompatible document types", async t => {
    // Keep valid repositories usable even when a higher-priority catalog advertises the same modules with the wrong type.
    const invalidUrl = "https://invalid.test/index.json";
    const valid = application();
    const warn = t.mock.method(console, "warn", () => {});
    let invalid;
    t.mock.method(globalThis, "fetch", async url => Response.json(url === invalidUrl ? invalid : valid.get(repositoryUrl)));
    for (const type of [undefined, null, 1, "Repository", "module", "framework"]) {
        invalid = { ...valid.get(repositoryUrl), type };
        if (type === undefined) delete invalid.type;
        const docs = new Map([...valid, [invalidUrl, invalid]]);
        const repositories = [invalidUrl, repositoryUrl];
        const host = await start(docs, { repositories });
        assert.deepEqual(host.errors, []);
        assert.ok(host.warnings.includes(`Repository unavailable: ${invalidUrl}`));
        assert.ok(host.delegated.startsWith(new URL("xshell/", repositoryUrl).href));

        const framework = await loadRepositories(repositories, origin);
        assert.equal(framework.failedRepositories, 1);
        assert.equal(framework.resolveVersion("module:app:latest").repositoryPosition, 1);
        assert.match(warn.mock.calls.at(-1).arguments[1].message, /type 'repository'/);
    }
});

test("both repository resolvers validate requirements before looking for version candidates", async t => {
    // Cover an absent ID, an empty history, and a history with only published non-stable versions.
    const nonStable = ["1.2.3-beta.1", "1.2.3+build.1"];
    let catalog;
    t.mock.method(globalThis, "fetch", async () => Response.json(catalog));
    for (const modules of [{}, { x: {} }, { x: Object.fromEntries(nonStable.map(version => [version, entry("x", version)])) }]) {
        catalog = repository(modules).get(repositoryUrl);
        for (const load of [loadHostRepositories, loadRepositories]) {
            const { resolveVersion } = await load([repositoryUrl], origin);
            for (const [, reference, outcome] of dependencyRequirements) {
                if (outcome === "invalidReference") {
                    assert.throws(() => resolveVersion(reference), /Invalid (?:module reference|version requirement)/, JSON.stringify(reference));
                } else if (outcome === "valid") {
                    assert.throws(() => resolveVersion(reference), /Cannot resolve module:/, reference);
                }
            }
        }
    }
});

test("both repository resolvers preserve stable selection and validate the referenced module history", async t => {
    // Include exclusive upper bounds and adjacent versions above JavaScript's safe integer precision.
    const versions = ["0.0.3", "0.0.4", "0.2.3", "0.2.9", "0.3.0", "1.2.2", "1.2.3", "1.2.9", "1.3.0", "2.0.0",
        "9007199254740992.0.0", "9007199254740993.0.0", "9007199254740993.0.1", "9007199254740994.0.0-beta.1",
        "9007199254740995.0.0+build.1"];
    const modules = { x: Object.fromEntries(versions.map(version => [version, entry("x", version)])),
        unused: { "1.0.0": entry("unused", "1.0.0", { dependencies: { missing: "module:missing:*" } }) } };
    const catalog = repository(modules).get(repositoryUrl);
    t.mock.method(globalThis, "fetch", async () => Response.json(catalog));
    for (const load of [loadHostRepositories, loadRepositories]) {
        const { resolveVersion } = await load([repositoryUrl], origin);
        for (const [requirement, expected] of [
            ["1.2.3", "1.2.3"], ["~1.2.3", "1.2.9"], ["^1.2.3", "1.3.0"], ["^0.2.3", "0.2.9"],
            ["^0.0.3", "0.0.3"], ["^9007199254740992.0.0", "9007199254740992.0.0"],
            ["^9007199254740993.0.0", "9007199254740993.0.1"], ["latest", "9007199254740993.0.1"]
        ]) {
            assert.equal(resolveVersion(`module:x:${requirement}`).version, expected, requirement);
        }
        for (const requirement of ["~1.2.10", "^0.0.2", "^1.3.1"]) {
            assert.throws(() => resolveVersion(`module:x:${requirement}`), /Cannot resolve module:/, requirement);
        }
        assert.throws(() => resolveVersion("module:unused:latest"), /Invalid version requirement in dependency 'missing' of unused@1\.0\.0/);
    }
});

test("both Bootstraps select the last generation of the highest matching stable version", async t => {
    // Interleave semantic versions and put the lexically smaller generation hash last.
    const app = (version, hash, label, dependency = "^0.9.0") => [version, entry("app", version, {
        hash, label, dependencies: { xshell: "module:xshell:" + dependency }
    })];
    const oldHash = "f".repeat(64), selectedHash = "a".repeat(64), minorHash = "b".repeat(64), patchHash = "c".repeat(64);
    const docs = repository({
        xshell: { "0.9.0": framework() },
        app: [
            app("1.0.0", oldHash, "Old", "9.0.0"),
            app("1.1.0", minorHash, "Minor"),
            app("1.0.2", patchHash, "Patch"),
            app("2.0.0-rc.1+build.7", "d".repeat(64), "Preview"),
            app("2.0.0+build.8", "e".repeat(64), "Build"),
            app("1.0.0", selectedHash, "Selected")
        ]
    });
    const catalog = docs.get(repositoryUrl);
    t.mock.method(globalThis, "fetch", async () => Response.json(catalog));
    for (const load of [loadHostRepositories, loadRepositories]) {
        const { resolveVersion } = await load([repositoryUrl], origin);
        for (const [requirement, hash] of [["1.0.0", selectedHash], ["latest", minorHash], ["^1.0.0", minorHash], ["~1.0.0", patchHash]]) {
            assert.equal(resolveVersion("module:app:" + requirement).hash, hash);
        }
    }

    // Start through the host, verify the selected artifact mapping, and reject a duplicate historical identity.
    const result = await start(docs, { environment: "Production", root: "module:app:1.0.0" });
    assert.deepEqual(result.errors, []);
    assert.equal(result.config.app.label, "Selected");
    assert.equal(result.config.modules.app.configUrl, moduleIndexHref("app", "1.0.0", repositoryUrl, selectedHash));
    const mapping = result.worker.message.payload.rules.find(rule => rule.src.endsWith("/app/1.0.0." + selectedHash));
    assert.equal(mapping.dst, new URL("module.zip", result.config.modules.app.configUrl).href);
    assert.ok(!result.calls.includes(moduleIndexHref("app", "1.0.0", repositoryUrl, oldHash)));
    const versions = catalog.modules.app.versions;
    versions.unshift({ ...versions[0], dependencies: {} });
    for (const load of [loadHostRepositories, loadRepositories]) {
        const { resolveVersion } = await load([repositoryUrl], origin);
        assert.throws(() => resolveVersion("module:app:1.0.0"), /Duplicate generation identity/);
    }
    versions.shift();
    versions[0].files = [];
    for (const load of [loadHostRepositories, loadRepositories]) {
        const { resolveVersion } = await load([repositoryUrl], origin);
        assert.throws(() => resolveVersion("module:app:1.0.0"), /inventory must list \/index.json/);
    }
});

test("the selected framework validates document types for its own index and ordinary modules", async () => {
    for (const [id, version] of [["xshell", "0.9.0"], ["app", "1.0.0"]]) {
        for (const type of [undefined, null, 1, "Module", "repository", "framework"]) {
            const docs = application();
            const url = moduleIndexHref(id, version);
            const index = docs.get(url);
            if (type === undefined) delete index.type;
            else index.type = type;
            const result = await start(docs);
            assert.match(result.errors[0]?.message ?? "", /type 'module'/);
            assert.ok(result.phases.indexOf(result.delegated) < result.phases.indexOf(url));
            assert.equal(result.worker.registration, undefined);
        }
    }
});

test("embedded configuration can omit params and xshell and use each supported version selector", async () => {
    for (const selector of ["latest", "1.0.0", "^1.0.0", "~1.0.0"]) {
        const configuration = { root: "module:app:" + selector, environment: "Production", repositories: [repositoryUrl] };
        const result = await start(application({ params: { authored: true } }), { basePath: "", application: configuration });
        assert.deepEqual(result.errors, []);
        assert.deepEqual(plain(result.config.app.params), {});
        assert.deepEqual(plain(result.config.modules.app.params), {});
        assert.equal(result.config.app.version, "1.0.0");
        assert.equal(result.config.app.environment, "Production");
        assert.equal(result.calls[0], repositoryUrl);
        assert.equal(result.requests[0].url, repositoryUrl);
    }
});

test("repository indexes select the root and dependencies before bootstrapping effective configuration", async () => {
    const docs = application({
        label: "Orders", params: { authored: true },
        dependencies: { left: "module:left:^1.0.0", right: "module:right:~2.0.0" },
        files: [{ path: "/pages/index.js", size: 12, hash: "a".repeat(64), resource: { type: "page", title: "/literal" } }]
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
    const rootUrl = moduleIndexHref("app", "1.0.0");
    const rootManifest = docs.get(rootUrl);
    const dependencyIndex = docs.get(moduleIndexHref("left", "1.2.0"));
    dependencyIndex.xshell = { services: { reports: { options: {
        left: { path: "literal:/reports/queue", src: "/pages/report.js" }
    } } } };
    rootManifest.xshell = { services: { reports: { options: {
        root: { path: "literal:/reports/queue", src: "/pages/report.js" }
    } } } };
    const applicationXShell = { services: { reports: { options: { host: { path: "/app/api/reports" } } } } };
    const { config, errors, calls, imported, handoff, frameworkResolutions } = await start(docs, { applicationXShell });
    assert.deepEqual(errors, []);
    assert.deepEqual(Object.keys(handoff), ["appBaseUrl", "environment", "params", "applicationXShell", "repositories", "rootOrder", "resolveVersion", "timings"]);
    assert.deepEqual(plain(handoff.rootOrder.map(generation => generation.name)), ["xshell", "shared", "left", "right", "app"]);
    for (const generation of handoff.rootOrder) {
        assert.deepEqual(Object.keys(generation), ["name", "version", "hash", "baseUrl", "repositoryPosition", "dependencies", "files"]);
        assert.deepEqual(Object.keys(generation.files.get("/index.json")), ["size", "hash"]);
    }
    assert.deepEqual(plain(config.app), {
        id: "app", label: "Orders", version: "1.0.0", copyright: "", icon: "", basePath: "/app", baseUrl: origin + "/app/",
        params: { mode: "host", theme: "dark" }, repositories: [{ id: repositoryUrl, url: repositoryUrl, tags: [] }],
        installedModules: [], requiredModules: ["shared", "left", "right"], safeMode: false, environment: "Development"
    });
    assert.equal(config.app.params, config.modules.app.params);
    assert.equal(config.modules.app.configUrl, rootUrl);
    assert.deepEqual(Object.entries(config.modules.app.dependencies), Object.entries(rootManifest.dependencies));
    assert.deepEqual(Object.entries(handoff.rootOrder.at(-1).dependencies), Object.entries(rootManifest.dependencies));
    assert.equal(calls.filter(url => url === repositoryUrl).length, 1);
    assert.deepEqual(frameworkResolutions, []);
    assert.deepEqual(Object.keys(config.modules), ["shared", "left", "right", "app"]);
    assert.equal(config.modules.left.version, "1.2.0");
    assert.equal(config.modules.right.version, "2.0.1");
    assert.equal(calls.filter(url => url.includes("/shared/")).length, 1);
    assert.equal(calls.includes("https://unused.test/index.jsonc"), false);
    assert.equal(config.xshell.assets.basePath, "/_assets");
    assert.equal(config.xshell.assets.path, assetPath("xshell", "0.9.0"));
    assert.equal(config.xshell.services.navigation.options.globalPrefix, "/global");
    assert.deepEqual(plain(config.xshell.services.reports.options), {
        left: { path: "/reports/queue", src: assetPath("left", "1.2.0") + "/pages/report.js" },
        root: { path: "/reports/queue", src: assetPath("app", "1.0.0") + "/pages/report.js" },
        host: { path: "/app/api/reports" }
    });
    assert.deepEqual(plain(config.modules.app.files), [
        { path: assetPath("app", "1.0.0") + "/pages/index.js", size: 12, hash: "a".repeat(64), resource: { type: "page", title: "/literal" } }
    ]);
    assert.ok(Object.isFrozen(config.modules.app.files[0].resource));
    assert.equal(imported, origin + "/app" + assetPath("xshell", "0.9.0") + "/xshell.js");
});

test("the host rejects catalog entries with an authored generation URL", async () => {
    const docs = application();
    docs.get(repositoryUrl).modules.xshell.versions[0].baseUrl = "https://packages.test/framework/";
    const result = await start(docs, { environment: "Production" });
    assert.match(result.errors[0]?.message, /Invalid file inventory/);
    assert.equal(result.worker.registration, undefined);
    assert.equal(result.delegated, undefined);
});

test("the host rejects invalid framework startup before admitting a Profile", async () => {
    for (const [options, expected] of [
        [{ bootstrapError: new TypeError("HTTP 404") }, /Cannot import the selected XShell Bootstrap.*bootstrap\/index.js/],
        [{ bootstrapError: new SyntaxError("Invalid module") }, /Cannot import the selected XShell Bootstrap/],
        [{ bootstrapVersion: 9 }, /Expected bootstrapVersion 10/],
        [{ missingStart: true }, /Incompatible XShell Bootstrap/]
    ]) {
        const failed = await start(application(), options);
        assert.match(failed.errors[0].message, expected);
        assert.equal(failed.phases.includes("profile"), false);
        assert.equal(failed.errorPage.tag, "main");
    }

    const unpublished = application();
    const framework = unpublished.get(repositoryUrl).modules.xshell.versions[0];
    framework.files = framework.files.filter(file => file.path !== "/bootstrap/index.js");
    const failed = await start(unpublished);
    assert.match(failed.errors[0].message, /does not advertise published Bootstrap/);
    assert.deepEqual(failed.phases, [repositoryUrl]);

    const withFrameworkDependency = application();
    withFrameworkDependency.get(repositoryUrl).modules.xshell.versions[0].dependencies.extra = "module:extra:latest";
    const rejected = await start(withFrameworkDependency);
    assert.match(rejected.errors[0].message, /framework must precede its application modules/);
    assert.deepEqual(rejected.phases, [repositoryUrl]);
});

test("an installed module cannot supply a missing framework dependency of the root", async () => {
    const docs = application();
    delete docs.get(repositoryUrl).modules.app.versions[0].dependencies.xshell;
    const failed = await start(docs, { storage: storeSelection({ modules: [], pending: ["module:addon:1.0.0"] }) });
    assert.match(failed.errors[0].message, /application root must select the XShell framework/);
    assert.deepEqual(failed.phases, [repositoryUrl]);
    assert.equal(failed.worker.reloads, 0);
});

test("both repository parsers enforce the same generation and published-artifact contract", () => {
    const hostSource = readFileSync(bootstrapPath, "utf8").replace("import.meta.url", "bootstrapUrl").replace(/main\(\);\s*$/, "return readGeneration;");
    const host = vm.compileFunction(hostSource, ["document"])({ querySelectorAll: () => [] });
    const framework = vm.compileFunction(frameworkScript + "\nreturn readGeneration;")();
    const version = "1.2.3-rc.2+build.7", hash = generationHash("app", version);
    for (const parse of [host, framework]) {
        const generation = { version: `${version}.${hash}`, dependencies: {},
            files: [fileEntry("/index.json", indexIntegrity), fileEntry("/module.zip", zipIntegrity), fileEntry("/assets/logo image.svg", zipIntegrity)] };
        assert.equal(parse("app", generation, repositoryUrl, 0).hash, hash);
        assert.equal(parse("app", { version: `${version}.dev`, dependencies: {}, files: [fileEntry("/index.json", null)] },
            repositoryUrl, 0).baseUrl, new URL(`app/${version}.dev/`, repositoryUrl).href);
        for (const invalid of ["../" + generation.version, generation.version + "/",
            generation.version + "?query", "https://cdn.test/" + generation.version, "01.2.3." + hash]) {
            assert.throws(() => parse("app", { ...generation, version: invalid }, repositoryUrl, 0), /Invalid generation version/);
        }
        for (const path of ["/module.zip/nested.txt", "/MODULE.ZIP", "/%2e/script.js", "//other.test/script.js", "/folder/../script.js",
            "/COM1.txt", "/index.json/script.js", "/BOOTSTRAP.Default.ZIP", "/bootstrap.default.zip/file"]) {
            assert.throws(() => parse("app", { ...generation, files: [...generation.files, fileEntry(path, zipIntegrity)] },
                repositoryUrl, 0), /Invalid published artifact path/);
        }
        assert.ok(parse("app", { ...generation, files: [...generation.files, fileEntry("/bootstrap.default.zip", zipIntegrity)] },
            repositoryUrl, 0).files.has("/bootstrap.default.zip"));
        assert.throws(() => parse("app", { version: `${version}.dev`, dependencies: {},
            files: [fileEntry("/index.json", null), fileEntry("/bootstrap.default.zip", null)] }, repositoryUrl, 0), /Development cannot advertise/);
        for (const name of ["manifest.json", "manifest.jsonc", "MANIFEST.JSON", "MANIFEST.JSONC"]) {
            for (const path of [`/${name}`, `/${name}/file.js`]) {
                assert.throws(() => parse("app", { ...generation, files: [...generation.files, fileEntry(path, zipIntegrity)] },
                    repositoryUrl, 0), /Incompatible legacy repository index.*Regenerate/);
            }
        }
        const nested = ["index.json", "index.jsonc", "manifest.json", "manifest.jsonc"].map(name => fileEntry(`/data/${name}`, zipIntegrity));
        assert.equal(parse("app", { ...generation, files: [...generation.files, ...nested] }, repositoryUrl, 0).files.size, 7);
        const missingZip = [fileEntry("/index.json", indexIntegrity)];
        assert.throws(() => parse("app", { ...generation, files: missingZip }, repositoryUrl, 0), /Invalid ZIP publication/);
        assert.throws(() => parse("app", { ...generation, files: [...missingZip, fileEntry("/module.zip", "sha256-AA==")] },
            repositoryUrl, 0), /Invalid published file size or SHA-256 hash/);
        assert.throws(() => parse("app", { version: `${version}.dev`, dependencies: {},
            files: [fileEntry("/index.json", null), fileEntry("/module.zip", null)] }, repositoryUrl, 0), /Invalid ZIP publication/);
        for (const extra of [
            generation.files[0], { ...generation.files[0], size: 20 },
            { ...generation.files[2], path: "/Assets/second.js" }
        ]) {
            assert.throws(() => parse("app", { ...generation, files: [...generation.files, extra] },
                repositoryUrl, 0), /Conflicting published artifact path/);
        }
        assert.throws(() => parse("app", { version: generation.version, dependencies: {}, published: {} },
            repositoryUrl, 0), /Invalid file inventory/);
        assert.throws(() => parse("app", { ...generation, url: "index.json" }, repositoryUrl, 0), /Invalid file inventory/);

        // Validate identical dependency syntax and ID agreement for both publication modes.
        for (const publication of [generation, { version: `${version}.dev`, files: [fileEntry("/index.json", null)] }]) {
            for (const [id, reference, outcome] of dependencyRequirements) {
                const dependencies = { first: "module:first:latest", [id]: reference };
                const read = () => parse("app", { ...publication, dependencies }, repositoryUrl, 0);
                if (outcome === "valid") {
                    assert.deepEqual(Object.entries(read().dependencies), Object.entries(dependencies));
                } else {
                    assert.throws(read, error => error.message.includes(`dependency '${id}' of app@${version}`) &&
                        error.message.includes(JSON.stringify(reference)), JSON.stringify(dependencies));
                }
            }
        }
    }
});

test("framework Bootstrap checks advertised paths and inventory digests before worker registration", async () => {
    for (const issue of ["declaration", "inventory", "catalog"]) {
        const docs = application();
        const moduleIndex = docs.get(moduleIndexHref("xshell", "0.9.0"));
        const generation = docs.get(repositoryUrl).modules.xshell.versions[0];
        if (issue === "declaration") delete moduleIndex.package;
        else if (issue === "inventory") moduleIndex.files.find(file => file.path === "/bootstrap/index.js").hash = generationHash("test", "1.0.0");
        else generation.files.push(fileEntry("/more.js", zipIntegrity));
        const result = await start(docs);
        assert.match(result.errors[0]?.message, /Published artifact.*(?:module index declaration|inventory metadata)/);
        assert.equal(result.worker.registration, undefined);
    }
});

test("named Bootstrap archives agree with the selected catalog and stay outside effective configuration", async () => {
    for (const issue of ["valid", "missing", "extra", "metadata", "alias", "root override", "development"]) {
        const development = issue === "development";
        const docs = application(development ? { hash: "dev" } : {});
        const descriptor = docs.get(moduleIndexHref("app", "1.0.0", repositoryUrl, development ? "dev" : undefined));
        const entry = docs.get(repositoryUrl).modules.app.versions[0];
        const catalogFile = fileEntry("/bootstrap.default.zip", zipIntegrity);
        const definition = { repositories: ["../../repo/index.json"], basePath: "/apps/demo", params: { keep: "JSON" } };
        descriptor.package = { bootstraps: { default: definition } };
        if (issue === "root override") definition.root = "module:other:latest";
        if (!development) {
            if (issue !== "missing") entry.files.push(catalogFile);
            if (issue === "extra") entry.files.push(fileEntry("/bootstrap.extra.zip", zipIntegrity));
            descriptor.files.push({ ...catalogFile, size: catalogFile.size + Number(issue === "metadata") });
            if (issue === "alias") descriptor.files.push({ ...catalogFile, path: "/Bootstrap.Default.ZIP" });
        }
        const result = await start(docs, development ? { environment: "Development" } : {});
        if (issue === "valid" || development) {
            assert.deepEqual(result.errors, [], issue);
            assert.equal(result.config.modules.app.package, undefined);
            assert.equal(result.config.app.params?.keep, undefined);
            assert.ok(!result.calls.some(url => url.endsWith("/bootstrap.default.zip")));
        } else {
            assert.match(result.errors[0]?.message, /Published artifact|Unexpected Bootstrap archive|Invalid Bootstrap configuration/, issue);
            assert.equal(result.worker.registration, undefined);
        }
    }
});

test("framework Bootstrap validates named package mounts and catalog references", async () => {
    const cases = [
        ...repositoryReferences.invalid.map(reference => [{ repositories: [reference] }, false]),
        ...repositoryReferences.invalidMounts.map(basePath => [{ basePath, repositories: ["index.json"] }, false]),
        ...repositoryReferences.validMounts.map(basePath => [{ basePath, repositories: repositoryReferences.valid }, true])
    ];
    for (const [definition, valid] of cases) {
        const docs = application();
        const descriptor = docs.get(moduleIndexHref("app", "1.0.0"));
        descriptor.package = { bootstraps: { default: definition } };
        if (valid) {
            const file = fileEntry("/bootstrap.default.zip", zipIntegrity);
            descriptor.files.push({ ...file });
            docs.get(repositoryUrl).modules.app.versions[0].files.push(file);
        }
        const result = await start(docs);
        if (valid) assert.deepEqual(result.errors, []);
        else {
            assert.match(result.errors[0]?.message, /Invalid Bootstrap configuration 'default'/, JSON.stringify(definition));
            assert.equal(result.worker.registration, undefined);
        }
    }
});

test("active ZIP inspection remains pinned to the original catalog selection", async () => {
    for (const id of ["app", "xshell"]) {
        const docs = application();
        const version = id === "xshell" ? "0.9.0" : "1.0.0";
        const selected = docs.get(repositoryUrl).modules[id].versions.find(entry => entry.version.startsWith(version + "."));
        const zip = selected.files.find(file => file.path === "/module.zip");
        zip.hash = rawHash(indexIntegrity);
        zip.size = 1234;
        const { config, errors, moduleSelection, worker, calls } = await start(docs);
        assert.deepEqual(errors, []);
        const effective = id === "xshell" ? config.xshell : config.modules.app;
        assert.deepEqual(Object.keys(effective.assets), id === "xshell" ? ["basePath", "path"] : ["path"]);
        const assets = moduleSelection.getActiveModuleAssets(id);
        assert.deepEqual(plain(assets), { url: new URL("module.zip", moduleIndexHref(id, version)).href, hash: rawHash(indexIntegrity), size: 1234 });
        assert.ok(Object.isFrozen(assets));
        assert.equal(moduleSelection.getActiveModuleAssets("inactive"), null);
        assert.equal(worker.message.payload.rules.find(rule => rule.dst === assets.url).hash, assets.hash);
        const requests = calls.length;
        zip.size = 9999;
        assert.equal(moduleSelection.getActiveModuleAssets(id).size, 1234);
        assert.equal(calls.length, requests);
        const moduleIndex = docs.get(moduleIndexHref(id, version));
        (moduleIndex.assets ??= {}).size = 456;
        const authoredSize = await start(docs);
        assert.match(authoredSize.errors[0]?.message, /Module index must not define assets/);
        delete moduleIndex.assets;
        (moduleIndex.package ??= { publish: [] }).publish.push("/module.zip");
        const rejected = await start(docs);
        assert.match(rejected.errors[0]?.message, /Published artifacts do not match the module index declaration/);
        assert.equal(rejected.worker.registration, undefined);
    }
});

test("framework Bootstrap rejects inaccurate module index and published resource sizes", async () => {
    const docs = application();
    for (const id of ["app", "xshell"]) {
        const version = id === "xshell" ? "0.9.0" : "1.0.0";
        docs.get(repositoryUrl).modules[id].versions.find(entry => entry.version.startsWith(version + ".")).files[0].size = indexBytes(docs.get(moduleIndexHref(id, version))).byteLength;
    }
    const framework = docs.get(repositoryUrl).modules.xshell.versions[0];
    framework.files[0].size++;
    const badIndex = await start(docs, { preserveIndexSize: true });
    assert.match(badIndex.errors[0]?.message, /Module index size does not match the repository index/);
    framework.files[0].size--;
    framework.files.find(file => file.path === "/bootstrap/index.js").size++;
    const badResource = await start(docs, { preserveIndexSize: true });
    assert.match(badResource.errors[0]?.message, /does not match canonical inventory metadata/);
    assert.equal(badResource.worker.registration, undefined);
});

test("the framework Bootstrap has only the final runtime import", async () => {
    const source = readFileSync(frameworkPath, "utf8");
    assert.doesNotMatch(source, /^\s*import\b(?!\s*\()/m);
    assert.doesNotMatch(source, /^\s*export\s+(?:\*[^\n]*|\{[^}]*\})\s+from\b/m);
    assert.deepEqual(source.match(/\bimport\s*\([^)]*\)/g), ["import(xshellUrl)"]);
    assert.equal((await import(frameworkPath.href)).bootstrapVersion, 10);
});

test("the pinned worker is verified before registration, with Development omitting the digest", async () => {
    const docs = application();
    const frameworkUrl = moduleIndexHref("xshell", "0.9.0");
    const url = new URL("bootstrap/sw.js", frameworkUrl).href;
    const entry = docs.get(repositoryUrl).modules.xshell.versions[0];
    const metadata = entry.files.find(file => file.path === "/bootstrap/sw.js");
    const loaded = await start(docs);
    assert.deepEqual(loaded.errors, []);
    assert.deepEqual(plain(loaded.requests.find(request => request.url === url).options), {
        redirect: "error", cache: "no-cache", integrity: "sha256-" + Buffer.from(metadata.hash, "hex").toString("base64")
    });

    for (const [workerResponse, diagnostic] of [
        [() => Promise.reject(new TypeError("Integrity check failed")), /Cannot verify.*Integrity check failed/],
        [() => Promise.reject(new TypeError("Redirect mode is set to error")), /Cannot verify.*Redirect/],
        [() => new Response(null, { status: 404 }), /Cannot verify.*HTTP 404/],
        [() => new Response(null, { status: 503 }), /Cannot verify.*HTTP 503/],
        [() => new Response("short"), /Size does not match/]
    ]) {
        const rejected = await start(docs, { workerResponse });
        assert.match(rejected.errors[0]?.message, diagnostic);
        assert.equal(rejected.worker.registration, undefined);
        assert.equal(rejected.imported, undefined);
    }

    const selection = framework();
    selection.hash = "dev";
    const development = application({}, { xshell: { "0.9.0": selection } });
    const mutable = await start(development);
    assert.deepEqual(mutable.errors, []);
    const registration = new URL(mutable.worker.registration[0]);
    assert.equal(registration.searchParams.get("hash"), null);
    assert.match(registration.searchParams.get("src"), /0\.9\.0\.dev\/bootstrap\/sw\.js$/);
    assert.deepEqual(plain(mutable.requests.find(request => request.url === registration.searchParams.get("src")).options),
        { redirect: "error", cache: "no-cache" });

    // Remove the declaration consistently so Bootstrap itself must enforce worker publication.
    entry.files = entry.files.filter(file => file !== metadata);
    docs.get(frameworkUrl).package.publish = ["/bootstrap/index.js"];
    const missing = await start(docs);
    assert.match(missing.errors[0]?.message, /does not advertise the published Service Worker/);
    assert.equal(missing.worker.registration, undefined);
});

test("the installed registration determines worker identity and an in-flight replacement remains queued", async () => {
    const docs = application();
    const first = await start(docs);
    const [scriptURL, { scope }] = first.worker.registration;
    const matching = await start(docs, { controller: scriptURL });
    assert.deepEqual(matching.errors, []);
    assert.equal(matching.worker.registration, undefined);
    assert.equal(matching.worker.message.mappingVersion, 2);

    const previous = origin + "/app/sw.js";
    const selection = { modules: [], pending: [] };
    const storage = storeSelection(selection);
    const waiting = await start(docs, { storage, controller: previous, existingRegistration: { scope, waiting: { scriptURL } } });
    assert.match(waiting.errors[0]?.message, /Service Worker update is required/);
    assert.equal(waiting.worker.registration, undefined);
    assert.equal(waiting.worker.message, undefined);
    assert.equal(waiting.worker.reloads, 0);
    assert.deepEqual(JSON.parse(storage.get(selectionKey)), selection);

    const changed = await start(docs, { controller: previous, existingRegistration: { scope, active: { scriptURL: previous } } });
    assert.deepEqual(changed.worker.registration, first.worker.registration);
    assert.match(changed.errors[0]?.message, /Service Worker update is required/);
    assert.equal(changed.imported, undefined);

    const failed = await start(docs, { storage, controller: previous, registrationFailure: new TypeError("Script evaluation failed") });
    assert.match(failed.errors[0]?.message, /Cannot install the selected XShell Service Worker: Script evaluation failed/);
    assert.equal(failed.worker.reloads, 0);
    assert.deepEqual(JSON.parse(storage.get(selectionKey)), selection);
});

test("startup checks an idle Development worker for updates and keeps the compatible controller on failure", async () => {
    const selected = framework();
    selected.hash = "dev";
    const docs = application({}, { xshell: { "0.9.0": selected } });
    const first = await start(docs);
    const [scriptURL, { scope }] = first.worker.registration;
    assert.equal(first.worker.updates, undefined);

    for (const updateFailure of [undefined, new TypeError("Unavailable repository")]) {
        const result = await start(docs, { controller: scriptURL, updateFailure });
        assert.deepEqual(result.errors, []);
        assert.equal(result.worker.updates, 1);
        assert.equal(result.worker.registration, undefined);
        assert.equal(result.worker.message.mappingVersion, 2);
        if (updateFailure) assert.match(result.warnings[0], /Development Service Worker update check failed/);
    }
    for (const phase of ["installing", "waiting"]) {
        const pending = { scriptURL, state: phase === "installing" ? "installing" : "installed" };
        const result = await start(docs, { controller: scriptURL, existingRegistration: { scope, [phase]: pending } });
        assert.deepEqual(result.errors, []);
        assert.equal(result.worker.registration, undefined);
        assert.equal(result.worker.updates, undefined);
    }
    const relocated = new URL(scriptURL);
    relocated.searchParams.set("src", relocated.searchParams.get("src").replace("0.9.0.dev", "0.8.0.dev"));
    const different = await start(docs, { controller: relocated.href });
    assert.match(different.errors[0]?.message, /Service Worker update is required/);
    assert.deepEqual(different.worker.registration, first.worker.registration);
    assert.equal(different.worker.updates, undefined);
});

test("an immutable worker can serve a new generation only with a canonical authorized registration and matching digest", async () => {
    const docs = application();
    const archive = "https://archive.test/packages/index.json";
    docs.set(archive, { type: "repository", modules: {} });
    const first = await start(docs);
    const [scriptURL, { scope }] = first.worker.registration;
    const previous = new URL(scriptURL);
    const artifact = `xshell/0.8.0.${generationHash("xshell", "0.8.0")}/bootstrap/sw.js`;
    previous.searchParams.set("src", new URL(artifact, archive).href);
    const options = { repositories: [repositoryUrl, archive], controller: previous.href };
    const reused = await start(docs, options);
    assert.deepEqual(reused.errors, []);
    assert.equal(reused.worker.registration, undefined);
    assert.equal(reused.worker.updates, undefined);
    assert.equal(reused.worker.message.mappingVersion, 2);
    assert.ok(reused.requests.some(({url, options}) => url === new URL(scriptURL).searchParams.get("src") && options.integrity));

    const src = previous.searchParams.get("src");
    const changeSource = source => {
        const candidate = new URL(previous);
        candidate.searchParams.set("src", source);
        return candidate.href;
    };
    for (const overrides of [
        { repositories: [repositoryUrl] },
        { controller: previous.href.replace("/app/sw.js", "/other/sw.js") },
        { controller: previous.href + "&hash=" + previous.searchParams.get("hash") },
        { controller: previous.href + "&extra=1" },
        { controller: previous.href + "#" },
        { controller: previous.href.slice(0, -64) + "f".repeat(64) },
        { controller: changeSource(src.replace("https:", "http:")) },
        { controller: changeSource(src.replace("archive.test", "archive.test.evil.test")) },
        { controller: changeSource(src.replace("/packages/", "/packages-copy/")) },
        { controller: changeSource(src.replace("/packages/", "/packages/%2e/")) },
        { controller: changeSource(src.replace("0.8.0", "00.8.0")) },
        { controller: changeSource(src.replace(generationHash("xshell", "0.8.0"), "dev")) },
        { existingRegistration: { scope: origin + "/", active: { scriptURL: previous.href } } },
        { existingRegistration: { scope, active: { scriptURL: previous.href, state: "activated" } }, separateController: true }
    ]) {
        const result = await start(docs, { ...options, ...overrides });
        assert.match(result.errors[0]?.message, /Service Worker update is required/);
        assert.equal(result.worker.message, undefined);
        assert.equal(result.imported, undefined);
    }

    const selection = { modules: [], pending: [] };
    const storage = storeSelection(selection);
    const incompatible = await start(docs, { ...options, storage, reply: { type: "registered", mappingVersion: 1 } });
    assert.match(incompatible.errors[0]?.message, /incompatible mapping protocol/);
    assert.equal(incompatible.imported, undefined);
    assert.equal(incompatible.worker.reloads, 0);
    assert.deepEqual(JSON.parse(storage.get(selectionKey)), selection);
});

const standardEngines = {renderEngine: "x", stateEngine: "proxy"};
const standardDefaults = {component: standardEngines, page: standardEngines};
const moduleMetadata = {label: "Test module", copyright: "", icon: ""};

function validateEffectiveConfig(config) {
    // Use the runtime validator and the same schema graph as the schema loader.
    return new JsonValidator().validate(config, ConfigSchema, {
        "./module.schema.json": ModuleSchema,
        "./contract.schema.json": ContractSchema
    });
}

test("bootstrap hands off an application without x, Dialog, Search, Shortcuts, Temp, or Timer", async () => {
    // Load the authored framework index through startup without selecting the UI module.
    const docs = application(moduleMetadata);
    const { config, errors, imported } = await start(docs);

    assert.deepEqual(errors, []);
    assert.ok(imported);
    assert.deepEqual(Object.keys(config.modules), ["app"]);
    for (const service of ["dialog", "search", "shortcuts", "temp", "timer"]) {
        assert.equal(Object.hasOwn(config.xshell.services, service), false);
        assert.equal(Object.hasOwn(config.xshell.resolver.contract, service), false);
    }
    for (const service of ["commands", "events"]) assert.ok(config.xshell.services[service]);
    assert.equal(config.xshell.ui.layouts.dialog, null);
    for (const resource of ["contracts/dialog.json", "services/dialog.js", "contracts/search.json", "services/search.js", "contracts/shortcuts.json", "services/shortcuts",
        "contracts/temp.json", "services/temp.js", "providers/temp-http.js", "contracts/timer.json", "services/timer.js"]) {
        assert.equal(existsSync(new URL("xshell/" + resource, resources)), false);
    }
    const validation = validateEffectiveConfig(plain(config));
    assert.equal(validation.valid, true, JSON.stringify(validation.errors));
});

test("the browser runtime initializes without optional services and diagnoses a Temp provider contribution without its registration", chromiumOnly, async () => {
    // Give the minimal application its own home Page, layout, and Command.
    const commandSource = `export default {
        contract: {execute: {parameters: [{name: "value", type: "integer", required: true}]}},
        controller({events}) { return {execute(value) { return typeof events.on === "function" ? value + 1 : null; }}; }
    };`;
    const commandPath = "/commands/increment.js";
    const commandFile = {path: commandPath, size: Buffer.byteLength(commandSource), hash: createHash("sha256").update(commandSource).digest("hex")};
    const docs = application({ ...moduleMetadata, files: [commandFile], xshell: {
        services: {
            areas: { options: { definitions: { main: { menus: { navigation: "home" } } } } },
            menus: { options: { definitions: { home: { scope: "area", items: [{ label: "Home", href: "/pages/home.js" }] } } } }
        },
        ui: { layouts: { main: "app-layout-main" } }
    } });
    const frameworkIndex = docs.get(moduleIndexHref("xshell", "0.9.0"));
    for (const directory of ["contracts", "schemas"]) {
        const files = readdirSync(new URL("xshell/" + directory + "/", resources)).filter(name => name.endsWith(".json"));
        frameworkIndex.files.push(...files.map(name => inventoryFile("xshell", `/${directory}/${name}`)));
    }
    const { config, errors } = await start(docs);
    assert.deepEqual(errors, []);

    await runInChromium(async () => {
        const config = await (await fetch("/app/fixture.json")).json();
        config.app.baseUrl = location.origin + "/app/";
        history.replaceState(null, "", "/app/");
        const { default: XShell } = await import("/app" + config.xshell.assets.path + "/xshell.js");
        const shell = new XShell();
        await shell.init(config);
        if (shell._services.has("dialog") || shell._contracts.getContractById("dialog")) throw new Error("Dialog is available without x");
        for (const id of ["identities", "vault", "authenticatedFetch", "accounts", "authFetch"]) {
            if (shell._services.has(id)) throw new Error("Unexpected Service without x-accounts: " + id);
        }
        if (!shell._contracts.getContractById("auth-fetch")) throw new Error("The Core Auth Fetch contract is missing");
        if (shell._services.has("search") || shell._contracts.getContractById("search")) throw new Error("Search is available without x");
        if (shell._services.has("shortcuts") || shell._contracts.getContractById("shortcuts")) throw new Error("Shortcuts is available without x");
        if (shell._services.has("temp") || shell._contracts.getContractById("temp")) throw new Error("Temp is available without x-temp");
        if (shell._services.has("timer") || shell._contracts.getContractById("timer")) throw new Error("Timer is available without x");

        // Discover and run a Command that uses Core Events through its own scope.
        if (!shell._services.has("events") || !shell._contracts.getContractById("events")) throw new Error("Core Events is missing");
        const commands = shell._services.resolve("commands");
        if (commands.getInfo("increment")?.moduleId !== "app") throw new Error("Command discovery failed without x");
        const task = await commands.run({id: "increment", args: {value: 41}});
        if (await task.getResult() !== 42) throw new Error("Command execution failed without x");

        // A server can publish a provider fragment even when the browser app omitted x-temp.
        config.xshell.services.temp = { options: { providers: {
            default: { implementation: "esm:x-temp:/providers/temp-http.js", options: { url: "/api/temp" } }
        } } };
        try {
            await new XShell().init(config);
        } catch (error) {
            if (/Invalid config at '#\/xshell\/services\/temp': A complete service registration is required\. Select the module.*(?:contract|implementation|lifetime)/.test(error.message)) return;
            throw error;
        }
        throw new Error("The runtime accepted a provider fragment without its owning service registration");
    }, [""], { realTime: true, handleRequest(request, response) {
        const path = new URL(request.url, origin).pathname;
        if (path === "/app/fixture.json") {
            response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(config));
            return true;
        }
        const frameworkPath = "/app" + config.xshell.assets.path + "/";
        if (path.startsWith(frameworkPath)) {
            const src = "/resources/xshell/" + path.slice(frameworkPath.length);
            response.writeHead(302, { Location: src }).end();
            return true;
        }
        const appPath = "/app" + config.modules.app.assets.path;
        const files = {
            [appPath + "/pages/home.js"]: 'export default { label: "Home" };',
            [appPath + "/layouts/app-layout-main.js"]: "export default class extends HTMLElement {};",
            [appPath + commandPath]: commandSource
        };
        if (!Object.hasOwn(files, path)) return false;
        response.writeHead(200, { "Content-Type": "text/javascript" }).end(files[path]);
        return true;
    } });
});

test("the Cookbook selects x-temp and bootstrap resolves its service, contract, and providers in both generation types", async () => {
    const dependency = readModuleIndex("x-demo").dependencies["x-temp"];
    assert.equal(dependency, "module:x-temp:latest");
    assert.equal(Object.hasOwn(readModuleIndex("x").dependencies ?? {}, "x-temp"), false);
    const providerPath = "/providers/temp-http.js";
    const implementation = "esm:x-temp:" + providerPath;
    for (const environment of ["Development", "Production"]) {
        const moduleIndex = readModuleIndex("x-temp");
        const { version, dependencies } = moduleIndex;
        const hash = environment === "Development" ? "dev" : generationHash("x-temp", version);
        moduleIndex.files = ["/contracts/temp.json", "/services/temp.js", providerPath].map(path => inventoryFile("x-temp", path));
        moduleIndex.xshell.services.temp.options.providers.relative = {
            implementation: providerPath, options: { url: "literal:/api/temp-relative" }
        };
        const docs = application({...moduleMetadata, dependencies: {"x-temp": dependency}}, {
            "x-temp": {[version]: {moduleIndex, dependencies, hash}}
        });
        const deploymentProvider = {implementation, options: {url: "/api/temp"}};
        const {config, errors} = await start(docs, {environment, applicationXShell: {
            services: {temp: {options: {providers: {default: deploymentProvider}}}}
        }});
        assert.deepEqual(errors, []);
        const validation = validateEffectiveConfig(config);
        assert.equal(validation.valid, true, JSON.stringify(validation.errors));

        const modulePath = assetPath("x-temp", version, hash);
        const registration = config.xshell.services.temp;
        assert.deepEqual(plain(registration), {
            contract: "temp", implementation: modulePath + "/services/temp.js", lifetime: "singleton",
            options: {default: "default", providers: {
                relative: {implementation: modulePath + providerPath, options: {url: "/api/temp-relative"}},
                default: deploymentProvider
            }}
        });
        const resolver = new Resolver({config});
        for (const [resource, path] of [
            ["contract:temp", "/contracts/temp.json"], ["esm:" + registration.implementation, "/services/temp.js"],
            [implementation, providerPath], ["esm:" + registration.options.providers.relative.implementation, providerPath]
        ]) {
            const resolved = resolver.resolve(resource);
            assert.equal(resolved.definition.moduleId, "x-temp");
            assert.equal(resolved.url, origin + "/app" + modulePath + path);
            assert.ok(config.modules["x-temp"].files.some(file => file.path === resolved.path));
        }
    }
});

test("bootstrap resolves Dialog from the selected x inventory in Development and Production", async t => {
    const defaults = Object.fromEntries(["confirm", "message", "prompt", "picker"].map(name => [name, `/pages/dialog-${name}.js`]));
    const definition = {contract: "dialog", implementation: "/services/dialog.js", lifetime: "singleton", options: defaults};
    const contractPath = "/contracts/dialog.json";
    for (const environment of ["Development", "Production"]) {
        await t.test(environment, async () => {
            // Select the real registration and measure each canonical Dialog resource.
            const moduleIndex = readModuleIndex("x");
            assert.deepEqual(moduleIndex.xshell.services.dialog, definition);
            const {version} = moduleIndex;
            const hash = environment === "Development" ? "dev" : generationHash("x", version);
            moduleIndex.files = [contractPath, definition.implementation, ...Object.values(defaults)].map(path => inventoryFile("x", path));
            const root = {...moduleMetadata, dependencies: {x: "module:x:latest"}};
            const modules = {x: {[version]: {moduleIndex, hash}}};
            const {config, errors} = await start(application(root, modules), {environment});
            assert.deepEqual(errors, []);

            const modulePath = assetPath("x", version, hash);
            const registration = config.xshell.services.dialog;
            assert.deepEqual(plain(registration), {
                ...definition, implementation: modulePath + definition.implementation,
                options: Object.fromEntries(Object.entries(defaults).map(([name, path]) => [name, modulePath + path]))
            });
            const resolver = new Resolver({config});
            for (const [resource, path] of [["contract:dialog", contractPath], ["esm:" + registration.implementation, definition.implementation]]) {
                const resolved = resolver.resolve(resource);
                assert.equal(resolved.definition.moduleId, "x");
                assert.equal(resolved.url, origin + "/app" + modulePath + path);
                assert.ok(config.modules.x.files.some(file => file.path === resolved.path));
            }

            // A later module can override one Page without taking ownership of the service.
            const contribution = {services: {dialog: {options: {prompt: "/pages/custom-prompt.js"}}}};
            const overridden = await start(application({...root, xshell: contribution}, modules), {environment});
            assert.deepEqual(overridden.errors, []);
            assert.deepEqual(plain(overridden.config.xshell.services.dialog), {
                ...plain(registration),
                options: {...registration.options, prompt: overridden.config.modules.app.assets.path + "/pages/custom-prompt.js"}
            });
        });
    }
});

test("bootstrap resolves Shortcuts from the selected x inventory in Development and Production", async t => {
    const definition = {contract: "shortcuts", implementation: "/services/shortcuts.js", lifetime: "singleton"};
    const contractPath = "/contracts/shortcuts.json";
    assert.equal(Object.hasOwn(readModuleIndex("xshell").services, "shortcuts"), false);
    for (const environment of ["Development", "Production"]) {
        await t.test(environment, async () => {
            // Select the authored x index with a generated inventory for this generation.
            const moduleIndex = readModuleIndex("x");
            assert.deepEqual(moduleIndex.xshell.services.shortcuts, definition);
            const {version, dependencies} = moduleIndex;
            const hash = environment === "Development" ? "dev" : generationHash("x", version);
            moduleIndex.files = [contractPath, definition.implementation].map(path => inventoryFile("x", path));
            const docs = application({...moduleMetadata, dependencies: {x: "module:x:latest"}}, {
                x: {[version]: {moduleIndex, dependencies, hash}}
            });
            const {config, errors} = await start(docs, {environment});
            assert.deepEqual(errors, []);

            const modulePath = assetPath("x", version, hash);
            const registration = config.xshell.services.shortcuts;
            assert.deepEqual(plain(registration), {...definition, implementation: modulePath + definition.implementation});
            const resolver = new Resolver({config});
            for (const [resource, path] of [["contract:shortcuts", contractPath], ["esm:" + registration.implementation, definition.implementation]]) {
                const resolved = resolver.resolve(resource);
                assert.equal(resolved.definition.moduleId, "x");
                assert.equal(resolved.url, origin + "/app" + modulePath + path);
                assert.ok(config.modules.x.files.some(file => file.path === resolved.path));
            }
        });
    }
});

test("bootstrap resolves Timer from the selected x inventory in Development and Production", async t => {
    const definition = {contract: "timer", implementation: "/services/timer.js", lifetime: "transient"};
    const contractPath = "/contracts/timer.json";
    for (const environment of ["Development", "Production"]) {
        await t.test(environment, async () => {
            // Select the authored registration and inventory both canonical Timer resources.
            const moduleIndex = readModuleIndex("x");
            assert.deepEqual(moduleIndex.xshell.services.timer, definition);
            const {version, dependencies} = moduleIndex;
            const hash = environment === "Development" ? "dev" : generationHash("x", version);
            moduleIndex.files = [contractPath, definition.implementation].map(path => inventoryFile("x", path));
            const docs = application({...moduleMetadata, dependencies: {x: "module:x:latest"}}, {
                x: {[version]: {moduleIndex, dependencies, hash}}
            });
            const {config, errors} = await start(docs, {environment});
            assert.deepEqual(errors, []);

            const modulePath = assetPath("x", version, hash);
            const registration = config.xshell.services.timer;
            assert.deepEqual(plain(registration), {...definition, implementation: modulePath + definition.implementation});
            const resolver = new Resolver({config});
            for (const [resource, path] of [["contract:timer", contractPath], ["esm:" + registration.implementation, definition.implementation]]) {
                const resolved = resolver.resolve(resource);
                assert.equal(resolved.definition.moduleId, "x");
                assert.equal(resolved.url, origin + "/app" + modulePath + path);
                assert.ok(config.modules.x.files.some(file => file.path === resolved.path));
            }
        });
    }
});

test("bootstrap composes the x Search registration and discovers its contract and providers", async () => {
    // Select the real UI and provider module indexes and inventory the relocated Search resources.
    const modules = Object.fromEntries(["x", "x-accounts", "x-filesystem", "x-store"].map(id => {
        const moduleIndex = readModuleIndex(id);
        const hash = generationHash(id, moduleIndex.version);
        return [id, { [moduleIndex.version]: { moduleIndex, hash, dependencies: moduleIndex.dependencies } }];
    }));
    const x = Object.values(modules.x)[0].moduleIndex;
    const providers = ["areas", "modules", "commands", "queries", "shortcuts", "filesystems", "stores"];
    const { options, ...registration } = x.xshell.services.search;
    assert.deepEqual(registration, { contract: "search", implementation: "/services/search.js", lifetime: "singleton" });
    assert.deepEqual(Object.keys(options.providers), providers.slice(0, 5));
    x.files = ["/contracts/search.json", registration.implementation].map(path => inventoryFile("x", path));
    const docs = application({ ...moduleMetadata, dependencies: {
        "x-filesystem": "module:x-filesystem:latest", "x-store": "module:x-store:latest"
    } }, modules);
    const { config, errors } = await start(docs);
    assert.deepEqual(errors, []);
    const validation = validateEffectiveConfig(plain(config));
    assert.equal(validation.valid, true, JSON.stringify(validation.errors));

    // Verify provider order and each contribution's module-relative implementation.
    const searchDefinition = config.xshell.services.search;
    assert.deepEqual(Object.keys(searchDefinition.options.providers), providers);
    for (const [moduleId, module] of Object.entries(modules)) {
        const contributed = Object.values(module)[0].moduleIndex.xshell.services.search;
        if (!contributed) continue;
        if (moduleId !== "x") assert.deepEqual(Object.keys(contributed), ["options"]);
        for (const [id, provider] of Object.entries(contributed.options.providers)) {
            assert.deepEqual(plain(searchDefinition.options.providers[id]), {
                ...provider, implementation: config.modules[moduleId].assets.path + provider.implementation
            });
        }
    }

    // Use real contract discovery and service registration with a loader backed by the local files.
    const resolver = new Resolver({ config });
    const contract = resolver.resolve("contract:search");
    const implementation = resolver.resolve("esm:" + searchDefinition.implementation);
    const path = config.modules.x.assets.path;
    assert.equal(contract.path, path + "/contracts/search.json");
    assert.equal(contract.definition.moduleId, "x");
    assert.equal(implementation.path, path + "/services/search.js");
    assert.equal(implementation.definition.moduleId, "x");
    const loader = { async load(resource) {
        if (resource === "schema:service") return { ...ServiceSchema, $defs: { ...ServiceSchema.$defs, [ContractSchema.$id]: ContractSchema } };
        const { path: resolvedPath } = resolver.resolve(resource);
        const local = new URL("x" + resolvedPath.slice(path.length), resources);
        return resource.startsWith("contract:") ? JSON.parse(readFileSync(local, "utf8")) : (await import(local)).default;
    } };
    const contracts = new Contracts({ config, loader }, { xshellAssetsPath: config.xshell.assets.path, xshellFiles: config.xshell.files });
    await contracts.init();
    assert.deepEqual(contracts.registry.map(item => [item.id, item.moduleId]), [["search", "x"]]);
    assert.deepEqual(Object.keys(contracts.getContractById("search").methods), ["listProviders", "query"]);
    const serviceConfig = { ...config, xshell: { ...config.xshell, services: { search: searchDefinition } } };
    const services = new Services({ config: serviceConfig, loader, contracts, resolver });
    services.register("loader", loader);
    services.register("logger", { debug() {}, trace() {} });
    await services.init();
    const search = services.resolve("search");
    assert.strictEqual(services.resolve("search"), search);
    assert.equal(services.registry.filter(item => item.id === "search").length, 1);
    assert.deepEqual(search.listProviders().map(provider => provider.id), providers);
    assert.deepEqual(await search.query(""), { results: [], errors: [] });
});

test("bootstrap skips package metadata before normalization and composition", async () => {
    const addon = entry("addon", "1.0.0", {...moduleMetadata, package: {publish: ["/nested/addon.js"]}});
    const docs = application({...moduleMetadata, package: {publish: ["/app.js"]}, dependencies: {addon: "module:addon:latest"}},
        {addon: {"1.0.0": addon}});
    const moduleIndex = docs.get(moduleIndexHref("xshell", "0.9.0"));

    const root = docs.get(moduleIndexHref("app", "1.0.0"));
    root.xshell = {services: {logger: {options: {package: "literal:/ordinary-service-option"}}}};
    const before = structuredClone(docs);

    for (const environment of ["Development", "Production"]) {
        const {config, errors} = await start(docs, {environment});
        assert.deepEqual(errors, []);
        assert.equal(config.xshell.package, undefined);
        assert.equal(config.modules.app.package, undefined);
        assert.equal(config.modules.addon.package, undefined);
        assert.equal(config.xshell.services.logger.options.package, "/ordinary-service-option");
        const result = validateEffectiveConfig(config);
        assert.equal(result.valid, true, JSON.stringify(result.errors));
    }
    assert.deepEqual(docs, before);
});

test("bootstrap completes optional Module defaults independently in Development and Production", async t => {
    const full = {component: {renderEngine: "none", stateEngine: "custom"}, page: {renderEngine: "x-client", stateEngine: "custom"}};
    const cases = {
        empty: [{}, standardDefaults],
        component: [{component: {renderEngine: "none", stateEngine: "proxy"}}, {
            component: {renderEngine: "none", stateEngine: "proxy"}, page: standardEngines
        }],
        page: [{page: {renderEngine: "x", stateEngine: "custom"}}, {
            component: standardEngines, page: {renderEngine: "x", stateEngine: "custom"}
        }],
        partial: [{component: {renderEngine: "none"}, page: {stateEngine: "custom"}}, {
            component: {renderEngine: "none", stateEngine: "proxy"}, page: {renderEngine: "x", stateEngine: "custom"}
        }],
        full: [full, full]
    };
    const dependencies = Object.fromEntries(Object.keys(cases).map(id => [id, `module:${id}:latest`]));
    const modules = Object.fromEntries(Object.entries(cases).map(([id, [defaults]]) => [
        id, {"1.0.0": entry(id, "1.0.0", {...moduleMetadata, defaults})}
    ]));
    const docs = application({...moduleMetadata, dependencies}, modules);
    docs.get(moduleIndexHref("xshell", "0.9.0")).files = docs.get(moduleIndexHref("xshell", "0.9.0")).files.filter(file => file.path.startsWith("/bootstrap/"));

    for (const environment of ["Development", "Production"]) {
        await t.test(environment, async () => {
            const {config, errors} = await start(docs, {environment});
            assert.deepEqual(errors, []);
            const result = validateEffectiveConfig(config);
            assert.equal(result.valid, true, JSON.stringify(result.errors));
            assert.deepEqual(plain(config.modules.app.defaults), standardDefaults);
            for (const [id, [, expected]] of Object.entries(cases)) {
                assert.deepEqual(plain(config.modules[id].defaults), expected, id);
            }
            const defaults = Object.values(config.modules).map(module => module.defaults);
            assert.equal(new Set(defaults.flatMap(value => [value, value.component, value.page])).size, defaults.length * 3);
            assert.ok(defaults.every(value => [value, value.component, value.page].every(Object.isFrozen)));
            // The very same effective config is invalid without the completed defaults.
            const incomplete = plain(config);
            delete incomplete.modules.app.defaults;
            assert.equal(validateEffectiveConfig(incomplete).valid, false);
        });
    }
});

test("bootstrap preserves malformed defaults for effective configuration validation", async () => {
    for (const [defaults, expected] of [
        [null, null], [[], []], ["../invalid", "../invalid"], [42, 42],
        [{component: null, page: []}, {component: null, page: []}],
        [{component: false, page: "invalid"}, {component: false, page: "invalid"}],
        [{component: {renderEngine: "", stateEngine: false}, page: {renderEngine: null, stateEngine: 42}},
            {component: {renderEngine: "", stateEngine: false}, page: {renderEngine: null, stateEngine: 42}}],
        [{component: {unexpected: true}}, {component: {...standardEngines, unexpected: true}, page: standardEngines}]
    ]) {
        const docs = application({...moduleMetadata, defaults});
        docs.get(moduleIndexHref("xshell", "0.9.0")).files = docs.get(moduleIndexHref("xshell", "0.9.0")).files.filter(file => file.path.startsWith("/bootstrap/"));
        const {config, errors} = await start(docs);
        assert.deepEqual(errors, []);
        assert.deepEqual(plain(config.modules.app.defaults), expected);
        const result = validateEffectiveConfig(config);
        assert.equal(result.valid, false);
        assert.ok(result.errors.some(error => error.instanceLocation.startsWith("#/modules/app/defaults")), JSON.stringify(result.errors));
    }
});

test("bootstrap completes defaults owned by each selected Module generation", async () => {
    const docs = application({...moduleMetadata, dependencies: {base: "module:base:latest", addon: "module:addon:latest"}}, {
        base: {"1.0.0": entry("base", "1.0.0", {...moduleMetadata, defaults: {
            component: {renderEngine: "none", stateEngine: "custom"}, page: {renderEngine: "x-client"}
        }, params: {base: true, mode: "base"}})},
        plain: {"1.0.0": entry("plain", "1.0.0", moduleMetadata)},
        addon: {"1.0.0": entry("addon", "1.0.0", {...moduleMetadata, defaults: null,
            dependencies: {base: "module:base:latest", plain: "module:plain:latest"}})}
    });
    docs.get(moduleIndexHref("xshell", "0.9.0")).files = docs.get(moduleIndexHref("xshell", "0.9.0")).files.filter(file => file.path.startsWith("/bootstrap/"));
    const {config, errors} = await start(docs);
    assert.deepEqual(errors, []);
    assert.deepEqual(plain(config.modules.base.defaults), {
        component: {renderEngine: "none", stateEngine: "custom"}, page: {renderEngine: "x-client", stateEngine: "proxy"}
    });
    assert.deepEqual(plain(config.modules.base.params), {base: true, mode: "base"});
    assert.equal(config.modules.addon.defaults, null);
    const result = validateEffectiveConfig(config);
    assert.equal(result.valid, false);
    assert.ok(result.errors.some(error => error.instanceLocation.startsWith("#/modules/addon/defaults")), JSON.stringify(result.errors));
    for (const id of ["plain", "app"]) assert.deepEqual(plain(config.modules[id].defaults), standardDefaults);
    const defaults = ["base", "plain", "app"].flatMap(id => {
        const value = config.modules[id].defaults;
        return [value, value.component, value.page];
    });
    assert.equal(new Set(defaults).size, defaults.length);
    assert.ok(defaults.every(Object.isFrozen));
});

test("repository priority wins when an earlier repository satisfies a requested version", async t => {
    const fallbackUrl = "https://fallback.test/index.json";
    const externalIndexUrl = moduleIndexHref("app", "2.0.0", fallbackUrl);
    const docs = new Map([...application({ label: "First" }),
        ...repository({ app: { "2.0.0": entry("app", "2.0.0", { label: "Later", dependencies: { xshell: "module:xshell:latest" } }) } }, fallbackUrl)]);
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
    assert.deepEqual(first.calls.filter(url => [unavailable, repositoryUrl, fallbackUrl].includes(url)),
        [unavailable, repositoryUrl, fallbackUrl]);

    // The Repositories section keeps unavailable and duplicate entries in their configured positions.
    t.mock.method(globalThis, "fetch", async url => docs.has(url) ? Response.json(docs.get(url)) : new Response(null, {status: 404}));
    const state = {};
    modulesPage.controller({ state, config: first.config, modules: { registry: [], ...first.moduleSelection } }).load();
    assert.deepEqual(plain(state.repositories), [
        { id: unavailable, position: 0, url: unavailable, label: unavailable, description: "", tags: [], size: null },
        { id: "primary", position: 1, url: repositoryUrl, label: "Primary modules", description: "Preferred repository.", tags: metadata.tags, size: null },
        { id: fallbackUrl, position: 2, url: fallbackUrl, label: fallbackUrl, description: "Alternate repository.", tags: [], size: null },
        { id: "primary", position: 3, url: repositoryUrl, label: "Primary modules", description: "Preferred repository.", tags: metadata.tags, size: null }
    ]);

    const later = await start(docs, { repositories, root: "module:app:2.0.0" });
    assert.deepEqual(later.errors, []);
    assert.equal(later.config.app.label, "Later");
    assert.equal(later.config.modules.app.configUrl, externalIndexUrl);

    // The Installed modules rows display the selected repositories for both the application and the framework.
    const installedState = {};
    const registry = [{ id: "app", version: later.config.modules.app.version }];
    modulesPage.controller({ state: installedState, config: later.config, modules: { registry, ...later.moduleSelection } }).load();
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

const selectionKey = moduleSelectionKey("/app", "app");
const selectionAt = storage => JSON.parse(storage.get(selectionKey), (key, value) => key === "revision" ? undefined : value);
const storeSelection = value => new Map([[selectionKey, JSON.stringify(value)]]);

test("malformed catalog entries do not hide valid modules in the same repository", async () => {
    const docs = application();
    Object.assign(docs.get(repositoryUrl).modules, {
        "invalid_id": { versions: {} }, broken: { versions: {} },
        legacy: { url: "legacy/index.json" }, missing: {}
    });
    const invalidRepository = "https://invalid.test/index.json";
    docs.set(invalidRepository, { type: "repository", modules: [] });
    const repositories = [invalidRepository, repositoryUrl];
    const { config, errors, warnings } = await start(docs, { repositories });
    assert.deepEqual(errors, []);
    assert.equal(config.app.id, "app");
    for (const id of ["invalid_id", "broken", "legacy", "missing"]) {
        assert.ok(warnings.some(warning => warning.includes(`Skipping invalid module '${id}'`)));
    }
    assert.ok(warnings.includes(`Repository unavailable: ${invalidRepository}`));
    const unresolved = await start(docs, { repositories, root: "module:broken:latest" });
    assert.match(unresolved.errors[0].message, /Cannot resolve module: module:broken:latest/);
});

test("extension reuses the pinned root closure and rejects different generations for a selected version", () => {
    const exact = "module:shared:1.0.0", latest = "module:shared:latest", addon = "module:addon:1.0.0";
    const make = (name, dependencies = {}) => ({ name, version: "1.0.0",
        hash: generationHash(name, "1.0.0"), baseUrl: `https://packages.test/${name}/`, files: fixtureFiles(fileEntry("/index.json", indexIntegrity), fileEntry("/module.zip", zipIntegrity)), dependencies });
    const root = make("app", { xshell: "module:xshell:latest", shared: exact });
    const shared = make("shared"), framework = make("xshell");
    const rootOrder = [framework, shared, root];
    const catalog = new Map([[latest, make("shared")], [addon, make("addon", { shared: latest })]]);
    catalog.get(latest).files = new Map([...catalog.get(latest).files].reverse());
    const { order, requiredModules } = extendModuleGraph(rootOrder, [addon, latest], reference => catalog.get(reference));
    assert.deepEqual(order.map(module => module.name), ["xshell", "shared", "addon", "app"]);
    assert.equal(order[1], shared);
    assert.deepEqual(requiredModules, ["shared"]);

    for (const change of [{ baseUrl: "https://mirror.test/shared/" }, { files: fixtureFiles(fileEntry("/index.json", zipIntegrity), fileEntry("/module.zip", zipIntegrity)) }]) {
        catalog.set(latest, { ...make("shared"), ...change });
        assert.throws(() => extendModuleGraph(rootOrder, [addon], reference => catalog.get(reference)), /Conflicting module generations: shared/);
    }
});

test("user selections are scoped to the application mount and root ID", async () => {
    const docs = application({}, {
        extra: { "1.0.0": entry("extra"), "2.0.0": entry("extra", "2.0.0") },
        other: { "1.0.0": entry("other", "1.0.0", { dependencies: { xshell: "module:xshell:latest" } }) }
    });
    const storage = storeSelection({ modules: ["module:extra:1.0.0"] });
    for (const options of [{}, { basePath: "/another" }, { root: "module:other:latest" }]) {
        const { config, errors } = await start(docs, { storage, ...options });
        assert.deepEqual(errors, []);
        assert.deepEqual(plain(config.app.installedModules), Object.keys(options).length ? [] : ["module:extra:1.0.0"]);
        assert.equal(config.modules.extra?.version, Object.keys(options).length ? undefined : "1.0.0");
    }
});

test("bootstrap composes user entries in selection order with exact versions and a shared dependency closure", async () => {
    const dependencies = { common: "module:common:latest" };
    const docs = application({ label: "Host root", dependencies: { required: "module:required:latest" } }, {
        required: { "1.0.0": entry("required", "1.0.0", { dependencies }) },
        common: { "1.0.0": entry("common") },
        indirect: { "1.0.0": entry("indirect", "1.0.0", { dependencies }) },
        alpha: { "1.0.0": entry("alpha", "1.0.0", { dependencies: { indirect: "module:indirect:latest", ...dependencies } }) },
        beta: { "1.0.0": entry("beta", "1.0.0", { dependencies }), "2.0.0": entry("beta", "2.0.0") }
    });
    // Merge real configuration contributions from every layer and a duplicate repository generation.
    for (const id of ["xshell", "common", "required", "beta", "indirect", "alpha", "app"]) {
        const version = id === "xshell" ? "0.9.0" : "1.0.0";
        const moduleIndex = docs.get(moduleIndexHref(id, version));
        const configuration = id === "xshell" ? moduleIndex : (moduleIndex.xshell ??= {});
        configuration.services ??= {};
        configuration.services.temp ??= {};
        configuration.services.temp.options = { providers: { custom: {
            implementation: "esm:custom-temp-provider", options: {order: [id], owner: id}
        } } };
    }
    const fallbackUrl = "https://mirror.test/index.json";
    for (const [url, document] of repository({ beta: { "1.0.0": entry("beta", "1.0.0", { label: "Mirror" }) } }, fallbackUrl)) docs.set(url, document);
    const pending = ["module:beta:1.0.0", "module:alpha:1.0.0", "module:common:1.0.0"];
    const storage = storeSelection({ modules: [], pending });
    const applicationXShell = { services: { temp: { options: { providers: {
        default: {implementation: "esm:x-temp:/providers/temp-http.js", options: {url: "/app/api/temp"}}
    } } } } };
    const { config, calls, requests, errors, worker } = await start(docs, { storage, repositories: [repositoryUrl, fallbackUrl], applicationXShell,
        async initialize(_, { moduleSelection }) {
            assert.deepEqual(selectionAt(storage), { modules: [], pending });
            assert.deepEqual(plain(await moduleSelection.getInstalledModules()), pending);
        } });
    assert.deepEqual(errors, []);
    assert.equal(config.app.id, "app");
    assert.equal(config.app.label, "Host root");
    assert.deepEqual(plain(config.app.installedModules), pending);
    assert.deepEqual(plain(config.app.requiredModules), ["common", "required"]);
    assert.equal(config.modules.beta.version, "1.0.0");
    assert.equal(config.modules.beta.repositoryId, repositoryUrl);
    assert.deepEqual(Object.keys(config.modules), ["common", "required", "beta", "indirect", "alpha", "app"]);
    assert.deepEqual(plain(config.xshell.services.temp.options), {
        providers: {
            default: {implementation: "esm:x-temp:/providers/temp-http.js", options: {url: "/app/api/temp"}},
            custom: {implementation: "esm:custom-temp-provider", options: {
                order: ["xshell", "common", "required", "beta", "indirect", "alpha", "app"], owner: "app"
            }}
        }
    });
    assert.equal(calls.filter(url => url.includes("/common/") && url.endsWith("index.json")).length, 1);
    for (const url of [repositoryUrl, fallbackUrl]) assert.equal(calls.filter(call => call === url).length, 1);
    for (const id of ["beta", "alpha", "indirect"]) {
        const request = requests.find(({url}) => url === config.modules[id].configUrl);
        assert.deepEqual({ ...request.options }, { signal: undefined, integrity: indexIntegrity });
        const path = assetPath(id, "1.0.0");
        assert.equal(config.modules[id].assets.path, path);
        assert.equal(config.xshell.resolver.page[`${id}:/{path}.js`].src, path + "/{path}.js");
        const mapping = worker.message.payload.rules.find(rule => rule.src.endsWith(path));
        assert.equal(mapping.src, origin + "/app" + path);
        assert.equal(mapping.hash, rawHash(zipIntegrity));
    }
    assert.deepEqual(worker.message.payload.rules.map(rule => rule.src), [config.xshell, ...Object.values(config.modules)]
        .map(definition => origin + "/app" + definition.assets.path));
    assert.deepEqual(selectionAt(storage), { modules: pending });
    assert.ok(Object.isFrozen(config.app.installedModules) && Object.isFrozen(config.app.requiredModules));
});

test("a successful uninstall removes only dependencies unused by the restored graph", async () => {
    const docs = application({ dependencies: { common: "module:common:latest" } }, {
        common: { "1.0.0": entry("common") },
        shared: { "1.0.0": entry("shared") },
        orphan: { "1.0.0": entry("orphan") },
        alpha: { "1.0.0": entry("alpha", "1.0.0", { dependencies: {
            common: "module:common:latest", orphan: "module:orphan:latest", shared: "module:shared:latest"
        } }) },
        beta: { "1.0.0": entry("beta", "1.0.0", { dependencies: { shared: "module:shared:latest" } }) }
    });
    const alpha = "module:alpha:1.0.0", beta = "module:beta:1.0.0", common = "module:common:1.0.0";
    const storage = storeSelection({ modules: [alpha, beta, common], pending: [beta] });
    const { config, calls, errors } = await start(docs, { storage });
    assert.deepEqual(errors, []);
    assert.deepEqual(Object.keys(config.modules), ["common", "shared", "beta", "app"]);
    assert.ok(calls.every(url => !/\/(alpha|orphan)\//.test(url)));
    assert.deepEqual(selectionAt(storage), { modules: [beta] });
});

test("invalid installed graphs roll back once before initializing XShell", async t => {
    const cases = [
        ["incompatible generation", { common: "module:common:2.0.0" }, /Conflicting module generations: common/],
        ["circular dependency", { cycle: "module:cycle:1.0.0" }, /Circular module dependency: addon -> cycle -> addon/],
        ["depends on root directly", { app: "module:app:1.0.0" }, /cannot depend on the application root/],
        ["depends on root transitively", { transit: "module:transit:1.0.0" }, /cannot depend on the application root/],
        ["conflicting framework generation", { xshell: "module:xshell:1.0.0" }, /Conflicting module generations: xshell/],
        ["unavailable dependency", { unavailable: "module:unavailable:1.0.0" }, /Cannot resolve module/],
        ["tries to replace root metadata", {}, /Invalid module index/],
        ["tries to replace framework metadata", {}, /(?:cannot define framework-owned metadata|Invalid module index)/],
        ["unavailable module index", {}, /Cannot load module index/]
    ];
    for (const [name, dependencies, message] of cases) await t.test(name, async () => {
        const addon = entry("addon", "1.0.0", { dependencies });
        if (name.includes("root metadata")) addon.moduleIndex.modules = { app: { label: "Replacement" } };
        if (name.includes("framework metadata")) addon.moduleIndex.xshell = { version: "2.0.0" };
        const docs = application({ dependencies: { xshell: "module:xshell:0.9.0", common: "module:common:1.0.0" } }, {
            addon: { "1.0.0": addon },
            common: { "1.0.0": entry("common"), "2.0.0": entry("common", "2.0.0") },
            xshell: { "0.9.0": framework(), "1.0.0": framework() },
            cycle: { "1.0.0": entry("cycle", "1.0.0", { dependencies: { addon: "module:addon:1.0.0" } }) },
            transit: { "1.0.0": entry("transit", "1.0.0", { dependencies: { app: "module:app:1.0.0" } }) }
        });
        if (name === "unavailable module index") docs.delete(moduleIndexHref("addon", "1.0.0"));
        const storage = storeSelection({ modules: [], pending: ["module:addon:1.0.0"] });
        const failed = await start(docs, { storage });
        assert.match(failed.errors[0].message, message);
        if (Object.keys(dependencies).length) assert.deepEqual(failed.calls.filter(url => url !== repositoryUrl), []);
        assert.equal(failed.imported, undefined);
        assert.equal(failed.worker.reloads, 1);
        assert.deepEqual(selectionAt(storage), { modules: [], rolledBack: true });

        const restored = await start(docs, { storage });
        assert.deepEqual(restored.errors, []);
        assert.equal(restored.worker.reloads, 0);
        assert.match(restored.notice.children[0], /restored the previous selection/);
        assert.deepEqual(selectionAt(storage), { modules: [] });
    });
});

test("a failed initialization rolls back both installation and uninstallation", async () => {
    const docs = application({}, { addon: { "1.0.0": entry("addon") } });
    for (const modules of [[], ["module:addon:1.0.0"]]) {
        const pending = modules.length ? [] : ["module:addon:1.0.0"];
        const storage = storeSelection({ modules, pending });
        const failed = await start(docs, { storage, initialize() { throw new Error("Controller failed"); } });
        assert.match(failed.errors[0].message, /Controller failed/);
        assert.equal(failed.worker.reloads, 1);
        assert.deepEqual(selectionAt(storage), { modules, rolledBack: true });
        const restored = await start(docs, { storage });
        assert.deepEqual(plain(restored.config.app.installedModules), modules);
        assert.deepEqual(selectionAt(storage), { modules });
    }
});

test("a pending selection survives first-load Service Worker reload and repeated uncontrolled loads stop", async () => {
    const docs = application({}, { addon: { "1.0.0": entry("addon") } });
    const pending = ["module:addon:1.0.0"];
    const storage = storeSelection({ modules: [], pending }), history = { state: { existing: true } };
    const first = await start(docs, { storage, history, controller: false });
    assert.equal(first.worker.reloads, 1);
    assert.equal(first.imported, undefined);
    assert.deepEqual(selectionAt(storage), { modules: [], pending });
    const loaded = await start(docs, { storage, history });
    assert.deepEqual(loaded.errors, []);
    assert.deepEqual(selectionAt(storage), { modules: pending });
    assert.deepEqual(plain(history.state), { existing: true });

    await start(docs, { storage, history, controller: false });
    const stuck = await start(docs, { storage, history, controller: false });
    assert.equal(stuck.worker.reloads, 0);
    assert.match(stuck.errors[0].message, /did not control the application after reload/);
});

test("an unavailable committed module offers safe mode, where editing the saved selection can recover startup", async () => {
    const docs = application();
    const modules = ["module:gone:1.0.0"];
    const storage = storeSelection({ modules }), href = origin + "/app/route?mode=demo&nav=stack#anchor";
    const failed = await start(docs, { storage, href });
    assert.equal(failed.worker.reloads, 0);
    const safeHref = failed.errorPage.children.find(child => child.textContent === "Start in safe mode").href;
    assert.equal(safeHref, origin + "/app/route?mode=demo&nav=stack&xshell.safe=true#anchor");
    const home = failed.errorPage.children.find(child => child.textContent === "Start safe mode at application home");
    assert.equal(home.href, origin + "/app/?mode=demo&xshell.safe=true");
    for (const value of [{ modules }, { modules, pending: [] }]) {
        const raw = JSON.stringify(value);
        storage.set(selectionKey, raw);
        const safe = await start(docs, { storage, href: safeHref });
        assert.deepEqual(safe.errors, []);
        assert.deepEqual(plain(safe.config.app.installedModules), []);
        assert.equal(safe.config.app.safeMode, true);
        assert.equal(safe.notice.children.at(-1).href, href);
        assert.equal(storage.get(selectionKey), raw);
        assert.ok(safe.calls.every(url => !url.includes("/gone/")));
    }
    const recovered = await start(docs, { storage, href });
    assert.deepEqual(recovered.errors, []);
    assert.deepEqual(selectionAt(storage), { modules: [] });
});

test("safe mode removes a conflicting explicit version and keeps the root's required generation", async () => {
    const reference = "module:common:1.0.0";
    const storage = storeSelection({ modules: [reference] });
    const docs = application({ dependencies: { common: "module:common:2.0.0" } }, {
        common: { "1.0.0": entry("common"), "2.0.0": entry("common", "2.0.0") }
    });
    const failed = await start(docs, { storage });
    assert.match(failed.errors[0].message, /Conflicting module generations: common/);
    const safe = await start(docs, { storage, href: origin + "/app/?xshell.safe=true",
        async initialize(_, { moduleSelection }) { await moduleSelection.uninstall("common"); } });
    assert.equal(safe.config.modules.common.version, "2.0.0");
    assert.deepEqual(selectionAt(storage), { modules: [reference], pending: [] });
    const recovered = await start(docs, { storage });
    assert.deepEqual(recovered.errors, []);
    assert.equal(recovered.config.modules.common.version, "2.0.0");
    assert.deepEqual(plain(recovered.config.app.requiredModules), ["common"]);
    assert.deepEqual(selectionAt(storage), { modules: [] });
});

test("if a restored selection fails, bootstrap shows recovery and does not reload again", async () => {
    const storage = storeSelection({ modules: ["module:gone:1.0.0"], pending: ["module:bad:1.0.0"] });
    const failed = await start(application(), { storage });
    assert.equal(failed.worker.reloads, 1);
    const restored = await start(application(), { storage });
    assert.equal(restored.worker.reloads, 0);
    assert.match(restored.errorPage.children.at(-2).textContent, /previous selection could not start/);
    assert.match(restored.errorPage.children.at(-1).href, /xshell\.safe=true/);
});

test("safe mode presents required runtime initialization failures and preserves saved selections", async () => {
    const storage = storeSelection({ modules: ["module:gone:1.0.0"], pending: [] });
    const href = origin + "/app/?xshell.safe=true";
    const saved = storage.get(selectionKey);
    const failed = await start(application(), { storage, href,
        initialize() { throw new Error("Required controller failed"); } });
    assert.equal(failed.worker.reloads, 0);
    assert.equal(failed.errorPage.children[1].textContent, "Required controller failed");
    assert.equal(storage.get(selectionKey), saved);
});

test("malformed or inaccessible storage cannot prevent root startup", async () => {
    for (const raw of ["{", "null", '{"modules":"module:extra:1.0.0"}', '{"modules":["module:extra:latest"]}',
        '{"modules":["module:extra:^1.0.0"]}', '{"modules":["module:extra:~1.0.0"]}',
        '{"modules":["module:extra:1.0.0","module:extra:2.0.0"]}', '{"modules":["module:xshell:0.9.0"]}', '{"modules":["module:app:1.0.0"]}']) {
        const storage = new Map([[selectionKey, raw]]);
        const { config, errors } = await start(application(), { storage });
        assert.deepEqual(errors, []);
        assert.deepEqual(plain(config.app.installedModules), []);
        assert.equal(storage.get(selectionKey), raw);
    }
    const { config, errors } = await start(application(), { unavailable: true });
    assert.deepEqual(errors, []);
    assert.deepEqual(plain(config.app.installedModules), []);
});

test("immutable generations use identical virtual paths and mappings in both application environments", async () => {
    const docs = application();
    const rootUrl = moduleIndexHref("app", "1.0.0");
    const frameworkUrl = moduleIndexHref("xshell", "0.9.0");
    for (const basePath of ["", "/app"]) {
        const { config, worker, errors } = await start(docs, { basePath, environment: "Production" });
        assert.deepEqual(errors, []);
        const registration = new URL(basePath + "/sw.js", origin);
        const artifact = docs.get(repositoryUrl).modules.xshell.versions[0].files.find(file => file.path === "/bootstrap/sw.js");
        registration.search = new URLSearchParams({ src: new URL("bootstrap/sw.js", frameworkUrl).href, hash: artifact.hash });
        assert.deepEqual(worker.registration, [registration.href, { scope: origin + basePath + "/", type: "classic", updateViaCache: "none" }]);
        const rules = [
            { src: origin + basePath + "/_assets/xshell/0.9.0." + generationHash("xshell", "0.9.0"), dst: new URL("module.zip", frameworkUrl).href,
                hash: rawHash(zipIntegrity) },
            { src: origin + basePath + "/_assets/app/1.0.0." + generationHash("app", "1.0.0"), dst: new URL("module.zip", rootUrl).href,
                hash: rawHash(zipIntegrity) }
        ];
        assert.deepEqual(worker.message, { type: "registerMappings", mappingVersion: 2, payload: { rules } });
        assert.equal(Object.hasOwn(config.xshell, "serviceWorker"), false);
        assert.equal(config.xshell.hash, generationHash("xshell", "0.9.0"));
        assert.equal(config.modules.app.hash, generationHash("app", "1.0.0"));
        assert.deepEqual(plain(config.modules.app.assets), { path: assetPath("app", "1.0.0") });
        assert.deepEqual(plain(config.xshell.assets), { basePath: "/_assets", path: assetPath("xshell", "0.9.0") });
        const development = await start(docs, { basePath, environment: "Development" });
        assert.deepEqual(development.errors, []);
        assert.equal(development.config.app.environment, "Development");
        assert.equal(config.app.environment, "Production");
        assert.equal(development.config.xshell.assets.path, config.xshell.assets.path);
        assert.equal(development.config.modules.app.assets.path, config.modules.app.assets.path);
        assert.deepEqual(development.worker.message, worker.message);
    }
});

test("Development directories keep .dev paths and hash-free mappings", async () => {
    const docs = application({ hash: "dev" }, { xshell: { "0.9.0": { ...framework(), hash: "dev" } } });
    const { config, worker, imported, errors, moduleSelection } = await start(docs);
    assert.deepEqual(errors, []);
    assert.equal(config.app.environment, "Development");
    assert.equal(config.xshell.assets.path, "/_assets/xshell/0.9.0.dev");
    assert.equal(config.modules.app.assets.path, "/_assets/app/1.0.0.dev");
    assert.equal(imported, origin + "/app/_assets/xshell/0.9.0.dev/xshell.js");
    for (const [id, version] of [["xshell", "0.9.0"], ["app", "1.0.0"]]) {
        const src = origin + "/app" + assetPath(id, version, "dev");
        const dst = new URL(`${id}/${version}.dev/`, repositoryUrl).href;
        assert.deepEqual(worker.message.payload.rules.find(rule => rule.src === src), { src, dst });
        assert.deepEqual(plain(moduleSelection.getActiveModuleAssets(id)), { url: dst });
    }
});

test("Production rejects Development generations in the root and Profile dependency graphs", async () => {
    const installed = ["module:addon:1.0.0"];
    for (const [root, modules, selected, rejected] of [
        [{ hash: "dev" }, {}, [], "app@1.0.0"],
        [{}, { xshell: { "0.9.0": { ...framework(), hash: "dev" } } }, [], "xshell@0.9.0"],
        [{ dependencies: { child: "module:child:latest" } }, {}, [], "child@1.0.0"],
        [{}, { addon: { "1.0.0": entry("addon", "1.0.0", { hash: "dev" }) } }, installed, "addon@1.0.0"],
        [{}, { addon: { "1.0.0": entry("addon", "1.0.0", { dependencies: { child: "module:child:latest" } }) } }, installed, "child@1.0.0"]
    ]) {
        const docs = application(root, { child: { "1.0.0": entry("child", "1.0.0", { hash: "dev" }) }, ...modules });
        const result = await start(docs, { environment: "Production", storage: storeSelection({ modules: selected }) });
        assert.equal(result.errors[0]?.message, `Development generation in Production: ${rejected}`);
        assert.equal(result.worker.message, undefined);
        assert.equal(result.imported, undefined);
    }
});

test("Development assigns distinct mappings to two immutable generations of the same version", async () => {
    const sources = [];
    for (const hash of ["a".repeat(64), "b".repeat(64)]) {
        const { config, worker, errors } = await start(application({ hash }));
        assert.deepEqual(errors, []);
        const mapping = worker.message.payload.rules.find(rule => rule.src.endsWith(assetPath("app", "1.0.0", hash)));
        assert.equal(mapping.src, origin + "/app" + assetPath("app", "1.0.0", hash));
        assert.equal(mapping.dst, new URL("module.zip", moduleIndexHref("app", "1.0.0", repositoryUrl, hash)).href);
        assert.equal(mapping.hash, rawHash(zipIntegrity));
        assert.equal(config.modules.app.assets.path, assetPath("app", "1.0.0", hash));
        sources.push(mapping.src);
    }
    assert.notEqual(...sources);
});

test("application contributions cannot redefine the selected framework or generated infrastructure", async () => {
    const attempts = [
        [{ app: {} }, /xshell\.app/], [{ modules: {} }, /xshell\.modules/], [{ label: "host" }, /xshell\.label/], [{ type: "module" }, /xshell\.type/],
        [{ version: "2.0.0" }, /xshell\.version/], [{ hash: "host" }, /xshell\.hash/], [{ files: [] }, /xshell\.files/],
        [{ repositoryId: "host" }, /xshell\.repositoryId/], [{ configUrl: "/other/index.json" }, /xshell\.configUrl/],
        [{ assets: { url: "https://override.test/other.zip" } }, /xshell\.assets/], [{ assets: null }, /xshell\.assets/],
        [{ assets: { path: "/replaced" } }, /xshell\.assets/], [{ assets: { hash: rawHash(indexIntegrity) } }, /xshell\.assets/],
        [{ assets: { basePath: "/replaced" } }, /xshell\.assets/], [{ serviceWorker: { mappings: [] } }, /xshell\.serviceWorker/],
        [{ resolver: { esm: { xshell: { src: "/unverified.js" } } } }, /xshell\.resolver\.esm\.xshell/],
        [{ resolver: { esm: null } }, /xshell\.resolver\.esm must be an object/],
        [{ resolver: { contract: { navigation: { src: "/outside.json" } } } }, /Duplicate contract 'navigation'/]
    ];
    const docs = application();
    docs.get(moduleIndexHref("xshell", "0.9.0")).files.push({ path: "/contracts/navigation.json", size: 10, hash: rawHash(indexIntegrity) });
    for (const [applicationXShell, diagnostic] of attempts) {
        const failed = await start(docs, { applicationXShell });
        assert.match(failed.errors[0]?.message ?? "", diagnostic);
        assert.equal(failed.imported, undefined);
        assert.equal(failed.worker.registration, undefined);
    }
});

test("application contributions extend root and Profile-selected configuration using native JSON", async () => {
    const addon = entry("addon", "1.0.0", { xshell: { services: { temp: { options: { providers: {
        extra: { implementation: "custom-temp", options: { order: ["optional"], keep: true } }
    } } } } } });
    const docs = application({ xshell: { services: { temp: { options: { providers: {
        extra: { options: { order: ["root"], label: "root" } }
    } } } } } }, { addon: { "1.0.0": addon } });
    const applicationXShell = {
        resolver: { esm: { "host-temp": { src: "/host/temp.js", loader: "esm-js" } } },
        services: { temp: { options: { providers: {
            extra: { options: { order: ["application"], label: "true", cleared: null, "literal.key": 50, type: "custom" } },
            published: { implementation: "esm:x-temp:/providers/temp-http.js", options: { url: "/api/temp" } }
        } } } }
    };

    const { config, errors } = await start(docs, { applicationXShell, storage: storeSelection({ modules: ["module:addon:1.0.0"] }) });
    assert.deepEqual(errors, []);
    assert.equal(config.xshell.resolver.esm["host-temp"].src, "/host/temp.js");
    const providers = config.xshell.services.temp.options.providers;
    assert.deepEqual(plain(providers.extra.options), {
        order: ["optional", "root", "application"], keep: true, label: "true", cleared: null, "literal.key": 50, type: "custom"
    });
    assert.deepEqual(plain(providers.published), { implementation: "esm:x-temp:/providers/temp-http.js", options: { url: "/api/temp" } });
    for (const record of [config.app, ...config.app.repositories, config.xshell, ...Object.values(config.modules)]) {
        assert.equal(Object.hasOwn(record, "type"), false);
    }
});

test("startup requires an integrity-aware controlling worker before importing the runtime", async () => {
    const reply = { type: "registered" };
    const production = await start(application(), { reply, environment: "Production" });
    assert.match(production.errors[0]?.message, /active Service Worker uses an incompatible mapping protocol/);
    assert.equal(production.imported, undefined);

    const development = application({ hash: "dev" }, { xshell: { "0.9.0": { hash: "dev", moduleIndex: readModuleIndex("xshell") } } });
    const outdated = await start(development, { reply });
    assert.match(outdated.errors[0]?.message, /Reload the application after the worker updates/);
    assert.equal(outdated.imported, undefined);
    assert.deepEqual((await start(development)).errors, []);
});

test("bootstrap rejects invalid production generation identities in catalogs and module indexes", async () => {
    const rootUrl = moduleIndexHref("app", "1.0.0");
    for (const [hash, error] of [
        [undefined, /Invalid generation version/], ["", /Invalid generation version/],
        ["a".repeat(16), /Legacy 16-character generation hash.*Regenerate.*new destination/],
        ...["a".repeat(63), "a".repeat(65), "A".repeat(64), "g".repeat(64)].map(hash => [hash, /Invalid generation version/])
    ]) {
        const docs = application();
        docs.get(repositoryUrl).modules.app.versions[0].version = "1.0.0." + hash;
        const result = await start(docs, { environment: "Production" });
        assert.match(result.errors[0]?.message, error);
        assert.ok(!result.calls.includes(rootUrl));
    }

    for (const hash of [undefined, "", "a".repeat(16), "b".repeat(64), "dev"]) {
        const docs = application();
        docs.get(rootUrl).hash = hash;
        const result = await start(docs, { environment: "Production" });
        assert.match(result.errors[0]?.message, /Module index hash does not match the repository index/);
        assert.equal(result.worker.message, undefined);
    }
});

test("bootstrap rejects conflicting module index identities and legacy wrappers", async () => {
    const url = moduleIndexHref("app", "1.0.0");
    for (const [invalid, error] of [
        [{ id: undefined }, /identity or version/], [{ id: "another" }, /identity or version/],
        [{ modules: {} }, /root-level definition/], [{ app: {} }, /root-level definition/],
        [{ xshell: { label: "Override" } }, /framework-owned metadata/],
        ...["resolver", "services", "ui"].map(key => [{ [key]: {} }, new RegExp(`root-level ${key}`)])
    ]) {
        const docs = application();
        Object.assign(docs.get(url), invalid);
        const result = await start(docs);
        assert.match(result.errors[0]?.message, error);
        assert.equal(result.worker.registration, undefined);
    }
});

test("the selected framework index rejects obsolete layout, mismatched identities, and authored physical assets", async () => {
    const url = moduleIndexHref("xshell", "0.9.0");
    const cases = [
        [{ xshell: {} }, /Move the framework configuration to the root and repack/],
        [{ id: "another" }, /identity or version/],
        [{ version: "0.9.1" }, /identity or version/],
        [{ assets: {} }, /must not define assets/], [{ serviceWorker: {} }, /must not define serviceWorker/],
        ...["url", "path", "hash", "integrity", "basePath"].map(key => [{ assets: { [key]: "physical" } }, /must not define assets/])
    ];
    for (const [invalid, diagnostic] of cases) {
        const docs = application();
        Object.assign(docs.get(url), invalid);
        const result = await start(docs);
        assert.match(result.errors[0]?.message ?? "", diagnostic);
        assert.equal(result.worker.registration, undefined);
        assert.equal(result.imported, undefined);
    }
});

test("flattened framework settings retain normalized URLs, literal values, and the selected runtime", async () => {
    const rootConfiguration = { resolver: { esm: { xshell: { src: "/unselected.js" } } }, services: { logger: { options: { enabled: false } } } };
    const docs = application({ xshell: rootConfiguration });
    const frameworkUrl = moduleIndexHref("xshell", "0.9.0");
    const descriptor = docs.get(frameworkUrl);
    const frameworkAssets = assetPath("xshell", "0.9.0");
    descriptor.label = "/Framework title";
    descriptor.services.logger.options.fixture = {
        moduleRoot: "/providers/example.js", declaringFolder: "./plugins/entry.js",
        application: "app:/api/temp", physical: "url:./info.json", literal: "literal:app:/leave-this"
    };
    descriptor.resolver.esm["test:{name}"] = { src: "/handlers/{name}.js?example=%7Btext%7D", loader: "esm-js" };
    const { config, errors, imported } = await start(docs, { applicationXShell: { services: { logger: { options: { enabled: true, host: "./host.js" } } } } });

    assert.deepEqual(errors, []);
    assert.equal(config.xshell.label, "/Framework title");
    assert.deepEqual(plain(config.xshell.services.logger.options.fixture), {
        moduleRoot: frameworkAssets + "/providers/example.js", declaringFolder: frameworkAssets + "/plugins/entry.js",
        application: origin + "/app/api/temp", physical: new URL("info.json", frameworkUrl).href, literal: "app:/leave-this"
    });
    assert.equal(config.xshell.services.logger.options.enabled, true);
    assert.equal(config.xshell.services.logger.options.host, "./host.js");
    assert.equal(config.xshell.resolver.esm["test:{name}"].src, frameworkAssets + "/handlers/{name}.js?example=%7Btext%7D");
    assert.equal(config.xshell.resolver.esm.xshell.src, frameworkAssets + "/xshell.js");
    assert.equal(imported, origin + "/app" + frameworkAssets + "/xshell.js");
    assert.equal(config.xshell.assets.basePath, "/_assets");
    for (const key of ["id", "package", "xshell"]) assert.equal(Object.hasOwn(config.xshell, key), false, key);
});

test("bootstrap enforces integrity structure and keeps Development free of publication integrity", async () => {
    const rootUrl = moduleIndexHref("app", "1.0.0");
    for (const invalid of [undefined, null, "", "sha384-" + "A".repeat(43) + "=", "sha256-AA==", "sha256-" + "A".repeat(42) + "B="]) {
        const catalog = application();
        const selected = catalog.get(repositoryUrl).modules.app.versions[0];
        if (invalid === undefined) selected.files = selected.files.filter(file => file.path !== "/index.json");
        else selected.files.find(file => file.path === "/index.json").hash = invalid;
        const badCatalog = await start(catalog);
        assert.match(badCatalog.errors[0]?.message, /Invalid published file size or SHA-256 hash|must list \/index.json/);
        assert.ok(!badCatalog.calls.includes(rootUrl));

    }

    for (const key of ["url", "integrity", "hash"]) {
        const moduleIndexes = application();
        moduleIndexes.get(rootUrl).assets = { [key]: "obsolete" };
        const badIndex = await start(moduleIndexes);
        assert.match(badIndex.errors[0]?.message, /Module index must not define assets/);
        assert.equal(badIndex.imported, undefined);
    }

    const development = application({ hash: "dev" }, {
        xshell: { "0.9.0": { hash: "dev", moduleIndex: readModuleIndex("xshell") } }
    });
    const result = await start(development);
    assert.deepEqual(result.errors, []);
    assert.equal(result.config.modules.app.assets.hash, undefined);
    assert.equal(result.config.xshell.assets.hash, undefined);
    assert.ok(result.worker.message.payload.rules.every(rule => !Object.hasOwn(rule, "hash")));
    development.get(moduleIndexHref("app", "1.0.0", repositoryUrl, "dev")).assets = { integrity: zipIntegrity };
    assert.match((await start(development)).errors[0]?.message, /Module index must not define assets/);
    development.get(repositoryUrl).modules.app.versions[0].files[0].hash = rawHash(indexIntegrity);
    assert.match((await start(development)).errors[0]?.message, /Invalid published file size or SHA-256 hash/);
});

test("the shared module index loader validates selected integrity before calling Fetch", async t => {
    const indexUrl = moduleIndexHref("app", "1.0.0");
    const hash = generationHash("app", "1.0.0");
    const documents = application();
    const module = { name: "app", version: "1.0.0", hash, baseUrl: new URL("./", indexUrl).href,
        dependencies: documents.get(repositoryUrl).modules.app.versions[0].dependencies };
    const fetch = t.mock.method(globalThis, "fetch", async url => new Response(JSON.stringify(documents.get(url))));
    for (const invalid of [module, { ...module, files: fixtureFiles(fileEntry("/index.json", "sha256-AA==")) }]) {
        await assert.rejects(loadModuleIndex(invalid), /Invalid or missing SHA-256 hash/);
    }
    await assert.rejects(loadModuleIndex({ ...module, hash: "dev", files: new Map() }), /Invalid or missing SHA-256 hash/);
    const reason = new Error("Inspection cancelled");
    await assert.rejects(loadModuleIndex(module, AbortSignal.abort(reason)), error => error === reason);
    assert.equal(fetch.mock.callCount(), 0);

    const signal = new AbortController().signal;
    const files = fixtureFiles(fileEntry("/index.json", indexIntegrity, indexBytes(documents.get(indexUrl)).byteLength), fileEntry("/module.zip", zipIntegrity));
    const loaded = await loadModuleIndex({ ...module, files }, signal);
    assert.equal(loaded.definition.hash, hash);
    assert.equal(loaded.indexUrl, indexUrl);
    assert.deepEqual(fetch.mock.calls[0].arguments, [indexUrl, { signal, integrity: indexIntegrity }]);
    documents.set(indexUrl, entry("app", "1.0.0", { hash: "dev", dependencies: module.dependencies }).moduleIndex);
    await loadModuleIndex({ ...module, hash: "dev", files: fixtureFiles(fileEntry("/index.json", null)) }, signal);
    assert.deepEqual(fetch.mock.calls[1].arguments, [indexUrl, { signal }]);
});

test("the module index loader checks ordered dependencies in Development and Production", async t => {
    const expected = Object.freeze({ x: "module:x:latest", "x-tools": "module:x-tools:~1.0.0" });
    const cases = [
        [expected, { ...expected }],
        [{}, undefined],
        [{}, {}],
        [expected, undefined, /missing dependency 'x'/],
        [expected, { x: expected.x }, /missing dependency 'x-tools'/],
        [expected, { ...expected, extra: "module:extra:latest" }, /additional dependency 'extra'/],
        [expected, { ...expected, x: "module:x:^0.9.0" }, /dependency 'x' requires 'module:x:\^0\.9\.0', but the catalog declares 'module:x:latest'/],
        [expected, { "x-tools": expected["x-tools"], x: expected.x }, /dependency order is \[x-tools, x\].*catalog declares \[x, x-tools\]/],
        ...[null, [], 42, true, "module:x:latest"].map(value => [expected, value, /Invalid dependencies.*Expected an object/]),
        [expected, { x: "module:x:*" }, /Invalid version requirement in dependency 'x'/],
        [expected, { x: "module:y:latest" }, /Invalid dependency 'x'.*reference must name/],
        [expected, { x: 42 }, /Invalid dependency 'x'/]
    ];
    let bytes;
    const nativeFetch = globalThis.fetch;
    // Let native Fetch enforce SRI on the exact bytes assigned to each Production entry.
    const fetch = t.mock.method(globalThis, "fetch", async (url, options) =>
        nativeFetch(`data:application/json;base64,${bytes.toString("base64")}`, options));
    for (const hash of ["dev", generationHash("addon", "1.0.0")]) {
        const indexUrl = moduleIndexHref("addon", "1.0.0", repositoryUrl, hash);
        const baseUrl = new URL("./", indexUrl).href;
        for (const [dependencies, declaration, error] of cases) {
            const index = { type: "module", id: "addon", version: "1.0.0", files: [], hash };
            if (declaration !== undefined) index.dependencies = declaration;
            bytes = indexBytes(index);
            const integrity = hash === "dev" ? null : "sha256-" + createHash("sha256").update(bytes).digest("base64");
            const files = fixtureFiles(fileEntry("/index.json", integrity, bytes.length), ...(integrity ? [fileEntry("/module.zip", zipIntegrity)] : []));
            const module = Object.freeze({ name: "addon", version: "1.0.0", baseUrl, hash, files, dependencies: Object.freeze(dependencies) });
            const before = Object.entries(dependencies);
            const count = fetch.mock.callCount();
            if (error) {
                await assert.rejects(loadModuleIndex(module), failure =>
                    error.test(failure.message) && failure.message.includes("addon@1.0.0") && failure.message.includes(indexUrl));
            } else {
                const { definition } = await loadModuleIndex(module);
                assert.equal(Object.hasOwn(definition, "dependencies"), declaration !== undefined);
                assert.deepEqual(Object.entries(definition.dependencies ?? {}), before);
            }
            assert.deepEqual(Object.entries(module.dependencies), before);
            assert.equal(fetch.mock.callCount(), count + 1);
            assert.equal(fetch.mock.calls[count].arguments[0], indexUrl);
            assert.equal(fetch.mock.calls[count].arguments[1].integrity, integrity ?? undefined);
        }
    }
});

test("dependency disagreements stop startup with the graph still pinned", async t => {
    for (const target of ["xshell", "app", "leaf", "addon"]) await t.test(target, async () => {
        const appHash = target === "app" ? "dev" : generationHash("app", "1.0.0");
        const docs = application({ hash: appHash, dependencies: { parent: "module:parent:latest" } }, {
            parent: { "1.0.0": entry("parent", "1.0.0", { dependencies: { leaf: "module:leaf:latest" } }) },
            leaf: { "1.0.0": entry("leaf") },
            addon: { "1.0.0": entry("addon") }
        });
        const version = target === "xshell" ? "0.9.0" : "1.0.0";
        const indexUrl = moduleIndexHref(target, version, repositoryUrl, target === "app" ? appHash : generationHash(target, version));
        const descriptor = docs.get(indexUrl);
        const generation = docs.get(repositoryUrl).modules[target].versions.find(entry => entry.version.startsWith(version + "."));
        const pinned = Object.entries(generation.dependencies);
        const storage = storeSelection(target === "addon" ? { modules: [], pending: ["module:addon:1.0.0"] } : { modules: [] });
        const mismatch = () => {
            descriptor.dependencies = target === "app" ? { ...descriptor.dependencies, parent: "module:parent:^1.0.0" } : { extra: "module:extra:latest" };
        };
        if (target !== "app") mismatch();
        const result = await start(docs, { storage, fetchFailure(url) {
            // Simulate editing an authored Development descriptor after catalog discovery.
            if (target === "app" && url === indexUrl) mismatch();
        } });
        assert.match(result.errors[0]?.message, /differ from the selected repository generation/);
        assert.ok(result.errors[0].message.includes(indexUrl));
        assert.match(result.errors[0].message, /Reload if Development sources changed during startup/);
        assert.deepEqual(Object.entries(generation.dependencies), pinned);
        assert.equal(result.calls.filter(url => url === repositoryUrl).length, 1);
        assert.deepEqual(result.frameworkResolutions, target === "addon" ? ["module:addon:1.0.0"] : []);
        assert.equal(result.calls.filter(url => url === indexUrl).length, 1);
        assert.equal(result.calls.some(url => url.endsWith("/bootstrap/sw.js")), false);
        assert.equal(result.worker.registration, undefined);
        assert.equal(result.worker.message, undefined);
        assert.equal(result.imported, undefined);
        assert.equal(result.config, undefined);
        if (target === "addon") {
            assert.equal(result.worker.reloads, 1);
            assert.deepEqual(selectionAt(storage), { modules: [], rolledBack: true });
            assert.deepEqual((await start(docs, { storage })).errors, []);
        } else {
            assert.equal(result.worker.reloads, 0);
        }
    });
});

test("framework inspection keeps owning metadata separate from its base configuration", async t => {
    const descriptor = { ...readModuleIndex("xshell"), files: [] };
    const indexUrl = moduleIndexHref("xshell", "0.9.0", repositoryUrl, "dev");
    const module = Object.freeze({ name: "xshell", version: "0.9.0", hash: "dev", baseUrl: new URL("./", indexUrl).href, dependencies: {},
        files: fixtureFiles(fileEntry("/index.json", null), fileEntry("/bootstrap/index.js", null), fileEntry("/bootstrap/sw.js", null)) });
    t.mock.method(globalThis, "fetch", async () => Response.json(descriptor));

    const { definition, shared } = await loadModuleIndex(module);
    assert.equal(definition.label, "XShell");
    assert.equal(definition.version, "0.9.0");
    assert.deepEqual(definition.files, []);
    for (const key of ["type", "assets", "resolver", "services", "ui", "package", "xshell"]) assert.equal(Object.hasOwn(definition, key), false, key);
    assert.equal(shared.resolver.esm.xshell.src, "/xshell.js");
});

test("moduleIndex Fetch policy follows the selected generation in mixed repositories and never retries a rejection", async () => {
    const secondary = "https://development.test/index.json";
    const development = repository({ addon: { "1.0.0": entry("addon", "1.0.0", { hash: "dev" }) } }, secondary);
    const docs = new Map([...application({ dependencies: { addon: "module:addon:latest" } }), ...development]);
    const rootUrl = moduleIndexHref("app", "1.0.0");
    const frameworkUrl = moduleIndexHref("xshell", "0.9.0");
    const addonUrl = moduleIndexHref("addon", "1.0.0", secondary, "dev");
    const rootEntry = docs.get(repositoryUrl).modules.app.versions[0];
    const rootIntegrity = "sha256-" + Buffer.alloc(32, 3).toString("base64");
    rootEntry.files[0].hash = rawHash(rootIntegrity);
    const repositories = [repositoryUrl, secondary];
    const startup = await start(docs, { repositories });
    const options = url => ({ ...startup.requests.find(request => request.url === url).options });
    assert.deepEqual(startup.errors, []);
    assert.deepEqual(options(rootUrl), { signal: undefined, integrity: rootIntegrity });
    assert.deepEqual(options(frameworkUrl), { signal: undefined, integrity: indexIntegrity });
    assert.deepEqual(options(addonUrl), { signal: undefined });
    assert.deepEqual(options(repositoryUrl), {});
    assert.equal(startup.config.xshell.assets.path, assetPath("xshell", "0.9.0"));
    assert.equal(startup.config.modules.app.assets.path, assetPath("app", "1.0.0"));
    assert.equal(startup.config.modules.addon.assets.path, "/_assets/addon/1.0.0.dev");
    const mapping = startup.worker.message.payload.rules.find(rule => rule.src.endsWith("/_assets/addon/1.0.0.dev"));
    assert.equal(mapping.src, origin + "/app/_assets/addon/1.0.0.dev");
    assert.equal(mapping.dst, new URL("./", addonUrl).href);
    assert.equal(Object.hasOwn(mapping, "hash"), false);

    // Simulate a native Fetch rejection and assert startup never consumes that response.
    const failure = new TypeError("Failed to fetch");
    const rejected = await start(docs, { repositories, fetchFailure(url) { if (url === rootUrl) throw failure; } });
    assert.equal(rejected.imported, undefined);
    assert.equal(rejected.worker.message, undefined);
    assert.equal(rejected.errors[0].message, `Cannot fetch module index: app@1.0.0 (${rootUrl})`);
    assert.equal(rejected.errors[0].cause, failure);
    assert.deepEqual(rejected.requests.filter(request => request.url === rootUrl).map(request => ({ ...request.options })),
        [{ signal: undefined, integrity: rootIntegrity }]);
});

test("bootstrap reports malformed roots, invalid assets and unresolved dependencies before starting XShell", async () => {
    const cases = [
        [application(), { root: "module:bad/id:latest" }, /Invalid module reference/],
        [application({ dependencies: { missing: "module:missing:latest" } }), {}, /Cannot resolve module: module:missing:latest/],
        [application({ assets: { url: "app:/assets" } }), {}, /Module index must not define assets/],
        [application({ assets: { path: "/forged" } }), {}, /must not define assets/],
        [application({ xshell: { assets: {} } }), {}, /framework-owned metadata/],
        [application({ xshell: { serviceWorker: { mappings: [] } } }), {}, /framework-owned metadata/],
        [application({ hash: "" }), { environment: "Production" }, /Invalid generation version: app@1.0.0/],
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
        [{ type: "error", mappingVersion: 2, message: "Invalid mapping" }, /Invalid mapping/],
        [{ type: "error", mappingVersion: 2 }, /Service Worker mapping registration failed\./],
        [{ type: "unexpected", mappingVersion: 2 }, /Unexpected Service Worker mapping registration response/],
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

test("partial resolver rules retain authored precedence through all five Bootstrap layers", async () => {
    const rule = "app-{name}";
    const layer = (source, values = {}) => ({ resolver: { component: { [rule]: {
        options: { [source]: true, winner: source, values: { ...values } }
    } } } });
    const profile = layer("profile", { retries: 3 });
    profile.resolver.page = { "extra:/{path}.md": { cacheMode: "full", cache: false } };
    const docs = application({
        dependencies: { dependency: "module:dependency:latest" },
        xshell: layer("root")
    }, {
        dependency: { "1.0.0": entry("dependency", "1.0.0", { xshell: layer("dependency", { retries: 5 }) }) },
        extra: { "1.0.0": entry("extra", "1.0.0", { xshell: profile }) }
    });
    const framework = docs.get(moduleIndexHref("xshell", "0.9.0"));
    framework.resolver.component[rule] = { ...layer("framework").resolver.component[rule], cache: true };
    const deployment = layer("application", { retries: 0, filters: [], state: {} });
    deployment.resolver.component[rule].cache = false;

    const { config, errors } = await start(docs, { applicationXShell: deployment,
        storage: storeSelection({ modules: ["module:extra:1.0.0"] }) });
    assert.deepEqual(errors, []);
    const assetsPath = config.modules.app.assets.path;
    const component = plain(config.xshell.resolver.component[rule]);
    assert.deepEqual(component, {
        src: assetsPath + "/components/app-{name}.js", loader: "component-js", cache: false, moduleId: "app", modulePath: assetsPath,
        options: { framework: true, dependency: true, profile: true, root: true, application: true, winner: "application",
            values: { retries: 0, filters: [], state: {} } }
    });
    const page = plain(config.xshell.resolver.page["extra:/{path}.md"]);
    assert.deepEqual(page, {
        src: config.modules.extra.assets.path + "/{path}.md", loader: "page-md", cache: false, cacheMode: "full",
        moduleId: "extra", modulePath: config.modules.extra.assets.path
    });
    for (const entry of [component, page]) {
        const validation = new JsonValidator().validate(entry, ConfigSchema.$defs.resolverEntry);
        assert.equal(validation.valid, true, JSON.stringify(validation.errors));
    }
});

test("conventional defaults fill representative resource families and leave custom rules alone", () => {
    const assetsPath = "/_assets/sample/1.0.0.dev";
    const custom = { src: "/custom/component.js", loader: "component-js" };
    const config = {
        modules: { sample: { assets: { path: assetsPath }, files: [] } },
        xshell: { assets: { path: "/_assets/xshell/1.0.0.dev" }, files: [], resolver: { component: { custom } } }
    };
    const conventions = [
        ["icon", "sample", assetsPath + "/icons/sample.svg", "icon-svg", false],
        ["layout", "sample-layout-{name}", assetsPath + "/layouts/sample-layout-{name}.js", "component-js", false],
        ["component", "sample-{name}", assetsPath + "/components/sample-{name}.js", "component-js", false],
        ["page", "sample:/{path}.md", assetsPath + "/{path}.md", "page-md", false],
        ["esm", "sample:/{path}.js", assetsPath + "/{path}.js", "esm-js", false],
        ["style", "sample:/{path}.css", assetsPath + "/{path}.css", "style-css", false],
        ["string", "sample:/{path}", assetsPath + "/{path}", "string-any", true],
        ["object", "sample:/{path}", assetsPath + "/{path}", "object-json", true],
        ["bytes", "sample:/{path}", assetsPath + "/{path}", "bytes-any", true],
        ["dataset", "sample:{name}", assetsPath + "/datasets/{name}.json", "dataset-url", true],
        ["schema", "sample:{name}", assetsPath + "/schemas/{name}.schema.json", "schema-json", false],
        ["contract", "sample:{name}", assetsPath + "/contracts/{name}.json", "object-json", false, assetsPath + "/contracts"],
        ["command", "sample:{name}", assetsPath + "/commands/{name}.js", "command-js", false, assetsPath + "/commands"],
        ["query", "sample:{name}", assetsPath + "/queries/{name}.js", "query-js", false, assetsPath + "/queries"]
    ];
    const resolver = config.xshell.resolver;
    for (const [type, pattern, , , cache] of conventions) (resolver[type] ??= {})[pattern] = { cache };
    const frameworkPath = config.xshell.assets.path;
    resolver.esm[frameworkPath + "/{path}.js"] = { cache: false };

    fillResolverRules(config);
    for (const [type, pattern, src, loader, cache, modulePath = assetsPath] of conventions) {
        assert.deepEqual(plain(resolver[type][pattern]), {
            src, loader, cache, moduleId: "sample", modulePath, ...(type === "page" ? { cacheMode: "path" } : {})
        }, `${type}:${pattern}`);
    }
    assert.deepEqual(plain(resolver.esm[frameworkPath + "/{path}.js"]), {
        src: frameworkPath + "/{path}.js", loader: "esm-js", cache: false, moduleId: "xshell", modulePath: frameworkPath
    });
    assert.deepEqual(plain(resolver.component.sample), {
        src: assetsPath + "/components/sample.js", loader: "component-js", cache: true, moduleId: "sample", modulePath: assetsPath
    });
    assert.equal(resolver.component.custom, custom);
    assert.deepEqual(custom, { src: "/custom/component.js", loader: "component-js" });
});

test("resolver defaults preserve explicit sources and infer ownership only for the conventional locator", () => {
    const assetsPath = "/_assets/sample/1.0.0.dev";
    const redirected = { src: "/custom/components/sample-{name}.js", loader: "custom-js", cache: false };
    const component = {
        "sample-{name}": redirected,
        "sample:sample-{name}": { src: assetsPath + "/components/sample-{name}.js", loader: "component-js", cache: false },
        sample: { moduleId: "declared-owner" }
    };
    const layout = { "sample-layout-{name}": { src: "/_assets/other/1.0.0.dev/layouts/{name}.js", moduleId: "other", modulePath: "/_assets/other/1.0.0.dev" } };
    const config = { modules: { sample: { assets: { path: assetsPath }, files: [] } }, xshell: { resolver: { component, layout } } };

    fillResolverRules(config);
    assert.deepEqual(redirected, { src: "/custom/components/sample-{name}.js", loader: "custom-js", cache: false });
    assert.equal(Object.hasOwn(redirected, "moduleId"), false);
    assert.equal(Object.hasOwn(redirected, "modulePath"), false);
    assert.deepEqual(component["sample:sample-{name}"], {
        src: assetsPath + "/components/sample-{name}.js", loader: "component-js", cache: false, moduleId: "sample", modulePath: assetsPath
    });
    assert.deepEqual(component.sample, { src: assetsPath + "/components/sample.js", loader: "component-js", cache: true, moduleId: "declared-owner" });
    assert.deepEqual(layout["sample-layout-{name}"], {
        src: "/_assets/other/1.0.0.dev/layouts/{name}.js", loader: "component-js", cache: true, moduleId: "other", modulePath: "/_assets/other/1.0.0.dev"
    });
});

test("conventional resolver defaults treat only own entries and properties as authored", () => {
    const assetsPath = "/_assets/sample";
    const inherited = { src: "/inherited.js", cache: false };
    const component = Object.create({ sample: inherited });
    component["sample-{name}"] = Object.create(inherited);
    const config = { modules: { sample: { assets: { path: assetsPath }, files: [] } }, xshell: { resolver: { component } } };

    fillResolverRules(config);
    assert.equal(Object.hasOwn(component, "sample"), true);
    assert.equal(Object.hasOwn(component["sample-{name}"], "src"), true);
    assert.equal(component["sample-{name}"].cache, true);
    assert.equal(component["sample-{name}"].src, assetsPath + "/components/sample-{name}.js");
    assert.deepEqual(inherited, { src: "/inherited.js", cache: false });
});

test("invalid entries at conventional resolver keys fail before runtime initialization", async () => {
    for (const value of [null, 1, "invalid", []]) {
        const { errors, imported } = await start(application(), { applicationXShell: { resolver: { component: { "app-{name}": value } } } });
        assert.match(errors[0]?.message ?? "", /Resolver rule 'component:app-\{name\}' must be an object/);
        assert.equal(imported, undefined);
    }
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

test("bootstrap keeps authored percent escapes distinct from literal Resolver placeholders", () => {
    const baseUrl = "https://example.test/apps/demo/";
    const assetsPath = "/_assets/sample/1.0.hash";
    const module = {assetsPath, indexUrl: "https://repo.test/sample/index.json"};
    const config = normalizeConfiguration({xshell: {resolver: {asset: {
        "relative:{name}": {src: "/icons/{name}/%7Bname%7d.svg?name={name}#preview"},
        "app:{name}": {src: "app:/icons/%7Bname%7D/{name}.svg"},
        "remote:{name}": {src: "url:./icons/%7Bname%7D/{name}.svg"},
        "literal:{name}": {src: "literal:/icons/%7Bname%7D/{name}.svg"}
    }}}}, module, baseUrl);
    assert.equal(config.xshell.resolver.asset["literal:{name}"].src, "/icons/%7Bname%7D/{name}.svg");
    config.app = {baseUrl};
    const resolver = new Resolver({config});
    const relative = resolver.resolve("asset:relative:$& icon");
    assert.equal(relative.path, assetsPath + "/icons/$& icon/%7Bname%7d.svg?name=$& icon#preview");
    assert.equal(relative.url, baseUrl + "_assets/sample/1.0.hash/icons/$&%20icon/%7Bname%7d.svg?name=$&%20icon#preview");
    assert.equal(resolver.resolve("asset:app:check").url, baseUrl + "icons/%7Bname%7D/check.svg");
    assert.equal(resolver.resolve("asset:remote:check").url, "https://repo.test/sample/icons/%7Bname%7D/check.svg");
    assert.equal(resolver.resolve("asset:literal:check").path, "/icons/%7Bname%7D/check.svg");
});

test("authored HTTP and DataSet rules retain their existing locator semantics", async () => {
    const basePath = "/apps/demo";
    const {config, errors} = await start(application(), {basePath});
    assert.deepEqual(errors, []);
    const resolver = new Resolver({config});

    for (const value of ["api/customers", "/api/customers", "https://example.com/api/customers", "//example.com/api/customers"]) {
        const {definition, path, url} = resolver.resolve("dataset:url:" + value + "?search=acme#details");
        assert.equal(path, value);
        assert.equal(url, origin + basePath + "/" + value);
        assert.equal(definition.loader, "dataset-url");
    }
    const inline = resolver.resolve("dataset:static:key=$& two words?limit=1");
    assert.equal(inline.definition.loader, "dataset-static");
    assert.equal(inline.path, null);
    assert.equal(inline.url, "static:key=$& two words");
    for (const scheme of ["http", "https"]) {
        const {definition, path, url} = resolver.resolve(scheme + "://example.com/A%20B/data.json?query=one#details");
        assert.equal(path, null);
        assert.equal(url, scheme + "://example.com/A%20B/data.json");
        assert.equal(definition.loader, "response-http");
        assert.equal(definition.cache, false);
    }
});

test("the Cookbook chart dependency resolves all chart Components through automatic module rules", async () => {
    // Load the authored dependency and module index through the ordinary repository bootstrap.
    const dependency = readModuleIndex("x-demo").dependencies["x-chart"];
    const moduleIndex = readModuleIndex("x-chart");
    const chart = moduleIndex, core = readModuleIndex("x");
    assert.equal(dependency, "module:x-chart:latest");
    assert.equal(moduleIndex.xshell?.resolver?.component, undefined);
    const docs = application({dependencies: {"x-chart": dependency}}, {
        x: {[core.version]: entry("x", core.version)},
        "x-chart": {[chart.version]: {moduleIndex, dependencies: chart.dependencies, hash: generationHash("x-chart", chart.version)}}
    });
    const {config, errors} = await start(docs);
    assert.deepEqual(errors, []);
    assert.deepEqual(plain(config.app.requiredModules), ["x", "x-chart"]);
    assert.deepEqual(plain(config.modules["x-chart"].defaults), {
        component: {renderEngine: "none", stateEngine: "proxy"}, page: standardEngines
    });

    // Exercise the exact root rule and every prefixed Component against the competing core rules.
    const resolver = new Resolver({config});
    const chartPath = config.modules["x-chart"].assets.path, corePath = config.modules.x.assets.path;
    const files = readdirSync(new URL("x-chart/components/", resources)).filter(file => file.endsWith(".js"));
    assert.ok(files.includes("x-chart.js"));
    for (const file of files) {
        const name = file.slice(0, -3);
        const result = resolver.resolve(`component:${name}`);
        assert.equal(result.definition.resource, name === "x-chart" ? "component:x-chart" : "component:x-chart-{name}");
        assert.equal(result.definition.moduleId, "x-chart");
        assert.equal(result.definition.modulePath, chartPath);
        assert.equal(result.definition.loader, "component-js");
        assert.equal(result.path, `${chartPath}/components/${file}`);
        assert.equal(result.url, `${origin}/app${result.path}`);
    }

    // Components continue to resolve their module's style through the ordinary style loader.
    const style = resolver.resolve("style:x-chart:/styles/charts.css");
    assert.equal(style.definition.moduleId, "x-chart");
    assert.equal(style.definition.modulePath, chartPath);
    assert.equal(style.definition.loader, "style-css");
    assert.equal(style.path, `${chartPath}/styles/charts.css`);
    for (const resource of ["component:x-button", "component:x:x-button"]) {
        const button = resolver.resolve(resource);
        assert.equal(button.definition.moduleId, "x");
        assert.equal(button.path, `${corePath}/components/x-button.js`);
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
    const moduleIndex = readModuleIndex("x-filesystem");

    assert.deepEqual(moduleIndex.tags, ["filesystem", "files", "storage"]);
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
                { path: "/_assets/xshell/contracts/logger.json" },
                { path: "/_assets/xshell/contracts/readme.txt" }
            ],
            resolver: {}
        }
    };

    fillResolverRules(config);

    assert.deepEqual(plain(config.xshell.resolver.contract), {
        logger: {
            src: "/_assets/xshell/contracts/logger.json",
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

test("exact inventoried resolver declarations reject duplicates and authored collisions", () => {
    for (const [type, filename] of [
        ["contract", "contracts/identity.json"], ["schema", "schemas/identity.schema.json"],
        ["command", "commands/identity.js"], ["query", "queries/identity.js"]
    ]) {
        const fixture = () => ({
            modules: {
                x: { assets: { path: "/_assets/x" }, files: [{ path: "/_assets/x/" + filename }] },
                auth: { assets: { path: "/_assets/auth" }, files: [{ path: "/_assets/auth/" + filename }] }
            },
            xshell: { resolver: {} }
        });
        assert.throws(() => fillResolverRules(fixture()), error => error.message.includes(`Duplicate ${type} 'identity'`) &&
            error.message.includes("module 'x'") && error.message.includes("/_assets/x/" + filename) &&
            error.message.includes("module 'auth'") && error.message.includes("/_assets/auth/" + filename));

        const config = fixture();
        delete config.modules.auth;
        config.xshell.resolver[type] = { identity: { cache: false } };
        assert.throws(() => fillResolverRules(config), new RegExp(`Duplicate ${type} 'identity' conflicts with an existing resolver entry`));
        assert.deepEqual(config.xshell.resolver[type].identity, { cache: false });
    }
});

test("the Bootstrap and runtime share persistence names at root, nested and escaped mounts", () => {
    const startup = vm.compileFunction(frameworkScript +
        "\nreturn { indexedDBName, lastActiveProfileKey, profileLifecycleName, tabProfileKey, moduleSelectionKey };")();
    for (const mount of ["", "/", "/apps/demo/", "/user@:name/%20/"]) {
        assert.equal(startup.indexedDBName("profiles", mount), indexedDBName("profiles", mount));
        assert.equal(startup.tabProfileKey(mount), tabProfileKey(mount));
        assert.equal(startup.lastActiveProfileKey(mount), lastActiveProfileKey(mount));
        for (const id of ["default", "example-work"]) {
            assert.equal(startup.profileLifecycleName(mount, id), profileLifecycleName(mount, id));
            assert.equal(startup.moduleSelectionKey(mount, "app", id), moduleSelectionKey(mount, "app", id));
        }
    }
});

test("bootstrap hands off the admitted profile and isolates exact ordered module selections by profile", async () => {
    const docs = application({dependencies:{common:"module:common:1.0.0"}}, {
        optional: {"1.0.0":entry("optional"), "2.0.0":entry("optional","2.0.0")},
        common: {"1.0.0":entry("common")}, extra: {"1.0.0":entry("extra")},
        "app-two": {"1.0.0":entry("app-two", "1.0.0", {dependencies:{xshell:"module:xshell:latest"}})}
    });
    const devKey = moduleSelectionKey("/app", "app", "development");
    const prodKey = moduleSelectionKey("/app", "app", "production");
    const production = ["module:optional:1.0.0"];
    const development = ["module:extra:1.0.0", "module:optional:2.0.0", "module:common:1.0.0"];
    const storage = new Map([[devKey, JSON.stringify({modules:development})], [prodKey, JSON.stringify({modules:production})]]);
    const [dev, prod, fallback] = await Promise.all(["development", "production", "default"].map(profileId =>
        start(docs, {profileId, storage, environment:"Production", async initialize(config, {profileStartup, moduleSelection}) {
            assert.equal(profileStartup.profile.id, profileId);
            assert.equal(Object.hasOwn(config.app, "profile"), false);
            if (profileId === "development") await moduleSelection.uninstall("common");
            else if (profileId === "production") await moduleSelection.install("module:extra:1.0.0");
        }})));
    assert.deepEqual(dev.errors, []);
    assert.deepEqual(prod.errors, []);
    assert.deepEqual(fallback.errors, []);
    assert.deepEqual(plain(dev.config.app.installedModules), development);
    assert.deepEqual(plain(prod.config.app.installedModules), production);
    assert.deepEqual(plain(fallback.config.app.installedModules), []);
    assert.equal(dev.config.modules.optional.version, "2.0.0");
    assert.equal(prod.config.modules.optional.version, "1.0.0");
    assert.notEqual(dev.config.modules.optional.assets.path, prod.config.modules.optional.assets.path);
    assert.deepEqual(JSON.parse(storage.get(prodKey)).pending, [...production, "module:extra:1.0.0"]);
    const restarted = await start(docs, {profileId:"development", storage});
    assert.deepEqual(restarted.errors, []);
    assert.deepEqual(plain(restarted.config.app.installedModules), development.slice(0, -1));
    assert.equal(restarted.config.modules.common.version, "1.0.0");
    assert.equal(storage.has(selectionKey), false);
    assert.deepEqual(plain((await start(docs, {profileId:"development", storage, basePath:"/other"})).config.app.installedModules), []);
    assert.deepEqual(plain((await start(docs, {profileId:"development", storage, root:"module:app-two:1.0.0"})).config.app.installedModules), []);
});

test("profile rollback and safe mode leave other profiles and newer identical candidates intact", async () => {
    const docs = application({}, {optional:{"1.0.0":entry("optional")}});
    const profileId = "development", key = moduleSelectionKey("/app", "app", profileId);
    const pending = ["module:optional:1.0.0"];
    const candidate = {modules:[], pending, revision:4};
    const storage = storeSelection({modules:pending});
    storage.set(key, JSON.stringify(candidate));
    const safe = await start(docs, {profileId, storage, href:origin + "/app/?xshell.safe=true", async initialize(config, {profileStartup}) {
        assert.equal(profileStartup.profile.id, profileId);
        assert.deepEqual(plain(config.app.installedModules), []);
    }});
    assert.deepEqual(safe.errors, []);
    assert.deepEqual(JSON.parse(storage.get(key)), candidate);

    for (const fail of [true, false]) {
        storage.set(key, JSON.stringify(candidate));
        const concurrent = await start(docs, {profileId, storage, async initialize() {
            storage.set(key, JSON.stringify({...candidate, revision:5}));
            if (fail) throw new Error("Candidate failed");
        }});
        assert.equal(concurrent.worker.reloads, 0);
        assert.equal(JSON.parse(storage.get(key)).revision, 5);
    }
    const failed = await start(docs, {profileId, storage, async initialize() { throw new Error("Candidate failed"); }});
    assert.equal(failed.worker.reloads, 1);
    assert.deepEqual(JSON.parse(storage.get(key)), {modules:[], revision:6, rolledBack:true});
    assert.deepEqual(selectionAt(storage), {modules:pending});
});

test("framework Bootstrap fails closed on profile errors before loading the remaining module indexes and rejects incompatible runtimes", async () => {
    const failed = await start(application(), {profileError:new Error("Profiles registry is unavailable")});
    assert.match(failed.errors[0].message, /Profiles registry/);
    assert.deepEqual(failed.calls, [repositoryUrl]);
    assert.deepEqual(failed.phases, [...failed.calls, failed.delegated, "profile"]);
    assert.equal(failed.config, undefined);
    const incompatible = await start(application(), {runtimeVersion:0});
    assert.match(incompatible.errors[0].message, /does not support/);
    assert.equal(incompatible.config, undefined);
});
