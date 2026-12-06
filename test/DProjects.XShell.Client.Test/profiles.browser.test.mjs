import assert from "node:assert/strict";
import {once} from "node:events";
import {mkdtemp, readFile, rm} from "node:fs/promises";
import {createServer} from "node:http";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {setTimeout as delay} from "node:timers/promises";
import test from "node:test";

import {chromiumOnly, withChromiumPage} from "./helpers/chromium.mjs";

const resources = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/", import.meta.url);
const fixture = `<!doctype html><script type="module">
    import Profiles from "/resources/xshell/services/profiles.js";
    import Preferences from "/resources/xshell/services/preferences.js";
    import Vault from "/resources/xshell/services/vault.js";
    import Writer from "/resources/x-logs/providers/logger-indexeddb.js";
    import Reader from "/resources/x-logs/providers/log-reader-indexeddb.js";
    import * as urls from "/resources/xshell/utils/urls.js";
    import {VERSION} from "/resources/xshell/services/vault/protocol.js";
    // Detect even an open of a legacy database that already exists.
    const openedLegacy = [];
    const nativeOpen = indexedDB.open;
    indexedDB.open = function(name, ...args) {
        if (name.includes("xshell-x-identity")) openedLegacy.push(name);
        return nativeOpen.call(this, name, ...args);
    };
    const params = new URLSearchParams(location.search);
    const config = {app:{basePath:params.get("mount") ?? ""}, xshell:{assets:{path:"/resources/xshell"}},
        modules:params.has("backup") ? {"x-backup":{}} : {}};
    const key = urls.preferredProfileKey(config.app.basePath);
    const signals = [];
    const bus = Object.assign(new EventTarget(), {
        emit(event) { signals.push(event); this.dispatchEvent(new Event(event)); }
    });
    const logger = {error() {}, warn() {}};
    const profiles = new Profiles({config, bus});
    const resolver = {resolve() { return {url:"/resources/xshell/utils/urls.js"}; }};
    const dependencies = {config, resolver, bus, logger};
    dependencies.services = {has:id => id === "profiles", resolve:id => id === "profiles" ? profiles : dependencies[id]};
    const request = req => new Promise((resolve, reject) => {
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
    const capture = promise => promise.then(() => "unexpected success", error => error.message);
    const nativeRead = Storage.prototype.getItem;
    let vault;
    window.fixture = {profiles, key, urls, config, bus, signals, request, capture, VERSION, openedLegacy, get vault() { return vault ??= new Vault(dependencies); }};
    try {
        if (params.has("legacy")) {
            // Write the original database names without an active Profiles context.
            const legacy = {config, resolver, bus, logger};
            const preferences = new Preferences(legacy);
            vault = new Vault(legacy);
            await preferences.set("legacy-theme", "dark");
            await vault.initialize({password:"pre-profiles test passphrase"});
            await vault.secrets.set("legacy-token", "legacy value");
            await vault.lock();
            new Writer(legacy).log("info", "legacy", "original log");
        } else {
            if (params.has("local-storage-error")) Storage.prototype.getItem = () => { throw new Error("storage disabled"); };
            await profiles.init();
            Object.assign(fixture, {activeAtBootstrap:profiles.current.id, preferences:new Preferences(dependencies),
                writer:new Writer(dependencies), reader:new Reader(dependencies),
                customWriter:new Writer(dependencies, {databaseName:"custom logs"}), customReader:new Reader(dependencies, {databaseName:"custom logs"})});
        }
    } catch (error) { fixture.startupError = error.message; }
    finally { Storage.prototype.getItem = nativeRead; }
    fixture.ready = true;
</script>`;

async function eventually(page, expression, message) {
    for (let attempt = 0; attempt < 160; attempt++) {
        try {
            const result = await page.evaluate(expression);
            if (result) return result;
        } catch (error) {
            if (!/context.*(destroyed|find|changed)|navigated/i.test(error.message)) throw error;
        }
        await delay(50);
    }
    assert.fail(message ?? expression);
}

async function withFixture(run) {
    const server = createServer(async (req, res) => {
        const path = new URL(req.url, "http://localhost").pathname;
        if (path === "/") return res.writeHead(200, {"Content-Type":"text/html", "Cache-Control":"no-store"}).end(fixture);
        if (!/^\/resources\/[\w./-]+\.(?:js|svg)$/u.test(path)) return res.writeHead(404).end();
        try {
            const content = await readFile(new URL(path.slice(11), resources));
            const mime = path.endsWith(".svg") ? "image/svg+xml" : "text/javascript";
            res.writeHead(200, {"Content-Type":mime}).end(content);
        } catch { res.writeHead(404).end(); }
    });
    const temp = await mkdtemp(join(tmpdir(), "xshell-profiles-browser-"));
    try {
        server.listen(0, "127.0.0.1");
        await once(server, "listening");
        const origin = "http://127.0.0.1:" + server.address().port;
        await withChromiumPage(join(temp, "profile"), async root => {
            const open = async (target, query = "") => {
                await target.send("Page.navigate", {url:origin + "/" + query});
                await eventually(target, "window.fixture?.ready && location.search === " + JSON.stringify(query));
                return target;
            };
            const tab = async query => open(await root.createPage(), query);
            const close = target => root.browserCommand("Target.closeTarget", {targetId:target.targetId});
            await run({root, open, tab, close});
        });
    } finally {
        server.close();
        await rm(temp, {recursive:true, force:true, maxRetries:3});
    }
}

