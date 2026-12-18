import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import FilesystemsContract from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-filesystem/contracts/filesystems.json" with { type: "json" };
import filesystemDefinition from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-filesystem/components/x-filesystem.js";
import globalFilesystemsDefinition from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-filesystem/pages/global/filesystems.js";
import Filesystem, {checkAbort, matchesPattern, parentPath} from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-filesystem/providers/filesystem.js";
import FilesystemFile from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-filesystem/providers/filesystem-file.js";
import FilesystemHttp from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-filesystem/providers/filesystem-http.js";
import AuthFetch from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-accounts/services/auth-fetch.js";
import FilesystemMem from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-filesystem/providers/filesystem-mem.js";
import FilesystemOpfs from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-filesystem/providers/filesystem-opfs.js";
import Filesystems from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-filesystem/services/filesystems.js";
import JSON5 from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-vault/vendor/json5.js";
import ContractSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/contract.schema.json" with { type: "json" };
import JsonValidator from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/json-validator.js";
import Loader from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/loader.js";
import Resolver from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/resolver.js";
import Logger from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/logger.js";
import {createThrowingLogger} from "./fixtures/throwing-logger.mjs";

const logger = new Logger({});

const commands = [
    { id: "command:filesystem.entry.encrypt.aes", label: "Encrypt", icon: "x-lock", type: "file", extensions: ["txt"], actions: [] },
    { id: "command:filesystem.entry.zip", label: "Download as ZIP", icon: "x-zip", type: "entry", actions: [] }
];
const editors = {
    text: { page: "page:x-filesystem:/pages/editor-text.js", label: "Open", icon: "x-preview", extensions: ["txt", "txt.aes", "md"] },
    image: { page: "page:x-filesystem:/pages/editor-image.js", label: "Open", icon: "x-preview", extensions: ["png", "png.aes"] },
    iframe: { page: "page:x-filesystem:/pages/editor-iframe.js", label: "Open", icon: "x-preview", extensions: ["pdf"] }
};
const testConfig = {app:{baseUrl:"https://example.test/"}, xshell:{assets:{path:"/_assets/xshell"}}};
const testResolver = {resolve(id) {
    assert.equal(id, "esm:/_assets/xshell/utils/connection.js");
    return {url:new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/utils/connection.js", import.meta.url).href};
}};

function createServices(values = {}) {
    // Model the owning Services context while recording only dependencies providers actually request.
    const resolved = [];
    const services = {resolved, resolve(name) { resolved.push(name); if (Object.hasOwn(values, name)) return values[name]; throw new Error(`Unexpected Service '${name}'.`); }};
    return services;
}

function createPreferences(initial = [], events = []) {
    // Model Preferences records with structured-clone boundaries and observable writes for focused Service tests.
    const values = new Map(initial.map(([key, value]) => [key, structuredClone(value)]));
    const calls = {set: 0, delete: 0};
    return {
        calls,
        async set(key, value) { calls.set++; events.push(`preferences.set:${key}`); values.set(key, structuredClone(value)); },
        async get(key, defaultValue) { return values.has(key) ? structuredClone(values.get(key)) : defaultValue; },
        async delete(key) { calls.delete++; events.push(`preferences.delete:${key}`); values.delete(key); },
        async list(prefix = "") {
            return [...values].filter(([key]) => key.startsWith(prefix)).map(([name, value], index) => ({
                id: `preference-${index}`,
                name,
                label: name,
                revision: 1,
                value: structuredClone(value)
            }));
        }
    };
}

function createRuntime(providers, services = {}, diagnostics = logger) {
    // Build scheme-dispatched providers beside a global Resolver and Loader with no Filesystem category.
    const jsonValidator = new JsonValidator();
    const serviceScope = createServices({jsonValidator, authFetch:new AuthFetch({}), ...services});
    const config = {
        app: { basePath: "", baseUrl: new URL("../../", import.meta.url).href },
        xshell: { assets: { path: "/_assets/xshell" }, resolver: {} }
    };
    const resolver = new Resolver({config});
    const xshellRuntimeUrl = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/xshell", import.meta.url).href;
    const loader = new Loader({resolver, bus: {emit() {}}, services}, {
        appBasePath: xshellRuntimeUrl,
        xshellAssetsPath: "",
        componentLazy: null
    });
    return {
        config,
        resolver,
        loader,
        serviceScope,
        filesystems: new Filesystems({logger: diagnostics, config, jsonValidator, preferences: services.preferences, resolver: testResolver, services: serviceScope}, {providers})
    };
}

function createConnectionTestRuntime() {
    // Record the temporary provider lifecycle separately from storage, domain events, and diagnostics.
    const calls = [];
    const events = [];
    const diagnostics = [];
    const root = {path: "/", type: "directory"};
    const probe = {calls, getEntry: () => root};
    const implementation = "data:text/javascript," + encodeURIComponent(`export default class {
        static optionsDefinition = {
            schema: {type: "object", required: ["path"], properties: {path: {type: "string", pattern: "^/"}}},
            parseUrl(url) { return {path: url.slice(6)}; },
            getUrl({path}) { return "probe:" + path.replace(/\\/$/, ""); }
        };
        static authentication = "optional";
        static getCacheKey(url) { return url; }
        constructor({probe}, options, transport) {
            this.probe = probe;
            probe.calls.push(["construct", options, transport.authenticated]);
            if (probe.constructorError) throw probe.constructorError;
        }
        start() {
            this.probe.calls.push(["start"]);
            if (this.probe.startError) throw this.probe.startError;
        }
        getEntry(path, {signal}) {
            this.probe.calls.push(["getEntry", path]);
            return this.probe.getEntry(signal);
        }
        dispose() {
            this.probe.calls.push(["dispose"]);
            if (this.probe.disposeError) throw this.probe.disposeError;
        }
        saveFile() { this.probe.calls.push(["saveFile"]); }
        createDirectory() { this.probe.calls.push(["createDirectory"]); }
        delete() { this.probe.calls.push(["delete"]); }
    }`);
    const preferences = createPreferences([["x-filesystem:filesystem:work", {name: "work", provider: "probe", connection:"work:files", options: {}}]]);
    const filesystems = new Filesystems({config: testConfig, jsonValidator: new JsonValidator(), preferences, resolver: testResolver,
        services: createServices({probe}), bus: {emit(...args) { events.push(args); }},
        logger: {debug(...args) { diagnostics.push(args); }, error(...args) { diagnostics.push(args); }}
    }, {providers: {probe: {implementation, options: {path: "/default/"}}}});
    const testConnection = (options = {}, connection = "work:unsaved", control) => filesystems.test("probe", options, connection, control);
    return {filesystems, calls, events, preferences, diagnostics, probe, testConnection};
}

function createController(options = {commands, editors}) {
    // Create a focused controller harness with real editor selection and captured navigation.
    const state = structuredClone(filesystemDefinition.state);
    state.src = "mem:";
    const navigationCalls = [];
    const contextMenuCalls = [];
    const filesystemOpenCalls = [];
    const jsonValidator = new JsonValidator();
    const filesystems = new Filesystems({logger, config: testConfig, jsonValidator, services: createServices({jsonValidator})}, options);
    filesystems.open = async url => { filesystemOpenCalls.push(url); return {url}; };
    const eventHandlers = {};
    const host = {
        shadowRoot: {
            querySelector(selector) {
                if (selector === "x-contextmenu") return { open(options) { contextMenuCalls.push(options); } };
                return null;
            }
        }
    };
    const controller = filesystemDefinition.controller({
        state,
        events: { on(target, event, handler) { eventHandlers[event] = handler; } },
        navigation: { navigate(options) { navigationCalls.push(options); } },
        getPage() { return { id: "filesystem-page" }; },
        host,
        dialog: {},
        tasks: {},
        resolver: {},
        filesystems
    });
    return { state, controller, navigationCalls, contextMenuCalls, filesystemOpenCalls, eventHandlers };
}

test("shared filesystem helpers preserve virtual paths, wildcard matching, and abort behavior", () => {
    // Exercise the provider-independent semantics now shared by the base and concrete providers.
    assert.equal(parentPath("/"), "/");
    assert.equal(parentPath("/file.txt"), "/");
    assert.equal(parentPath("/folder/file.txt"), "/folder");
    assert.throws(() => parentPath("relative/file.txt"), /Invalid filesystem path/);

    assert.equal(matchesPattern("anything.txt", null), true);
    assert.equal(matchesPattern("anything.txt", "*"), true);
    assert.equal(matchesPattern("file1.txt", "file?.txt"), true);
    assert.equal(matchesPattern("file12.txt", "file?.txt"), false);
    assert.equal(matchesPattern("item7", "item#"), true);
    assert.equal(matchesPattern("itemx", "item#"), false);
    assert.equal(matchesPattern("file[1].txt", "file[1].txt"), true);
    assert.equal(matchesPattern("file1.txt", "file[1].txt"), false);
    assert.throws(() => matchesPattern("file.txt", 1), /pattern must be a string or null/);

    const controller = new AbortController();
    assert.doesNotThrow(() => checkAbort(controller.signal));
    controller.abort();
    assert.throws(() => checkAbort(controller.signal), error => error?.name === "AbortError");
    assert.throws(() => checkAbort({aborted: true}), error => error?.name === "AbortError");
});

test("Filesystems.open resolves and imports providers locally", async () => {
    // Prove parsed options override cloned defaults and the canonical URL reaches direct construction.
    const implementation = "data:text/javascript," + encodeURIComponent(`export default class Implementation {
        static optionsDefinition = {
            schema: {type: "object", required: ["scheme", "resource"], properties: {scheme: {type: "string"}, tag: {type: "string"}, resource: {type: "string"}}, additionalProperties: false},
            parseUrl(url) { if (!this.schema) throw new Error("missing descriptor context"); const separator = url.indexOf(":"); return {scheme: url.slice(0, separator).toLowerCase(), resource: url.slice(separator + 1)}; },
            getUrl(options) { if (!this.schema) throw new Error("missing descriptor context"); return options.scheme + ":" + options.resource.toLowerCase(); }
        };
        constructor(services, options, transport) { this.options = structuredClone(options); this.url = Implementation.optionsDefinition.getUrl(options); this.authenticated = transport.authenticated; options.tag = "provider mutation"; }
    }`);
    const providerOptions = {tag: "configured", resource: "authored"};
    const jsonValidator = new JsonValidator();
    const filesystems = new Filesystems({logger, config: testConfig, jsonValidator, services: createServices({jsonValidator})}, {
        providers: {test: {implementation, options: providerOptions}}
    });
    providerOptions.tag = "changed";

    const instance = await filesystems.open("test:DEMO");
    const second = await filesystems.open("test:DEMO");
    assert.deepEqual(instance.options, {tag: "configured", scheme: "test", resource: "DEMO"});
    assert.equal(instance.url, "test:demo");
    assert.equal(instance.authenticated, false);
    assert.notStrictEqual(instance, second);
    assert.deepEqual(providerOptions, {tag: "changed", resource: "authored"});
    for (const value of [null, undefined, "", "   ", 0, false, {}, []]) {
        await assert.rejects(() => filesystems.open(value), { name: "TypeError", message: "Filesystem URL must be a non-empty string." });
    }
    await assert.rejects(() => filesystems.open("unknown:missing"), /Filesystem provider not found: unknown:missing/);
});

test("Filesystems contract exposes named management, URL projection, testing, and opening operations", () => {
    // Validate the public methods through the shared Service contract vocabulary.
    const result = new JsonValidator().validate(FilesystemsContract, ContractSchema);
    assert.equal(result.valid, true, JSON.stringify(result.errors));
    assert.deepEqual(Object.keys(FilesystemsContract.methods), [
        "listProviders", "listDefinitions", "getDefinition", "saveDefinition", "removeDefinition", "openNamed", "getUrl", "test", "open", "getEditor"
    ]);
    assert.equal("openEditor" in Filesystems.prototype, false);
    assert.deepEqual(Object.keys(FilesystemsContract.events), ["filesystems:definitions-changed"]);
    assert.deepEqual(Object.keys(FilesystemsContract.events["filesystems:definitions-changed"].detail), ["name", "action"]);
    assert.deepEqual(FilesystemsContract.events["filesystems:definitions-changed"].detail.action.schema.enum, ["saved", "removed"]);
});

test("Filesystems.test uses the selected transport and an uncached instance without storage, events, or mutations", async () => {
    // Prime both caches with the test URL and verify neither cached provider is used or replaced.
    const {filesystems, calls, testConnection, preferences, events, diagnostics} = createConnectionTestRuntime();
    const named = await filesystems.openNamed("work");
    const raw = await filesystems.open("probe:/default");
    assert.notStrictEqual(named, raw);
    const result = await testConnection();
    assert.deepEqual(result, {success: true, url: "probe:/default", duration: result.duration});
    assert.equal(new JsonValidator().validate(result, FilesystemsContract.methods.test.returns.schema).valid, true);
    assert.strictEqual(await filesystems.openNamed("work"), named);
    assert.strictEqual(await filesystems.open("probe:/default"), raw);
    assert.deepEqual(calls, [
        ["construct", {path: "/default/"}, true], ["construct", {path: "/default"}, false],
        ["construct", {path: "/default/"}, true], ["start"], ["getEntry", "/"], ["dispose"]
    ]);
    assert.deepEqual(preferences.calls, {set: 0, delete: 0});
    assert.deepEqual(events, []);
    assert.doesNotMatch(JSON.stringify(diagnostics), /form-secret|stored/u);

    // An uncached URL stays uncached after a test and can be opened through the normal instance path.
    calls.length = 0;
    assert.equal((await testConnection({path: "/fresh/"})).url, "probe:/fresh");
    await filesystems.open("probe:/fresh");
    assert.deepEqual(calls.map(call => call[0]), ["construct", "start", "getEntry", "dispose", "construct"]);
});

test("Filesystems.test rejects invalid providers, options, unsafe URLs, and references before opening", async () => {
    const {filesystems, calls, testConnection, diagnostics} = createConnectionTestRuntime();
    const validator = new JsonValidator();
    for (const [result, message] of [
        [await filesystems.test("", {}), "Select a configured filesystem provider."],
        [await filesystems.test("named", {}), "Select a configured filesystem provider."],
        [await filesystems.test("unknown-secret", {}), "Select a configured filesystem provider."],
        [await testConnection(null), "Filesystem provider options are invalid."],
        [await testConnection({path: "relative-secret"}), "Filesystem provider options are invalid."],
        [await testConnection({path: "//user:password@example.test"}), "Filesystem provider options are invalid."],
        [await testConnection({}, "work:"), "Filesystem Connection reference is invalid."],
        [await testConnection({}, {token: 12}), "Filesystem Connection reference is invalid."]
    ]) {
        assert.deepEqual(result, {success: false, error: message, duration: result.duration});
        assert.equal(validator.validate(result, FilesystemsContract.methods.test.returns.schema).valid, true);
    }
    assert.deepEqual(calls, []);
    assert.deepEqual(diagnostics, []);
});

test("Filesystems.test sanitizes provider failures and disposes every constructed instance", async () => {
    const {calls, testConnection, diagnostics, probe} = createConnectionTestRuntime();
    const privateError = new Error("server details include form-secret");
    for (const stage of ["constructorError", "startError"]) {
        calls.length = 0;
        probe[stage] = privateError;
        const result = await testConnection();
        assert.equal(result.error, "Unable to initialize the filesystem provider.");
        assert.deepEqual(calls.map(call => call[0]), stage === "startError" ? ["construct", "start", "dispose"] : ["construct"]);
        delete probe[stage];
    }

    // An inaccessible root, missing entry, or non-root directory cannot pass the test.
    for (const entry of [privateError, null, [], {}, {type: "directory"}, {path: "/other", type: "directory"}, {path: "/", type: "file"}]) {
        calls.length = 0;
        probe.getEntry = () => {
            if (entry instanceof Error) throw entry;
            return entry;
        };
        const result = await testConnection();
        assert.equal(result.success, false);
        assert.equal(result.error, entry === privateError ? "Unable to access the filesystem root directory." : "The filesystem root is missing or is not a directory.");
        assert.deepEqual(calls.slice(1), [["start"], ["getEntry", "/"], ["dispose"]]);
    }

    probe.getEntry = () => ({path: "/", type: "directory"});
    probe.disposeError = privateError;
    assert.equal((await testConnection()).error, "Unable to dispose of the temporary filesystem.");
    assert.deepEqual(diagnostics, []);
});

test("Filesystems.test observes caller cancellation and a bounded root timeout", async t => {
    const {calls, testConnection, probe} = createConnectionTestRuntime();
    const cancelled = new AbortController();
    cancelled.abort(new Error("private abort reason"));
    assert.equal((await testConnection({}, undefined, {signal: cancelled.signal})).error, "Filesystem test was cancelled.");
    assert.deepEqual(calls, []);

    // Drive both signals while the provider is reading the root and verify cleanup finishes before the result.
    const timeout = new AbortController();
    const timeoutFactory = t.mock.method(AbortSignal, "timeout", () => timeout.signal);
    for (const [controller, name, message] of [
        [new AbortController(), "AbortError", "Filesystem test was cancelled."],
        [timeout, "TimeoutError", "Filesystem test timed out."]
    ]) {
        calls.length = 0;
        const lookup = Promise.withResolvers();
        probe.getEntry = signal => new Promise((resolve, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason), {once: true});
            lookup.resolve();
        });
        const control = controller === timeout ? undefined : {signal: controller.signal};
        const pending = testConnection({}, undefined, control);
        await lookup.promise;
        controller.abort(new DOMException("private abort reason", name));
        assert.equal((await pending).error, message);
        assert.deepEqual(calls.slice(1), [["start"], ["getEntry", "/"], ["dispose"]]);
    }
    assert.deepEqual(timeoutFactory.mock.calls.map(call => call.arguments), [[10000], [10000]]);
});

