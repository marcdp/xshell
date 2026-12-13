import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";

import encryptAes from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-filesystem/commands/filesystem.entry.encrypt.aes.js";
import EditorSession from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-filesystem/js/editor-session.js";
import imageEditor from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-filesystem/pages/editor-image.js";
import textEditor from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-filesystem/pages/editor-text.js";
import Filesystems from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-filesystem/services/filesystems.js";
import aes from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-filesystem/utils/aes.js";
import {createZip} from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-filesystem/utils/zip.js";
import XVaultFilter from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-vault/providers/filter-filesystem-xvault.js";
import XVault from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-vault/services/xvault.js";
import JSON5 from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-vault/vendor/json5.js";
import JsonValidator from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/json-validator.js";
import Logger from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/logger.js";
import Resolver from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/resolver.js";
import {fillResolverRules, composeModuleIndexes, normalizeConfiguration} from "./helpers/module-index-composition.mjs";

const repository = new URL("../../", import.meta.url);
const filesystemAssets = "/src/DProjects.XShell/Resources/DProjects.XShell/x-filesystem";
const vaultAssets = "/src/DProjects.XShell/Resources/DProjects.XShell/x-vault";
const memImplementation = new URL(`.${filesystemAssets}/providers/filesystem-mem.js`, repository).href;
const filterImplementation = new URL("./fixtures/filesystem-filter.mjs", import.meta.url).href;
const manifestPath = new URL(`.${filesystemAssets}/index.jsonc`, repository);
const manifest = JSON5.parse(readFileSync(manifestPath, "utf8"));
const manifestOptions = manifest.xshell.services.filesystems.options;
const aesFilter = {...manifestOptions.filters.aes, implementation: new URL(`.${filesystemAssets}${manifestOptions.filters.aes.implementation}`, repository).href};
const src = "mem:editor-session";
const editor = "text";
const password = "legacy-password";
const legacyText = "legacy AES file\nsecond line\n";
const legacyAes = "aes:,IS9nlzqFIvY/LUab5aEESKrKls7/wPUY9Fhs/iAFdadOSgEAi7TgyQ5+gkALpOzxHD+B4lY\nDtRKiF3vFrl3dpV1BMnTWJc91eNLnx5/j5r5LjWeB592HmRAg17ITJmAcdCayUg==";
const pngBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j3ioAAAAASUVORK5CYII=";
const pngBytes = Buffer.from(pngBase64, "base64");
const vaultFixture = readFileSync(new URL("./fixtures/xvault/v2.env", import.meta.url), "utf8");
const vaultPassword = "fixture-v2-password";
const vaultMetadata = /^_xvault=([^\r\n]+)$/m.exec(vaultFixture)[1];

function normalizeModule(name, assetsPath, authored, dependencies = {}) {
    // Exercise bootstrap URL normalization with a distinct owning directory for each manifest.
    const module = {name, assetsPath, dependencies, indexUrl: new URL(`.${assetsPath}/index.jsonc`, repository).href};
    module.manifest = normalizeConfiguration(authored, module, repository.href);
    return module;
}

function testFilter(id, {options, ...descriptor} = {}) {
    return {implementation: filterImplementation, ...descriptor, options: {id, ...options}};
}

async function createRuntime(options, {filterDriver = {events: []}, dialog, xvault} = {}) {
    // Use real memory storage and capture writes once inputs have been seeded.
    const jsonValidator = new JsonValidator();
    options = {providers: {mem: {implementation: memImplementation}}, ...options};
    const config = {app: {baseUrl: repository.href}, xshell: {services: {filesystems: {options}}}};
    const dependencies = {config, jsonValidator, filterDriver, dialog, xvault};
    const services = {resolve(name) { assert.ok(Object.hasOwn(dependencies, name), name); return dependencies[name]; }};
    const filesystems = new Filesystems({config, jsonValidator, services, logger: new Logger({})}, options);
    dependencies.filesystems = filesystems;
    const filesystem = await filesystems.open(src);
    const seed = filesystem.saveFile.bind(filesystem);
    const writes = [];
    filesystem.saveFile = async (path, data, options) => {
        writes.push({path, type: data.type});
        await filterDriver.persist?.(path);
        return await seed(path, data, options);
    };
    return {
        services, filesystems, filesystem, filterDriver, writes,
        put(path, content) { return seed(path, new Blob([content])); },
        async read(path) { return await new Response(await filesystem.loadReadStream(path)).text(); },
        open(path, signal) { return EditorSession.open(services, {src, path, editor, signal}); }
    };
}

