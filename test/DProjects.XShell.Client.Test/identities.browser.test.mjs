import assert from "node:assert/strict";
import {once} from "node:events";
import {mkdtemp, readFile, rm} from "node:fs/promises";
import {createServer} from "node:http";
import {tmpdir} from "node:os";
import {join} from "node:path";
import test from "node:test";
import {chromiumOnly, withChromiumPage} from "./helpers/chromium.mjs";
import {firefoxOnly, withFirefoxPage} from "./helpers/firefox.mjs";

const resources = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/", import.meta.url);
const fixture = `<!doctype html><script type="module">
    import Identities from "/services/identities.js";
    import Vault from "/services/vault.js";
    import {indexedDBName} from "/utils/storage-names.js";
    window.fixture = (mount, initialProfile = "default") => {
        let scope = initialProfile, cleanup, vault;
        const events = [];
        const profiles = {get current() { return {id:scope}; }};
        const config = {app:{basePath:mount}};
        const getVault = () => vault ??= new Vault({config, services:{
            has:name => name === "profiles", resolve:() => ({current:{id:initialProfile}})
        }});
        const service = new Identities({
            config,
            bus:{emit(event, detail) { events.push({event, ...detail}); }},
            services:{
                has(name) { if (name === "profiles") return true; throw Error("Unexpected dependency " + name); },
                resolve(name) {
                    if (name === "profiles") return profiles;
                    if (name === "vault") return getVault();
                    throw Error("Unexpected dependency " + name);
                },
                addDisposable(resource) { cleanup = () => resource.dispose(); }
            }
        });
        return {service, events, getVault, dispose:cleanup, select:id => { scope = id; }, name:indexedDBName("identities", mount, initialProfile)};
    };
</script>`;