test("Filesystems.test reads root metadata through each bundled provider", async t => {
    // Stub the browser APIs at their boundaries while leaving provider root lookup in place.
    const root = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/x-filesystem/providers/", import.meta.url);
    const config = {app:{basePath:"/admin/"}, xshell:{assets:{path:"/_assets/xshell"}}};
    const urls = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/utils/storage-names.js", import.meta.url);
    const {filesystems} = createRuntime({
        http: {implementation: new URL("filesystem-http.js", root).href, options: {scheme: "http"}},
        https: {implementation: new URL("filesystem-http.js", root).href, options: {scheme: "https"}},
        mem: {implementation: new URL("filesystem-mem.js", root).href},
        opfs: {implementation: new URL("filesystem-opfs.js", root).href},
        file: {implementation: new URL("filesystem-file.js", root).href}
    }, {config, profiles:{current:{id:"work"}}, resolver:{resolve(key) {
        assert.equal(key, "esm:/_assets/xshell/utils/storage-names.js");
        return {url:urls.href};
    }}});
    const handle = {kind: "directory"};
    const getDirectoryHandle = t.mock.fn(async () => handle);
    const getDirectory = t.mock.fn(async () => ({getDirectoryHandle}));
    const selectDirectory = t.mock.fn(async () => handle);
    Object.defineProperty(navigator, "storage", {configurable: true, value: {getDirectory}});
    Object.defineProperty(globalThis, "showDirectoryPicker", {configurable: true, value: selectDirectory});
    t.after(() => {
        delete navigator.storage;
        delete globalThis.showDirectoryPicker;
    });
    const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({path: "/files", type: "directory"}));

    const cases = [
        ["http", {host: "example.test", path: "/files"}, "http://example.test/files"],
        ["https", {host: "example.test", path: "/files"}, "https://example.test/files"],
        ["mem", {instance: "test"}, "mem:test"], ["opfs", {}, "opfs:"], ["file", {isReadonly: true}, "file:"]
    ];
    for (const [provider, options, url] of cases) {
        const result = await filesystems.test(provider, options);
        assert.deepEqual(result, {success: true, url, duration: result.duration});
    }
    assert.equal(getDirectory.mock.callCount(), 1);
    assert.deepEqual(getDirectoryHandle.mock.calls.map(call => call.arguments), [["%2Fadmin:xshell-opfs@work", {create:true}]]);
    assert.deepEqual(selectDirectory.mock.calls.map(call => call.arguments), [[{mode: "read"}]]);
    for (const {arguments: [url, request]} of fetch.mock.calls) {
        assert.equal(url.pathname, "/files");
        assert.equal(request.method, "GET");
        assert.equal(request.headers.get("Accept"), "application/vnd.dprojects.fs.entry+json");
        assert.ok(request.signal instanceof AbortSignal);
    }

    // Neither a denied remote root nor a cancelled picker may expose its diagnostic details.
    fetch.mock.mockImplementation(async () => new Response(null, {status: 403, statusText: "Private server response"}));
    assert.equal((await filesystems.test("https", {host: "example.test"})).error, "Unable to access the filesystem root directory.");
    selectDirectory.mock.mockImplementation(async () => { throw new DOMException("Private picker details", "AbortError"); });
    assert.equal((await filesystems.test("file", {})).error, "Filesystem test was cancelled.");
});