test("Filesystems validates declarative filter descriptors", () => {
    // Validate the built-in contribution and the optional fields of external descriptors.
    const validator = new JsonValidator();
    assert.equal(validator.validate(manifestOptions, Filesystems.optionsSchema).valid, true);
    const valid = {implementation: "/providers/filter.js", order: -2.5, extensions: ["AES", "my-format", "txt.aes"], options: {custom: true}};
    for (const filter of [valid, {implementation: valid.implementation}, {...valid, extensions: []}]) {
        assert.equal(validator.validate({filters: {custom: filter}}, Filesystems.optionsSchema).valid, true);
    }
    for (const filters of [[], {"": valid}, {custom: {}}, {custom: {...valid, extensions: [".aes"]}},
        {custom: {...valid, extensions: ["two words"]}}, {custom: {...valid, extensions: ["a\\b"]}},
        {custom: {...valid, order: "1"}}, {custom: {...valid, options: []}}, {custom: {...valid, callback: true}}]) {
        assert.equal(validator.validate({filters}, Filesystems.optionsSchema).valid, false, JSON.stringify(filters));
    }
});

test("a module contributes filesystem provider presentation metadata and its own implementation path", async () => {
    // Keep literal display metadata and resolve the implementation relative to its declaring module.
    const framework = normalizeModule("xshell", "/framework", {xshell: {resolver: {esm: {xshell: {src: "/index.js"}}}}});
    const filesystem = normalizeModule("x-filesystem", filesystemAssets, manifest);
    const descriptor = {label: "literal:/ Shared filesystem", icon: "contributor-storage",
        description: "literal:/ Shared workspace", implementation: "/filesystem-provider.mjs"};
    const contributor = normalizeModule("contributor", "/test/DProjects.XShell.Client.Test/fixtures", {
        modules: {contributor: {}}, xshell: {services: {filesystems: {options: {providers: {external: descriptor}}}}}
    }, {"x-filesystem": true});
    const expected = {label: "/ Shared filesystem", icon: "contributor-storage",
        description: "/ Shared workspace", implementation: `${contributor.assetsPath}/filesystem-provider.mjs`};
    assert.deepEqual({...contributor.manifest.xshell.services.filesystems.options.providers.external}, expected);
    const config = composeModuleIndexes([framework, filesystem, contributor], contributor);
    const {options} = config.xshell.services.filesystems;
    assert.equal(new JsonValidator().validate(options, Filesystems.optionsSchema).valid, true);
    assert.deepEqual(options.providers.external, expected);

    // Verify service metadata feeds the ordinary generated icon resolver rule.
    const {filesystems} = await createRuntime(options);
    const [external, ...builtIn] = await filesystems.listProviders();
    assert.deepEqual([external.id, external.label, external.icon, external.description], [
        "external", expected.label, expected.icon, expected.description
    ]);
    config.app = {baseUrl: repository.href};
    fillResolverRules(config);
    const resolvedIcon = new Resolver({config}).resolve(`icon:${external.icon}`);
    assert.equal(resolvedIcon.path, `${contributor.assetsPath}/icons/contributor-storage.svg`);
    assert.equal(resolvedIcon.definition.moduleId, contributor.name);
    assert.equal(resolvedIcon.definition.loader, "icon-svg");
    assert.ok(builtIn.every(({icon, description}) => icon && description));
    assert.deepEqual(builtIn.map(({id, label}) => [id, label]), [
        ["file", "Local filesystem"], ["http", "HTTP filesystem"], ["https", "HTTPS filesystem"],
        ["mem", "Memory filesystem"], ["opfs", "Origin-private browser filesystem"]
    ]);
});

test("a module contributes a filter using its own implementation path and receives AES plaintext", async () => {
    // Run the active bootstrap normalization and merge before opening a real editor session.
    const framework = normalizeModule("xshell", "/framework", {xshell: {resolver: {esm: {xshell: {src: "/index.js"}}}}});
    const filesystem = normalizeModule("x-filesystem", filesystemAssets, manifest);
    const contributor = normalizeModule("contributor", "/test/DProjects.XShell.Client.Test/fixtures", {
        modules: {contributor: {}}, xshell: {services: {filesystems: {options: {filters: {
            prefix: {implementation: "/filesystem-filter.mjs", extensions: ["txt"], order: 200, options: {id: "prefix", prefix: "legacy "}}
        }}}}}
    }, {"x-filesystem": true});
    const {options} = composeModuleIndexes([framework, filesystem, contributor], contributor).xshell.services.filesystems;
    assert.equal(options.filters.aes.implementation, `${filesystemAssets}/providers/filter-filesystem-aes.js`);
    assert.equal(options.filters.prefix.implementation, `${contributor.assetsPath}/filesystem-filter.mjs`);
    const runtime = await createRuntime(options, {dialog: {prompt: async () => password}});
    assert.equal(runtime.filesystems.getEditor("/config.JSON.AES").page, `${filesystemAssets}/pages/editor-text.js`);
    assert.equal(runtime.filesystems.getEditor("/image.PNG.AES").page, `${filesystemAssets}/pages/editor-image.js`);
    await runtime.put("/document.TXT.AES", legacyAes);
    const session = await runtime.open("/document.TXT.AES");
    assert.equal(session.content, "AES file\nsecond line\n");
    assert.equal(runtime.filterDriver.events[1][2].content, legacyText);
    await session.save("edited");
    assert.equal(await aes.decrypt(await runtime.read("/document.TXT.AES"), password), "legacy edited");
    await session.dispose();
});