test("Chromium isolates mounted profile storage and Vault sessions, reloads on selection, and safely removes inactive profiles", chromiumOnly, async () => {
    await withFixture(async ({root, open, tab, close}) => {
        const sibling = await root.createPage();
        const mount = "?mount=/apps/demo";
        await Promise.all([open(root, mount), open(sibling, mount + "&tab=sibling")]);
        assert.equal(await root.evaluate("fixture.activeAtBootstrap"), "default");
        assert.equal(await root.evaluate("fixture.key"), "/apps/demo:xshell-profile");
        const other = await tab("?mount=/apps-demo");
        assert.equal(await other.evaluate("fixture.key"), "/apps-demo:xshell-profile");
        const encodedMount = await tab("?mount=" + encodeURIComponent("/españa local"));
        assert.equal(await encodedMount.evaluate("fixture.vault.ready()"), "uninitialized");
        const {id, label, description, createdAt, modifiedAt, lastUsedAt, revision} = await sibling.evaluate("fixture.profiles.current");
        assert.deepEqual({id, label, description}, {id:"default", label:"Default", description:""});
        assert.equal(revision, 1);
        assert.equal(modifiedAt, createdAt);
        assert.ok(Date.parse(lastUsedAt) >= Date.parse(createdAt));
        const created = await Promise.all([root, sibling].map(tab => tab.evaluate('fixture.capture(fixture.profiles.create({id:"work", label:"Work"}))')));
        assert.deepEqual(created.sort(), ["This profile ID already exists.", "unexpected success"]);
        await root.evaluate('fixture.profiles.update("default", {label:"Personal"})');
        await eventually(sibling, 'fixture.profiles.current.label === "Personal" && fixture.signals.includes("profiles:changed")');
        assert.match(await root.evaluate('fixture.capture(fixture.profiles.update("work", {id:"new"}))'), /Invalid profile fields/);
        assert.match(await root.evaluate('fixture.capture(fixture.profiles.create({id:"default",label:"Duplicate"}))'), /reserved/);
        assert.match(await root.evaluate('fixture.capture(fixture.profiles.remove("default"))'), /default profile/);

        assert.equal(await root.evaluate('fixture.vault.ready()'), "uninitialized");
        const defaultPassword = {password:"default profile test passphrase"};
        const workPassword = {password:"work profile test passphrase"};
        await root.evaluate(`(async () => {
            await fixture.preferences.set("theme", "default value");
            await fixture.vault.initialize(${JSON.stringify(defaultPassword)});
            await fixture.vault.secrets.set("token", "default secret");
            fixture.writer.log("info", "profiles-test", "default log");
            fixture.customWriter.log("info", "profiles-test", "default custom log");
            await (await caches.open("shared-packages")).put("/app.zip", new Response("package"));
        })()`);
        await other.evaluate('fixture.profiles.create({id:"work",label:"Other application"})');
        await other.evaluate('localStorage.setItem(fixture.key, "work")');
        const otherWork = await tab("?mount=/apps-demo");
        await otherWork.evaluate(`(async () => {
            await fixture.preferences.set("theme", "other application");
            await fixture.vault.initialize({password:"other application test passphrase"});
            fixture.customWriter.log("info", "profiles-test", "other custom log");
        })()`);
        await eventually(otherWork, 'fixture.customReader.query().then(result => result.items[0]?.args[0] === "other custom log")');

        // Seed historical databases directly, without running any retired module code.
        assert.deepEqual(await root.evaluate("fixture.openedLegacy"), []);
        const workLegacy = "/apps/demo:xshell-x-identity@work";
        const legacyNames = [workLegacy, "/apps/demo:xshell-x-identity@development", "/apps-demo:xshell-x-identity@work", "xshell-x-identity@work"];
        const databaseNames = "indexedDB.databases().then(dbs => dbs.map(db => db.name))";
        assert.ok(!(await root.evaluate(databaseNames)).some(name => name.includes("xshell-x-identity")));
        await root.evaluate(`Promise.all(${JSON.stringify(legacyNames)}.map(name => fixture.request(indexedDB.open(name)).then(db => db.close())))`);

        const preSwitch = await sibling.evaluate("performance.timeOrigin");
        // A failed persistence attempt must not trigger browser navigation.
        assert.match(await sibling.evaluate(`(async () => {
            const native = Storage.prototype.setItem;
            Storage.prototype.setItem = () => {};
            try { return await fixture.capture(fixture.profiles.select("work")); } finally { Storage.prototype.setItem = native; }
        })()`), /preferred profile/);
        assert.equal(await sibling.evaluate("performance.timeOrigin"), preSwitch);
        assert.equal(await sibling.evaluate('fixture.profiles.select("default")'), false);
        assert.match(await sibling.evaluate('fixture.capture(fixture.profiles.select("missing"))'), /does not exist/);
        await sibling.evaluate('void fixture.profiles.select("work")');
        await eventually(sibling, `window.fixture?.ready && performance.timeOrigin !== ${preSwitch} && fixture.activeAtBootstrap === "work"`);
        assert.equal(await root.evaluate("fixture.profiles.current.id"), "default");
        assert.equal(await root.evaluate("fixture.profiles.preferred"), "work");
        assert.equal(await sibling.evaluate('fixture.preferences.get("theme", null)'), null);
        assert.equal(await sibling.evaluate("fixture.vault.ready()"), "uninitialized");
        assert.deepEqual(await sibling.evaluate("fixture.openedLegacy"), []);
        assert.ok((await sibling.evaluate(databaseNames)).includes(workLegacy));
        assert.match(await sibling.evaluate('fixture.capture(fixture.profiles.remove("work"))'), /active/);
        assert.match(await root.evaluate('fixture.capture(fixture.profiles.remove("work"))'), /another XShell tab/);
        await sibling.evaluate(`(async () => {
            await fixture.preferences.set("theme", "work value");
            await fixture.preferences.set("work-only", true);
            await fixture.vault.initialize(${JSON.stringify(workPassword)});
            await fixture.vault.secrets.set("token", "work secret");
            await fixture.vault.setSessionMinutes(1);
            fixture.writer.log("info", "profiles-test", "work log");
            fixture.customWriter.log("info", "profiles-test", "work custom log");
        })()`);
        const workPeer = await tab(mount + "&tab=peer");
        assert.equal(await workPeer.evaluate("fixture.vault.ready()"), "unlocked");
        assert.equal(await workPeer.evaluate("fixture.vault.sessionMinutes"), 1);
        assert.equal(await workPeer.evaluate('fixture.vault.secrets.get("token", {interactive:false})'), "work secret");
        assert.equal(await root.evaluate('fixture.vault.secrets.get("token", {interactive:false})'), "default secret");
        assert.equal(await root.evaluate('fixture.preferences.get("theme")'), "default value");
        assert.equal(await root.evaluate('fixture.preferences.get("work-only", null)'), null);
        assert.deepEqual(await workPeer.evaluate("fixture.openedLegacy"), []);
        await workPeer.evaluate('fixture.preferences.delete("theme")');
        assert.equal(await sibling.evaluate('fixture.preferences.get("theme", null)'), null);
        assert.equal(await root.evaluate('fixture.preferences.get("theme")'), "default value");
        await workPeer.evaluate('fixture.vault.lock()');
        await eventually(sibling, 'fixture.vault.status === "locked"');
        assert.equal(await root.evaluate("fixture.vault.status"), "unlocked");
        assert.match(await workPeer.evaluate(`fixture.capture(fixture.vault.unlock(${JSON.stringify(defaultPassword)}))`), /password|unlock/i);
        await workPeer.evaluate(`fixture.vault.unlock(${JSON.stringify(workPassword)})`);
        for (const [tab, prefix] of [[root, "default"], [workPeer, "work"]]) {
            assert.deepEqual(await eventually(tab, `(async () => {
                const logs = [(await fixture.reader.query()).items, (await fixture.customReader.query()).items];
                return logs.every(rows => rows.length) && logs.map(rows => rows.map(row => row.args[0]));
            })()`), [[prefix + " log"], [prefix + " custom log"]]);
        }

        // Check the physical names before exercising removal, including unrelated storage that shares the suffix.
        const workVault = "/apps/demo:xshell-vault@work";
        const owned = ["/apps/demo:xshell-preferences@work", workVault, "/apps/demo:xshell-logs@work", workLegacy,
            ":logs:/apps/demo:xshell-logs:custom logs@work"];
        const unrelated = ["/apps/demo:xshell-vault@development", "xshell-vault@work", "unrelated@work"];
        const preserved = ["/apps/demo:xshell-profiles", "/apps-demo:xshell-profiles", "/apps/demo:xshell-preferences", "/apps/demo:xshell-vault",
            "/apps/demo:xshell-logs", "custom logs", "/apps-demo:xshell-preferences@work", "/apps-demo:xshell-vault@work",
            ":logs:/apps-demo:xshell-logs:custom logs@work", ...legacyNames.slice(1), ...unrelated];
        await root.evaluate(`Promise.all(${JSON.stringify(unrelated)}.map(name =>
            fixture.request(indexedDB.open(name)).then(db => db.close())))`);
        const before = await root.evaluate(databaseNames);
        for (const name of [...owned, ...preserved]) assert.ok(before.includes(name), name);
        assert.ok(!before.some(name => name.includes("xshell-profiles@")));
        assert.ok(await root.evaluate(`navigator.locks.query().then(({held}) => held.some(lock => lock.name === ${JSON.stringify(workVault)}))`));

        // Connect a raw port with no application lease, to keep the worker alive beyond the last work tab.
        assert.deepEqual(await root.evaluate(`(async () => {
            const url = new URL("/resources/xshell/services/vault/worker.js", location.href);
            const handshake = (basePath, profileId) => new Promise(resolve => {
                const worker = new SharedWorker(url, {type:"module", name:${JSON.stringify(workVault)}, extendedLifetime:true});
                worker.port.onmessage = ({data}) => {
                    if (data.type === "welcome") window.retained = worker;
                    else worker.port.close();
                    resolve(data.type);
                };
                worker.port.postMessage({type:"hello", version:fixture.VERSION, url:url.href, basePath, profileId});
            });
            return [await handshake("/apps-demo", "work"), await handshake("/apps/demo", "default"), await handshake("/apps/demo", "work")];
        })()`), ["hello-error", "hello-error", "welcome"]);
        await close(workPeer);
        await close(sibling);
        await eventually(root, 'navigator.locks.query().then(({held}) => !held.some(lock => lock.name === fixture.urls.profileLifecycleName(fixture.config.app.basePath, "work")))');

        // Native blocked deletion must reject visibly but retain both the tombstone and the actual barrier until completion.
        await root.evaluate('fixture.request(indexedDB.open("/apps/demo:xshell-preferences@work")).then(db => { window.blocker = db; })');
        assert.match(await root.evaluate('fixture.capture(fixture.profiles.remove("work"))'), /still pending/);
        assert.deepEqual(await root.evaluate("fixture.profiles.listPendingRemovals()"), ["work"]);
        assert.equal(await root.evaluate('fixture.profiles.get("work")'), null);
        assert.match(await root.evaluate('fixture.capture(fixture.profiles.create({id:"work",label:"Another"}))'), /cannot be reused/);
        assert.match(await root.evaluate('fixture.capture(fixture.profiles.select("work"))'), /removal/);
        assert.equal(await root.evaluate("fixture.profiles.preferred"), null);
        await root.evaluate('localStorage.setItem(fixture.key, "work")');
        const late = await tab(mount + "&tab=late");
        assert.equal(await late.evaluate("fixture.activeAtBootstrap"), "default");
        await root.evaluate("blocker.close()");
        await eventually(root, "fixture.profiles.listPendingRemovals().then(ids => !ids.length)");
        const names = await root.evaluate(databaseNames);
        for (const name of owned) assert.ok(!names.includes(name), name);
        for (const name of preserved) assert.ok(names.includes(name), name);
        assert.equal(await otherWork.evaluate('fixture.preferences.get("theme")'), "other application");
        assert.equal(await otherWork.evaluate("fixture.vault.ready()"), "unlocked");
        assert.equal(await root.evaluate('caches.match("/app.zip").then(response => response.text())'), "package");
        assert.equal(await root.evaluate('fixture.vault.secrets.get("token", {interactive:false})'), "default secret");
        assert.match(await root.evaluate('fixture.capture(fixture.profiles.create({id:"work",label:"Another"}))'), /cannot be reused/);
    });
});