test("Filesystems.getUrl generates canonical URLs from validated built-in provider options", async () => {
    // Use the same scheme registrations as the filesystem module.
    const root = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/x-filesystem/providers/", import.meta.url);
    const http = new URL("filesystem-http.js", root).href;
    const {filesystems} = createRuntime({
        http: {implementation: http, options: {scheme: "http"}},
        https: {implementation: http, options: {scheme: "https", host: "default.example.test"}},
        mem: {implementation: new URL("filesystem-mem.js", root).href},
        opfs: {implementation: new URL("filesystem-opfs.js", root).href},
        file: {implementation: new URL("filesystem-file.js", root).href}
    });

    assert.equal(await filesystems.getUrl("https", {path: "/files/"}), "https://default.example.test/files");
    const options = Object.freeze({host: "other.example.test:8080", path: "/documents/", isReadonly: true});
    assert.equal(await filesystems.getUrl("http", options), "http://other.example.test:8080/documents");
    assert.deepEqual(options, {host: "other.example.test:8080", path: "/documents/", isReadonly: true});
    assert.equal(await filesystems.getUrl("mem", {}), "mem:");
    assert.equal(await filesystems.getUrl("mem", {instance: "preview"}), "mem:preview");
    assert.equal(await filesystems.getUrl("opfs", {}), "opfs:");
    assert.equal(await filesystems.getUrl("file", {}), "file:");

    for (const id of ["", "  ", null, []]) await assert.rejects(filesystems.getUrl(id, {}), /provider must be a non-empty string/u);
    await assert.rejects(filesystems.getUrl("named", {}), /provider not found: named/u);
    await assert.rejects(filesystems.getUrl("missing", {}), /provider not found: missing/u);
    await assert.rejects(filesystems.getUrl("http", null), /options must be a non-null object/u);
    await assert.rejects(filesystems.getUrl("http", {}), /Invalid Filesystem provider options/u);
    await assert.rejects(filesystems.getUrl("https", {path: "relative"}), /Invalid Filesystem provider options/u);
    await assert.rejects(filesystems.getUrl("https", {credentials: {token: "private"}}), /Invalid Filesystem provider options/u);
    await assert.rejects(filesystems.getUrl("http", {scheme: "https", host: "example.test"}), /generated a URL for a different provider/u);
    await assert.rejects(filesystems.getUrl("https", {host: "user:private@example.test"}), /Invalid HTTP filesystem host/u);
    await assert.rejects(filesystems.getUrl("mem", {instance: "//user:private@example.test"}), {
        message: "Filesystem preview URLs cannot contain credentials."
    });
});

test("Filesystems.getUrl clones options and stays outside runtime and persistence", async () => {
    // A provider projection may mutate its private options without affecting the caller or defaults.
    const implementation = "data:text/javascript," + encodeURIComponent(`export default class {
        static optionsDefinition = {
            schema: {type: "object", required: ["root", "path"], properties: {root: {type: "string"}, path: {type: "object"}}},
            getUrl(options) {
                const url = "preview:" + options.root + "/" + options.path.name;
                options.path.name = "changed";
                return url;
            }
        };
        static getCacheKey() { throw new Error("preview must not access the runtime cache"); }
        constructor() { throw new Error("preview must not construct an instance"); }
    }`);
    const jsonValidator = new JsonValidator();
    const preferences = createPreferences();
    const services = createServices();
    const events = [];
    const filesystems = new Filesystems({logger, config: testConfig, jsonValidator, preferences, resolver: testResolver, services,
        bus: {emit(...args) { events.push(args); }}}, {
        providers: {preview: {implementation, options: {root: "default", path: {name: "defaultPath"}}}}
    });
    const options = {path: {name: "supplied"}};
    assert.equal(await filesystems.getUrl("preview", options), "preview:default/supplied");
    assert.deepEqual(options, {path: {name: "supplied"}});
    assert.equal(await filesystems.getUrl("preview", {}), "preview:default/defaultPath");
    assert.deepEqual(preferences.calls, {set: 0, delete: 0});
    assert.deepEqual(services.resolved, []);
    assert.deepEqual(events, []);
});

test("Filesystems emits definition changes only after successful save and removal persistence", async () => {
    // Publish exact domain-only payloads without announcing validation failures or missing removals.
    const notifications = [];
    const bus = {emit(type, detail) { notifications.push({type, detail:structuredClone(detail)}); }};
    const preferences = createPreferences();
    const jsonValidator = new JsonValidator();
    const implementation = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/x-filesystem/providers/filesystem-http.js", import.meta.url).href;
    const filesystems = new Filesystems({logger, bus, config: testConfig, jsonValidator, preferences, resolver: testResolver, services: createServices({jsonValidator})}, {
        providers: {https: {implementation, options: {scheme: "https"}}}
    });

    await filesystems.saveDefinition({name: "work", provider: "https", options: {host: "example.test"}});
    assert.deepEqual(notifications, [{type:"filesystems:definitions-changed", detail:{name:"work", action:"saved"}}]);

    await assert.rejects(() => filesystems.saveDefinition({name: "invalid", provider: "https", options: {path: "/missing-host"}}), /Invalid Filesystem provider options/u);
    assert.equal(notifications.length, 1);

    const originalDelete = preferences.delete.bind(preferences);
    preferences.delete = async () => { throw new Error("Preferences delete failed."); };
    await assert.rejects(() => filesystems.removeDefinition("work"), /Preferences delete failed/u);
    assert.equal(notifications.length, 1);
    preferences.delete = originalDelete;

    await filesystems.removeDefinition("work");
    assert.deepEqual(notifications[1], {type:"filesystems:definitions-changed", detail:{name:"work", action:"removed"}});
    await filesystems.removeDefinition("missing");
    assert.equal(notifications.length, 2);
});

test("Filesystems suppresses failed-mutation events and isolates committed persistence from notification and logger failures", async t => {
    // Failed Preferences writes emit no domain event.
    const notifications = [];
    const bus = {emit(type, detail) { notifications.push({type, detail:structuredClone(detail)}); }};
    const preferences = createPreferences();
    const jsonValidator = new JsonValidator();
    const implementation = "data:text/javascript," + encodeURIComponent(`export default class Implementation {
        static optionsDefinition = {
            schema: {type: "object", required: ["scheme", "resource"], properties: {scheme: {const: "secure"}, resource: {type: "string"}}, additionalProperties: false},
            parseUrl(url) { return {scheme: "secure", resource: url.slice(url.indexOf(":") + 1)}; },
            getUrl(options) { return options.scheme + ":" + options.resource; }
        };
        constructor(services, options, transport) { this.url = Implementation.optionsDefinition.getUrl(options); this.authenticated = transport.authenticated; }
    }`);
    const options = {providers: {secure: {implementation, options: {scheme: "secure"}}}};
    const filesystems = new Filesystems({logger, bus, config: testConfig, jsonValidator, preferences, resolver: testResolver, services: createServices({jsonValidator})}, options);
    const definition = {name: "work", provider: "secure", options: {resource: "documents"}};

    const originalPreferenceSet = preferences.set.bind(preferences);
    preferences.set = async () => { throw new Error("Preferences write failed."); };
    await assert.rejects(() => filesystems.saveDefinition(definition), /Preferences write failed/u);
    assert.deepEqual(notifications, []);
    preferences.set = originalPreferenceSet;

    // A throwing listener is reported after commit without changing save, cache invalidation, or removal success.
    const throwingPreferences = createPreferences();
    const throwingBus = {emit() { throw new Error("Listener failed."); }};
    const {logger: recordingLogger, calls: {warn: warning}} = await createThrowingLogger(t);
    const resilient = new Filesystems({logger: recordingLogger, bus:throwingBus, config:testConfig, jsonValidator,
        preferences:throwingPreferences, resolver:testResolver, services:createServices({jsonValidator})}, options);
    await resilient.saveDefinition(definition);
    const cached = await resilient.openNamed("work");
    await resilient.saveDefinition({...definition, label:"Updated"});
    assert.notStrictEqual(await resilient.openNamed("work"), cached);
    await resilient.removeDefinition("work");
    assert.deepEqual(await resilient.listDefinitions(), []);
    assert.deepEqual(warning.mock.calls.map(call => call.arguments), ["saved", "saved", "removed"]
        .map(action => ["Filesystems: change notification failed", {action}]));
});

test("Filesystems.listProviders exposes sorted cloned management metadata only", async () => {
    // Discover configured providers without leaking implementation details or mutable internal configuration.
    const jsonValidator = new JsonValidator();
    const httpImplementation = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/x-filesystem/providers/filesystem-http.js", import.meta.url).href;
    const memImplementation = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/x-filesystem/providers/filesystem-mem.js", import.meta.url).href;
    const filesystems = new Filesystems({logger, config: testConfig, jsonValidator, services: createServices({jsonValidator})}, {
        providers: {
            https: {label: "HTTPS filesystem", icon: "x-lock", description: "Secure server", implementation: httpImplementation, options: {scheme: "https"}},
            mem: {implementation: memImplementation},
            http: {label: "HTTP filesystem", icon: "x-link", description: "HTTP server", implementation: httpImplementation, options: {scheme: "http"}}
        }
    });

    const providers = await filesystems.listProviders();
    assert.deepEqual(providers.map(provider => [provider.id, provider.label]), [
        ["http", "HTTP filesystem"], ["https", "HTTPS filesystem"], ["mem", "mem"]
    ]);
    assert.deepEqual(providers.map(provider => provider.authentication), ["optional", "optional", "none"]);
    assert.deepEqual(providers.map(provider => provider.defaults), [{scheme: "http"}, {scheme: "https"}, {}]);
    assert.deepEqual(providers.map(({icon, description}) => [icon, description]), [
        ["x-link", "HTTP server"], ["x-lock", "Secure server"], [undefined, undefined]
    ]);
    assert.deepEqual(Object.keys(providers[0]).sort(), ["authentication", "defaults", "description", "icon", "id", "label", "optionsSchema"]);
    assert.equal(providers[0].optionsSchema.properties.scheme.enum.includes("https"), true);
    assert.equal(Object.hasOwn(providers[0], "implementation"), false);

    providers[0].defaults.scheme = "https";
    providers[0].optionsSchema.properties.scheme.enum.push("ftp");
    const again = await filesystems.listProviders();
    assert.deepEqual(again[0].defaults, {scheme: "http"});
    assert.equal(again[0].optionsSchema.properties.scheme.enum.includes("ftp"), false);
});