test("XVault detects initialized vaults with the format handlers and leaves ordinary text editable", () => {
    // Matching alone requires no password or vault Service.
    const filter = new XVaultFilter({});
    const json = `{"_xvault":"${vaultMetadata}","secret":"enc:example"}`;
    const yaml = `_xvault: ${vaultMetadata}\nsecret: enc:example\n`;
    for (const [extension, content] of [
        ["env", vaultFixture], ["json", json], ["jsonc", `// comment\n${json}`], ["yaml", yaml], ["yml", yaml],
        ["md", `---\n${yaml}---\n`], ["ovpn", `# _xvault=${vaultMetadata}\nclient\n`]
    ]) assert.equal(filter.match({extension, content}), true, extension);
    for (const [extension, content] of [
        ["env", "KEY=enc:literal\n"], ["json", "{incomplete:"], ["json", '[]'], ["yaml", "list: ["],
        ["jsonc", '{"nested":{"_xvault":"unrelated"}}'], ["md", `# Example\n${yaml}`], ["txt", vaultFixture]
    ]) assert.equal(filter.match({extension, content}), false, extension);
    assert.throws(() => filter.match({extension: "env", content: "_xvault=bad\n"}), /metadata/);
    assert.throws(() => filter.match({extension: "json", content: json.slice(0, -1)}), /Invalid xvault JSON/);
    assert.equal(filter.match({extension: "json", content: new Blob([json])}), false);
});

test("text editor applies the XVault module contribution after AES and commits context only after persistence", async () => {
    // Compose the real manifest and exercise the normal text Page with both filters.
    const authored = JSON5.parse(readFileSync(new URL(`.${vaultAssets}/index.jsonc`, repository), "utf8"));
    const framework = normalizeModule("xshell", "/framework", {xshell: {resolver: {esm: {xshell: {src: "/index.js"}}}}});
    const filesystem = normalizeModule("x-filesystem", filesystemAssets, manifest);
    const vaultModule = normalizeModule("x-vault", vaultAssets, authored, authored.dependencies);
    const {options} = composeModuleIndexes([framework, filesystem, vaultModule], vaultModule).xshell.services.filesystems;
    assert.equal(options.filters.xvault.implementation, `${vaultAssets}/providers/filter-filesystem-xvault.js`);
    assert.equal(new JsonValidator().validate(options, Filesystems.optionsSchema).valid, true);

    const secret = /^SECRET=([^\r\n]+)$/m.exec(vaultFixture)[1];
    const originalVault = JSON.stringify({_xvault: vaultMetadata, secret});
    const wrapped = await aes.encrypt(originalVault, password, {encoding: "Base64", fold: 76});
    const vault = new XVault({});
    const decrypts = [];
    const encrypts = [];
    const xvault = {
        async decrypt(text, ...args) { decrypts.push(text); return await vault.decrypt(text, ...args); },
        async encrypt(text, password, context) { encrypts.push(context.originalText); return await vault.encrypt(text, password, context); }
    };
    const prompts = [];
    const dialog = {async prompt({title}) {
        prompts.push(title);
        return title === "Enter XVault password" ? vaultPassword : password;
    }};
    const filterDriver = {events: []};
    const runtime = await createRuntime(options, {filterDriver, dialog, xvault});
    const path = "/vault.json.aes";
    assert.equal(runtime.filesystems.getEditor(path).page, `${filesystemAssets}/pages/editor-text.js`);
    await runtime.put(path, wrapped);
    const state = {...textEditor.state, src, path};
    const controller = textEditor.controller({state, page: {}, services: runtime.services, dialog});
    await controller.refresh();
    assert.deepEqual(prompts, ["Enter password", "Enter XVault password"]);
    assert.equal(state.mode, "json");
    assert.deepEqual(JSON.parse(state.value), {secret: "enc:fixture-v2-secret"});

    // A failed write keeps the original context. A successful retry protects the new secret on later saves.
    const edit = value => controller.onChange({event: {detail: {newValue: JSON.stringify({secret: value})}}});
    edit("enc:new-vault-secret");
    filterDriver.persist = () => { throw new Error("storage unavailable"); };
    await controller.save();
    assert.equal(state.error, "storage unavailable");
    assert.equal(await runtime.read(path), wrapped);
    assert.deepEqual(decrypts, [originalVault]);
    delete filterDriver.persist;
    await controller.save();
    assert.equal(state.error, null);
    assert.equal(state.dirty, false);
    const stored = await runtime.read(path);
    const savedVault = await aes.decrypt(stored, password);
    assert.equal(JSON.parse(savedVault)._xvault, vaultMetadata);
    assert.ok(!savedVault.includes("new-vault-secret"));
    assert.deepEqual(decrypts, [originalVault, savedVault]);
    edit("new-vault-secret");
    await controller.save();
    assert.match(state.error, /Unsafe marker removal/);
    assert.deepEqual(encrypts, [originalVault, originalVault, savedVault]);
    assert.equal(await runtime.read(path), stored);
    assert.equal(prompts.length, 2);
    await controller.unload();
});