test("Chromium distinguishes bad selection, registry failure, and interrupted cleanup; legacy backup fails closed", chromiumOnly, async () => {
    await withFixture(async ({root, open, tab}) => {
        await open(root);
        await root.evaluate('localStorage.setItem(fixture.key, "Missing Profile")');
        const malformed = await tab("?case=malformed");
        assert.equal(await malformed.evaluate("fixture.activeAtBootstrap"), "default");
        assert.equal(await root.evaluate("localStorage.getItem(fixture.key)"), null);
        await root.evaluate('localStorage.setItem(fixture.key, "missing")');
        const missing = await tab("?case=missing");
        assert.equal(await missing.evaluate("fixture.activeAtBootstrap"), "default");
        assert.equal(await root.evaluate("localStorage.getItem(fixture.key)"), null);
        const noLocalStorage = await tab("?local-storage-error");
        assert.match(await noLocalStorage.evaluate("fixture.startupError"), /preferred profile.*Local Storage/);

        // Leave the selection untouched when a newer registry version prevents opening it.
        await root.evaluate(`(async () => {
            const key = fixture.urls.preferredProfileKey("/version");
            localStorage.setItem(key, "work");
            const database = await fixture.request(indexedDB.open("/version:xshell-profiles", 3));
            database.close();
        })()`);
        const incompatible = await tab("?mount=/version");
        assert.match(await incompatible.evaluate("fixture.startupError"), /Profiles registry.*IndexedDB/);
        assert.equal(await incompatible.evaluate("localStorage.getItem(fixture.key)"), "work");
        const corrupt = await tab("?mount=/corrupt");
        await corrupt.evaluate(`(async () => {
            const database = await fixture.request(indexedDB.open("/corrupt:xshell-profiles"));
            const transaction = database.transaction("profiles", "readwrite");
            transaction.objectStore("profiles").put({id:"work", label:null, description:""});
            await new Promise(resolve => { transaction.oncomplete = resolve; });
            database.close();
            localStorage.setItem(fixture.key, "work");
        })()`);
        const invalid = await tab("?mount=/corrupt&case=invalid");
        assert.match(await invalid.evaluate("fixture.startupError"), /invalid record/);
        assert.equal(await invalid.evaluate("localStorage.getItem(fixture.key)"), "work");

        const aborted = await root.evaluate(`(async () => {
            const native = IDBObjectStore.prototype.add;
            IDBObjectStore.prototype.add = function (record) {
                const result = native.call(this, record);
                if (record.id === "aborted") this.transaction.abort();
                return result;
            };
            try { return await fixture.capture(fixture.profiles.create({id:"aborted", label:"Aborted"})); }
            finally { IDBObjectStore.prototype.add = native; }
        })()`);
        assert.match(aborted, /Profiles registry/);
        assert.equal(await root.evaluate('fixture.profiles.get("aborted")'), null);
        await root.evaluate('fixture.profiles.create({id:"work",label:"Work"})');
        const backup = await tab("?backup=1");
        assert.equal(await backup.evaluate("fixture.activeAtBootstrap"), "default");
        assert.match(await backup.evaluate('fixture.capture(fixture.profiles.select("work"))'), /legacy x-backup.*default profile/);
        await root.evaluate('localStorage.setItem(fixture.key, "work")');
        const unsafe = await tab("?backup=1&case=preferred");
        assert.match(await unsafe.evaluate("fixture.startupError"), /legacy x-backup.*default profile/);
        assert.equal(await unsafe.evaluate("fixture.activeAtBootstrap === undefined"), true);

        await root.evaluate('fixture.profiles.create({id:"retry",label:"Retry"})');
        assert.match(await root.evaluate(`(async () => {
            const Channel = window.BroadcastChannel;
            window.BroadcastChannel = undefined;
            try { return await fixture.capture(fixture.profiles.remove("retry")); }
            finally { window.BroadcastChannel = Channel; }
        })()`), /requires Web Locks and BroadcastChannel/);
        assert.notEqual(await root.evaluate('fixture.profiles.get("retry")'), null);
        assert.match(await root.evaluate(`(async () => {
            const native = indexedDB.deleteDatabase;
            indexedDB.deleteDatabase = function (name) {
                if (name === fixture.urls.indexedDBName("vault", "", "retry")) throw new Error("fixture deletion error");
                return native.call(this, name);
            };
            try { return await fixture.capture(fixture.profiles.remove("retry")); }
            finally { indexedDB.deleteDatabase = native; }
        })()`), /incomplete/);
        assert.deepEqual(await root.evaluate("fixture.profiles.listPendingRemovals()"), ["retry"]);
        assert.match(await root.evaluate('fixture.capture(fixture.profiles.create({id:"retry",label:"Unsafe"}))'), /cannot be reused/);
        await root.evaluate("localStorage.removeItem(fixture.key)");
        const recovery = await tab("?case=recovery");
        assert.deepEqual(await recovery.evaluate("fixture.profiles.listPendingRemovals()"), ["retry"]);
        await recovery.evaluate('fixture.profiles.remove("retry")');
        assert.deepEqual(await recovery.evaluate("fixture.profiles.listPendingRemovals()"), []);
    });
});