test("Filesystems saves, lists, replaces, and validates named definitions", async () => {
    // Persist only the domain shape after provider validation while keeping caller and returned objects isolated.
    const preferences = createPreferences();
    const jsonValidator = new JsonValidator();
    const implementation = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/x-filesystem/providers/filesystem-http.js", import.meta.url).href;
    const filesystems = new Filesystems({logger, config: testConfig, jsonValidator, preferences, services: createServices({jsonValidator})}, {
        providers: {https: {implementation, options: {scheme: "https"}}}
    });
    const input = {
        name: "work",
        label: "Work Files",
        description: " Company documents ",
        provider: "HTTPS",
        options: {host: "files.example.com", path: "/documents", isReadonly: true}
    };
    const inputSnapshot = structuredClone(input);

    await filesystems.saveDefinition(input);
    assert.deepEqual(input, inputSnapshot);
    assert.equal(preferences.calls.set, 1);
    assert.deepEqual(await filesystems.listDefinitions(), [{
        name: "work",
        label: "Work Files",
        description: "Company documents",
        provider: "https",
        connection: null,
        source: "preferences",
        options: {host: "files.example.com", path: "/documents", isReadonly: true}
    }]);

    const returned = await filesystems.listDefinitions();
    returned[0].description = "changed";
    returned[0].options.host = "changed.example.com";
    const unchanged = (await filesystems.listDefinitions())[0];
    assert.equal(unchanged.description, "Company documents");
    assert.equal(unchanged.options.host, "files.example.com");

    await filesystems.saveDefinition({name: "work", provider: "https", options: {host: "updated.example.com", path: "/"}});
    await filesystems.saveDefinition({name: "alpha", label: "Alpha", description: "   ", provider: "https", options: {host: "alpha.example.com"}});
    const updated = await filesystems.listDefinitions();
    assert.deepEqual(updated.map(definition => definition.name), ["alpha", "work"]);
    assert.equal(updated[0].description, "");
    assert.equal(updated[1].label, "");
    assert.equal(updated[1].description, "");
    assert.equal(updated[1].options.host, "updated.example.com");
    assert.equal((await filesystems.getDefinition("work")).label, "");
    await filesystems.saveDefinition({...input, label: "   "});
    assert.equal((await filesystems.getDefinition("work")).label, "");

    const writeCount = preferences.calls.set;
    for (const invalidName of ["", "bad name", "-leading", "slash/name"]) {
        await assert.rejects(() => filesystems.saveDefinition({name: invalidName, provider: "https", options: {host: "example.com"}}), /definition name is invalid/);
    }
    await assert.rejects(() => filesystems.saveDefinition({name: "unknown", provider: "missing", options: {}}), /provider not found: missing/);
    await assert.rejects(() => filesystems.saveDefinition({name: "invalid", provider: "https", options: {path: "/missing-host"}}), /Invalid Filesystem provider options/);
    await assert.rejects(() => filesystems.saveDefinition({name: "mismatch", provider: "https", options: {scheme: "http", host: "example.com"}}), /different provider/);
    await assert.rejects(() => filesystems.saveDefinition({name: "null-options", provider: "https", options: null}), /options must be a non-null object/);
    await assert.rejects(() => filesystems.saveDefinition({name: "invalid-description", description: 123, provider: "https", options: {host: "example.com"}}), /description must be a string/);
    assert.equal(preferences.calls.set, writeCount);
});

test("configured and stored registrations coexist and conflicting stored data is preserved", async () => {
    const definition = {name:"documents", provider:"https", options:{host:"stored.test"}};
    const key = "x-filesystem:filesystem:";
    const preferences = createPreferences([[key + definition.name, definition], [key + "old", {...definition, name:"old"}]]);
    const services = createServices();
    const dependencies = {logger, config:testConfig, jsonValidator:new JsonValidator(), resolver:testResolver, preferences, services};
    const implementation = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/x-filesystem/providers/filesystem-http.js", import.meta.url).href;
    const providers = {https:{implementation, options:{scheme:"https"}}};
    const definitions = {documents:{provider:"https", connection:"work:files", options:{host:"configured.test"}}};
    const filesystems = new Filesystems(dependencies, {providers, definitions});
    assert.deepEqual((await filesystems.listDefinitions()).map(({name, source, connection, conflict}) => [name, source, connection, conflict]),
        [["documents", "configured", "work:files", true], ["old", "preferences", null, undefined]]);
    const instance = await filesystems.openNamed("documents");
    assert.equal(instance.url, "https://configured.test/");
    assert.equal(await filesystems.open("named:documents"), instance);
    await assert.rejects(filesystems.saveDefinition(definition), /configured and read-only/);
    await assert.rejects(filesystems.removeDefinition("documents"), /configured and read-only/);
    assert.deepEqual(await preferences.get(key + definition.name), definition);
    assert.deepEqual(preferences.calls, {set:0, delete:0});
    const withoutConfiguration = new Filesystems(dependencies, {providers});
    assert.equal((await withoutConfiguration.openNamed("documents")).url, "https://stored.test/");
    assert.deepEqual(services.resolved, []);
});

test("Filesystems validates reference syntax and provider capabilities before execution", async () => {
    const implementation = "data:text/javascript," + encodeURIComponent(`export default class {
        static authentication = "required";
        static optionsDefinition = {schema:{type:"object"}, parseUrl() { return {}; }, getUrl() { return "secure:"; }};
        constructor(_services, _options, transport) { this.transport = transport; }
    }`);
    const optional = implementation.replace(encodeURIComponent('static authentication = "required";'),
        encodeURIComponent('static authentication = "optional";'));
    const mem = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/x-filesystem/providers/filesystem-mem.js", import.meta.url).href;
    const key = "x-filesystem:filesystem:";
    const stored = {name:"ordinary", provider:"secure", options:{}};
    const preferences = createPreferences([[key + stored.name, stored], [key + "stale", {name:"stale", provider:"missing", options:{}}]]);
    const captured = [];
    const authFetch = {async fetch(url, init) { captured.push([url, init]); }};
    const {filesystems, serviceScope} = createRuntime({secure:{implementation}, mem:{implementation:mem}},
        {preferences, authFetch});
    const definition = {name:"work", provider:"secure"};
    for (const connection of ["work:", "Work:files", "work:files:extra", false, {}, 1]) {
        await assert.rejects(filesystems.saveDefinition({...definition, connection}), /Connection reference must be/);
    }
    await assert.rejects(filesystems.saveDefinition({...definition, options:{connection:"work:files"}}), /outside provider options/);
    await assert.rejects(filesystems.saveDefinition({...definition, provider:"mem", connection:"work"}), /does not support Vault authentication/);
    await assert.rejects(filesystems.saveDefinition(definition), /requires a Connection reference/);
    await assert.rejects(filesystems.open("secure:"), /requires a Connection reference/);
    const ordinary = createRuntime({secure:{implementation:optional}}, {preferences}).filesystems;
    assert.equal((await ordinary.getDefinition(stored.name)).connection, null);
    assert.equal((await ordinary.openNamed(stored.name)).transport.authenticated, false);
    assert.deepEqual(await preferences.get(key + stored.name), stored);
    await ordinary.saveDefinition({...stored, connection:""});
    assert.equal((await preferences.get(key + stored.name)).connection, null);

    await filesystems.saveDefinition({...definition, connection:"unprovisioned:files"});
    const {transport} = await filesystems.openNamed(definition.name);
    assert.equal(transport.authenticated, true);
    await filesystems.removeDefinition("stale");
    assert.equal(await filesystems.getDefinition("stale"), null);
    assert.deepEqual(serviceScope.resolved, []);
    await transport.request("https://files.test", {connection:"different", method:"POST"});
    assert.deepEqual(captured, [["https://files.test", {connection:"unprovisioned:files", method:"POST"}]]);
});

test("HTTP Filesystems bind the configured reference to all requests and never fall back to ordinary Fetch", async t => {
    const key = "x-filesystem:filesystem:";
    const options = {host:"files.test", path:"/docs"};
    const preferences = createPreferences([[key + "old", {name:"old", provider:"https", options}]]);
    const implementation = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/x-filesystem/providers/filesystem-http.js", import.meta.url).href;
    const native = t.mock.method(globalThis, "fetch", async () => Response.json({path:"/docs", type:"directory"}));
    let failure;
    const ordinary = new AuthFetch({});
    const request = t.mock.fn(async (url, init) => {
        if (init.connection === null) return ordinary.fetch(url, init);
        if (failure) throw failure;
        if (init.method === "PUT") {
            assert.equal(init.duplex, "half");
            assert.equal(await new Response(init.body).text(), "streamed");
            return Response.json({path:"/docs/file.txt", type:"file"});
        }
        if (url.pathname.endsWith(".txt")) return new Response("contents");
        return Response.json({path:"/docs", type:"directory"});
    });
    const {filesystems, serviceScope} = createRuntime({https:{implementation, options:{scheme:"https"}}}, {
        preferences, authFetch:{fetch:request}
    });
    for (const [name, connection] of [["first", "work:files"], ["second", "personal"], ["ordinary", null]]) {
        await filesystems.saveDefinition({name, provider:"https", connection, options});
    }
    const first = await filesystems.openNamed("first"), second = await filesystems.openNamed("second");
    const raw = await filesystems.open("https://files.test/docs");
    assert.notEqual(first, second);
    assert.notEqual(first, raw);
    assert.deepEqual(serviceScope.resolved, []);
    for (const filesystem of [raw, await filesystems.openNamed("old"), await filesystems.openNamed("ordinary")]) {
        assert.equal((await filesystem.getEntry("/")).type, "directory");
        assert.equal((await filesystem.getReadUrl("/file.txt")).url, "https://files.test/docs/file.txt");
    }
    const {signal} = new AbortController();
    await first.getEntry("/", {signal, connection:"wrong:files"});
    await second.getEntry("/");
    assert.equal(await new Response(await first.loadReadStream("/file.txt")).text(), "contents");
    const stream = new Blob(["streamed"]).stream();
    await first.saveFile("/file.txt", stream, {signal});
    const calls = request.mock.calls.map(({arguments:[url, init]}) => [url.href, init.connection, init.method, init.headers.get("Accept"), init.signal]);
    assert.deepEqual(calls, [
        ...Array.from({length:3}, () => ["https://files.test/docs", null, "GET", "application/vnd.dprojects.fs.entry+json", undefined]),
        ["https://files.test/docs", "work:files", "GET", "application/vnd.dprojects.fs.entry+json", signal],
        ["https://files.test/docs", "personal", "GET", "application/vnd.dprojects.fs.entry+json", undefined],
        ["https://files.test/docs/file.txt", "work:files", "GET", "*/*", undefined],
        ["https://files.test/docs/file.txt", "work:files", "PUT", "application/vnd.dprojects.fs.entry+json", signal]
    ]);
    await assert.rejects(first.getReadUrl("/file.txt"), /Direct read URLs are unsupported/);
    await assert.rejects(first.getEntry("/", {signal:AbortSignal.abort()}), {name:"AbortError"});
    for (const [code, diagnostic] of [["account-not-found", /Account does not exist/], ["connection-not-found", /No eligible/],
        ["connection-ambiguous", /Multiple Vault Connections/], ["connection-realm-mismatch", /outside the selected/]]) {
        failure = Object.assign(new Error("synthetic private detail"), {code});
        await assert.rejects(first.getEntry("/"), {code});
        const result = await filesystems.test("https", options, "work:files");
        assert.match(result.error, diagnostic);
        assert.doesNotMatch(result.error, /synthetic private detail/);
        assert.equal(request.mock.calls.at(-1).arguments[1].connection, "work:files");
    }
    failure = Object.assign(new Error("Vault is locked."), {code:"authentication-required"});
    assert.match((await filesystems.test("https", options, "work:files")).error, /Vault authentication failed/);
    assert.equal(native.mock.callCount(), 3);
    await filesystems.removeDefinition("first");
    assert.equal(await filesystems.getDefinition("first"), null);
    assert.equal((await filesystems.getDefinition("second")).connection, "personal");
    assert.ok(serviceScope.resolved.every(name => name === "authFetch"));
});