test("XVault cancels an editor open without decrypting or saving", async () => {
    const vault = new XVaultFilter({dialog: {prompt: async () => null}, xvault: {decrypt() { assert.fail("unexpected decrypt"); }}});
    await assert.rejects(vault.load({extension: "env", content: vaultFixture}), {name: "AbortError"});
    vault.dispose();
});

test("filters match in deterministic order against the current representation and save in reverse", async () => {
    // Deliberately reverse tie order and include candidates that must never be imported.
    const runtime = await createRuntime({filters: {
        z: testFilter("z", {extensions: ["JSON"], options: {prefix: "z:", extension: "MD"}}),
        skipped: {implementation: "./missing-filter.js", extensions: ["txt"]},
        a: testFilter("a", {extensions: ["config.json"], options: {prefix: "a:"}}),
        decline: testFilter("decline", {order: 1, options: {prefix: "missing:"}}),
        outer: testFilter("outer", {order: -10, extensions: ["wrap"], options: {prefix: "wrap:", name: "report.config.JSON", contentType: "application/json"}}),
        originalOnly: {implementation: "./missing-filter.js", extensions: ["wrap", "config.json"], order: 5}
    }});
    const path = "/report.WRAP";
    await runtime.put(path, "wrap:a:z:hello");
    const session = await runtime.open(path);
    const {events} = runtime.filterDriver;
    assert.deepEqual(events.filter(([method]) => method === "match").map(([, id]) => id), ["outer", "a", "z", "decline"]);
    assert.deepEqual([session.content, session.extension, session.contentType], ["hello", "md", "application/json"]);
    const context = events.find(([method, id]) => method === "load" && id === "a")[2];
    assert.deepEqual([context.src, context.path, context.entry.path, context.editor], [src, path, path, editor]);
    assert.deepEqual([context.name, context.extension, context.contentType, context.content], ["report.config.JSON", "json", "application/json", "a:z:hello"]);
    assert.equal(Object.isFrozen(context), true);
    const exposedEntry = session.entry;
    exposedEntry.path = "/other";
    assert.equal(session.entry.path, path);

    events.length = 0;
    await session.save("changed after matching");
    assert.deepEqual(events.map(([method, id]) => [method, id]), [
        ["save", "z"], ["save", "a"], ["save", "outer"], ["commit", "z"], ["commit", "a"], ["commit", "outer"]
    ]);
    assert.deepEqual(events.slice(0, 3).map(([, , input]) => [input.extension, input.contentType]), [
        ["md", "application/json"], ["json", "application/json"], ["json", "application/json"]
    ]);
    assert.equal(await runtime.read(path), "wrap:a:z:changed after matching");
    assert.deepEqual(runtime.writes, [{path, type: "text/plain;charset=utf-8"}]);
    assert.equal(session.content, "changed after matching");

    const disposal = session.dispose();
    assert.equal(session.dispose(), disposal);
    await disposal;
    assert.deepEqual(events.filter(([method]) => method === "dispose").map(([, id]) => id), ["decline", "z", "a", "outer"]);
    assert.equal(session.content, undefined);
    await assert.rejects(session.save("later"), /session is closed/i);
});

test("ordinary text editing skips ineligible filters and works without any transformation", async () => {
    const runtime = await createRuntime({filters: {other: {implementation: "./missing.js", extensions: ["other"]}}});
    const path = "/.env";
    await runtime.put(path, "A=é\n");
    const session = await runtime.open(path);
    assert.deepEqual([session.content, session.extension, session.contentType], ["A=é\n", "env", "text/plain;charset=utf-8"]);
    const entry = await session.save("");
    assert.equal(entry.length, 0);
    assert.equal(await runtime.read(path), "");
    assert.deepEqual(runtime.filterDriver.events, []);
    await session.dispose();
});