test("Chromium opens legacy Preferences, logs, and password-protected Vault records from Default without migration", chromiumOnly, async () => {
    await withFixture(async ({root, open, tab}) => {
        await open(root, "?legacy");
        assert.equal(await root.evaluate("fixture.startupError"), undefined);
        assert.equal(await root.evaluate('indexedDB.databases().then(dbs => dbs.some(db => db.name === "xshell-profiles"))'), false);
        const current = await tab("?current");
        assert.equal(await current.evaluate("fixture.activeAtBootstrap"), "default");
        assert.equal(await current.evaluate('fixture.preferences.get("legacy-theme")'), "dark");
        assert.equal(await current.evaluate("fixture.vault.ready()"), "locked");
        await current.evaluate('fixture.vault.unlock({password:"pre-profiles test passphrase"})');
        assert.equal(await current.evaluate('fixture.vault.secrets.get("legacy-token", {interactive:false})'), "legacy value");
        assert.equal(await eventually(current, 'fixture.reader.query().then(({items}) => items[0]?.args[0])'), "original log");
        assert.deepEqual(await current.evaluate("indexedDB.databases().then(dbs => dbs.map(db => db.name).sort())"),
            ["xshell-logs", "xshell-preferences", "xshell-profiles", "xshell-vault"]);
    });
});

