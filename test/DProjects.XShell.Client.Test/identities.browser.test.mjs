import assert from "node:assert/strict";
import {once} from "node:events";
import {mkdtemp, readFile, rm} from "node:fs/promises";
import {createServer} from "node:http";
import {tmpdir} from "node:os";
import {join} from "node:path";
import test from "node:test";
import {chromiumOnly, withChromiumPage} from "./helpers/chromium.mjs";
import {firefoxOnly, withFirefoxPage} from "./helpers/firefox.mjs";
import {managedFixtureHandle, managedVaultFixture, withTestIdentityProvider} from "./fixtures/identity-provider.mjs";

const resources = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/", import.meta.url);
const fixture = `<!doctype html><script type="module">
    import Identities from "/services/identities/identities.js";
    import Profiles from "/services/profiles/profiles.js";
    import Vault, {accessIdentityResource} from "/services/vault/vault.js";
    import {isResourceMutation, resourceOptionSpecs} from "/services/vault/protocol.js";
    import {indexedDBName} from "/utils/storage-names.js";
    const withTestIdentityProvider = (${withTestIdentityProvider});
    const managedVaultFixture = (${managedVaultFixture});
    const managedFixtureHandle = (${managedFixtureHandle});
    window.openProfiles = async mount => {
        const profiles = new Profiles({config:{app:{basePath:mount}}});
        await profiles.init();
        return profiles;
    };
    window.fixture = (mount, initialProfile = "default", authenticate, admitted) => {
        let scope = initialProfile, vault, resolutions = 0;
        const events = [];
        const profiles = admitted ?? {get current() { return {id:scope}; }};
        const config = {app:{basePath:mount}};
        const getVault = () => vault ??= new Vault({config, services:{
            has:name => name === "profiles" || (name === "dialog" && Boolean(authenticate)),
            resolve(name) {
                if (name === "profiles") return admitted ?? {current:{id:initialProfile}};
                if (name === "dialog" && authenticate) return {open:authenticate};
                throw Error("Service not found: " + name);
            }
        }}, authenticate && {pageUnlock:"/unlock.js"});
        const {service, manage} = withTestIdentityProvider(Identities, {
            config,
            bus:{emit(event, detail) { events.push({event, ...detail}); }},
            services:{
                has(name) { if (name === "profiles") return true; throw Error("Unexpected dependency " + name); },
                resolve(name) {
                    if (name === "profiles") return profiles;
                    if (name === "vault") { resolutions++; return getVault(); }
                    throw Error("Unexpected dependency " + name);
                }
            }
        });
        const update = (id, fields, options) => manage(id, identity => identity.update(fields, options));
        for (const method of ["create", "get", "getByName"]) {
            const read = service[method].bind(service);
            service[method] = async (...args) => managedFixtureHandle(await read(...args), manage);
        }
        service.update = update;
        const open = () => managedVaultFixture(getVault(), manage, undefined, config, initialProfile);
        const workflows = [];
        const hold = async id => {
            const ready = Promise.withResolvers(), end = Promise.withResolvers();
            workflows.push(end.resolve);
            void manage(id, async identity => { ready.resolve(identity); await end.promise; }).catch(ready.reject);
            return ready.promise;
        };
        const dispose = () => { service.dispose(); workflows.forEach(end => end()); };
        return {service, events, getVault:open, hold, dispose, resolutions:() => resolutions,
            select:id => { scope = id; }, name:indexedDBName("identities", mount, initialProfile)};
    };
</script>`;

async function raceIdentityName(page, peer) {
    // Use two native top-level browsing contexts and keep both writes pending at once.
    for (const tab of [page, peer]) {
        for (let attempt = 0; attempt < 80 && !await tab.evaluate("typeof fixture === 'function'"); attempt++) {
            await new Promise(resolve => setTimeout(resolve, 50));
        }
        await tab.evaluate('void (globalThis.racing = fixture("/name-race").service)');
    }
    try {
        const results = await Promise.all([page, peer].map(tab => tab.evaluate(
            'racing.create({name:"contended", label:"Same name"}).then(handle => ({id:handle.id}), error => ({code:error.code}))')));
        assert.deepEqual(results.filter(result => !result.id), [{code:"identity-name-conflict"}]);
        const [{id}] = results.filter(result => result.id);
        assert.deepEqual(await page.evaluate("racing.list().then(items => items.map(item => item.id))"), [id]);
        assert.equal(await peer.evaluate('racing.getByName("contended").then(handle => handle.id)'), id);
    } finally { await Promise.all([page, peer].map(tab => tab.evaluate("racing.dispose()"))); }
}