test("a load failure disposes all constructed filters even if a cleanup also fails", async () => {
    const failure = new Error("load failed");
    const cleanup = new Error("cleanup failed");
    const driver = {events: [], load(id) { if (id === "bad") throw failure; }, dispose(id) { if (id === "bad") throw cleanup; }};
    const runtime = await createRuntime({filters: {a: testFilter("a"), bad: testFilter("bad"), later: testFilter("later")}}, {filterDriver: driver});
    await runtime.put("/file.txt", "contents");
    await assert.rejects(runtime.open("/file.txt"), error => error.cause === failure && error.errors[1].errors[0] === cleanup);
    assert.deepEqual(driver.events.filter(([method]) => method === "dispose").map(([, id]) => id), ["bad", "a"]);
    assert.equal(driver.events.some(([, id]) => id === "later"), false);
    assert.deepEqual(runtime.writes, []);
});

test("save and persistence failures leave committed filter state available for a retry", async () => {
    const transformFailure = new Error("outer transform failed");
    const persistFailure = new Error("storage unavailable");
    const driver = {events: [], save(id) { if (id === "a") throw transformFailure; }};
    const runtime = await createRuntime({filters: {
        a: testFilter("a", {options: {prefix: "a:"}}), b: testFilter("b", {options: {prefix: "b:"}})
    }}, {filterDriver: driver});
    const path = "/retry.txt";
    await runtime.put(path, "a:b:original");
    const session = await runtime.open(path);

    // The first filter staged a commit, but the second rejected the transform.
    await assert.rejects(session.save("first edit"), error => error === transformFailure);
    assert.deepEqual(runtime.writes, []);
    assert.equal(session.content, "original");

    // Both transforms now succeed and the provider rejects the write.
    delete driver.save;
    driver.persist = () => { throw persistFailure; };
    await assert.rejects(session.save("second edit"), error => error === persistFailure);
    assert.equal(await runtime.read(path), "a:b:original");
    assert.equal(session.content, "original");
    assert.equal(driver.events.some(([method]) => method === "commit"), false);

    // A retry commits each filter exactly once and the next save sees its committed state.
    delete driver.persist;
    await session.save("retry");
    await session.save("again");
    const committedOnSave = driver.events.filter(([method, id]) => method === "save" && id === "b").map(event => event[3]);
    assert.deepEqual(committedOnSave, [0, 0, 0, 1]);
    assert.deepEqual(driver.events.filter(([method]) => method === "commit").map(event => event.slice(1, 3)), [["b", 1], ["a", 1], ["b", 2], ["a", 2]]);
    assert.equal(await runtime.read(path), "a:b:again");
    await session.dispose();
});

test("a post-save failure reports persisted content and requires reopening before retrying", async () => {
    const failure = new Error("commit failed");
    const driver = {events: [], afterSave(id) { if (id === "b") throw failure; }};
    const runtime = await createRuntime({filters: {a: testFilter("a"), b: testFilter("b")}}, {filterDriver: driver});
    const path = "/commit.txt";
    await runtime.put(path, "before");
    const session = await runtime.open(path);
    await assert.rejects(session.save("persisted"), error => /File was saved/.test(error.message) && error.errors[0] === failure);
    assert.equal(await runtime.read(path), "persisted");
    assert.equal(session.content, "persisted");
    assert.deepEqual(driver.events.filter(([method]) => method === "commit").map(([, id]) => id), ["b", "a"]);
    await assert.rejects(session.save("stale"), /Reopen/);
    assert.equal(runtime.writes.length, 1);
    await session.dispose();
});

test("concurrent editor sessions isolate filter state and reject an overlapping save per session", async () => {
    const saving = Promise.withResolvers();
    const release = Promise.withResolvers();
    const driver = {events: [], async save(id, context) {
        if (context.content === "held") {
            saving.resolve();
            await release.promise;
        }
    }};
    const runtime = await createRuntime({filters: {filter: testFilter("filter")}}, {filterDriver: driver});
    await runtime.put("/a.txt", "a");
    await runtime.put("/b.txt", "b");
    const [a, b] = await Promise.all([runtime.open("/a.txt"), runtime.open("/b.txt")]);
    await a.save("a first");
    const heldSave = a.save("held");
    await saving.promise;
    await assert.rejects(a.save("overlap"), /already in progress/);
    await b.save("b first");
    const closing = a.dispose();
    release.resolve();
    await assert.rejects(heldSave, /session is closed/i);
    await closing;
    assert.deepEqual(driver.events.filter(([method]) => method === "save").map(event => event[3]), [0, 1, 0]);
    assert.equal(await runtime.read("/a.txt"), "a first");
    assert.equal(await runtime.read("/b.txt"), "b first");
    await b.dispose();
});

