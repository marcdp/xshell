import assert from "node:assert/strict";
import {once} from "node:events";
import {mkdtemp, readFile, rm} from "node:fs/promises";
import {createServer} from "node:http";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {setTimeout as delay} from "node:timers/promises";
import test from "node:test";

import {chromiumOnly, withChromiumPage} from "./helpers/chromium.mjs";
import {managedVaultFixture, withTestIdentityProvider} from "./fixtures/identity-provider.mjs";

const resources = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/", import.meta.url);
const databaseNames = "indexedDB.databases().then(dbs => dbs.map(db => db.name))";
const fixture = `<!doctype html><script type="module">
    import Identities from "/resources/xshell/services/identities/identities.js";
    import Profiles from "/resources/xshell/services/profiles/profiles.js";
    import Preferences from "/resources/xshell/services/preferences/preferences.js";
    import Vault, {accessIdentityResource} from "/resources/xshell/services/vault/vault.js";
    import Writer from "/resources/x-logs/providers/logger-indexeddb.js";
    import Reader from "/resources/x-logs/providers/log-reader-indexeddb.js";
    import ProfilesRegistry from "/resources/xshell/services/profiles/registry.js";
    import * as storageNames from "/resources/xshell/utils/storage-names.js";
    import {VERSION, isResourceMutation, resourceOptionSpecs} from "/resources/xshell/services/vault/protocol.js";
    const {indexedDBName} = storageNames;
    const withTestIdentityProvider = (${withTestIdentityProvider});
    const managedVaultFixture = (${managedVaultFixture});
    // Detect even an open of a legacy database that already exists.
    const openedLegacy = [];
    const nativeOpen = indexedDB.open;
    indexedDB.open = function(name, ...args) {
        if (name.includes("xshell-x-identity")) openedLegacy.push(name);
        return nativeOpen.call(this, name, ...args);
    };
    const params = new URLSearchParams(location.search);
    const config = {app:{basePath:params.get("mount") ?? ""}, xshell:{assets:{path:"/resources/xshell"}}, modules:{}};
    const key = storageNames.tabProfileKey(config.app.basePath);
    const lastKey = storageNames.lastActiveProfileKey(config.app.basePath);
    const signals = [];
    const bus = Object.assign(new EventTarget(), {
        emit(event, detail) { signals.push(event); this.dispatchEvent(new CustomEvent(event, {detail})); }
    });
    const logger = {error() {}, warn() {}};
    const profiles = new Profiles({config, bus});
    const resolver = {resolve: key => ({url:key.slice("esm:".length)})};
    const dependencies = {config, resolver, bus, logger};
    dependencies.services = {has:id => id === "profiles", resolve:id => id === "profiles" ? profiles : id === "vault" ? getVault() : dependencies[id]};
    const request = req => new Promise((resolve, reject) => {
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
    const capture = promise => promise.then(() => "unexpected success", error => error.message);
    const nativeRead = Storage.prototype.getItem;
    const obsoleteReads = [];
    let vault, editor, identityRuntime;
    const getVault = () => vault ??= new Vault(dependencies);
    const getIdentities = () => identityRuntime ??= withTestIdentityProvider(Identities, dependencies);
    window.fixture = {profiles, key, lastKey, obsoleteReads, storageNames, config, bus, signals, request, capture, VERSION, openedLegacy,
        get vault() { return editor ??= managedVaultFixture(getVault(), getIdentities().manage, undefined, config, profiles.current?.id); },
        async saveSecret(owner, name, value) {
            const {service, manage} = getIdentities();
            const identity = await service.getByName(owner);
            return manage(identity.id, handle => handle.secrets.set(name, value));
        },
        async readSecret(owner, name) {
            const identity = await getIdentities().service.getByName(owner);
            return identity.secrets.get(name, {interactive:false});
        },
        get identities() { return getIdentities().service; }};
    fixture.seedHistoricalLog = async (name, text, owner) => {
        // Seed the previous schema and optional exact ownership without using current providers.
        if (owner) {
            const registry = new ProfilesRegistry(config.app.basePath);
            await registry.edit(owner.id, (value, store) => store.put({...value, logNames:[owner.name]}));
        }
        const open = indexedDB.open(name, 1);
        open.onupgradeneeded = () => {
            const store = open.result.createObjectStore("logs", {keyPath:"id", autoIncrement:true});
            store.createIndex("timestamp", "timestamp");
            store.createIndex("level", "level");
            store.add({timestamp:Date.now(), level:"info", category:"historical", args:[text]});
        };
        (await request(open)).close();
    };
    fixture.openOpfs = async (options = {}) => {
        const {default:Implementation} = await import("/resources/x-filesystem/providers/filesystem-opfs.js");
        return new Implementation({config, profiles, resolver}, options);
    };
    try {
        if (params.has("legacy")) {
            // Write the original database names without an active Profiles context.
            const legacy = {config, resolver, bus, logger};
            const preferences = new Preferences(legacy);
            vault = new Vault(legacy);
            await preferences.set("legacy-theme", "dark");
            await vault.initialize({password:"pre-profiles test passphrase"});
            const legacyIdentity = withTestIdentityProvider(Identities, {...legacy, services:{resolve:() => vault}});
            const owner = await legacyIdentity.service.create({name:"legacy-identity"});
            await legacyIdentity.manage(owner.id, identity => identity.secrets.set("legacy-token", "legacy value"));
            await vault.lock();
            new Writer(legacy).log("info", "legacy", "original log");
        } else {
            if (params.has("session-selection")) sessionStorage.setItem(key, params.get("session-selection"));
            Storage.prototype.getItem = function(storageKey) {
                if (this === localStorage && storageKey === key) obsoleteReads.push(storageKey);
                if ((this === localStorage && (params.has("local-storage-error") || (params.has("last-active-error") && storageKey === lastKey))) ||
                    (this === sessionStorage && params.has("session-storage-error"))) throw new Error("storage disabled");
                return nativeRead.call(this, storageKey);
            };
            await profiles.init();
            Object.assign(fixture, {activeAtBootstrap:profiles.current.id, preferences:new Preferences(dependencies),
                writer:new Writer(dependencies), reader:new Reader(dependencies)});
            if (params.has("theme")) {
                const [{default:Theme}, {default:Events}] = await Promise.all([
                    import("/resources/x/services/theme.js"), import("/resources/xshell/services/events.js")
                ]);
                const style = document.head.appendChild(document.createElement("link"));
                style.rel = "stylesheet";
                style.href = "/resources/x/styles/index.css";
                await new Promise((resolve, reject) => { style.onload = resolve; style.onerror = reject; });
                fixture.theme = new Theme({bus, profiles, preferences:fixture.preferences, events:new Events()});
            }
            if (params.has("titles")) await (${mountTitlePages})();
        }
    } catch (error) { fixture.startupError = error.message; }
    finally { Storage.prototype.getItem = nativeRead; }
    fixture.ready = true;
</script>`;