test("Chromium upgrades Profile records and tracks edits separately from successful activation", chromiumOnly, async () => {
    await withFixture(async ({root, open, tab}) => {
        await open(root);
        await root.evaluate(`(async () => {
            const request = indexedDB.open("/upgrade:xshell-profiles", 1);
            request.onupgradeneeded = () => {
                const store = request.result.createObjectStore("profiles", {keyPath:"id"});
                store.add({id:"default", label:"My Default", description:"Saved label"});
                store.add({id:"old", label:"Old", description:"Saved profile"});
                store.add({id:"pending", label:"Pending", description:"", status:"deleting", logNames:["saved log"]});
                store.add({id:"retired", status:"retired"});
            };
            const database = await fixture.request(request);
            database.close();
        })()`);
        const upgraded = await tab("?mount=/upgrade");
        const defaultProfile = await upgraded.evaluate("fixture.profiles.current");
        assert.equal(defaultProfile.label, "My Default");
        assert.equal(defaultProfile.description, "Saved label");
        assert.equal(defaultProfile.createdAt, null);
        assert.equal(defaultProfile.modifiedAt, null);
        assert.ok(Date.parse(defaultProfile.lastUsedAt));
        assert.deepEqual(await upgraded.evaluate('fixture.profiles.get("old")'),
            {id:"old", label:"Old", description:"Saved profile", createdAt:null, modifiedAt:null, lastUsedAt:null, revision:1});
        assert.deepEqual(await upgraded.evaluate("fixture.profiles.listPendingRemovals()"), ["pending"]);
        assert.equal(await upgraded.evaluate('fixture.profiles.get("retired")'), null);
        assert.deepEqual(await upgraded.evaluate(`(async () => {
            const database = await fixture.request(indexedDB.open("/upgrade:xshell-profiles"));
            const record = await fixture.request(database.transaction("profiles").objectStore("profiles").get("pending"));
            database.close();
            return record.logNames;
        })()`), ["saved log"]);

        const created = await upgraded.evaluate('fixture.profiles.create({id:"work",label:"Work"})');
        assert.equal(created.createdAt, created.modifiedAt);
        assert.equal(created.revision, 1);
        assert.equal(created.lastUsedAt, null);
        const edited = await upgraded.evaluate('fixture.profiles.update("work", {description:"Edited"})');
        assert.equal(edited.createdAt, created.createdAt);
        assert.equal(edited.lastUsedAt, null);
        assert.equal(edited.revision, 2);
        assert.ok(Date.parse(edited.modifiedAt) >= Date.parse(edited.createdAt));
        assert.match(await upgraded.evaluate('fixture.capture(fixture.profiles.update("work", {revision:42}))'), /Invalid profile fields/);

        await upgraded.evaluate('void fixture.profiles.select("work")');
        await eventually(upgraded, 'window.fixture?.ready && fixture.activeAtBootstrap === "work"');
        const active = await upgraded.evaluate("fixture.profiles.current");
        assert.ok(Date.parse(active.lastUsedAt) >= Date.parse(edited.modifiedAt));
        assert.deepEqual({...active, lastUsedAt:null}, edited);
        assert.deepEqual(await upgraded.evaluate('fixture.profiles.list().then(records => records.find(record => record.id === "work"))'), active);
    });
});