test("aborting an in-flight open prevents a session from being published and disposes its filter", async () => {
    const loading = Promise.withResolvers();
    const release = Promise.withResolvers();
    const controller = new AbortController();
    const driver = {events: [], async load(id, {signal}) {
        assert.equal(signal, controller.signal);
        loading.resolve();
        await release.promise;
    }};
    const runtime = await createRuntime({filters: {filter: testFilter("filter")}}, {filterDriver: driver});
    await runtime.put("/file.txt", "original");
    const opening = runtime.open("/file.txt", controller.signal);
    await loading.promise;
    controller.abort();
    release.resolve();
    await assert.rejects(opening, {name: "AbortError"});
    assert.equal(driver.events.at(-1)[0], "dispose");
});

test("disposing during filesystem persistence waits for the write and commits before releasing the filter", async () => {
    const writing = Promise.withResolvers();
    const release = Promise.withResolvers();
    const driver = {events: [], async persist() { writing.resolve(); await release.promise; }};
    const runtime = await createRuntime({filters: {filter: testFilter("filter")}}, {filterDriver: driver});
    const path = "/file.txt";
    await runtime.put(path, "original");
    const session = await runtime.open(path);
    const pending = session.save("edited");
    await writing.promise;
    const disposal = session.dispose();
    assert.equal(driver.events.at(-1)[0], "save");
    release.resolve();
    await pending;
    await disposal;
    assert.deepEqual(driver.events.slice(-2).map(([method]) => method), ["commit", "dispose"]);
    assert.equal(await runtime.read(path), "edited");
});

test("legacy AES text opens, saves folded Base64 to the original path and reopens", async () => {
    const prompts = [];
    const runtime = await createRuntime({filters: {aes: aesFilter}}, {dialog: {async prompt(options) { prompts.push(options); return password; }}});
    const path = "/legacy.MD.AES";
    await runtime.put(path, legacyAes);
    const session = await runtime.open(path);
    assert.deepEqual([session.content, session.extension], [legacyText, "md"]);
    assert.deepEqual(prompts, [{title: "Enter password", inputType: "password", required: true}]);
    await session.save("first edit");
    assert.equal(await aes.decrypt(await runtime.read(path), password), "first edit");
    const revised = "longer edit ☀\n".repeat(25);
    await session.save(revised);
    assert.equal(prompts.length, 1);
    const ciphertext = await runtime.read(path);
    assert.match(ciphertext, /^aes:,/i);
    assert.ok(ciphertext.split(/\r?\n/).slice(0, -1).every(line => line.length === 76));
    assert.equal(await aes.decrypt(ciphertext, password), revised);
    assert.deepEqual(runtime.writes.map(write => write.path), [path, path]);
    await session.dispose();
    const reopened = await runtime.open(path);
    assert.equal(prompts.length, 2);
    assert.equal(reopened.content, revised);
    await reopened.dispose();
});

test("text editor prompts for .txt.aes when the loaded manifest predates the built-in filter", async () => {
    // Model a newer editor opening against a configuration composed before the AES registration.
    let prompts = 0;
    const dialog = {async prompt({inputType}) {
        assert.equal(inputType, "password");
        prompts++;
        return password;
    }};
    const runtime = await createRuntime({}, {dialog});
    const path = "/file.txt.aes";
    await runtime.put(path, legacyAes);
    const state = {...textEditor.state, src, path};
    const controller = textEditor.controller({state, page: {}, services: runtime.services, dialog});
    await controller.refresh();
    assert.equal(prompts, 1);
    assert.equal(state.value, legacyText);
    controller.onChange({event: {detail: {newValue: "edited legacy text"}}});
    await controller.save();
    assert.equal(prompts, 1);
    assert.equal(await aes.decrypt(await runtime.read(path), password), "edited legacy text");
    await controller.unload();
});

test("a configured AES descriptor takes precedence over the compatibility default", async () => {
    const runtime = await createRuntime({filters: {aes: {...aesFilter, extensions: ["other"]}}});
    await runtime.put("/file.txt.aes", legacyAes);
    const session = await runtime.open("/file.txt.aes");
    assert.equal(session.content, legacyAes);
    await session.dispose();
});