async function mountTitlePages() {
    // Exercise real Navigation, XPage, and Page notifications with a small in-memory Page catalog.
    const [{default:Navigation}, {createXPageClass}, {default:Page}] = await Promise.all([
        "services/navigation.js", "x-page.js", "page.js"
    ].map(path => import("/resources/xshell/" + path)));
    const {bus, config, profiles} = fixture;
    const labels = {"/landing":"", "/preferences":"Preferences", "/dashboard":"Dashboard"};
    const pathOf = src => new URL(src, location.origin).pathname;
    const areas = {getDefaultArea:() => ({home:"/landing"}), getAreas:() => [], getArea:() => null, resolveAreaId:() => null};
    const menus = {resolvePath:() => null, resolveHref:() => null, getMenuitemBreadcrumb(src) {
        const label = labels[pathOf(src)];
        return label ? [{label:"Home", href:"/landing"}, {label, href:pathOf(src)}] : null;
    }};
    const logger = {debug() {}, trace() {}, warn() {}, error() {}};
    const navConfig = {app:{...config.app, label:"XShell Test"}, xshell:{ui:{layouts:{main:"test-layout", stack:"test-layout"}}}};
    const params = new URLSearchParams(location.search);
    if (params.has("host-title")) document.title = "Host title";
    const navigation = new Navigation({config:navConfig, areas, menus, bus, logger, services:{
        has:id => id === "profiles" && !params.has("no-profiles"), resolve:() => profiles
    }}, {mode:"hash"});
    const loader = {async load(resource) {
        if (resource.startsWith("layout:")) return HTMLElement;
        return class extends Page {
            static definition = {meta:{label:labels[pathOf(resource.slice(5))]}};
            constructor(dependencies) {
                super(dependencies);
                this.label = this.meta.label;
            }
        };
    }};
    customElements.define("x-page", createXPageClass({config:navConfig, navigation, areas, menus, bus, logger, loader,
        modules:{resolveModuleId:() => null}}));
    fixture.navigation = navigation;
    await navigation.init();
}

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
        if (!/^\/resources\/[\w./-]+\.(?:js|svg|css)$/u.test(path)) return res.writeHead(404).end();
        try {
            const content = await readFile(new URL(path.slice(11), resources));
            const mime = path.endsWith(".svg") ? "image/svg+xml" : path.endsWith(".css") ? "text/css" : "text/javascript";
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
        const {id, label, description, createdAt, modifiedAt, lastUsedAt} = await sibling.evaluate("fixture.profiles.current");
        assert.deepEqual({id, label, description}, {id:"default", label:"Default", description:""});
        assert.equal(modifiedAt, createdAt);
        assert.ok(Date.parse(lastUsedAt) >= Date.parse(createdAt));
        const created = await Promise.all([root, sibling].map(tab => tab.evaluate('fixture.capture(fixture.profiles.create({id:"work", label:"Work"}))')));
        assert.deepEqual(created.sort(), ["This profile ID already exists.", "unexpected success"]);
        assert.deepEqual(await root.evaluate(`indexedDB.databases().then(dbs => dbs.map(db => db.name).filter(name =>
            ["/apps/demo:xshell-preferences@work","/apps/demo:xshell-identities@work","/apps/demo:xshell-vault@work","/apps/demo:xshell-logs@work"].includes(name)))`), []);
        await root.evaluate('fixture.profiles.update("default", {label:"Personal"})');
        await eventually(sibling, 'fixture.profiles.current.label === "Personal" && fixture.signals.includes("profiles:changed")');
        assert.match(await root.evaluate('fixture.capture(fixture.profiles.update("work", {id:"new"}))'), /Invalid profile fields/);
        assert.match(await root.evaluate('fixture.capture(fixture.profiles.create({id:"default",label:"Duplicate"}))'), /reserved/);
        assert.match(await root.evaluate('fixture.capture(fixture.profiles.remove("default"))'), /default profile/);

        const defaultIdentity = await root.evaluate('fixture.identities.create({name:"default-identity", label:"Default Identity"}).then(handle => handle.id)');
        assert.equal(await root.evaluate('fixture.vault.ready()'), "uninitialized");
        const defaultPassword = {password:"default profile test passphrase"};
        const workPassword = {password:"work profile test passphrase"};
        await root.evaluate(`(async () => {
            await fixture.preferences.set("theme", "default value");
            await fixture.vault.initialize(${JSON.stringify(defaultPassword)});
            await fixture.saveSecret("default-identity", "token", "default secret");
            fixture.writer.log("info", "profiles-test", "default log");
            await fixture.seedHistoricalLog("custom logs", "historical Default log");
            await (await caches.open("shared-packages")).put("/app.zip", new Response("package"));
        })()`);
        await other.evaluate('fixture.profiles.create({id:"work",label:"Other application"})');
        await other.evaluate('localStorage.setItem(fixture.lastKey, "work")');
        const otherWork = await tab("?mount=/apps-demo");
        await otherWork.evaluate(`(async () => {
            await fixture.identities.create({name:"other-application-identity", label:"Other application Identity"});
            await fixture.preferences.set("theme", "other application");
            await fixture.vault.initialize({password:"other application test passphrase"});
            fixture.writer.log("info", "profiles-test", "other log");
            await fixture.seedHistoricalLog(":logs:/apps-demo:xshell-logs:custom logs@work", "other historical log",
                {id:"work", name:"custom logs"});
        })()`);
        await eventually(otherWork, 'fixture.reader.query().then(result => result.items[0]?.args[0] === "other log")');

        // Seed historical databases directly, without running any retired module code.
        assert.deepEqual(await root.evaluate("fixture.openedLegacy"), []);
        const workLegacy = "/apps/demo:xshell-x-identity@work";
        const legacyNames = [workLegacy, "/apps/demo:xshell-x-identity@development", "/apps-demo:xshell-x-identity@work", "xshell-x-identity@work"];
        assert.ok(!(await root.evaluate(databaseNames)).some(name => name.includes("xshell-x-identity")));
        await root.evaluate(`Promise.all(${JSON.stringify(legacyNames)}.map(name => fixture.request(indexedDB.open(name)).then(db => db.close())))`);

        const preSwitch = await sibling.evaluate("performance.timeOrigin");
        // A failed persistence attempt must not trigger browser navigation.
        assert.match(await sibling.evaluate(`(async () => {
            const native = Storage.prototype.setItem;
            Storage.prototype.setItem = () => {};
            try { return await fixture.capture(fixture.profiles.select("work")); } finally { Storage.prototype.setItem = native; }
        })()`), /Session Storage/);
        assert.equal(await sibling.evaluate("performance.timeOrigin"), preSwitch);
        assert.equal(await sibling.evaluate('fixture.profiles.select("default")'), false);
        assert.match(await sibling.evaluate('fixture.capture(fixture.profiles.select("missing"))'), /does not exist/);
        await sibling.evaluate('void fixture.profiles.select("work")');
        await eventually(sibling, `window.fixture?.ready && performance.timeOrigin !== ${preSwitch} && fixture.activeAtBootstrap === "work"`);
        assert.equal(await root.evaluate("fixture.profiles.current.id"), "default");
        assert.equal(await root.evaluate("localStorage.getItem(fixture.key)"), null);
        assert.equal(await sibling.evaluate('fixture.preferences.get("theme", null)'), null);
        assert.equal(await sibling.evaluate("fixture.vault.ready()"), "uninitialized");
        assert.equal(await sibling.evaluate(`fixture.identities.has(${JSON.stringify(defaultIdentity)})`), false);
        assert.deepEqual(await sibling.evaluate("fixture.openedLegacy"), []);
        assert.ok((await sibling.evaluate(databaseNames)).includes(workLegacy));
        assert.match(await sibling.evaluate('fixture.capture(fixture.profiles.remove("work"))'), /active/);
        assert.match(await root.evaluate('fixture.capture(fixture.profiles.remove("work"))'), /another XShell tab/);
        assert.deepEqual(await root.evaluate("fixture.profiles.listPendingRemovals()"), []);
        assert.equal(await root.evaluate('fixture.profiles.get("work").then(profile => profile.label)'), "Work");
        await sibling.evaluate(`(async () => {
            await fixture.preferences.set("theme", "work value");
            await fixture.preferences.set("work-only", true);
            await fixture.vault.initialize(${JSON.stringify(workPassword)});
            await fixture.identities.create({name:"work-identity", label:"Work Identity"});
            await fixture.saveSecret("work-identity", "token", "work secret");
            await fixture.vault.setSessionMinutes(1);
            fixture.writer.log("info", "profiles-test", "work log");
            await fixture.seedHistoricalLog(":logs:/apps/demo:xshell-logs:custom logs@work", "historical Work log",
                {id:"work", name:"custom logs"});
            await fixture.seedHistoricalLog(":logs:/apps/demo:xshell-logs:unregistered@work", "unregistered historical log");
        })()`);
        await sibling.send("Page.bringToFront");
        await eventually(sibling, 'localStorage.getItem(fixture.lastKey) === "work"');
        const workPeer = await tab(mount + "&tab=peer");
        assert.equal(await workPeer.evaluate("fixture.activeAtBootstrap"), "work");
        assert.equal(await workPeer.evaluate("fixture.vault.ready()"), "unlocked");
        assert.equal(await workPeer.evaluate("fixture.vault.sessionMinutes"), 1);
        assert.equal(await workPeer.evaluate('fixture.readSecret("work-identity", "token")'), "work secret");
        assert.equal(await root.evaluate('fixture.readSecret("default-identity", "token")'), "default secret");
        assert.equal(await root.evaluate('fixture.preferences.get("theme")'), "default value");
        assert.equal(await root.evaluate('fixture.preferences.get("work-only", null)'), null);
        assert.deepEqual(await workPeer.evaluate("fixture.openedLegacy"), []);
        await workPeer.evaluate('fixture.preferences.delete("theme")');
        assert.equal(await sibling.evaluate('fixture.preferences.get("theme", null)'), null);
        assert.equal(await root.evaluate('fixture.preferences.get("theme")'), "default value");
        await workPeer.evaluate('fixture.vault.lock()');
        await eventually(sibling, 'fixture.vault.status === "locked"');
        const workIdentity = await sibling.evaluate('fixture.identities.getByName("work-identity").then(handle => handle.id)');
        assert.equal(await workPeer.evaluate(`fixture.identities.has(${JSON.stringify(workIdentity)})`), true);
        const temporary = await sibling.evaluate('fixture.identities.create({name:"temporary", label:"Temporary"}).then(handle => handle.id)');
        assert.match(await sibling.evaluate(`fixture.capture(fixture.identities.remove(${JSON.stringify(temporary)}, {expectedRevision:1}))`), /locked/);
        assert.equal(await sibling.evaluate("fixture.vault.status"), "locked");
        assert.equal(await root.evaluate('fixture.signals.filter(event => event === "identities:changed").length'), 1);
        assert.equal(await root.evaluate("fixture.vault.status"), "unlocked");
        assert.match(await workPeer.evaluate(`fixture.capture(fixture.vault.unlock(${JSON.stringify(defaultPassword)}))`), /password|unlock/i);
        await workPeer.evaluate(`fixture.vault.unlock(${JSON.stringify(workPassword)})`);
        await sibling.evaluate(`fixture.identities.remove(${JSON.stringify(temporary)}, {expectedRevision:1})`);
        // The worker must resolve Connection owners against the tab's admitted Profile.
        const connection = {realm:"https://profile.test/", authType:"httpBearer", authInfo:{token:"fixture"}};
        for (const [tab, owner, other] of [[root, defaultIdentity, workIdentity], [workPeer, workIdentity, defaultIdentity]]) {
            assert.equal(await tab.evaluate(`fixture.vault.connections.create("service", ${JSON.stringify({...connection, identityId:other})})
                .catch(error => error.code)`), "identity-not-found");
            await tab.evaluate(`fixture.vault.connections.create("service", ${JSON.stringify({...connection, identityId:owner})})`);
            assert.deepEqual(await tab.evaluate(`fixture.vault.connections.list({identityId:${JSON.stringify(owner)}}).then(items => items.map(item => item.identityId))`), [owner]);
        }
        assert.equal(await workPeer.evaluate('fixture.readSecret("work-identity", "token")'), "work secret");
        for (const [tab, prefix] of [[root, "default"], [workPeer, "work"]]) {
            assert.deepEqual(await eventually(tab, `(async () => {
                const {items} = await fixture.reader.query();
                return items.length && items.map(row => row.args[0]);
            })()`), [prefix + " log"]);
        }

        // Check the physical names before exercising removal, including unrelated storage that shares the suffix.
        const workVault = "/apps/demo:xshell-vault@work";
        const workIdentities = "/apps/demo:xshell-identities@work";
        const owned = ["/apps/demo:xshell-preferences@work", workVault, "/apps/demo:xshell-logs@work", workLegacy, workIdentities,
            ":logs:/apps/demo:xshell-logs:custom logs@work", ":logs:/apps/demo:xshell-logs:unregistered@work"];
        const unrelated = ["/apps/demo:xshell-vault@development", "xshell-vault@work", "unrelated@work"];
        const preserved = ["/apps/demo:xshell-profiles", "/apps-demo:xshell-profiles", "/apps/demo:xshell-preferences", "/apps/demo:xshell-vault",
            "/apps/demo:xshell-logs", "custom logs", "/apps-demo:xshell-preferences@work", "/apps-demo:xshell-vault@work",
            "/apps/demo:xshell-identities", "/apps-demo:xshell-identities@work",
            "/apps-demo:xshell-logs@work", ":logs:/apps-demo:xshell-logs:custom logs@work",
            ...legacyNames.slice(1), ...unrelated];
        await root.evaluate(`Promise.all(${JSON.stringify(unrelated)}.map(name =>
            fixture.request(indexedDB.open(name)).then(db => db.close())))`);
        const before = await root.evaluate(databaseNames);
        for (const name of [...owned, ...preserved]) assert.ok(before.includes(name), name);
        assert.ok(!before.some(name => name.includes("xshell-profiles@")));
        assert.deepEqual(await root.evaluate(`(async () => {
            const database = await fixture.request(indexedDB.open("custom logs"));
            try {
                const record = await fixture.request(database.transaction("logs").objectStore("logs").get(1));
                return record.args;
            } finally { database.close(); }
        })()`), ["historical Default log"]);
        assert.ok(await root.evaluate(`navigator.locks.query().then(({held}) => held.some(lock => lock.name === ${JSON.stringify(workVault)}))`));

        // Connect a raw port with no application lease, to keep the worker alive beyond the last work tab.
        assert.deepEqual(await root.evaluate(`(async () => {
            const url = new URL("/resources/xshell/services/vault/worker.js", location.href);
            const handshake = window.workHandshake = (basePath, profileId) => new Promise(resolve => {
                const worker = new SharedWorker(url, {type:"module", name:${JSON.stringify(workVault)}, extendedLifetime:true});
                worker.port.onmessage = ({data}) => {
                    if (data.type === "welcome") {
                        window.retained = worker;
                        window.retainedSession = data;
                    }
                    else worker.port.close();
                    resolve(data.type);
                };
                worker.port.postMessage({type:"hello", version:fixture.VERSION, url:url.href, basePath, profileId});
            });
            return [await handshake("/apps-demo", "work"), await handshake("/apps/demo", "default"), await handshake("/apps/demo", "work")];
        })()`), ["hello-error", "hello-error", "welcome"]);
        await close(workPeer);
        await close(sibling);
        await eventually(root, 'navigator.locks.query().then(({held}) => !held.some(lock => lock.name === fixture.storageNames.profileLifecycleName(fixture.config.app.basePath, "work")))');

        // An independent Default tab blocks native deletion without holding Work Profile admission.
        const blocker = await tab(mount + "&tab=blocker&session-selection=default");
        await blocker.evaluate(`fixture.request(indexedDB.open(${JSON.stringify(workIdentities)})).then(db => { window.blocker = db; })`);

        // Keep a protected request waiting for the Identity database when Profile removal starts.
        await root.evaluate(`(async () => {
            const entered = Promise.withResolvers(), held = Promise.withResolvers();
            window.releaseIdentityStorage = held.resolve;
            void navigator.locks.request(${JSON.stringify(workIdentities)}, async () => { entered.resolve(); await held.promise; });
            await entered.promise;
            window.retainedResult = new Promise(resolve => { retained.port.onmessage = ({data}) => resolve(data.type); });
            retained.port.postMessage({type:"request", instance:retainedSession.instance, revision:retainedSession.state.revision,
                id:1, method:"secrets.set", args:["pending", "synthetic", {identityId:${JSON.stringify(workIdentity)}}],
                scoped:false, management:{id:${JSON.stringify(workIdentity)}, provider:"manual", pending:false}});
        })()`);
        await eventually(root, `navigator.locks.query().then(({pending}) => pending.some(lock =>
            lock.name === ${JSON.stringify(workIdentities)} && lock.mode === "shared"))`);

        // Native blocked deletion must reject visibly but retain the tombstone and Vault restart barrier until completion.
        await root.evaluate('window.removal = fixture.capture(fixture.profiles.remove("work")); true');
        assert.equal(await root.evaluate("retainedResult"), "closed");
        await eventually(root, `navigator.locks.query().then(({pending}) => pending.some(lock =>
            lock.name === ${JSON.stringify(workIdentities)} && lock.mode === "exclusive"))`);
        await root.evaluate("releaseIdentityStorage()");
        assert.match(await root.evaluate("removal"), /still pending/);
        assert.equal(await root.evaluate(`navigator.locks.query().then(({held}) =>
            ${JSON.stringify([workVault, workIdentities])}.every(name => held.some(lock => lock.name === name && lock.mode === "exclusive")))`), true);
        assert.equal(await root.evaluate('workHandshake("/apps/demo", "work")'), "hello-error");
        assert.deepEqual(await root.evaluate("fixture.profiles.listPendingRemovals()"), ["work"]);
        assert.match(await root.evaluate(`(async () => {
            const {default:Identities} = await import("/resources/xshell/services/identities/identities.js");
            const {replaceIdentityStorage} = await import("/resources/xshell/services/identities/replacement.js");
            const retired = new Identities({config:fixture.config, services:{has:() => true, resolve:() => ({current:{id:"work"}})}});
            try { return await fixture.capture(replaceIdentityStorage(retired, [])); }
            finally { retired.dispose(); }
        })()`), /removal is in progress/);
        assert.equal(await root.evaluate('fixture.profiles.get("work")'), null);
        assert.match(await root.evaluate('fixture.capture(fixture.profiles.create({id:"work",label:"Another"}))'), /cannot be reused/);
        assert.match(await root.evaluate('fixture.capture(fixture.profiles.select("work"))'), /removal/);
        await root.evaluate('localStorage.setItem(fixture.lastKey, "work")');
        const late = await tab(mount + "&tab=deleting&session-selection=work");
        assert.equal(await late.evaluate("fixture.activeAtBootstrap"), "default");
        await blocker.evaluate("blocker.close()");
        await eventually(root, "fixture.profiles.listPendingRemovals().then(ids => !ids.length)");
        assert.equal(await root.evaluate('workHandshake("/apps/demo", "work")'), "hello-error");
        const names = await root.evaluate(databaseNames);
        for (const name of owned) assert.ok(!names.includes(name), name);
        for (const name of preserved) assert.ok(names.includes(name), name);
        assert.equal(await otherWork.evaluate('fixture.preferences.get("theme")'), "other application");
        assert.equal(await otherWork.evaluate('fixture.identities.list().then(items => items[0].label)'), "Other application Identity");
        assert.equal(await root.evaluate(`fixture.identities.has(${JSON.stringify(defaultIdentity)})`), true);
        assert.equal(await otherWork.evaluate("fixture.vault.ready()"), "unlocked");
        assert.equal(await root.evaluate('caches.match("/app.zip").then(response => response.text())'), "package");
        assert.equal(await root.evaluate('fixture.readSecret("default-identity", "token")'), "default secret");
        const replacement = await root.evaluate('fixture.profiles.create({id:"work",label:"Another"})');
        assert.equal(replacement.id, "work");
        const fresh = await tab(mount + "&session-selection=work");
        assert.equal(await fresh.evaluate("fixture.vault.ready()"), "uninitialized");
        assert.deepEqual(await fresh.evaluate("fixture.identities.list()"), []);
        assert.equal(await fresh.evaluate(`fixture.identities.has(${JSON.stringify(workIdentity)})`), false);
        await fresh.evaluate(`fixture.vault.initialize(${JSON.stringify(workPassword)})`);
        assert.equal(await root.evaluate(`(async () => {
            // Replaying on the retained port or with the former worker instance cannot reach the replacement.
            const oldRequest = {type:"request", instance:retainedSession.instance, id:2, method:"lock", args:[]};
            retained.port.postMessage(oldRequest);
            const {port} = new SharedWorker(lateVaultUrl(), {type:"module", name:${JSON.stringify(workVault)}, extendedLifetime:true});
            return new Promise(resolve => {
                port.onmessage = ({data}) => { port.close(); resolve(data.error?.code); };
                port.postMessage({type:"hello", version:fixture.VERSION, url:lateVaultUrl(), basePath:"/apps/demo", profileId:"work"});
            });
            function lateVaultUrl() { return new URL("/resources/xshell/services/vault/worker.js", location.href).href; }
        })()`), "vault-context-invalid");
        assert.equal(await fresh.evaluate("fixture.vault.ready()"), "unlocked");
    });
});

test("Chromium replaces Identity storage only in the admitted Profile and excludes concurrent removal", chromiumOnly, async () => {
    await withFixture(async ({root, open, tab, close}) => {
        const mount = "?mount=/identity-profile";
        await open(root, mount);
        await root.evaluate('fixture.profiles.create({id:"work", label:"Work"})');
        const target = await tab(mount + "&session-selection=work"), name = "/identity-profile:xshell-identities@work";
        assert.equal(await target.evaluate("fixture.activeAtBootstrap"), "work");
        const first = await target.evaluate('fixture.identities.create({name:"original", label:"Original"}).then(owner => owner.getInfo())');
        assert.equal(await root.evaluate(`fixture.identities.has("${first.id}")`), false);
        await root.evaluate(`(async () => {
            const entered = Promise.withResolvers(), held = Promise.withResolvers();
            window.releaseReplacement = held.resolve;
            void navigator.locks.request(${JSON.stringify(name)}, async () => { entered.resolve(); await held.promise; });
            await entered.promise;
        })()`);
        try {
            await target.evaluate(`(async () => {
                const {replaceIdentityStorage} = await import("/resources/xshell/services/identities/replacement.js");
                window.replacement = replaceIdentityStorage(fixture.identities, [${JSON.stringify({...first, label:"Replacement"})}]);
            })()`);
            await eventually(root, `navigator.locks.query().then(({pending}) => pending.some(lock =>
                lock.name === ${JSON.stringify(name)} && lock.mode === "exclusive"))`);
            assert.match(await root.evaluate('fixture.capture(fixture.profiles.remove("work"))'), /Profile is in use/u);
            assert.deepEqual(await root.evaluate("fixture.profiles.listPendingRemovals()"), []);
        } finally { await root.evaluate("releaseReplacement()"); }
        await target.evaluate("replacement");
        assert.equal(await target.evaluate('fixture.identities.list().then(() => "active", error => error.code)'), "identity-context-invalid");
        await close(target);
        const current = await tab(mount + "&session-selection=work");
        assert.deepEqual(await current.evaluate("fixture.identities.list()"), [{...first, label:"Replacement"}]);
        await close(current);
        await eventually(root, 'navigator.locks.query().then(({held}) => !held.some(lock => lock.name === fixture.storageNames.profileLifecycleName(fixture.config.app.basePath, "work")))');
        await root.evaluate('fixture.profiles.remove("work")');
        assert.equal(await root.evaluate(`indexedDB.databases().then(dbs => dbs.some(db => db.name === ${JSON.stringify(name)}))`), false);
    });
});

