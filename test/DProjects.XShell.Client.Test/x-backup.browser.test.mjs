import assert from "node:assert/strict";
import {once} from "node:events";
import {mkdtemp, readFile, rm} from "node:fs/promises";
import {createServer} from "node:http";
import {tmpdir} from "node:os";
import {join} from "node:path";
import test from "node:test";

import {chromiumOnly, runInChromium, withChromiumPage} from "./helpers/chromium.mjs";

async function verifyXShellWorkflow() {
    const load = path => import("/resources/" + path);
    const [
        {default: Contracts}, {default: Services}, {default: Commands}, {default: Tasks}, {default: JsonValidator},
        {default: Menus}, {default: Areas}, {default: CommandLoader}, {default: renderer}, {default: stateEngine}, {default: Events}, {default: Timer},
        {createPageClassFromJsDefinition}, {createComponentClassFromJsDefinition}
    ] = await Promise.all(["services/contracts.js", "services.js", "services/commands.js", "services/tasks.js", "services/json-validator.js",
        "services/menus.js", "services/areas.js", "loaders/command-js.js", "render-engines/x-client.js", "state-engines/proxy.js",
        "services/events.js", "services/timer.js",
        "loaders/page-js.js", "loaders/component-js.js"].map(path => load("xshell/" + path)));
    const check = (condition, message) => { if (!condition) throw new Error(message); };
    const diagnostics = [], errors = [];
    window.addEventListener("error", event => errors.push(event.error?.stack ?? event.message));
    window.addEventListener("unhandledrejection", event => errors.push(event.reason?.stack ?? event.reason));
    const until = async (probe, message) => {
        for (let i = 0; i < 160 && !errors.length; i++) {
            const result = probe();
            if (result) return result;
            await new Promise(resolve => setTimeout(resolve, 10));
        }
        throw new Error([message, ...errors].join("\n"));
    };
    const end = module => "/resources/" + module;
    const get = async path => (await fetch(end(path))).json();
    const manifest = JSON.parse((await (await fetch(end("x-backup/manifest.jsonc"))).text()).replace(/^\s*\/\/[^\r\n]*/gm, ""));
    const info = manifest.xshell.services, contractSchema = await get("xshell/schemas/contract.schema.json");
    const defaults = {page: {renderEngine: "x-client", stateEngine: "proxy"}, component: {renderEngine: "x-client", stateEngine: "proxy"}};
    const assets = end("x-backup"), implementation = assets + info.backup.implementation;
    const files = ["/contracts/backup.json", "/services/backup.js", "/commands/x-backup.export.js", "/commands/x-backup.import.js"]
        .map(path => ({path: assets + path}));
    const config = {app: {basePath: "", baseUrl: location.origin + "/"},
        xshell: {assets: {basePath: "/_assets", path: end("xshell")}, ui: {}, services: {backup: {...info.backup, implementation}}},
        modules: {x: {defaults, assets: {path: end("x")}, files: []}, "x-backup": {defaults, assets: {path: assets}, files}}};
    const logger = Object.fromEntries(["trace", "debug", "info", "warn", "error"].map(level => [level, (...args) => diagnostics.push([level, args])]));
    const bus = Object.assign(new EventTarget(), {emit(event, detail) {
        diagnostics.push([event, detail]);
        this.dispatchEvent(new CustomEvent(event, {detail}));
    }});
    const tasks = new Tasks({bus, logger});
    const nav = [], navigation = {buildUrlAbsolute: ({href}) => href, navigate: request => nav.push(request)};
    const loader = {async load(resource) {
        if (typeof resource !== "string") return {};
        if (resource.startsWith("schema:")) {
            const schema = await get("xshell/schemas/" + resource.slice(7) + ".schema.json");
            return {...schema, $defs: {...schema.$defs, [contractSchema.$id]: contractSchema}};
        }
        if (resource.startsWith("esm:")) return (await import(resource.slice(4))).default;
        if (resource === "contract:backup") return get("x-backup/contracts/backup.json");
        if (resource.startsWith("command:")) {
            const id = resource.slice(8), path = assets + "/commands/" + id + ".js";
            return new CommandLoader().load(path, context("x-backup", id, path));
        }
        if (resource === "render-engine:x-client") return renderer;
        if (resource === "state-engine:proxy") return stateEngine;
        throw new Error("Unexpected resource " + resource);
    }};
    const contracts = new Contracts({config, loader}, {});
    await contracts.init();
    const resolver = {resolve: resource => ({url: resource.slice(4), definition: {moduleId: "x-backup"}})};
    const root = new Services({config, loader, contracts, resolver});
    const commands = new Commands({config, logger, loader, tasks, jsonValidator: new JsonValidator()});
    const services = {config, logger, bus, tasks, commands, navigation, loader, resolver, services: root, modules: {}, i18n: {}, temp: {}, dialog: {}};
    for (const [name, service] of Object.entries(services)) root.register(name, service);
    root.register("events", null, {lifetime: "scoped", implementationItem: {class: Events}});
    root.register("timer", null, {lifetime: "scoped", implementationItem: {class: Timer}});
    await root.init();
    const backup = root.resolve("backup");
    check(backup === root.beginScope().resolve("backup") && contracts.registry[0].moduleId === "x-backup", "Backup singleton/contract not registered");
    check(commands.list({moduleId: "x-backup"}).map(command => command.id).join() === "x-backup.export,x-backup.import", "Commands not discovered");
    const context = (moduleId, resourceName, resourcePath) => ({resourceName, resourcePath, appBasePath: "",
        resourceDefinition: {moduleId, modulePath: end(moduleId)}, services});
    const definitions = info.menus.options.definitions;
    definitions.preferences.items[0].href = assets + definitions.preferences.items[0].href;
    const areas = new Areas({config, bus}, {default: "fixture", definitions: {fixture: {prefix: "fixture", menus: {preferences: "preferences"}}}});
    const menus = new Menus({config, bus, areas}, {definitions});
    menus.init();
    areas.init({menus});
    check(menus.getMenu("preferences").items[0].label === "Backup & Restore", "Preferences contribution missing");

    // Mount the actual Page templates and the UI Components they compose.
    for (const name of ["x-card", "x-chip", "x-datafields", "x-datafield", "x-toolbar", "x-anchor", "x-form", "x-button", "x-notice", "x-progress"]) {
        const path = "/components/" + name + ".js", definition = (await load("x" + path)).default;
        await createComponentClassFromJsDefinition(end("x") + path, context("x", name, end("x") + path),
            {...definition, meta: {...definition.meta, id: name, renderEngine: "x-client"}});
    }
    const mount = async name => {
        const path = assets + "/pages/" + name + ".js", definition = (await import(path)).default;
        const Page = await createPageClassFromJsDefinition(path, context("x-backup", name, path), definition);
        const page = new Page({src: path, bus, navigation}), host = document.createElement("x-page");
        host.page = page;
        host.setAttribute("src", path);
        // Forward emitted commands as the production x-page host does.
        host.addEventListener("command", event => {
            event.stopPropagation();
            void page.onCommand(event.detail.command, event.detail.data);
        });
        document.body.append(host);
        await page.load();
        await page.mount({host});
        return {page, host};
    };
    const command = (host, label) => host.querySelector('x-button[label="' + label + '"]');
    const nativeButton = (host, label) => command(host, label)?.shadowRoot?.querySelector("button");
    const click = async (host, label) => (await until(() => {
        const button = nativeButton(host, label);
        return button && !button.disabled && button;
    }, "Button not ready: " + label)).click();
    const checkbox = (host, label) => host.querySelector('x-datafield[label="' + label + '"]')?.shadowRoot?.querySelector("input[type=checkbox]");
    const password = "private backup fixture passphrase";
    const privateRecord = "decrypted record must never enter diagnostics";
    const eventData = [];
    for (const event of ["command", "change", "datafield:change", "input"]) document.addEventListener(event, e => eventData.push(e.detail), true);
    const {default: Preferences} = await load("xshell/services/preferences.js");
    const preferences = new Preferences({config, bus, logger});
    await preferences.set("backup-test-record", privateRecord);
    localStorage.setItem("backup-scope-fixture", "unrelated");

    const main = await mount("preferences/backup");
    await until(() => main.host.querySelector('x-datafield[label="Preferences"]'), "Inventory not rendered");
    check(!main.host.querySelector('x-datafield[label="Local Storage"]'), "Unrelated storage appeared in the inventory");
    const createLink = main.host.querySelector('x-anchor[href="page:x-backup:/pages/export.js"]');
    check(createLink?.open === "stack" && main.host.querySelector('x-anchor[href="page:x-backup:/pages/import.js"]')?.open === "stack",
        "Preferences actions must open separate stacked Pages");
    const exporting = await mount("export");
    const checkboxInput = await until(() => checkbox(exporting.host, "Preferences"), "Export storage selection missing");
    check(!checkboxInput.checked, "Storage selected by default");
    checkboxInput.click();
    await until(() => exporting.host.textContent.includes("1 resources selected"), "Export selection not reflected");
    const input = exporting.host.querySelector("#backup-password"), confirm = exporting.host.querySelector("#confirm-backup-password");
    input.value = password;
    confirm.value = "mismatch";
    await click(exporting.host, "Create backup");
    await until(() => exporting.host.querySelector('x-notice[type="error"]'), "Password mismatch not reported");
    check(!tasks.list().length && !input.value && !confirm.value, "Mismatched passwords started a Task or remained in the form");
    input.value = confirm.value = password;
    await click(exporting.host, "Create backup");
    const download = await until(() => exporting.host.querySelector("a[download][href^=blob]"), "Download did not render");
    const url = download.href;
    const archive = await (await fetch(url)).blob();
    check(download.download.endsWith(".xbackup") && archive.size > 60 && tasks.list()[0].status === "finished", "Missing downloadable Task result");
    await exporting.page.unmount();
    await exporting.page.unload();
    let revoked = false;
    try { await fetch(url); } catch { revoked = true; }
    check(revoked, "Export Page did not release its Blob URL");

    const importing = await mount("import");
    const transfer = new DataTransfer();
    transfer.items.add(new File([archive], "backup.xbackup"));
    const picker = await until(() => importing.host.querySelector("input[type=file]"), "Import file input did not render");
    picker.files = transfer.files;
    picker.dispatchEvent(new Event("change", {bubbles: true}));
    await preferences.set("backup-test-record", "dirty");
    await until(() => !command(importing.host, "Inspect backup").disabled, "Inspect action stayed disabled");
    importing.host.querySelector("#inspect-backup-password").value = password;
    await click(importing.host, "Inspect backup");
    const resource = await until(() => {
        const notice = importing.host.querySelector('x-notice[type="error"]');
        check(!notice, "Archive inspection errored: " + notice?.message);
        return checkbox(importing.host, "Preferences");
    }, "Archive metadata did not render");
    check(!resource.checked && await preferences.get("backup-test-record") === "dirty", "Inspection selected or wrote storage");
    resource.click();
    check(command(importing.host, "Replace selected storage").disabled, "Restore allowed without confirmation");
    (await until(() => checkbox(importing.host, "I authorize replacement of the selected storage"), "Restore authorization missing")).click();
    (await until(() => checkbox(importing.host, "I have stopped storage consumers and closed other tabs"), "Quiescence confirmation missing")).click();
    importing.host.querySelector("#restore-backup-password").value = password;
    await until(() => !command(importing.host, "Replace selected storage").disabled, "Authorized restore stayed disabled");
    await click(importing.host, "Replace selected storage");
    await until(() => command(importing.host, "Reload application"), "Restore report or reload action missing");
    check(await preferences.get("backup-test-record") === privateRecord && !importing.host.textContent.includes(privateRecord), "Restore failed or UI disclosed data");
    check(localStorage.getItem("backup-scope-fixture") === "unrelated", "Restore changed unrelated Local Storage");

    // Task cancellation rejects getResult(), but an independent callback keeps the partial report.
    const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open("xshell-vault", 1);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
    db.close();
    const resources = (await backup.list()).resources.sort((a, b) => a.label.localeCompare(b.label)).map(item => item.id);
    const file = (await backup.export({resources, password})).file;
    await preferences.set("backup-test-record", "changed before cancel test");
    let report;
    const task = await commands.run({id: "x-backup.import", args: {file, resources, takePassword: () => password,
        authorizeReplacement: true, quiescent: true, onReport: value => { report = value; }}});
    task.addEventListener("change", () => { if (task.progress?.max === 2 && task.progress?.value === 1 && task.description.startsWith("Restoring")) void task.cancel(); });
    let canceled = false;
    try { await task.getResult(); } catch (error) { canceled = error.name === "AbortError"; }
    check(canceled && report.reloadRequired && report.resources.map(row => row.status).join() === "completed,canceled", "Task lost partial restoration report");
    const output = await Promise.all(tasks.list().map(item => item.getOutput()));
    const observable = JSON.stringify([diagnostics, eventData, output]);
    check(!observable.includes(password) && !observable.includes(privateRecord), "Passwords or decrypted records escaped into diagnostics or events");
}

