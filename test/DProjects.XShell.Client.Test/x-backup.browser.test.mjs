import assert from "node:assert/strict";
import {once} from "node:events";
import {createHash, verify, X509Certificate} from "node:crypto";
import {mkdtemp, readFile, rm} from "node:fs/promises";
import {createServer} from "node:http";
import {createServer as createHttpsServer} from "node:https";
import {tmpdir} from "node:os";
import {join} from "node:path";
import test from "node:test";

import {chromiumOnly, runInChromium, withChromiumPage} from "./helpers/chromium.mjs";
import {firefoxOnly, withFirefoxPage} from "./helpers/firefox.mjs";
import {rewrapTestPassword} from "./fixtures/vault.mjs";
import {mlDsaPublicKey, mlDsaVectors, verifySignature} from "./fixtures/vault-http.mjs";

async function verifyXShellWorkflow() {
    const load = path => import("/resources/" + path);
    const [
        {default: Contracts}, {default: Services}, {default: Commands}, {default: Tasks}, {default: JsonValidator}, {default: Queries},
        {default: Menus}, {default: Areas}, {default: CommandLoader}, {default: renderer}, {default: stateEngine}, {default: Events}, {default: Timer},
        {createPageClassFromJsDefinition}, {createComponentClassFromJsDefinition}
    ] = await Promise.all(["services/contracts.js", "services.js", "services/commands.js", "services/tasks.js", "services/json-validator.js", "services/queries.js",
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
    const queries = new Queries({config, loader, jsonValidator:new JsonValidator()});
    const services = {config, logger, bus, tasks, commands, queries, navigation, loader, resolver, services: root, modules: {}, i18n: {}, temp: {}, dialog: {}};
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
    const pageClasses = new Map();
    const mount = async name => {
        const path = assets + "/pages/" + name + ".js";
        if (!pageClasses.has(name)) {
            const definition = (await import(path)).default;
            pageClasses.set(name, await createPageClassFromJsDefinition(path, context("x-backup", name, path), definition));
        }
        const Page = pageClasses.get(name);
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
    let preferences = new Preferences({config, bus, logger});
    localStorage.setItem("backup-scope-fixture", "unrelated");

    const main = await mount("preferences/backup");
    await until(() => main.host.querySelector('x-datafield[label="Preferences"]'), "Inventory not rendered");
    check(!main.host.querySelector('x-datafield[label="Local Storage"]') && !main.host.textContent.includes("Browser capabilities") &&
        !command(main.host, "Refresh"), "Main Page exposed generic storage diagnostics");
    const createLink = main.host.querySelector('x-anchor[href="page:x-backup:/pages/export.js"]');
    check(createLink?.open === "stack" && main.host.querySelector('x-anchor[href="page:x-backup:/pages/import.js"]')?.open === "stack",
        "Preferences actions must open separate stacked Pages");
    const preferencesOnly = await mount("export");
    const unavailableVault = await until(() => checkbox(preferencesOnly.host, "Vault"), "Unavailable Vault selection missing");
    check(unavailableVault.disabled && !unavailableVault.checked, "Unavailable Vault must be unchecked and disabled");
    await preferencesOnly.page.unmount();
    await preferencesOnly.page.unload();

    const {default: VaultStorage} = await load("xshell/services/vault/storage.js");
    const {indexedDBName} = await load("xshell/utils/storage-names.js");
    const vault = new VaultStorage("xshell-vault");
    await vault.open(() => {});
    vault.close();
    await preferences.set("backup-test-record", privateRecord);
    const exporting = await mount("export");
    const checkboxInput = await until(() => checkbox(exporting.host, "Preferences"), "Export Preferences selection missing");
    const vaultCheckbox = await until(() => checkbox(exporting.host, "Vault"), "Export Vault selection missing");
    check(checkboxInput.checked && vaultCheckbox.checked, "Both available resources must be selected by default");
    vaultCheckbox.click();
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
    check((await backup.inspect(archive, {password})).resources.map(item => item.id).join() === "preferences", "Deselected Vault was exported");
    check(/^xshell-\d{4}-.*\.xbackup$/.test(download.download) && archive.size > 60 && tasks.list()[0].status === "finished", "Missing downloadable Task result");
    await exporting.page.unmount();
    await exporting.page.unload();
    let revoked = false;
    try { await fetch(url); } catch { revoked = true; }
    check(revoked, "Export Page did not release its Blob URL");

    const transfer = new DataTransfer(), mapped = location.search.includes("mapping");
    const resources = ["preferences", "vault"];
    const combined = (await backup.export({resources, password})).file;
    if (mapped) {
        // A root archive can restore to an authorized mounted destination.
        config.app.basePath = "/archive-destination";
        preferences = new Preferences({config, bus, logger});
        const destination = new VaultStorage(indexedDBName("vault", config.app.basePath));
        await destination.open(() => {});
        destination.close();
    }
    transfer.items.add(new File([archive], "backup.xbackup"));
    await preferences.set("backup-test-record", "dirty");
    const preparePage = async () => {
        const importing = await mount("import");
        const picker = await until(() => importing.host.querySelector("input[type=file]"), "Import file input did not render");
        picker.files = transfer.files;
        picker.dispatchEvent(new Event("change", {bubbles:true}));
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
        check(command(importing.host, "Restore selected configuration").disabled, "Restore allowed without confirmation");
        (await until(() => checkbox(importing.host, "I authorize restoring the selected configuration into this application"), "Restore authorization missing")).click();
        const details = importing.host.querySelector('x-datafield[label="Preferences"]').description;
        check(details === "Will replace existing Preferences configuration.", "Inspection did not show a logical replacement");
        return importing;
    };
    let importing = await preparePage();
    const backupLink = importing.host.querySelector('x-anchor[href="page:x-backup:/pages/export.js"]');
    check(backupLink?.open === "stack" && backupLink.textContent.includes("Back up current configuration"),
        "Restore did not offer normal export as a separate preparatory action");

    // Preparing a normal backup and waiting for authorization never acquire an exclusive maintenance lock.
    check(!(await navigator.locks.query()).held.some(lock => lock.mode === "exclusive" && lock.name.includes("preferences")),
        "Inspection or authorization held a maintenance lock");
    (await until(() => backupLink.shadowRoot?.querySelector("a"), "Preparatory export link did not render")).click();
    check(nav.at(-1)?.href === backupLink.href && nav.at(-1)?.open === "stack", "Preparatory link did not navigate to the normal export Page");
    const preparatory = await mount("export");
    const prepareConfirmation = await until(() => preparatory.host.querySelector("#confirm-backup-password"), "Preparatory export did not render");
    preparatory.host.querySelector("#backup-password").value = prepareConfirmation.value = password;
    await click(preparatory.host, "Create backup");
    await until(() => preparatory.host.querySelector("a[download][href^=blob]"), "Preparatory export did not create an encrypted download");
    await preparatory.page.unmount();
    await preparatory.page.unload();

    // Cancel preparation via the button or Page unload, while a shared owner prevents any writes.
    const held = Promise.withResolvers(), release = Promise.withResolvers();
    const guard = navigator.locks.request(indexedDBName("preferences", config.app.basePath), {mode:"shared"}, () => {
        held.resolve();
        return release.promise;
    });
    await held.promise;
    try {
        importing.host.querySelector("#restore-backup-password").value = password;
        await click(importing.host, "Restore selected configuration");
        const running = await until(() => tasks.list().find(task => task.status === "running" &&
            task.description.startsWith("Waiting for storage")), "Restore did not reach maintenance preparation");
        await until(() => importing.host.querySelector('div[role="status"] x-progress'), "Restore progress was not visible");
        if (mapped) await click(importing.host, "Cancel operation");
        else {
            await importing.page.unmount();
            await importing.page.unload();
        }
        check(await running.getResult().catch(error => error.name) === "AbortError", "Cancellation did not stop restoration before writes");
        if (mapped) {
            await importing.page.unmount();
            await importing.page.unload();
        }
    } finally { release.resolve(); await guard; }
    check(await preferences.get("backup-test-record") === "dirty", "Canceled restore changed destination configuration");
    importing = await preparePage();
    importing.host.querySelector("#restore-backup-password").value = password;
    await click(importing.host, "Restore selected configuration");
    await until(() => command(importing.host, "Reload application"), "Restore report or reload action missing");
    check(await preferences.get("backup-test-record") === privateRecord && !importing.host.textContent.includes(privateRecord), "Restore failed or UI disclosed data");
    check(localStorage.getItem("backup-scope-fixture") === "unrelated", "Restore changed unrelated Local Storage");

    // Task cancellation rejects getResult(), but an independent callback keeps the partial report.
    await preferences.set("backup-test-record", "changed before cancel test");
    let report;
    const task = await commands.run({id: "x-backup.import", args: {file:combined, resources, takePassword: () => password,
        authorizeReplacement: true, onReport: value => { report = value; }}});
    task.addEventListener("change", () => { if (task.progress?.max === 2 && task.progress?.value === 1 && task.description.startsWith("Restoring")) void task.cancel(); });
    let canceled = false;
    try { await task.getResult(); } catch (error) { canceled = error.name === "AbortError"; }
    check(canceled && report.reloadRequired && report.resources.map(row => row.status).join() === "completed,canceled", "Task lost partial restoration report");
    await importing.page.unmount();
    await importing.page.unload();
    const reopened = await mount("import");
    await until(() => command(reopened.host, "Reload application"), "Partial report was lost when the page closed");
    check(reopened.host.textContent.includes("Canceled."), "Canceled partial report was not retained");
    const output = await Promise.all(tasks.list().map(item => item.getOutput()));
    const observable = JSON.stringify([diagnostics, eventData, output]);
    check(!observable.includes(password) && !observable.includes(privateRecord), "Passwords or decrypted records escaped into diagnostics or events");
}

test("Chromium runs the Preferences workflows with real Page, Command, Task, and Service contracts", chromiumOnly, async () => {
    await runInChromium(verifyXShellWorkflow, ["xshell-workflow", "xshell-mapping-workflow"], {realTime: true});
});

async function storageRoundTrip() {
    const {default: Backup} = await import("/resources/x-backup/services/backup.js");
    const {indexedDBName} = await import("/resources/xshell/utils/storage-names.js");
    const {resourceId} = await import("/resources/x-backup/utils/resources.js");
    const config = {app: {basePath: ""}, xshell: {assets: {path: "/resources/xshell"}}};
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
        mounted: indexedDBName("vault", "/app-settings"),
        spare: indexedDBName("preferences", "/another-app"), data: "application-data"};
    const buffer = new ArrayBuffer(16);
    const value = {tenant: "🌎", sequence: 3, tags: ["a", "a", "b"], buffer, view: new DataView(buffer, 3, 5),
        file: new File([Uint8Array.of(0, 255)], "📄.bin", {type: "application/test", lastModified: 101})};
    value.self = value;
    const {default: Preferences} = await import("/resources/xshell/services/preferences.js");
    const {default: VaultStorage} = await import("/resources/xshell/services/vault/storage.js");
    const preferences = new Preferences({config});
    await preferences.set("graph", value);
    const vault = new VaultStorage(names.empty);
    await vault.open(() => {});
    vault.close();
    const mounted = new VaultStorage(names.mounted);
    await mounted.open(() => {});
    mounted.close();
    (await open(names.spare, 1, db => db.createObjectStore("s").add("must stay", 1))).close();
    (await open(names.data, 1, db => db.createObjectStore("s").add("application data", 1))).close();
    localStorage.setItem("extra", "outside backup");
    const {resources} = await backup.list();
    check(JSON.stringify(resources) === JSON.stringify([
        {id:"preferences", label:"Preferences", available:true}, {id:"vault", label:"Vault", available:true}
    ]), "Incorrect logical configuration inventory");
    for (const resource of [id(names.spare), id(names.data), resourceId("localstorage", null, "")]) {
        await rejects(backup.export({password, resources: [resource]}), "selection");
    }

    const encrypted = (await backup.export({password, resources: ["preferences", "vault"]})).file;
    // The existing archive reader recognizes root source databases and leaves mounted sources unsupported.
    const mountedBackup = new Backup({config:{...config, app:{basePath:"/app-settings"}}, resolver});
    const mountedFile = (await mountedBackup.export({password, resources:["vault"]})).file;
    check((await mountedBackup.inspect(mountedFile, {password})).resources[0].restorable === false, "Mounted source was accepted");
    await preferences.set("graph", "dirty");
    await drop(names.empty);
    check(!(await backup.list()).resources.find(item => item.id === "vault").available, "Missing Vault was reported available");
    await rejects(backup.export({password, resources:["vault"]}), "unavailable-resource");

    // An enumeration/open race never creates a vanished configuration database.
    const factory = indexedDB, databases = factory.databases.bind(factory);
    factory.databases = async () => [...await databases(), {name: names.empty, version: 7}];
    await rejects(backup.export({password, resources: ["vault"]}), "destination-changed");
    factory.databases = undefined;
    check((await backup.list()).resources.every(item => !item.available && item.reason), "Missing enumeration must be reported");
    delete factory.databases;
    check(!(await databases()).some(item => item.name === names.empty), "Discovery race created an empty database");

    const auth = {password, authorizeReplacement: true};
    const inspected = await backup.inspect(encrypted, {password});
    check(inspected.resources.every(item => !("data" in item)) && inspected.resources.find(item => item.id === "vault").mode === "create",
        "Inspection returned records or incorrect destination metadata");
    check(!(await databases()).some(item => item.name === names.empty), "Inspection created a database");
    await rejects(backup.restore(encrypted, {...auth, password: "wrong", resources: ["vault"]}), "authentication");
    check(!(await databases()).some(item => item.name === names.empty), "Failed authentication modified storage");
    await rejects(backup.restore(encrypted, {...auth, authorizeReplacement: false, resources: ["vault"]}), "authorization");

    // Even an authenticated archive with a bad inline key must not clear an earlier selected resource.
    const {openZip, readJson, jsonBytes, writeZip, nameSegment} = await import("/resources/x-backup/utils/archive.js");
    const {decrypt, encrypt} = await import("/resources/x-backup/utils/encryption.js");
    const {decodeRecords, encodeRecords, newBudget, prepareRecord} = await import("/resources/x-backup/utils/serialization.js");
    const zip = openZip(await decrypt(encrypted, password));
    const payloads = new Map(await Promise.all([...zip.sizes.keys()].map(async path => [path, await zip.read(path)])));
    const path = "default/indexeddb/" + nameSegment(names.complex) + "/stores/" + nameSegment("preferences") + ".cbor";
    const [item] = await decodeRecords(payloads.get(path), 1, newBudget());
    const badRecord = await encodeRecords([prepareRecord("wrong inline key", item.value, newBudget())]);
    payloads.set(path, badRecord);
    const manifest = readJson(payloads.get("manifest.json"));
    manifest.resources.flatMap(item => item.entries).find(entry => entry.path === path).size = badRecord.length;
    payloads.set("manifest.json", jsonBytes(manifest));
    const badArchive = await encrypt(await writeZip(payloads), password);
    await rejects(backup.restore(badArchive, {...auth, resources: ["vault", "preferences"]}), "invalid");
    check(!(await databases()).some(item => item.name === names.empty), "Invalid IndexedDB payload changed Vault before validation");

    const outside = new Backup({config: {...config, app: {basePath: "/another-app"}}, resolver});
    const rejected = await outside.restore(encrypted, {...auth, resources: ["preferences"]});
    check(rejected.resources[0].status === "skipped" && !rejected.reloadRequired, "An incompatible cross-mount destination was replaced");

    const report = await backup.restore(encrypted, {...auth, resources: ["preferences"]});
    check(report.reloadRequired && report.resources[0].status === "completed", JSON.stringify(report));
    check(!(await databases()).some(item => item.name === names.empty), "Unselected Vault was created");
    check(localStorage.getItem("extra") === "outside backup", "Unrelated Local Storage changed");
    const created = await backup.restore(encrypted, {...auth, resources: ["vault"]});
    check(created.resources[0].status === "completed", JSON.stringify(created));
    const roundTrip = await preferences.get("graph");
    check(roundTrip.self === roundTrip && roundTrip.view.buffer === roundTrip.buffer && roundTrip.view.byteOffset === 3 &&
        roundTrip.file.name === "📄.bin" && roundTrip.file.lastModified === 101 && new Uint8Array(await roundTrip.file.arrayBuffer())[1] === 255,
        "Complex IndexedDB record did not round trip");
    let db = await open(names.empty);
    check(db.version === 3 && db.objectStoreNames.length === 7, "Vault version or stores changed");
    db.close();

    // A forged same-mount schema must not create the missing database.
    await drop(names.empty);
    const vaultEntry = manifest.resources.find(resource => resource.name === names.empty);
    const schemaEntry = vaultEntry.entries.find(entry => entry.path.endsWith("schema.json"));
    const schema = readJson(payloads.get(schemaEntry.path));
    schema.version = 2;
    const incompatibleSchema = jsonBytes(schema);
    schemaEntry.size = incompatibleSchema.length;
    payloads.set(schemaEntry.path, incompatibleSchema);
    // Include only Vault so the intentionally bad Preferences record is not part of this fixture.
    const unsupported = new Map(vaultEntry.entries.map(({path}) => [path, payloads.get(path)]));
    unsupported.set("manifest.json", jsonBytes({...manifest, resources:[vaultEntry]}));
    const unsupportedArchive = await encrypt(await writeZip(unsupported), password);
    const incompatible = await backup.restore(unsupportedArchive, {...auth, resources:["vault"]});
    check(incompatible.resources[0].status === "skipped" && !(await databases()).some(item => item.name === names.empty),
        "Unsupported same-mount layout created Vault");

    // Incompatible existing databases are reported per resource, but never deleted.
    await drop(names.empty);
    db = await open(names.empty, 9, db => db.createObjectStore("keep").add("untouched", 1));
    const partial = await backup.restore(encrypted, {...auth, resources: ["vault", "preferences"]});
    check(partial.resources.map(row => row.status).join() === "skipped,completed" && partial.reloadRequired, JSON.stringify(partial));
    check(await run(db, "keep", "readonly", store => store.get(1)) === "untouched", "Incompatible database was modified");
    db.close();
    await drop(names.empty);

    // A database created by a nonparticipating writer after preflight must not be overwritten.
    let blocker;
    const expired = await backup.restore(encrypted, {...auth, resources: ["vault"], onProgress({stage}) {
        if (stage === "restoring") blocker = open(names.empty, 1, db => db.createObjectStore("keep").add("untouched", 1));
    }});
    check(expired.resources[0].status === "failed" && !expired.resources[0].modified, JSON.stringify(expired));
    (await blocker).close();
    db = await open(names.empty);
    check(db.version === 1 && await run(db, "keep", "readonly", store => store.get(1)) === "untouched", "Restore modified a database that appeared after preflight");
    db.close();

    // A native request failure aborts clear and insert together.
    const nativeAdd = IDBObjectStore.prototype.add;
    try {
        IDBObjectStore.prototype.add = function () { return nativeAdd.call(this, "force DataError"); };
        const failed = await backup.restore(encrypted, {...auth, resources: ["preferences"]});
        check(failed.resources[0].status === "failed" && !failed.reloadRequired, JSON.stringify(failed));
    } finally { IDBObjectStore.prototype.add = nativeAdd; }
    check((await preferences.get("graph")).view.byteOffset === 3, "Transaction failure committed a clear");

    // Cancellation after a commit preserves the Preferences result and keeps Vault absent.
    await drop(names.empty);
    const abort = new AbortController();
    const canceled = await backup.restore(encrypted, {...auth, resources: ["preferences", "vault"], signal: abort.signal,
        onProgress(stage) { if (stage.stage === "restoring" && stage.value === 1) abort.abort(); }});
    check(canceled.canceled && canceled.reloadRequired && canceled.resources.map(item => item.status).join() === "completed,canceled",
        JSON.stringify(canceled));
    check(!(await databases()).some(item => item.name === names.empty), "Canceled Vault restore created a database");

    db = await open(names.spare);
    check(await run(db, "s", "readonly", store => store.get(1)) === "must stay", "Another application's Preferences were modified");
    db.close();
    db = await open(names.data);
    check(await run(db, "s", "readonly", store => store.get(1)) === "application data", "Unrelated application data was modified");
    db.close();

    // Exercise generic provider fidelity separately: these layouts are not restorable through Backup.
    const {default: indexeddb} = await import("/resources/x-backup/providers/indexeddb.js");
    const physical = name => ({id:id(name), technology:"indexeddb", container:null, name});
    const generic = {...physical("provider-source"), version:7}, target = physical("provider-target");
    db = await open(generic.name, 7, db => {
        const store = db.createObjectStore("/", {keyPath:["tenant", "sequence"]});
        store.createIndex("", "tags", {unique:true, multiEntry:true});
        store.add(value);
        db.createObjectStore("", {autoIncrement:true}).add(new Uint8Array([0, 255]), 41);
        db.createObjectStore("empty", {keyPath:"id", autoIncrement:true}).createIndex("name", "name", {unique:true});
    });
    db.close();
    const snapshot = await indexeddb.export(generic, newBudget());
    const decoded = await indexeddb.validate({...generic, records:snapshot.records}, snapshot.entries, newBudget());
    // A blocked upgrade cannot be withdrawn. A late upgrade must abort without replacing the blocker.
    const blockedTarget = physical("provider-blocked"), plan = await indexeddb.preflight(blockedTarget, decoded);
    const existing = await open(blockedTarget.name, 1, db => db.createObjectStore("keep").add("untouched", 1));
    await rejects(indexeddb.restore(blockedTarget, decoded, plan), "blocked");
    existing.close();
    db = await open(blockedTarget.name);
    check(db.version === 1 && await run(db, "keep", "readonly", store => store.get(1)) === "untouched", "Abandoned blocked upgrade ran later");
    db.close();

    check((await indexeddb.restore(target, decoded, await indexeddb.preflight(target, decoded))).modified, "Provider could not create database");
    db = await open(target.name);
    check(db.version === 7 && db.objectStoreNames.length === 3, "Provider version or stores changed");
    const compound = await run(db, "/", "readonly", store => {
        check(store.index("").unique && store.index("").multiEntry, "Index flags changed");
        return store.get(["🌎", 3]);
    });
    check(compound.self === compound && compound.view.buffer === compound.buffer, "Compound primary key or graph changed");
    const binary = await run(db, "", "readonly", store => store.get(41));
    check(binary instanceof Uint8Array && binary[1] === 255, "Out-of-line key or binary value changed");
    check(await run(db, "empty", "readonly", store => store.count()) === 0, "Empty object store gained records");
    check(await run(db, "", "readwrite", store => store.add("new")) > 41, "Auto-increment flag was not preserved");
    db.close();

    db = await open(generic.name);
    const excessiveKey = Array.from({length:4097}, (_, i) => i);
    await run(db, "", "readwrite", store => store.put("oversized compound key", excessiveKey));
    await rejects(indexeddb.export(generic, newBudget()), "limit");
    await run(db, "", "readwrite", store => store.delete(excessiveKey));
    db.close();
    const key = await crypto.subtle.generateKey({name: "AES-GCM", length: 256}, false, ["encrypt"]);
    if (navigator.storage?.getDirectory) {
        const directory = await navigator.storage.getDirectory();
        await preferences.set("unsupported", directory);
        await rejects(backup.export({password, resources:["preferences"]}), "unsupported-value");
    }
    await preferences.set("unsupported", key);
    await rejects(backup.export({password, resources:["preferences"]}), "unsupported-value");
    // A version upgrade between preflight and write must be noticed before modification.
    let upgrade;
    const changed = await backup.restore(encrypted, {...auth, resources: ["preferences"], onProgress({stage}) {
        if (stage === "restoring") upgrade = open(names.complex, 2, db => db.createObjectStore("new"));
    }});
    check(changed.resources[0].status === "failed" && !changed.reloadRequired, JSON.stringify(changed));
    (await upgrade).close();
}

test("Chromium backs up and restores only this application's configuration databases", chromiumOnly, async () => {
    await runInChromium(storageRoundTrip, ["storage"], {realTime: true});
});

async function withBackupOrigin(run, {tls, serve} = {}) {
    // Serve only the native modules; transfer ciphertext between profiles over the test debugger, not HTTP.
    const root = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/", import.meta.url);
    const server = (tls ? createHttpsServer(tls) : createServer()).on("request", async (request, response) => {
        if (await serve?.(request, response)) return;
        if (request.url === "/") return response.writeHead(200, {"Content-Type": "text/html"}).end("<!doctype html><main>Backup test</main>");
        if (request.url === "/owned-test/") {
            const headers = {"Access-Control-Allow-Origin":request.headers.origin, "Access-Control-Allow-Headers":"Authorization"};
            const authorized = request.headers.authorization === "Basic " + Buffer.from("backup-user:synthetic-restored-password").toString("base64");
            return response.writeHead(request.method === "OPTIONS" || authorized ? 204 : 401, headers).end();
        }
        const path = request.url.match(/^\/resources\/((?:xshell|x-backup)\/(?:[\w.-]+\/)*[\w.-]+\.js)$/)?.[1];
        if (!path) return response.writeHead(404).end();
        try { response.writeHead(200, {"Content-Type": "text/javascript"}).end(await readFile(new URL(path, root))); }
        catch { response.end(); }
    });
    const temp = await mkdtemp(join(tmpdir(), "xshell-backup-browser-"));
    try {
        server.listen(0, "127.0.0.1");
        await once(server, "listening");
        const origin = (tls ? "https" : "http") + "://127.0.0.1:" + server.address().port;
        const navigate = async page => {
            const loaded = page.send("Page.navigate", {url: origin + "/"});
            await loaded;
            for (let i = 0; i < 80; i++) {
                try { if (await page.evaluate("!!document.querySelector('main')")) return; } catch { /* Wait for navigation. */ }
                await new Promise(resolve => setTimeout(resolve, 25));
            }
            assert.fail("Backup test page did not load");
        };
        await run(temp, navigate, origin);
    } finally {
        server.close();
        await rm(temp, {recursive: true, force: true, maxRetries: 3});
    }
}

test("Chromium restores ML-DSA Keys and owned HTTP Signature Connections into a clean profile", {...chromiumOnly, timeout:45_000}, async t => {
    const password = "synthetic ML-DSA master password";
    const backupPassword = "synthetic ML-DSA backup password";
    const cert = await readFile(new URL("./fixtures/vault-loopback-cert.pem", import.meta.url));
    const key = await readFile(new URL("./fixtures/vault-loopback-key.pem", import.meta.url));
    const certificateSpki = new X509Certificate(cert).publicKey.export({format:"der", type:"spki"});
    const flags = ["--ignore-certificate-errors-spki-list=" + createHash("sha256").update(certificateSpki).digest("base64")];
    const received = [], serverErrors = [];
    let disableMlDsa = false;
    const serve = async (request, response) => {
        if (disableMlDsa && request.url === "/resources/xshell/services/vault/worker.js") {
            // Simulate an older browser in the real worker, keeping native AES-GCM and IndexedDB.
            const worker = await readFile(new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/vault/worker.js", import.meta.url));
            response.writeHead(200, {"Content-Type":"text/javascript", "Cache-Control":"no-store"}).end(worker.toString() + `
                const nativeImport = crypto.subtle.importKey.bind(crypto.subtle);
                crypto.subtle.importKey = (format, data, algorithm, ...args) => {
                    if (algorithm?.name?.startsWith("ML-DSA-")) throw new DOMException("Unsupported", "NotSupportedError");
                    return nativeImport(format, data, algorithm, ...args);
                };
            `);
            return true;
        }
        const vector = mlDsaVectors.find(({data}) => request.url === "/" + data.algorithm + "/");
        if (!vector) return false;
        try {
            const chunks = [];
            for await (const chunk of request) chunks.push(chunk);
            verifySignature({method:request.method, url:"https://" + request.headers.host + request.url,
                headers:new Headers(request.headers), body:Buffer.concat(chunks)}, mlDsaPublicKey(vector.spki),
            vector.data.keyId, [], vector.data.algorithm);
            received.push([vector.name, request.method]);
            response.writeHead(200).end("verified by OpenSSL");
        } catch (error) {
            serverErrors.push(error);
            response.writeHead(403).end();
        }
        return true;
    };
    const setup = `
        const {default: Vault} = await import("/resources/xshell/services/vault.js");
        const {default: Backup} = await import("/resources/x-backup/services/backup.js");
        const config = {app:{basePath:""}, xshell:{assets:{path:"/resources/xshell"}}};
        const backup = new Backup({config, resolver:{resolve:resource => ({url:resource.slice(4)})}});
        const vault = new Vault({config});
        const read = async store => new Promise((resolve, reject) => {
            const open = indexedDB.open("xshell-vault");
            open.onerror = () => reject(open.error);
            open.onsuccess = () => {
                const db = open.result;
                const request = db.transaction(store).objectStore(store).getAll();
                request.onsuccess = () => { db.close(); resolve(request.result); };
                request.onerror = () => { db.close(); reject(request.error); };
            };
        });
        const encrypted = async (store, field) => (await read(store)).map(record =>
            [record.id, Array.from(new Uint8Array(record[field].ciphertext)), Array.from(record[field].iv)]);
    `;
    const restore = `
        const report = await backup.restore(new Blob([Uint8Array.from(source.archive)]),
            {resources:["vault"], password:${JSON.stringify(backupPassword)}, authorizeReplacement:true});
        if (report.resources[0].status !== "completed" || await vault.ready() !== "locked") throw new Error("Vault restore failed");
        await vault.unlock({password:${JSON.stringify(password)}});
    `;
    await withBackupOrigin(async (temp, navigate) => {
        let transfer;
        await withChromiumPage(join(temp, "ml-dsa-source"), async page => {
            await navigate(page);
            transfer = await page.evaluate(`(async () => {
                ${setup}
                await vault.initialize({password:${JSON.stringify(password)}});
                const identity = await vault.identities.create({realm:"test-account", subject:"ML-DSA backup"});
                const keys = [], connections = [], skipped = [];
                const message = new TextEncoder().encode("backup interoperability");
                for (const {name, data} of ${JSON.stringify(mlDsaVectors.map(({name, data}) => ({name, data})))}) {
                    try {
                        const info = await vault.keys.create(name, {algorithm:name});
                        const signature = new Uint8Array(await vault.keys.sign(name, message));
                        if (!await vault.keys.verify(name, message, signature)) throw new Error("Vault verification failed");
                        const options = {authType:"httpSignature", realm:location.origin + "/" + data.algorithm + "/", authInfo:data};
                        const connection = await identity.connections.create(name, options);
                        const test = await identity.connections.test(options);
                        if (test.status !== 200) throw new Error("Remote draft verification failed");
                        keys.push({info, signature:Array.from(signature)});
                        connections.push(connection);
                    } catch (error) {
                        if (!/does not support.*(?:generating|Web Crypto)/.test(error.message)) throw error;
                        skipped.push(error.message);
                    }
                }
                const ciphertext = [await encrypted("keys", "privateKey"), await encrypted("connections", "authInfo")];
                await vault.lock();
                const {file} = await backup.export({resources:["vault"], password:${JSON.stringify(backupPassword)}});
                return {archive:Array.from(new Uint8Array(await file.arrayBuffer())), keys, connections, ciphertext, id:identity.id, skipped};
            })()`);
        }, flags);
        assert.deepEqual(serverErrors, []);
        if (!transfer.keys.length) return t.skip(transfer.skipped.join(" "));
        for (const error of transfer.skipped) t.diagnostic(error);
        for (const {info, signature} of transfer.keys) {
            assert.equal(verify(null, Buffer.from("backup interoperability"), mlDsaPublicKey(Buffer.from(info.publicKey, "base64")),
                Buffer.from(signature)), true);
        }

        let result;
        await withChromiumPage(join(temp, "ml-dsa-destination"), async page => {
            await navigate(page);
            result = await page.evaluate(`(async () => {
                ${setup}
                const source = ${JSON.stringify(transfer)};
                ${restore}
                const ciphertext = [await encrypted("keys", "privateKey"), await encrypted("connections", "authInfo")];
                const identity = await vault.identities.get(source.id);
                const message = new TextEncoder().encode("backup interoperability");
                for (const {info, signature} of source.keys) {
                    const restored = await vault.keys.getInfo(info.name);
                    if (restored.id !== info.id || restored.algorithm !== info.algorithm || restored.publicKey !== info.publicKey ||
                        restored.fingerprint !== info.fingerprint || !await vault.keys.verify(info.name, message, Uint8Array.from(signature))) {
                        throw new Error("Restored Key identity or signature differs");
                    }
                }
                const responses = [];
                for (const connection of source.connections) {
                    const restored = await identity.connections.getInfo(connection.name);
                    if (restored.id !== connection.id || restored.identityId !== identity.id) throw new Error("Connection owner changed");
                    const response = await identity.connections.fetch(restored.realm, {method:"POST", body:message});
                    responses.push(await response.text());
                }
                return {ciphertext, responses};
            })()`);
        }, flags);
        assert.deepEqual(result.ciphertext, transfer.ciphertext);
        assert.deepEqual(result.responses, transfer.connections.map(() => "verified by OpenSSL"));
        assert.deepEqual(received, ["GET", "POST"].flatMap(method => transfer.keys.map(({info}) => [info.name, method])));
        assert.deepEqual(serverErrors, []);

        disableMlDsa = true;
        await withChromiumPage(join(temp, "ml-dsa-unavailable"), async page => {
            await navigate(page);
            const result = await page.evaluate(`(async () => {
                ${setup}
                const source = ${JSON.stringify(transfer)};
                ${restore}
                const identity = await vault.identities.get(source.id);
                const keyNames = (await vault.keys.list()).map(({name}) => name);
                const connectionNames = (await identity.connections.list()).map(({name}) => name);
                const [name] = keyNames;
                await vault.keys.update(name, {label:"Managed without ML-DSA"});
                await identity.connections.update(name, {label:"Managed without ML-DSA"});
                const signError = await vault.keys.sign(name, new Uint8Array()).then(() => "", error => error.message);
                const fetchError = await identity.connections.test({name}).then(() => "", error => error.message);
                await vault.keys.rename(name, "renamed");
                await vault.keys.remove("renamed");
                await identity.connections.remove(name);
                return {keyNames, connectionNames, signError, fetchError};
            })()`);
            assert.deepEqual(result.keyNames, transfer.keys.map(({info}) => info.name));
            assert.deepEqual(result.connectionNames, transfer.connections.map(({name}) => name));
            for (const error of [result.signError, result.fetchError]) assert.match(error, /does not support.*Web Crypto.*ML-DSA/);
        }, flags);
        assert.equal(received.length, transfer.keys.length * 2);
    }, {tls:{cert, key}, serve});
});

async function vaultPasswordMetadata(updated) {
    // Read the exact restored metadata or prepopulate a stronger source fixture.
    return new Promise((resolve, reject) => {
        const open = indexedDB.open("xshell-vault");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
            const db = open.result;
            const tx = db.transaction("metadata", updated ? "readwrite" : "readonly"), store = tx.objectStore("metadata");
            const request = updated ? store.put(updated) : store.get("vault");
            tx.oncomplete = () => { db.close(); resolve(request.result); };
            tx.onabort = () => { db.close(); reject(tx.error); };
        };
    });
}

function passwordWrapperBytes({password:{kdf, wrappedDek}}) {
    // Project binary fields to arrays so Chromium's test channel preserves every byte.
    return {algorithm:kdf.algorithm, iterations:kdf.iterations, salt:[...kdf.salt], iv:[...wrappedDek.iv],
        ciphertext:[...new Uint8Array(wrappedDek.ciphertext)]};
}

async function vaultResourceBytes() {
    // Compare the exact persisted layout and every encrypted byte across the backup round trip.
    return new Promise((resolve, reject) => {
        const open = indexedDB.open("xshell-vault");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
            const db = open.result;
            const names = ["secrets", "keys", "certificates"], tx = db.transaction(names, "readonly");
            const requests = names.map(name => tx.objectStore(name).getAll());
            tx.onabort = () => { db.close(); reject(tx.error); };
            tx.oncomplete = () => {
                db.close();
                resolve(JSON.stringify(requests.map(request => request.result), (_, value) =>
                    value instanceof ArrayBuffer ? [...new Uint8Array(value)] : value instanceof Uint8Array ? [...value] : value));
            };
        };
    });
}

test("A stronger Vault password wrapper survives a clean Chromium restore and a live mapped replacement", chromiumOnly, async () => {
    const vaultPassword = "source vault password, never the backup password";
    const backupPassword = "separate test backup password 💾";
    const legacyRealm = "https://retired.example/";
    const registration = "x-identity:" + legacyRealm;
    const secret = "x-identity:credentials:httpBearer:synthetic";
    await withBackupOrigin(async (temp, navigate) => {
        let transfer;
        await withChromiumPage(join(temp, "source"), async page => {
            await navigate(page);
            transfer = await page.evaluate(`(async () => {
                const {default: Vault} = await import("/resources/xshell/services/vault.js");
                const {default: Identities} = await import("/resources/xshell/services/identities.js");
                const {default: Backup} = await import("/resources/x-backup/services/backup.js");
                const vault = new Vault();
                if (await vault.ready() !== "uninitialized") throw new Error("Vault not clean");
                await vault.initialize({password: ${JSON.stringify(vaultPassword)}});
                await vault.secrets.set("token", "portable encrypted token");
                await vault.secrets.set("settings", {nested: [1, true, "🔒"]});
                const independent = new Identities({config:{app:{}}, bus:{emit() {}}});
                const owner = await (await independent.create({label:"Original owner"})).getInfo();
                const scope = {identityId:owner.id};
                await vault.secrets.set("token", "owned encrypted token", scope);
                await vault.keys.create("owner-key", scope);
                await vault.certificates.import("owner-certificate", new Uint8Array([0x30, 0]), {
                    ...scope, type:"public", format:"der", fileName:"fixture.der"
                });
                const identity = await vault.identities.create({realm:"accounts", issuer:"Local issuer", subject:"backup-subject",
                    claims:[{type:"role", value:"tester"}]});
                await identity.connections.create("backup-connection", {authType:"httpBasic", realm:"http://localhost:" + location.port + "/owned-test/",
                    authInfo:{username:"backup-user", password:"synthetic-restored-password"}});
                const config = {app: {basePath: ""}, xshell: {assets: {path: "/resources/xshell"}}};
                // Treat former registrations and Secrets as stored data, not as authentication configuration.
                const {default: Preferences} = await import("/resources/xshell/services/preferences.js");
                const preferences = new Preferences({config});
                await preferences.set(${JSON.stringify(registration)}, {realm:${JSON.stringify(legacyRealm)}, authType:"httpBearer",
                    config:{secret:${JSON.stringify(secret)}}});
                await vault.secrets.set(${JSON.stringify(secret)}, "retired synthetic token");
                await vault.lock();
                const readOrWrite = ${vaultPasswordMetadata.toString()}, rewrap = ${rewrapTestPassword.toString()};
                const stronger = await rewrap(await readOrWrite(), ${JSON.stringify(vaultPassword)}, 1_200_000);
                await readOrWrite(stronger);
                const wrapper = (${passwordWrapperBytes.toString()})(stronger);
                const backup = new Backup({config, resolver: {resolve: resource => ({url: resource.slice(4)})}});
                const resources = (await backup.list()).resources.filter(item => item.available).map(item => item.id);
                if (resources.join() !== "preferences,vault") throw new Error("Unexpected backup resource inventory");
                const {file} = await backup.export({resources, password: ${JSON.stringify(backupPassword)}});
                const records = await (${vaultResourceBytes.toString()})();
                // Simulate an invalid external archive with the same schema and one orphan.
                await new Promise((resolve, reject) => {
                    const open = indexedDB.open("xshell-vault");
                    open.onerror = () => reject(open.error);
                    open.onsuccess = () => {
                        const db = open.result;
                        const tx = db.transaction("identities", "readwrite");
                        tx.objectStore("identities").delete(identity.id);
                        tx.oncomplete = () => { db.close(); resolve(); };
                        tx.onabort = () => { db.close(); reject(tx.error); };
                    };
                });
                const orphan = await backup.export({resources:["vault"], password:${JSON.stringify(backupPassword)}});
                return {bytes:Array.from(new Uint8Array(await file.arrayBuffer())), id:"vault", identityId:identity.id, wrapper, owner, records,
                    orphan:Array.from(new Uint8Array(await orphan.file.arrayBuffer()))};
            })()`);
            assert.equal(transfer.wrapper.iterations, 1_200_000);
        });
        await withChromiumPage(join(temp, "destination"), async page => {
            await navigate(page);
            const result = await page.evaluate(`(async () => {
                const {default: Backup} = await import("/resources/x-backup/services/backup.js");
                const config = {app: {basePath: ""}, xshell: {assets: {path: "/resources/xshell"}}};
                const backup = new Backup({config, resolver: {resolve: resource => ({url: resource.slice(4)})}}), source = ${JSON.stringify(transfer)};
                const file = new Blob([Uint8Array.from(source.bytes)]);
                if ((await indexedDB.databases()).length) throw new Error("Destination is not clean");
                const settings = {resources:[source.id], password:${JSON.stringify(backupPassword)}, authorizeReplacement:true};
                const invalid = await backup.restore(new Blob([Uint8Array.from(source.orphan)]), settings);
                if (invalid.resources[0].status !== "skipped" || (await indexedDB.databases()).length) throw new Error("Orphan restore wrote to Vault");
                const report = await backup.restore(file, {...settings, resources:["preferences", "vault"]});
                if (report.resources.length !== 2 || report.resources.some(item => item.status !== "completed")) throw new Error(JSON.stringify(report));
                const readMetadata = ${vaultPasswordMetadata.toString()}, wrapperBytes = ${passwordWrapperBytes.toString()};
                const restored = wrapperBytes(await readMetadata());
                if (await (${vaultResourceBytes.toString()})() !== source.records) throw new Error("Vault record bytes changed during restore");
                if ((await indexedDB.databases()).some(db => db.name === "xshell-identities")) throw new Error("Identity registry was restored");
                // Start the real Vault worker only after the database has committed.
                const {default: Vault} = await import("/resources/xshell/services/vault.js");
                const vault = new Vault();
                if (await vault.ready() !== "locked") throw new Error("Restored Vault did not start locked");
                await vault.unlock({password: ${JSON.stringify(vaultPassword)}});
                const scope = {identityId:source.owner.id};
                for (const [collection, name] of [["secrets", "token"], ["keys", "owner-key"], ["certificates", "owner-certificate"]]) {
                    const api = vault[collection];
                    const missing = await api.getInfo(name, scope).then(() => "", error => error.code);
                    const orphan = await api.list({all:true}).then(() => "", error => error.code);
                    if (missing !== "identity-not-found" || orphan !== "vault-orphaned-resource") throw new Error("Wrong orphan semantics");
                }

                // Simulate the original owner being independently recovered, using an internal fixture and a new Vault generation.
                const {maintainStorage} = await import("/resources/xshell/utils/storage-maintenance.js");
                await maintainStorage(["xshell-vault", "xshell-identities"], undefined, () => new Promise((resolve, reject) => {
                    const open = indexedDB.open("xshell-identities");
                    open.onerror = () => reject(open.error);
                    open.onsuccess = () => {
                        const db = open.result, tx = db.transaction("identities", "readwrite");
                        tx.objectStore("identities").add(source.owner);
                        tx.oncomplete = () => { db.close(); resolve(); };
                        tx.onabort = () => { db.close(); reject(tx.error); };
                    };
                }), () => new Error("Maintenance failed"), {vault:"xshell-vault", identities:"xshell-identities"});
                if (await vault.ready() !== "locked") throw new Error("Vault did not replace its generation");
                await vault.unlock({password: ${JSON.stringify(vaultPassword)}});
                const scopedKey = await vault.keys.getInfo("owner-key", scope);
                const scopedCertificate = await vault.certificates.getInfo("owner-certificate", scope);
                if (scopedKey.identityId !== source.owner.id || scopedCertificate.identityId !== source.owner.id ||
                    await vault.secrets.get("token", {...scope, interactive:false}) !== "owned encrypted token" ||
                    (await vault.secrets.getInfo("token")).identityId !== null) throw new Error("Original ownership did not recover");
                const identity = await vault.identities.get(source.identityId);
                const info = await vault.identities.getInfo(source.identityId);
                const connection = await identity.connections.getInfo("backup-connection");
                const response = await identity.connections.fetch(connection.realm, {interactive:false});
                // The original records survive restoration, but they cannot supply a Connection for the old realm.
                const {default: Preferences} = await import("/resources/xshell/services/preferences.js");
                const saved = await new Preferences({config}).get(${JSON.stringify(registration)});
                const retired = await vault.identities.fetch(${JSON.stringify(legacyRealm)}, {interactive:false})
                    .then(() => "unexpected success", error => error.code);
                return [await vault.secrets.get("token", {interactive:false}), await vault.secrets.get("settings", {interactive:false}),
                    info.subject, info.issuer, info.claims, connection.identityId === identity.id, response.status, saved,
                    await vault.secrets.get(${JSON.stringify(secret)}, {interactive:false}), retired, restored, wrapperBytes(await readMetadata())];
            })()`);
            assert.deepEqual(result, ["portable encrypted token", {nested: [1, true, "🔒"]}, "backup-subject",
                "Local issuer", [{type:"role", value:"tester"}], true, 204,
                {realm:legacyRealm, authType:"httpBearer", config:{secret}}, "retired synthetic token", "connection-not-found",
                transfer.wrapper, transfer.wrapper]);
        });
        await withChromiumPage(join(temp, "replacement"), async page => {
            await navigate(page);
            // Keep a second tab connected to the same worker across the first tab's reload and replacement.
            const peer = await page.createPage();
            await navigate(peer);
            await peer.evaluate(`(async () => {
                const {default: Vault} = await import("/resources/xshell/services/vault.js");
                const vault = globalThis.peerVault = new Vault({config:{app:{basePath:"/destination"}}});
                await vault.ready();
                await vault.initialize({password:"destination master password"});
                await vault.secrets.set("token", "destination encrypted token");
                // Delay only the native authenticator response; the actual worker has admitted the protected mutation.
                const admitted = Promise.withResolvers(), late = Promise.withResolvers();
                globalThis.replyFromAuthenticator = late.resolve;
                navigator.credentials.create = options => {
                    globalThis.authenticatorSignal = options.signal;
                    admitted.resolve();
                    return late.promise;
                };
                globalThis.enrollment = vault.passkeys.add({id:"stale-passkey", label:"Pending credential",
                    password:"destination master password"}).then(() => "committed", () => "rejected");
                await admitted.promise;
            })()`);
            await page.send("Page.reload");
            await navigate(page);
            const replaced = await page.evaluate(`(async () => {
                const {default: Vault} = await import("/resources/xshell/services/vault.js");
                const {default: Backup} = await import("/resources/x-backup/services/backup.js");
                const basePath = "/destination", vault = new Vault({config:{app:{basePath}}});
                if (await vault.ready() !== "unlocked") throw new Error("Vault worker did not survive reload");
                const source = ${JSON.stringify(transfer)};
                const backup = new Backup({config:{app:{basePath}, xshell:{assets:{path:"/resources/xshell"}}},
                    resolver:{resolve: resource => ({url:resource.slice(4)})}});
                const file = new Blob([Uint8Array.from(source.bytes)]);
                const item = (await backup.inspect(file, {password:${JSON.stringify(backupPassword)}})).resources.find(item => item.id === "vault");
                if (item.id !== "vault" || item.mode !== "replace" || "destination" in item) throw new Error(JSON.stringify(item));
                const report = await backup.restore(file, {resources:[source.id],
                    password:${JSON.stringify(backupPassword)}, authorizeReplacement:true});
                if (report.resources[0].status !== "completed") throw new Error(JSON.stringify(report));
                let rejected = false;
                try { await vault.secrets.set("stale", "must not survive"); } catch { rejected = true; }
                if (!rejected || await vault.ready() !== "locked") throw new Error("Vault retained the old session");
                await vault.unlock({password:${JSON.stringify(vaultPassword)}});
                const token = await vault.secrets.get("token", {interactive:false});
                await vault.secrets.set("new", "encrypted with restored DEK");
                return token;
            })()`);
            assert.equal(replaced, "portable encrypted token");
            assert.deepEqual(await peer.evaluate(`(async () => {
                replyFromAuthenticator({rawId:Uint8Array.of(1), getClientExtensionResults:() =>
                    ({prf:{enabled:true, results:{first:new Uint8Array(32).fill(11)}}})});
                return [await enrollment, authenticatorSignal.aborted];
            })()`), ["rejected", true]);
        });
        // A fresh browser and worker must decrypt the record written after replacement.
        await withChromiumPage(join(temp, "replacement"), async page => {
            await navigate(page);
            assert.deepEqual(await page.evaluate(`(async () => {
                const {default: Vault} = await import("/resources/xshell/services/vault.js");
                const vault = new Vault({config:{app:{basePath:"/destination"}}});
                if (await vault.ready() !== "locked") throw new Error("Restored Vault did not stay locked");
                await vault.unlock({password:${JSON.stringify(vaultPassword)}});
                return [await vault.secrets.get("new", {interactive:false}), await vault.secrets.has("stale"), (await vault.passkeys.list()).length];
            })()`), ["encrypted with restored DEK", false, 0]);
        });
    });
});

test("Chromium drains a cross-tab transaction and excludes new consumers until restore commits", chromiumOnly, async () => {
    await withBackupOrigin(async (temp, navigate) => withChromiumPage(join(temp, "maintenance"), async page => {
        const peer = await page.createPage(), newcomer = await page.createPage();
        for (const tab of [page, peer, newcomer]) {
            await navigate(tab);
            await tab.evaluate(`(async () => {
                const {default: Preferences} = await import("/resources/xshell/services/preferences.js");
                const {default: Backup} = await import("/resources/x-backup/services/backup.js");
                const config = {app:{basePath:""}, xshell:{assets:{path:"/resources/xshell"}}};
                const backup = new Backup({config, resolver:{resolve:resource => ({url:resource.slice(4)})}});
                const preferences = new Preferences({config});
                Object.assign(globalThis, {backup, preferences, password:"incoming archive password"});
            })()`);
        }
        const eventually = async (target, expression) => {
            for (let i = 0; i < 160; i++) {
                if (await target.evaluate(expression)) return;
                await new Promise(resolve => setTimeout(resolve, 20));
            }
            assert.fail("Timed out waiting for " + expression);
        };
        const archive = await page.evaluate(`(async () => {
            await preferences.set("stable", "from source");
            const [resource] = (await backup.list()).resources;
            const result = await backup.export({resources:[resource.id], password});
            Object.assign(globalThis, {file:result.file, resources:[resource.id]});
            return {bytes:[...new Uint8Array(await file.arrayBuffer())], resources};
        })()`);
        await peer.evaluate(`(async () => {
            const source = ${JSON.stringify(archive)};
            Object.assign(globalThis, {file:new Blob([Uint8Array.from(source.bytes)]), resources:source.resources});
            await preferences.set("stable", "before restore");
            globalThis.keepWriting = true;
            void (async () => {
                for (let count = 0; keepWriting; count++) await preferences.set("continuous", count);
            })();
            // Hold a real admitted read-write transaction open using requests, not a timer or mocked IndexedDB.
            const active = Promise.withResolvers();
            void navigator.locks.request("xshell-preferences", {mode:"shared"}, async () => {
                const db = await new Promise((resolve, reject) => {
                    const open = indexedDB.open("xshell-preferences");
                    open.onsuccess = () => resolve(open.result);
                    open.onerror = () => reject(open.error);
                });
                await new Promise((resolve, reject) => {
                    const tx = db.transaction("preferences","readwrite"), store = tx.objectStore("preferences");
                    tx.oncomplete = resolve;
                    tx.onabort = () => reject(tx.error);
                    globalThis.releaseWriter = false;
                    const keepAlive = () => {
                        if (releaseWriter) return;
                        store.get("writer").onsuccess = keepAlive;
                    };
                    store.put({id:"writer", name:"writer", value:"written before backup"}).onsuccess = () => {
                        active.resolve();
                        keepAlive();
                    };
                });
                db.close();
            });
            await active.promise;
        })()`);
        await page.evaluate(`(() => {
            globalThis.stage = "";
            globalThis.restore = backup.restore(file, {resources, password, authorizeReplacement:true,
                onProgress: detail => { globalThis.stage = detail.stage; }
            });
            void restore.catch(() => {});
        })()`);
        await eventually(page, 'stage === "preparing"');
        await eventually(page, 'navigator.locks.query().then(state => state.pending.some(lock => lock.name === "xshell-preferences" && lock.mode === "exclusive"))');
        assert.equal(await peer.evaluate("backup.restore(file, {resources, password, authorizeReplacement:true}).catch(error => error.code)"), "busy");

        // A newly admitted tab must queue behind the pending exclusive lock, then read the committed data.
        await newcomer.evaluate('globalThis.readDone = false; globalThis.pendingRead = preferences.get("stable").then(value => { readDone = true; return value; }); true');
        await eventually(page, 'navigator.locks.query().then(state => state.pending.some(lock => lock.name === "xshell-preferences" && lock.mode === "shared"))');
        assert.equal(await newcomer.evaluate("readDone"), false);
        await peer.evaluate("globalThis.keepWriting = false; globalThis.releaseWriter = true");
        assert.equal(await page.evaluate("restore.then(report => report.resources[0].status)"), "completed");
        assert.equal(await newcomer.evaluate("pendingRead"), "from source");
        assert.equal(await peer.evaluate('preferences.get("writer").then(value => value === undefined)'), true);
        await peer.evaluate('preferences.set("stable", "before restore")');
        const unchanged = async () => assert.equal(await peer.evaluate('preferences.get("stable")'), "before restore");

        // A held lock with no cooperating owner acknowledgement still times out or can be canceled.
        await peer.evaluate(`(async () => {
            const hold = Promise.withResolvers(), acquired = Promise.withResolvers();
            globalThis.releaseUnresponsive = hold.resolve;
            void navigator.locks.request("xshell-preferences", () => { acquired.resolve(); return hold.promise; });
            await acquired.promise;
        })()`);
        assert.equal(await page.evaluate(`(async () => {
            const abort = new AbortController();
            return backup.restore(file, {resources,password,authorizeReplacement:true,signal:abort.signal,
                onProgress:({stage}) => { if (stage === "preparing") setTimeout(() => abort.abort(),20); }
            }).catch(error => error.name);
        })()`), "AbortError");
        assert.equal(await page.evaluate("backup.restore(file,{resources,password,authorizeReplacement:true}).catch(error => error.code)"),
            "maintenance-blocked");
        await peer.evaluate("releaseUnresponsive()");
        await unchanged();
        assert.equal(await page.evaluate(`(async () => {
            const native = BroadcastChannel;
            try {
                globalThis.BroadcastChannel = undefined;
                return await backup.restore(file,{resources,password,authorizeReplacement:true}).catch(error => error.code);
            } finally { globalThis.BroadcastChannel = native; }
        })()`), "maintenance-unavailable");
        await unchanged();
        assert.equal(await page.evaluate("backup.restore(file,{resources,password,authorizeReplacement:true}).then(report => report.resources[0].status)"),
            "completed");
        assert.equal(await peer.evaluate('preferences.get("stable")'), "from source");
    }));
});

test("Chromium and Firefox exchange new ZIP STORE backups and restore both v1 fixtures", {skip:chromiumOnly.skip || firefoxOnly.skip}, async () => {
    await withBackupOrigin(async (temp, navigate, origin) => {
        const setup = async () => {
            const {default: Preferences} = await import("/resources/xshell/services/preferences.js");
            const {default: Backup} = await import("/resources/x-backup/services/backup.js");
            const config = {app:{basePath:""}, xshell:{assets:{path:"/resources/xshell"}}};
            const backup = new Backup({config, resolver:{resolve:resource => ({url:resource.slice(4)})}});
            const preferences = new Preferences({config});
            const password = "portable synthetic fixture";
            globalThis.create = async engine => {
                await preferences.set("portability", {engine, buffer:Uint16Array.of(1, 200, 3000), unicode:"🌍 ".repeat(120)});
                const resources = ["preferences"];
                const {file} = await backup.export({resources, password});
                const {decrypt} = await import("/resources/x-backup/utils/encryption.js");
                const zip = await decrypt(file, password);
                return {resources, method:new DataView(zip.buffer).getUint16(8,true), bytes:[...new Uint8Array(await file.arrayBuffer())]};
            };
            globalThis.readFixture = async bytes => {
                const file = new Blob([Uint8Array.from(bytes)]);
                const {resources} = await backup.inspect(file, {password:"v1"});
                if (resources.length !== 1 || resources[0].id !== "preferences" || !resources[0].restorable) throw new Error(JSON.stringify(resources));
                const report = await backup.restore(file, {resources:["preferences"], password:"v1", authorizeReplacement:true});
                return report.resources[0].status;
            };
            globalThis.read = async ({bytes, resources}) => {
                const file = new Blob([Uint8Array.from(bytes)]);
                const report = await backup.restore(file, {resources, password, authorizeReplacement:true});
                if (report.resources[0].status !== "completed") throw new Error(JSON.stringify(report));
                const {engine, buffer, unicode} = await preferences.get("portability");
                return [engine, [...buffer], unicode.length];
            };
        };
        const fixtures = await Promise.all(["store", "deflate"].map(async mode =>
            [...await readFile(new URL(`./fixtures/x-backup/v1-${mode}.xbackup`, import.meta.url))]));
        await withChromiumPage(join(temp, "chrome"), async chrome => {
            await navigate(chrome);
            await chrome.evaluate("(" + setup + ")()");
            const stored = await chrome.evaluate('create("Chromium")');
            assert.equal(stored.method, 0);
            let firefoxBackup;
            await withFirefoxPage(join(temp, "firefox"), origin, async firefox => {
                await firefox.evaluate("(" + setup + ")()");
                assert.deepEqual(await firefox.evaluate("read(" + JSON.stringify(stored) + ")"), ["Chromium", [1,200,3000], 360]);
                for (const fixture of fixtures) assert.equal(await firefox.evaluate(`readFixture(${JSON.stringify(fixture)})`), "completed");
                firefoxBackup = await firefox.evaluate('create("Firefox")');
                assert.equal(firefoxBackup.method, 0);
            });
            assert.deepEqual(await chrome.evaluate("read(" + JSON.stringify(firefoxBackup) + ")"), ["Firefox", [1,200,3000], 360]);
            for (const fixture of fixtures) assert.equal(await chrome.evaluate(`readFixture(${JSON.stringify(fixture)})`), "completed");
        });
    });
});