test("Filesystems.openNamed preserves options and caches by registration name", async () => {
    // Materialize named definitions directly so non-URL options survive and names remain independent identities.
    const preferences = createPreferences();
    const jsonValidator = new JsonValidator();
    const implementation = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/x-filesystem/providers/filesystem-http.js", import.meta.url).href;
    const filesystems = new Filesystems({logger, config: testConfig, jsonValidator, preferences, resolver: testResolver, services: createServices({jsonValidator})}, {
        providers: {https: {implementation, options: {scheme: "https"}}}
    });
    const options = {host: "files.example.com", path: "/documents", isReadonly: true};
    await filesystems.saveDefinition({name: "work", provider: "https", options});
    await filesystems.saveDefinition({name: "mirror", provider: "https", options});
    await filesystems.saveDefinition({name: "concurrent", provider: "https", options});

    const work = await filesystems.open("named:work");
    assert.equal(work.url, "https://files.example.com/documents");
    assert.equal(work.isReadonly, true);
    assert.strictEqual(await filesystems.openNamed("work"), work);
    assert.notStrictEqual(await filesystems.openNamed("mirror"), work);
    const [concurrentFirst, concurrentSecond] = await Promise.all([
        filesystems.open("named:concurrent"),
        filesystems.openNamed("concurrent")
    ]);
    assert.strictEqual(concurrentFirst, concurrentSecond);

    await filesystems.saveDefinition({name: "work", provider: "https", options: {...options, isReadonly: false}});
    const updated = await filesystems.openNamed("work");
    assert.notStrictEqual(updated, work);
    assert.equal(updated.isReadonly, false);

    const mirror = await filesystems.openNamed("mirror");
    await filesystems.removeDefinition("mirror");
    assert.equal((await filesystems.listDefinitions()).some(definition => definition.name === "mirror"), false);
    await preferences.set("x-filesystem:filesystem:mirror", {name: "mirror", label: "mirror", provider: "https", options});
    assert.equal((await filesystems.listDefinitions()).find(definition => definition.name === "mirror").description, "");
    assert.notStrictEqual(await filesystems.openNamed("mirror"), mirror);
    await assert.rejects(() => filesystems.openNamed("missing"), /Filesystem definition not found: missing/);
    await assert.rejects(() => filesystems.open("named:missing"), /Filesystem definition not found: missing/);
    for (const reference of ["named:", "named:invalid name"]) {
        await assert.rejects(() => filesystems.open(reference), {name: "TypeError", message: "Filesystem definition name is invalid."});
    }
});

test("Filesystems.openNamed evicts failed creation and retries with ordinary transport", async () => {
    // Exercise named in-flight sharing and failed-entry eviction independently from raw provider cache keys.
    const preferences = createPreferences();
    const providerUrl = new URL("./fixtures/filesystem-provider.mjs?case=named", import.meta.url).href;
    const provider = await import(providerUrl);
    provider.reset();
    const {filesystems} = createRuntime({test: {implementation: providerUrl}}, {preferences});
    const definition = {name: "retry", provider: "test", options: {scheme: "test", resource: "same"}};
    await filesystems.saveDefinition(definition);

    provider.failOnce();
    await assert.rejects(() => filesystems.openNamed("retry"), /Simulated Filesystem provider failure/);
    const retried = await filesystems.openNamed("retry");
    assert.equal(retried.number, 2);
    assert.deepEqual(provider.getCalls().map(call => call.authenticated), [false, false]);

    await filesystems.saveDefinition({name: "shared", provider: "test", options: {scheme: "test", resource: "shared"}});
    const [first, second] = await Promise.all([filesystems.openNamed("shared"), filesystems.openNamed("shared")]);
    assert.strictEqual(first, second);
    assert.equal(provider.getCalls().filter(call => call.url === "test:shared").length, 1);
});

