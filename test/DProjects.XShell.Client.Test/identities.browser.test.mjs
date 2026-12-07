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
    import {indexedDBName} from "/utils/storage-names.js";
    window.fixture = (mount, initialProfile = "default") => {
        let scope = initialProfile, cleanup;
        const events = [];
        const profiles = {get current() { return {id:scope}; }};
        const service = new Identities({
            config:{app:{basePath:mount}},
            bus:{emit(event, detail) { events.push({event, ...detail}); }},
            services:{
                has(name) { if (name === "profiles") return true; throw Error("Unexpected dependency " + name); },
                resolve(name) { if (name === "profiles") return profiles; throw Error("Unexpected dependency " + name); },
                addDisposable(resource) { cleanup = () => resource.dispose(); }
            }
        });
        return {service, events, dispose:cleanup, select:id => { scope = id; }, name:indexedDBName("identities", mount, initialProfile)};
    };
</script>`;

async function exerciseIdentities() {
    const [{identityLifecycleName, withIdentityLifecycle}, {maintainStorage}] = await Promise.all([
        import("/utils/identity-lifecycle.js"), import("/utils/storage-maintenance.js")
    ]);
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

    // Hold a real deletion transaction open across disposal, queued maintenance and later admission.
    const entered = Promise.withResolvers(), releaseMaintenance = Promise.withResolvers();
    const remove = IDBObjectStore.prototype.delete;
    let continueDeletion = true;
    IDBObjectStore.prototype.delete = function(key) {
        const pending = remove.call(this, key);
        const keepAlive = () => { if (continueDeletion) this.get(key).onsuccess = keepAlive; };
        pending.onsuccess = () => { keepAlive(); entered.resolve(); };
        return pending;
    };
    const removing = rejects(service.remove(id, {expectedRevision:5}), /identity-context-invalid/);
    try {
        await entered.promise;
        const lifecycle = identityLifecycleName(name);
        const {held} = await navigator.locks.query();
        equal(held.some(lock => lock.name === lifecycle && lock.mode === "exclusive"), true);
        equal(held.some(lock => lock.name === name && lock.mode === "shared"), true);
        let ownerAdmitted = false, maintained = false, readFinished = false;
        const otherOwner = withIdentityLifecycle(name, "shared", undefined, () => { ownerAdmitted = true; });
        await withIdentityLifecycle(work.name, "exclusive", undefined, () => {});
        const maintenance = maintainStorage([name], undefined, async () => {
            maintained = true;
            await releaseMaintenance.promise;
        }, () => new Error("Maintenance failed."));
        await eventually(async () => (await navigator.locks.query()).pending.some(lock => lock.name === name && lock.mode === "exclusive"));
        const lateRead = peer.service.getInfo(id).then(value => { readFinished = true; return value; });
        owner.dispose();
        equal([maintained, ownerAdmitted, readFinished], [false, false, false]);
        equal([peer.events, owner.events], [expected, expected]);
        continueDeletion = false;
        await removing;
        await otherOwner;
        await eventually(() => maintained);
        equal(readFinished, false);
        releaseMaintenance.resolve();
        await maintenance;
        equal(await lateRead, undefined);
        await seen(peer, ...expected, event(id, "removed"));
        equal(owner.events, expected);
    } finally {
        continueDeletion = false;
        releaseMaintenance.resolve();
        IDBObjectStore.prototype.delete = remove;
    }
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
        await rejects(unavailable.service.remove(id), /requires Web Locks/);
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
    if ((await indexedDB.databases()).some(db => db.name.includes("vault"))) throw new Error("Vault storage was opened.");
    for (const runtime of [peer, work, mount]) runtime.dispose();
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
                if (!await page.evaluate("!!(navigator.locks && indexedDB && crypto.randomUUID && globalThis.BroadcastChannel)")) {
                    return t.skip("Browser lacks native Identity storage coordination capabilities.");
                }
                assert.equal(await page.evaluate(`(${exerciseIdentities})().catch(error => String(error) + "\\n" + error.stack)`), "passed");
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