test("Chromium persists optional profile icons without changing registry version or active storage", chromiumOnly, async () => {
    await withFixture(async ({root, open, tab}) => {
        await open(root);
        const sibling = await tab("?tab=sibling");
        const readDefault = 'fixture.profiles.current';
        const original = await root.evaluate(readDefault);
        assert.equal(Object.hasOwn(original, "icon"), false);
        await root.evaluate('fixture.preferences.set("theme", "dark")');
        const saved = await root.evaluate('fixture.profiles.update("default", {icon:" x-settings "})');
        assert.equal(saved.icon, "x-settings");
        assert.equal(saved.id, original.id);
        assert.equal(saved.createdAt, original.createdAt);
        assert.equal(saved.lastUsedAt, original.lastUsedAt);
        assert.equal(saved.revision, original.revision + 1);
        assert.ok(Date.parse(saved.modifiedAt) >= Date.parse(original.modifiedAt));
        assert.deepEqual(await root.evaluate(readDefault), saved);
        await eventually(sibling, 'fixture.profiles.current.icon === "x-settings"');
        assert.equal(await root.evaluate('fixture.preferences.get("theme")'), "dark");

        assert.deepEqual(await root.evaluate(`(async () => {
            const errors = [];
            for (const icon of [null, 42, {}, [], undefined]) {
                errors.push(await fixture.capture(fixture.profiles.create({id:"invalid", label:"Invalid", icon})));
                errors.push(await fixture.capture(fixture.profiles.update("default", {icon})));
            }
            return errors;
        })()`), Array(10).fill("Profile icon must be text."));
        assert.deepEqual(await root.evaluate(readDefault), saved);
        const work = await root.evaluate('fixture.profiles.create({id:"work", label:"Work", icon:"missing-module-icon"})');
        assert.equal(work.icon, "missing-module-icon");
        const blank = await root.evaluate('fixture.profiles.create({id:"blank", label:"Blank", icon:"   "})');
        const plain = await root.evaluate('fixture.profiles.create({id:"plain", label:"Plain"})');
        assert.ok([blank, plain].every(profile => !Object.hasOwn(profile, "icon")));
        assert.equal(await root.evaluate('fixture.profiles.update("default", {label:"Personal"}).then(p => p.icon)'), "x-settings");

        // Reload Default and select a profile even though its icon's module is unavailable.
        const timeOrigin = await root.evaluate("performance.timeOrigin");
        await root.send("Page.reload");
        await eventually(root, 'performance.timeOrigin !== ' + timeOrigin + ' && window.fixture?.ready && fixture.profiles.current.icon === "x-settings"');
        await root.evaluate('void fixture.profiles.select("work")');
        await eventually(root, 'window.fixture?.ready && fixture.activeAtBootstrap === "work"');
        const active = await root.evaluate(readDefault);
        assert.deepEqual({...active, lastUsedAt:null}, work);
        assert.deepEqual(await root.evaluate('fixture.profiles.get("work")'), active);
        assert.deepEqual(await root.evaluate('fixture.profiles.list().then(records => records.find(record => record.id === "work"))'), active);

        const cleared = await root.evaluate('fixture.profiles.update("work", {icon:" \t "})');
        assert.equal(cleared.revision, active.revision + 1);
        assert.equal(Object.hasOwn(cleared, "icon"), false);
        assert.deepEqual(await root.evaluate(readDefault), cleared);
        assert.deepEqual(await root.evaluate(`(async () => {
            const database = await fixture.request(indexedDB.open("xshell-profiles"));
            const records = await fixture.request(database.transaction("profiles").objectStore("profiles").getAll());
            database.close();
            return [database.version, records.map(record => [record.id, Object.hasOwn(record, "icon")])];
        })()`), [2, [["blank", false], ["default", true], ["plain", false], ["work", false]]]);
    });
});