test("Chromium runs the Preferences workflows with real Page, Command, Task, and Service contracts", chromiumOnly, async () => {
    await runInChromium(verifyXShellWorkflow, ["xshell-workflow"], {realTime: true});
});

async function storageRoundTrip() {
    const {default: Backup} = await import("/resources/x-backup/services/backup.js");
    const {indexedDBName} = await import("/resources/xshell/utils/urls.js");
    const {resourceId} = await import("/resources/x-backup/utils/resources.js");
    const config = {app: {basePath: "/app-settings"}, xshell: {assets: {path: "/resources/xshell"}}};
    const resolver = {resolve: resource => ({url: resource.slice(4)})};
    const backup = new Backup({config, resolver}), password = "native storage backup password";
    const id = name => resourceId("indexeddb", null, name);
    const check = (condition, message) => { if (!condition) throw new Error(message); };
    const rejects = async (promise, code) => {
        let error;
        try { await promise; } catch (failure) { error = failure; }
        check(error?.code === code, "Expected " + code + ", got " + error?.stack);
    };
    const open = (name, version, setup) => new Promise((resolve, reject) => {
        const request = indexedDB.open(name, version);
        request.onupgradeneeded = () => setup?.(request.result);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
    const drop = name => new Promise((resolve, reject) => {
        const request = indexedDB.deleteDatabase(name);
        request.onsuccess = resolve;
        request.onerror = () => reject(request.error);
        request.onblocked = () => reject(new Error("Fixture cannot delete " + name));
    });
    async function run(db, name, mode, work) {
        return new Promise((resolve, reject) => {
            const tx = db.transaction(name, mode), result = work(tx.objectStore(name));
            tx.oncomplete = () => resolve(result?.result);
            tx.onabort = () => reject(tx.error);
        });
    }
    const {basePath} = config.app;
    const names = {complex: indexedDBName("preferences", basePath), empty: indexedDBName("vault", basePath),
        spare: indexedDBName("preferences", "/another-app"), data: "application-data"};
    const buffer = new ArrayBuffer(16);
    const value = {tenant: "🌎", sequence: 3, tags: ["a", "a", "b"], buffer, view: new DataView(buffer, 3, 5),
        file: new File([Uint8Array.of(0, 255)], "📄.bin", {type: "application/test", lastModified: 101})};
    value.self = value;
    let db = await open(names.complex, 7, db => {
        const store = db.createObjectStore("/", {keyPath: ["tenant", "sequence"]});
        store.createIndex("", "tags", {unique: true, multiEntry: true});
        store.add(value);
        db.createObjectStore("", {autoIncrement: true}).add(new Uint8Array([0, 255]), 41);
        db.createObjectStore("empty", {keyPath: "id", autoIncrement: true}).createIndex("name", "name", {unique: true});
    });
    db.close();
    (await open(names.empty, 7)).close();
    (await open(names.spare, 1, db => db.createObjectStore("s").add("must stay", 1))).close();
    (await open(names.data, 1, db => db.createObjectStore("s").add("application data", 1))).close();
    localStorage.setItem("extra", "outside backup");
    const inventory = await backup.list();
    check(inventory.resources.map(item => item.label).sort().join() === "Preferences,Vault", "Incorrect configuration inventory");
    for (const resource of [id(names.spare), id(names.data), resourceId("localstorage", null, "")]) {
        await rejects(backup.export({password, resources: [resource]}), "unavailable-resource");
    }

    const encrypted = (await backup.export({password, resources: [id(names.complex), id(names.empty)]})).file;
    db = await open(names.complex);
    await run(db, "", "readwrite", store => store.put("dirty", 41));
    db.close();
    await drop(names.empty);

    // An enumeration/open race never creates a vanished configuration database.
    const factory = indexedDB, databases = factory.databases.bind(factory);
    factory.databases = async () => [...await databases(), {name: names.empty, version: 7}];
    await rejects(backup.export({password, resources: [id(names.empty)]}), "destination-changed");
    factory.databases = undefined;
    check((await backup.list()).capabilities[0].status === "unsupported", "Missing enumeration must be reported");
    delete factory.databases;
    check(!(await databases()).some(item => item.name === names.empty), "Discovery race created an empty database");

    const auth = {password, authorizeReplacement: true, quiescent: true};
    const inspected = await backup.inspect(encrypted, {password});
    check(inspected.resources.every(item => !("data" in item)) && inspected.resources.find(item => item.id === id(names.empty)).mode === "create",
        "Inspection returned records or incorrect destination metadata");
    check(!(await databases()).some(item => item.name === names.empty), "Inspection created a database");
    await rejects(backup.restore(encrypted, {...auth, password: "wrong", resources: [id(names.empty)]}), "authentication");
    check(!(await databases()).some(item => item.name === names.empty), "Failed authentication modified storage");
    await rejects(backup.restore(encrypted, {...auth, authorizeReplacement: false, resources: [id(names.empty)]}), "authorization");

    // Even an authenticated archive with a bad inline key must not clear an earlier selected resource.
    const {openZip, readJson, jsonBytes, writeZip, nameSegment} = await import("/resources/x-backup/utils/archive.js");
    const {decrypt, encrypt} = await import("/resources/x-backup/utils/encryption.js");
    const {decodeRecords, encodeRecords, newBudget, prepareRecord} = await import("/resources/x-backup/utils/serialization.js");
    const zip = openZip(await decrypt(encrypted, password));
    const payloads = new Map(await Promise.all([...zip.sizes.keys()].map(async path => [path, await zip.read(path)])));
    const path = "default/indexeddb/" + nameSegment(names.complex) + "/stores/" + nameSegment("/") + ".cbor";
    const [item] = await decodeRecords(payloads.get(path), 1, newBudget());
    const badRecord = await encodeRecords([prepareRecord(["wrong inline key", 3], item.value, newBudget())]);
    payloads.set(path, badRecord);
    const manifest = readJson(payloads.get("manifest.json"));
    manifest.resources.flatMap(item => item.entries).find(entry => entry.path === path).size = badRecord.length;
    payloads.set("manifest.json", jsonBytes(manifest));
    const badArchive = await encrypt(await writeZip(payloads), password);
    await rejects(backup.restore(badArchive, {...auth, resources: [id(names.empty), id(names.complex)]}), "invalid");
    check(!(await databases()).some(item => item.name === names.empty), "Invalid IndexedDB payload changed Vault before validation");

    const outside = new Backup({config: {...config, app: {basePath: "/another-app"}}, resolver});
    const rejected = await outside.restore(encrypted, {...auth, resources: [id(names.complex)]});
    check(rejected.resources[0].status === "skipped" && !rejected.reloadRequired, "Cross-application restore was allowed");

    const report = await backup.restore(encrypted, {...auth, resources: [id(names.complex)]});
    check(report.reloadRequired && report.resources[0].status === "completed", JSON.stringify(report));
    check(!(await databases()).some(item => item.name === names.empty), "Unselected Vault was created");
    check(localStorage.getItem("extra") === "outside backup", "Unrelated Local Storage changed");
    const created = await backup.restore(encrypted, {...auth, quiescent: false, resources: [id(names.empty)]});
    check(created.resources[0].status === "completed", JSON.stringify(created));
    db = await open(names.complex);
    check(db.version === 7 && db.objectStoreNames.length === 3, "Schema version or stores changed");
    const roundTrip = await run(db, "/", "readonly", store => {
        check(store.index("").unique && store.index("").multiEntry, "Index flags changed");
        return store.get(["🌎", 3]);
    });
    check(roundTrip.self === roundTrip && roundTrip.view.buffer === roundTrip.buffer && roundTrip.view.byteOffset === 3 &&
        roundTrip.file.name === "📄.bin" && roundTrip.file.lastModified === 101 && new Uint8Array(await roundTrip.file.arrayBuffer())[1] === 255,
        "Complex IndexedDB record did not round trip");
    const binary = await run(db, "", "readonly", store => store.get(41));
    check(binary instanceof Uint8Array && binary[1] === 255, "Out-of-line key or binary value changed");
    check(await run(db, "empty", "readonly", store => store.count()) === 0, "Empty object store gained records");
    check(await run(db, "", "readwrite", store => store.add("new")) > 41, "Auto-increment flag was not preserved");
    db.close();
    db = await open(names.empty);
    check(db.version === 7 && db.objectStoreNames.length === 0, "Empty database/version lost");
    db.close();

    // Incompatible existing databases are reported per resource, but never deleted.
    await drop(names.empty);
    db = await open(names.empty, 9, db => db.createObjectStore("keep").add("untouched", 1));
    const partial = await backup.restore(encrypted, {...auth, resources: [id(names.empty), id(names.complex)]});
    check(partial.resources.map(row => row.status).join() === "skipped,completed" && partial.reloadRequired, JSON.stringify(partial));
    check(await run(db, "keep", "readonly", store => store.get(1)) === "untouched", "Incompatible database was modified");
    db.close();
    await drop(names.empty);

    // Force a real blocked upgrade after preflight. Releasing the blocker must not allow a late write.
    let blocker;
    const expired = await backup.restore(encrypted, {...auth, resources: [id(names.empty)], onProgress({stage}) {
        if (stage === "restoring") blocker = open(names.empty, 1, db => db.createObjectStore("keep").add("untouched", 1));
    }});
    check(expired.resources[0].status === "failed" && !expired.resources[0].modified, JSON.stringify(expired));
    (await blocker).close();
    db = await open(names.empty);
    check(db.version === 1 && await run(db, "keep", "readonly", store => store.get(1)) === "untouched", "Abandoned blocked request ran later");
    db.close();

    // A native request failure aborts clear and insert together.
    const nativeAdd = IDBObjectStore.prototype.add;
    try {
        IDBObjectStore.prototype.add = function () { return nativeAdd.call(this, "force DataError"); };
        const failed = await backup.restore(encrypted, {...auth, resources: [id(names.complex)]});
        check(failed.resources[0].status === "failed" && !failed.reloadRequired, JSON.stringify(failed));
    } finally { IDBObjectStore.prototype.add = nativeAdd; }
    db = await open(names.complex);
    check((await run(db, "", "readonly", store => store.get(41)))[1] === 255, "Transaction failure committed a clear");
    db.close();

    // Cancellation after a commit preserves the Preferences result and keeps Vault absent.
    await drop(names.empty);
    const abort = new AbortController();
    const canceled = await backup.restore(encrypted, {...auth, resources: [id(names.complex), id(names.empty)], signal: abort.signal,
        onProgress(stage) { if (stage.stage === "restoring" && stage.value === 1) abort.abort(); }});
    check(canceled.canceled && canceled.reloadRequired && canceled.resources.map(item => item.status).join() === "completed,canceled",
        JSON.stringify(canceled));
    check(!(await databases()).some(item => item.name === names.empty), "Canceled Vault restore created a database");

    // A version upgrade between preflight and write must be noticed before modification.
    let upgrade;
    const changed = await backup.restore(encrypted, {...auth, resources: [id(names.complex)], onProgress({stage}) {
        if (stage === "restoring") upgrade = open(names.complex, 8, db => db.createObjectStore("new"));
    }});
    check(changed.resources[0].status === "failed" && !changed.reloadRequired, JSON.stringify(changed));
    (await upgrade).close();

    db = await open(names.spare);
    check(await run(db, "s", "readonly", store => store.get(1)) === "must stay", "Another application's Preferences were modified");
    db.close();
    db = await open(names.data);
    check(await run(db, "s", "readonly", store => store.get(1)) === "application data", "Unrelated application data was modified");
    db.close();

    db = await open(names.complex);
    const key = await crypto.subtle.generateKey({name: "AES-GCM", length: 256}, false, ["encrypt"]);
    await run(db, "", "readwrite", store => store.add(key, 2));
    db.close();
    await rejects(backup.export({password, resources: [id(names.complex)]}), "unsupported-value");
    if (navigator.storage?.getDirectory) {
        const directory = await navigator.storage.getDirectory();
        db = await open(names.complex);
        await run(db, "", "readwrite", store => store.put(directory, 2));
        db.close();
        await rejects(backup.export({password, resources: [id(names.complex)]}), "unsupported-value");
    }
}

test("Chromium backs up and restores only this application's configuration databases", chromiumOnly, async () => {
    await runInChromium(storageRoundTrip, ["storage"], {realTime: true});
});

test("Vault master-password recovery works after generic backup into a clean Chromium profile", chromiumOnly, async () => {
    // Serve only the native modules; transfer ciphertext between profiles over the test debugger, not HTTP.
    const root = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/", import.meta.url);
    const server = createServer(async (request, response) => {
        if (request.url === "/") return response.writeHead(200, {"Content-Type": "text/html"}).end("<!doctype html><main>Backup test</main>");
        const path = request.url.match(/^\/resources\/((?:xshell|x-backup)\/(?:[\w.-]+\/)*[\w.-]+\.js)$/)?.[1];
        if (!path) return response.writeHead(404).end();
        try { response.writeHead(200, {"Content-Type": "text/javascript"}).end(await readFile(new URL(path, root))); }
        catch { response.end(); }
    });
    const temp = await mkdtemp(join(tmpdir(), "xshell-backup-vault-"));
    const vaultPassword = "source vault password, never the backup password";
    const backupPassword = "separate test backup password 💾";
    try {
        server.listen(0, "127.0.0.1");
        await once(server, "listening");
        const origin = "http://127.0.0.1:" + server.address().port;
        const navigate = async page => {
            const loaded = page.send("Page.navigate", {url: origin + "/"});
            await loaded;
            for (let i = 0; i < 80; i++) {
                try { if (await page.evaluate("!!document.querySelector('main')")) return; } catch { /* Wait for navigation. */ }
                await new Promise(resolve => setTimeout(resolve, 25));
            }
            assert.fail("Backup test page did not load");
        };
        let transfer;
        await withChromiumPage(join(temp, "source"), async page => {
            await navigate(page);
            transfer = await page.evaluate(`(async () => {
                const {default: Vault} = await import("/resources/xshell/services/vault.js");
                const {default: Backup} = await import("/resources/x-backup/services/backup.js");
                const vault = new Vault();
                if (await vault.ready() !== "uninitialized") throw new Error("Vault not clean");
                await vault.initialize({password: ${JSON.stringify(vaultPassword)}});
                await vault.secrets.set("token", "portable encrypted token");
                await vault.secrets.set("settings", {nested: [1, true, "🔒"]});
                await vault.lock();
                const config = {app: {basePath: ""}, xshell: {assets: {path: "/resources/xshell"}}};
                const backup = new Backup({config, resolver: {resolve: resource => ({url: resource.slice(4)})}});
                const resources = (await backup.list()).resources.filter(item => item.technology === "indexeddb");
                if (resources.length !== 1) throw new Error("Expected one ordinary IndexedDB database");
                const {file} = await backup.export({resources: [resources[0].id], password: ${JSON.stringify(backupPassword)}});
                return {bytes: Array.from(new Uint8Array(await file.arrayBuffer())), id: resources[0].id};
            })()`);
        });
        await withChromiumPage(join(temp, "destination"), async page => {
            await navigate(page);
            const result = await page.evaluate(`(async () => {
                const {default: Backup} = await import("/resources/x-backup/services/backup.js");
                const config = {app: {basePath: ""}, xshell: {assets: {path: "/resources/xshell"}}};
                const backup = new Backup({config, resolver: {resolve: resource => ({url: resource.slice(4)})}}), source = ${JSON.stringify(transfer)};
                const file = new Blob([Uint8Array.from(source.bytes)]);
                if ((await indexedDB.databases()).length) throw new Error("Destination is not clean");
                const report = await backup.restore(file, {resources:[source.id], password: ${JSON.stringify(backupPassword)}, authorizeReplacement:true});
                if (report.resources[0].status !== "completed") throw new Error(JSON.stringify(report));
                // Start the real Vault worker only after the database has committed.
                const {default: Vault} = await import("/resources/xshell/services/vault.js");
                const vault = new Vault();
                if (await vault.ready() !== "locked") throw new Error("Restored Vault did not start locked");
                await vault.unlock({password: ${JSON.stringify(vaultPassword)}});
                return [await vault.secrets.get("token", {interactive:false}), await vault.secrets.get("settings", {interactive:false})];
            })()`);
            assert.deepEqual(result, ["portable encrypted token", {nested: [1, true, "🔒"]}]);
        });
    } finally {
        server.close();
        await rm(temp, {recursive: true, force: true, maxRetries: 3});
    }
});