test("AES rejects cancelled prompts, incorrect passwords and malformed files without writes", async () => {
    let response = null;
    const runtime = await createRuntime({filters: {aes: aesFilter}}, {dialog: {prompt: async () => response}});
    await runtime.put("/legacy.txt.aes", legacyAes);
    await assert.rejects(runtime.open("/legacy.txt.aes"), {name: "AbortError"});
    response = "wrong-password";
    await assert.rejects(runtime.open("/legacy.txt.aes"), /Unable to decrypt file/);
    response = password;
    await runtime.put("/broken.txt.aes", "aes:,not Base64");
    await assert.rejects(runtime.open("/broken.txt.aes"), /Unable to decrypt file/);
    assert.deepEqual(runtime.writes, []);
    assert.equal(await runtime.read("/legacy.txt.aes"), legacyAes);
});

test("image editor displays legacy AES data URLs and decrypted image bytes through the session", async () => {
    // Open legacy files and the encrypted copy produced by the explorer Command.
    const prompts = [];
    const dialog = {async prompt(options) { prompts.push(options); return password; }};
    const runtime = await createRuntime({filters: {aes: aesFilter}, editors: manifestOptions.editors}, {dialog});
    const dataUrl = `data:image/png;base64,${pngBase64}`;
    await runtime.put("/legacy.png.aes", await aes.encrypt(dataUrl, password, {encoding: "Base64", fold: 76}));
    await runtime.put("/photo.PNG", pngBytes);
    await runtime.put("/binary.png.aes", await aes.encrypt(pngBytes, password, {encoding: "Binary"}));
    const task = {signal: new AbortController().signal, setDescription() {}, setProgress() {}, info() {}};
    const encryptedPath = await encryptAes.controller({task, filesystems: runtime.filesystems}).execute(src, "/photo.PNG", password);
    assert.equal(encryptedPath, "/photo.PNG.aes");
    assert.deepEqual(Buffer.from(await new Response(await runtime.filesystem.loadReadStream("/photo.PNG")).arrayBuffer()), pngBytes);
    assert.equal(runtime.filesystems.getEditor("/drawing.SVG.AES").page, "/pages/editor-image.js");
    const state = {...imageEditor.state, src, path: "/legacy.png.aes"};
    const controller = imageEditor.controller({state, page: {}, services: runtime.services});
    await controller.refresh();
    assert.equal(state.url, dataUrl);
    assert.equal(state.error, "");
    assert.equal(state.canPrint, false);

    // Byte results use image MIME types and are revoked on replacement and unload.
    let previousUrl;
    for (const path of [encryptedPath, "/binary.png.aes"]) {
        state.path = path;
        await controller.refresh();
        assert.equal(state.error, "");
        assert.equal(state.canPrint, false);
        assert.match(state.url, /^blob:/);
        if (previousUrl) await assert.rejects(fetch(previousUrl), TypeError);
        const response = await fetch(state.url);
        assert.equal(response.headers.get("Content-Type"), "image/png");
        assert.deepEqual(Buffer.from(await response.arrayBuffer()), pngBytes);
        previousUrl = state.url;
    }
    assert.deepEqual(prompts.map(({inputType}) => inputType), ["password", "password", "password"]);
    await controller.unload();
    assert.equal(state.url, null);
    await assert.rejects(fetch(previousUrl), TypeError);
    assert.deepEqual(runtime.writes.map(write => write.path), [encryptedPath]);
});

test("plain image viewing uses the provider URL without reading the file into the filter pipeline", async () => {
    // Preserve the direct view path and separate URLs for printing.
    const runtime = await createRuntime({filters: {aes: aesFilter}});
    const path = "/plain.png";
    await runtime.put(path, pngBytes);
    runtime.filesystem.loadReadStream = () => assert.fail("plain images should use the provider URL");
    const state = {...imageEditor.state, src, path};
    const controller = imageEditor.controller({state, page: {}, services: runtime.services});
    await controller.refresh();
    assert.equal(state.error, "");
    assert.equal(state.canPrint, true);
    assert.equal(state.fileSize, pngBytes.length);
    const opened = await EditorSession.open(runtime.services, {src, path, editor: "image"});
    const printUrl = await opened.getReadUrl();
    assert.notEqual(printUrl.url, state.url);
    await assert.rejects(opened.save("edit"), /read-only/);
    const displayUrl = state.url;
    await controller.unload();
    await assert.rejects(fetch(displayUrl), TypeError);
    assert.deepEqual(Buffer.from(await (await fetch(printUrl.url)).arrayBuffer()), pngBytes);
    printUrl.dispose();
    await opened.dispose();
});