async function mountProfilePages() {
    // Wire the actual Page renderer, Components, and icon pipeline to the existing Profiles fixture.
    const load = path => import("/resources/" + path);
    const [
        {createPageClassFromJsDefinition}, {createComponentClassFromJsDefinition}, {default:renderer}, {default:proxy},
        {default:Events}, {default:Loader}, {default:Resolver}
    ] = await Promise.all([
        "xshell/loaders/page-js.js", "xshell/loaders/component-js.js", "xshell/render-engines/x-client.js", "xshell/state-engines/proxy.js",
        "xshell/services/events.js", "xshell/services/loader.js", "xshell/services/resolver.js"
    ].map(load));
    const assets = "/resources/x";
    const defaults = {renderEngine:"x-client", stateEngine:"proxy"};
    const config = {
        app:{baseUrl:location.origin + "/"}, modules:{x:{defaults:{page:defaults, component:defaults}}},
        xshell:{resolver:{icon:{"x-{name}":{src:assets + "/icons/x-{name}.svg", loader:"icon-svg", cache:true}}}}
    };
    const {bus, profiles} = fixture;
    const services = {config, bus, profiles, logger:console, timer:window, navigation:{}, modules:{}};
    const icons = new Loader({bus, resolver:new Resolver({config}), services}, {appBasePath:"", xshellAssetsPath:"/resources/xshell"});
    services.loader = {async load(resource) {
        if (resource === "state-engine:proxy") return proxy;
        if (resource === "render-engine:x-client") return renderer;
        if (typeof resource !== "string" || resource.startsWith("schema:")) return {};
        return icons.load(resource);
    }};
    services.services = {beginScope({context}) {
        const events = new Events({scopeContext:context});
        return {resolve:name => name === "events" ? events : services[name], async dispose() { events.dispose(); }};
    }};
    const context = (name, file) => ({
        resourceName:name, resourcePath:assets + file, resourceDefinition:{moduleId:"x", modulePath:assets}, appBasePath:"", services
    });
    for (const name of ["x-icon", "x-datafield", "x-form", "x-button", "x-listview-item"]) {
        const file = "/components/" + name + ".js";
        const {default:definition} = await load("x" + file);
        await createComponentClassFromJsDefinition(assets + file, context(name, file), {...definition, meta:{id:name}});
    }

    // Use real Page instances, with a small host for command forwarding and closure instead of a layout.
    const classes = new Map();
    fixture.mountPage = async (name, id = "") => {
        const file = "/pages/preferences/" + name + ".js", src = assets + file + (id ? "?profile-id=" + id : "");
        if (!classes.has(name)) {
            const {default:definition} = await load("x" + file);
            classes.set(name, await createPageClassFromJsDefinition(src, context(name, file), definition));
        }
        const Page = classes.get(name), page = new Page({src, bus, navigation:services.navigation});
        const host = Object.assign(document.createElement("x-page"), {page, async close() { await page.unload(); host.remove(); }});
        host.id = name;
        host.setAttribute("src", src);
        host.addEventListener("command", event => page.onCommand(event.detail.command, event.detail.data));
        document.body.append(host);
        await page.load();
        await page.mount({host});
    };
    fixture.field = label => document.querySelector('#profiles-detail x-datafield[label="' + label + '"]')?.shadowRoot?.querySelector("input");
    fixture.fill = (label, value) => {
        const input = fixture.field(label);
        input.value = value;
        for (const type of ["input", "change"]) input.dispatchEvent(new Event(type, {bubbles:true}));
    };
    fixture.save = () => document.querySelector('#profiles-detail x-button[command="submit"]').shadowRoot.querySelector("button").click();
    fixture.row = id => document.querySelector('#profiles x-listview-item[label="' + id + '"]');
}