test("Chromium distinguishes bad selection, registry failure, and interrupted cleanup", chromiumOnly, async () => {
    await withFixture(async ({root, open, tab}) => {
        await open(root);
        await root.evaluate('localStorage.removeItem(fixture.lastKey); localStorage.setItem(fixture.key, "work")');
        for (const candidate of ["Missing Profile", "missing"]) {
            const fresh = await tab("?session-selection=" + encodeURIComponent(candidate));
            assert.equal(await fresh.evaluate("fixture.activeAtBootstrap"), "default");
            assert.equal(await fresh.evaluate("sessionStorage.getItem(fixture.key)"), "default");
            assert.deepEqual(await fresh.evaluate("fixture.obsoleteReads"), []);
        }
        // Ignore the obsolete selection even when it points at a usable profile.
        await root.evaluate('fixture.profiles.create({id:"work",label:"Work"})');
        const obsolete = await tab("?local-storage-error");
        assert.equal(await obsolete.evaluate("fixture.activeAtBootstrap"), "default");
        assert.deepEqual(await obsolete.evaluate("fixture.obsoleteReads"), []);
        assert.equal(await root.evaluate("localStorage.getItem(fixture.key)"), "work");

        // Leave the tab selection untouched when a newer registry version prevents opening it.
        await root.evaluate(`(async () => {
            const database = await fixture.request(indexedDB.open("/version:xshell-profiles", 4));
            database.close();
        })()`);
        const incompatible = await tab("?mount=/version&session-selection=work");
        assert.match(await incompatible.evaluate("fixture.startupError"), /Profiles registry.*IndexedDB/);
        assert.equal(await incompatible.evaluate("sessionStorage.getItem(fixture.key)"), "work");
        const corrupt = await tab("?mount=/corrupt");
        await corrupt.evaluate(`(async () => {
            const database = await fixture.request(indexedDB.open("/corrupt:xshell-profiles"));
            const transaction = database.transaction("profiles", "readwrite");
            transaction.objectStore("profiles").put({id:"work", label:null, description:""});
            await new Promise(resolve => { transaction.oncomplete = resolve; });
            database.close();
            localStorage.setItem(fixture.lastKey, "work");
        })()`);
        const invalid = await tab("?mount=/corrupt&case=invalid");
        assert.match(await invalid.evaluate("fixture.startupError"), /invalid record/);
        assert.equal(await invalid.evaluate("localStorage.getItem(fixture.lastKey)"), "work");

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
        await root.evaluate('fixture.profiles.create({id:"retry",label:"Retry"})');
        assert.match(await root.evaluate(`(async () => {
            const Channel = window.BroadcastChannel;
            window.BroadcastChannel = undefined;
            try { return await fixture.capture(fixture.profiles.remove("retry")); }
            finally { window.BroadcastChannel = Channel; }
        })()`), /requires Web Locks and BroadcastChannel/);
        assert.notEqual(await root.evaluate('fixture.profiles.get("retry")'), null);
        assert.match(await root.evaluate(`(async () => {
            await fixture.seedHistoricalLog("xshell-uninstalled@retry", "survives a deletion error");
            const native = indexedDB.deleteDatabase;
            indexedDB.deleteDatabase = function (name) {
                if (name === "xshell-uninstalled@retry") throw new Error("fixture deletion error");
                return native.call(this, name);
            };
            try { return await fixture.capture(fixture.profiles.remove("retry")); }
            finally { indexedDB.deleteDatabase = native; }
        })()`), /incomplete/);
        assert.deepEqual(await root.evaluate("fixture.profiles.listPendingRemovals()"), ["retry"]);
        assert.match(await root.evaluate('fixture.capture(fixture.profiles.create({id:"retry",label:"Unsafe"}))'), /cannot be reused/);
        const recovery = await tab("?case=recovery");
        assert.deepEqual(await recovery.evaluate("fixture.profiles.listPendingRemovals()"), ["retry"]);
        await recovery.evaluate('fixture.profiles.remove("retry")');
        assert.deepEqual(await recovery.evaluate("fixture.profiles.listPendingRemovals()"), []);
    });
});

test("Chromium retries Profile removal when catalog verification fails or finds a late database", chromiumOnly, async () => {
    await withFixture(async ({root, open}) => {
        await open(root);
        const result = await root.evaluate(`(async () => {
            const {profiles, capture, seedHistoricalLog} = fixture;
            const native = indexedDB.databases;
            const owned = "xshell-uninstalled@retry", late = "xshell-late@retry", unrelated = "unrelated@retry";
            const names = async () => (await native.call(indexedDB)).map(({name}) => name).sort();
            await profiles.create({id:"retry", label:"Retry"});
            await seedHistoricalLog(owned, "owned");
            await seedHistoricalLog(unrelated, "unrelated");
            const results = [];
            try {
                indexedDB.databases = undefined;
                results.push(await profiles.estimateStorage("retry"), await capture(profiles.remove("retry")),
                    await profiles.listPendingRemovals(), await names(), await capture(profiles.create({id:"retry", label:"Unsafe"})));

                let enumerations = 0;
                indexedDB.databases = async () => {
                    if (++enumerations === 2) throw new DOMException("fixture enumeration denied", "SecurityError");
                    return native.call(indexedDB);
                };
                results.push(await capture(profiles.remove("retry")), await profiles.listPendingRemovals(), await names());

                enumerations = 0;
                indexedDB.databases = async () => {
                    if (++enumerations === 2) await seedHistoricalLog(late, "late");
                    return native.call(indexedDB);
                };
                results.push(await capture(profiles.remove("retry")), await profiles.listPendingRemovals(), await names());
            } finally { indexedDB.databases = native; }
            await profiles.remove("retry");
            results.push(await profiles.listPendingRemovals(), await names());
            return results;
        })()`);
        const shared = ["unrelated@retry", "xshell-profiles"];
        assert.deepEqual(result[0], {bytes:null, complete:false});
        assert.match(result[1], /could not enumerate/i);
        assert.deepEqual(result.slice(2, 4), [["retry"], [...shared, "xshell-uninstalled@retry"]]);
        assert.match(result[4], /cannot be reused/);
        assert.match(result[5], /could not enumerate/i);
        assert.deepEqual(result.slice(6, 8), [["retry"], shared]);
        assert.match(result[8], /cleanup was incomplete/i);
        assert.deepEqual(result.slice(9), [["retry"], ["unrelated@retry", "xshell-late@retry", "xshell-profiles"], [], shared]);
    });
});

test("Chromium keeps Profile removal pending while an IndexedDB transaction drains", chromiumOnly, async () => {
    await withFixture(async ({root, open, tab}) => {
        await open(root, "?mount=/drain");
        const writer = await tab("?mount=/drain-other");
        const name = "/drain:xshell-uninstalled@work";
        await root.evaluate('fixture.profiles.create({id:"work", label:"Original"})');
        await writer.evaluate(`(async () => {
            const name = ${JSON.stringify(name)};
            await fixture.seedHistoricalLog(name, "original data");
            window.blocker = await fixture.request(indexedDB.open(name));
            const db = await fixture.request(indexedDB.open(name));
            const transaction = db.transaction("logs", "readwrite");
            const store = transaction.objectStore("logs");
            const drain = window.drain = {closing:false, release:false, complete:false};
            db.onversionchange = () => { db.close(); drain.closing = true; };
            window.drained = new Promise((resolve, reject) => {
                transaction.oncomplete = () => { drain.complete = true; resolve(); };
                transaction.onabort = () => reject(transaction.error);
            });
            // Chain real requests so the transaction stays active after close() asks it to drain.
            const keepAlive = () => {
                store.get(1).onsuccess = () => {
                    if (!drain.release) keepAlive();
                    else store.delete(1);
                };
            };
            keepAlive();
        })()`);

        assert.match(await root.evaluate('fixture.capture(fixture.profiles.remove("work"))'), /still pending/);
        await writer.evaluate("blocker.close()");
        assert.deepEqual(await writer.evaluate("drain"), {closing:true, release:false, complete:false});
        assert.deepEqual(await root.evaluate("fixture.profiles.listPendingRemovals()"), ["work"]);
        assert.match(await root.evaluate('fixture.capture(fixture.profiles.create({id:"work", label:"Too soon"}))'), /cannot be reused/);
        assert.match(await root.evaluate('fixture.capture(fixture.profiles.remove("work"))'), /removal is in progress/);

        await writer.evaluate("drain.release = true; drained");
        await eventually(root, "fixture.profiles.listPendingRemovals().then(ids => !ids.length)");
        assert.deepEqual((await root.evaluate(databaseNames)).sort(), ["/drain-other:xshell-profiles", "/drain:xshell-profiles"]);
        await root.evaluate('fixture.profiles.create({id:"work", label:"Replacement"})');
        assert.deepEqual(await root.evaluate('fixture.profiles.estimateStorage("work")'), {bytes:0, complete:true});
    });
});