async function exerciseIdentities() {
    const {identityLifecycleName, withIdentityLifecycle} = await import("/utils/identity-lifecycle.js");
    function equal(actual, expected) {
        if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(JSON.stringify({actual, expected}));
    }
    async function rejects(work, pattern) {
        try { await work; } catch (error) {
            if (pattern.test(error.code ?? error.message)) return;
            throw error;
        }
        throw new Error("Expected rejection: " + pattern);
    }
    async function eventually(check) {
        for (let attempt = 0; attempt < 160; attempt++) {
            if (await check()) return;
            await new Promise(resolve => setTimeout(resolve, 20));
        }
        throw new Error("Condition not reached: " + check);
    }
    async function newDocument() {
        const frame = document.createElement("iframe"), ready = Promise.withResolvers();
        frame.onload = ready.resolve;
        frame.src = "/";
        document.body.append(frame);
        await ready.promise;
        return frame;
    }
    function request(pending) {
        return new Promise((resolve, reject) => {
            pending.onsuccess = () => resolve(pending.result);
            pending.onerror = () => reject(pending.error);
        });
    }
    async function raw(name, mode, action) {
        const db = await request(indexedDB.open(name));
        try {
            const transaction = db.transaction("identities", mode);
            const settled = new Promise((resolve, reject) => { transaction.oncomplete = resolve; transaction.onabort = reject; });
            const result = await request(action(transaction.objectStore("identities"), db));
            await settled;
            return result;
        } finally { db.close(); }
    }
    async function seen(fixture, ...events) {
        await eventually(() => fixture.events.length >= events.length);
        equal(fixture.events, events);
    }

    // Keep a separate document listening while the owner writes cleartext metadata with cryptography unavailable.
    const frame = await newDocument();
    const owner = fixture("/");
    const peer = frame.contentWindow.fixture("/");
    const peerInput = value => frame.contentWindow.JSON.parse(JSON.stringify(value));
    const work = frame.contentWindow.fixture("/", "work");
    const mount = frame.contentWindow.fixture("/different");
    const {service, name} = owner;
    const event = (id, action) => ({event:"identities:changed", id, action});
    const noCrypto = Object.getOwnPropertyDescriptor(crypto, "subtle");
    Object.defineProperty(crypto, "subtle", {configurable:true, get() { throw new Error("Crypto operations unavailable"); }});
    const claims = [{type:"team",value:"A"}, {type:" team ",value:""}, {type:"team",value:"B"}];
    const handle = await service.create({label:" Beta ", claims});
    const id = handle.id, first = await handle.getInfo();
    claims[0].value = "changed";
    if (noCrypto) Object.defineProperty(crypto, "subtle", noCrypto);
    else delete crypto.subtle;
    equal(Object.isFrozen(handle), true);
    equal(Object.keys(handle), ["id", "getInfo"]);
    equal(id, /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.exec(id)?.[0]);
    equal(first, {id, description:"", issuer:null, subject:null,
        claims:[{type:"team",value:"A"}, {type:" team ",value:""}, {type:"team",value:"B"}], label:"Beta",
        createdAt:first.createdAt, modifiedAt:first.createdAt, lastUsedAt:null, revision:1});
    equal((await raw(name, "readonly", (store, db) => {
        equal([db.version, [...db.objectStoreNames], store.keyPath, store.autoIncrement, store.indexNames.length], [1, ["identities"], "id", false, 0]);
        return store.get(id);
    })), first);
    first.claims[0].value = "changed snapshot";
    equal((await handle.getInfo()).claims[0].value, "A");
    await seen(peer, event(id, "created"));
    await seen(owner, event(id, "created"));
    equal(await peer.service.has(id), true);
    equal((await peer.service.get(id)).id, id);
    equal(await work.service.has(id), false);
    equal(await mount.service.has(id), false);
    equal([work.name, mount.name], ["xshell-identities@work", "/different:xshell-identities"]);
    equal([work.events, mount.events], [[], []]);
    owner.select("work");
    equal((await handle.getInfo()).id, id);
    const reloaded = await newDocument();
    const fresh = reloaded.contentWindow.fixture("/");
    equal(await fresh.service.getInfo(id), await handle.getInfo());
    fresh.dispose();
    reloaded.remove();

    // Simultaneous reads and conditional writes use the latest committed record and preserve unrelated patch fields.
    const loserOrWinner = await Promise.allSettled([
        service.update(id, {label:"Alpha"}, {expectedRevision:1}),
        peer.service.update(id, peerInput({label:"Alpha"}), peerInput({expectedRevision:1}))
    ]);
    equal(loserOrWinner.filter(outcome => outcome.status === "fulfilled").length, 1);
    equal(loserOrWinner.find(outcome => outcome.status === "rejected").reason.code, "identity-conflict");
    await Promise.all([
        service.update(id, {description:"local"}),
        peer.service.update(id, peerInput({issuer:" Example:ISSUER ", subject:"External-123"}))
    ]);
    let updated = await handle.getInfo();
    equal([updated.label, updated.description, updated.issuer, updated.subject, updated.revision, updated.createdAt],
        ["Alpha", "local", " Example:ISSUER ", "External-123", 4, first.createdAt]);
    equal(updated.modifiedAt > first.modifiedAt, true);
    equal(updated.lastUsedAt, null);
    equal(await service.update(id, {claims:updated.claims}, {expectedRevision:4}), updated);
    await rejects(service.update(id, {}, {expectedRevision:3}), /identity-conflict/);
    equal((await indexedDB.databases()).some(db => db.name.includes("vault")), false);
    await rejects(service.remove(id, {expectedRevision:3}), /identity-conflict/);
    updated = await service.update(id, {issuer:null, subject:null, claims:[...updated.claims].reverse()});
    equal([updated.issuer, updated.subject, updated.claims[0].value, updated.revision], [null, null, "B", 5]);
    const second = await service.create({label:"Alpha", issuer:"same", subject:"same"});
    const third = await service.create({label:"Alpha", issuer:"same", subject:"same"});
    const last = await service.create({label:"Zulu"});
    equal((await service.list()).map(record => record.id), [[id, second.id, third.id].sort(), last.id].flat());
    equal((await service.getInfo(id)).revision, 5);
    equal((await service.getInfo(id)).modifiedAt, updated.modifiedAt);
    const expected = [event(id, "created"), ...Array.from({length:4}, () => event(id, "updated")),
        ...[second, third, last].map(item => event(item.id, "created"))];
    await seen(peer, ...expected);
    await seen(owner, ...expected);

    // Native aborted writes and insert collisions preserve committed storage and emit no mutation.
    const put = IDBObjectStore.prototype.put, randomUUID = crypto.randomUUID;
    try {
        crypto.randomUUID = () => id;
        await rejects(service.create({label:"Collision"}), /transaction failed/);
        IDBObjectStore.prototype.put = function(value) {
            const pending = put.call(this, value);
            pending.onsuccess = () => this.transaction.abort();
            return pending;
        };
        await rejects(service.update(id, {label:"Aborted"}), /transaction failed/);
    } finally { IDBObjectStore.prototype.put = put; crypto.randomUUID = randomUUID; }
    equal(await handle.getInfo(), updated);
    await seen(peer, ...expected);
    await seen(owner, ...expected);

    // A worker waits for exclusive admission and publishes one committed event per live document.
    const entered = Promise.withResolvers(), release = Promise.withResolvers();
    const holding = withIdentityLifecycle(name, "shared", undefined, async () => {
        entered.resolve();
        await release.promise;
    });
    await entered.promise;
    const removing = peer.service.remove(id, peerInput({expectedRevision:5}));
    try {
        await eventually(async () => (await navigator.locks.query()).pending.some(lock =>
            lock.name === identityLifecycleName(name) && lock.mode === "exclusive"));
        equal(await service.has(id), true);
        equal([peer.events, owner.events], [expected, expected]);
        owner.dispose();
    } finally { release.resolve(); }
    await Promise.all([holding, removing]);
    await seen(peer, ...expected, event(id, "removed"));
    equal(owner.events, expected);
    equal(await peer.getVault().ready(), "uninitialized");
    await rejects(handle.getInfo(), /identity-context-invalid/);
    equal(await peer.service.get(id), undefined);
    equal(await peer.service.has(id), false);
    await rejects(peer.service.update(id, peerInput({})), /identity-not-found/);
    await rejects(peer.service.remove(id), /identity-not-found/);
    const old = await peer.service.get(last.id);
    await peer.service.remove(last.id, peerInput({expectedRevision:1}));
    equal(await old.getInfo(), undefined);
    equal([work.events, mount.events], [[], []]);

    // Missing coordination fails before opening a database.
    const unavailable = fixture("/unavailable");
    try {
        Object.defineProperty(navigator, "locks", {configurable:true, value:undefined});
        await rejects(unavailable.service.list(), /requires Web Locks/);
    } finally { delete navigator.locks; unavailable.dispose(); }
    equal((await indexedDB.databases()).some(db => db.name === unavailable.name), false);

    // Corrupt records and incompatible schemas remain intact and visible as failures.
    const secondInfo = await peer.service.getInfo(second.id);
    await raw(name, "readwrite", store => store.put({...secondInfo, modifiedAt:"2026-02-31T00:00:00.000Z"}));
    await rejects(peer.service.list(), /identity-record-invalid/);
    await rejects(peer.service.remove(second.id), /identity-record-invalid/);
    equal((await raw(name, "readonly", store => store.get(second.id))).modifiedAt, "2026-02-31T00:00:00.000Z");
    await raw(name, "readwrite", store => store.put({...secondInfo, revision:Number.MAX_SAFE_INTEGER}));
    await rejects(peer.service.update(second.id, peerInput({label:"Overflow"})), /revision limit/);
    for (const [path, version, storeName, keyPath] of [["/wrong-store", 1, "unexpected", null],
        ["/wrong-key", 1, "identities", "unexpected"], ["/newer", 2, "unexpected", null]]) {
        const incompatible = fixture(path);
        const pending = indexedDB.open(incompatible.name, version);
        pending.onupgradeneeded = () => pending.result.createObjectStore(storeName, {keyPath});
        (await request(pending)).close();
        await rejects(incompatible.service.list(), /identity-schema-unsupported/);
        const db = await request(indexedDB.open(incompatible.name));
        equal([db.version, [...db.objectStoreNames], db.transaction(storeName).objectStore(storeName).keyPath], [version, [storeName], keyPath]);
        db.close();
        incompatible.dispose();
    }
    for (const runtime of [peer, work, mount]) runtime.dispose();
    frame.remove();
    return "passed";
}