test("Chromium edits profile icons in Preferences and refreshes the rendered list across tabs", chromiumOnly, async () => {
    await withFixture(async ({root, open, tab}) => {
        await open(root);
        const sibling = await tab("?tab=sibling");
        await root.send("Page.bringToFront");
        await root.evaluate(`(${mountProfilePages})()`);
        await root.evaluate('fixture.mountPage("profiles")');
        await eventually(root, 'fixture.row("default")?.icon === "x-profile"');

        // Create with an optional Icon field, and verify both its preview and the resulting row.
        await root.evaluate('fixture.mountPage("profiles-detail")');
        await eventually(root, 'fixture.field("Icon")?.placeholder === "x-profile" && fixture.field("Label")?.required && fixture.field("ID")');
        assert.equal(await root.evaluate('fixture.field("Icon").required'), false);
        await root.evaluate('fixture.fill("ID", "work"); fixture.fill("Label", "Work"); fixture.fill("Icon", "x-settings");');
        const preview = `document.querySelector('#profiles-detail x-datafield[label="Icon preview"] x-icon')`;
        await eventually(root, `${preview}?.icon === "x-settings" && Boolean(${preview}.shadowRoot?.querySelector("span svg"))`);
        await root.evaluate("fixture.save()");
        await eventually(root, '!document.querySelector("#profiles-detail") && fixture.row("work")?.icon === "x-settings"');
        assert.equal(await root.evaluate('fixture.profiles.get("work").then(p => p.icon)'), "x-settings");

        // Reopen the editor, change the icon, and clear it after another tab changes the record.
        await root.evaluate('fixture.mountPage("profiles-detail", "work")');
        await eventually(root, 'fixture.field("Icon")?.value === "x-settings" && fixture.field("ID")?.disabled');
        await root.evaluate('fixture.fill("Icon", "x-check");');
        await eventually(root, `${preview}?.icon === "x-check"`);
        await root.evaluate("fixture.save()");
        await eventually(root, '!document.querySelector("#profiles-detail") && fixture.row("work")?.icon === "x-check"');
        await sibling.evaluate('fixture.profiles.update("work", {icon:"x-settings"})');
        await eventually(root, 'fixture.row("work")?.icon === "x-settings"');
        await sibling.evaluate('fixture.profiles.update("work", {icon:"x-nonexistent-profile-icon"})');
        await eventually(root, 'fixture.row("work")?.icon === "x-profile"');
        await root.evaluate('fixture.mountPage("profiles-detail", "work")');
        await eventually(root, `fixture.field("Icon")?.value === "x-nonexistent-profile-icon" && ${preview}?.icon === "x-profile"`);
        await root.evaluate('fixture.fill("Icon", ""); fixture.save();');
        await eventually(root, '!document.querySelector("#profiles-detail")');
        assert.equal(await root.evaluate('fixture.profiles.get("work").then(p => Object.hasOwn(p, "icon"))'), false);
        await eventually(root, 'fixture.row("work")?.icon === "x-profile"');
    });
});