test("cancelled and stale image opens never publish a decrypted URL", async () => {
    const requested = Promise.withResolvers();
    const release = Promise.withResolvers();
    let prompt = async () => null;
    const runtime = await createRuntime({}, {dialog: {prompt: () => prompt()}});
    const path = "/image.png.aes";
    await runtime.put(path, await aes.encrypt(pngBytes, password));
    const state = {...imageEditor.state, src, path};
    const commands = [];
    const controller = imageEditor.controller({state, page: {}, services: runtime.services, postRender: command => commands.push(command)});
    await controller.refresh();
    assert.equal(state.url, null);
    assert.deepEqual(commands, ["close"]);

    prompt = async () => { requested.resolve(); return await release.promise; };
    const opening = controller.refresh();
    await requested.promise;
    await controller.unload();
    release.resolve(password);
    await opening;
    assert.equal(state.url, null);
    assert.deepEqual(commands, ["close"]);
});

test("raw provider reads, URLs, copies, moves and ZIP creation never run editor filters", async () => {
    const runtime = await createRuntime({filters: {aes: aesFilter}}, {dialog: {prompt() { assert.fail("raw operations must not prompt"); }}});
    const {filesystem} = runtime;
    await filesystem.saveFile("/file.txt.aes", new Blob([legacyAes]));
    assert.equal(await runtime.read("/file.txt.aes"), legacyAes);
    await filesystem.copy("/file.txt.aes", "/copy.txt.aes");
    await filesystem.move("/copy.txt.aes", "/moved.txt.aes");
    assert.equal(await runtime.read("/moved.txt.aes"), legacyAes);
    const {url, dispose} = await filesystem.getReadUrl("/moved.txt.aes");
    assert.equal(await (await fetch(url)).text(), legacyAes);
    dispose();
    const archive = await createZip(filesystem, ["/moved.txt.aes"]);
    assert.ok(Buffer.from(await archive.arrayBuffer()).includes(legacyAes));
});

test("text editor keeps newer input dirty across encrypted saves and preserves failed edits", async () => {
    // Connect the real controller to an encrypted session and hold a write while input changes.
    const writing = Promise.withResolvers();
    const release = Promise.withResolvers();
    const filterDriver = {events: [], async persist() { writing.resolve(); await release.promise; }};
    const dialog = {prompt: async () => password};
    const runtime = await createRuntime({filters: {aes: aesFilter}}, {filterDriver, dialog});
    const path = "/page.MD.AES";
    await runtime.put(path, legacyAes);
    const state = {...textEditor.state, src, path};
    const page = {host: {querySelector() { return {refreshValue: () => state.value}; }}};
    const controller = textEditor.controller({state, page, services: runtime.services, dialog});
    const change = newValue => controller.onChange({event: {detail: {newValue}}});
    await controller.refresh();
    assert.deepEqual([state.ready, state.mode, state.value, state.dirty], [true, "markdown", legacyText, false]);

    change("first edit");
    const pending = controller.save();
    await writing.promise;
    change("newer edit");
    await controller.save();
    release.resolve();
    await pending;
    assert.equal(await aes.decrypt(await runtime.read(path), password), "first edit");
    assert.deepEqual([state.value, state.dirty, page.label], ["newer edit", true, "page.MD.AES *"]);

    // Persistence errors leave the editor visible and the unsaved text available for retry.
    filterDriver.persist = () => { throw new Error("storage unavailable"); };
    await controller.save();
    assert.deepEqual([state.value, state.dirty, state.error, state.ready], ["newer edit", true, "storage unavailable", true]);
    delete filterDriver.persist;
    await controller.save();
    assert.deepEqual([state.dirty, state.error, page.label], [false, null, "page.MD.AES"]);
    assert.equal(await aes.decrypt(await runtime.read(path), password), "newer edit");
    await controller.unload();
    assert.equal(state.value, null);
});

test("text editor disposes a replaced session and ignores a late filter load after unload", async () => {
    // Hold the second session's actual filter load across Page unload.
    const opened = Promise.withResolvers();
    const late = Promise.withResolvers();
    const filterDriver = {events: [], async load(id, {path, signal}) {
        if (path === "/second.txt") {
            opened.resolve(signal);
            await late.promise;
        }
    }};
    const runtime = await createRuntime({filters: {filter: testFilter("filter")}}, {filterDriver});
    await runtime.put("/first.txt", "first");
    await runtime.put("/second.txt", "second");
    const state = {...textEditor.state, src, path: "/first.txt"};
    const controller = textEditor.controller({state, page: {}, services: runtime.services});
    await controller.refresh();
    assert.equal(state.value, "first");
    state.path = "/second.txt";
    const pending = controller.refresh();
    const signal = await opened.promise;
    assert.deepEqual(filterDriver.events.map(([method]) => method), ["create", "match", "load", "dispose", "create", "match", "load"]);
    await controller.unload();
    assert.equal(signal.aborted, true);
    late.resolve();
    await pending;
    assert.deepEqual(filterDriver.events.at(-1), ["dispose", "filter"]);
    assert.equal(state.value, null);
});