test("Filesystems module exposes only the intended default implementation", async () => {
    // Expose only the Filesystems Service implementation.
    const module = await import("../../src/DProjects.XShell/Resources/DProjects.XShell/x-filesystem/services/filesystems.js");
    const source = readFileSync(new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/x-filesystem/services/filesystems.js", import.meta.url), "utf8");
    assert.deepEqual(Object.keys(module), ["default"]);
});

test("Filesystems.open preserves local provider memory identity semantics without Loader materialization", async t => {
    // Exercise scheme dispatch, direct import, validation, construction, and the domain-owned cache.
    const providerUrl = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/x-filesystem/providers/filesystem-mem.js", import.meta.url).href;
    const {resolver, loader, filesystems} = createRuntime({
        mem: {implementation: providerUrl, options: {instance: "configured"}}
    });

    const anonymousFirst = await filesystems.open("mem:");
    const anonymousSecond = await filesystems.open("mem:");
    const namedFirst = await filesystems.open("mem:demo");
    await namedFirst.saveFile("/shared.txt", "shared state");
    const namedAgain = await filesystems.open("mem:demo");
    const namedOther = await filesystems.open("mem:other");

    assert.notStrictEqual(anonymousFirst, anonymousSecond);
    assert.strictEqual(namedFirst, namedAgain);
    assert.notStrictEqual(namedFirst, namedOther);
    assert.deepEqual([anonymousFirst.url, namedFirst.url, namedOther.url], ["mem:", "mem:demo", "mem:other"]);
    assert.equal((await namedAgain.getEntry("/shared.txt")).length, 12);
    assert.equal(await namedOther.getEntry("/shared.txt"), null);
    assert.deepEqual(loader.registry, []);
    assert.equal(resolver.registry.some(item => item.resource.startsWith("filesystem:")), false);
    t.mock.method(console, "error", () => {});
    assert.equal(resolver.resolve("filesystem:mem:demo"), null);
    await assert.rejects(() => loader.load("filesystem:mem:demo"), { name: "ResourceError", code: "RESOURCE_NOT_FOUND" });
});

test("failed provider creation is logged with only the scheme, then evicted and retried", async t => {
    // Evict a failed provider-owned cache identity so a later open can retry construction.
    const providerUrl = new URL("./fixtures/filesystem-provider.mjs?case=retry", import.meta.url).href;
    const provider = await import(providerUrl);
    provider.reset();
    provider.failOnce();
    const {logger: recordingLogger, calls: {error: logged}} = await createThrowingLogger(t);
    const {filesystems, loader} = createRuntime({test: {implementation: providerUrl}}, {}, recordingLogger);

    await assert.rejects(() => filesystems.open("test:demo"), /Simulated Filesystem provider failure/);
    const value = await filesystems.open("test:demo");

    assert.equal(value.number, 2);
    assert.deepEqual(logged.mock.calls[0].arguments, ["Filesystems: provider initialization failed", {providerId: "test"}]);
    assert.deepEqual(provider.getCalls().map(call => call.url), ["test:demo", "test:demo"]);
    assert.deepEqual(loader.registry, []);
});

test("concurrent cached opens share one in-flight provider materialization", async () => {
    // Share one in-flight construction for the provider-defined cache identity.
    const providerUrl = new URL("./fixtures/filesystem-provider.mjs?case=concurrent", import.meta.url).href;
    const provider = await import(providerUrl);
    provider.reset();
    const {filesystems, loader} = createRuntime({test: {implementation: providerUrl}});

    const firstPromise = filesystems.open("test:demo");
    const secondPromise = filesystems.open("test:demo");
    await provider.waitForCallCount(1);
    assert.equal(provider.getCalls().length, 1);
    const [first, second] = await Promise.all([firstPromise, secondPromise]);

    assert.strictEqual(first, second);
    assert.equal(loader.registry.length, 0);
});

test("providers can define query-independent cache identity", async () => {
    // Let the implementation share query variants while passing the first complete URL to construction.
    const providerUrl = new URL("./fixtures/filesystem-provider.mjs?case=path-cache", import.meta.url).href;
    const provider = await import(providerUrl);
    provider.reset();
    const {filesystems, loader} = createRuntime({
        test: {implementation: providerUrl}
    });

    const first = await filesystems.open("test:demo?view=one");
    const second = await filesystems.open("test:demo?view=two");

    assert.strictEqual(first, second);
    assert.equal(loader.registry.length, 0);
    assert.deepEqual(provider.getCalls().map(call => call.url), ["test:demo?view=one"]);
});

test("Filesystems constructs from validated options without injecting the projected URL", async () => {
    // Verify construction receives URL-derived options and an ordinary request transport.
    const providerUrl = new URL("./fixtures/filesystem-provider.mjs?case=context", import.meta.url).href;
    const provider = await import(providerUrl);
    provider.reset();
    const {filesystems, loader} = createRuntime({test: {implementation: providerUrl, options: {tag: "configured"}}});

    await filesystems.open("test:demo");

    assert.deepEqual(loader.registry, []);
    assert.deepEqual(provider.getCalls().map(call => call.url), ["test:demo"]);
    assert.deepEqual(provider.getCalls().map(call => call.options), [{tag: "configured", scheme: "test", resource: "demo"}]);
    assert.deepEqual(provider.getCalls().map(call => call.authenticated), [false]);
});

test("Filesystems requires valid provider options definitions and resolves dependencies lazily", async () => {
    // Reject definition, schema, and option failures before construction, then expose only requested Services plus the owning context.
    for (const [optionsSource, expected] of [
        ["", /must define a static optionsDefinition object/],
        ["static optionsDefinition = null;", /invalid static optionsDefinition.*expected an object/],
        ["static optionsDefinition = [];", /invalid static optionsDefinition.*expected an object/],
        ["static optionsDefinition = {};", /must define static optionsDefinition\.parseUrl\(\)/],
        ["static optionsDefinition = {parseUrl() { return {}; }, getUrl() { return 'test:demo'; }};", /must define static optionsDefinition\.schema/],
        ["static optionsDefinition = {schema: [], parseUrl() { return {}; }, getUrl() { return 'test:demo'; }};", /invalid static optionsDefinition\.schema.*expected a JSON Schema object/],
        ["static optionsDefinition = {schema: {type: 'object', patternProperties: {'[': {type: 'string'}}}, parseUrl() { return {}; }, getUrl() { return 'test:demo'; }};", /invalid static optionsDefinition\.schema/]
    ]) {
        globalThis.__filesystemConstructions = 0;
        const implementation = "data:text/javascript," + encodeURIComponent(`export default class Implementation {
            ${optionsSource} constructor() { globalThis.__filesystemConstructions++; }
        }`);
        const jsonValidator = new JsonValidator();
        const filesystems = new Filesystems({logger, config: testConfig, jsonValidator, services: createServices({jsonValidator})}, {
            providers: {test: {implementation}}
        });
        await assert.rejects(() => filesystems.open("test:demo"), expected);
        assert.equal(globalThis.__filesystemConstructions, 0);
    }

    const implementation = "data:text/javascript," + encodeURIComponent(`export default class Implementation {
        static optionsDefinition = {
            schema: {type: "object", properties: {scheme: {type: "string"}, timeout: {type: "integer"}, resource: {type: "string"}}, additionalProperties: false},
            parseUrl(url) { const separator = url.indexOf(":"); return {scheme: url.slice(0, separator), resource: url.slice(separator + 1)}; },
            getUrl(options) { return options.scheme + ":" + options.resource; }
        };
        constructor({accounts, services}, options, transport) { this.accounts = accounts; this.services = services; this.options = options; this.authenticated = transport.authenticated; }
    }`);
    const jsonValidator = new JsonValidator();
    const serviceScope = createServices({jsonValidator, accounts: {profile: "work"}, unused: {}});
    const filesystems = new Filesystems({logger, config: testConfig, jsonValidator, services: serviceScope}, {
        providers: {test: {implementation, options: {timeout: 30}}}
    });
    const instance = await filesystems.open("test:demo");
    assert.deepEqual(instance.accounts, {profile: "work"});
    assert.strictEqual(instance.services, serviceScope);
    assert.equal(instance.authenticated, false);
    assert.deepEqual(serviceScope.resolved, ["accounts"]);
    delete globalThis.__filesystemConstructions;
});

test("Filesystems requires valid URL parsing and projection contracts", async () => {
    // Reject missing, malformed, and throwing provider URL methods before construction.
    const cases = [
        ["static optionsDefinition = {schema: {}, getUrl() { return 'test:demo'; }};", /must define static optionsDefinition\.parseUrl\(\)/],
        ["static optionsDefinition = {schema: {}, parseUrl: true, getUrl() { return 'test:demo'; }};", /invalid static optionsDefinition\.parseUrl.*expected a function/],
        ["static optionsDefinition = {schema: {}, parseUrl() { throw new Error('parse failed'); }, getUrl() { return 'test:demo'; }};", /static optionsDefinition\.parseUrl\(\) failed: parse failed/],
        ["static optionsDefinition = {schema: {}, parseUrl() { return null; }, getUrl() { return 'test:demo'; }};", /static optionsDefinition\.parseUrl\(\) must return a non-null options object/],
        ["static optionsDefinition = {schema: {}, parseUrl() { return []; }, getUrl() { return 'test:demo'; }};", /static optionsDefinition\.parseUrl\(\) must return a non-null options object/],
        ["static optionsDefinition = {schema: {}, parseUrl() { return 'invalid'; }, getUrl() { return 'test:demo'; }};", /static optionsDefinition\.parseUrl\(\) must return a non-null options object/],
        ["static optionsDefinition = {schema: {}, parseUrl() { return {}; }};", /must define static optionsDefinition\.getUrl\(\)/],
        ["static optionsDefinition = {schema: {}, parseUrl() { return {}; }, getUrl: true};", /invalid static optionsDefinition\.getUrl.*expected a function/],
        ["static optionsDefinition = {schema: {}, parseUrl() { return {}; }, getUrl() { throw new Error('projection failed'); }};", /static optionsDefinition\.getUrl\(\) failed: projection failed/],
        ["static optionsDefinition = {schema: {}, parseUrl() { return {}; }, getUrl() { return ''; }};", /static optionsDefinition\.getUrl\(\) must return a non-empty string/]
    ];
    for (const [optionsSource, expected] of cases) {
        globalThis.__filesystemContractConstructions = 0;
        const implementation = "data:text/javascript," + encodeURIComponent(`export default class Implementation {
            ${optionsSource} constructor() { globalThis.__filesystemContractConstructions++; }
        }`);
        const jsonValidator = new JsonValidator();
        const filesystems = new Filesystems({logger, config: testConfig, jsonValidator, services: createServices({jsonValidator})}, {
            providers: {test: {implementation}}
        });
        await assert.rejects(() => filesystems.open("test:demo"), expected);
        assert.equal(globalThis.__filesystemContractConstructions, 0);
    }
    delete globalThis.__filesystemContractConstructions;
});

test("Filesystems validates parsed and merged options before canonical projection", async () => {
    // Prove invalid parsed data stops projection and construction after defaults are merged.
    globalThis.__filesystemProjectionCalls = 0;
    globalThis.__filesystemValidationConstructions = 0;
    const implementation = "data:text/javascript," + encodeURIComponent(`export default class Implementation {
        static optionsDefinition = {
            schema: {type: "object", required: ["count"], properties: {count: {type: "integer"}}, additionalProperties: false},
            parseUrl() { return {count: "invalid"}; },
            getUrl() { globalThis.__filesystemProjectionCalls++; return "test:canonical"; }
        };
        constructor() { globalThis.__filesystemValidationConstructions++; }
    }`);
    const jsonValidator = new JsonValidator();
    const defaults = {count: 1};
    const filesystems = new Filesystems({logger, config: testConfig, jsonValidator, services: createServices({jsonValidator})}, {
        providers: {test: {implementation, options: defaults}}
    });

    await assert.rejects(() => filesystems.open("test:demo"), /Invalid Filesystem provider options/);
    assert.equal(globalThis.__filesystemProjectionCalls, 0);
    assert.equal(globalThis.__filesystemValidationConstructions, 0);
    assert.deepEqual(defaults, {count: 1});
    delete globalThis.__filesystemProjectionCalls;
    delete globalThis.__filesystemValidationConstructions;
});

test("Filesystems validates provider-defined cache identity before construction", async () => {
    // Reject malformed, empty, and throwing cache policies without constructing an implementation.
    for (const [cacheSource, expected] of [
        ["static getCacheKey = true;", /invalid static getCacheKey.*expected a function/],
        ["static getCacheKey() { return ''; }", /must return a non-empty string or null/],
        ["static getCacheKey() { throw new Error('identity failed'); }", /static getCacheKey failed: identity failed/]
    ]) {
        globalThis.__filesystemCacheConstructions = 0;
        const implementation = "data:text/javascript," + encodeURIComponent(`export default class Implementation {
            static optionsDefinition = {
                schema: {type: "object", properties: {scheme: {type: "string"}, resource: {type: "string"}}, additionalProperties: false},
                parseUrl(url) { const separator = url.indexOf(":"); return {scheme: url.slice(0, separator), resource: url.slice(separator + 1)}; },
                getUrl(options) { return options.scheme + ":" + options.resource; }
            };
            ${cacheSource} constructor() { globalThis.__filesystemCacheConstructions++; }
        }`);
        const jsonValidator = new JsonValidator();
        const filesystems = new Filesystems({logger, config: testConfig, jsonValidator, services: createServices({jsonValidator})}, {
            providers: {test: {implementation}}
        });
        await assert.rejects(() => filesystems.open("test:demo"), expected);
        assert.equal(globalThis.__filesystemCacheConstructions, 0);
    }
    delete globalThis.__filesystemCacheConstructions;
});

test("Filesystems uses the canonical projected URL for cache identity", async () => {
    // Collapse distinct raw spellings only after provider-owned canonical projection.
    const providerUrl = new URL("./fixtures/filesystem-provider.mjs?case=canonical-cache", import.meta.url).href;
    const provider = await import(providerUrl);
    provider.reset();
    const {filesystems} = createRuntime({test: {
        label: "Test filesystem", icon: "x-folder", description: "Test metadata", implementation: providerUrl, options: {scheme: "test"}
    }});

    assert.equal(await filesystems.getUrl("test", {resource: "demo/"}), "test:demo");
    const first = await filesystems.open("test:demo/");
    const second = await filesystems.open("test:demo");

    assert.strictEqual(first, second);
    assert.equal(first.url, "test:demo");
    assert.deepEqual(provider.getCalls().map(call => call.options), [{scheme: "test", resource: "demo/"}]);
});

test("Filesystems options validate commands, keyed editors, and closed provider definitions", () => {
    // Accept provider policy while rejecting incomplete, mistyped, or extended definitions.
    const validator = new JsonValidator();
    const providers = {mem: {
        implementation: "/providers/filesystem-mem.js", options: {credential: "work"}
    } };
    assert.equal(validator.validate({ commands, editors, providers }, Filesystems.optionsSchema).valid, true);
    assert.equal(validator.validate({providers: {mem: {...providers.mem, label: "Memory filesystem"}}}, Filesystems.optionsSchema).valid, true);
    for (const label of ["", null, 0, true, [], {}]) {
        assert.equal(validator.validate({providers: {mem: {...providers.mem, label}}}, Filesystems.optionsSchema).valid, false, JSON.stringify(label));
    }
    for (const [field, value] of [["icon", "x-folder"], ["description", "Temporary storage"]]) {
        assert.equal(validator.validate({providers: {mem: {...providers.mem, [field]: value}}}, Filesystems.optionsSchema).valid, true);
        for (const invalid of [null, 0, true, [], {}]) {
            assert.equal(validator.validate({providers: {mem: {...providers.mem, [field]: invalid}}}, Filesystems.optionsSchema).valid, false, field);
        }
    }
    assert.equal(validator.validate({providers: {"mem:": providers.mem}}, Filesystems.optionsSchema).valid, false);
    assert.equal(validator.validate({providers: {MEM: providers.mem}}, Filesystems.optionsSchema).valid, false);
    assert.equal(validator.validate({providers: {named: providers.mem}}, Filesystems.optionsSchema).valid, false);
    assert.throws(() => new Filesystems({logger, config: testConfig}, {providers: {NAMED: providers.mem}}), /Filesystem provider scheme is reserved: named/);
    assert.equal(validator.validate({ commands, editors: [] }, Filesystems.optionsSchema).valid, false);
    assert.equal(validator.validate({ editors: { text: { label: "Open", extensions: ["txt"] } } }, Filesystems.optionsSchema).valid, false);
    assert.equal(validator.validate({ editors: { text: { page: "/editor.js", label: "Open", extensions: [".txt"] } } }, Filesystems.optionsSchema).valid, false);
    for (const definition of [
        {},
        { implementation: "" },
        { implementation: "/providers/filesystem-mem.js", cache: true },
        { implementation: "/providers/filesystem-mem.js", cache: "yes" },
        { implementation: "/providers/filesystem-mem.js", cacheAnonymous: false },
        { implementation: "/providers/filesystem-mem.js", cacheMode: "path" },
        { implementation: "/providers/filesystem-mem.js", cacheMode: "identity" },
        { implementation: "/providers/filesystem-mem.js", options: null },
        { implementation: "/providers/filesystem-mem.js", options: [] },
        { implementation: "/providers/filesystem-mem.js", options: "invalid" },
        { implementation: "/providers/filesystem-mem.js", loader: "custom-js" },
        { implementation: "/providers/filesystem-mem.js", src: "/other.js" }
    ]) assert.equal(validator.validate({providers: {mem: definition}}, Filesystems.optionsSchema).valid, false);
});

test("filesystem implementations retain direct dependency/options construction", () => {
    // Construct every provider directly from options without a projected URL option.
    const services = new Proxy({}, {get() { throw new Error("Filesystem provider unexpectedly resolved a Service"); }});
    const handle = {kind: "directory"};
    const providers = [
        new Filesystem({isReadonly: true}),
        new FilesystemMem(services, {instance: "direct", isReadonly: true}),
        new FilesystemHttp(services, {scheme: "https", host: "example.test", path: "/files/", isReadonly: true}),
        new FilesystemOpfs({config:{app:{basePath:"/"}, xshell:{assets:{path:"/_assets/xshell"}}},
            profiles:{current:{id:"default"}}, resolver:{resolve:key => ({url:key})}}, {isReadonly: true}),
        new FilesystemFile(services, {handle, isReadonly: true})
    ];

    assert.deepEqual(providers.map(provider => provider.url), ["", "mem:direct", "https://example.test/files", "opfs:", "file:"]);
    assert.deepEqual(providers.map(provider => provider.isReadonly), [true, true, true, true, true]);
    assert.strictEqual(providers[4].handle, handle);
    for (const Implementation of [FilesystemMem, FilesystemHttp, FilesystemOpfs, FilesystemFile]) {
        assert.equal(typeof Implementation.optionsDefinition, "object");
        assert.equal(Array.isArray(Implementation.optionsDefinition), false);
        assert.equal(typeof Implementation.optionsDefinition.schema, "object");
        assert.equal(typeof Implementation.optionsDefinition.parseUrl, "function");
        assert.equal(typeof Implementation.optionsDefinition.getUrl, "function");
        assert.deepEqual(Object.keys(Implementation.optionsDefinition), ["schema", "parseUrl", "getUrl"]);
        assert.equal(Object.hasOwn(Implementation, "options"), false);
        assert.equal(Object.hasOwn(Implementation, "optionsSchema"), false);
        assert.equal(Object.hasOwn(Implementation, "parseUrl"), false);
        assert.equal(Object.hasOwn(Implementation, "getUrl"), false);
        assert.equal(Object.hasOwn(Implementation, "create"), false);
    }
    assert.equal(FilesystemMem.getCacheKey("mem:"), null);
    assert.equal(FilesystemMem.getCacheKey("mem:workspace"), "mem:workspace");
    assert.equal(FilesystemHttp.getCacheKey, undefined);
});

test("FilesystemFile preserves public handle, navigation, file, delete, and readonly behavior", async () => {
    // Model the File System Access API through public provider operations without reaching private helpers.
    const filesystemError = name => Object.assign(new Error(name), {name});
    const createFileHandle = () => {
        let blob = new Blob([]);
        return {
            kind: "file",
            async getFile() {
                const file = blob.slice();
                Object.defineProperty(file, "lastModified", {value: 1});
                return file;
            },
            async createWritable({keepExistingData = false} = {}) {
                const chunks = keepExistingData ? [blob] : [];
                return {
                    async write(value) { chunks.push(value); },
                    async seek() {},
                    async close() { blob = new Blob(chunks); },
                    async abort() {}
                };
            }
        };
    };
    const createDirectoryHandle = () => {
        const children = new Map();
        return {
            kind: "directory",
            async getDirectoryHandle(name, {create = false} = {}) {
                const child = children.get(name);
                if (child?.kind === "directory") return child;
                if (child) throw filesystemError("TypeMismatchError");
                if (!create) throw filesystemError("NotFoundError");
                const directory = createDirectoryHandle();
                children.set(name, directory);
                return directory;
            },
            async getFileHandle(name, {create = false} = {}) {
                const child = children.get(name);
                if (child?.kind === "file") return child;
                if (child) throw filesystemError("TypeMismatchError");
                if (!create) throw filesystemError("NotFoundError");
                const file = createFileHandle();
                children.set(name, file);
                return file;
            },
            async removeEntry(name) {
                if (!children.delete(name)) throw filesystemError("NotFoundError");
            },
            async *entries() { yield* children.entries(); }
        };
    };

    const root = createDirectoryHandle();
    const filesystem = new FilesystemFile({}, {handle: root});
    await filesystem.createDirectory("/docs");
    await filesystem.saveFile("/docs/readme.txt", "hello");

    assert.equal(filesystem.url, "file:");
    assert.strictEqual(filesystem.handle, root);
    assert.deepEqual(await filesystem.getEntry("/docs/readme.txt"), {
        path: "/docs/readme.txt", name: "readme.txt", type: "file", created: null, modified: new Date(1), length: 5, etag: "", flags: 0
    });
    const entries = [];
    for await (const entry of filesystem.getEntries("/", {mode: "descendants"})) entries.push(entry.path);
    assert.deepEqual(entries, ["/docs", "/docs/readme.txt"]);
    assert.equal(await new Response(await filesystem.loadReadStream("/docs/readme.txt")).text(), "hello");

    await filesystem.delete("/docs/readme.txt");
    assert.equal(await filesystem.getEntry("/docs/readme.txt"), null);
    await filesystem.delete("/docs/readme.txt");

    const replacement = createDirectoryHandle();
    filesystem.setDirectoryHandle(replacement);
    assert.strictEqual(filesystem.handle, replacement);
    const readonly = new FilesystemFile({}, {handle: root, isReadonly: true});
    await assert.rejects(() => readonly.saveFile("/blocked.txt", "blocked"), /filesystem is readonly/);
});

test("filesystem provider schemas describe declarative options and exclude runtime URL state", () => {
    // Keep the schemas suitable for generated forms without admitting canonical URLs or local handles.
    const validator = new JsonValidator();
    for (const Implementation of [FilesystemMem, FilesystemOpfs, FilesystemFile]) {
        assert.equal(validator.validate({}, Implementation.optionsDefinition.schema).valid, true);
        assert.equal(validator.validate({isReadonly: true}, Implementation.optionsDefinition.schema).valid, true);
        assert.equal(Implementation.optionsDefinition.schema.properties.isReadonly.default, false);
        assert.equal(validator.validate({url: "runtime:"}, Implementation.optionsDefinition.schema).valid, false);
    }
    assert.equal(FilesystemMem.optionsDefinition.schema.properties.instance.default, null);
    assert.equal(validator.validate({instance: null}, FilesystemMem.optionsDefinition.schema).valid, true);
    assert.equal(validator.validate({instance: "nameOfTheInstance"}, FilesystemMem.optionsDefinition.schema).valid, true);
    assert.equal(validator.validate({instance: ""}, FilesystemMem.optionsDefinition.schema).valid, false);
    assert.equal(validator.validate({instance: 1}, FilesystemMem.optionsDefinition.schema).valid, false);
    assert.equal(validator.validate({scheme: "https", host: "example.test", path: "/files", isReadonly: true}, FilesystemHttp.optionsDefinition.schema).valid, true);
    assert.equal(validator.validate({scheme: "ftp", host: "example.test", path: "/files"}, FilesystemHttp.optionsDefinition.schema).valid, false);
    assert.equal(validator.validate({path: "/files"}, FilesystemHttp.optionsDefinition.schema).valid, false);
    assert.equal(validator.validate({scheme: "https", host: "example.test", url: "https://example.test/"}, FilesystemHttp.optionsDefinition.schema).valid, false);
    assert.equal(validator.validate({handle: {kind: "directory"}}, FilesystemFile.optionsDefinition.schema).valid, false);
});

test("filesystem providers parse and canonically project their URL-represented configuration", () => {
    // Exercise provider round trips independently from Filesystems orchestration.
    const validator = new JsonValidator();
    const anonymous = FilesystemMem.optionsDefinition.parseUrl(FilesystemMem.optionsDefinition.getUrl({instance: null}));
    const named = FilesystemMem.optionsDefinition.parseUrl(FilesystemMem.optionsDefinition.getUrl({instance: "nameOfTheInstance", isReadonly: true}));
    assert.deepEqual(anonymous, {instance: null});
    assert.deepEqual(named, {instance: "nameOfTheInstance"});
    assert.equal(Object.hasOwn(anonymous, "options"), false);
    assert.equal(Object.hasOwn(anonymous, "name"), false);

    for (const Implementation of [FilesystemMem, FilesystemHttp, FilesystemOpfs, FilesystemFile]) {
        assert.equal(Implementation.optionsDefinition.parseUrl.length, 1);
        assert.equal(Implementation.optionsDefinition.getUrl.length, 1);
    }

    for (const [raw, canonical, expectedOptions] of [
        ["http://example.test:8080/files/", "http://example.test:8080/files", {scheme: "http", host: "example.test:8080", path: "/files"}],
        ["https://example.test/", "https://example.test/", {scheme: "https", host: "example.test", path: "/"}]
    ]) {
        const parsed = FilesystemHttp.optionsDefinition.parseUrl(raw);
        assert.deepEqual(parsed, expectedOptions);
        assert.equal(Object.hasOwn(parsed, "options"), false);
        assert.equal(Object.hasOwn(parsed, "name"), false);
        assert.equal(validator.validate(parsed, FilesystemHttp.optionsDefinition.schema).valid, true);
        assert.equal(FilesystemHttp.optionsDefinition.getUrl(parsed), canonical);
        assert.deepEqual(FilesystemHttp.optionsDefinition.parseUrl(canonical), parsed);
    }

    for (const [Implementation, input, canonical] of [
        [FilesystemOpfs, "opfs", "opfs:"],
        [FilesystemFile, "file", "file:"]
    ]) {
        const parsed = Implementation.optionsDefinition.parseUrl(input);
        assert.deepEqual(parsed, {});
        assert.equal(Object.hasOwn(parsed, "options"), false);
        assert.equal(Object.hasOwn(parsed, "name"), false);
        assert.equal(validator.validate(parsed, Implementation.optionsDefinition.schema).valid, true);
        assert.equal(Implementation.optionsDefinition.getUrl(parsed), canonical);
        assert.deepEqual(Implementation.optionsDefinition.parseUrl(canonical), parsed);
    }
});

test("HTTP opening overlays URL fields on provider defaults without encoding readonly state", async () => {
    // Keep URL-represented host and path authoritative while retaining non-URL provider configuration.
    const providerUrl = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/x-filesystem/providers/filesystem-http.js", import.meta.url).href;
    const defaults = {scheme: "http", host: "configured.test", path: "/configured", isReadonly: true};
    const {filesystems} = createRuntime({https: {implementation: providerUrl, options: defaults}});

    const filesystem = await filesystems.open("https://example.test:8443/files/");

    assert.equal(filesystem.url, "https://example.test:8443/files");
    assert.equal(filesystem.isReadonly, true);
    assert.deepEqual(defaults, {scheme: "http", host: "configured.test", path: "/configured", isReadonly: true});

    let credentialUrlError;
    try {
        await filesystems.open("https://private-user:private-password@example.test/files");
    } catch (error) {
        credentialUrlError = error;
    }
    assert.match(credentialUrlError?.message ?? "", /must not contain credentials/);
    assert.doesNotMatch(credentialUrlError.message, /private-user|private-password/);
});

test("direct filesystem construction validates structured provider options", () => {
    // Keep provider-specific runtime invariants independent from domain materialization.
    assert.throws(() => new FilesystemHttp({}, {}), /Unsupported HTTP filesystem scheme/);
    assert.throws(() => new FilesystemHttp({}, {scheme: "file", host: "example.test", path: "/"}), /Unsupported HTTP filesystem scheme/);
    for (const url of ["https://user@example.test/files", "https://example.test/files?view=all", "https://example.test/files#entry"]) {
        assert.throws(() => FilesystemHttp.optionsDefinition.parseUrl(url), /must not contain credentials, query or fragment/);
    }
    assert.throws(() => FilesystemHttp.optionsDefinition.getUrl({scheme: "https", host: "user@example.test", path: "/"}), /Invalid HTTP filesystem host/);
    assert.throws(() => FilesystemHttp.optionsDefinition.getUrl({scheme: "https", host: "example.test", path: "relative"}), /path must start/);
    assert.throws(() => FilesystemHttp.optionsDefinition.getUrl({scheme: "ftp", host: "example.test", path: "/"}), /Unsupported HTTP filesystem scheme/);
    assert.throws(() => FilesystemMem.optionsDefinition.parseUrl("mem:invalid identity"), /Unsupported memory filesystem URL/);
    assert.throws(() => new FilesystemMem({}, {instance: "invalid identity"}), /instance must be a non-empty string or null/);
    assert.throws(() => FilesystemOpfs.optionsDefinition.parseUrl("opfs:demo"), /Unsupported OPFS filesystem URL: opfs:demo/);
    assert.throws(() => FilesystemFile.optionsDefinition.parseUrl("file:demo"), /Unsupported local filesystem URL: file:demo/);
});

test("x-filesystem manifest uses the providers directory for instance implementations", () => {
    // Keep authored provider implementations separate from Services and give HTTP variants their scheme defaults.
    const manifest = readFileSync(new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/x-filesystem/index.jsonc", import.meta.url), "utf8");
    const {dependencies} = JSON.parse(manifest.replace(/^\s*\/\/[^\r\n]*/gm, ""));
    assert.deepEqual(dependencies, {x:"module:x:latest", "x-accounts":"module:x-accounts:latest"});
    assert.match(manifest, /"implementation"\s*:\s*"\/providers\/filesystem-mem\.js"/);
    assert.match(manifest, /"implementation"\s*:\s*"\/providers\/filesystem-http\.js"/);
    assert.match(manifest, /"http"\s*:\s*\{[^\r\n]*"options"\s*:\s*\{\s*"scheme"\s*:\s*"http"\s*\}/);
    assert.match(manifest, /"https"\s*:\s*\{[^\r\n]*"options"\s*:\s*\{\s*"scheme"\s*:\s*"https"\s*\}/);
    assert.doesNotMatch(manifest, /"implementation"\s*:\s*"\/js\/filesystem-/);
});

test("Filesystems exposes defensive command and editor snapshots", () => {
    // Verify editor definitions remain independent from explicit filesystem Commands.
    const jsonValidator = new JsonValidator();
    const filesystems = new Filesystems({logger, config: testConfig, jsonValidator, services: createServices({jsonValidator})}, {commands, editors});
    const commandSnapshot = filesystems.commands;
    const editorSnapshot = filesystems.editors;
    commandSnapshot.push({ id: "page:editor", label: "Open", type: "file", extensions: ["txt"], actions: ["open"] });
    editorSnapshot.text.page = "/changed.js";
    editorSnapshot.extra = editorSnapshot.text;

    assert.deepEqual(filesystems.commands, commands);
    assert.deepEqual(filesystems.editors, editors);
    assert.equal(filesystems.commands.some(command => command.id.startsWith("page:")), false);
});

test("getEditor selects simple and compound extensions deterministically", () => {
    // Prefer the longest extension and stable editor ID without accepting arbitrary suffixes.
    const configuredEditors = structuredClone(editors);
    configuredEditors.fallback = { page: "/fallback.js", label: "Open", extensions: ["aes", "txt"] };
    configuredEditors.alternate = { page: "/alternate.js", label: "Open", extensions: ["pdf"] };
    const jsonValidator = new JsonValidator();
    const filesystems = new Filesystems({logger, config: testConfig, jsonValidator, services: createServices({jsonValidator})}, {editors: configuredEditors});

    assert.equal(filesystems.getEditor("/notes/readme.txt").page, "/fallback.js");
    assert.equal(filesystems.getEditor("/notes/secret.TXT.AES").page, editors.text.page);
    assert.equal(filesystems.getEditor("/images/photo.png.aes").page, editors.image.page);
    assert.equal(filesystems.getEditor("/documents/report.pdf").page, "/alternate.js");
    assert.equal(filesystems.getEditor("/documents/report.notpdf"), null);
    assert.equal(filesystems.getEditor("/documents/pdf"), null);

    const selected = filesystems.getEditor("/notes/secret.txt.aes");
    selected.page = "/changed.js";
    assert.equal(filesystems.getEditor("/notes/secret.txt.aes").page, editors.text.page);
});

test("filesystem opening uses editors for files and navigation for directories", () => {
    // Preserve stack Page parameters for files and directory history for folders.
    const { state, controller, navigationCalls } = createController();
    controller.open([{ type: "file", path: "/notes/readme.txt" }]);
    assert.deepEqual(navigationCalls, [{
        href: editors.text.page,
        page: { id: "filesystem-page" },
        params: { src: "mem:", path: "/notes/readme.txt" },
        open: "stack"
    }]);

    controller.open([{ type: "directory", path: "/notes" }]);
    assert.equal(state.pathList, "/notes");
    assert.deepEqual(state.history, ["/", "/notes"]);
    assert.equal(navigationCalls.length, 1);
});

test("filesystem navigation preserves named references across child Pages and Commands", () => {
    // Keep the registration identity intact instead of replacing it with a provider's canonical URL.
    const {state, controller, navigationCalls} = createController();
    state.src = "named:documents";
    const entry = {type: "file", path: "/notes/readme.txt"};

    controller.open([entry]);
    controller.properties([entry]);
    controller.onContextMenuEntry({event: {detail: {entry, entries: [entry], x: 0, y: 0}}});
    controller.onCommand({event: {detail: {command: "customCommand"}, target: {dataset: {command: commands[0].id}}}});

    assert.deepEqual(navigationCalls.slice(0, 2).map(call => call.params.src), ["named:documents", "named:documents"]);
    assert.equal(JSON.parse(navigationCalls[2].params.args).src, "named:documents");
});

test("global Filesystems Page builds named Explorer targets without opening registrations", async () => {
    // List registrations for navigation without materializing providers or requesting credentials.
    const state = structuredClone(globalFilesystemsDefinition.state);
    const subscriptions = [];
    let opens = 0;
    const controller = globalFilesystemsDefinition.controller({
        state,
        events: {on(target, type, handler) { subscriptions.push({target, type, handler}); }},
        bus: {},
        filesystems: {
            async listDefinitions() {
                return [
                    {name: "documents", label: "Documents", description: "Shared files", provider: "https"},
                    {name: "scratch", label: "", description: "", provider: "mem"}
                ];
            },
            async open() { opens++; }
        }
    });

    await controller.load();

    assert.equal(opens, 0);
    assert.equal(subscriptions[0].type, "filesystems:definitions-changed");
    assert.equal(subscriptions[0].handler, "refresh");
    assert.deepEqual(state.items, [{
        name: "documents",
        label: "Documents",
        description: "Shared files",
        provider: "https",
        href: "page:x-filesystem:/pages/explorer.js?src=named%3Adocuments&path=%2F"
    }, {
        name: "scratch",
        label: "scratch",
        description: "",
        provider: "mem",
        href: "page:x-filesystem:/pages/explorer.js?src=named%3Ascratch&path=%2F"
    }]);
    assert.match(globalFilesystemsDefinition.template, /open="top"/);
    assert.match(globalFilesystemsDefinition.template, /workspace\.js\?menu-name=preferences&item=filesystems" open="stack"/);
});

test("filesystem component opens its source through the Filesystems Service", async () => {
    // Ensure the Component passes the provider URL without constructing a Loader resource reference.
    const { state, controller, filesystemOpenCalls, eventHandlers } = createController();
    await controller.load();
    await eventHandlers["change:src"]({});
    assert.deepEqual(filesystemOpenCalls, ["mem:"]);
    assert.deepEqual(state.filesystem, {url: "mem:"});
});

test("context-menu Open is independent from explicit Commands and is not duplicated", () => {
    // Populate one editor action plus matching explicit Commands, then exercise both execution paths.
    const { state, controller, navigationCalls, contextMenuCalls } = createController();
    const entry = { type: "file", path: "/notes/readme.txt" };
    controller.onContextMenuEntry({ event: { detail: { entry, entries: [entry], x: 10, y: 20 } } });

    assert.equal(state.editor.page, editors.text.page);
    assert.deepEqual(state.commands.map(command => command.id), commands.map(command => command.id));
    assert.deepEqual(contextMenuCalls, [{ x: 10, y: 20 }]);
    assert.equal((filesystemDefinition.template.match(/command="open"/g) ?? []).length, 1);

    controller.onCommand({ event: { detail: { command: "open" }, target: {} } });
    assert.equal(navigationCalls.length, 1);
    assert.equal(navigationCalls[0].href, editors.text.page);

    controller.onCommand({ event: { detail: { command: "customCommand" }, target: { dataset: { command: commands[0].id } } } });
    assert.equal(navigationCalls.length, 2);
    assert.equal(navigationCalls[1].href, "page:x:/pages/invoke.js");
    assert.equal(navigationCalls[1].params.id, commands[0].id);
});

test("the explorer offers Encrypt for each image type the viewer can reopen", () => {
    // Use the authored options to verify real menu selection for plain and encrypted images.
    const indexUrl = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/x-filesystem/index.jsonc", import.meta.url);
    const {options} = JSON5.parse(readFileSync(indexUrl, "utf8")).xshell.services.filesystems;
    const {state, controller} = createController(options);
    const select = path => {
        const entry = {type: "file", path};
        controller.onContextMenuEntry({event: {detail: {entry, entries: [entry], x: 10, y: 20}}});
        return state.commands.some(command => command.id === "filesystem.entry.encrypt.aes");
    };
    for (const extension of ["PNG", "jpg", "jpeg", "gif", "svg"]) {
        assert.equal(select(`/photo.${extension}`), true, extension);
        assert.equal(select(`/photo.${extension}.aes`), false, extension);
        assert.equal(state.editor.page, options.editors.image.page);
    }
});