async function exerciseVaultOwnership() {
    const [{identityLifecycleName}, {maintainStorage}, {indexedDBName}] = await Promise.all([
        import("/utils/identity-lifecycle.js"), import("/utils/storage-maintenance.js"), import("/utils/storage-names.js")
    ]);
    function equal(left, right) {
        if (JSON.stringify(left) !== JSON.stringify(right)) throw new Error(JSON.stringify({left, right}));
    }
    async function rejects(work, pattern) {
        try { await work; } catch (error) {
            if (pattern.test(error.code ?? error.message)) return;
            throw error;
        }
        throw new Error("Expected rejection: " + pattern);
    }
    async function lockState(state, name, mode) {
        for (let attempt = 0; attempt < 160; attempt++) {
            if ((await navigator.locks.query())[state].some(lock => lock.name === name && lock.mode === mode)) return;
            await new Promise(resolve => setTimeout(resolve, 20));
        }
        throw new Error(`Missing ${state} ${mode} lock ${name}`);
    }
    function holdDatabase(name) {
        const entered = Promise.withResolvers(), release = Promise.withResolvers();
        const done = navigator.locks.request(name, async () => { entered.resolve(); await release.promise; });
        return {entered:entered.promise, release:release.resolve, done};
    }
    const mount = "/phase-2", runtime = fixture(mount);
    const {service, name} = runtime, vault = runtime.getVault();
    const lifecycle = identityLifecycleName(name), vaultName = indexedDBName("vault", mount);
    const password = "phase two synthetic password";
    await vault.initialize({password});

    // Both documents select the same authored owner through the real worker and compound indexes.
    const frame = document.createElement("iframe"), ready = Promise.withResolvers();
    frame.onload = ready.resolve;
    frame.src = "/";
    document.body.append(frame);
    await ready.promise;
    const peer = frame.contentWindow.fixture(mount);
    const peerVault = peer.getVault(), peerOptions = id => frame.contentWindow.JSON.parse(JSON.stringify({identityId:id}));
    const first = await service.create({label:"First"}), second = await service.create({label:"Second"});
    const missing = crypto.randomUUID(), file = new Uint8Array([0x30, 0x00]);
    const scopes = [null, first.id, second.id].map(identityId => ({identityId}));
    const collections = [
        ["secrets", (name, options) => vault.secrets.set(name, options?.identityId ?? "local", options)],
        ["keys", (name, options) => vault.keys.create(name, options)],
        ["certificates", (name, options) => vault.certificates.import(name, file, {type:"public", format:"der", fileName:"fixture.der", ...options})]
    ];
    for (const [kind, create] of collections) {
        const api = vault[kind];
        await create("default");
        for (const scope of scopes) await create("shared", scope);
        equal(await peerVault[kind].has("shared", peerOptions(first.id)), true);
        equal((await api.getInfo("shared")).identityId, null);
        equal((await api.getInfo("shared", scopes[1])).identityId, first.id);
        equal((await api.list()).map(({name}) => name), ["default", "shared"]);
        equal((await api.list(scopes[2])).map(({identityId}) => identityId), [second.id]);
        equal((await api.list({all:true})).map(({identityId}) => identityId).sort(), [null, null, first.id, second.id].sort());
        await rejects(create("missing", {identityId:missing}), /identity-not-found/);
        await rejects(create("invalid", {identityId:""}), /UUID/);
        await rejects(api.list({all:true, identityId:null}), /single ownership selector/);
        await rejects(api.has("shared", {all:true}), /unknown property/);
        if (kind === "secrets") {
            await api.set("shared", 42, scopes[1]);
            equal(await api.get("shared", scopes[1]), 42);
            equal(await api.get("shared"), "local");
            if (!(await api.getInfo("shared", scopes[1])).lastUsedAt) throw new Error("Secret usage was not recorded.");
        } else {
            await rejects(create("shared", scopes[1]), /already exists/);
            await rejects(api.update("shared", {identityId:second.id}, scopes[1]), /unknown/);
            await api.update("shared", {label:"Edited"}, scopes[1]);
            equal((await api.getInfo("shared", scopes[1])).label, "Edited");
        }
        await create("collision", scopes[1]);
        await rejects(api.rename("shared", "collision", scopes[1]), /already exists/);
        await api.rename("shared", "default", scopes[1]);
        equal(await api.has("shared", scopes[1]), false);
        equal((await api.getInfo("default", scopes[1])).identityId, first.id);
        const soleOwner = await service.create({label:kind});
        await create("only", {identityId:soleOwner.id});
        await rejects(service.remove(soleOwner.id), /identity-owned-resources/);
        await api.remove("only", {identityId:soleOwner.id});
        await service.remove(soleOwner.id);
    }
    const message = new Uint8Array([1, 2, 3]);
    const signature = await vault.keys.sign("default", message, scopes[1]);
    equal(await vault.keys.verify("default", message, signature, scopes[1]), true);
    equal(await vault.keys.verify("default", message, signature), false);
    await vault.lock();
    equal(await vault.secrets.has("shared"), true);
    await rejects(vault.secrets.has("default", scopes[1]), /locked/);
    await rejects(vault.secrets.get("default", {...scopes[1], interactive:false}), /locked/);
    await rejects(service.remove(first.id), /locked/);
    await vault.unlock({password});
    await rejects(service.remove(first.id, {expectedRevision:2}), /identity-conflict/);

    // Force both orderings with actual registry and lifecycle locks across two documents.
    const createFirst = await service.create({label:"Creation first"});
    let gate = holdDatabase(name);
    await gate.entered;
    const creating = vault.secrets.set("race", "saved", {identityId:createFirst.id});
    try {
        await lockState("held", lifecycle, "shared");
        const removing = rejects(peer.service.remove(createFirst.id), /identity-owned-resources/);
        await lockState("pending", lifecycle, "exclusive");
        gate.release();
        await Promise.all([creating, removing, gate.done]);
    } finally { gate.release(); }
    const removeFirst = await service.create({label:"Removal first"});
    gate = holdDatabase(name);
    await gate.entered;
    const removing = peer.service.remove(removeFirst.id);
    try {
        await lockState("held", lifecycle, "exclusive");
        const missingOwner = rejects(vault.secrets.set("race", "cannot commit", {identityId:removeFirst.id}), /identity-not-found/);
        await lockState("pending", lifecycle, "shared");
        gate.release();
        await Promise.all([removing, missingOwner, gate.done]);
    } finally { gate.release(); }

    // Stop the worker while it waits on Identity storage, and observe the Vault restart barrier before releasing that storage.
    gate = holdDatabase(name);
    const maintenanceEntered = Promise.withResolvers(), completeMaintenance = Promise.withResolvers();
    const preparing = new AbortController();
    await gate.entered;
    const cancelled = rejects(vault.secrets.set("pending", "cannot commit", scopes[1]), /connection was lost|cancelled/);
    let maintenance;
    try {
        await lockState("pending", name, "shared");
        maintenance = maintainStorage([name, vaultName], preparing.signal, async () => {
            maintenanceEntered.resolve();
            await completeMaintenance.promise;
        }, () => new Error("Maintenance failed."), {vault:vaultName, identities:name});
        await lockState("held", vaultName, "exclusive");
        await lockState("held", lifecycle, "exclusive");
        await lockState("pending", name, "exclusive");
        await cancelled;
        gate.release();
        await maintenanceEntered.promise;
        preparing.abort();
        await rejects(runtime.getVault().ready(), /Incompatible Vault worker|connection was lost/);
        completeMaintenance.resolve();
        await maintenance;
        equal(await vault.ready(), "locked");
        await vault.unlock({password});
        equal(await vault.secrets.has("pending", scopes[1]), false);
    } finally {
        gate.release();
        completeMaintenance.resolve();
        await Promise.allSettled([maintenance, gate.done, cancelled]);
    }

    // Both an expired and a cancelled preparation leave storage intact and release their barriers.
    for (const cancel of [true, false]) {
        gate = holdDatabase(name);
        const abort = new AbortController();
        await gate.entered;
        const reason = cancel ? /cancelled preparation/ : /timed out preparing storage/;
        const attempt = rejects(maintainStorage([name, vaultName], abort.signal, () => {
            throw new Error("Unexpected maintenance writes.");
        }, () => new Error("timed out preparing storage"), {vault:vaultName, identities:name}), reason);
        try {
            await lockState("pending", name, "exclusive");
            if (cancel) abort.abort(new Error("cancelled preparation"));
            await attempt;
        } finally { gate.release(); }
        await gate.done;
        equal(await vault.ready(), "locked");
        await vault.unlock({password});
        equal(await vault.secrets.get("default", scopes[1]), 42);
    }
    runtime.dispose();
    peer.dispose();
    frame.remove();
    return "passed";
}