test("Chromium retries a blocked Profile removal after the removing tab closes", chromiumOnly, async () => {
    await withFixture(async ({root, open, tab, close}) => {
        await open(root);
        const remover = await tab("?remover");
        await root.evaluate(`(async () => {
            await fixture.profiles.create({id:"work", label:"Original"});
            await fixture.seedHistoricalLog("xshell-uninstalled@work", "original data");
            window.blocker = await fixture.request(indexedDB.open("xshell-uninstalled@work"));
        })()`);
        assert.match(await remover.evaluate('fixture.capture(fixture.profiles.remove("work"))'), /still pending/);
        await close(remover);
        await eventually(root, 'navigator.locks.query().then(({held}) => !held.some(lock => lock.name === fixture.storageNames.profileLifecycleName("", "work")))');
        assert.deepEqual(await root.evaluate("fixture.profiles.listPendingRemovals()"), ["work"]);
        assert.match(await root.evaluate('fixture.capture(fixture.profiles.create({id:"work", label:"Too soon"}))'), /cannot be reused/);
        await root.evaluate('blocker.close(); fixture.profiles.remove("work")');
        assert.deepEqual(await root.evaluate("fixture.profiles.listPendingRemovals()"), []);
        assert.deepEqual(await root.evaluate(databaseNames), ["xshell-profiles"]);
        await root.evaluate('fixture.profiles.create({id:"work", label:"Replacement"})');
        assert.deepEqual(await root.evaluate('fixture.profiles.estimateStorage("work")'), {bytes:0, complete:true});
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
        assert.equal(await current.evaluate('fixture.readSecret("legacy-identity", "legacy-token")'), "legacy value");
        assert.equal(await eventually(current, 'fixture.reader.query().then(({items}) => items[0]?.args[0])'), "original log");
        assert.deepEqual(await current.evaluate("indexedDB.databases().then(dbs => dbs.map(db => db.name).sort())"),
            ["xshell-identities", "xshell-logs", "xshell-preferences", "xshell-profiles", "xshell-vault"]);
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
        assert.equal(Object.hasOwn(defaultProfile, "icon"), false);
        assert.equal(Object.hasOwn(defaultProfile, "color"), false);
        assert.equal(defaultProfile.createdAt, null);
        assert.equal(defaultProfile.modifiedAt, null);
        assert.ok(Date.parse(defaultProfile.lastUsedAt));
        assert.deepEqual(await upgraded.evaluate('fixture.profiles.get("old")'),
            {id:"old", label:"Old", description:"Saved profile", createdAt:null, modifiedAt:null, lastUsedAt:null});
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
        assert.equal(created.lastUsedAt, null);
        const edited = await upgraded.evaluate('fixture.profiles.update("work", {description:"Edited"})');
        assert.equal(edited.createdAt, created.createdAt);
        assert.equal(edited.lastUsedAt, null);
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

test("Chromium applies live Profile colors across tabs and initializes a switched Profile's color", chromiumOnly, async () => {
    await withFixture(async ({root, open, tab}) => {
        await open(root, "?theme");
        const sibling = await tab("?theme&tab=sibling");
        const color = 'document.documentElement.style.getPropertyValue("--x-profile-color")';
        const startedAt = await root.evaluate("performance.timeOrigin");
        assert.equal(await root.evaluate(color), "");

        // The real registry and BroadcastChannel notify both tabs using Default.
        await root.evaluate('fixture.profiles.update("default", {color:"#DC2626"})');
        await eventually(root, color + ' === "#dc2626"');
        await eventually(sibling, color + ' === "#dc2626"');

        // System mode recomputes the custom variants when the browser scheme changes.
        const systemScheme = value => root.send("Emulation.setEmulatedMedia", {features:[{name:"prefers-color-scheme", value}]});
        const renderedAccent = 'getComputedStyle(document.documentElement).accentColor';
        await systemScheme("light");
        const lightAccent = await root.evaluate(renderedAccent);
        await systemScheme("dark");
        await eventually(root, renderedAccent + " !== " + JSON.stringify(lightAccent));
        assert.equal(await root.evaluate("fixture.theme.mode"), "system");
        assert.equal(await root.evaluate(color), "#dc2626");
        await sibling.evaluate('fixture.profiles.create({id:"work", label:"Work", color:"#000080"})');
        await root.evaluate('fixture.profiles.update("work", {color:"#16a34a"})');
        assert.equal(await root.evaluate(color), "#dc2626");

        await sibling.evaluate('fixture.profiles.update("default", {color:""})');
        await eventually(root, color + ' === ""');
        await eventually(sibling, color + ' === ""');
        assert.equal(await root.evaluate("performance.timeOrigin"), startedAt);

        await root.evaluate('void fixture.profiles.select("work")');
        await eventually(root, 'window.fixture?.ready && fixture.activeAtBootstrap === "work"');
        assert.equal(await root.evaluate(color), "#16a34a");
        assert.equal(await sibling.evaluate(color), "");
    });
});

test("Chromium persists optional profile icons and colors without changing registry version or active storage", chromiumOnly, async () => {
    await withFixture(async ({root, open, tab}) => {
        await open(root);
        const sibling = await tab("?tab=sibling");
        const readDefault = 'fixture.profiles.current';
        assert.deepEqual(await sibling.evaluate('[fixture.profiles.current.icon, fixture.profiles.current.color]'), [null, null]);

        // An older version-2 record remains usable. A normal edit drops its historical CSS color.
        await root.evaluate(`(async () => {
            const database = await fixture.request(indexedDB.open("xshell-profiles"));
            const transaction = database.transaction("profiles", "readwrite");
            transaction.objectStore("profiles").put({...fixture.profiles.current, icon:"x-profile", color:"var(--x-color-primary)", revision:7});
            await new Promise(resolve => { transaction.oncomplete = resolve; });
            database.close();
        })()`);
        const legacy = await root.evaluate('fixture.profiles.get("default")');
        assert.equal(legacy.icon, "x-profile");
        assert.equal(Object.hasOwn(legacy, "color"), false);
        assert.equal(Object.hasOwn(legacy, "revision"), false);
        const original = await root.evaluate('fixture.profiles.update("default", {description:"Initial profile"})');
        assert.equal(Object.hasOwn(original, "color"), false);
        assert.deepEqual(await root.evaluate(`(async () => {
            const database = await fixture.request(indexedDB.open("xshell-profiles"));
            const record = await fixture.request(database.transaction("profiles").objectStore("profiles").get("default"));
            database.close();
            return [Object.hasOwn(record, "color"), record.revision];
        })()`), [false, 7]);
        await root.evaluate('fixture.preferences.set("theme", "dark")');
        const saved = await root.evaluate('fixture.profiles.update("default", {icon:" x-settings ", color:"#AB12CD"})');
        assert.equal(saved.icon, "x-settings");
        assert.equal(saved.color, "#ab12cd");
        assert.equal(saved.id, original.id);
        assert.equal(saved.createdAt, original.createdAt);
        assert.equal(saved.lastUsedAt, original.lastUsedAt);
        assert.ok(Date.parse(saved.modifiedAt) >= Date.parse(original.modifiedAt));
        assert.deepEqual(await root.evaluate(readDefault), saved);
        await eventually(sibling, 'fixture.profiles.current.icon === "x-settings" && fixture.profiles.current.color === "#ab12cd"');
        assert.equal(await root.evaluate('fixture.preferences.get("theme")'), "dark");

        assert.deepEqual(await root.evaluate(`(async () => {
            const errors = [];
            for (const icon of [null, 42, {}, [], undefined]) {
                errors.push(await fixture.capture(fixture.profiles.create({id:"invalid", label:"Invalid", icon})));
                errors.push(await fixture.capture(fixture.profiles.update("default", {icon})));
            }
            return errors;
        })()`), Array(10).fill("Profile icon must be text."));
        const invalidColors = [null, 42, {}, [], "red", "#fff", "#000000ff", " #2563eb", "#2563eb\n", "var(--x-color-primary)", "url(x)", "#2563eb;color:red"];
        assert.deepEqual(await root.evaluate(`(async () => {
            const errors = [];
            for (const color of [...${JSON.stringify(invalidColors)}, undefined]) {
                errors.push(await fixture.capture(fixture.profiles.create({id:"invalid", label:"Invalid", color})));
                errors.push(await fixture.capture(fixture.profiles.update("default", {color})));
            }
            return errors;
        })()`), Array(2 * (invalidColors.length + 1)).fill("Profile color must be a six-digit hexadecimal color or blank."));
        assert.deepEqual(await root.evaluate(readDefault), saved);
        const work = await root.evaluate('fixture.profiles.create({id:"work", label:"Work", icon:"missing-module-icon", color:"#2563EB"})');
        assert.equal(work.icon, "missing-module-icon");
        assert.equal(work.color, "#2563eb");
        const blank = await root.evaluate('fixture.profiles.create({id:"blank", label:"Blank", icon:"   ", color:"   "})');
        const plain = await root.evaluate('fixture.profiles.create({id:"plain", label:"Plain"})');
        assert.ok([blank, plain].every(profile => !Object.hasOwn(profile, "icon") && !Object.hasOwn(profile, "color")));
        assert.deepEqual(await root.evaluate('fixture.profiles.update("default", {label:"Personal"}).then(p => [p.icon, p.color])'), ["x-settings", "#ab12cd"]);

        // Reload Default and select a profile even though its icon's module is unavailable.
        const timeOrigin = await root.evaluate("performance.timeOrigin");
        await root.send("Page.reload");
        await eventually(root, 'performance.timeOrigin !== ' + timeOrigin + ' && window.fixture?.ready && fixture.profiles.current.color === "#ab12cd"');
        await root.evaluate('void fixture.profiles.select("work")');
        await eventually(root, 'window.fixture?.ready && fixture.activeAtBootstrap === "work"');
        const active = await root.evaluate(readDefault);
        assert.deepEqual({...active, lastUsedAt:null}, work);
        assert.deepEqual(await root.evaluate('fixture.profiles.get("work")'), active);
        assert.deepEqual(await root.evaluate('fixture.profiles.list().then(records => records.find(record => record.id === "work"))'), active);

        const cleared = await root.evaluate('fixture.profiles.update("work", {icon:" \t ", color:" \t "})');
        assert.equal(Object.hasOwn(cleared, "icon"), false);
        assert.equal(Object.hasOwn(cleared, "color"), false);
        assert.deepEqual(await root.evaluate(readDefault), cleared);
        assert.deepEqual(await root.evaluate(`(async () => {
            const database = await fixture.request(indexedDB.open("xshell-profiles"));
            const records = await fixture.request(database.transaction("profiles").objectStore("profiles").getAll());
            database.close();
            return [database.version, records.map(record => [record.id, ...["icon", "color", "revision"].map(key => Object.hasOwn(record, key))])];
        })()`), [3, [["blank", false, false, false], ["default", true, true, true], ["plain", false, false, false], ["work", false, false, false]]]);
    });
});

async function mountProfilePages() {
    // Wire the actual Page renderer, Components, and icon pipeline to the existing Profiles fixture.
    const load = path => import("/resources/" + path);
    const [
        {createPageClassFromJsDefinition}, {createComponentClassFromJsDefinition}, {default:renderer}, {default:proxy},
        {default:Events}, {default:Loader}, {default:Resolver}, {default:Menus}, {default:CoreUi}
    ] = await Promise.all([
        "xshell/loaders/page-js.js", "xshell/loaders/component-js.js", "xshell/render-engines/x-client.js", "xshell/state-engines/proxy.js",
        "xshell/services/events.js", "xshell/services/loader.js", "xshell/services/resolver.js", "xshell/services/menus.js", "x/module.js"
    ].map(load));
    const assets = "/resources/x";
    const defaults = {renderEngine:"x-client", stateEngine:"proxy"};
    const config = {
        app:{...fixture.config.app, baseUrl:location.origin + "/"}, modules:{x:{defaults:{page:defaults, component:defaults}}},
        xshell:{...fixture.config.xshell, resolver:{icon:{"x-{name}":{src:assets + "/icons/x-{name}.svg", loader:"icon-svg", cache:true}}}}
    };
    const {bus, profiles} = fixture;
    const navigation = {buildUrlAbsolute:({href}) => "/" + href, navigate:options => { fixture.navigated = options.href; }};
    const services = {config, bus, profiles, resolver:{resolve:key => ({url:key.slice("esm:".length)})},
        logger:console, timer:window, navigation, modules:{}, preferences:fixture.preferences, dialog:{confirm:async options => fixture.confirmProfileAction ? fixture.confirmProfileAction(options) : "yes",
            message:async options => { fixture.switchError = options.message; }},
        tasks:{list:() => []}, areas:{getCurrentArea:() => null, getAreas:() => [], getModuleId:() => "x"}};
    const icons = new Loader({bus, resolver:new Resolver({config}), services}, {appBasePath:"", xshellAssetsPath:"/resources/xshell"});
    services.loader = {async load(resource) {
        if (resource === "state-engine:proxy") return proxy;
        if (resource === "render-engine:x-client") return renderer;
        if (resource === "query:x.icons") return {contract:{}, async execute() { return []; }};
        if (typeof resource !== "string" || resource.startsWith("schema:")) return {};
        return icons.load(resource);
    }};
    services.services = {has:name => Object.hasOwn(services, name), resolve:name => services[name], beginScope({context}) {
        const events = new Events({scopeContext:context});
        return {has:name => Object.hasOwn(services, name), resolve:name => name === "events" ? events : services[name],
            async dispose() { events.dispose(); }};
    }};
    const context = (name, file) => ({
        resourceName:name, resourcePath:assets + file, resourceDefinition:{moduleId:"x", modulePath:assets}, appBasePath:"", services
    });
    for (const name of ["x-icon", "x-datafield", "x-form", "x-button", "x-listview", "x-listview-item", "x-anchor", "x-contextmenu", "x-menuitem", "x-app-menu"]) {
        const file = "/components/" + name + ".js";
        const {default:definition} = await load("x" + file);
        await createComponentClassFromJsDefinition(assets + file, context(name, file), {...definition, meta:{id:name}});
    }

    // Use real Page instances, with a small host for command forwarding and closure instead of a layout.
    const classes = new Map();
    fixture.mountPage = async (name, id = "") => {
        const file = (name === "workspace" ? "/pages/" : "/pages/preferences/") + name + ".js";
        const src = assets + file + (name === "workspace" ? "?menu-name=preferences&item=profiles" : id ? "?profile-id=" + id : "");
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
    const datafield = label => document.querySelector('#profiles-detail x-datafield[label="' + label + '"]');
    fixture.field = label => datafield(label)?.shadowRoot?.querySelector("input");
    fixture.colorRadio = value => Array.from(datafield("Color")?.shadowRoot?.querySelectorAll('input[type="radio"]') ?? [])
        .find(input => value === undefined ? input.checked : input.value === value);
    fixture.setField = (label, value) => {
        const field = datafield(label);
        field.value = value;
        field.dispatchEvent(new Event("input", {bubbles:true}));
        field.dispatchEvent(new Event("change", {bubbles:true}));
    };
    fixture.fill = (label, value) => {
        const input = fixture.field(label);
        input.value = value;
        for (const type of ["input", "change"]) input.dispatchEvent(new Event(type, {bubbles:true}));
    };
    fixture.save = () => document.querySelector('#profiles-detail x-button[command="submit"]').shadowRoot.querySelector("button").click();
    fixture.row = id => document.querySelector('#profiles x-listview-item[label="' + id + '"]');

    // Exercise the real source registration, projections and Workspace presenter.
    services.menus = new Menus({config, bus, areas:services.areas}, {definitions:{
        global:{scope:"global", items:[
            {id:"home", label:"Home", href:"page:x:/pages/global.js", icon:"x-settings"},
            {id:"profile", label:"Profile", icon:"x-profile", class:"top right", children:[
                {source:"profiles", order:-10},
                {label:"Manage preferences", href:"page:x:/pages/workspace.js?menu-name=preferences", icon:"x-settings", open:"stack"},
                {label:"Diagnostics console", href:"page:x:/pages/logs.js"},
                {label:"About", href:"page:x:/pages/about.js"}
            ]}
        ]},
        preferences:{scope:"global", items:[
            {source:"profiles", order:-10},
            {id:"profiles", label:"Manage profiles", href:assets + "/pages/preferences/profiles.js"}
        ]}
    }});
    fixture.profileItem = (id, preferences = false) => (preferences ? document.querySelector("#workspace") : fixture.menu.shadowRoot)
        ?.querySelector('x-menuitem[command="x:select-profile:' + id + '"]');
    fixture.profileControl = (id, preferences) => fixture.profileItem(id, preferences)?.shadowRoot?.querySelector("x-button")?.shadowRoot;
    fixture.mountMenu = async () => {
        const coreUi = new CoreUi({...services, events:new Events()});
        await coreUi.start();
        services.menus.init();
        Object.assign(document.body.style, {height:"95vh"});
        const element = document.createElement("x-app-menu");
        element.style.setProperty("--x-layout-main-drawer-width", "14em");
        document.body.append(element);
        fixture.menu = element;
    };
    fixture.item = label => fixture.menu.shadowRoot?.querySelector('x-menuitem[label="' + label + '"]');
    fixture.trigger = label => fixture.item(label)?.shadowRoot?.querySelector("x-anchor")?.shadowRoot?.querySelector("a");
}

test("Chromium edits profile icons and optional colors in Preferences and refreshes rows across tabs", chromiumOnly, async () => {
    await withFixture(async ({root, open, tab}) => {
        await open(root);
        const sibling = await tab("?tab=sibling");
        await root.send("Page.bringToFront");
        await root.evaluate(`(${mountProfilePages})()`);
        await root.evaluate('fixture.mountPage("profiles")');
        await eventually(root, 'fixture.row("default")?.icon === "x-profile"');

        // Create with an optional Icon field and verify the resulting row.
        await root.evaluate('fixture.mountPage("profiles-detail")');
        await eventually(root, 'fixture.field("Icon")?.placeholder === "x-profile" && fixture.field("Label")?.required && fixture.field("ID") && fixture.colorRadio("#2563eb")');
        assert.equal(await root.evaluate('fixture.field("Icon").required'), false);
        assert.equal(await root.evaluate('fixture.colorRadio("#2563eb").disabled'), false);
        assert.equal(await root.evaluate('Boolean(fixture.colorRadio())'), false);
        await root.evaluate('fixture.fill("ID", "work"); fixture.fill("Label", "Work"); fixture.setField("Icon", "x-settings");');
        await root.evaluate("fixture.save()");
        await eventually(root, '!document.querySelector("#profiles-detail") && fixture.row("work")?.icon === "x-settings"');
        assert.equal(await root.evaluate('fixture.profiles.get("work").then(p => p.icon)'), "x-settings");
        assert.equal(await root.evaluate('fixture.profiles.get("work").then(p => Object.hasOwn(p, "color"))'), false);

        // Change the icon and color, then clear only the icon after another tab changes the record.
        await root.evaluate('fixture.mountPage("profiles-detail", "work")');
        await eventually(root, 'fixture.field("Icon")?.value === "x-settings" && fixture.field("ID")?.disabled');
        await eventually(root, 'fixture.colorRadio("#2563eb")');
        await root.evaluate('fixture.setField("Icon", "x-check"); fixture.colorRadio("#2563eb").click();');
        await eventually(root, 'fixture.colorRadio()?.value === "#2563eb"');
        await root.evaluate("fixture.save()");
        await eventually(root, '!document.querySelector("#profiles-detail") && fixture.row("work")?.icon === "x-check"');
        assert.equal(await root.evaluate('fixture.profiles.get("work").then(p => p.color)'), "#2563eb");
        await sibling.evaluate('fixture.profiles.update("work", {icon:"x-settings"})');
        await eventually(root, 'fixture.row("work")?.icon === "x-settings"');
        await sibling.evaluate('fixture.profiles.update("work", {icon:"x-nonexistent-profile-icon", color:"#003366"})');
        await eventually(root, 'fixture.row("work")?.icon === "x-profile"');
        await root.evaluate('fixture.mountPage("profiles-detail", "work")');
        await eventually(root, 'fixture.field("Icon")?.value === "x-nonexistent-profile-icon" && fixture.colorRadio()?.value === "#003366"');
        assert.equal(await root.evaluate('fixture.colorRadio().labels[0].textContent.trim()'), "Saved color (#003366)");
        const clearIcon = 'fixture.field("Icon").getRootNode().querySelector("[data-clear]")';
        await eventually(root, clearIcon);
        await root.evaluate(`${clearIcon}.click()`);
        await eventually(root, 'fixture.field("Icon").value === "" && fixture.colorRadio()?.value === "#003366"');
        await root.evaluate('fixture.save();');
        await eventually(root, '!document.querySelector("#profiles-detail")');
        assert.equal(await root.evaluate('fixture.profiles.get("work").then(p => Object.hasOwn(p, "icon"))'), false);
        assert.equal(await root.evaluate('fixture.profiles.get("work").then(p => p.color)'), "#003366");
        await eventually(root, 'fixture.row("work")?.icon === "x-profile"');

        // Clear the Profile color through the editor and persist the default identity.
        await root.evaluate('fixture.mountPage("profiles-detail", "work")');
        const clearColor = `document.querySelector('#profiles-detail x-button[label="Use default blue"]')`;
        await eventually(root, clearColor);
        await root.evaluate(clearColor + '.click()');
        await eventually(root, '!fixture.colorRadio() && !(' + clearColor + ')');
        await root.evaluate('fixture.save()');
        await eventually(root, 'fixture.profiles.get("work").then(profile => !Object.hasOwn(profile, "color"))');
    });
});

test("Chromium switches profiles through the bottom-left menu and preserves Preferences navigation and dismissal", chromiumOnly, async () => {
    await withFixture(async ({root, open, tab}) => {
        const mount = async () => {
            await root.evaluate(`(${mountProfilePages})()`);
            await root.evaluate("fixture.mountMenu()");
            await eventually(root, 'fixture.trigger("Default") || fixture.trigger("Work")');
        };
        await open(root);
        await mount();
        const trigger = 'fixture.trigger("Default")';
        const expanded = 'fixture.item("Default").shadowRoot.querySelector("x-anchor").hasAttribute("expanded")';
        await eventually(root, 'fixture.trigger("Default")?.title === "Active profile: Default"');
        assert.equal(await root.evaluate('fixture.item("Default").icon'), "x-profile");
        await root.evaluate(`${trigger}.click();`);
        await eventually(root, expanded);
        assert.ok(await root.evaluate('fixture.item("Manage preferences") && fixture.item("Diagnostics console") && fixture.item("About")'));
        await root.evaluate('fixture.mountPage("workspace")');
        await eventually(root, 'fixture.navigated.endsWith("/pages/preferences/profiles.js")');
        for (const inPreferences of [false, true]) {
            const description = `fixture.profileControl("default", ${inPreferences})?.querySelector(".label + .message")?.textContent`;
            await eventually(root, `${description} === "Active profile"`);
        }
        await eventually(root, 'fixture.profileItem("default", true)?.selected && fixture.profileControl("default", true)?.querySelector(".suffix")?.textContent === "✓"');
        const initialTime = await root.evaluate("performance.timeOrigin");
        await root.evaluate('fixture.profileControl("default", true).querySelector("button").click()');
        assert.equal(await root.evaluate("performance.timeOrigin"), initialTime);

        await root.evaluate('fixture.trigger("Manage preferences").click()');
        await eventually(root, `!${expanded} && fixture.navigated.includes("menu-name=preferences")`);
        await root.evaluate(`fixture.menu.expanded = true; ${trigger}.focus();`);
        await root.send("Input.dispatchKeyEvent", {type:"keyDown", key:"Enter", code:"Enter", windowsVirtualKeyCode:13});
        await root.send("Input.dispatchKeyEvent", {type:"keyUp", key:"Enter", code:"Enter", windowsVirtualKeyCode:13});
        await eventually(root, `${expanded} && !fixture.menu.shadowRoot.querySelector(".collapsed")`);
        await root.evaluate(`${trigger}.dispatchEvent(new KeyboardEvent("keydown", {key:"Escape", bubbles:true, composed:true}));`);
        await eventually(root, `!${expanded}`);
        assert.ok(await root.evaluate(`${trigger}.getRootNode().activeElement === ${trigger}`));
        await root.evaluate(`${trigger}.click();`);
        await eventually(root, expanded);
        await root.evaluate('document.body.dispatchEvent(new PointerEvent("pointerdown", {bubbles:true}))');
        await eventually(root, `!${expanded}`);

        // A shared inventory updates both presenters for local and cross-tab registry changes.
        await root.evaluate('fixture.profiles.create({id:"work", label:"Default", icon:"x-unavailable", color:"#003366"})');
        await eventually(root, 'fixture.profileItem("work")?.icon === "x-profile" && fixture.profileItem("work", true)?.label === "Default"');
        for (const inPreferences of [false, true]) {
            const icon = `fixture.profileControl("work", ${inPreferences})?.querySelector("[part=icon]")`;
            await eventually(root, `${icon}?.icon === "x-profile" && getComputedStyle(${icon}).backgroundColor === "rgba(0, 0, 0, 0)"`);
        }
        const sibling = await tab("?tab=sibling");
        await root.send("Page.bringToFront");
        await sibling.evaluate('fixture.profiles.update("work", {label:"Work", icon:"x-settings"})');
        await eventually(root, 'fixture.profileItem("work")?.label === "Work" && fixture.profileItem("work", true)?.icon === "x-settings"');
        await sibling.evaluate('fixture.profiles.create({id:"temporary", label:"Temporary"})');
        await eventually(root, 'fixture.profileItem("temporary") && fixture.profileItem("temporary", true)');
        await sibling.evaluate('fixture.profiles.remove("temporary")');
        await eventually(root, '!fixture.profileItem("temporary") && !fixture.profileItem("temporary", true)');
        const siblingTime = await sibling.evaluate("performance.timeOrigin");

        // Each presenter can request its own confirmation.
        await root.evaluate(`(() => {
            const confirmation = Promise.withResolvers();
            fixture.confirmProfileAction = () => { fixture.confirmations++; return confirmation.promise; };
            fixture.confirmations = 0;
            fixture.resolveConfirmation = confirmation.resolve;
            document.dispatchEvent(new CustomEvent("command", {detail:{command:"x:select-profile:work"}}));
            fixture.documentConfirmations = fixture.confirmations;
            fixture.profileControl("work").querySelector("button").click();
            fixture.profileControl("work", true).querySelector("button").click();
        })()`);
        assert.equal(await root.evaluate("fixture.documentConfirmations"), 0);
        assert.equal(await root.evaluate("fixture.confirmations"), 2);
        await root.evaluate('fixture.resolveConfirmation("no"); delete fixture.confirmProfileAction');
        await root.evaluate(`(() => {
            fixture.originalSelect = fixture.profiles.select;
            fixture.profiles.select = () => { throw new Error("Cannot persist selection."); };
            fixture.profileControl("work", true).querySelector("button").click();
        })()`);
        await eventually(root, 'fixture.switchError === "Cannot persist selection."');
        await root.evaluate('fixture.profiles.select = fixture.originalSelect; fixture.profileControl("work", true).querySelector("button").click()');
        await eventually(root, 'window.fixture?.ready && fixture.activeAtBootstrap === "work"');
        await mount();
        await eventually(root, 'fixture.trigger("Work")?.title === "Active profile: Work"');
        assert.equal(await root.evaluate('fixture.item("Work").icon'), "x-settings");
        assert.equal(await sibling.evaluate("performance.timeOrigin"), siblingTime);
        assert.equal(await sibling.evaluate("fixture.activeAtBootstrap"), "default");
    });
});

test("Chromium remembers independent tab profiles across reload, restores stale choices, and cleans exact module keys", chromiumOnly, async () => {
    await withFixture(async ({root, open, tab, close}) => {
        const mount = "?mount=/profiles";
        await open(root, mount);
        await root.evaluate(`Promise.all([
            fixture.profiles.create({id:"development", label:"Development"}),
            fixture.profiles.create({id:"production", label:"Production"})
        ])`);
        const reload = async (target, id, action) => {
            const previous = await target.evaluate("performance.timeOrigin");
            if (action) await target.evaluate(action);
            else await target.send("Page.reload");
            await eventually(target, `performance.timeOrigin !== ${previous} && window.fixture?.ready && fixture.activeAtBootstrap === "${id}"`);
        };

        // A failed tab write leaves the runtime and persisted selection unchanged.
        const initial = await root.evaluate("performance.timeOrigin");
        assert.match(await root.evaluate(`(async () => {
            const native = Storage.prototype.setItem;
            Storage.prototype.setItem = function (key, value) {
                if (this === sessionStorage) throw new DOMException("Test write failure", "QuotaExceededError");
                native.call(this, key, value);
            };
            try { return await fixture.capture(fixture.profiles.select("development")); }
            finally { Storage.prototype.setItem = native; }
        })()`), /Session Storage/);
        assert.equal(await root.evaluate("performance.timeOrigin"), initial);
        assert.equal(await root.evaluate("sessionStorage.getItem(fixture.key)"), "default");

        // Observe the switch before reload: it changes only this tab's persisted selection.
        const initialHint = await root.evaluate("localStorage.getItem(fixture.lastKey)");
        await root.evaluate(`(() => {
            const write = Storage.prototype.setItem;
            Storage.prototype.setItem = function(key, value) {
                if (this === localStorage) throw new Error("Switch must not write Local Storage");
                if (key === fixture.key && (fixture.profiles.current.id !== "default" ||
                    localStorage.getItem(fixture.lastKey) !== ${JSON.stringify(initialHint)})) throw new Error("Switch changed the active context");
                return write.call(this, key, value);
            };
        })()`);
        // Direct Service calls also serialize: a second destination cannot win while the first validates.
        await reload(root, "development", `(async () => {
            void fixture.profiles.select("development");
            if (await fixture.profiles.select("production") !== false) throw new Error("Overlapping select was not ignored");
        })()`);
        await root.send("Page.bringToFront");
        await eventually(root, 'localStorage.getItem(fixture.lastKey) === "development"');
        const production = await tab(mount + "&tab=production");
        assert.equal(await production.evaluate("fixture.activeAtBootstrap"), "development");
        await production.send("Page.bringToFront");
        await reload(production, "production", 'void fixture.profiles.select("production")');
        await eventually(production, 'localStorage.getItem(fixture.lastKey) === "production"');
        const independent = await tab(mount + "&tab=independent");
        assert.equal(await independent.evaluate("fixture.activeAtBootstrap"), "production");

        // A tab opened with an opener inherits an initial copy of Session Storage in Chromium.
        await root.send("Page.bringToFront");
        const opened = await root.send("Runtime.evaluate", {
            expression:`Boolean(window.open("/${mount}&tab=copied", "_blank"))`, userGesture:true, returnByValue:true
        });
        assert.equal(opened.result.value, true);
        let copiedTarget;
        for (let attempt = 0; attempt < 160 && !copiedTarget; attempt++) {
            const {targetInfos} = await root.browserCommand("Target.getTargets");
            copiedTarget = targetInfos.find(item => item.openerId === root.targetId && item.url.endsWith("&tab=copied"));
            if (!copiedTarget) await delay(50);
        }
        assert.ok(copiedTarget, "Chromium did not create an opener-linked tab");
        const copied = await root.attach(copiedTarget.targetId);
        await copied.send("Page.enable");
        await eventually(copied, 'window.fixture?.ready && fixture.activeAtBootstrap === "development"');
        await reload(root, "default", 'void fixture.profiles.select("default")');
        await reload(copied, "development");
        await reload(production, "production");
        await reload(independent, "production");
        await root.send("Page.bringToFront");
        await eventually(root, 'localStorage.getItem(fixture.lastKey) === "default"');
        assert.equal(await (await tab(mount + "&tab=new")).evaluate("fixture.activeAtBootstrap"), "default");

        // Native session storage keeps each mount's selection when navigating back to it.
        await open(production, "?mount=/elsewhere");
        assert.equal(await production.evaluate("fixture.activeAtBootstrap"), "default");
        await open(production, mount);
        assert.equal(await production.evaluate("fixture.activeAtBootstrap"), "production");
        await close(copied);
        await eventually(root, 'navigator.locks.query().then(({held}) => !held.some(lock => lock.name === fixture.storageNames.profileLifecycleName(fixture.config.app.basePath, "development")))');

        const owned = ["xshell:installed-modules:%2Fprofiles:shop@development", "xshell:installed-modules:%2Fprofiles:admin@development"];
        const other = ["xshell:installed-modules:%2Felsewhere:shop@development", "xshell:installed-modules:%2Fprofiles:shop@production",
            "xshell:installed-modules:%2Fprofiles:shop", "xshell:installed-modules:%2Fprofiles:not:a:root@development", "unowned@development"];
        await root.evaluate(`for (const key of ${JSON.stringify([...owned, ...other])}) {
            localStorage.setItem(key, JSON.stringify({modules:["module:x-logs:0.9.0"], pending:["module:xshell-diagnostics:0.9.0"]}));
        }; localStorage.setItem(fixture.lastKey, "development")`);
        await root.evaluate('fixture.profiles.remove("development")');
        assert.equal(await root.evaluate("localStorage.getItem(fixture.lastKey)"), "development");
        assert.equal(await root.evaluate(`${JSON.stringify(owned)}.every(key => localStorage.getItem(key) === null)`), true);
        assert.equal(await root.evaluate(`${JSON.stringify(other)}.every(key => localStorage.getItem(key) !== null)`), true);

        for (const value of ["development", "missing", "Invalid ID"]) {
            await production.evaluate(`sessionStorage.setItem(fixture.key, "${value}"); localStorage.setItem(fixture.lastKey, "production")`);
            await reload(production, "production");
            assert.equal(await production.evaluate("sessionStorage.getItem(fixture.key)"), "production");
        }
        const blocked = await tab(mount + "&session-storage-error");
        assert.match(await blocked.evaluate("fixture.startupError"), /Session Storage/);
        assert.equal(await blocked.evaluate("fixture.activeAtBootstrap === undefined"), true);
    });
});

test("Chromium reuses a cleaned Profile ID and admits it from a saved tab selection", chromiumOnly, async () => {
    await withFixture(async ({root, open, tab, close}) => {
        const mount = "?mount=/profile-reuse";
        await open(root, mount);
        await root.evaluate('fixture.profiles.create({id:"work", label:"Original"})');
        const original = await tab(mount + "&session-selection=work");
        await original.evaluate('fixture.preferences.set("theme", "original data")');
        await original.evaluate(`(async () => {
            const origin = await navigator.storage.getDirectory();
            const directory = await origin.getDirectoryHandle(fixture.storageNames.opfsDirectoryName(fixture.config.app.basePath, "work"), {create:true});
            const file = await directory.getFileHandle("original.txt", {create:true});
            const writer = await file.createWritable();
            await writer.write("old Profile data");
            await writer.close();
        })()`);
        await close(original);
        await eventually(root, 'navigator.locks.query().then(({held}) => !held.some(lock => lock.name === fixture.storageNames.profileLifecycleName(fixture.config.app.basePath, "work")))');

        await root.evaluate('fixture.profiles.remove("work")');
        const replacement = await root.evaluate('fixture.profiles.create({id:"work", label:"Replacement"})');
        assert.equal(replacement.id, "work");

        const restored = await tab(mount + "&session-selection=work");
        assert.equal(await restored.evaluate("fixture.activeAtBootstrap"), "work");
        assert.equal(await restored.evaluate("fixture.profiles.current.label"), "Replacement");
        assert.deepEqual(await restored.evaluate(`import("/resources/xshell/utils/storage-discovery.js").then(({listProfileDatabases}) =>
            listProfileDatabases(fixture.config.app.basePath, "work"))`), []);
        assert.equal(await restored.evaluate('fixture.preferences.get("theme", null)'), null);
        assert.equal(await restored.evaluate("fixture.vault.ready()"), "uninitialized");
        assert.equal(await restored.evaluate(`navigator.storage.getDirectory().then(origin => origin.getDirectoryHandle(
            fixture.storageNames.opfsDirectoryName(fixture.config.app.basePath, "work"))).then(() => "inherited", error => error.name)`), "NotFoundError");
    });
});

test("Chromium discards a storage estimate that spans removal and reuse of a Profile ID", chromiumOnly, async () => {
    await withFixture(async ({root, open, tab}) => {
        await open(root);
        const remover = await tab("?remover");
        await root.evaluate(`(async () => {
            await fixture.profiles.create({id:"work", label:"Original"});
            await fixture.seedHistoricalLog("xshell-uninstalled@work", "original data");
            const entered = Promise.withResolvers(), resume = Promise.withResolvers();
            window.resumeEstimate = resume.resolve;
            // Hold the estimate after it has already measured the old IndexedDB records.
            const native = StorageManager.prototype.getDirectory;
            StorageManager.prototype.getDirectory = async function() {
                StorageManager.prototype.getDirectory = native;
                entered.resolve();
                await resume.promise;
                return native.call(this);
            };
            window.estimate = fixture.profiles.estimateStorage("work").catch(error => error.message);
            await entered.promise;
        })()`);
        try {
            await remover.evaluate(`(async () => {
                await fixture.profiles.remove("work");
                await fixture.profiles.create({id:"work", label:"Replacement"});
            })()`);
        } finally { await root.evaluate("resumeEstimate()"); }
        assert.match(await root.evaluate("estimate"), /profile was removed/i);
        assert.deepEqual(await root.evaluate('fixture.profiles.estimateStorage("work")'), {bytes:0, complete:true});
    });
});

test("Chromium rejects a Vault handshake captured before Profile removal and delivered after ID reuse", chromiumOnly, async () => {
    await withFixture(async ({root, open, tab, close}) => {
        await open(root, "?session-selection=default");
        await root.evaluate('fixture.profiles.create({id:"work", label:"Original"})');
        const owner = await tab("?session-selection=work");
        await owner.evaluate(`(async () => {
            // Hold the real Vault proxy's initial handshake while the original document still has authority.
            const create = window.SharedWorker;
            window.SharedWorker = class extends create {
                constructor(...args) {
                    super(...args);
                    this.port.postMessage = message => {
                        if (message.type === "hello") window.heldHello = message;
                    };
                }
            };
            try { void fixture.vault; } finally { window.SharedWorker = create; }
        })()`);
        const hello = await eventually(owner, "window.heldHello");
        await root.evaluate(`(async () => {
            const worker = new SharedWorker(${JSON.stringify(hello.url)}, {type:"module", name:"xshell-vault@work", extendedLifetime:true});
            window.latePort = worker.port;
            window.lateHello = ${JSON.stringify(hello)};
            window.lateResult = new Promise(resolve => { latePort.onmessage = ({data}) => resolve(data); });
        })()`);
        assert.match(await root.evaluate('fixture.capture(fixture.profiles.remove("work"))'), /another XShell tab/);
        await close(owner);
        await eventually(root, `navigator.locks.query().then(({held}) => !held.some(lock =>
            lock.name === fixture.storageNames.profileLifecycleName("", "work")))`);
        await root.evaluate('fixture.profiles.remove("work")');
        await root.evaluate('fixture.profiles.create({id:"work", label:"Replacement"})');
        const result = await root.evaluate("latePort.postMessage(lateHello); lateResult");
        assert.equal(result.error?.code ?? result.type, "vault-context-invalid");
        assert.ok(!(await root.evaluate(databaseNames)).includes("xshell-vault@work"));

        const fresh = await tab("?session-selection=work");
        assert.equal(await fresh.evaluate("fixture.vault.ready()"), "uninitialized");
        await fresh.evaluate('fixture.vault.initialize({password:"recreated Profile passphrase"})');
        assert.equal(await fresh.evaluate("fixture.vault.ready()"), "unlocked");
        // The same old hello must fail even when there is already an unlocked replacement worker.
        assert.equal(await root.evaluate(`new Promise(resolve => {
            const {port} = new SharedWorker(lateHello.url, {type:"module", name:"xshell-vault@work", extendedLifetime:true});
            port.onmessage = ({data}) => { port.close(); resolve(data.error?.code ?? data.type); };
            port.postMessage(lateHello);
        })`), "vault-context-invalid");
    });
});

test("Chromium inherits foreground activity on native no-opener navigation without changing the URL", chromiumOnly, async () => {
    await withFixture(async ({root, open, tab, close}) => {
        const mount = "?mount=/inherit";
        const last = "localStorage.getItem(fixture.lastKey)";
        const seedLast = (value, page = root) => page.evaluate(value === null ? "localStorage.removeItem(fixture.lastKey)" :
            `localStorage.setItem(fixture.lastKey, ${JSON.stringify(value)})`);
        const focus = async page => {
            await page.send("Page.bringToFront");
            await eventually(page, 'document.hasFocus() && document.visibilityState === "visible"');
        };
        const press = async page => {
            for (const type of ["keyDown", "keyUp"]) await page.send("Input.dispatchKeyEvent", {type, key:"Shift", code:"ShiftLeft"});
        };
        await open(root, mount);
        const defaultTab = await tab(mount + "&tab=default");
        await focus(root);
        assert.equal(await root.evaluate(last), "default");
        const production = await tab(mount + "&tab=production");
        await root.evaluate(`Promise.all(["development", "production", "retired"].map(id => fixture.profiles.create({id, label:id})))`);
        await root.evaluate('fixture.profiles.remove("retired")');
        await focus(root);
        await root.evaluate('void fixture.profiles.select("development")');
        await eventually(root, 'window.fixture?.ready && fixture.activeAtBootstrap === "development"');
        assert.equal(await root.evaluate(last), "development");
        await root.evaluate('fixture.preferences.set("inheritance-test", "development")');
        await focus(production);
        await production.evaluate('void fixture.profiles.select("production")');
        await eventually(production, 'window.fixture?.ready && fixture.activeAtBootstrap === "production"');
        assert.equal(await root.evaluate(last), "production");

        await focus(root);
        assert.equal(await root.evaluate(last), "development");
        await production.evaluate('fixture.profiles.update("production", {label:"Production updated"})');
        await press(production);
        assert.equal(await root.evaluate(last), "development");
        await seedLast("production");
        await root.evaluate(`dispatchEvent(new PointerEvent("pointerdown")); dispatchEvent(new KeyboardEvent("keydown"));`);
        assert.equal(await root.evaluate(last), "production");

        // Count actual writes, then prove a trusted key can replace another tab's value just once.
        await root.evaluate(`window.activityWrites = 0;
            const write = Storage.prototype.setItem;
            Storage.prototype.setItem = function(key, value) {
                if (this === localStorage && key === fixture.lastKey) activityWrites++;
                return write.call(this, key, value);
            };`);
        await press(root);
        await press(root);
        assert.deepEqual(await root.evaluate(`[${last}, activityWrites]`), ["development", 1]);

        // Reset from another tab after focus and let a real pointer interaction open a native link.
        await seedLast("production", production);
        const href = "/" + mount + "&tab=native";
        const click = await root.evaluate(`(() => {
            const link = Object.assign(document.createElement("a"), {href:${JSON.stringify(href)}, target:"_blank", rel:"noopener", textContent:"Open"});
            document.body.append(link);
            const {x, y, width, height} = link.getBoundingClientRect();
            return {x:x + width / 2, y:y + height / 2};
        })()`);
        for (const type of ["mousePressed", "mouseReleased"]) {
            await root.send("Input.dispatchMouseEvent", {type, ...click, button:"left", clickCount:1, modifiers:10});
        }
        let native;
        for (let attempt = 0; attempt < 160 && !native; attempt++) {
            const {targetInfos} = await root.browserCommand("Target.getTargets");
            native = targetInfos.find(item => item.type === "page" && item.url.endsWith(href));
            if (!native) await delay(50);
        }
        assert.ok(native, "Chromium did not open the native link");
        const inherited = await root.attach(native.targetId);
        await eventually(inherited, "window.fixture?.ready");
        assert.deepEqual(await inherited.evaluate(`(async () => [window.opener === null, location.pathname + location.search + location.hash,
            fixture.activeAtBootstrap, sessionStorage.getItem(fixture.key), localStorage.getItem(fixture.key),
            await fixture.preferences.get("inheritance-test")])()`), [true, href, "development", "development", null, "development"]);
        assert.equal(await root.evaluate("activityWrites"), 2);

        // An older tab still reloads with its own selection, and another mount has a separate record.
        await seedLast("production", production);
        const previous = await root.evaluate("performance.timeOrigin");
        await root.send("Page.reload");
        await eventually(root, `performance.timeOrigin !== ${previous} && window.fixture?.ready && fixture.activeAtBootstrap === "development"`);
        await seedLast("production", production);
        const other = await tab("?mount=/another");
        await focus(other);
        assert.equal(await other.evaluate(last), "default");
        assert.equal(await root.evaluate(last), "production");
        await close(inherited);

        // A bare ID needs no freshness metadata. Unusable candidates and optional read errors fall back to Default.
        for (const candidate of [null, "Missing Profile", "missing", "retired"]) {
            await seedLast(candidate);
            const fresh = await tab(mount + "&case=" + encodeURIComponent(candidate));
            assert.equal(await fresh.evaluate("fixture.activeAtBootstrap"), "default");
            await close(fresh);
        }
        await seedLast("development");
        const later = await root.createPage();
        await later.send("Page.addScriptToEvaluateOnNewDocument", {source:`
            const NativeDate = Date, week = 7 * 86400000;
            globalThis.Date = class extends NativeDate {
                constructor(...args) { super(...(args.length ? args : [NativeDate.now() + week])); }
                static now() { return NativeDate.now() + week; }
            };`});
        await open(later, mount + "&tab=a-week-later");
        assert.equal(await later.evaluate("fixture.activeAtBootstrap"), "development");
        await close(later);

        await seedLast("development");
        const unavailable = await tab(mount + "&last-active-error");
        assert.equal(await unavailable.evaluate("fixture.activeAtBootstrap"), "default");

        // A usable inherited ID whose admission lock is unavailable must fail closed, not silently use Default.
        await root.evaluate(`(async () => {
            await fixture.profiles.create({id:"reserved", label:"Reserved"});
            const ready = Promise.withResolvers(), release = Promise.withResolvers();
            fixture.releaseAdmission = release.resolve;
            void navigator.locks.request(fixture.storageNames.profileLifecycleName(fixture.config.app.basePath, "reserved"), async () => {
                ready.resolve();
                await release.promise;
            });
            await ready.promise;
        })()`);
        await seedLast("reserved");
        const locked = await tab(mount + "&tab=locked");
        assert.match(await locked.evaluate("fixture.startupError"), /in use by another XShell tab or removal is in progress/);
        assert.equal(await root.evaluate(last), "reserved");
        await root.evaluate("fixture.releaseAdmission()");

        // Default is a real last-active choice, not an absence of activity.
        await focus(defaultTab);
        assert.equal(await defaultTab.evaluate(last), "default");
        const inheritsDefault = await tab(mount + "&tab=inherits-default");
        assert.equal(await inheritsDefault.evaluate("fixture.activeAtBootstrap"), "default");
        await focus(inheritsDefault);
        await inheritsDefault.evaluate(`Storage.prototype.setItem = function() { throw new Error("storage disabled"); };`);
        await seedLast("production", production);
        await press(inheritsDefault);
        assert.equal(await inheritsDefault.evaluate(last), "production");
        assert.equal(await inheritsDefault.evaluate('fixture.preferences.get("inheritance-test", null)'), null);

        await focus(root);
        await root.evaluate("fixture.profiles.dispose()");
        await seedLast("production", production);
        await press(root);
        assert.equal(await root.evaluate(last), "production");
    });
});

test("Chromium keeps browser titles in sync with Navigation and each tab's active profile", chromiumOnly, async () => {
    await withFixture(async ({root, open, tab}) => {
        const title = (target, expected) => eventually(target, "document.title === " + JSON.stringify(expected));
        const navigate = (target, href, nav) => target.evaluate(`fixture.navigation.navigate(${JSON.stringify({href, nav})})`);
        await open(root, "?titles");
        assert.equal(await root.evaluate("fixture.startupError"), undefined);
        await eventually(root, 'fixture.signals.includes("xshell:navigation:end")');
        assert.equal(await root.evaluate("document.title"), "");
        await root.evaluate('fixture.profiles.update("default", {label:"Personal"})');
        await navigate(root, "/preferences");
        await title(root, "Preferences / XShell Test");

        await root.evaluate('fixture.profiles.create({id:"work", label:"Work"})');
        await root.evaluate('fixture.profiles.create({id:"production", label:"Production"})');
        const standalone = await tab("?titles&no-profiles&host-title");
        await title(standalone, "Host title");
        await navigate(standalone, "/preferences");
        await title(standalone, "Preferences / XShell Test");

        const work = await tab("?titles&tab=work");
        const production = await tab("?titles&tab=production&host-title");
        await work.evaluate('void fixture.profiles.select("work")');
        await title(work, "Work - XShell Test");
        await production.evaluate('void fixture.profiles.select("production")');
        await title(production, "Production - Host title");

        await navigate(work, "/preferences");
        await title(work, "Work - Preferences / XShell Test");
        await navigate(work, "/dashboard", {title:"Overview"});
        await title(work, "Work - Overview / XShell Test");
        await work.evaluate('fixture.navigation.getXPage().page.label = "Live dashboard"');
        await title(work, "Work - Live dashboard / XShell Test");
        await work.evaluate('fixture.navigation.getXPage().label = "Live overview"');
        await title(work, "Work - Live overview / XShell Test");
        assert.deepEqual(await work.evaluate(`(() => {
            const page = fixture.navigation.getXPage().page;
            return [page.label, page.meta.label, page.breadcrumb.at(-1).label];
        })()`), ["Live overview", "Dashboard", "Live overview"]);

        await work.evaluate('fixture.profiles.update("work", {label:"Development"})');
        await title(work, "Development - Live overview / XShell Test");
        await title(production, "Production - Host title");
        await root.evaluate('fixture.profiles.update("work", {label:"Engineering"})');
        await title(work, "Engineering - Live overview / XShell Test");
        await work.evaluate('fixture.profiles.update("production", {label:"Live"})');
        await title(production, "Live - Host title");
        await root.evaluate('fixture.profiles.update("work", {description:"Repeated refresh"})');
        await title(work, "Engineering - Live overview / XShell Test");
        await title(root, "Preferences / XShell Test");

        await work.send("Page.reload");
        await eventually(work, 'window.fixture?.ready && fixture.activeAtBootstrap === "work"');
        await title(work, "Engineering - Overview / XShell Test");
        await work.evaluate('void fixture.profiles.select("default")');
        await title(work, "Overview / XShell Test");
        assert.equal(await work.evaluate("fixture.activeAtBootstrap"), "default");
    });
});

test("Chromium scopes logical OPFS paths to the admitted mount and profile across tabs and reloads", chromiumOnly, async () => {
    await withFixture(async ({root, open, tab, close}) => {
        await open(root);
        const directoryNames = "Array.fromAsync((await navigator.storage.getDirectory()).keys()).then(names => names.sort())";
        const read = '(await new Response(await fixture.fs.loadReadStream("/documents/report.txt")).text())';
        await root.evaluate('fixture.profiles.create({id:"work", label:"Work"})');
        await root.evaluate('fixture.profiles.list()');
        assert.deepEqual(await root.evaluate(`(async () => ${directoryNames})()`), []);

        assert.deepEqual(await root.evaluate(`(async () => {
            const origin = await navigator.storage.getDirectory();
            await origin.getFileHandle("legacy.txt", {create:true});
            const readonly = await fixture.openOpfs({isReadonly:true});
            const result = [readonly.url, (await readonly.getEntry("/")).path, await readonly.getEntry("/legacy.txt"),
                (await Array.fromAsync(readonly.getEntries("/"))).length, await fixture.capture(readonly.createDirectory("/denied"))];
            return [...result, await ${directoryNames}];
        })()`), ["opfs:", "/", null, 0, "Unable to modify filesystem: filesystem is readonly", ["legacy.txt"]]);

        const store = async (page, value) => page.evaluate(`(async () => {
            fixture.fs = await fixture.openOpfs();
            await fixture.fs.createDirectory("/documents");
            await fixture.fs.saveFile("/documents/report.txt", ${JSON.stringify(value)});
        })()`);
        await store(root, "default");
        const switching = await tab("?tab=switching");
        await switching.evaluate("fixture.openOpfs().then(fs => {fixture.fs = fs;})");
        assert.equal(await switching.evaluate(`(async () => ${read})()`), "default");
        await switching.evaluate('void fixture.profiles.select("work")');
        await eventually(switching, 'window.fixture?.ready && fixture.activeAtBootstrap === "work"');
        await switching.evaluate("fixture.openOpfs().then(fs => {fixture.fs = fs;})");
        assert.equal(await switching.evaluate('fixture.fs.getEntry("/documents/report.txt")'), null);
        await store(switching, "work");
        await switching.send("Page.bringToFront");
        await eventually(switching, 'localStorage.getItem(fixture.lastKey) === "work"');
        const peer = await tab("?tab=peer");
        await peer.evaluate("fixture.openOpfs({isReadonly:true}).then(fs => {fixture.fs = fs;})");
        assert.equal(await peer.evaluate(`(async () => ${read})()`), "work");
        assert.equal(await root.evaluate(`(async () => ${read})()`), "default");

        const beforeReload = await root.evaluate("performance.timeOrigin");
        await root.send("Page.reload");
        await eventually(root, `window.fixture?.ready && performance.timeOrigin !== ${beforeReload}`);
        assert.equal(await root.evaluate("fixture.activeAtBootstrap"), "default");
        await root.evaluate("fixture.openOpfs().then(fs => {fixture.fs = fs;})");
        assert.equal(await root.evaluate(`(async () => ${read})()`), "default");
        assert.equal(await root.evaluate("localStorage.getItem(fixture.key)"), null);

        const mounted = await tab("?mount=/apps/demo");
        await store(mounted, "mounted");
        assert.deepEqual(await mounted.evaluate(`(async () => ${directoryNames})()`),
            ["%2Fapps%2Fdemo:xshell-opfs", "legacy.txt", "xshell-opfs", "xshell-opfs@work"]);
        assert.equal(await mounted.evaluate(`(async () => ${read})()`), "mounted");
        assert.equal(await peer.evaluate(`(async () => ${read})()`), "work");
        assert.deepEqual(await root.evaluate(`(async () => {
            const {default:storage} = await import("/resources/x/pages/preferences/storage.js");
            const {inspectOpfsEntry} = await import("/resources/xshell/utils/storage-estimation.js");
            const {items} = await storage.controller({state:{}, config:fixture.config}).opfs(inspectOpfsEntry, new Map(), new AbortController().signal);
            return items.map(row => [row.name, row.countLabel]).sort();
        })()`), [["%2Fapps%2Fdemo:xshell-opfs", "1"], ["legacy.txt", "1"], ["xshell-opfs", "1"], ["xshell-opfs@work", "1"]]);

        assert.deepEqual(await switching.evaluate(`(async () => {
            const {fs} = fixture;
            await fs.copy("/documents/report.txt", "/copy.txt");
            await fs.move("/copy.txt", "/moved.txt");
            const writer = (await fs.loadWriteStream("/stream.txt")).getWriter();
            await writer.write(new Uint8Array([65, 66, 67]));
            await writer.close();
            const file = await fs.getEntry("/moved.txt"), root = await fs.getEntry("/");
            const url = await fs.getReadUrl(file.path);
            const contents = await (await fetch(url.url)).text();
            url.dispose();
            const range = await new Response(await fs.loadReadStream("/stream.txt", {offset:1,length:1})).text();
            await fs.delete("/");
            const entries = (await Array.fromAsync(fs.getEntries("/"))).map(entry => entry.path);
            await fs.delete("/stream.txt");
            await fs.delete("/documents");
            return {url:fs.url, root:root.path, file:[file.path, file.name, file.length], entries, contents, range,
                remaining:(await Array.fromAsync(fs.getEntries("/"))).map(entry => entry.path),
                traversal:await fixture.capture(fs.getEntry("/../legacy.txt")),
                canceled:await fixture.capture(fs.getEntry("/", {signal:AbortSignal.abort(new Error("stop"))}))};
        })()`), {url:"opfs:", root:"/", file:["/moved.txt", "moved.txt", 4], entries:["/documents", "/moved.txt", "/stream.txt"],
            contents:"work", range:"B", remaining:["/moved.txt"], traversal:"Invalid filesystem path: /../legacy.txt", canceled:"stop"});

        assert.match(await switching.evaluate('fixture.capture(fixture.profiles.remove("work"))'), /active/);
        assert.match(await root.evaluate('fixture.capture(fixture.profiles.remove("work"))'), /another XShell tab/);
        await close(peer);
        await close(switching);
        await eventually(root, 'navigator.locks.query().then(({held}) => !held.some(lock => lock.name === fixture.storageNames.profileLifecycleName("", "work")))');
        await root.evaluate('fixture.profiles.remove("work")');
        assert.deepEqual(await root.evaluate(`(async () => ${directoryNames})()`), ["%2Fapps%2Fdemo:xshell-opfs", "legacy.txt", "xshell-opfs"]);
        assert.equal(await root.evaluate(`(async () => ${read})()`), "default");
        assert.equal(await mounted.evaluate(`(async () => ${read})()`), "mounted");
    });
});

test("Chromium retries incomplete OPFS removal in Core without the filesystem module", chromiumOnly, async () => {
    await withFixture(async ({root, open}) => {
        await open(root, "?mount=/cleanup");
        const results = await root.evaluate(`(async () => {
            const {profiles, config, capture, storageNames} = fixture;
            const origin = await navigator.storage.getDirectory();
            const name = storageNames.opfsDirectoryName(config.app.basePath, "retry");
            await profiles.create({id:"retry",label:"Retry"});
            const directory = await origin.getDirectoryHandle(name, {create:true});
            await directory.getFileHandle("owned.txt", {create:true});

            const getDirectory = StorageManager.prototype.getDirectory;
            StorageManager.prototype.getDirectory = undefined;
            let unavailable;
            try { unavailable = await capture(profiles.remove("retry")); }
            finally { StorageManager.prototype.getDirectory = getDirectory; }
            const pending = await profiles.listPendingRemovals();

            const removeEntry = FileSystemDirectoryHandle.prototype.removeEntry;
            let failed;
            FileSystemDirectoryHandle.prototype.removeEntry = function(entry, options) {
                if (entry === name && options.recursive) throw new DOMException("Denied", "NotAllowedError");
                return removeEntry.call(this, entry, options);
            };
            try { failed = await capture(profiles.remove("retry")); }
            finally { FileSystemDirectoryHandle.prototype.removeEntry = removeEntry; }
            const stillPending = await profiles.listPendingRemovals();
            const reuseWhilePending = await capture(profiles.create({id:"retry", label:"Too soon"}));
            const retained = (await directory.getFileHandle("owned.txt")).name;
            await profiles.remove("retry");
            await profiles.create({id:"empty", label:"Empty"});
            await profiles.remove("empty");
            const recreate = await profiles.create({id:"retry", label:"Recreate"});
            return {modules:Object.keys(config.modules), unavailable, failed, pending, stillPending, reuseWhilePending, retained, recreate,
                done:await profiles.listPendingRemovals(), names:await Array.fromAsync(origin.keys()), estimate:await profiles.estimateStorage("retry")};
        })()`);
        assert.deepEqual(results.modules, []);
        assert.match(results.unavailable, /OPFS cleanup was incomplete/);
        assert.match(results.failed, /OPFS cleanup was incomplete/);
        assert.deepEqual(results.pending, ["retry"]);
        assert.deepEqual(results.stillPending, ["retry"]);
        assert.match(results.reuseWhilePending, /cannot be reused/);
        assert.equal(results.retained, "owned.txt");
        assert.deepEqual(results.done, []);
        assert.deepEqual(results.names, []);
        assert.equal(results.recreate.id, "retry");
        assert.deepEqual(results.estimate, {bytes:0, complete:true});
    });
});

test("Chromium discovers, estimates and removes exact Profile storage including uninstalled modules", chromiumOnly, async () => {
    await withFixture(async ({root, open, tab, close}) => {
        await open(root, "?mount=/sizes");
        const estimate = (page, id) => page.evaluate(`fixture.profiles.estimateStorage("${id}")`);
        assert.deepEqual(await estimate(root, "default"), {bytes:0, complete:true});
        await root.evaluate('fixture.profiles.create({id:"work", label:"Work"})');
        await root.evaluate('fixture.preferences.set("theme", "default storage record")');
        const preferencesOnly = await estimate(root, "default");
        assert.ok(preferencesOnly.complete && preferencesOnly.bytes > 0);
        await root.evaluate(`(async () => {
            await fixture.vault.initialize({password:"storage estimate passphrase"});
            await fixture.identities.create({name:"storage-estimate"});
            await fixture.saveSecret("storage-estimate", "token", "stored encrypted value");
            await fixture.vault.lock();
        })()`);
        const withVault = await estimate(root, "default");
        assert.ok(withVault.complete && withVault.bytes > preferencesOnly.bytes);
        assert.equal(await root.evaluate("fixture.vault.ready()"), "locked");

        await root.evaluate('fixture.writer.log("info", "estimate", "standard log")');
        await eventually(root, 'fixture.reader.query().then(result => result.items[0]?.args[0] === "standard log")');
        const withLogs = await estimate(root, "default");
        assert.ok(withLogs.complete && withLogs.bytes > withVault.bytes);
        await root.evaluate('fixture.seedHistoricalLog("custom logs", "shared Default log")');
        assert.deepEqual(await estimate(root, "default"), withLogs);

        const work = await tab("?mount=/sizes&tab=work&session-selection=work");
        assert.deepEqual(await estimate(work, "work"), {bytes:0, complete:true});
        await work.evaluate('fixture.writer.log("info", "estimate", "standard Work log")');
        await eventually(work, 'fixture.reader.query().then(result => result.items[0]?.args[0] === "standard Work log")');
        const workLogs = await estimate(work, "work");
        assert.ok(workLogs.complete && workLogs.bytes > 0);
        const ownedExtras = ["/sizes:xshell-uninstalled@work", "/sizes:xshell-x-identity@work", ":logs:/sizes:xshell-logs:custom logs@work"];
        const unrelated = ["/sizes:xshell-uninstalled@workshop", "/size:xshell-uninstalled@work", "other@work"];
        for (const name of ownedExtras) {
            const prior = await estimate(work, "work");
            await work.evaluate(`fixture.seedHistoricalLog(${JSON.stringify(name)}, "owned payload")`);
            assert.ok((await estimate(work, "work")).bytes > prior.bytes, name);
        }
        const extrasIncluded = await estimate(work, "work");
        await work.evaluate(`Promise.all(${JSON.stringify(unrelated)}.map(name => fixture.seedHistoricalLog(name, "unrelated payload")))`);
        assert.deepEqual(await estimate(work, "work"), extrasIncluded);
        await work.evaluate('fixture.preferences.set("large", "a".repeat(8192))');
        const workTotal = await estimate(root, "work");
        assert.ok(workTotal.complete && workTotal.bytes >= extrasIncluded.bytes + 8192);
        // Add nested OPFS files to Work; neither legacy root files nor other mounts count.
        await work.evaluate(`(async () => {
            const fs = await fixture.openOpfs();
            await fs.createDirectory("/docs/empty");
            await fs.saveFile("/docs/file", "é");
            await fs.saveFile("/a", "12345");
            const origin = await navigator.storage.getDirectory();
            const legacy = await (await origin.getFileHandle("legacy.txt", {create:true})).createWritable();
            await legacy.write("not included");
            await legacy.close();
        })()`);
        const combined = {bytes:workTotal.bytes + 7, complete:true};
        assert.deepEqual(await estimate(root, "work"), combined);
        assert.deepEqual(await estimate(root, "default"), withLogs);
        const other = await tab("?mount=/other");
        await other.evaluate('fixture.preferences.set("large", "b".repeat(12000))');
        assert.deepEqual(await estimate(root, "work"), combined);
        assert.ok((await estimate(other, "default")).bytes >= 12000);

        // Native discovery opens nothing. Estimation opens only the discovered names and the membership registry.
        const owned = ["/sizes:xshell-logs@work", "/sizes:xshell-preferences@work", ...ownedExtras].sort();
        const discovered = await root.evaluate(`(async () => {
            const {listProfileDatabases} = await import("/resources/xshell/utils/storage-discovery.js");
            const open = indexedDB.open;
            indexedDB.open = () => { throw new Error("Discovery must not open databases"); };
            try { return await listProfileDatabases("/sizes/", "work"); }
            finally { indexedDB.open = open; }
        })()`);
        assert.deepEqual(discovered, owned);
        const observed = await root.evaluate(`(async () => {
            const native = indexedDB.open, opened = [];
            indexedDB.open = function(name, ...args) { opened.push(name); return native.call(this, name, ...args); };
            try { await fixture.profiles.estimateStorage("work"); return [...new Set(opened)].sort(); }
            finally { indexedDB.open = native; }
        })()`);
        assert.deepEqual(observed, [...owned, "/sizes:xshell-profiles"].sort());
        assert.equal(await root.evaluate("fixture.vault.ready()"), "locked");

        await close(work);
        await eventually(root, 'navigator.locks.query().then(({held}) => !held.some(lock => lock.name === fixture.storageNames.profileLifecycleName("/sizes", "work")))');
        await root.evaluate('fixture.profiles.remove("work")');
        assert.match(await root.evaluate('fixture.capture(fixture.profiles.estimateStorage("work"))'), /does not exist|being removed/);
        const remaining = await root.evaluate(databaseNames);
        for (const name of owned) assert.ok(!remaining.includes(name), name);
        for (const name of [...unrelated, "/sizes:xshell-profiles"]) assert.ok(remaining.includes(name), name);
    });
});

test("Chromium groups Storage Preferences by exact ownership and refreshes partial measurements", chromiumOnly, async () => {
    await withFixture(async ({root, open}) => {
        await open(root, "?mount=/sizes");
        const seeded = await root.evaluate(`(async () => {
            const {profiles, lastKey, key, storageNames} = fixture;
            const {moduleSelectionKey} = await import("/resources/xshell/utils/module.js");
            const {default:Registry} = await import("/resources/xshell/services/profiles/registry.js");
            const registry = new Registry("/sizes");
            await profiles.create({id:"work", label:"Default", icon:"x-settings", color:"#cc3300"});
            await profiles.create({id:"pending", label:"Pending"});
            await registry.edit("pending", (value, store) => store.put({...value, status:"deleting"}));
            await profiles.create({id:"retired", label:"Retired"});
            await profiles.remove("retired");
            await fixture.preferences.set("theme", "private record payload");
            await fixture.vault.initialize({password:"storage diagnostics passphrase"});
            await fixture.vault.lock();
            const work = "/sizes:xshell-uninstalled@work";
            const pending = "/sizes:xshell-logs@pending";
            const historical = storageNames.historicalProfileLogName("/sizes", "work", "custom");
            const unrelated = ["other@work", "/other:xshell-vault@work", "/sizes:xshell-vault@retired"];
            for (const name of [work, pending, ...unrelated]) await fixture.seedHistoricalLog(name, "private record payload");
            await fixture.seedHistoricalLog(historical, "private record payload");
            const keys = [moduleSelectionKey("/sizes", "catalog"), moduleSelectionKey("/sizes", "app", "work"),
                moduleSelectionKey("/sizes", "catalog", "work"), moduleSelectionKey("/other", "app", "work"),
                moduleSelectionKey("/sizes", "app", "retired"), "unrecognized"];
            for (const storageKey of keys) localStorage.setItem(storageKey, "private web storage payload");
            localStorage.setItem(lastKey, "work");
            sessionStorage.setItem(key, "default");
            sessionStorage.setItem("other", "private tab payload");
            document.cookie = "privateCookie=privateCookieValue";
            await (await caches.open("shared-packages")).put("/package", new Response("private cached payload"));
            const opfs = await navigator.storage.getDirectory();
            const ownedDir = storageNames.opfsDirectoryName("/sizes", "work");
            const otherDir = storageNames.opfsDirectoryName("/other", "work");
            const directory = await opfs.getDirectoryHandle(ownedDir, {create:true});
            const nested = await directory.getDirectoryHandle("nested", {create:true});
            for (const [parent, name, data] of [[opfs, "legacy.txt", "legacy"], [directory, "top", "12345"], [nested, "nested.txt", "é"]]) {
                const stream = await (await parent.getFileHandle(name, {create:true})).createWritable();
                await stream.write(data);
                await stream.close();
            }
            await opfs.getDirectoryHandle(otherDir, {create:true});
            const original = {
                databases:(await indexedDB.databases()).map(({name}) => name).sort(),
                local:{...localStorage}, session:{...sessionStorage}, dirs:(await Array.fromAsync(opfs.keys())).sort()
            };
            const opens = [], reads = [];
            const open = indexedDB.open, getFile = FileSystemFileHandle.prototype.getFile;
            indexedDB.open = function(name, ...args) { opens.push(name); return open.call(this, name, ...args); };
            FileSystemFileHandle.prototype.getFile = function() {
                reads.push(this.name);
                if (fixture.failFile && this.name === "nested.txt") throw new Error("private diagnostic detail");
                return getFile.call(this);
            };
            caches.open = () => { throw new Error("Diagnostics must not open caches"); };
            navigator.storage.estimate = async () => ({usage:1024, quota:4096});
            navigator.storage.persisted = async () => { throw new Error("Persistence unavailable"); };
            profiles.estimateStorage = () => { throw new Error("Diagnostics must reuse resource measurements"); };
            fixture.storageObserved = {opens, reads, original};
            return {work, pending, historical, unrelated, ownedDir, otherDir, original};
        })()`);
        await root.evaluate(`(${mountProfilePages})()`);
        await root.evaluate('fixture.mountPage("storage")');
        await eventually(root, 'document.querySelector("#storage x-listview-item")');
        const getRows = `[...document.querySelectorAll("#storage x-listview-item")].map(item => ({
            name:item.getAttribute("label"), category:item.closest("x-listview").getAttribute("aria-label").split(" (").slice(0, -1).join(" ("),
            cells:[...item.children].map(cell => cell.textContent.trim())
        }))`;
        const rows = await root.evaluate(getRows);
        const find = name => rows.find(row => row.name === name);
        const defaultCategory = "Default — Active [default]", workCategory = "Default [work]", otherCategory = "Other or unclassified storage";
        const groupLabels = [defaultCategory, workCategory, "Pending — Removal incomplete [pending]",
            "Shared application storage", "Shared origin storage", otherCategory];
        const sections = await root.evaluate(`[...document.querySelectorAll("#storage x-listview")].map(list => [
            list.getAttribute("aria-label"), list.closest("x-datafield").getAttribute("label"),
            [...list.querySelectorAll("x-listview-column")].map(column => column.getAttribute("label"))
        ])`);
        assert.deepEqual(sections.map(([label, heading, columns]) => [label.slice(0, label.lastIndexOf(" (")), label === heading, columns]),
            groupLabels.map(label => [label, true, ["Resource", "Technology", "Size", "Count", "Notes"]]));
        for (const [label] of sections) assert.match(label, /\(\d+(?:\.\d+)? (?:B|KiB)(?:, partial)?\)$/u);
        assert.match(sections[4][0], /, partial\)$/u);
        assert.equal(find("/sizes:xshell-preferences").category, defaultCategory);
        assert.equal(find("/sizes:xshell-vault").category, defaultCategory);
        assert.equal(find(seeded.work).category, workCategory);
        assert.equal(find(seeded.historical).category, workCategory);
        assert.match(find(seeded.historical).cells[3], /Version 1 · 1 stores/);
        assert.equal(find(seeded.historical).cells[2], "1");
        assert.equal(find(seeded.pending).category, "Pending — Removal incomplete [pending]");
        for (const name of [...seeded.unrelated, seeded.otherDir, "legacy.txt"]) assert.equal(find(name).category, otherCategory);
        for (const name of ["/sizes:xshell-profiles", "Last active profile", "Current tab profile"]) {
            assert.equal(find(name).category, "Shared application storage");
        }
        assert.match(find("Current tab profile").cells[3], /current tab/);
        for (const name of ["shared-packages", "Visible cookies"]) assert.equal(find(name).category, "Shared origin storage");
        assert.deepEqual(rows.filter(row => row.name === "Installed module selections").map(row => row.category), [defaultCategory, workCategory, workCategory]);
        assert.equal(find("Logical subtotal"), undefined);
        const workBytes = rows.filter(row => row.category === workCategory).reduce((sum, row) => sum + parseInt(row.cells[1]), 0);
        assert.equal(sections[1][0], workCategory + " (" + workBytes + " B)");
        assert.deepEqual(find(seeded.ownedDir).cells.slice(0, 3), ["OPFS", "7 B", "2"]);
        assert.match(find(seeded.ownedDir).cells[3], /1 nested directories/);
        assert.deepEqual(await root.evaluate(`(() => {
            const {opens, reads} = fixture.storageObserved;
            return [opens.sort(), reads.sort(), document.querySelector('#storage x-datafield[label="Browser-reported origin usage"]').textContent.trim(),
                document.querySelector('#storage x-datafield[label="Browser-reported origin quota"]').textContent.trim()];
        })()`), [seeded.original.databases, ["legacy.txt", "nested.txt", "top"], "1.00 KiB", "4.00 KiB"]);
        assert.equal(await root.evaluate("fixture.vault.ready()"), "locked");
        assert.doesNotMatch(JSON.stringify(rows), /private|unrecognized/);

        // Refresh through the Page command and render other resources when a file's metadata fails.
        await root.evaluate(`(() => {
            fixture.failFile = true;
            document.querySelector('#storage x-button[command="refresh"]').shadowRoot.querySelector("button").click();
        })()`);
        await eventually(root, 'document.querySelector(\'#storage x-listview[aria-label^="Default [work]"]\')?.getAttribute("aria-label").endsWith(", partial)")');
        const partial = await root.evaluate(getRows);
        assert.equal(partial.find(row => row.name === seeded.ownedDir).cells[1], "5 B");
        assert.equal(await root.evaluate(`document.querySelector('#storage x-listview[aria-label^="Default [work]"]').getAttribute("aria-label")`),
            workCategory + " (" + (workBytes - 2) + " B, partial)");
        assert.equal(await root.evaluate(`document.querySelector('#storage x-listview[aria-label^="Default — Active [default]"]').getAttribute("aria-label")`),
            sections[0][0]);
        assert.doesNotMatch(JSON.stringify(partial), /private diagnostic detail/);
        assert.deepEqual(await root.evaluate(`(async () => ({
            databases:(await indexedDB.databases()).map(({name}) => name).sort(),
            local:{...localStorage}, session:{...sessionStorage}, dirs:(await Array.fromAsync((await navigator.storage.getDirectory()).keys())).sort()
        }))()`), seeded.original);

        // A failed native catalog must show an unavailable inventory, never an empty catalog.
        await root.evaluate(`(() => {
            fixture.nativeDatabases = indexedDB.databases;
            indexedDB.databases = async () => { throw new DOMException("catalog denied", "SecurityError"); };
            document.querySelector('#storage x-button[command="refresh"]').shadowRoot.querySelector("button").click();
        })()`);
        await eventually(root, `(${getRows}).some(row => row.name === "Inventory" && row.cells[0] === "IndexedDB")`);
        const unavailable = await root.evaluate(getRows);
        assert.ok(unavailable.some(row => row.name === "Inventory" && row.cells[3] === "Inspection unavailable"));
        assert.ok(!unavailable.some(row => row.name === "Databases"));
        await root.evaluate("indexedDB.databases = fixture.nativeDatabases");
    });
});

test("Chromium handles missing, unavailable and canceled scans and releases connections for writes and removal", chromiumOnly, async () => {
    await withFixture(async ({root, open}) => {
        await open(root);
        await root.evaluate(`(async () => {
            const storage = await import("/resources/xshell/utils/storage-estimation.js");
            Object.assign(fixture, {storage, async seed(name, count) {
                const request = indexedDB.open(name);
                request.onupgradeneeded = () => request.result.createObjectStore("records");
                const db = await fixture.request(request);
                try {
                    const tx = db.transaction("records", "readwrite");
                    const done = new Promise((resolve, reject) => {
                        tx.oncomplete = resolve; tx.onabort = () => reject(tx.error);
                    });
                    for (let i = 0; i < count; i++) tx.objectStore("records").put("a", i);
                    await done;
                } finally { db.close(); }
            }});
        })()`);
        assert.deepEqual(await root.evaluate(`(async () => {
            await fixture.seed("empty", 0);
            return fixture.storage.estimateIndexedDBSize(["missing", "empty"]);
        })()`), {bytes:0, complete:true});

        assert.deepEqual(await root.evaluate(`(async () => {
            await fixture.seed("vanishes", 1);
            const native = indexedDB.databases;
            indexedDB.databases = async () => {
                const inventory = await native.call(indexedDB);
                await fixture.request(indexedDB.deleteDatabase("vanishes"));
                return inventory;
            };
            try {
                const estimate = await fixture.storage.estimateIndexedDBSize(["vanishes"]);
                return [estimate, (await native.call(indexedDB)).some(db => db.name === "vanishes")];
            } finally { indexedDB.databases = native; }
        })()`), [{bytes:0, complete:true}, false]);
        assert.equal(await root.evaluate('indexedDB.databases().then(list => list.some(db => db.name === "missing"))'), false);

        assert.deepEqual(await root.evaluate(`(async () => {
            await fixture.seed("readable", 1);
            await fixture.seed("unreadable", 1);
            const open = indexedDB.open, databases = indexedDB.databases;
            indexedDB.open = function(name, ...args) {
                if (name === "unreadable") throw new DOMException("Test failure", "SecurityError");
                return open.call(this, name, ...args);
            };
            try {
                const both = await fixture.storage.estimateIndexedDBSize(["readable", "unreadable"]);
                const failed = await fixture.storage.estimateIndexedDBSize(["unreadable", "missing"]);
                const failedWithEmpty = await fixture.storage.estimateIndexedDBSize(["unreadable", "empty"]);
                indexedDB.databases = undefined;
                const unsupported = await fixture.storage.estimateIndexedDBSize(["readable"]);
                return [both, failed, failedWithEmpty, unsupported];
            } finally { indexedDB.open = open; indexedDB.databases = databases; }
        })()`), [{bytes:9, complete:false}, ...Array(3).fill({bytes:null, complete:false})]);

        // Queue one write while cursor inspection is active, then cancel a fresh scan during its first transaction.
        const results = await root.evaluate(`(async () => {
            await fixture.seed("concurrent", 3000);
            const writer = await fixture.request(indexedDB.open("concurrent"));
            const native = IDBObjectStore.prototype.openCursor;
            let write;
            IDBObjectStore.prototype.openCursor = function(...args) {
                if (this.transaction.db.name === "concurrent" && !write) {
                    const tx = writer.transaction("records", "readwrite");
                    write = fixture.request(tx.objectStore("records").put("b", 50));
                }
                return native.apply(this, args);
            };
            let full;
            try {
                full = await fixture.storage.estimateIndexedDBSize(["concurrent"]);
                await write;
            } finally { IDBObjectStore.prototype.openCursor = native; writer.close(); }
            await fixture.seed("concurrent", 3001);
            const expanded = await fixture.storage.estimateIndexedDBSize(["concurrent"]);

            const controller = new AbortController();
            IDBObjectStore.prototype.openCursor = function(...args) {
                if (this.transaction.db.name === "concurrent") queueMicrotask(() => controller.abort(new Error("test cancellation")));
                return native.apply(this, args);
            };
            let canceled;
            try {
                canceled = await fixture.capture(fixture.storage.estimateIndexedDBSize(["concurrent"], {signal:controller.signal}));
            } finally { IDBObjectStore.prototype.openCursor = native; }
            await fixture.request(indexedDB.deleteDatabase("concurrent"));
            return [full, expanded, canceled];
        })()`);
        assert.deepEqual(results, [{bytes:27000, complete:true}, {bytes:27009, complete:true}, "test cancellation"]);

        const diagnostics = await root.evaluate(`(async () => {
            const {default:page} = await import("/resources/x/pages/preferences/storage.js");
            const state = {};
            const controller = page.controller({state, ...fixture, resolver:{resolve:key => ({url:key.slice(4)})}});
            await controller.refresh();
            return state.groups.flatMap(group => group.items).filter(row => ["readable", "empty"].includes(row.name))
                .map(row => [row.name, row.sizeLabel]).sort();
        })()`);
        assert.deepEqual(diagnostics, [["empty", "0 B"], ["readable", "9 B"]]);

        assert.deepEqual(await root.evaluate(`(async () => {
            await fixture.profiles.create({id:"retire", label:"Retire"});
            const name = "xshell-preferences@retire";
            await fixture.seed(name, 1000);
            const firstCursor = Promise.withResolvers(), native = IDBObjectStore.prototype.openCursor;
            IDBObjectStore.prototype.openCursor = function(...args) {
                if (this.transaction.db.name === name) firstCursor.resolve();
                return native.apply(this, args);
            };
            try {
                const scan = fixture.capture(fixture.profiles.estimateStorage("retire"));
                await firstCursor.promise;
                await fixture.profiles.remove("retire");
                return [/does not exist|being removed/.test(await scan), (await indexedDB.databases()).some(db => db.name === name)];
            } finally { IDBObjectStore.prototype.openCursor = native; }
        })()`), [true, false]);

        // Even inspecting ownership must not create a registry that was removed externally.
        await root.evaluate('fixture.request(indexedDB.deleteDatabase("xshell-profiles"))');
        assert.match(await root.evaluate('fixture.capture(fixture.profiles.estimateStorage("default"))'), /Profiles registry/);
        assert.equal(await root.evaluate('indexedDB.databases().then(list => list.some(db => db.name === "xshell-profiles"))'), false);
    });
});

test("Chromium estimates profile storage in parallel and cancels when the Page closes", chromiumOnly, async () => {
    await withFixture(async ({root, open}) => {
        await open(root);
        await root.evaluate('fixture.profiles.create({id:"work", label:"Work"})');
        await root.evaluate(`(() => {
            fixture.estimateCalls = [];
            fixture.estimates = Promise.withResolvers();
            fixture.profiles.estimateStorage = (id, {signal}) => {
                fixture.estimateCalls.push({id, signal});
                return id === "work" ? {bytes:null, complete:false} : fixture.estimates.promise;
            };
        })()`);
        await root.evaluate(`(${mountProfilePages})()`);
        await root.evaluate('fixture.mountPage("profiles")');
        await eventually(root, 'fixture.row("work")?.children[1].textContent === "Unavailable"');
        assert.equal(await root.evaluate('document.querySelector(\'#profiles x-button[label="Calculate storage sizes"]\') === null'), true);
        assert.equal(await root.evaluate('document.querySelector(\'#profiles x-listview-column[label="Size"]\').getAttribute("label")'), "Size");
        assert.equal(await root.evaluate('fixture.row("default").children[1].textContent'), "");
        assert.deepEqual(await root.evaluate('fixture.estimateCalls.map(call => call.id)'), ["default", "work"]);
        await root.evaluate('fixture.estimates.resolve({bytes:2048, complete:true})');
        await eventually(root, 'fixture.row("default").children[1].textContent === "2.00 KiB" && fixture.row("work").children[1].textContent === "Unavailable"');
        await root.evaluate('fixture.profiles.update("work", {label:"New label"})');
        await eventually(root, 'fixture.row("work").description === "New label"');
        assert.deepEqual(await root.evaluate('fixture.estimateCalls.map(call => call.id)'), ["default", "work"]);
        assert.equal(await root.evaluate('fixture.row("work").children[1].textContent'), "Unavailable");

        await root.evaluate('fixture.estimates = Promise.withResolvers(); fixture.profiles.create({id:"new", label:"New"})');
        await eventually(root, 'fixture.estimateCalls[2]?.id === "new"');
        await root.evaluate('document.querySelector("#profiles").close()');
        assert.equal(await root.evaluate('fixture.estimateCalls[2].signal.aborted'), true);
    });
});