async function exerciseIdentities() {
    const {identityLifecycleName, withIdentityLifecycle} = await import("/utils/identity.js");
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
    const handle = await service.create({name:"beta", label:" Beta ", claims});
    const id = handle.id, first = await handle.getInfo();
    claims[0].value = "changed";
    if (noCrypto) Object.defineProperty(crypto, "subtle", noCrypto);
    else delete crypto.subtle;
    equal(Object.isFrozen(handle), true);
    equal(Object.keys(handle), ["id", "getInfo", "secrets", "keys", "certificates", "connections"]);
    equal(id, /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.exec(id)?.[0]);
    equal(first, {id, name:"beta", description:"", issuer:null, subject:null,
        claims:[{type:"team",value:"A"}, {type:" team ",value:""}, {type:"team",value:"B"}], label:"Beta",
        provider:"manual", createdAt:first.createdAt, modifiedAt:first.createdAt, lastUsedAt:null, revision:1});
    equal((await raw(name, "readonly", (store, db) => {
        equal([db.version, [...db.objectStoreNames], store.keyPath, store.autoIncrement, store.indexNames.length], [3, ["identities"], "id", false, 1]);
        const index = store.index("name");
        equal([index.name, index.keyPath, index.unique, index.multiEntry], ["name", "name", true, false]);
        return index.get("beta");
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
    for (const [runtime, options] of [[work, {name:"beta"}], [mount, {name:"beta", label:""}]]) {
        const scoped = await runtime.service.create(peerInput(options));
        equal(scoped.id === id, false);
        equal((await runtime.service.getByName("beta")).id, scoped.id);
        equal((await scoped.getInfo()).label, "");
        equal(runtime.events.length, 1);
    }
    equal((await service.getByName("beta")).id, id);
    equal(await service.getByName("unknown"), undefined);
    equal(owner.resolutions(), 0);
    await rejects(service.create({name:"beta", label:"Already used"}), /identity-name-conflict/);
    for (const name of ["beta", "another-name"]) await rejects(service.update(id, {name}), /unknown fields/);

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
    equal(await (await service.getByName("beta")).getInfo(), updated);
    const second = await service.create({name:"alpha-1", label:"Alpha", issuer:"same", subject:"same"});
    const third = await service.create({name:"alpha-2", label:"Alpha", issuer:"same", subject:"same"});
    const last = await service.create({name:"zulu"});
    equal((await service.list()).map(record => [record.id, record.label]), [[second.id, "Alpha"], [third.id, "Alpha"], [id, "Alpha"], [last.id, ""]]);
    const cleared = await service.update(third.id, {label:""});
    equal([(await third.getInfo()).label, cleared.label], ["", ""]);
    equal((await service.getInfo(id)).revision, 5);
    equal((await service.getInfo(id)).modifiedAt, updated.modifiedAt);
    const expected = [event(id, "created"), ...Array.from({length:4}, () => event(id, "updated")),
        ...[second, third, last].map(item => event(item.id, "created")), event(third.id, "updated")];
    await seen(peer, ...expected);
    await seen(owner, ...expected);

    // Native aborted writes and insert collisions preserve committed storage and emit no mutation.
    const put = IDBObjectStore.prototype.put, randomUUID = crypto.randomUUID;
    try {
        crypto.randomUUID = () => id;
        await rejects(service.create({name:"collision", label:"Collision"}), /identity-id-conflict/);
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
    const old = await peer.service.getByName("zulu");
    await peer.service.remove(last.id, peerInput({expectedRevision:1}));
    equal(await peer.service.getByName("zulu"), undefined);
    const replacement = await peer.service.create(peerInput({name:"zulu", label:"Replacement"}));
    equal(replacement.id === old.id, false);
    equal((await peer.service.getByName("zulu")).id, replacement.id);
    equal(await old.getInfo(), undefined);
    await peer.getVault().initialize(peerInput({password:"Synthetic name reuse fixture"}));
    await rejects(old.secrets.list(peerInput({interactive:false})), /identity-not-found/);
    equal([work.events.length, mount.events.length], [1, 1]);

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
    for (const [path, version, storeName, keyPath, indexes = []] of [
        ["/version-one", 1, "identities", "id"], ["/wrong-store", 2, "unexpected", null], ["/wrong-key", 2, "identities", "unexpected"],
        ["/newer", 4, "identities", "id"], ["/missing-index", 2, "identities", "id"],
        ["/wrong-index-name", 2, "identities", "id", [["other", "name", {unique:true}]]],
        ["/wrong-index-key", 2, "identities", "id", [["name", ["name"], {unique:true}]]],
        ["/nonunique-index", 2, "identities", "id", [["name", "name", {}]]],
        ["/multientry-index", 2, "identities", "id", [["name", "name", {unique:true, multiEntry:true}]]],
        ["/extra-index", 2, "identities", "id", [["name", "name", {unique:true}], ["extra", "label", {}]]]
    ]) {
        const incompatible = fixture(path);
        const pending = indexedDB.open(incompatible.name, version);
        pending.onupgradeneeded = () => {
            const store = pending.result.createObjectStore(storeName, {keyPath});
            for (const index of indexes) store.createIndex(...index);
            if (version === 1) store.add({id, label:"Legacy record"});
        };
        (await request(pending)).close();
        await rejects(incompatible.service.list(), /identity-schema-unsupported/);
        const db = await request(indexedDB.open(incompatible.name));
        equal([db.version, [...db.objectStoreNames], db.transaction(storeName).objectStore(storeName).keyPath], [version, [storeName], keyPath]);
        db.close();
        if (version === 1) equal(await raw(incompatible.name, "readonly", store => store.get(id)), {id, label:"Legacy record"});
        incompatible.dispose();
    }
    for (const runtime of [peer, work, mount]) runtime.dispose();
    frame.remove();
    return "passed";
}

async function exerciseVaultOwnership() {
    const [{identityLifecycleName}, {maintainStorage}, {indexedDBName}] = await Promise.all([
        import("/utils/identity.js"), import("/utils/storage-maintenance.js"), import("/utils/storage-names.js")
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
    const first = await service.create({name:"first", label:"First"}), second = await service.create({name:"second", label:"Second"});
    const missing = crypto.randomUUID(), file = new Uint8Array([0x30, 0x00]);
    const firstScope = {identityId:first.id}, secondScope = {identityId:second.id};
    const collections = [
        ["secrets", (name, options) => vault.secrets.set(name, options?.identityId ?? "local", options)],
        ["keys", (name, options) => vault.keys.create(name, options)],
        ["certificates", (name, options) => vault.certificates.import(name, file, {type:"public", format:"der", fileName:"fixture.der", ...options})]
    ];
    for (const [kind, create] of collections) {
        const api = vault[kind];
        await rejects(create("default"), /Identity UUID/);
        for (const scope of [firstScope, secondScope]) await create("shared", scope);
        equal(await peerVault[kind].has("shared", peerOptions(first.id)), true);
        equal((await api.getInfo("shared", firstScope)).identityId, first.id);
        equal((await api.list(firstScope)).map(({name}) => name), ["shared"]);
        equal((await api.list(secondScope)).map(({identityId}) => identityId), [second.id]);
        await rejects(create("missing", {identityId:missing}), /identity-not-found/);
        await rejects(create("invalid", {identityId:""}), /UUID/);
        await rejects(api.list({all:true, identityId:null}), /Identity UUID/);
        await rejects(api.has("shared", {all:true}), /supported properties|Identity UUID/);
        const original = await api.getInfo("shared", firstScope);
        if (kind === "secrets") {
            await rejects(create("shared", {...firstScope, createOnly:true}), /already exists/);
            await api.set("shared", 42, firstScope);
            equal(await api.get("shared", firstScope), 42);
            equal(await api.get("shared", secondScope), second.id);
            if (!(await api.getInfo("shared", firstScope)).lastUsedAt) throw new Error("Secret usage was not recorded.");
        } else {
            await rejects(create("shared", firstScope), /already exists/);
            await rejects(api.update("shared", {identityId:second.id}, firstScope), /unknown/);
            await api.update("shared", {label:"Edited"}, firstScope);
            equal((await api.getInfo("shared", firstScope)).label, "Edited");
        }
        equal(typeof api.rename, "undefined");
        const edited = await api.getInfo("shared", firstScope);
        equal([edited.id, edited.name, edited.identityId], [original.id, "shared", first.id]);
        await create("default", firstScope);
        equal((await api.getInfo("default", firstScope)).identityId, first.id);
        const soleOwner = await service.create({name:kind, label:kind});
        await create("only", {identityId:soleOwner.id});
        await rejects(service.remove(soleOwner.id), /identity-owned-resources/);
        await api.remove("only", {identityId:soleOwner.id});
        await service.remove(soleOwner.id);
    }
    const message = new Uint8Array([1, 2, 3]);
    const signature = await vault.keys.sign("default", message, firstScope);
    equal(await vault.keys.verify("default", message, signature, firstScope), true);
    await vault.keys.create("default", secondScope);
    equal(await vault.keys.verify("default", message, signature, secondScope), false);
    await vault.lock();
    await rejects(vault.secrets.has("shared", secondScope), /locked/);
    await rejects(vault.secrets.has("default", firstScope), /locked/);
    await rejects(vault.secrets.get("default", {...firstScope, interactive:false}), /locked/);
    await rejects(service.remove(first.id), /locked/);
    await vault.unlock({password});
    await rejects(service.remove(first.id, {expectedRevision:2}), /identity-conflict/);

    const cascaded = await service.create({name:"cascade-fixture"});
    for (const [, create] of collections) await create("shared", {identityId:cascaded.id});
    await service.remove(cascaded.id, {cascade:true, expectedRevision:1});
    equal(await peer.service.has(cascaded.id), false);
    for (const [collection] of collections) {
        await rejects(peerVault[collection].list(peerOptions(cascaded.id)), /identity-not-found/);
        const remaining = await peerVault[collection].list(peerOptions(second.id));
        equal((await vault.orphans.list({collection})).some(record => record.identityId === cascaded.id), false);
        equal(remaining.some(record => record.identityId === second.id && record.name === "shared"), true);
    }
    equal(await vault.secrets.get("shared", secondScope), second.id);

    // Force both orderings with actual registry and lifecycle locks across two documents.
    const createFirst = await service.create({name:"creation-first", label:"Creation first"});
    const creationScope = await runtime.hold(createFirst.id);
    let gate = holdDatabase(name);
    await gate.entered;
    const creating = creationScope.secrets.set("race", "saved", {interactive:false});
    try {
        await lockState("held", lifecycle, "shared");
        const removing = rejects(peer.service.remove(createFirst.id), /identity-owned-resources/);
        await lockState("pending", lifecycle, "exclusive");
        gate.release();
        await Promise.all([creating, removing, gate.done]);
    } finally { gate.release(); }
    const removeFirst = await service.create({name:"removal-first", label:"Removal first"});
    const removalScope = await runtime.hold(removeFirst.id);
    gate = holdDatabase(name);
    await gate.entered;
    const removing = peer.service.remove(removeFirst.id);
    try {
        await lockState("held", lifecycle, "exclusive");
        const missingOwner = rejects(removalScope.secrets.set("race", "cannot commit", {interactive:false}), /identity-not-found/);
        await lockState("pending", lifecycle, "shared");
        gate.release();
        await Promise.all([removing, missingOwner, gate.done]);
    } finally { gate.release(); }

    // Stop the worker while it waits on Identity storage, and observe the Vault restart barrier before releasing that storage.
    const stoppedScope = await runtime.hold(second.id);
    gate = holdDatabase(name);
    const maintenanceEntered = Promise.withResolvers(), completeMaintenance = Promise.withResolvers();
    const preparing = new AbortController();
    await gate.entered;
    const cancelled = rejects(stoppedScope.secrets.set("pending", "cannot commit", {interactive:false}), /connection was lost|cancelled/);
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
        await rejects(runtime.getVault().ready(), /vault-worker-incompatible|connection was lost/);
        completeMaintenance.resolve();
        await maintenance;
        equal(await vault.ready(), "locked");
        await vault.unlock({password});
        equal(await vault.secrets.has("pending", firstScope), false);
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
        equal(await vault.secrets.get("shared", firstScope), 42);
    }
    runtime.dispose();
    peer.dispose();
    frame.remove();
    return "passed";
}

async function exerciseConnectionOwnership() {
    const [{replaceIdentityStorage}, {indexedDBName}, {VERSION}] = await Promise.all([
        import("/services/identities/replacement.js"), import("/utils/storage-names.js"),
        import("/services/vault/protocol.js")
    ]);
    function equal(actual, expected) {
        if (actual !== expected) throw new Error(JSON.stringify({actual, expected}));
    }
    async function waitForRequest(path) {
        for (let attempt = 0; attempt < 160; attempt++) {
            if ((await fetch("/connection-state?path=" + encodeURIComponent(path))).status === 204) return;
            await new Promise(resolve => setTimeout(resolve, 20));
        }
        throw new Error("Missing browser network request " + path);
    }
    const mount = "/phase-3", runtime = fixture(mount);
    const {service, name} = runtime, vault = runtime.getVault();
    const vaultName = indexedDBName("vault", mount);
    const {identityLifecycleName} = await import("/utils/identity.js");
    const lifecycle = identityLifecycleName(name);
    const password = "phase three synthetic password";
    globalThis.connectionTestStage = "initialize";
    await vault.initialize({password});

    // Both contexts operate on native ownership indexes in the same worker.
    const frame = document.createElement("iframe"), ready = Promise.withResolvers();
    frame.onload = ready.resolve;
    frame.src = "/";
    document.body.append(frame);
    globalThis.connectionTestStage = "second document";
    await ready.promise;
    const peer = frame.contentWindow.fixture(mount), peerVault = peer.getVault();
    const [first, second, draft] = await Promise.all([["first", "First"], ["second", "Second"], ["draft", "Draft"]].map(([name, label]) => service.create({name, label})));
    const realm = location.origin + "/connection-test/";
    const options = identityId => ({identityId, realm, authType:"httpBasic", authInfo:{username:"test", password:"fixture"}});
    const peerValue = value => frame.contentWindow.JSON.parse(JSON.stringify(value));
    const writeOwner = change => new Promise((resolve, reject) => {
        const open = indexedDB.open(name);
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
            const database = open.result;
            const transaction = database.transaction("identities", "readwrite");
            transaction.oncomplete = () => { database.close(); resolve(); };
            transaction.onabort = () => { database.close(); reject(transaction.error); };
            change(transaction.objectStore("identities"));
        };
    });
    try {
        globalThis.connectionTestStage = "single-owner routing";
        await vault.connections.create("service", options(first.id));
        equal((await peerVault.connections.list(peerValue({identityId:first.id}))).length, 1);
        equal((await vault.connections.fetch(realm)).status, 204);
        globalThis.connectionTestStage = "cross-context routing";
        await peerVault.connections.create("service", peerValue(options(second.id)));
        equal(await vault.connections.fetch(realm).catch(error => error.code), "connection-ambiguous");
        equal((await second.connections.fetch(realm, {connection:"second:service"})).status, 204);
        // Simulate separate owner storage with the original authenticated Connection bytes still in Vault.
        const ownerRecord = await service.getInfo(second.id);
        await writeOwner(store => store.delete(second.id));
        equal((await vault.connections.fetch(realm)).status, 204);
        equal(await second.connections.fetch(realm).catch(error => error.code), "identity-not-found");
        equal((await vault.orphans.list({collection:"connections"}))[0].identityId, second.id);

        // The Filesystem selector can still show healthy Connections using the real scoped metadata API.
        const {default:detail} = await import("/x-filesystem/pages/preferences/filesystems-detail.js");
        const detailState = {...detail.state, authentication:"optional", connection:"second:service"};
        const controller = detail.controller({state:detailState, identities:service, vault, config:{xshell:{assets:{path:"/xshell"}}},
            resolver:{resolve:() => ({url:"/utils/connection.js"})}});
        await controller.refreshConnections();
        equal(detailState.connectionDomain.find(item => item.value === "first:service")?.label, "first:service");
        equal(detailState.connectionDomain.find(item => item.value === "second:service")?.label, "second:service — Identity missing");

        await writeOwner(store => store.put(ownerRecord));
        equal((await second.connections.fetch(realm)).status, 204);
        equal(await service.remove(first.id).catch(error => error.code), "identity-owned-resources");
        await vault.connections.remove("service", {identityId:first.id});
        await service.remove(first.id);

        // A draft awaiting headers releases lifecycle admission. Deleting its owner aborts it.
        globalThis.connectionTestStage = "draft test cancellation";
        const draftTest = vault.connections.test({...options(draft.id), url:realm + "draft"})
            .then(result => result.status, error => error.name);
        await waitForRequest("/connection-test/draft");
        await navigator.locks.request(lifecycle, {signal:AbortSignal.timeout(1000)}, () => {});
        await service.remove(draft.id);
        equal(await draftTest, "AbortError");

        // Hold an upload, a response stream and a request awaiting headers in the same generation.
        globalThis.connectionTestStage = "network maintenance";
        const reader = (await second.connections.fetch(realm + "stream")).body.getReader();
        const firstChunk = await reader.read();
        equal(new TextDecoder().decode(firstChunk.value), "ready");
        const streaming = reader.read().then(() => "still streaming", error => error.name);
        const workerUrl = new URL("/services/vault/worker.js", location.href).href;
        const upload = new SharedWorker(workerUrl, {name:vaultName, type:"module", extendedLifetime:true}).port;
        const greeting = Promise.withResolvers(), ticket = Promise.withResolvers(), aborted = Promise.withResolvers();
        upload.onmessage = ({data}) => {
            if (data.type === "welcome") greeting.resolve(data);
            if (data.type === "fetch-body-required") ticket.resolve(data);
            if (data.type === "failure" || data.type === "closed") aborted.resolve(data);
        };
        upload.postMessage({type:"hello", version:VERSION, url:workerUrl, basePath:mount, profileId:"default"});
        const {instance, state} = await greeting.promise;
        upload.postMessage({type:"request", instance, id:1, method:"connections.fetch", revision:state.revision, scoped:false, args:[
            {url:realm + "upload", method:"POST", headers:[], mode:"cors", integrity:"", interactive:false},
            {identityId:second.id, reference:"second:service"}
        ]});
        await ticket.promise;
        const remote = second.connections.fetch(realm + "slow").catch(error => error.message);
        await waitForRequest("/connection-test/slow");
        const replacement = (await service.list()).map(record => ({...record, lastUsedAt:null}));
        await replaceIdentityStorage(service, replacement);
        equal(await streaming, "AbortError");
        const stopped = await aborted.promise;
        equal(stopped.type === "closed" ? /connection was lost/i.test(stopped.error.message) : stopped.error?.name === "AbortError", true);
        upload.close();
        equal((await fetch("/connection-state?path=" + encodeURIComponent("/connection-test/upload"))).status, 404);
        if (!/connection was lost|abort/i.test(await remote)) throw new Error("Slow Fetch survived maintenance.");
        globalThis.connectionTestStage = "worker disconnect notification";
        for (let attempt = 0; attempt < 160 && vault.status !== "locked"; attempt++) {
            await new Promise(resolve => setTimeout(resolve, 20));
        }
        equal(vault.status, "locked");
        globalThis.connectionTestStage = "worker restart";
        // A browser can still return the terminating SharedWorker to the first constructor after maintenance.
        let status;
        try { status = await vault.ready(); }
        catch (error) {
            if (!/incompatible|connection was lost|could not be started/i.test(error.message)) throw error;
            status = await vault.ready();
        }
        equal(status, "locked");
        globalThis.connectionTestStage = "unlock after restart";
        await vault.unlock({password});
        equal((await vault.connections.list({identityId:second.id})).length, 1);
        const fresh = fixture(mount);
        try { equal((await fresh.service.getInfo(second.id)).lastUsedAt, null); }
        finally { fresh.dispose(); }
    } finally {
        runtime.dispose();
        peer.dispose();
        frame.remove();
    }
    return "passed";
}

async function exercisePhaseFour() {
    const {withIdentityLifecycle, identityLifecycleName} = await import("/utils/identity.js");
    const password = "native phase four fixture password", mount = "/phase-4";
    const assert = (condition, message) => { if (!condition) throw new Error(message); };
    async function rejects(work, code) {
        try { await work; } catch (error) { if (code.test(error.code ?? error.message)) return; throw error; }
        throw new Error("Expected failure: " + code);
    }

    // A separate document and real SharedWorker share the same Profile-local Vault.
    const frame = document.createElement("iframe"), loaded = Promise.withResolvers();
    frame.onload = loaded.resolve;
    frame.src = "/";
    document.body.append(frame);
    await loaded.promise;
    let prompt = Promise.withResolvers(), dialog = Promise.withResolvers(), prompts = 0;
    const runtime = fixture(mount, "default", () => { prompts++; prompt.resolve(); return dialog.promise; });
    const peer = frame.contentWindow.fixture(mount);
    const peerOptions = fields => Object.assign(new frame.contentWindow.Object(), fields);
    try {
        const created = await runtime.service.create({name:"phase-4", label:"Phase 4"});
        const owner = await runtime.hold(created.id);
        const other = await peer.service.get(owner.id);
        await owner.getInfo();
        assert(Object.isFrozen(owner.keys) && Object.isFrozen(owner) && runtime.resolutions() === 0, "Facades are not lazy and immutable.");
        await rejects(owner.keys.create("quiet", {interactive:false}), /locked/);
        assert(prompts === 0, "Noninteractive call opened the authentication Page.");
        const vault = runtime.getVault();
        const pending = owner.secrets.set("token", {token:"before"});
        const data = Uint8Array.of(10, 20, 30);
        const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
        const fingerprint = Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
        const importing = owner.certificates.import("cert", data, {type:"public", format:"der", fileName:"fixture.der"});
        data.fill(0);
        await prompt.promise;
        const admission = await navigator.locks.request(identityLifecycleName(runtime.name), {ifAvailable:true}, lock => !!lock);
        assert(admission, "Authentication held a lifecycle lock.");
        await peer.getVault().initialize(peerOptions({password}));
        dialog.resolve();
        await pending;
        assert((await importing).fingerprint === fingerprint, "Certificate bytes changed across native authentication.");
        assert((await owner.secrets.getInfo("token")).revision === 1 && prompts === 1, "Mutation was replayed or authentication did not share its flight.");

        // Native readwrite transactions preserve metadata when two documents record operational usage.
        await owner.keys.create("signature");
        const message = new Uint8Array([5, 6, 7]), signature = await owner.keys.sign("signature", message);
        const [value, verified] = await Promise.all([
            owner.secrets.get("token"), other.keys.verify("signature", message, signature),
            peer.service.update(owner.id, peerOptions({label:"Edited in peer"}))
        ]);
        assert(value.token === "before" && verified, "A scoped confidential operation failed.");
        const metadata = await owner.getInfo();
        assert(metadata.lastUsedAt !== null && metadata.name === "phase-4" && metadata.label === "Edited in peer" && metadata.revision === 2,
            "Usage lost the peer's metadata.");
        const fresh = await runtime.service.create({name:"concurrent-usage", label:"Concurrent usage"});
        const secondHandle = await peer.service.get(fresh.id);
        await fresh.secrets.set("token", null);
        assert((await fresh.getInfo()).lastUsedAt === null, "A management operation counted as usage.");
        await Promise.all([
            fresh.secrets.get("token"), secondHandle.secrets.get("token"),
            peer.service.update(fresh.id, peerOptions({description:"Preserve concurrent edit"}))
        ]);
        const merged = await fresh.getInfo();
        assert(merged.lastUsedAt !== null && merged.description === "Preserve concurrent edit" && merged.revision === 2, "Concurrent usage did not merge.");

        // Simulate a missing owner in the fixture, using native storage and lifecycle admission.
        await withIdentityLifecycle(runtime.name, "exclusive", new AbortController().signal, async () => {
            const request = indexedDB.open(runtime.name);
            const db = await new Promise((resolve, reject) => {
                request.onsuccess = () => resolve(request.result);
                request.onerror = () => reject(request.error);
            });
            try {
                const transaction = db.transaction("identities", "readwrite");
                await new Promise((resolve, reject) => {
                    transaction.oncomplete = resolve;
                    transaction.onabort = () => reject(transaction.error);
                    transaction.objectStore("identities").delete(owner.id);
                });
            } finally { db.close(); }
        });
        await rejects(other.secrets.get("token"), /identity-not-found/);
        const items = await vault.orphans.list();
        assert(items.length === 3 && items.every(item => item.identityId === owner.id), "Incorrect verified orphan inventory.");
        const key = items.find(item => item.collection === "keys");
        await rejects(vault.orphans.remove({collection:key.collection, id:key.id, identityId:key.identityId, expectedRevision:key.revision + 1}), /conflict/);
        await vault.orphans.remove({collection:key.collection, id:key.id, identityId:key.identityId, expectedRevision:key.revision});
        assert((await vault.orphans.list()).length === 2, "Exact orphan removal did not commit.");

        const current = await runtime.service.create({name:"disposable", label:"Disposable"});
        await vault.lock();
        prompt = Promise.withResolvers(); dialog = Promise.withResolvers();
        const obsolete = rejects(current.secrets.set("late", 1), /identity-context-invalid/);
        await prompt.promise;
        runtime.dispose();
        await peer.getVault().unlock(peerOptions({password}));
        dialog.resolve();
        await obsolete;
        assert(!(await peer.getVault().secrets.has("late", peerOptions({identityId:current.id}))), "Disposed work resumed in the native worker.");
    } finally {
        runtime.dispose();
        peer.dispose();
        frame.remove();
    }
    return "passed";
}

async function exerciseIdentityReplacement() {
    const [{replaceIdentityStorage}, {identityGenerationName, identityLifecycleName}, {inspectIndexedDB}] = await Promise.all([
        import("/services/identities/replacement.js"), import("/utils/identity.js"), import("/utils/storage-estimation.js")
    ]);
    function equal(actual, expected) {
        if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(JSON.stringify({actual, expected}));
    }
    async function rejects(work, reason) {
        try { await work; } catch (error) {
            if (reason.test(error.code ?? error.message)) return;
            throw error;
        }
        throw new Error("Missing failure: " + reason);
    }
    async function waitForLock(state, name, mode) {
        for (let attempt = 0; attempt < 160; attempt++) {
            if ((await navigator.locks.query())[state].some(lock => lock.name === name && lock.mode === mode)) return;
            await new Promise(resolve => setTimeout(resolve, 20));
        }
        throw new Error(`Missing ${state} ${mode} lock ${name}`);
    }
    async function hold(name) {
        const entered = Promise.withResolvers(), release = Promise.withResolvers();
        const done = navigator.locks.request(name, async () => { entered.resolve(); await release.promise; });
        await entered.promise;
        return {release:release.resolve, done};
    }

    const mount = "/phase-7", runtimes = [];
    const make = (...args) => { const runtime = fixture(mount, ...args); runtimes.push(runtime); return runtime; };
    const initial = make(), {service, name} = initial;
    const vaultName = mount + ":xshell-vault";
    const generation = identityGenerationName(name);
    const frame = document.createElement("iframe"), loaded = Promise.withResolvers();
    frame.onload = loaded.resolve;
    frame.src = "/";
    document.body.append(frame);
    await loaded.promise;
    const child = frame.contentWindow;
    try {
        await service.ready();
        await waitForLock("held", generation, "shared");
        equal((await indexedDB.databases()).some(db => db.name === name || db.name === vaultName), false);
        const original = await service.create({name:"original", label:"Original", issuer:" exact issuer ", subject:"Subject", claims:[
            {type:"team", value:"first"}, {type:"team", value:""}, {type:"team", value:"second"}
        ]});
        const snapshot = await original.getInfo();
        const replacement = {...snapshot, label:""};
        const nativeChannel = child.BroadcastChannel;
        child.BroadcastChannel = class extends nativeChannel {
            constructor(channel) {
                super(channel);
                // Keep native locks and IDB, but suppress the waking hint to one idle document.
                if (channel === "xshell:storage-maintenance:" + generation) Object.defineProperty(this, "onmessage", {set() {}});
            }
        };
        const silent = child.fixture(mount);
        runtimes.push(silent);
        const suspended = await silent.service.getByName(snapshot.name);
        child.BroadcastChannel = nativeChannel;
        const noAccessor = () => { throw new Error("Accessor was executed"); };
        const {name:originalName, ...missingName} = replacement;
        for (const invalid of [[replacement, replacement], [replacement, {...replacement, id:crypto.randomUUID()}],
            [missingName], [{...replacement, name:originalName.toUpperCase()}], [{...replacement, claims:[{type:null,value:"x"}]}],
            [{...replacement, extra:true}], [Object.defineProperty({...replacement}, "label", {get:noAccessor})],
            [Object.defineProperty({...replacement}, "private", {value:1})], [{...replacement, [Symbol()]:true}],
            Object.defineProperty([replacement], 0, {get:noAccessor}), new Array(1), {}]) {
            await rejects(replaceIdentityStorage(service, invalid), /inventory|record-invalid/);
        }
        equal(await suspended.getInfo(), snapshot);
        equal(service.generationSignal.aborted, false);
        await rejects(replaceIdentityStorage(service, [replacement]), /identity-replacement-preparation-failed/);
        equal(await suspended.getInfo(), snapshot);
        equal(service.generationSignal.aborted, true);

        // BFCache entry synchronously retires observations; a persisted pageshow never revives them.
        child.dispatchEvent(new child.PageTransitionEvent("pagehide", {persisted:true}));
        child.dispatchEvent(new child.PageTransitionEvent("pageshow", {persisted:true}));
        await rejects(suspended.getInfo(), /identity-context-invalid/);
        equal(silent.resolutions(), 0);

        const initiator = make(), peer = child.fixture(mount), otherProfile = make("work");
        runtimes.push(peer);
        const idle = await peer.service.getByName(snapshot.name), neverUsed = idle.secrets;
        const unaffected = await otherProfile.service.create({name:"other-profile", label:"Other Profile"});
        const otherMount = fixture("/outside-phase-7");
        runtimes.push(otherMount);
        const outside = await otherMount.service.create({name:"outside-mount", label:"Outside mount"});
        const physical = await hold(name);
        try {
            const fields = child.JSON.parse('{"description":"Obsolete"}');
            const observed = child.JSON.parse(JSON.stringify({expectedRevision:snapshot.revision}));
            const edit = rejects(peer.service.update(snapshot.id, fields, observed), /identity-context-invalid/);
            const create = rejects(peer.service.create(child.JSON.parse('{"name":"obsolete","label":"Obsolete"}')), /identity-context-invalid/);
            await waitForLock("pending", name, "shared");
            let committed = false;
            const callerInventory = [{...replacement, claims:replacement.claims.map(item => ({...item}))}];
            const attempt = replaceIdentityStorage(initiator.service, callerInventory).then(() => { committed = true; });
            try {
                callerInventory[0].claims[0].value = "Changed after invocation";
                await waitForLock("held", vaultName, "exclusive");
                await waitForLock("held", generation, "exclusive");
                await waitForLock("held", identityLifecycleName(name), "exclusive");
                await waitForLock("pending", name, "exclusive");
                await Promise.all([edit, create]);
                equal(await inspectIndexedDB(name, {coordinated:true}), {bytes:null, complete:false, records:0, stores:0});
                equal(committed, false);
                const competing = make();
                await rejects(competing.service.ready(), /identity-maintenance-busy/);
                await rejects(replaceIdentityStorage(competing.service, []), /identity-maintenance-busy/);
                await rejects(competing.getVault().reset({confirm:true}), /vault-reset-busy/);
                await rejects(competing.getVault().ready(), /vault-reset-busy|vault-worker-incompatible/);
            } finally {
                physical.release();
                await attempt;
            }
        } finally { physical.release(); await physical.done; }
        await rejects(idle.getInfo(), /identity-context-invalid/);
        await rejects(peer.service.getByName(snapshot.name), /identity-context-invalid/);
        await rejects(neverUsed.list(), /identity-context-invalid/);
        await rejects(peer.service.remove(snapshot.id), /identity-context-invalid/);
        equal(peer.resolutions(), 0);
        equal(peer.events, []);
        equal(await unaffected.getInfo().then(record => record.label), "Other Profile");
        equal(await outside.getInfo().then(record => record.label), "Outside mount");
        const fresh = make();
        equal(await (await fresh.service.getByName(snapshot.name)).getInfo(), replacement);
        equal(await fresh.service.list(), [replacement]);

        // Fail a native add after clear. Neither the clear nor any insert may commit independently.
        const add = IDBObjectStore.prototype.add;
        IDBObjectStore.prototype.add = function(...args) {
            const request = add.apply(this, args);
            request.addEventListener("success", () => this.transaction.abort());
            return request;
        };
        try { await rejects(replaceIdentityStorage(fresh.service, [snapshot]), /transaction failed/); }
        finally { IDBObjectStore.prototype.add = add; }
        const cancel = make(), gate = await hold(name);
        try {
            const cancelled = rejects(replaceIdentityStorage(cancel.service, []), /identity-context-invalid/);
            await waitForLock("pending", name, "exclusive");
            cancel.dispose();
            await cancelled;
        } finally { gate.release(); await gate.done; }
        const final = make();
        equal(await final.service.list(), [replacement]);
        await replaceIdentityStorage(final.service, []);
        equal(await make().service.list(), []);
        equal((await indexedDB.databases()).some(db => db.name === vaultName), false);
        const absent = fixture("/phase-7-fresh-destination");
        runtimes.push(absent);
        await replaceIdentityStorage(absent.service, [snapshot]);
        const opened = fixture("/phase-7-fresh-destination");
        runtimes.push(opened);
        equal(await opened.service.list(), [snapshot]);

        // Cancellation after a confirmed native commit must not turn a successful write into a failed one.
        const transaction = IDBDatabase.prototype.transaction;
        const abortAfterCommit = new AbortController();
        IDBDatabase.prototype.transaction = function(...args) {
            const tx = transaction.apply(this, args);
            if (this.name === opened.name && tx.mode === "readwrite") {
                tx.addEventListener("complete", () => abortAfterCommit.abort(new Error("Late cancellation")), {once:true});
            }
            return tx;
        };
        try { await replaceIdentityStorage(opened.service, [replacement], abortAfterCommit.signal); }
        finally { IDBDatabase.prototype.transaction = transaction; }
        equal(abortAfterCommit.signal.aborted, true);
        const committed = fixture("/phase-7-fresh-destination");
        runtimes.push(committed);
        equal(await committed.service.list(), [replacement]);
    } finally {
        for (const runtime of runtimes) runtime.dispose();
        frame.remove();
    }
    return "passed";
}

async function exerciseReplacementOwnership() {
    const [{replaceIdentityStorage}, {identityLifecycleName}] = await Promise.all([
        import("/services/identities/replacement.js"), import("/utils/identity.js")
    ]);
    const password = "phase seven synthetic password";
    const mount = "/phase-7-ownership", vaultName = mount + ":xshell-vault";
    const prompt = Promise.withResolvers(), interaction = Promise.withResolvers();
    const old = fixture(mount, "default", () => { prompt.resolve(); return interaction.promise; });
    const name = "fixture";
    const collections = ["certificates", "connections", "keys", "secrets"];
    const assert = (condition, message) => { if (!condition) throw new Error(message); };
    async function rejects(work, reason) {
        try { await work; } catch (error) {
            if (reason.test(error.code ?? error.message)) return;
            throw error;
        }
        throw new Error("Missing failure: " + reason);
    }
    async function vaultBytes() {
        // Compare persisted structured-clone fields and all binary payloads, not browser file layout.
        const request = pending => new Promise((resolve, reject) => {
            pending.onsuccess = () => resolve(pending.result);
            pending.onerror = () => reject(pending.error);
        });
        const db = await request(indexedDB.open(vaultName));
        try {
            const stores = [...db.objectStoreNames], tx = db.transaction(stores);
            const contents = await Promise.all(stores.map(async store => {
                const table = tx.objectStore(store);
                return [store, await Promise.all([request(table.getAllKeys()), request(table.getAll())])];
            }));
            return JSON.stringify(contents, (_, value) => value instanceof ArrayBuffer ? [...new Uint8Array(value)] :
                ArrayBuffer.isView(value) ? [...new Uint8Array(value.buffer, value.byteOffset, value.byteLength)] : value);
        } finally { db.close(); }
    }
    const restart = async vault => {
        // A browser can still return the terminating SharedWorker to the first constructor.
        for (let attempt = 0; attempt < 30; attempt++) {
            try { return await vault.ready(); }
            catch (error) {
                if (!/incompatible|lost|started|maintenance/.test(error.message)) throw error;
                await new Promise(resolve => setTimeout(resolve, 50));
            }
        }
        throw new Error("Worker did not restart");
    };
    const fresh = fixture(mount);
    try {
        const vault = old.getVault();
        await vault.initialize({password});
        const owner = await old.service.create({name:"original-owner", label:"Original owner"});
        const metadata = await owner.getInfo();
        const realm = location.origin + "/connection-test/";
        await owner.secrets.set(name, {value:"synthetic"});
        await owner.keys.create(name);
        await owner.certificates.import(name, Uint8Array.of(48, 0), {type:"public", format:"der", fileName:"fixture.der"});
        await owner.connections.create(name, {realm, authType:"httpBasic", authInfo:{username:"test", password:"fixture"}});
        await vault.lock();
        const before = await vaultBytes();
        const pending = rejects(owner.secrets.set("must-not-resume", 1), /identity-context-invalid|connection was lost/);
        await prompt.promise;
        await replaceIdentityStorage(old.service, []);
        await pending;
        assert(await vaultBytes() === before, "Identity-only replacement changed Vault persistence");

        const newVault = fresh.getVault();
        assert(await restart(newVault) === "locked", "An unlocked Vault session survived replacement");
        await newVault.unlock({password});
        interaction.resolve({unlocked:true});
        const orphans = await newVault.orphans.list();
        assert(JSON.stringify(orphans.map(item => item.collection).sort()) === JSON.stringify(collections) &&
            orphans.every(item => item.identityId === owner.id && item.name === name), "Ownership was lost or resources were removed");
        for (const collection of collections) {
            await rejects(newVault[collection].list({identityId:owner.id}), /identity-not-found/);
        }
        await rejects(newVault.connections.fetch(realm), /connection-not-found/);
        await rejects(newVault.connections.fetch(realm, {connection:"original-owner"}), /identity-not-found/);

        await replaceIdentityStorage(fresh.service, [metadata]);
        const restored = fixture(mount);
        try {
            const restoredVault = restored.getVault();
            assert(await restart(restoredVault) === "locked", "A session survived restoration");
            await restoredVault.unlock({password});
            assert(await vaultBytes() === before, "Owner restoration rewrote encrypted Vault records");
            const handle = await restored.hold(owner.id);
            for (const collection of collections) assert((await handle[collection].list()).length === 1, "Restored owner was not eligible: " + collection);
            assert((await restoredVault.orphans.list()).length === 0, "Restored owner was still an orphan");
            assert((await handle.connections.fetch(realm)).status === 204, "Restored Connection did not route");
            await rejects(owner.getInfo(), /identity-context-invalid/);
            await rejects(owner.keys.list(), /identity-context-invalid/);

            // Hold the worker's next owner admission. Maintenance must drain it before taking the lifecycle barrier.
            const lifecycle = identityLifecycleName(restored.name);
            const entered = Promise.withResolvers(), release = Promise.withResolvers();
            const holding = navigator.locks.request(lifecycle, async () => { entered.resolve(); await release.promise; });
            await entered.promise;
            const set = rejects(handle.secrets.set("must-not-commit", true), /identity-context-invalid|connection was lost/);
            const remove = rejects(restored.service.remove(handle.id, {expectedRevision:metadata.revision}),
                /identity-context-invalid|connection was lost/);
            let replacing;
            try {
                for (let attempt = 0; ; attempt++) {
                    if ((await navigator.locks.query()).pending.filter(lock => lock.name === lifecycle).length >= 2) break;
                    if (attempt === 120) throw new Error("Protected owner operations were not queued");
                    await new Promise(resolve => setTimeout(resolve, 20));
                }
                replacing = replaceIdentityStorage(restored.service, [metadata]);
                await Promise.all([set, remove]);
            } finally { release.resolve(); await holding; await replacing; }
            assert(await restart(restoredVault) === "locked", "Drained worker's session survived replacement");
            await restoredVault.unlock({password});
            assert((await restoredVault.secrets.list({identityId:owner.id})).length === 1,
                "A pending resource mutation committed or the Identity was removed");
        } finally { restored.dispose(); }
    } finally { interaction.resolve(); old.dispose(); fresh.dispose(); }
    return "passed";
}

function gateIdentityUsageTransaction() {
    // Keep an actual IndexedDB usage transaction active until the test releases its requested abort.
    const channel = new BroadcastChannel("identity-usage-fixture");
    const put = IDBObjectStore.prototype.put;
    let target;
    channel.onmessage = ({data}) => {
        if (!data?.database) return;
        target = data.database;
        channel.postMessage("armed");
    };
    IDBObjectStore.prototype.put = function (record, ...args) {
        const request = put.call(this, record, ...args);
        const transaction = this.transaction;
        if (transaction.db.name !== target || !record.lastUsedAt) return request;
        target = undefined;
        const abort = transaction.abort.bind(transaction);
        let hold = true, abortRequested = false;
        transaction.abort = () => {
            if (!hold) return abort();
            if (!abortRequested) channel.postMessage("abort-requested");
            abortRequested = true;
        };
        channel.onmessage = event => {
            if (event.data !== "release") return;
            hold = false;
            if (abortRequested) abort();
            channel.close();
        };
        const keepAlive = () => {
            if (hold) this.get(record.id).onsuccess = keepAlive;
        };
        request.addEventListener("success", () => { keepAlive(); channel.postMessage("write-pending"); }, {once:true});
        return request;
    };
}

async function exerciseIdentityUsageReplacement() {
    const {replaceIdentityStorage} = await import("/services/identities/replacement.js");
    const mount = "/phase-8-usage", password = "native Identity usage fixture passphrase";
    const old = fixture(mount), fresh = fixture(mount);
    const channel = new BroadcastChannel("identity-usage-fixture");
    const armed = Promise.withResolvers(), write = Promise.withResolvers(), draining = Promise.withResolvers();
    channel.onmessage = ({data}) => {
        if (data === "armed") armed.resolve();
        if (data === "write-pending") write.resolve();
        if (data === "abort-requested") draining.resolve();
    };
    const check = (condition, message) => { if (!condition) throw new Error(message); };
    try {
        await old.getVault().initialize({password});
        const owner = await old.service.create({name:"original", label:"Original"});
        const metadata = await owner.getInfo();
        const snapshot = {...metadata, label:"Replacement"};
        await owner.secrets.set("token", "synthetic");
        channel.postMessage({database:old.name});
        await armed.promise;
        const using = owner.secrets.get("token").then(value => ({value}), error => ({error}));
        await write.promise;

        // Maintenance must wait for the worker and the admitted transaction before changing any Identity generation.
        let replaced = false;
        const replacing = replaceIdentityStorage(old.service, [snapshot]).then(() => { replaced = true; });
        try {
            await draining.promise;
            const {pending} = await navigator.locks.query();
            check(!replaced && pending.some(lock => lock.name === mount + ":xshell-vault" && lock.mode === "exclusive"),
                "Maintenance passed the Vault barrier before the usage transaction settled.");
            check(!old.service.generationSignal.aborted, "Identity maintenance started before the Vault worker drained.");
        } finally { channel.postMessage("release"); }
        await replacing;
        const {error} = await using;
        check(error && /identity-context-invalid|connection was lost|locked during access/.test(error.code ?? error.message),
            "The obsolete protected request did not reject.");
        const replacement = await fresh.service.getInfo(owner.id);
        check(JSON.stringify(replacement) === JSON.stringify(snapshot), "The old usage transaction changed the replacement snapshot.");
        await owner.secrets.get("token").then(() => { throw new Error("An obsolete handle resumed."); }, error => {
            if (error.code !== "identity-context-invalid") throw error;
        });
        const vault = fresh.getVault();
        for (let attempt = 0; ; attempt++) {
            try { await vault.ready(); break; }
            catch (error) {
                if (attempt === 29 || !/incompatible|lost|started|maintenance/.test(error.message)) throw error;
                await new Promise(resolve => setTimeout(resolve, 50));
            }
        }
        await vault.unlock({password});
        check(await vault.secrets.get("token", {identityId:owner.id}) === "synthetic", "The encrypted resource was lost.");
        const used = await fresh.service.getInfo(owner.id);
        check(used.lastUsedAt !== null && used.revision === snapshot.revision && used.modifiedAt === snapshot.modifiedAt,
            "Fresh usage did not advance independently of the descriptive revision.");
        return "passed";
    } finally { channel.close(); old.dispose(); fresh.dispose(); }
}

async function exerciseProfileRemoval() {
    const [{VERSION}, {profileLifecycleName}] = await Promise.all([
        import("/services/vault/protocol.js"), import("/utils/storage-names.js")
    ]);
    const mount = "/phase-profile-removal", vaultName = mount + ":xshell-vault@work";
    const url = new URL("/services/vault/worker.js", location.href).href;
    const password = "Identity Profile removal fixture passphrase";
    const profiles = await openProfiles(mount);
    const channel = new BroadcastChannel("identity-usage-fixture");
    const armed = Promise.withResolvers(), write = Promise.withResolvers(), draining = Promise.withResolvers();
    channel.onmessage = ({data}) => {
        if (data === "armed") armed.resolve();
        if (data === "write-pending") write.resolve();
        if (data === "abort-requested") draining.resolve();
    };
    const outcome = promise => promise.then(() => "success", error => error.code ?? error.message);
    const check = (condition, message) => { if (!condition) throw new Error(message); };
    async function openWork() {
        // Give the iframe a real Profile lease and create objects in its own document realm.
        const frame = document.createElement("iframe");
        const loaded = new Promise(resolve => { frame.onload = resolve; });
        frame.src = "/";
        document.body.append(frame);
        await loaded;
        const child = frame.contentWindow;
        child.sessionStorage.setItem(mount + ":xshell-profile", "work");
        const admitted = await child.openProfiles(mount);
        check(admitted.current.id === "work", "Work Profile was not admitted.");
        return {frame, child, runtime:child.fixture(mount, "work", undefined, admitted)};
    }
    let old, fresh, retained;
    try {
        await profiles.create({id:"work", label:"Original"});
        old = await openWork();
        const {child, runtime} = old;
        await runtime.getVault().initialize(child.JSON.parse(JSON.stringify({password})));
        const owner = await runtime.service.create(child.JSON.parse('{"name":"original"}'));
        await owner.secrets.set("token", "synthetic");
        const manager = await runtime.hold(owner.id);
        check(/another XShell tab/.test(await outcome(profiles.remove("work"))), "Removal ignored the document's Profile lease.");

        // Hold a real worker port in the parent and block its native Identity usage write before destroying the owning document.
        retained = new SharedWorker(url, {type:"module", name:vaultName, extendedLifetime:true}).port;
        const welcome = await new Promise(resolve => {
            retained.onmessage = ({data}) => resolve(data);
            retained.postMessage({type:"hello", version:VERSION, url, basePath:mount, profileId:"work"});
        });
        check(welcome.type === "welcome" && welcome.state.status === "unlocked", "Retained port did not join the original Vault.");
        channel.postMessage({database:runtime.name});
        await armed.promise;
        const closed = new Promise(resolve => { retained.onmessage = ({data}) => resolve(data.type); });
        retained.postMessage({type:"request", instance:welcome.instance, revision:welcome.state.revision,
            id:1, method:"secrets.get", args:["token", {identityId:owner.id}]});
        await write.promise;

        // Keep valid edit input from the handle's realm for both sides of document teardown.
        const obsoleteEdit = child.JSON.parse('{"description":"obsolete"}');
        const reading = outcome(owner.getInfo());
        const editing = outcome(manager.update(obsoleteEdit));
        const creating = outcome(runtime.service.create(child.JSON.parse('{"name":"obsolete"}')));
        const removing = outcome(runtime.service.remove(owner.id));
        old.frame.remove();
        // DOM removal may precede the browser's release of the document's shared lock.
        for (let attempt = 0; ; attempt++) {
            const {held} = await navigator.locks.query();
            if (!held.some(lock => lock.name === profileLifecycleName(mount, "work"))) break;
            check(attempt < 100, "The old document retained Profile admission.");
            await new Promise(resolve => setTimeout(resolve, 10));
        }
        const removal = outcome(profiles.remove("work"));
        try {
            await draining.promise;
            check(await closed === "closed", "The surviving worker served a result during removal.");
            const {pending} = await navigator.locks.query();
            check(pending.some(lock => lock.name === vaultName && lock.mode === "exclusive"), "Removal passed the unsettled worker write.");
            check(/cannot be reused/.test(await outcome(profiles.create({id:"work", label:"Too soon"}))), "Creation raced with cleanup.");
        } finally { channel.postMessage("release"); }
        check(await removal === "success", "Profile removal did not finish after the usage write aborted.");
        check(!(await indexedDB.databases()).some(db => db.name === runtime.name || db.name === vaultName), "Old databases survived removal.");

        await profiles.create({id:"work", label:"Replacement"});
        fresh = await openWork();
        const service = fresh.runtime.service;
        check((await service.list()).length === 0, "The recreated Profile inherited Identity data.");
        const replacement = await service.create(fresh.child.JSON.parse('{"name":"original"}'));
        check(replacement.id !== owner.id, "The recreated Profile reused an Identity handle.");
        check(await fresh.runtime.getVault().ready() === "uninitialized", "An old Vault session survived cleanup.");
        await fresh.runtime.getVault().initialize(fresh.child.JSON.parse(JSON.stringify({password})));
        check(await outcome(owner.getInfo()) === "identity-context-invalid", "An old handle accessed the recreated Profile.");
        check(await outcome(owner.secrets.get("token")) === "identity-context-invalid", "Old protected access reached the new worker.");
        check(await outcome(manager.update(obsoleteEdit)) === "identity-context-invalid", "An old provider permit survived recreation.");
        const retired = await Promise.all([reading, editing, creating, removing]);
        check(retired.every(result => result === "identity-context-invalid" || /abort|connection was lost/i.test(result)),
            "An old pending Identity operation survived removal: " + retired.join(", "));
        const records = await service.list();
        check(records.length === 1 && records[0].id === replacement.id && records[0].lastUsedAt === null && !records[0].description,
            "An old operation wrote into the recreated Profile.");
        return "passed";
    } finally {
        channel.postMessage("release");
        channel.close();
        retained?.close();
        old?.frame.remove();
        fresh?.frame.remove();
        profiles.dispose();
    }
}

async function exerciseHistoryRestore(page) {
    // Navigate away from an actual document with an idle handle, replace in the next document, then go back.
    async function waitFor(expression) {
        for (let attempt = 0; attempt < 120; attempt++) {
            try { if (await page.evaluate(expression)) return; } catch { /* Navigation can destroy the current script context. */ }
            await new Promise(resolve => setTimeout(resolve, 50));
        }
        throw new Error("Navigation did not settle: " + expression);
    }
    await page.evaluate(`(async () => {
        const runtime = fixture("/phase-7-history");
        window.historyOwner = await runtime.service.create({name:"before-navigation", label:"Before navigation"});
        addEventListener("pageshow", event => { if (event.persisted) window.restoredFromCache = true; });
        sessionStorage.setItem("history-identity", JSON.stringify(await historyOwner.getInfo()));
        setTimeout(() => { location.href = "/?replace-during-navigation"; }, 100);
    })()`);
    await waitFor('location.search === "?replace-during-navigation" && typeof fixture === "function"');
    await page.evaluate(`(async () => {
        const runtime = fixture("/phase-7-history");
        const {replaceIdentityStorage} = await import("/services/identities/replacement.js");
        const metadata = JSON.parse(sessionStorage.getItem("history-identity"));
        await replaceIdentityStorage(runtime.service, [{...metadata, label:"During navigation"}]);
        runtime.dispose();
        setTimeout(() => history.back(), 100);
    })()`);
    await waitFor('location.search === "" && typeof fixture === "function" && (!window.historyOwner || window.restoredFromCache)');
    const result = await page.evaluate(`(async () => {
        const current = fixture("/phase-7-history"), {id} = JSON.parse(sessionStorage.getItem("history-identity"));
        try {
            const label = (await current.service.getInfo(id)).label;
            const obsolete = window.historyOwner && await historyOwner.getInfo().then(() => "retargeted", error => error.code);
            return {label, obsolete, restored:!!window.restoredFromCache};
        } finally { current.dispose(); }
    })()`);
    assert.equal(result.label, "During navigation");
    if (result.restored) assert.equal(result.obsolete, "identity-context-invalid");
    else assert.equal(result.obsolete, undefined);
    return result.restored;
}

for (const [name, options] of [["Chromium", chromiumOnly], ["Firefox", firefoxOnly]]) {
    test(`${name} runs Identity transactions, notifications and lifecycle coordination in native storage`, {...options, timeout:85_000}, async t => {
        const waiting = new Set();
        const server = createServer(async (req, res) => {
            if (req.url === "/" || req.url === "/?replace-during-navigation") return res.writeHead(200, {"Content-Type":"text/html"}).end(fixture);
            if (req.url.startsWith("/connection-state?")) {
                const path = new URL(req.url, "http://localhost").searchParams.get("path");
                return res.writeHead(waiting.has(path) ? 204 : 404, {"Cache-Control":"no-store"}).end();
            }
            if (req.url.startsWith("/connection-test/")) {
                if (req.headers.authorization !== "Basic " + Buffer.from("test:fixture").toString("base64")) return res.writeHead(401).end();
                if (req.url === "/connection-test/") return res.writeHead(204).end();
                if (req.url === "/connection-test/stream") res.writeHead(200, {"Content-Type":"text/plain"}).write("ready");
                waiting.add(req.url);
                res.on("close", () => waiting.delete(req.url));
                return;
            }
            if (!/^\/[\w./-]+\.js$/u.test(req.url)) return res.writeHead(404).end();
            try {
                const path = req.url.startsWith("/x-filesystem/") ? ".." + req.url : req.url.slice(1);
                const source = await readFile(new URL(path, resources), "utf8");
                const instrumentation = req.url === "/services/vault/worker.js" ? `\n(${gateIdentityUsageTransaction})();` : "";
                res.writeHead(200, {"Content-Type":"text/javascript"}).end(source + instrumentation);
            }
            catch { res.destroy(); }
        });
        const temp = await mkdtemp(join(tmpdir(), "xshell-identities-browser-"));
        try {
            server.listen(0, "127.0.0.1");
            await once(server, "listening");
            const url = "http://localhost:" + server.address().port + "/";
            const run = async page => {
                for (let attempt = 0; attempt < 80 && !await page.evaluate("typeof fixture === 'function'"); attempt++) {
                    await new Promise(resolve => setTimeout(resolve, 50));
                }
                if (!await page.evaluate("!!(navigator.locks && indexedDB && crypto.randomUUID && globalThis.BroadcastChannel && globalThis.SharedWorker)")) {
                    return t.skip("Browser lacks native Identity storage coordination capabilities.");
                }
                const peer = name === "Firefox" ? await page.createPage(url) : await page.createPage();
                try {
                    if (name === "Chromium") await peer.send("Page.navigate", {url});
                    await raceIdentityName(page, peer);
                } finally {
                    if (name === "Firefox") await peer.close();
                    else await page.browserCommand("Target.closeTarget", {targetId:peer.targetId});
                }
                assert.equal(await page.evaluate(`(${exerciseIdentities})().catch(error => String(error) + "\\n" + error.stack)`), "passed");
                assert.equal(await page.evaluate(`(${exerciseVaultOwnership})().catch(error => String(error) + "\\n" + error.stack)`), "passed");
                assert.equal(await page.evaluate(`(${exercisePhaseFour})().catch(error => String(error) + "\\n" + error.stack)`), "passed");
                assert.equal(await page.evaluate(`(${exerciseIdentityReplacement})().catch(error => String(error) + "\\n" + error.stack)`), "passed");
                // Long sequences can span multiple native maintenance waits. Use short browser commands while waiting for the result.
                for (const exercise of [exerciseReplacementOwnership, exerciseIdentityUsageReplacement, exerciseProfileRemoval]) {
                    await page.evaluate(`(globalThis.replacementOutcome = null, void (${exercise})().then(
                        result => replacementOutcome = result, error => replacementOutcome = String(error) + "\\n" + error.stack), true)`);
                    let result;
                    for (let attempt = 0; attempt < 120 && !result; attempt++) {
                        result = await page.evaluate("replacementOutcome");
                        if (!result) await new Promise(resolve => setTimeout(resolve, 250));
                    }
                    assert.equal(result ?? exercise.name + " did not settle", "passed");
                }
                await page.evaluate(`(globalThis.connectionOutcome = null, void (${exerciseConnectionOwnership})().then(
                    result => connectionOutcome = result, error => connectionOutcome = String(error) + "\\n" + error.stack), true)`);
                let result;
                for (let attempt = 0; attempt < 160 && !result; attempt++) {
                    result = await page.evaluate("connectionOutcome");
                    if (!result) await new Promise(resolve => setTimeout(resolve, 250));
                }
                assert.equal(result ?? await page.evaluate('"Connection test timed out during " + connectionTestStage'), "passed");
                const restored = await exerciseHistoryRestore(page);
                t.diagnostic(restored ? "Native back-forward cache restored an invalidated Identity handle."
                    : "Browser reloaded on history traversal; persisted pagehide/pageshow was exercised separately.");
            };
            const profile = join(temp, "profile");
            if (name === "Firefox") await withFirefoxPage(profile, url, run);
            else await withChromiumPage(profile, async page => {
                await page.send("Page.navigate", {url});
                await run(page);
            });
        } finally {
            server.close();
            server.closeAllConnections();
            await rm(temp, {recursive:true, force:true, maxRetries:8, retryDelay:100});
        }
    });
}