for (const [name, options] of [["Chromium", chromiumOnly], ["Firefox", firefoxOnly]]) {
    test(`${name} runs Identity transactions, notifications and lifecycle coordination in native storage`, {...options, timeout:60_000}, async t => {
        const server = createServer(async (req, res) => {
            if (req.url === "/") return res.writeHead(200, {"Content-Type":"text/html"}).end(fixture);
            if (!/^\/[\w./-]+\.js$/u.test(req.url)) return res.writeHead(404).end();
            try { res.writeHead(200, {"Content-Type":"text/javascript"}).end(await readFile(new URL(req.url.slice(1), resources))); }
            catch { res.destroy(); }
        });
        const temp = await mkdtemp(join(tmpdir(), "xshell-identities-browser-"));
        try {
            server.listen(0, "127.0.0.1");
            await once(server, "listening");
            const url = "http://127.0.0.1:" + server.address().port + "/";
            const run = async page => {
                for (let attempt = 0; attempt < 80 && !await page.evaluate("typeof fixture === 'function'"); attempt++) {
                    await new Promise(resolve => setTimeout(resolve, 50));
                }
                if (!await page.evaluate("!!(navigator.locks && indexedDB && crypto.randomUUID && globalThis.BroadcastChannel && globalThis.SharedWorker)")) {
                    return t.skip("Browser lacks native Identity storage coordination capabilities.");
                }
                assert.equal(await page.evaluate(`(${exerciseIdentities})().catch(error => String(error) + "\\n" + error.stack)`), "passed");
                assert.equal(await page.evaluate(`(${exerciseVaultOwnership})().catch(error => String(error) + "\\n" + error.stack)`), "passed");
            };
            const profile = join(temp, "profile");
            if (name === "Firefox") await withFirefoxPage(profile, url, run);
            else await withChromiumPage(profile, async page => {
                await page.send("Page.navigate", {url});
                await run(page);
            });
        } finally {
            server.close();
            await rm(temp, {recursive:true, force:true, maxRetries:8, retryDelay:100});
        }
    });
}
