import assert from "node:assert/strict";
import {createHash, verify} from "node:crypto";
import {afterEach, test} from "node:test";
import {setImmediate as flush} from "node:timers/promises";
import {createIndexedDB, createWorkerEnvironment, Vault} from "./fixtures/vault.mjs";
import {mlDsaPublicKey, mlDsaVectors, signingCredentials, verifyDigest, verifySignature} from "./fixtures/vault-http.mjs";
import VaultCore from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/vault/core.js";
import VaultStorage from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/vault/storage.js";
import {encryptText} from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/vault/crypto.js";
import HttpBearerProvider from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/vault/connections/providers/http-bearer.js";
import {digestResponse} from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/vault/connections/providers/http-digest.js";
import {normalizeRealm, matchesRealm, requestTarget} from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/vault/connections/realm.js";
import {CONNECTION_TEST_TIMEOUT, REQUEST_TIMEOUT} from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/vault/protocol.js";
import {validVaultOwnership} from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/vault/storage-schema.js";
import VaultPage from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/pages/preferences/vault.js";

const password = "connections synthetic test password";
const root = "https://storage.example/";
const bearer = (realm = root, token = "synthetic-token") => ({authType:"httpBearer", realm, authInfo:{token}});
const expectRecord = ({id, revision}) => ({expectedId:id, expectedRevision:revision});
const conflict = /Connection changed.*Reload/;
const globals = new Map();
let worker;
function setGlobal(name, value) {
    if (!globals.has(name)) globals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, {configurable:true, writable:true, value});
}
afterEach(() => {
    worker?.close();
    for (const [name, descriptor] of globals) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else delete globalThis[name];
    }
    globals.clear();
});

function fixture(onMessage) {
    const database = createIndexedDB();
    setGlobal("indexedDB", database.indexedDB);
    worker = createWorkerEnvironment(setGlobal, onMessage);
    const events = [];
    const make = dependencies => new Vault({bus:{emit:(event, detail) => events.push({event, detail})}, ...dependencies},
        dependencies?.dialog ? {pageUnlock:"page:x:/pages/preferences/vault-unlock.js"} : undefined);
    return {database, make, events};
}

function observeRouting(t, beforeDecrypt) {
    // Count only Connection identity authentication, not Vault unlocks or per-request credential decryption.
    const calls = [];
    const decrypt = crypto.subtle.decrypt;
    t.mock.method(crypto.subtle, "decrypt", async function (algorithm, key, data) {
        const purpose = new TextDecoder().decode(algorithm.additionalData);
        if (purpose.includes('["connection",3,"name",')) {
            calls.push({purpose, key});
            await beforeDecrypt?.();
        }
        return decrypt.call(this, algorithm, key, data);
    });
    return calls;
}

test("Vault Identities use detached encrypted metadata and immutable UUID-scoped handles", async () => {
    const {database, make, events} = fixture();
    const vault = make();
    const definition = {realm:"Local accounts", issuer:" HTTPS://Issuer.example/ ", subject:" CaseSensitive \ud800 ",
        label:"private identity label", description:"private identity description",
        claims:[{type:"role", value:"reader"}, {type:"role", value:"writer"}]};
    await assert.rejects(vault.identities.create(definition), /locked/);
    await vault.initialize({password});
    for (const options of [{}, {realm:"", subject:"account"}, {realm:"x", subject:""}, {...definition, issuer:42},
        {...definition, claims:[{type:"role"}]}, {...definition, claims:[{type:"role", value:"client", verified:true}]},
        {...definition, claims:new Array(1)}, {...definition, id:crypto.randomUUID()}]) {
        await assert.rejects(vault.identities.create(options), TypeError);
    }

    // Duplicate logical identities are allowed and each handle keeps its original owner UUID.
    const identity = await vault.identities.create(definition);
    const duplicate = await vault.identities.create({realm:definition.realm, subject:definition.subject});
    assert.notEqual(identity.id, duplicate.id);
    assert.equal("connections" in vault, false);
    assert.ok(Object.isFrozen(identity) && Object.isFrozen(identity.connections));
    assert.throws(() => { identity.id = duplicate.id; }, TypeError);
    const handle = await vault.identities.get(identity.id);
    assert.equal(handle.id, identity.id);
    assert.deepEqual(await handle.connections.list(), []);
    const defaults = await vault.identities.getInfo(duplicate.id);
    assert.deepEqual([defaults.id, defaults.realm, defaults.subject, defaults.issuer, defaults.label, defaults.description, defaults.claims],
        [duplicate.id, definition.realm, definition.subject, null, "", "", []]);
    assert.equal(defaults.createdAt, defaults.modifiedAt);
    assert.equal(defaults.revision, 1);
    const old = await vault.identities.getInfo(identity.id);
    assert.deepEqual([old.issuer, old.subject, old.claims], [definition.issuer, definition.subject, definition.claims]);
    old.claims[0].value = "changed";
    assert.deepEqual((await vault.identities.getInfo(identity.id)).claims, definition.claims);
    assert.ok(!JSON.stringify(database.records("identities")).includes(definition.label));
    assert.ok(!JSON.stringify(database.records("identities")).includes(definition.realm));
    await assert.rejects(vault.identities.update(identity.id, {subject:"new"}), TypeError);
    const [persisted] = database.records("identities");
    const expected = expectRecord(old);
    await vault.identities.update(identity.id, {label:"New label", claims:[{type:"department", value:"engineering"}]}, expected);
    const [updated] = database.records("identities");
    assert.deepEqual(updated.definition, persisted.definition);
    assert.deepEqual(updated.description, persisted.description);
    assert.notDeepEqual(updated.claims, persisted.claims);
    assert.equal(updated.revision, 2);
    await assert.rejects(vault.identities.remove(identity.id, expected), /Identity changed/);
    assert.equal((await vault.identities.list()).length, 2);
    await vault.identities.remove(identity.id, expectRecord(updated));
    assert.deepEqual(await vault.identities.list().then(items => items.map(item => item.id)), [duplicate.id]);
    assert.equal(await vault.identities.has(identity.id), false);
    assert.equal(await vault.identities.getInfo(identity.id), undefined);
    assert.equal(await vault.identities.get(identity.id), undefined);
    await assert.rejects(handle.connections.create("obsolete", bearer()), {code:"identity-not-found"});
    await assert.rejects(handle.connections.test(bearer()), {code:"identity-not-found"});
    const notifications = events.filter(({event, detail}) => event === "vault:changed" && detail.kind === "identity");
    assert.deepEqual(notifications.map(({detail}) => detail.action), ["saved", "saved", "saved", "removed"]);
    assert.ok(notifications.every(({detail}) => Object.keys(detail).join(",") === "kind,action"));
    await vault.lock();
    await assert.rejects(vault.identities.has(duplicate.id), /locked/);
    await assert.rejects(vault.identities.list(), /locked/);
});

test("Vault Preferences uses one Identity RPC and worker-side index counts without decrypting Connections", async t => {
    const requests = [];
    const {database, make, events} = fixture((_port, message) => {
        if (message.type === "request") requests.push(message.method);
    });
    const vault = make(), peer = make();
    await vault.initialize({password});
    const definition = {realm:"accounts", subject:"shared"};
    await assert.rejects(vault.identities.create({...definition, connectionCount:0}), TypeError);
    const [first, second, empty] = await Promise.all([0, 1, 2].map(() => vault.identities.create(definition)));
    const before = await vault.identities.list();
    assert.deepEqual(before.map(info => info.connectionCount), [0, 0, 0]);
    await assert.rejects(vault.identities.update(first.id, {connectionCount:1}), TypeError);
    const persisted = database.records("identities");
    assert.ok(persisted.every(record => !Object.hasOwn(record, "connectionCount")));

    // Both owners may use the same names and realms, without sharing a count.
    const peerOwner = await peer.identities.get(second.id);
    const writesStart = events.length;
    await Promise.all([first.connections.create("one", bearer()), peerOwner.connections.create("one", bearer())]);
    await Promise.all([first.connections.create("two", bearer(root + "docs")), peerOwner.connections.create("two", bearer(root + "docs"))]);
    assert.equal((await peer.identities.getInfo(first.id)).connectionCount, 2);
    const [, , concurrent] = await Promise.all([
        first.connections.remove("two"), peerOwner.connections.create("three", bearer(root + "admin")), vault.identities.list()
    ]);
    assert.ok([1, 2].includes(concurrent.find(info => info.id === first.id).connectionCount));
    assert.ok([2, 3].includes(concurrent.find(info => info.id === second.id).connectionCount));
    assert.equal(concurrent.find(info => info.id === empty.id).connectionCount, 0);
    assert.deepEqual(database.records("identities"), persisted);
    assert.deepEqual(new Set(events.slice(writesStart).map(({event, detail}) => [event, detail.kind].join(":"))),
        new Set(["vault:changed:connection"]));

    // Observe the actual Page, Service, worker, storage requests and cryptographic calls.
    const reads = [], openedFields = [];
    database.observeReads(read => reads.push(read));
    const decrypt = crypto.subtle.decrypt;
    t.mock.method(crypto.subtle, "decrypt", function (algorithm, ...args) {
        openedFields.push(new TextDecoder().decode(algorithm.additionalData));
        return decrypt.call(this, algorithm, ...args);
    });
    const counts = new Map([[first.id, 1], [second.id, 3], [empty.id, 0]]);
    const expected = before.map(info => ({...info, connectionCount:counts.get(info.id)}));
    requests.length = 0;
    const eventCount = events.length;
    const state = structuredClone(VaultPage.state);
    await VaultPage.controller({state, vault, events:{on() {}}}).load();
    assert.equal(state.identitiesError, "");
    assert.deepEqual(state.identities.map(({connectionCountDisplay, createdDisplay, lastUsedDisplay, ...info}) => info), expected);
    assert.deepEqual(requests.filter(method => /^(identities|connections)\./u.test(method)), ["identities.list"]);
    assert.equal(openedFields.length, 4 * expected.length);
    assert.ok(openedFields.every(purpose => purpose.includes('["identity",')));
    assert.deepEqual(reads.filter(read => read.store === "connections"), expected.map(({id}) => ({
        scope:["identities", "connections"], mode:"readonly", store:"connections", method:"count", index:"identityId", key:id
    })));
    assert.deepEqual(reads.filter(read => read.store === "identities"), [{
        scope:["identities", "connections"], mode:"readonly", store:"identities", method:"getAll"
    }]);

    reads.length = 0;
    assert.deepEqual(await peer.identities.getInfo(second.id), expected.find(info => info.id === second.id));
    assert.equal(await vault.identities.getInfo(crypto.randomUUID()), undefined);
    assert.equal(await vault.identities.has(first.id), true);
    assert.deepEqual(Object.keys(await vault.identities.get(second.id)), ["id", "connections"]);
    assert.deepEqual(reads.filter(read => read.store === "connections").map(read => [read.method, read.key]), [["count", second.id]]);
    assert.equal(events.length, eventCount);
    assert.deepEqual(database.records("identities"), persisted);
});

test("Identity projections survive damaged Connection fields without weakening protected operations", async t => {
    const {database, make} = fixture();
    const vault = make();
    await vault.initialize({password});
    const affected = await vault.identities.create({realm:"accounts", subject:"affected"});
    const healthy = await vault.identities.create({realm:"accounts", subject:"healthy"});
    const damaged = await affected.connections.create("same", bearer());
    await healthy.connections.create("same", bearer(root, "healthy"));
    const original = database.records("connections").find(({id}) => id === damaged.id);
    const expected = await vault.identities.getInfo(affected.id);
    const fetch = t.mock.fn(async request => new Response(request.headers.get("authorization")));
    setGlobal("fetch", fetch);
    const assertVisible = async () => {
        const infos = await vault.identities.list();
        assert.deepEqual(infos.find(({id}) => id === affected.id), expected);
        assert.deepEqual(await vault.identities.getInfo(affected.id), expected);
        assert.equal(infos.find(({id}) => id === healthy.id).connectionCount, 1);
        assert.equal(expected.connectionCount, 1);
    };

    database.putRecord("connections", {...original, label:original.description});
    await assertVisible();
    await assert.rejects(affected.connections.list(), /Connection metadata.*damaged/);
    // Descriptive metadata is not needed to route an explicitly selected, usable Connection.
    assert.equal(await (await affected.connections.fetch(root)).text(), "Bearer synthetic-token");
    await vault.identities.update(healthy.id, {label:"still editable"});
    assert.equal((await vault.identities.getInfo(healthy.id)).label, "still editable");
    await vault.identities.update(affected.id, {label:"also editable"});
    assert.equal((await vault.identities.getInfo(affected.id)).label, "also editable");

    database.putRecord("connections", {...original, authInfo:original.label});
    assert.deepEqual((await vault.identities.list()).map(info => info.connectionCount), [1, 1]);
    await assert.rejects(affected.connections.fetch(root), /configuration.*damaged/);
    assert.equal(fetch.mock.callCount(), 1);
    assert.equal(await (await healthy.connections.fetch(root)).text(), "Bearer healthy");
    await assert.rejects(vault.identities.fetch(root), {code:"connection-ambiguous"});
});

test("Failed index counts yield null, but Identity storage and authentication failures still reject", async () => {
    const {database, make} = fixture();
    const vault = make();
    await vault.initialize({password});
    const owner = await vault.identities.create({realm:"accounts", subject:"owner"});
    const empty = await vault.identities.create({realm:"accounts", subject:"empty"});
    await owner.connections.create("saved", bearer());
    const reads = [];
    database.observeReads(read => {
        reads.push(read);
        if (read.method === "count") throw new Error("Injected count failure.");
    });
    const items = await vault.identities.list();
    assert.equal(items.length, 2);
    assert.ok(items.every(item => item.connectionCount === null));
    assert.deepEqual(await vault.identities.getInfo(owner.id), items.find(info => info.id === owner.id));
    assert.deepEqual(reads.filter(read => read.store === "identities").map(read => read.scope),
        [["identities", "connections"], ["identities"], ["identities", "connections"], ["identities"]]);
    const original = database.records("identities").find(({id}) => id === owner.id);
    for (const damaged of [{...original, label:original.claims}, {...original, definition:original.claims}]) {
        database.putRecord("identities", damaged);
        await assert.rejects(vault.identities.list(), /Identity metadata.*damaged/);
        await assert.rejects(vault.identities.getInfo(owner.id), /Identity metadata.*damaged/);
    }
    database.putRecord("identities", original);
    database.observeReads(read => {
        if (read.store === "identities") throw new Error("Injected Identity read failure.");
    });
    await assert.rejects(vault.identities.list(), /Injected Identity read failure/);
    database.observeReads();
    assert.equal((await vault.identities.getInfo(empty.id)).connectionCount, 0);
    assert.equal((await vault.identities.getInfo(owner.id)).connectionCount, 1);
});

test("Identity counting rejects lock, expiry, cancellation, and fallback across session replacement", {timeout:10_000}, async t => {
    const {database} = fixture();
    const core = new VaultCore({storage:new VaultStorage("count-session")});
    await core.initialize({password});
    const {id} = await core.identities.create({realm:"accounts", subject:"owner"});
    await core.connections.create(id, "saved", bearer());

    // Lock while the transaction is still counting, before a result can be published.
    database.observeReads(read => { if (read.method === "count") core.lock(); });
    await assert.rejects(core.identities.list(), /lock|abort/i);
    await core.unlock({password});

    // Expiration must also be enforced when the deadline timer has not run yet.
    const expires = Date.parse(core.sessionExpiresAt);
    const now = t.mock.method(Date, "now");
    database.observeReads(read => { if (read.method === "count") now.mock.mockImplementation(() => expires); });
    await assert.rejects(core.identities.list(), /lock|session/i);
    now.mock.restore();
    assert.equal(core.status, "locked");
    await core.unlock({password});

    // Hold the aborted transaction's notification until the original request is cancelled or the session is replaced.
    for (const replace of [false, true]) {
        const aborting = Promise.withResolvers(), controller = new AbortController();
        const request = {epoch:core.sessionEpoch(), signal:controller.signal};
        const scopes = [];
        database.beforeNextAbort(aborting.resolve);
        database.observeReads(read => {
            if (read.store === "identities") scopes.push(read.scope);
            if (read.method === "count") throw new Error("Injected count failure.");
        });
        const pending = assert.rejects(core.identities.getInfo(id, request), replace ? /session|lock/i : {name:"AbortError"});
        const finishAbort = await aborting.promise;
        if (replace) {
            core.lock();
            await core.unlock({password});
            assert.notEqual(core.sessionEpoch(), request.epoch);
        } else controller.abort();
        finishAbort();
        await pending;
        assert.deepEqual(scopes, [["identities", "connections"]]);
    }
    database.observeReads();
    assert.equal((await core.identities.getInfo(id)).connectionCount, 1);
});

test("global routing rejects ambiguity before body or credential admission and resolves the most specific eligible Connection", async t => {
    const {make} = fixture((message, _transfer) => { if (message.type === "fetch-body") handoffs++; });
    let handoffs = 0;
    const vault = make();
    await vault.initialize({password});
    const [alpha, beta, gamma] = await Promise.all(["a", "b", "c"].map(subject => vault.identities.create({realm:"accounts", subject})));
    await alpha.connections.create("api", bearer(root, "alpha"));
    await beta.connections.create("api", bearer(root, "beta"));
    await gamma.connections.create("api", bearer(root + "admin", "gamma"));
    const decrypt = crypto.subtle.decrypt;
    let configurations = 0;
    t.mock.method(crypto.subtle, "decrypt", function (algorithm, ...args) {
        if (new TextDecoder().decode(algorithm.additionalData).includes('["connection",3,"authInfo",')) configurations++;
        return decrypt.call(this, algorithm, ...args);
    });
    const outbound = t.mock.fn(async request => new Response(request.headers.get("authorization")));
    setGlobal("fetch", outbound);
    const body = new ReadableStream({pull() { assert.fail("Ambiguity must not transfer the body."); }}, {highWaterMark:0});
    await assert.rejects(vault.identities.fetch(root + "users", {method:"POST", body, duplex:"half"}), {code:"connection-ambiguous"});
    assert.equal(body.locked, false);
    assert.equal(handoffs, 0);
    assert.equal(configurations, 0);
    assert.equal(outbound.mock.callCount(), 0);
    await assert.rejects(alpha.connections.fetch(root, {identity:beta.id}), /conflicts with the owning Identity/);
    await assert.rejects(vault.identities.fetch(root, {identity:crypto.randomUUID()}), {code:"identity-not-found"});
    await assert.rejects(vault.identities.fetch(root, {identity:gamma.id}), {code:"connection-not-found"});
    await assert.rejects(vault.identities.fetch(root, {identity:"account-name"}), TypeError);
    assert.equal(await (await vault.identities.fetch(root + "admin/users")).text(), "Bearer gamma");
    assert.equal(await (await vault.identities.fetch(root + "users", {identity:beta.id})).text(), "Bearer beta");
    assert.equal(await (await alpha.connections.fetch(root + "users")).text(), "Bearer alpha");
    assert.equal(configurations, 3);
});

test("global routing checks for a new tie again immediately before dispatch", async t => {
    const {make} = fixture();
    const vault = make(), peer = make();
    await vault.initialize({password});
    const owner = await vault.identities.create({realm:"test-account", subject:"first"});
    const competing = await peer.identities.create({realm:"test-account", subject:"second"});
    await owner.connections.create("api", bearer());
    const entered = Promise.withResolvers(), proceed = Promise.withResolvers();
    const run = HttpBearerProvider.fetch;
    t.mock.method(HttpBearerProvider, "fetch", async function (...args) {
        entered.resolve();
        await proceed.promise;
        return run.call(this, ...args);
    });
    setGlobal("fetch", () => assert.fail("The new equal match must prevent dispatch."));
    const pending = assert.rejects(vault.identities.fetch(root), {code:"connection-ambiguous"});
    await entered.promise;
    await competing.connections.create("api", bearer());
    proceed.resolve();
    await pending;
});

test("tampered owners fail authenticated routing and backup layout validation rejects orphaned or old records", async () => {
    const {make, database} = fixture();
    const vault = make();
    await vault.initialize({password});
    const owner = await vault.identities.create({realm:"test-account", subject:"first"});
    const other = await vault.identities.create({realm:"test-account", subject:"second"});
    await owner.connections.create("api", bearer());
    setGlobal("fetch", async () => new Response(null, {status:204}));
    await vault.identities.fetch(root, {identity:owner.id});
    const [connection] = database.records("connections");
    const [identity] = database.records("identities");
    const contents = (parents, children) => new Map([
        ["identities", parents.map(value => ({key:value.id, value}))], ["connections", children.map(value => ({key:value.id, value}))]
    ]);
    assert.equal(validVaultOwnership(contents([identity], [connection])), true);
    assert.equal(validVaultOwnership(contents([], [connection])), false);
    assert.equal(validVaultOwnership(contents([identity], [{...connection, version:2}])), false);
    const storage = "connections";
    database.putRecord(storage, {...connection, identityId:other.id});
    await assert.rejects(other.connections.getInfo("api"), /authenticated name.*damaged/);
    await assert.rejects(vault.identities.fetch(root, {identity:owner.id}), /authenticated name.*damaged/);
    database.putRecord(storage, connection);
    database.putRecord("identities", {...identity, definition:identity.claims});
    await assert.rejects(vault.identities.getInfo(owner.id), /metadata.*damaged/);
    await assert.rejects(vault.identities.fetch(root), /metadata.*damaged/);
});

test("Identity deletion is atomic, cancels requests after commit, and prevents concurrent creation from orphaning a Connection", async t => {
    const {make, database} = fixture();
    const vault = make(), peer = make();
    await vault.initialize({password});
    const owner = await vault.identities.create({realm:"test-account", subject:"first"});
    const sibling = await vault.identities.create({realm:"test-account", subject:"second"});
    await owner.connections.create("api", bearer());
    await sibling.connections.create("api", bearer());
    const peerHandle = await peer.identities.get(owner.id);
    const entered = Promise.withResolvers();
    setGlobal("fetch", request => new Promise((_resolve, reject) => {
        request.signal.addEventListener("abort", () => reject(request.signal.reason), {once:true});
        entered.resolve(request.signal);
    }));
    const pending = assert.rejects(peerHandle.connections.fetch(root), {name:"AbortError"});
    const signal = await entered.promise;
    database.failNextDelete("identities");
    await assert.rejects(vault.identities.remove(owner.id));
    assert.equal(signal.aborted, false);
    assert.equal((await peerHandle.connections.list()).length, 1);
    assert.equal(database.records("connections").length, 2);

    // Pause creation after it authenticated the parent, but before its write transaction starts.
    const encrypt = crypto.subtle.encrypt;
    const prepared = Promise.withResolvers(), proceed = Promise.withResolvers();
    t.mock.method(crypto.subtle, "encrypt", async function (algorithm, ...args) {
        const sealed = await encrypt.call(this, algorithm, ...args);
        if (new TextDecoder().decode(algorithm.additionalData).includes('["connection",3,"authInfo",')) {
            prepared.resolve();
            await proceed.promise;
        }
        return sealed;
    });
    const creation = assert.rejects(peerHandle.connections.create("late", bearer(root + "later")), {code:"identity-not-found"});
    await prepared.promise;
    await vault.identities.remove(owner.id, expectRecord(await vault.identities.getInfo(owner.id)));
    proceed.resolve();
    await Promise.all([pending, creation]);
    assert.deepEqual(database.records("connections").map(item => item.identityId), [sibling.id]);
    assert.equal(await peer.identities.get(owner.id), undefined);
    assert.equal((await sibling.connections.getInfo("api")).identityId, sibling.id);
});

test("routing reuses verified identity bytes but reads the inventory at all three admission boundaries", async t => {
    const {database, make} = fixture();
    const reads = t.mock.method(VaultStorage.prototype, "read");
    const names = observeRouting(t);
    const vault = make();
    await vault.initialize({password});
    const identity = await vault.identities.create({realm:"test-account", subject:"fixture"});
    await identity.connections.create("root", bearer());
    await identity.connections.create("nested", bearer(root + "docs", "nested-token"));
    assert.equal(names.length, 0);
    setGlobal("fetch", async request => new Response(request.headers.get("authorization")));
    const fetchToken = async (path = "docs/item") => (await identity.connections.fetch(root + path)).text();
    const check = async (expected, authentications, path) => {
        names.length = 0;
        reads.mock.resetCalls();
        assert.equal(await fetchToken(path), "Bearer " + expected);
        assert.equal(names.length, authentications);
        assert.equal(reads.mock.calls.filter(call => call.arguments[0]?.includes("connections")).length, 3);
    };

    await check("nested-token", 2);
    await check("nested-token", 0);
    await check("synthetic-token", 0, "docs-other/item");
    await identity.connections.update("nested", {label:"A label", description:"A description"});
    await identity.connections.update("nested", {});
    await check("nested-token", 0);
    await identity.connections.update("nested", {authInfo:{token:"replacement"}});
    await check("replacement", 0);
    database.failNextPut("connections");
    await assert.rejects(identity.connections.update("nested", {authInfo:{token:"uncommitted"}}));
    await check("replacement", 0);

    // There is no public Connection rename API. A changed, valid authenticated name must still be verified.
    const stored = database.records("connections").find(record => record.name === "nested");
    await vault.lock();
    await vault.unlock({password});
    await check("replacement", 2);
    const {key, purpose} = names.find(call => call.purpose.includes(stored.id));
    const authenticatedName = await encryptText(key, JSON.stringify("renamed"), purpose.slice("xshell-vault:v2:".length));
    database.putRecord("connections", {...stored, name:"renamed", authenticatedName});
    await check("replacement", 1);
    await identity.connections.remove("renamed");
    await check("synthetic-token", 0);
    await identity.connections.create("new", bearer(root + "docs", "new-token"));
    await check("new-token", 1);
});

test("a warm routing index does not hide changed or corrupted identities, even outside the requested realm", async t => {
    const {database, make} = fixture();
    const vault = make();
    await vault.initialize({password});
    const identity = await vault.identities.create({realm:"test-account", subject:"fixture"});
    await identity.connections.create("broad", bearer());
    await identity.connections.create("narrow", bearer(root + "docs", "narrow"));
    const names = observeRouting(t);
    const outbound = t.mock.fn(async () => new Response(null, {status:204}));
    setGlobal("fetch", outbound);
    const store = "connections";
    const record = database.records(store).find(record => record.name === "narrow");
    const flip = value => {
        const copy = new Uint8Array(value).slice();
        copy[0] ^= 1;
        return copy;
    };
    for (const [fields, path, attempts] of [
        [{name:"other"}, "docs", 1], [{authType:"httpBasic"}, "docs", 1], [{realm:root + "elsewhere/"}, "docs", 1],
        [{id:crypto.randomUUID()}, "docs", 1], [{version:0}, "docs", 0],
        [{authenticatedName:{...record.authenticatedName, iv:flip(record.authenticatedName.iv)}}, "docs", 1],
        [{authenticatedName:{...record.authenticatedName, ciphertext:flip(record.authenticatedName.ciphertext)}}, "unrelated", 1]
    ]) {
        // Rewarm after each failed scan so each corruption is actually tested against a cached identity.
        await identity.connections.fetch(root + "docs");
        const before = outbound.mock.callCount();
        names.length = 0;
        database.deleteRecord(store, record.id);
        database.putRecord(store, {...record, ...fields});
        await assert.rejects(identity.connections.fetch(root + path), /damaged|unsupported encrypted format/);
        assert.equal(names.length, attempts);
        assert.equal(outbound.mock.callCount(), before);
        database.deleteRecord(store, fields.id ?? record.id);
        database.putRecord(store, record);
    }
    await identity.connections.fetch(root);
    names.length = 0;
    database.putRecord(store, {...record, createdAt:"changed creation metadata"});
    await identity.connections.fetch(root);
    assert.equal(names.length, 1);
});

test("a cancelled cold scan cannot publish across requests or sessions", {timeout:10_000}, async t => {
    const {make} = fixture();
    const vault = make(), other = make();
    await vault.initialize({password});
    const identity = await vault.identities.create({realm:"test-account", subject:"fixture"});
    await identity.connections.create("root", bearer());
    setGlobal("fetch", async () => new Response(null, {status:204}));
    let gate;
    const names = observeRouting(t, async () => {
        const pending = gate;
        gate = undefined;
        if (!pending) return;
        pending.entered.resolve();
        await pending.release.promise;
        pending.finished.resolve();
    });
    const pause = () => gate = {entered:Promise.withResolvers(), release:Promise.withResolvers(), finished:Promise.withResolvers()};
    const controller = new AbortController();
    const first = pause();
    const cancelled = assert.rejects(identity.connections.fetch(root, {signal:controller.signal}), {name:"AbortError"});
    await first.entered.promise;
    controller.abort();
    await cancelled;
    first.release.resolve();
    await first.finished.promise;
    await flush();
    await other.identities.fetch(root);
    assert.equal(names.length, 2, "a cancelled scan must not warm the index");
    await other.identities.fetch(root);
    assert.equal(names.length, 2);

    // Hold an old-session verification while another tab replaces the session and warms its own index.
    await vault.lock();
    await other.unlock({password});
    const second = pause();
    const obsolete = assert.rejects(other.identities.fetch(root), /lock|session|abort/i);
    await second.entered.promise;
    await vault.lock();
    await vault.unlock({password});
    await identity.connections.fetch(root);
    assert.equal(names.length, 4);
    second.release.resolve();
    await second.finished.promise;
    await obsolete;
    await other.identities.fetch(root);
    assert.equal(names.length, 4);
});

test("the outbound guard rejects a newly committed, more-specific realm after provider preparation", {timeout:10_000}, async t => {
    const {make} = fixture();
    const vault = make(), other = make();
    await vault.initialize({password});
    const identity = await vault.identities.create({realm:"test-account", subject:"fixture"});
    const otherIdentity = await other.identities.get(identity.id);
    await identity.connections.create("broad", bearer());
    const entered = Promise.withResolvers(), resume = Promise.withResolvers();
    const providerFetch = HttpBearerProvider.fetch;
    t.mock.method(HttpBearerProvider, "fetch", async function (...args) {
        entered.resolve();
        await resume.promise;
        return providerFetch.apply(this, args);
    });
    const outbound = t.mock.fn(async request => new Response(request.headers.get("authorization")));
    setGlobal("fetch", outbound);
    const pending = assert.rejects(identity.connections.fetch(root + "docs/item"), /Connection changed during admission/);
    await entered.promise;
    await otherIdentity.connections.create("narrow", bearer(root + "docs", "narrow-token"));
    resume.resolve();
    await pending;
    assert.equal(outbound.mock.callCount(), 0);
    assert.equal(await (await identity.connections.fetch(root + "docs/item")).text(), "Bearer narrow-token");
    assert.equal((await identity.connections.test({name:"broad", url:root + "docs/item"})).status, 200);
    assert.equal(outbound.mock.calls.at(-1).arguments[0].headers.get("authorization"), "Bearer synthetic-token");
});

test("body handoff rechecks persisted ciphertext and routing before entering the provider", async t => {
    let change;
    const {database, make} = fixture((_source, message) => {
        if (message.type === "fetch-body") change?.();
    });
    const vault = make();
    await vault.initialize({password});
    const identity = await vault.identities.create({realm:"test-account", subject:"fixture"});
    await identity.connections.create("root", bearer());
    await identity.connections.create("nested", bearer(root + "docs", "nested-token"));
    const provider = t.mock.method(HttpBearerProvider, "fetch");
    setGlobal("fetch", async () => new Response(null, {status:204}));
    await identity.connections.fetch(root + "docs");
    const record = database.records("connections").find(record => record.name === "nested");
    for (const mutate of [
        () => database.putRecord("connections", {...record, authInfo:record.description}),
        () => database.deleteRecord("connections", record.id)
    ]) {
        change = mutate;
        await assert.rejects(identity.connections.fetch(root + "docs", {method:"POST", body:"synthetic"}), /Connection changed during admission/);
        assert.equal(provider.mock.callCount(), 1);
        database.putRecord("connections", record);
    }
});

test("a failed inventory read cannot authorize Fetch or retain routing state", async t => {
    const {make} = fixture();
    const vault = make();
    await vault.initialize({password});
    const identity = await vault.identities.create({realm:"test-account", subject:"fixture"});
    await identity.connections.create("root", bearer());
    const names = observeRouting(t);
    const outbound = t.mock.fn(async () => new Response(null, {status:204}));
    setGlobal("fetch", outbound);
    await identity.connections.fetch(root);
    assert.equal(names.length, 1);

    // Fail one protected read without changing the existing session or database contents.
    const read = VaultStorage.prototype.read;
    t.mock.method(VaultStorage.prototype, "read", function (store, ...args) {
        if (store?.includes("connections")) throw new Error("Synthetic storage failure.");
        return read.call(this, store, ...args);
    }, {times:1});
    await assert.rejects(identity.connections.fetch(root), /Synthetic storage failure/);
    assert.equal(outbound.mock.callCount(), 1);
    await identity.connections.fetch(root);
    assert.equal(names.length, 2);
});

test("a credential replacement committed before client loss still cancels old requests", {timeout:10_000}, async t => {
    const {database, make} = fixture();
    const editor = make(), caller = make();
    await editor.initialize({password});
    const editorIdentity = await editor.identities.create({realm:"test-account", subject:"fixture"});
    await caller.ready();
    await editorIdentity.connections.create("root", bearer());
    const names = observeRouting(t);
    const entered = Promise.withResolvers();
    setGlobal("fetch", request => new Promise((_, reject) => {
        request.signal.addEventListener("abort", () => reject(request.signal.reason), {once:true});
        entered.resolve();
    }));
    const old = assert.rejects(caller.identities.fetch(root), {name:"AbortError"});
    await entered.promise;
    assert.equal(names.length, 1);
    database.onNextCommit("connections", () => worker.connections[0].right.dispatchEvent(new Event("close")));
    await assert.rejects(editorIdentity.connections.update("root", {authInfo:{token:"committed"}}), /connection.*lost/i);
    await old;

    // The other tab reads the committed data, while the verified routing identity remains reusable.
    setGlobal("fetch", async request => new Response(request.headers.get("authorization")));
    names.length = 0;
    assert.equal(await (await caller.identities.fetch(root)).text(), "Bearer committed");
    assert.equal(names.length, 0);
});

test("locked provider discovery returns only cloned schemas; the worker enforces those schemas and semantic constraints", async () => {
    const {make} = fixture();
    const vault = make();
    assert.equal(await vault.ready(), "uninitialized");
    const providers = await vault.identities.listConnectionProviders();
    assert.deepEqual(providers.map(p => p.id), ["httpBasic", "httpBearer", "httpApiKey", "httpAuthorization", "httpSignature", "httpDigest"]);
    for (const provider of providers) {
        assert.deepEqual(Object.keys(provider), ["id", "label", "description", "optionsSchema"]);
        assert.equal(provider.optionsSchema.type, "object");
        assert.equal(provider.optionsSchema.additionalProperties, false);
        assert.deepEqual(provider, JSON.parse(JSON.stringify(provider)));
    }
    assert.equal(providers[0].optionsSchema.properties.password.writeOnly, true);
    assert.equal(providers[1].optionsSchema.properties.token.writeOnly, true);
    assert.equal(providers[2].optionsSchema.properties.apiKey.writeOnly, true);
    delete providers[1].optionsSchema.properties.token;
    await vault.initialize({password});
    const identity = await vault.identities.create({realm:"test-account", subject:"fixture"});

    for (const [type, data] of [
        ["httpBasic", {username:"a"}], ["httpBasic", {username:"a", password:""}], ["httpBasic", {username:"a", password:null}],
        ["httpBasic", {username:"", password:"secret"}],
        ["httpBasic", {username:"a:b", password:"secret"}], ["httpBasic", {username:"a", password:"b\u0000"}],
        ["httpBasic", {username:"a", password:"\ud800"}], ["httpBearer", {token:"abc\n"}],
        ["httpBearer", {token:"bad token"}], ["httpBearer", {token:"abc", extra:true}],
        ["httpBearer", {token:42}], ["httpBearer", new Map()], ["httpBearer", {token:undefined}],
        ["httpApiKey", {headerName:"Authorization", apiKey:"value"}],
        ["httpApiKey", {headerName:"X-HTTP-Method-Override", apiKey:"value"}],
        ["httpApiKey", {headerName:"X-Forwarded-Host", apiKey:"value"}],
        ["httpApiKey", {headerName:"X-API-Key", apiKey:" value"}],
        ["httpApiKey", {headerName:"X-API-Key", apiKey:"value\r\nInjected: yes"}],
        ["unknown", {}]
    ]) await assert.rejects(identity.connections.create("invalid", {authType:type, realm:root, authInfo:data}), {name:"TypeError"});

    await identity.connections.create("basic", {authType:"httpBasic", realm:root, authInfo:{username:"test", password:"secret"}});
    await assert.rejects(identity.connections.update("basic", {authInfo:{username:"test"}}), /provider options schema/);
    await assert.rejects(identity.connections.update("basic", {authInfo:{username:"test", password:""}}), /provider options schema/);
    await vault.lock();
    const again = await vault.identities.listConnectionProviders();
    assert.equal(again[1].optionsSchema.properties.token.writeOnly, true);
    await assert.rejects(identity.connections.has("basic"), /locked/);
    for (const action of [() => identity.connections.getInfo("basic"), () => identity.connections.list(),
        () => identity.connections.update("basic", {}), () => identity.connections.remove("basic"),
        () => identity.connections.create("new", bearer()), () => identity.connections.fetch(root, {interactive:false})]) {
        await assert.rejects(action(), /locked/i);
    }
});

test("Connection mutations preserve encrypted identity, enforce atomic uniqueness, and broadcast no confidential data", async () => {
    const {database, make, events} = fixture();
    const vault = make(), remote = make();
    await Promise.all([vault.ready(), remote.ready()]);
    await vault.initialize({password});
    const identity = await vault.identities.create({realm:"test-account", subject:"fixture"});
    const remoteIdentity = await remote.identities.get(identity.id);
    const store = "connections";
    const created = await identity.connections.create("storage", {...bearer(root + "docs"),
        label:"Synthetic label", description:"Synthetic description"});
    assert.equal(created.realm, root + "docs/");
    assert.equal(created.revision, 1);
    assert.equal(created.createdAt, created.modifiedAt);
    const [persisted] = database.records(store);
    for (const field of ["authenticatedName", "label", "description", "authInfo"]) {
        assert.equal(persisted[field].iv.byteLength, 12);
        assert.ok(persisted[field].ciphertext.byteLength >= 16);
    }
    assert.equal(new Set(["authenticatedName", "label", "description", "authInfo"].map(field => Buffer.from(persisted[field].iv).toString("hex"))).size, 4);
    assert.equal(persisted.name, created.name);
    assert.equal("authInfo" in created, false);
    assert.equal("rename" in identity.connections, false);
    for (const options of [{name:"other"}, {authType:"httpBearer"}, {realm:root}, {id:created.id}, {authInfo:{}}, {description:5}, {options:{}}]) {
        await assert.rejects(identity.connections.update(created.name, options), {name:"TypeError"});
    }
    await assert.rejects(remoteIdentity.connections.create("same realm", bearer(root + "docs/")), /already exists/i);
    await assert.rejects(remoteIdentity.connections.create("storage", bearer()), /already exists/i);
    const competing = await Promise.allSettled([
        identity.connections.create("Z", bearer(root + "similar")),
        remoteIdentity.connections.create("Y", bearer(root + "similar/"))
    ]);
    assert.equal(competing.filter(x => x.status === "fulfilled").length, 1);
    await remoteIdentity.connections.update("storage", {});
    assert.equal((await remoteIdentity.connections.getInfo("storage")).revision, 1);
    await Promise.all([
        identity.connections.update("storage", {label:"New label", authInfo:{token:"replacement"}}),
        remoteIdentity.connections.update("storage", {description:"New description"})
    ]);
    const safe = await identity.connections.getInfo("storage");
    assert.deepEqual(safe, {...created, label:"New label", description:"New description", modifiedAt:safe.modifiedAt, revision:3});
    assert.deepEqual((await identity.connections.list()).find(item => item.id === created.id), safe);
    const current = database.records(store).find(x => x.id === persisted.id);
    assert.deepEqual(current.authenticatedName, persisted.authenticatedName);
    assert.notDeepEqual(current.authInfo, persisted.authInfo);
    await remoteIdentity.connections.remove("storage");
    await remoteIdentity.connections.remove("storage");
    assert.equal(await identity.connections.has("storage"), false);
    const changes = events.filter(({event}) => event === "vault:changed");
    assert.equal(changes.filter(({detail}) => detail.action === "removed").length, 2);
    assert.ok(changes.every(({detail}) => Object.keys(detail).join(",") === "kind,action"));
});

test("Connection metadata tracks creation and modification across public reads and mutations", async () => {
    const {database, make} = fixture();
    const vault = make();
    await vault.initialize({password});
    const identity = await vault.identities.create({realm:"test-account", subject:"fixture"});

    // Advance the metadata clock without depending on wall time or changing the session deadline.
    const NativeDate = globalThis.Date;
    const stamps = ["2026-01-01T10:00:00.000Z", "2026-01-01T11:00:00.000Z", "2026-01-01T12:00:00.000Z"];
    let timestamp = stamps[0];
    setGlobal("Date", class extends NativeDate {
        constructor(...args) { super(...(args.length ? args : [timestamp])); }
    });
    const created = await identity.connections.create("example", bearer());
    assert.deepEqual([created.createdAt, created.modifiedAt, created.revision], [stamps[0], stamps[0], 1]);
    assert.deepEqual(await identity.connections.getInfo("example"), created);
    assert.deepEqual(await identity.connections.list(), [created]);

    timestamp = stamps[1];
    await identity.connections.update("example", {});
    assert.deepEqual(await identity.connections.getInfo("example"), created);
    await identity.connections.update("example", {label:"New label"});
    const updated = await identity.connections.getInfo("example");
    assert.deepEqual([updated.createdAt, updated.modifiedAt, updated.revision], [stamps[0], stamps[1], 2]);

    timestamp = stamps[2];
    await identity.connections.update("example", {authInfo:{token:"replacement"}});
    const replaced = await identity.connections.getInfo("example");
    assert.deepEqual(replaced, {...updated, modifiedAt:stamps[2], revision:3});
    assert.deepEqual(await identity.connections.list(), [replaced]);
    const [persisted] = database.records("connections");
    database.putRecord("connections", {...persisted, modifiedAt:"invalid timestamp"});
    await assert.rejects(identity.connections.getInfo("example"), /timestamp metadata is damaged/);
});

test("conditional mutations reject missing, replaced, and revised Connections without emitting events", async () => {
    const {database, make, events} = fixture();
    const vault = make(), remote = make();
    await Promise.all([vault.ready(), remote.ready()]);
    await vault.initialize({password});
    const identity = await vault.identities.create({realm:"test-account", subject:"fixture"});
    const remoteIdentity = await remote.identities.get(identity.id);
    const name = "storage";
    const saved = await identity.connections.create(name, bearer());
    const original = expectRecord(saved);
    await remoteIdentity.connections.remove(name, original);
    let count = events.filter(({event}) => event === "vault:changed").length;
    await assert.rejects(identity.connections.remove(name, original), conflict);
    await assert.rejects(identity.connections.update(name, {authInfo:{token:"for-original-realm-only"}}, original), conflict);
    assert.equal(events.filter(({event}) => event === "vault:changed").length, count);

    // The same name and revision now identify a different realm; even valid replacement data must not be written.
    const replacement = await remoteIdentity.connections.create(name, bearer("https://other.example/", "new-realm-token"));
    const before = database.records("connections");
    count = events.filter(({event}) => event === "vault:changed").length;
    await assert.rejects(identity.connections.update(name, {authInfo:{token:"for-original-realm-only"}}, original), conflict);
    await assert.rejects(identity.connections.remove(name, original), conflict);
    assert.deepEqual(database.records("connections"), before);
    assert.equal(events.filter(({event}) => event === "vault:changed").length, count);

    // A valid update advances exactly one revision; old snapshots (including no-op mutations) cannot be reused.
    const expected = expectRecord(replacement);
    for (const invalid of [null, {}, {expectedId:expected.expectedId}, {...expected, expectedId:"invalid"},
        {...expected, expectedRevision:0}, {...expected, expectedRevision:Number.MAX_SAFE_INTEGER + 1}, {...expected, extra:true}]) {
        await assert.rejects(identity.connections.remove(name, invalid), {name:"TypeError"});
    }
    await identity.connections.update(name, {}, expected);
    assert.equal(events.filter(({event}) => event === "vault:changed").length, count);
    await identity.connections.update(name, {label:"New label"}, expected);
    count = events.filter(({event}) => event === "vault:changed").length;
    await assert.rejects(remoteIdentity.connections.update(name, {label:"Stale label"}, expected), conflict);
    await assert.rejects(remoteIdentity.connections.update(name, {}, expected), conflict);
    await assert.rejects(remoteIdentity.connections.remove(name, expected), conflict);
    assert.equal(events.filter(({event}) => event === "vault:changed").length, count);
    const updated = await remoteIdentity.connections.getInfo(name);
    assert.deepEqual([updated.id, updated.revision, updated.realm, updated.label],
        [replacement.id, replacement.revision + 1, replacement.realm, "New label"]);
    await remoteIdentity.connections.remove(name, expectRecord(updated));
    assert.deepEqual(await identity.connections.list(), []);
});

test("conditional writes recheck identity and revision at the transaction boundary", {timeout:10_000}, async t => {
    const {database, make, events} = fixture();
    const vault = make(), remote = make();
    await Promise.all([vault.ready(), remote.ready()]);
    await vault.initialize({password});
    const identity = await vault.identities.create({realm:"test-account", subject:"fixture"});
    const remoteIdentity = await remote.identities.get(identity.id);
    const original = await identity.connections.create("storage", bearer());
    const storageWrite = VaultStorage.prototype.write;
    let gate;
    t.mock.method(VaultStorage.prototype, "write", async function (store, ...args) {
        // Hold one operation after its initial lookup and crypto work, before it opens the write transaction.
        if (store?.includes("connections") && gate) {
            const {entered, proceed} = gate;
            gate = undefined;
            entered.resolve();
            await proceed.promise;
        }
        return storageWrite.call(this, store, ...args);
    });
    const suspend = () => gate = {entered:Promise.withResolvers(), proceed:Promise.withResolvers()};
    const countChanges = () => events.filter(({event}) => event === "vault:changed").length;
    for (const mutate of [
        expected => identity.connections.update("storage", {label:"Stale label"}, expected),
        expected => identity.connections.remove("storage", expected)
    ]) {
        const snapshot = await identity.connections.getInfo("storage");
        const {entered, proceed} = suspend();
        const rejection = assert.rejects(mutate(expectRecord(snapshot)), conflict);
        await entered.promise;
        await remoteIdentity.connections.update("storage", {description:"Concurrent edit"}, expectRecord(snapshot));
        const count = countChanges();
        proceed.resolve();
        await rejection;
        assert.equal(countChanges(), count);
        assert.equal((await identity.connections.getInfo("storage")).revision, snapshot.revision + 1);
    }

    // Swap the record in the same gap, after the update has already selected and authenticated the original.
    const latest = await identity.connections.getInfo("storage");
    const {entered, proceed} = suspend();
    const rejection = assert.rejects(identity.connections.update("storage", {authInfo:{token:"stale-token"}}, expectRecord(latest)), conflict);
    await entered.promise;
    await remoteIdentity.connections.remove("storage", expectRecord(latest));
    const replacement = await remoteIdentity.connections.create("storage", {authType:"httpBasic", realm:"https://other.example/",
        authInfo:{username:"test", password:"secret"}});
    const before = database.records("connections"), count = countChanges();
    proceed.resolve();
    await rejection;
    assert.notEqual(replacement.id, original.id);
    assert.deepEqual(database.records("connections"), before);
    assert.equal(countChanges(), count);
});

test("realm selection is exact and fails closed on tampering or provider failure", async () => {
    assert.equal(normalizeRealm("https://STORAGE.example:443/docs"), root + "docs/");
    assert.equal(normalizeRealm(root + "%c3%a9"), root + "%C3%A9/");
    const scoped = "https://storage.example:8443/Docs/";
    assert.equal(matchesRealm(requestTarget("https://storage.example:8443/Docs?a=1"), scoped), true);
    for (const url of ["https://storage.example/Docs", "https://storage.example:8443/docs", "https://storage.example:8443/Docs2"]) {
        assert.equal(matchesRealm(requestTarget(url), scoped), false);
    }
    for (const url of ["ftp://localhost/", "http://@storage.example/", "https://@storage.example/", root + "a?", root + "#", root + "a//b",
        root + "a%2fb", root + "a%255Cb", root + "a%ff", root + "a;param", root + "%64ocs", "https:\\storage.example"]) {
        assert.throws(() => normalizeRealm(url), TypeError);
    }

    const {database, make} = fixture();
    const vault = make();
    await vault.initialize({password});
    const identity = await vault.identities.create({realm:"test-account", subject:"fixture"});
    await identity.connections.create("broad", bearer());
    await identity.connections.create("narrow", {authType:"httpBasic", realm:root + "docs", authInfo:{username:"e\u0301", password:"secret"}});
    await identity.connections.create("custom", {authType:"httpApiKey", realm:root + "files", authInfo:{headerName:"X-API-Key", apiKey:"synth-key"}});
    const outbound = [];
    setGlobal("fetch", async request => {
        outbound.push(request);
        return new Response(null, {status:401, statusText:"Unauthorized"});
    });
    const reply = await identity.connections.fetch(new URL(root + "docs?a=1"));
    assert.ok(reply instanceof Response);
    assert.equal(reply.status, 401);
    assert.equal(reply.body, null);
    assert.equal(outbound[0].headers.get("authorization"), "Basic " + Buffer.from("é:secret").toString("base64"));
    assert.deepEqual([outbound[0].credentials, outbound[0].redirect, outbound[0].cache, outbound[0].referrerPolicy],
        ["omit", "error", "no-store", "no-referrer"]);
    await identity.connections.fetch(new Request(root + "docs10"));
    assert.equal(outbound[1].headers.get("authorization"), "Bearer synthetic-token");
    await identity.connections.fetch(root + "files/download");
    assert.equal(outbound[2].headers.get("x-api-key"), "synth-key");
    for (const [url, options, expected] of [
        ["https://other.example/", {}, /No Vault Connection/], [root, {mode:"no-cors"}, /mode/], [root, {keepalive:true}, /keepalive/],
        [root, {headers:{Authorization:"caller"}}, /authentication/], [root + "files/", {headers:{"X-API-Key":"caller"}}, /authentication/]
    ]) await assert.rejects(identity.connections.fetch(url, options), expected);
    assert.equal(outbound.length, 3);

    const record = database.records("connections").find(x => x.name === "narrow");
    for (const fields of [{realm:root + "elsewhere/"}, {name:"manipulated"}, {authType:"httpBearer"}, {authInfo:record.description}]) {
        database.putRecord("connections", {...record, ...fields});
        await assert.rejects(identity.connections.fetch(root + "docs/a"), /damaged|validated/);
        assert.equal(outbound.length, 3);
    }
    database.putRecord("connections", record);
    setGlobal("fetch", async () => { throw new Error("private diagnostic"); });
    await assert.rejects(identity.connections.fetch(root + "docs/a"), /Connection network request failed/);
});

test("HTTP Basic Fetch and tests enforce the selected realm's scheme, origin and path scope", async () => {
    const {make} = fixture();
    const vault = make();
    await vault.initialize({password});
    const identity = await vault.identities.create({realm:"test-account", subject:"fixture"});
    const http = "http://localhost:8080/";
    const https = "https://localhost:8080/";
    const basic = (realm, password) => ({authType:"httpBasic", realm, authInfo:{username:"test", password}});
    // Verify that the wire credentials use NFC and preserve a colon in the password.
    const secure = await identity.connections.create("secure", {authType:"httpBasic", realm:https + "docs",
        authInfo:{username:"Cafe\u0301", password:"pin:e\u0301"}});
    assert.equal(secure.realm, https + "docs/");
    await assert.rejects(identity.connections.fetch(http + "docs"), {code:"connection-not-found"});
    await assert.rejects(identity.connections.create("bearer-http", bearer(http)), /requires an HTTPS realm/);
    await assert.rejects(identity.connections.create("api-http", {authType:"httpApiKey", realm:http,
        authInfo:{headerName:"X-API-Key", apiKey:"test"}}), /requires an HTTPS realm/);
    const plain = await identity.connections.create("plain", basic(http + "docs", "plain"));
    assert.equal(plain.realm, http + "docs/");

    // Both realms use the same host, port and path. Only the scheme selects the credentials.
    const outbound = [];
    setGlobal("fetch", async request => { outbound.push(request); return new Response(null, {status:204}); });
    await assert.rejects(vault.identities.fetch("https://other.example/docs"), {code:"connection-not-found"});
    await assert.rejects(identity.connections.fetch(http + "docs-other/file"), {code:"connection-not-found"});
    assert.equal(outbound.length, 0);
    await identity.connections.fetch(http + "docs/file");
    await identity.connections.fetch(https + "docs/file");
    assert.deepEqual(outbound.map(request => [request.url, request.headers.get("authorization"), request.redirect]), [
        [http + "docs/file", "Basic " + Buffer.from("test:plain").toString("base64"), "error"],
        [https + "docs/file", "Basic " + Buffer.from("Café:pin:é").toString("base64"), "error"]
    ]);

    // Both saved and draft testing admit HTTP Basic and keep the exact saved or supplied scope.
    assert.equal((await identity.connections.test({name:"plain", ...expectRecord(plain), url:http + "docs/test"})).status, 204);
    assert.equal((await identity.connections.test(basic(http + "docs", "draft"))).status, 204);
    assert.equal((await identity.connections.test({name:"secure", url:https + "docs/test"})).status, 204);
    assert.deepEqual(outbound.slice(2).map(request => [request.url, request.method, request.body, request.headers.get("authorization")]), [
        [http + "docs/test", "GET", null, "Basic " + Buffer.from("test:plain").toString("base64")],
        [http + "docs/", "GET", null, "Basic " + Buffer.from("test:draft").toString("base64")],
        [https + "docs/test", "GET", null, "Basic " + Buffer.from("Café:pin:é").toString("base64")]
    ]);
    for (const url of [https + "docs/test", http + "docs-other/test", "http://localhost:8081/docs/test", "http://other.example:8080/docs/test"]) {
        await assert.rejects(identity.connections.test({name:"plain", url}), /within the Connection's realm/);
        await assert.rejects(identity.connections.test({...basic(http + "docs", "draft"), url}), /within the Connection's realm/);
    }
    await assert.rejects(identity.connections.test(bearer(http)), /requires an HTTPS realm/);
    await assert.rejects(identity.connections.test({authType:"httpApiKey", realm:http, authInfo:{headerName:"X-API-Key", apiKey:"test"}}),
        /requires an HTTPS realm/);
    // IP addresses and related hostnames do not qualify for the localhost exception.
    for (const hostname of ["storage.example", "127.0.0.1", "[::1]", "localhost.example", "localhost."]) {
        const options = basic(`http://${hostname}:8080/docs`, "synthetic");
        await assert.rejects(identity.connections.create("remote-http", options), /requires an HTTPS realm/);
        await assert.rejects(identity.connections.test(options), /requires an HTTPS realm/);
    }
    assert.equal(outbound.length, 5);
});

test("native Request inheritance reaches the provider and preserves request-local cancellation", {timeout:10_000}, async t => {
    const {make} = fixture();
    const vault = make();
    await vault.initialize({password});
    const identity = await vault.identities.create({realm:"test-account", subject:"fixture"});
    await identity.connections.create("storage", bearer());
    const inputs = [];
    const providerFetch = HttpBearerProvider.fetch;
    t.mock.method(HttpBearerProvider, "fetch", function (request, ...args) {
        assert.ok(request instanceof Request);
        inputs.push(request);
        return providerFetch.call(this, request, ...args);
    });
    setGlobal("fetch", async request => new Response(await request.text()));
    const inherited = {method:undefined, body:undefined, headers:undefined, mode:undefined, integrity:undefined, signal:undefined};
    const controller = new AbortController();
    const source = (signal = controller.signal) => new Request(root, {method:"POST", body:"payload", headers:{"X-Test-Inherited":"yes"},
        mode:"same-origin", integrity:"sha256-original", signal});
    const request = source();
    const response = await identity.connections.fetch(request, inherited);
    assert.equal(await response.text(), "payload");
    const [received] = inputs;
    assert.deepEqual([received.method, received.headers.get("x-test-inherited"), received.mode, received.integrity, received.signal.aborted],
        ["POST", "yes", "same-origin", "sha256-original", false]);
    assert.deepEqual([received.credentials, received.redirect, received.cache, received.referrerPolicy], ["omit", "error", "no-store", "no-referrer"]);

    // Observe the actual dependent signal in the provider, after admission, without timing the abort.
    const entered = Promise.withResolvers(), aborted = Promise.withResolvers();
    setGlobal("fetch", request => new Promise((resolve, reject) => {
        entered.resolve();
        request.signal.addEventListener("abort", () => reject(request.signal.reason), {once:true});
    }));
    const pending = assert.rejects(identity.connections.fetch(source(), inherited), {name:"AbortError"});
    await entered.promise;
    inputs.at(-1).signal.addEventListener("abort", aborted.resolve, {once:true});
    controller.abort();
    await Promise.all([pending, aborted.promise]);
    const count = inputs.length;
    const cancelled = source();
    await assert.rejects(identity.connections.fetch(cancelled, inherited), {name:"AbortError"});
    assert.equal(cancelled.bodyUsed, false);
    assert.equal(cancelled.body.locked, false);
    assert.equal(inputs.length, count);

    // Null body inherits; null signal opts out. A real override replaces the inherited value.
    setGlobal("fetch", async request => new Response(await request.text()));
    assert.equal(await (await identity.connections.fetch(cancelled, {body:null, signal:null})).text(), "payload");
    assert.equal(inputs.at(-1).signal.aborted, false);
    const explicit = await identity.connections.fetch(source(), {method:"PUT", body:"", headers:{"X-Replaced":"yes"},
        mode:"cors", integrity:"", signal:new AbortController().signal});
    assert.equal(await explicit.text(), "");
    const overridden = inputs.at(-1);
    assert.deepEqual([overridden.method, overridden.headers.get("x-test-inherited"), overridden.headers.get("x-replaced"),
        overridden.mode, overridden.integrity, overridden.signal.aborted], ["PUT", null, "yes", "cors", "", false]);
    await assert.rejects(identity.connections.fetch(source(), {signal:null, headers:null}), TypeError);
});

test("Connection upload bodies are admitted once and active operations do not inherit the 150-second timeout", async () => {
    const handoffs = [], calls = [];
    const {make} = fixture((_source, message) => {
        if (message.type === "fetch-body") handoffs.push(message.body.kind);
    });
    const opened = Promise.withResolvers(), proceed = Promise.withResolvers();
    let vault = make({dialog:{async open() { opened.resolve(); await proceed.promise; await vault.unlock({password}); }}});
    await vault.initialize({password});
    const identity = await vault.identities.create({realm:"test-account", subject:"fixture"});
    await identity.connections.create("storage", bearer());
    await vault.lock();

    setGlobal("fetch", async request => {
        calls.push(request);
        return new Response(await request.arrayBuffer(), {status:201});
    });
    const stream = new ReadableStream({start(controller) { controller.enqueue(Uint8Array.of(7, 8)); controller.close(); }});
    const source = new Request(root, {method:"POST", body:stream, duplex:"half"});
    const pending = identity.connections.fetch(source, {method:undefined, body:undefined, signal:undefined});
    await opened.promise;
    assert.equal(source.body.locked, false);
    assert.equal(source.bodyUsed, false);
    assert.deepEqual(handoffs, []);
    const cancelled = new AbortController();
    const abandoned = identity.connections.fetch(root, {signal:cancelled.signal});
    cancelled.abort();
    await assert.rejects(abandoned, {name:"AbortError"});
    proceed.resolve();
    assert.deepEqual(new Uint8Array(await (await pending).arrayBuffer()), Uint8Array.of(7, 8));
    assert.deepEqual(handoffs, ["stream"]);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, "POST");

    const original = Uint8Array.of(9, 1, 2, 9);
    const binary = await identity.connections.fetch(root, {method:"POST", body:new DataView(original.buffer, 1, 2)});
    assert.deepEqual(new Uint8Array(await binary.arrayBuffer()), Uint8Array.of(1, 2));
    assert.deepEqual(original, Uint8Array.of(9, 1, 2, 9));
    const consumed = new Response("read already");
    await consumed.text();
    await assert.rejects(identity.connections.fetch(root, {method:"POST", body:consumed.body, duplex:"half"}), /consumed or locked/);

    const timerSet = globalThis.setTimeout, timerClear = globalThis.clearTimeout;
    const rpcTimers = new Set();
    setGlobal("setTimeout", (callback, duration, ...args) => {
        if (duration !== REQUEST_TIMEOUT) return timerSet(callback, duration, ...args);
        const timer = {callback};
        rpcTimers.add(timer);
        return timer;
    });
    setGlobal("clearTimeout", timer => {
        if (!rpcTimers.delete(timer)) timerClear(timer);
    });
    const entered = Promise.withResolvers(), respond = Promise.withResolvers();
    setGlobal("fetch", async () => { entered.resolve(); await respond.promise; return new Response("late"); });
    const long = identity.connections.fetch(root);
    await entered.promise;
    assert.equal(rpcTimers.size, 0);
    respond.resolve();
    assert.equal(await (await long).text(), "late");
});

test("streaming responses retain request-local and session cancellation, including after headers", async () => {
    const {make} = fixture();
    const vault = make(), remote = make();
    await Promise.all([vault.ready(), remote.ready()]);
    await vault.initialize({password});
    const identity = await vault.identities.create({realm:"test-account", subject:"fixture"});
    await identity.connections.create("storage", bearer());
    const stream = ({url, signal}) => {
        const finish = Promise.withResolvers();
        const response = new Response(new ReadableStream({
            start(controller) { controller.enqueue(new TextEncoder().encode(url)); },
            pull() { return finish.promise; },
            cancel() { finish.resolve(); }
        }));
        return {response, signal, finish};
    };
    const active = [];
    setGlobal("fetch", async request => {
        const operation = stream(request);
        active.push(operation);
        return operation.response;
    });
    const controller = new AbortController();
    const a = (await identity.connections.fetch(root + "a", {signal:controller.signal})).body.getReader();
    const b = (await remote.identities.fetch(root + "b")).body.getReader();
    assert.equal(new TextDecoder().decode((await a.read()).value), root + "a");
    assert.equal(new TextDecoder().decode((await b.read()).value), root + "b");
    controller.abort();
    await assert.rejects(a.read(), {name:"AbortError"});
    assert.equal(active[0].signal.aborted, true);
    assert.equal(active[1].signal.aborted, false);
    await vault.setSessionMinutes(120);
    await identity.connections.update("storage", {label:"Editable"});
    assert.equal(active[1].signal.aborted, false);
    await identity.connections.update("storage", {authInfo:{token:"replaced"}});
    await assert.rejects(b.read(), {name:"AbortError"});
    const c = (await identity.connections.fetch(root + "c")).body.getReader();
    await c.read();
    await remote.lock();
    await assert.rejects(c.read(), {name:"AbortError"});
    await flush();
    assert.ok(active.every(operation => operation.signal.aborted));
});

test("cancellation before headers is isolated; replacement, expiration, and removal stop admitted requests", async () => {
    const {make} = fixture();
    const vault = make(), remote = make();
    await Promise.all([vault.ready(), remote.ready()]);
    await vault.initialize({password});
    const identity = await vault.identities.create({realm:"test-account", subject:"fixture"});
    const remoteIdentity = await remote.identities.get(identity.id);
    await vault.setSessionMinutes(1);
    await identity.connections.create("storage", bearer());
    const gates = new Map(Array.from({length:6}, (_, i) => ["/" + i, Promise.withResolvers()]));
    setGlobal("fetch", request => new Promise((resolve, reject) => {
        const signal = request.signal;
        signal.addEventListener("abort", () => reject(signal.reason), {once:true});
        gates.get(new URL(request.url).pathname).resolve({signal, resolve});
    }));
    const caller = new AbortController();
    const a = assert.rejects(identity.connections.fetch(root + 0, {signal:caller.signal}), {name:"AbortError"});
    const b = remote.identities.fetch(root + 1);
    const [first, second] = await Promise.all([gates.get("/0").promise, gates.get("/1").promise]);
    caller.abort();
    await a;
    assert.equal(first.signal.aborted, true);
    assert.equal(second.signal.aborted, false);
    second.resolve(new Response(null, {status:204}));
    assert.equal((await b).status, 204);

    const replaced = assert.rejects(identity.connections.fetch(root + 2), {name:"AbortError"});
    await gates.get("/2").promise;
    await remote.unlock({password});
    await replaced;
    const disconnected = assert.rejects(identity.connections.fetch(root + 3), /connection.*lost/i);
    const other = remote.identities.fetch(root + 4);
    const [, remaining] = await Promise.all([gates.get("/3").promise, gates.get("/4").promise]);
    worker.connections[0].right.close();
    await disconnected;
    assert.equal(remaining.signal.aborted, false);
    const removed = assert.rejects(other, {name:"AbortError"});
    await remoteIdentity.connections.remove("storage");
    await removed;

    await remoteIdentity.connections.create("storage", bearer());
    const expired = assert.rejects(remote.identities.fetch(root + 5), {name:"AbortError"});
    await gates.get("/5").promise;
    const NativeDate = globalThis.Date;
    setGlobal("Date", class extends NativeDate { static now() { return NativeDate.now() + 120_000; } });
    assert.equal(await remote.ready(), "locked");
    await expired;
});

test("Connection tests return local diagnostics for all providers without persisting or disclosing data", async () => {
    const messages = [];
    const {database, make, events} = fixture((_source, message) => messages.push(message));
    const vault = make({dialog:{open() { assert.fail("Testing must not open the unlock dialog."); }}});
    await vault.initialize({password});
    const identity = await vault.identities.create({realm:"test-account", subject:"fixture"});
    const configurations = [
        [bearer(root, "synth-bearer"), "authorization", "Bearer synth-bearer", 200],
        [{authType:"httpBasic", realm:root, authInfo:{username:"test", password:"synth-basic"}}, "authorization",
            "Basic " + Buffer.from("test:synth-basic").toString("base64"), 401],
        [{authType:"httpApiKey", realm:root, authInfo:{headerName:"X-API-Key", apiKey:"synth-key"}}, "x-api-key", "synth-key", 503]
    ];
    const changes = () => events.filter(({event, detail}) => event === "vault:changed" && detail.kind === "connection");
    const marker = "synth-remote-secret";
    for (const [configuration, header, value, status] of configurations) {
        let cancelled = false;
        setGlobal("fetch", async request => {
            assert.deepEqual([request.method, request.body, request.url], ["GET", null, root]);
            assert.equal(request.headers.get(header), value);
            assert.deepEqual([request.credentials, request.cache, request.redirect, request.referrerPolicy, request.mode],
                ["omit", "no-store", "error", "no-referrer", "cors"]);
            return new Response(new ReadableStream({
                pull() { assert.fail("Test must not read the response body."); },
                cancel() { cancelled = true; }
            }, {highWaterMark:0}), {status, statusText:marker, headers:{"X-Private":marker}});
        });
        const result = await identity.connections.test(configuration);
        assert.deepEqual(result, {status, statusText:"", duration:result.duration});
        assert.ok(Number.isSafeInteger(result.duration) && result.duration >= 0);
        assert.equal(cancelled, true);
    }
    assert.deepEqual(database.records("connections"), []);
    assert.deepEqual(database.records("secrets"), []);
    assert.deepEqual(changes(), []);
    assert.equal(messages.some(message => message.type === "fetch-body-required" || message.type === "fetch-done"), false);
    assert.equal(JSON.stringify(messages.filter(message => message.type === "result")).includes("synth-"), false);

    await vault.lock();
    await assert.rejects(identity.connections.test(bearer()), /locked/);
});

test("custom HTTP Authorization keeps credentials private and streams uploads through the guarded transport", async () => {
    const {database, make, events} = fixture();
    const vault = make();
    await vault.initialize({password});
    const identity = await vault.identities.create({realm:"test-account", subject:"fixture"});
    const data = {scheme:"ApiKey", token:"synthetic-private-token"};
    const options = {authType:"httpAuthorization", realm:root, authInfo:data};
    for (const scheme of ["Basic", "bEaReR", "DiGeSt", "NTLM", "Negotiate", "bad scheme", "bad/scheme", "Token\n"]) {
        await assert.rejects(identity.connections.create("custom", {...options, authInfo:{...data, scheme}}), /reserved|schema/);
    }
    for (const token of ["", " leading", "trailing ", "a\tb", "x\r\nInjected: yes", "x\x7f", "x\ud800", "xé"]) {
        await assert.rejects(identity.connections.create("custom", {...options, authInfo:{...data, token}}), /schema/);
    }
    const saved = await identity.connections.create("custom", options);
    const uploaded = Promise.withResolvers();
    let tail, requests = 0;
    setGlobal("fetch", async request => {
        requests++;
        assert.deepEqual([request.credentials, request.redirect, request.cache, request.referrerPolicy], ["omit", "error", "no-store", "no-referrer"]);
        assert.equal(request.headers.get("authorization"), `${data.scheme} ${data.token}`);
        if (request.body) {
            const reader = request.body.getReader();
            assert.deepEqual((await reader.read()).value, new Uint8Array([1, 2]));
            uploaded.resolve();
            assert.deepEqual((await reader.read()).value, new Uint8Array([3]));
            assert.equal((await reader.read()).done, true);
        }
        return new Response(null, {status:204});
    });
    await assert.rejects(identity.connections.fetch(root, {headers:{Authorization:"Other value"}}), /authentication/);
    assert.equal(requests, 0);
    const body = new ReadableStream({start(controller) { tail = controller; controller.enqueue(new Uint8Array([1, 2])); }});
    const upload = identity.connections.fetch(root, {method:"POST", body, duplex:"half"});
    await uploaded.promise;
    tail.enqueue(new Uint8Array([3]));
    tail.close();
    assert.equal((await upload).status, 204);
    assert.equal((await identity.connections.test({name:saved.name, ...expectRecord(saved)})).status, 204);
    assert.equal((await identity.connections.test(options)).status, 204);
    const metadata = [saved, await identity.connections.list(), await vault.identities.listConnectionProviders(), database.records("connections"), events];
    assert.ok(!JSON.stringify(metadata).includes(data.token));
});

test("HTTP Message Signature validates PKCS#8 before writes and signs the exact body, multipart boundary and final headers", async t => {
    const {make} = fixture();
    const vault = make();
    await vault.initialize({password});
    const identity = await vault.identities.create({realm:"test-account", subject:"fixture"});
    const {data, publicKey} = signingCredentials("prime256v1", 'fixture "quoted" \\ key');
    const options = {authType:"httpSignature", realm:root, authInfo:data};
    const imports = t.mock.method(crypto.subtle, "importKey");
    const wrongCurve = signingCredentials("secp384r1").data.key;
    for (const key of ["%", "MZ==", "AA==", "A".repeat(4097), wrongCurve, btoa("-----BEGIN PRIVATE KEY-----")]) {
        await assert.rejects(identity.connections.create("signer", {...options, authInfo:{...data, key}}), /schema|Base64|PKCS#8/);
    }
    await assert.rejects(identity.connections.create("signer", {...options, authInfo:{...data, keyId:"key\r\n"}}), /schema/);
    const saved = await identity.connections.create("signer", options);
    await assert.rejects(identity.connections.update("signer", {authInfo:{...data, key:wrongCurve}}, expectRecord(saved)), /ECDSA P-256/);
    assert.deepEqual(await identity.connections.getInfo("signer"), saved);
    await assert.rejects(identity.connections.test({...options, authInfo:{...data, key:"AA=="}}), /Check the provider configuration/);
    const importCount = imports.mock.calls.filter(({arguments:args}) => args[0] === "pkcs8").length;

    const observed = [];
    setGlobal("fetch", async request => {
        const body = Buffer.from(await request.arrayBuffer());
        observed.push({url:request.url, method:request.method, headers:request.headers, body});
        return new Response(null, {status:200});
    });
    const url = root + "objects%3A/data?x=%2f&x=2";
    const bytes = new Uint8Array([0, 1, 127, 128, 255]);
    for (const name of ["Signature", "Signature-Input", "Content-Digest", "Authorization", "User-Agent", "Accept-Encoding", "Sec-Fetch-Site"]) {
        await assert.rejects(identity.connections.fetch(url, {headers:{[name]:"conflict"}}), /authentication|cannot be covered/);
    }
    await assert.rejects(identity.connections.fetch(url, {headers:{"X-Document":"é"}}), /cannot be covered/);
    assert.equal(observed.length, 0);
    await identity.connections.fetch(url, {method:"PUT", body:bytes, headers:{"X-Document":"a", "Content-Type":"application/octet-stream"}});
    assert.deepEqual(observed[0].body, Buffer.from(bytes));
    const multipart = new FormData();
    multipart.set("caption", "client text");
    multipart.set("attachment", new Blob([bytes]), "fixture.bin");
    await identity.connections.fetch(url, {method:"POST", body:multipart});
    assert.equal(observed[1].url, url);
    const form = await new Response(observed[1].body, {headers:observed[1].headers}).formData();
    assert.equal(form.get("caption"), "client text");
    assert.deepEqual(Buffer.from(await form.get("attachment").arrayBuffer()), Buffer.from(bytes));
    assert.equal((await identity.connections.test({name:"signer", url, ...expectRecord(saved)})).status, 200);
    const replacement = signingCredentials();
    assert.equal((await identity.connections.test({...options, authInfo:replacement.data, url})).status, 200);
    const nonces = [
        verifySignature(observed[0], publicKey, data.keyId, ["x-document"]),
        verifySignature(observed[1], publicKey, data.keyId),
        verifySignature(observed[2], publicKey, data.keyId),
        verifySignature(observed[3], replacement.publicKey, replacement.data.keyId)
    ];
    assert.equal(new Set(nonces).size, nonces.length);
    assert.deepEqual(observed.slice(2).map(({method, body}) => [method, body.length]), [["GET", 0], ["GET", 0]]);
    assert.equal((await identity.connections.getInfo("signer")).revision, saved.revision);
    const pkcs8 = imports.mock.calls.filter(({arguments:args}) => args[0] === "pkcs8");
    assert.equal(pkcs8.length - importCount, 4);
    assert.ok(pkcs8.every(({arguments:[, bytes, algorithm, extractable, usages]}) => bytes.every(byte => byte === 0) &&
        algorithm.namedCurve === "P-256" && !extractable && usages.join() === "sign"));
});

test("HTTP Message Signature accepts C2SP v1.0.1 vectors and rejects changes to the signed bytes", async t => {
    for (const {name, data, spki, message, digest, signature} of mlDsaVectors) await t.test(name, async t => {
        let publicKey;
        try { publicKey = await crypto.subtle.importKey("spki", spki, name, false, ["verify"]); }
        catch (error) {
            if (error.name === "NotSupportedError") return t.skip(`Native Web Crypto cannot import ${name} SPKI`);
            throw error;
        }
        const check = (body, bytes = signature, key = publicKey, operation = {name}) => crypto.subtle.verify(operation, key, bytes, body);
        assert.equal(createHash("sha256").update(message).digest("hex"), digest);
        try { assert.equal(await check(message), true); }
        catch (error) {
            if (error.name === "NotSupportedError") return t.skip(`Native Web Crypto cannot verify ${name} signatures`);
            throw error;
        }
        const base = message.toString("ascii");
        for (const changed of [base.replace("GET", "POST"), base.replace(data.algorithm, "ml-dsa-unknown"),
            base.replaceAll("\n", "\r\n"), base + "\n", "\0\0" + base]) {
            assert.equal(await check(Buffer.from(changed)), false);
        }
        assert.equal(await check(createHash("sha256").update(message).digest()), false);
        assert.equal(await check(message, signature, publicKey, {name, context:Uint8Array.of(1)}), false);
        const otherSpki = Buffer.from(spki);
        otherSpki[otherSpki.length - 1] ^= 1;
        const otherKey = await crypto.subtle.importKey("spki", otherSpki, name, false, ["verify"]);
        assert.equal(await check(message, signature, otherKey), false);
        const modified = Buffer.from(signature);
        modified[0] ^= 1;
        for (const changed of [modified, signature.subarray(1), Buffer.concat([signature, Uint8Array.of(0)])]) {
            assert.equal(await check(message, changed), false);
        }
    });
});

for (const {name, data, spki, message, signature} of mlDsaVectors) test(`${name} Connections validate seeds and send interoperable signatures`,
    {timeout:10_000}, async t => {
    const {make, database} = fixture();
    const vault = make();
    const providers = await vault.identities.listConnectionProviders();
    const schema = providers.find(({id}) => id === "httpSignature").optionsSchema;
    assert.deepEqual(schema.properties.algorithm.enum, ["ecdsa-p256-sha256", "hmac-sha256", ...mlDsaVectors.map(({data}) => data.algorithm)]);
    assert.equal(schema.properties.key.writeOnly, true);
    await vault.initialize({password});
    const identity = await vault.identities.create({realm:"test-account", subject:"fixture"});
    let requests = 0;
    setGlobal("fetch", async request => {
        const body = Buffer.from(await request.arrayBuffer());
        verifySignature({url:request.url, method:request.method, headers:request.headers, body},
            mlDsaPublicKey(spki), data.keyId, request.headers.has("x-document") ? ["x-document"] : [], data.algorithm);
        requests++;
        return new Response(null, {status:200});
    });
    const realm = root + data.algorithm + "/";
    const options = {authType:"httpSignature", realm, authInfo:data};
    const importKey = crypto.subtle.importKey;
    let lastImport;
    const seedImport = t.mock.method(crypto.subtle, "importKey", async function (format, bytes, algorithm, extractable, usages) {
        const imported = await importKey.call(this, format, bytes, algorithm, extractable, usages);
        if (format === "raw-seed") lastImport = {bytes, imported};
        return imported;
    });
    for (const key of [data.key + "\n", "-----BEGIN PRIVATE KEY-----", "%", "AA==", "---_", "A".repeat(43) + "B",
        "A".repeat(42) + "B=", Buffer.alloc(33).toString("base64"), Buffer.alloc(2560).toString("base64"),
        signingCredentials().data.key]) {
        await assert.rejects(identity.connections.create(name, {...options, authInfo:{...data, key}}), /Base64|32-byte|schema/);
    }
    await assert.rejects(identity.connections.create(name, {...options, authInfo:{...data, algorithm:name}}), /schema/);
    await assert.rejects(identity.connections.create(name, {...options, realm:"http://example.test/"}), /HTTPS realm/);

    const before = requests;
    let saved;
    try { saved = await identity.connections.create(name, options); }
    catch (error) {
        if (/does not support.*Web Crypto/.test(error.message)) return t.skip(`Native Web Crypto cannot import ${name} raw-seed keys`);
        throw error;
    }
    const {imported, bytes} = lastImport;
    assert.equal(bytes.length, 32);
    assert.ok(bytes.every(byte => byte === 0));
    assert.deepEqual([imported.type, imported.algorithm.name, imported.extractable, [...imported.usages]], ["private", name, false, ["sign"]]);
    assert.equal(Object.hasOwn(saved, "authInfo"), false);
    const stored = database.records("connections").find(({id}) => id === saved.id);
    assert.deepEqual(Object.keys(stored.authInfo).sort(), ["ciphertext", "iv"]);
    assert.equal(verify(null, message, mlDsaPublicKey(spki), signature), true);

    await assert.rejects(identity.connections.fetch(realm, {headers:{signature:"conflict"}}), /authentication/);
    await assert.rejects(identity.connections.test({...options, url:root}), /within the Connection/);
    try {
        assert.equal((await identity.connections.fetch(realm, {method:"POST", body:Uint8Array.of(0, 255), headers:{"x-document":"signed"}})).status, 200);
    } catch (error) {
        if (/does not support.*Web Crypto/.test(error.message)) return t.skip(`Native Web Crypto cannot sign with ${name}`);
        throw error;
    }
    assert.equal((await identity.connections.test({name, ...expectRecord(saved)})).status, 200);
    assert.equal((await identity.connections.test(options)).status, 200);
    assert.equal(requests - before, 3);

    // Partial native support must fail after admission checks without dispatch or generic corruption errors.
    const sign = crypto.subtle.sign;
    const unsupported = /does not support.*Web Crypto.*ML-DSA/;
    const nativeUnsupported = t.mock.method(crypto.subtle, "sign", function (algorithm, ...args) {
        if (algorithm.name === name) throw new DOMException("Native diagnostic", "NotSupportedError");
        return sign.call(this, algorithm, ...args);
    });
    await assert.rejects(identity.connections.fetch(realm), unsupported);
    await assert.rejects(identity.connections.test({name}), unsupported);
    await assert.rejects(identity.connections.test(options), unsupported);
    nativeUnsupported.mock.restore();

    const entered = Promise.withResolvers(), proceed = Promise.withResolvers();
    const pending = t.mock.method(crypto.subtle, "sign", async function (algorithm, ...args) {
        if (algorithm.name === name) { entered.resolve(); await proceed.promise; }
        return sign.call(this, algorithm, ...args);
    });
    const signing = identity.connections.fetch(realm);
    const rejected = assert.rejects(signing, /cancel|changed|interrupted/i);
    try {
        await entered.promise;
        await identity.connections.update(name, {authInfo:{...data, keyId:"replacement"}}, expectRecord(saved));
    } finally { proceed.resolve(); }
    await rejected;
    pending.mock.restore();
    assert.equal(requests - before, 3);

    // Older runtimes can reject the key format itself. Other Connections still route normally.
    await identity.connections.create("bearer", bearer(root + "other/"));
    seedImport.mock.restore();
    const unavailable = t.mock.method(crypto.subtle, "importKey", function (format, ...args) {
        if (format === "raw-seed") throw new TypeError("Unknown format.");
        return importKey.call(this, format, ...args);
    });
    await vault.lock();
    await vault.unlock({password});
    assert.equal((await identity.connections.getInfo(name)).id, saved.id);
    await identity.connections.update(name, {description:"Edited without ML-DSA"});
    await assert.rejects(identity.connections.create("unsupported", options), unsupported);
    await assert.rejects(identity.connections.update(name, {authInfo:data}), unsupported);
    await assert.rejects(identity.connections.fetch(realm), unsupported);
    await assert.rejects(identity.connections.test({name}), unsupported);
    await assert.rejects(identity.connections.test(options), unsupported);
    assert.equal(requests - before, 3);
    setGlobal("fetch", async request => {
        assert.equal(request.headers.get("authorization"), "Bearer synthetic-token");
        return new Response(null, {status:204});
    });
    assert.equal((await vault.identities.fetch(root + "other/")).status, 204);
    await identity.connections.remove(name);
    unavailable.mock.restore();
});

test("ML-DSA Fetch rechecks ambiguous routes, streams responses, and cancels on owner removal", {timeout:10_000}, async t => {
    const {make} = fixture();
    const vault = make(), peer = make();
    await vault.initialize({password});
    const owner = await vault.identities.create({realm:"test-account", subject:"first"});
    const competitor = await peer.identities.create({realm:"test-account", subject:"second"});
    const vector = mlDsaVectors.find(({name}) => name === "ML-DSA-65");
    const draft = {authType:"httpSignature", realm:root, authInfo:vector.data};
    setGlobal("fetch", async () => new Response(null, {status:200}));
    try {
        await owner.connections.create("signer", draft);
        assert.equal((await owner.connections.test(draft)).status, 200);
    } catch (error) {
        if (/does not support.*Web Crypto/.test(error.message)) return t.skip(error.message);
        throw error;
    }

    // Introduce another eligible owner while native signing is in flight.
    const entered = Promise.withResolvers(), proceed = Promise.withResolvers();
    const sign = crypto.subtle.sign;
    const suspended = t.mock.method(crypto.subtle, "sign", async function (...args) {
        entered.resolve();
        await proceed.promise;
        return sign.apply(this, args);
    });
    let dispatched = false;
    setGlobal("fetch", async () => { dispatched = true; return new Response(); });
    const ambiguous = assert.rejects(vault.identities.fetch(root), {code:"connection-ambiguous"});
    try {
        await entered.promise;
        await competitor.connections.create("other", bearer());
    } finally { proceed.resolve(); }
    await ambiguous;
    suspended.mock.restore();
    assert.equal(dispatched, false);

    // An explicit owner can still dispatch, and owner removal cancels its already streaming response.
    let targetSignal;
    setGlobal("fetch", async request => {
        targetSignal = request.signal;
        verifySignature({method:request.method, url:request.url, headers:request.headers, body:Buffer.alloc(0)},
            mlDsaPublicKey(vector.spki), vector.data.keyId, [], vector.data.algorithm);
        return new Response(new ReadableStream({start(controller) {
            controller.enqueue(Uint8Array.of(42));
        }}));
    });
    const handle = await peer.identities.get(owner.id);
    const reader = (await handle.connections.fetch(root)).body.getReader();
    assert.deepEqual((await reader.read()).value, Uint8Array.of(42));
    await vault.identities.remove(owner.id);
    await assert.rejects(reader.read(), {name:"AbortError"});
    assert.equal(targetSignal.aborted, true);
});

test("HTTP Message Signature cannot persist a key after its Vault session ends during validation", {timeout:10_000}, async t => {
    const {database, make} = fixture();
    const vault = make();
    await vault.initialize({password});
    const identity = await vault.identities.create({realm:"test-account", subject:"fixture"});
    const {data} = signingCredentials();
    const options = {authType:"httpSignature", realm:root, authInfo:data};
    const entered = Promise.withResolvers(), release = Promise.withResolvers(), finished = Promise.withResolvers();
    const importKey = crypto.subtle.importKey;
    t.mock.method(crypto.subtle, "importKey", async function (...args) {
        const key = await importKey.apply(this, args);
        if (args[0] === "pkcs8") {
            entered.resolve();
            await release.promise;
            finished.resolve();
        }
        return key;
    });
    const pending = assert.rejects(identity.connections.create("signer", options), /session|lock|cancel/i);
    await entered.promise;
    await vault.lock();
    release.resolve();
    await Promise.all([pending, finished.promise]);
    await flush();
    assert.deepEqual(database.records("connections"), []);
});

test("HTTP Message Signature bounds uploads and cancels body reading, cryptography and outbound Fetch", {timeout:10_000}, async t => {
    const {make} = fixture();
    const vault = make();
    await vault.initialize({password});
    const identity = await vault.identities.create({realm:"test-account", subject:"fixture"});
    const {data} = signingCredentials();
    await identity.connections.create("signer", {authType:"httpSignature", realm:root, authInfo:data});
    let requests = 0;
    setGlobal("fetch", async request => {
        requests++;
        assert.equal((await request.arrayBuffer()).byteLength, 8 * 1024 * 1024);
        return new Response(null, {status:204});
    });
    const limit = 8 * 1024 * 1024;
    assert.equal((await identity.connections.fetch(root, {method:"POST", body:new Uint8Array(limit)})).status, 204);
    const oversized = Promise.withResolvers();
    const tooBig = new ReadableStream({start(controller) { controller.enqueue(new Uint8Array(limit + 1)); }, cancel:oversized.resolve});
    await assert.rejects(identity.connections.fetch(root, {method:"POST", body:tooBig, duplex:"half"}), /8 MiB/);
    await oversized.promise;

    // Cancel a live upload blocked in body reading.
    let caller = new AbortController();
    const reading = Promise.withResolvers(), cancelled = Promise.withResolvers();
    const stalled = new ReadableStream({start(controller) { controller.enqueue(new Uint8Array([1])); }, pull:reading.resolve, cancel:cancelled.resolve},
        {highWaterMark:0});
    const read = assert.rejects(identity.connections.fetch(root, {method:"POST", body:stalled, duplex:"half", signal:caller.signal}), /cancel|abort/i);
    await reading.promise;
    caller.abort();
    await Promise.all([read, cancelled.promise]);

    // A native sign may finish after cancellation, but its result cannot reach Fetch.
    const entered = Promise.withResolvers(), release = Promise.withResolvers();
    const sign = crypto.subtle.sign;
    t.mock.method(crypto.subtle, "sign", async function (...args) {
        entered.resolve();
        await release.promise;
        return sign.apply(this, args);
    });
    caller = new AbortController();
    const signing = assert.rejects(identity.connections.fetch(root, {signal:caller.signal}), /cancel|abort/i);
    await entered.promise;
    caller.abort();
    release.resolve();
    await signing;
    assert.equal(requests, 1);

    const sent = Promise.withResolvers();
    setGlobal("fetch", request => new Promise((_, reject) => {
        request.signal.addEventListener("abort", () => reject(request.signal.reason), {once:true});
        sent.resolve(request.signal);
    }));
    caller = new AbortController();
    const fetching = assert.rejects(identity.connections.fetch(root, {signal:caller.signal}), /cancel|abort/i);
    const signal = await sent.promise;
    caller.abort();
    await fetching;
    assert.equal(signal.aborted, true);
});

test("HTTP Digest matches the RFC 7616 SHA-256 vector and verifies the exact HEAD target and escaped challenge values", async () => {
    const expected = await digestResponse({username:"Mufasa", password:"Circle of Life", realm:"http-auth@example.org",
        method:"GET", uri:"/dir/index.html", nonce:"7ypf/xlj9XXwfDPEoM4URrv/xwf94BcCAzFZH4GiTo0v",
        cnonce:"f2/wE4q74E6zIJEtWaHKaf5wv/H5QzzpXusqGemxURZJ", nc:"00000001"}, () => {});
    assert.equal(expected, "753927fa0e85d155564e2e272a28d1802ca10daf4496794697cf8db5856cb6c1");

    const {make} = fixture();
    const vault = make();
    await vault.initialize({password});
    const identity = await vault.identities.create({realm:"test-account", subject:"fixture"});
    const data = {username:'fixture"\\', password:" keep : spaces "};
    const options = {authType:"httpDigest", realm:root + "signed/", authInfo:data};
    for (const invalid of [{username:"with:colon", password:"a"}, {username:"a", password:"ñ"}, {username:"a\n", password:"b"},
        {username:"a", password:"\ud800"}, {username:"a", password:""}]) {
        await assert.rejects(identity.connections.create("digest", {...options, authInfo:invalid}), /schema/);
    }
    const saved = await identity.connections.create("digest", options);
    const uri = "/signed/%3A?x=%2f&x=2";
    const realmText = 'gé,"path"';
    const realm = Buffer.from(realmText).toString("latin1");
    const nonce = "nonce,1", opaque = 'opaque"\\,2';
    const header = 'Negotiate YWJj==, Digest realm="legacy", nonce="md5", algorithm=MD5, qop="auth", ' +
        `Digest realm=${JSON.stringify(realm)}, qop="auth-int, auth", nonce=${JSON.stringify(nonce)}, algorithm=sha-256, ` +
        `opaque=${JSON.stringify(opaque)}, charset=UTF-8, userhash=false, domain="https://elsewhere.test/", Basic realm="other"`;
    let attempts = 0, discarded = 0;
    const cnonces = [];
    setGlobal("fetch", async request => {
        attempts++;
        assert.deepEqual([request.credentials, request.redirect, request.body], ["omit", "error", null]);
        const authorization = request.headers.get("authorization");
        if (!authorization) return new Response(new ReadableStream({cancel() { discarded++; }}),
            {status:401, headers:{"WWW-Authenticate":header}});
        const nc = cnonces.length === 0 ? "00000001" : "00000002";
        cnonces.push(verifyDigest(authorization, {method:request.method, uri, ...data, realm, realmText, nonce, opaque, nc}));
        return new Response(null, {status:401, headers:{"WWW-Authenticate":'Digest stale=true'}});
    });
    for (const method of ["POST", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
        await assert.rejects(identity.connections.fetch(root.slice(0, -1) + uri, {method}), /only bodyless GET and HEAD/);
    }
    await assert.rejects(identity.connections.fetch("https://elsewhere.test/"), /No Vault Connection/);
    assert.equal(attempts, 0);
    const url = root.slice(0, -1) + uri;
    assert.equal((await identity.connections.fetch(url, {method:"HEAD"})).status, 401);
    assert.equal((await identity.connections.test({name:"digest", url, ...expectRecord(saved)})).status, 401);
    assert.deepEqual([attempts, discarded], [4, 2]);
    assert.notEqual(cnonces[0], cnonces[1]);
    const info = await identity.connections.getInfo("digest");
    assert.ok(info.lastUsedAt);
    assert.deepEqual([info.modifiedAt, info.revision], [saved.modifiedAt, saved.revision]);
});

test("HTTP Digest rejects malformed or unsupported challenges without another request or usage update", async () => {
    const {make} = fixture();
    const vault = make();
    await vault.initialize({password});
    const identity = await vault.identities.create({realm:"test-account", subject:"fixture"});
    const data = {username:"fixture", password:"synthetic"};
    const options = {authType:"httpDigest", realm:root, authInfo:data};
    await identity.connections.create("digest", options);
    let challenge, anonymous, attempts = 0, cancelled = 0;
    setGlobal("fetch", async request => {
        attempts++;
        assert.equal(request.headers.get("authorization"), null);
        return new Response(new ReadableStream({cancel() { cancelled++; }}), {
            status:anonymous ? 200 : 401, headers:challenge ? {"WWW-Authenticate":challenge} : {}
        });
    });
    const prefix = 'Digest realm="fixture", nonce="n", ';
    for (const [value, pattern] of [
        [null, /expose WWW-Authenticate/], ['Basic realm="only basic"', /supported HTTP Digest/],
        [prefix + 'algorithm=MD5, qop="auth"', /supported HTTP Digest/], [prefix + 'qop="auth"', /supported HTTP Digest/],
        [prefix + 'algorithm=SHA-256-sess, qop="auth"', /supported HTTP Digest/],
        [prefix + 'algorithm=SHA-256, qop="auth-int"', /supported HTTP Digest/], [prefix + "algorithm=SHA-256", /supported HTTP Digest/],
        [prefix + 'algorithm=SHA-256, qop="auth", userhash=true', /supported HTTP Digest/],
        [prefix + 'algorithm=SHA-256, qop="auth", charset=ISO-8859-1', /supported HTTP Digest/],
        [prefix + 'algorithm=SHA-256, qop="auth", ReAlM="contradiction"', /malformed WWW-Authenticate/],
        [prefix + 'algorithm=SHA-256, qop="auth', /malformed WWW-Authenticate/],
        [prefix + "x".repeat(8192), /malformed WWW-Authenticate/]
    ]) {
        challenge = value;
        const before = attempts;
        await assert.rejects(identity.connections.fetch(root), pattern);
        assert.equal(attempts, before + 1);
    }
    anonymous = true;
    await assert.rejects(identity.connections.fetch(root), /requires an HTTP 401/);
    assert.equal(cancelled, attempts);
    assert.equal((await identity.connections.getInfo("digest")).lastUsedAt, null);
});

test("HTTP Digest rechecks cancellation and credential replacement between challenge and follow-up", {timeout:10_000}, async t => {
    const {make} = fixture();
    const vault = make(), remote = make();
    await Promise.all([vault.ready(), remote.ready()]);
    await vault.initialize({password});
    const identity = await vault.identities.create({realm:"test-account", subject:"fixture"});
    const remoteIdentity = await remote.identities.get(identity.id);
    const data = {username:"fixture", password:"synthetic"};
    const record = await identity.connections.create("digest", {authType:"httpDigest", realm:root, authInfo:data});
    const digest = crypto.subtle.digest;
    let gate, count = 0, discarded = 0;
    t.mock.method(crypto.subtle, "digest", async function (...args) {
        gate.entered.resolve();
        await gate.release.promise;
        return digest.apply(this, args);
    });
    setGlobal("fetch", async request => {
        count++;
        assert.equal(request.headers.get("authorization"), null);
        return new Response(new ReadableStream({cancel() { discarded++; }}),
            {status:401, headers:{"WWW-Authenticate":'Digest realm="fixture", nonce="fresh", algorithm=SHA-256, qop="auth"'}});
    });
    for (const action of ["cancel", "replace"]) {
        const controller = new AbortController();
        gate = {entered:Promise.withResolvers(), release:Promise.withResolvers()};
        const request = action === "cancel" ? identity.connections.fetch(root, {signal:controller.signal}) :
            identity.connections.test({name:"digest", ...expectRecord(record)});
        const pending = assert.rejects(request, /abort|cancel|changed/i);
        await gate.entered.promise;
        assert.equal(discarded, count);
        if (action === "cancel") controller.abort();
        else await remoteIdentity.connections.update("digest", {authInfo:{...data, password:"replacement"}}, expectRecord(record));
        gate.release.resolve();
        await pending;
    }
    assert.equal(count, 2);
    assert.equal((await identity.connections.getInfo("digest")).lastUsedAt, null);
});

test("HTTP Digest tests time the full exchange and update saved usage once per UTC minute", {timeout:10_000}, async t => {
    const {database, make} = fixture();
    const vault = make();
    await vault.initialize({password});
    const identity = await vault.identities.create({realm:"test-account", subject:"fixture"});
    const data = {username:"fixture", password:"synthetic"};
    const options = {authType:"httpDigest", realm:root, authInfo:data};
    const saved = await identity.connections.create("digest", options);
    const start = Date.now();
    const minute = start - start % 60_000;
    const date = t.mock.method(Date, "now", () => minute + 900);
    let elapsed = 0;
    setGlobal("performance", {now:() => elapsed});
    const challenge = () => new Response(null,
        {status:401, headers:{"WWW-Authenticate":'Digest realm="fixture", nonce="fresh", algorithm=SHA-256, qop="auth"'}});
    setGlobal("fetch", async request => {
        elapsed += request.headers.has("authorization") ? 25 : 50;
        return request.headers.has("authorization") ? new Response(null, {status:403}) : challenge();
    });
    const original = database.records("connections");
    const report = {status:403, statusText:"", duration:75};
    assert.deepEqual(await identity.connections.test({...options, authInfo:{...data, password:"draft"}}), report);
    assert.deepEqual(database.records("connections"), original);
    assert.deepEqual(await identity.connections.test({name:"digest", ...expectRecord(saved)}), report);
    const used = {...saved, lastUsedAt:new Date(minute + 900).toISOString()};
    assert.deepEqual(await identity.connections.getInfo("digest"), used);
    date.mock.mockImplementation(() => minute + 59_999);
    assert.equal((await identity.connections.fetch(root)).status, 403);
    assert.deepEqual(await identity.connections.getInfo("digest"), used);
    date.mock.mockImplementation(() => minute + 60_000);
    assert.equal((await identity.connections.fetch(root)).status, 403);
    assert.deepEqual(await identity.connections.getInfo("digest"), {...used, lastUsedAt:new Date(minute + 60_000).toISOString()});

    // The timer created before the probe remains in force while the authenticated request is pending.
    const schedule = globalThis.setTimeout, clear = globalThis.clearTimeout;
    const timers = new Set(), initial = Promise.withResolvers(), followup = Promise.withResolvers();
    setGlobal("setTimeout", (callback, duration, ...args) => {
        if (duration !== CONNECTION_TEST_TIMEOUT) return schedule(callback, duration, ...args);
        const timer = {callback};
        timers.add(timer);
        return timer;
    });
    setGlobal("clearTimeout", timer => { if (!timers.delete(timer)) clear(timer); });
    setGlobal("fetch", request => {
        if (!request.headers.has("authorization")) {
            initial.resolve([...timers]);
            return Promise.resolve(challenge());
        }
        return new Promise((_, reject) => {
            request.signal.addEventListener("abort", () => reject(request.signal.reason), {once:true});
            followup.resolve([...timers]);
        });
    });
    const timedOut = assert.rejects(identity.connections.test({name:"digest"}), /Connection test timed out/);
    const pending = await initial.promise;
    assert.equal(pending.length, 1);
    assert.deepEqual(await followup.promise, pending);
    pending[0].callback();
    await timedOut;
    assert.equal(timers.size, 0);
});

test("Connection testing selects the named configuration and validates before network execution", async () => {
    const {database, make, events} = fixture();
    const vault = make(), remote = make();
    await Promise.all([vault.ready(), remote.ready()]);
    await vault.initialize({password});
    const identity = await vault.identities.create({realm:"test-account", subject:"fixture"});
    const remoteIdentity = await remote.identities.get(identity.id);
    const broad = await identity.connections.create("broad", bearer(root, "synth-broad"));
    await identity.connections.create("narrow", bearer(root + "docs", "synth-narrow"));
    const url = root + "docs/status";
    const sent = [];
    const changed = () => events.filter(({event}) => event === "vault:changed").length;
    const count = changed(), initial = database.records("connections");
    setGlobal("fetch", async request => {
        sent.push(request.headers.get("authorization"));
        return new Response(null, {status:204});
    });
    await identity.connections.fetch(url);
    await identity.connections.test({name:"broad", ...expectRecord(broad), url});
    assert.deepEqual(sent, ["Bearer synth-narrow", "Bearer synth-broad"]);
    const before = database.records("connections");
    for (const [index, record] of before.entries()) {
        assert.equal(new Date(record.lastUsedAt).toISOString(), record.lastUsedAt);
        assert.deepEqual(record, {...initial[index], lastUsedAt:record.lastUsedAt});
    }
    for (const candidate of [
        {name:"broad", ...bearer()}, {...bearer(), method:"POST"}, {...bearer(), headers:{}}, {...bearer(), body:"data"},
        {name:"broad", expectedId:broad.id}, {name:"broad", ...expectRecord(broad), expectedRevision:0},
        {name:"broad", url:root + "#fragment"}, {name:"narrow", url:root + "docs-other"}, {...bearer(), url:"https://other.example/"},
        {...bearer(), url:root + "docs%2Fstatus"}, {...bearer(), url:"not-a-url"}, {...bearer(), url:null},
        bearer("http://storage.example/"),
        bearer(root, "bad token"), {authType:"unknown", realm:root, authInfo:{}}
    ]) await assert.rejects(identity.connections.test(candidate), TypeError);
    await assert.rejects(identity.connections.test({name:"broad", expectedId:crypto.randomUUID(), expectedRevision:broad.revision}), conflict);
    await assert.rejects(identity.connections.test({name:"broad", expectedId:broad.id, expectedRevision:broad.revision + 1}), conflict);
    assert.equal(sent.length, 2);

    // Destination validation precedes opening saved provider ciphertext, even if it is damaged.
    const record = before.find(record => record.id === broad.id);
    database.putRecord("connections", {...record, authInfo:record.description});
    await assert.rejects(identity.connections.test({name:"broad", url:"https://other.example/"}), /within the Connection's realm/);
    await assert.rejects(identity.connections.test({name:"broad"}), /configuration cannot be validated/);
    database.putRecord("connections", record);
    setGlobal("fetch", async () => { throw new Error("synth-sensitive-network-message"); });
    await assert.rejects(identity.connections.test({name:"broad"}), {message:"Unable to complete the connection test."});
    assert.equal(changed(), count);
    assert.deepEqual(database.records("connections"), before);

    // Removing and recreating the same name must not satisfy the old expected identity.
    await remoteIdentity.connections.remove("broad");
    await remoteIdentity.connections.create("broad", bearer("https://other.example/"));
    await assert.rejects(identity.connections.test({name:"broad", ...expectRecord(broad)}), conflict);
});

test("a saved test rechecks its revision after provider preparation", {timeout:10_000}, async t => {
    const {make} = fixture();
    const vault = make(), remote = make();
    await Promise.all([vault.ready(), remote.ready()]);
    await vault.initialize({password});
    const identity = await vault.identities.create({realm:"test-account", subject:"fixture"});
    const remoteIdentity = await remote.identities.get(identity.id);
    const record = await identity.connections.create("saved", bearer());
    const entered = Promise.withResolvers(), proceed = Promise.withResolvers();
    const originalFetch = HttpBearerProvider.fetch;
    t.mock.method(HttpBearerProvider, "fetch", async function (...args) {
        entered.resolve();
        await proceed.promise;
        return originalFetch.apply(this, args);
    });
    setGlobal("fetch", () => assert.fail("A changed Connection must not reach network execution."));
    const pending = assert.rejects(identity.connections.test({name:"saved", ...expectRecord(record)}), conflict);
    await entered.promise;
    await remoteIdentity.connections.update("saved", {label:"Different revision"}, expectRecord(record));
    proceed.resolve();
    await pending;
});

test("Connection test timeout and caller cancellation are request-local", {timeout:10_000}, async () => {
    const {make} = fixture();
    const vault = make();
    await vault.initialize({password});
    const identity = await vault.identities.create({realm:"test-account", subject:"fixture"});
    const schedule = globalThis.setTimeout, clear = globalThis.clearTimeout;
    const testTimers = new Set();
    assert.equal(CONNECTION_TEST_TIMEOUT, 15_000);
    setGlobal("setTimeout", (callback, duration, ...args) => {
        if (duration !== CONNECTION_TEST_TIMEOUT) return schedule(callback, duration, ...args);
        const timer = {callback};
        testTimers.add(timer);
        return timer;
    });
    setGlobal("clearTimeout", timer => { if (!testTimers.delete(timer)) clear(timer); });
    const entries = new Map(Array.from({length:3}, (_, i) => ["/" + i, Promise.withResolvers()]));
    setGlobal("fetch", request => new Promise((resolve, reject) => {
        const {signal} = request;
        signal.addEventListener("abort", () => reject(signal.reason), {once:true});
        entries.get(new URL(request.url).pathname).resolve({signal, resolve});
    }));
    const caller = new AbortController();
    const cancelled = assert.rejects(identity.connections.test({...bearer(), url:root + "0"}, {signal:caller.signal}), {name:"AbortError"});
    await entries.get("/0").promise;
    const timedOut = assert.rejects(identity.connections.test({...bearer(), url:root + "1"}), /Connection test timed out/);
    const timed = await entries.get("/1").promise;
    const other = identity.connections.test({...bearer(), url:root + "2"});
    const remaining = await entries.get("/2").promise;
    const [first, second] = testTimers;
    caller.abort();
    await cancelled;
    await flush();
    assert.equal(testTimers.has(first), false);
    second.callback();
    await timedOut;
    assert.equal(timed.signal.aborted, true);
    assert.equal(remaining.signal.aborted, false);
    remaining.resolve(new Response(null, {status:204}));
    assert.equal((await other).status, 204);
    assert.equal(testTimers.size, 0);
    assert.equal(await vault.ready(), "unlocked");
    await assert.rejects(identity.connections.test(bearer(), {signal:caller.signal}), {name:"AbortError"});
    await assert.rejects(identity.connections.test(bearer(), {signal:null}), TypeError);
});

test("Vault invalidation and saved credential mutations cancel tests", {timeout:10_000}, async () => {
    const {make} = fixture();
    const vault = make(), remote = make();
    await Promise.all([vault.ready(), remote.ready()]);
    await vault.initialize({password});
    const identity = await vault.identities.create({realm:"test-account", subject:"fixture"});
    const remoteIdentity = await remote.identities.get(identity.id);
    let entered;
    setGlobal("fetch", request => new Promise((resolve, reject) => {
        const {signal} = request;
        signal.addEventListener("abort", () => reject(signal.reason), {once:true});
        entered.resolve({signal, resolve});
    }));
    const start = options => {
        entered = Promise.withResolvers();
        return {result:identity.connections.test(options), outbound:entered.promise};
    };
    await identity.connections.create("saved", bearer());
    for (const [options, invalidate] of [
        [{name:"saved"}, () => remoteIdentity.connections.update("saved", {authInfo:{token:"new-token"}})],
        [{name:"saved"}, () => remoteIdentity.connections.remove("saved")],
        [bearer(), () => remote.unlock({password})],
        [bearer(), () => remote.lock()]
    ]) {
        const {result, outbound} = start(options);
        const rejection = assert.rejects(result, {name:"AbortError"});
        const {signal} = await outbound;
        await invalidate();
        await rejection;
        assert.equal(signal.aborted, true);
    }

    await remote.unlock({password});
    const disconnected = start(bearer());
    const rejection = assert.rejects(disconnected.result, /connection was lost/);
    const {signal} = await disconnected.outbound;
    worker.connections[0].right.dispatchEvent(new Event("close"));
    await rejection;
    await flush();
    assert.equal(signal.aborted, true);
    assert.equal(await remote.ready(), "unlocked");

    await remote.setSessionMinutes(1);
    await remote.unlock({password});
    entered = Promise.withResolvers();
    const expired = assert.rejects(remoteIdentity.connections.test(bearer()), {name:"AbortError"});
    await entered.promise;
    const NativeDate = globalThis.Date;
    setGlobal("Date", class extends NativeDate { static now() { return NativeDate.now() + 120_000; } });
    assert.equal(await remote.ready(), "locked");
    await expired;
});

test("an incompatible five-store database is not migrated, and a lock can abort a pending Connection write", async () => {
    const old = createIndexedDB({version:1, stores:{metadata:{}, keys:{}, certificates:{}, passkeys:{}, secrets:{}}});
    setGlobal("indexedDB", old.indexedDB);
    await assert.rejects(new VaultCore({storage:new VaultStorage("old")}).ready(), /incompatible storage version/);
    assert.equal(Object.keys(old.schema()).length, 5);
    const previousMetadata = {id:"vault", version:2};
    const previous = createIndexedDB({version:2, stores:{metadata:{records:[previousMetadata]}}});
    setGlobal("indexedDB", previous.indexedDB);
    await assert.rejects(new VaultCore({storage:new VaultStorage("previous")}).ready(), /incompatible storage version/);
    assert.deepEqual(previous.records("metadata"), [previousMetadata]);
    assert.deepEqual(Object.keys(previous.schema()), ["metadata"]);

    const incorrect = createIndexedDB({version:3, stores:{metadata:{}, keys:{}, certificates:{}, passkeys:{}, secrets:{}, identities:{}, connections:{}}});
    setGlobal("indexedDB", incorrect.indexedDB);
    await assert.rejects(new VaultCore({storage:new VaultStorage("wrong-indexes")}).ready(), /incompatible store or index layout/);

    const {database, make} = fixture();
    const vault = make();
    await vault.initialize({password});
    const identity = await vault.identities.create({realm:"test-account", subject:"fixture"});
    const commit = Promise.withResolvers();
    database.beforeNextCommit("connections", commit.resolve);
    const creating = assert.rejects(identity.connections.create("cancelled", bearer()), /lock|abort/i);
    const release = await commit.promise;
    await vault.lock();
    release();
    await creating;
    assert.deepEqual(database.records("connections"), []);
});

test("Secret ciphertext failures are wrapped only while the admitted session remains valid", async () => {
    const {database, make} = fixture();
    const vault = make();
    await vault.initialize({password});
    await vault.secrets.set("token", "synthetic secret");
    const [record] = database.records("secrets");
    const ciphertext = new Uint8Array(record.ciphertext);
    ciphertext[0] ^= 1;
    database.putRecord("secrets", {...record, ciphertext});
    await assert.rejects(vault.secrets.get("token", {interactive:false}), /Secret cannot be decrypted or is damaged/);
});

test("Connection usage: 600 responses in one UTC minute write once and skip redundant transactions", async t => {
    const {database, make, events} = fixture();
    const writes = t.mock.method(VaultStorage.prototype, "write");
    const names = observeRouting(t);
    const minute = Date.parse("2026-12-04T15:30:00Z");
    let now = minute;
    t.mock.method(Date, "now", () => now);
    const vault = make(), remote = make();
    await vault.initialize({password});
    const identity = await vault.identities.create({realm:"test-account", subject:"fixture"});
    const remoteIdentity = await remote.identities.get(identity.id);
    const selected = await identity.connections.create("selected", bearer(root + "docs"));
    await identity.connections.create("parent", bearer());
    const ownerSnapshot = await vault.identities.getInfo(identity.id);
    const changes = () => events.filter(({event}) => event === "vault:changed").length;
    const before = changes(), expires = vault.sessionExpiresAt;
    writes.mock.resetCalls();
    setGlobal("fetch", async () => new Response(null, {status:401}));
    const use = async () => assert.equal((await identity.connections.fetch(root + "docs/item")).status, 401);

    // Advance a deterministic clock by 100 ms per response, without waiting in real time.
    for (let i = 0; i < 600; i++) {
        now = minute + 45 + i * 100;
        await use();
    }
    const first = new Date(minute + 45).toISOString();
    assert.equal(database.putCount("connections"), 1);
    assert.equal(database.putCount("identities"), 1);
    assert.equal(writes.mock.callCount(), 1);
    assert.equal(names.length, 2, "usage did not invalidate the authenticated routing identities");
    assert.deepEqual(await remoteIdentity.connections.getInfo("selected"), {...selected, lastUsedAt:first});
    assert.deepEqual(await remote.identities.getInfo(identity.id), {...ownerSnapshot, lastUsedAt:first});
    assert.equal((await identity.connections.getInfo("parent")).lastUsedAt, null);

    // Exercise the first event of the new minute and then a regressed clock.
    now = minute + 60_002;
    await use();
    assert.equal(database.putCount("connections"), 2);
    assert.equal(database.putCount("identities"), 2);
    assert.equal(writes.mock.callCount(), 2);
    assert.equal((await identity.connections.getInfo("selected")).lastUsedAt, new Date(now).toISOString());
    now = minute - 1;
    await use();
    assert.equal(writes.mock.callCount(), 2);
    assert.equal(changes(), before);
    assert.equal(vault.sessionExpiresAt, expires);
    await remoteIdentity.connections.update("selected", {label:"Still current"}, expectRecord(selected));
});

test("Concurrent Connection responses recheck usage inside the write transaction", async t => {
    const {database, make} = fixture();
    const vault = make();
    const now = Date.parse("2026-12-04T15:30:59.983Z");
    t.mock.method(Date, "now", () => now);
    await vault.initialize({password});
    const identity = await vault.identities.create({realm:"test-account", subject:"fixture"});
    await identity.connections.create("shared", bearer());
    const original = database.records("connections")[0];
    const gate = Promise.withResolvers(), both = Promise.withResolvers();
    let requests = 0;
    setGlobal("fetch", async () => {
        if (++requests === 2) both.resolve();
        await gate.promise;
        return new Response(null, {status:500});
    });
    const first = identity.connections.fetch(root);
    const second = identity.connections.fetch(root);
    await both.promise;
    await vault.identities.update(identity.id, {label:"Changed during Fetch"});
    const beforeUsage = await vault.identities.getInfo(identity.id);
    gate.resolve();
    assert.deepEqual((await Promise.all([first, second])).map(response => response.status), [500, 500]);
    assert.deepEqual(database.records("connections"), [{...original, lastUsedAt:new Date(now).toISOString()}]);
    assert.equal(database.putCount("connections"), 1, "both preflight snapshots saw null, but only one put was attempted");
    assert.deepEqual(await vault.identities.getInfo(identity.id), {...beforeUsage, lastUsedAt:new Date(now).toISOString()});
});

test("Only a saved Connection test updates usage; fetch metadata failures are best effort", async t => {
    const {database, make} = fixture();
    const vault = make();
    let now = Date.parse("2026-12-04T15:30:59.983Z");
    t.mock.method(Date, "now", () => now);
    await vault.initialize({password});
    const identity = await vault.identities.create({realm:"test-account", subject:"fixture"});
    const created = await identity.connections.create("saved", bearer());
    const [original] = database.records("connections");
    const [owner] = database.records("identities");
    assert.equal(created.lastUsedAt, null);
    await assert.rejects(identity.connections.create("other", {...bearer(), lastUsedAt:null}), /Invalid Connection options/u);
    await assert.rejects(identity.connections.update("saved", {lastUsedAt:null}), /Invalid Connection options/u);
    setGlobal("fetch", async () => new Response(null, {status:403}));
    assert.equal((await identity.connections.test(bearer(root, "unsaved-replacement"))).status, 403);
    assert.deepEqual(database.records("connections"), [original]);
    assert.deepEqual(database.records("identities"), [owner]);
    setGlobal("fetch", async () => { throw new Error("offline"); });
    await assert.rejects(identity.connections.fetch(root), /network request failed/u);
    await assert.rejects(identity.connections.fetch("https://outside.example/"), /No Vault Connection/u);
    assert.equal(database.putCount("connections"), 0);

    // Saved tests count even on HTTP errors. A storage failure cannot hide a valid remote response.
    setGlobal("fetch", async () => new Response(null, {status:404}));
    const entered = Promise.withResolvers(), resume = Promise.withResolvers();
    const write = VaultStorage.prototype.write;
    t.mock.method(VaultStorage.prototype, "write", async function (...args) {
        entered.resolve();
        await resume.promise;
        return write.apply(this, args);
    });
    const pending = identity.connections.test({name:"saved", ...expectRecord(created)});
    await entered.promise;
    const first = new Date(now).toISOString();
    now += 20;
    resume.resolve();
    assert.equal((await pending).status, 404);
    assert.deepEqual(database.records("connections"), [{...original, lastUsedAt:first}]);
    assert.deepEqual(database.records("identities"), [{...owner, lastUsedAt:first}]);
    database.failNextPut("connections");
    assert.equal((await identity.connections.fetch(root)).status, 404);
    assert.deepEqual(database.records("connections"), [{...original, lastUsedAt:first}]);
});

test("Connection usage survives body cancellation, but locking or aborting cancels a pending usage write", async t => {
    const {database, make} = fixture();
    const vault = make(), remote = make();
    let now = Date.parse("2026-12-04T15:30:59.983Z");
    t.mock.method(Date, "now", () => now);
    await vault.initialize({password});
    const identity = await vault.identities.create({realm:"test-account", subject:"fixture"});
    const remoteIdentity = await remote.identities.get(identity.id);
    const saved = await identity.connections.create("saved", bearer());
    setGlobal("fetch", async () => new Response(new ReadableStream({}, {highWaterMark:0}), {status:200}));
    const response = await identity.connections.fetch(root);
    const first = new Date(now).toISOString();
    assert.deepEqual(await remoteIdentity.connections.getInfo("saved"), {...saved, lastUsedAt:first});
    await response.body.cancel();
    assert.equal((await remoteIdentity.connections.getInfo("saved")).lastUsedAt, first);

    // Stop the qualifying transaction after its put request but before commit.
    for (const lock of [false, true]) {
        now += 60_000;
        const controller = new AbortController();
        const entered = Promise.withResolvers(), resume = Promise.withResolvers();
        database.beforeNextCommit("connections", commit => {
            entered.resolve();
            void resume.promise.then(commit);
        });
        const pending = identity.connections.fetch(root, {signal:controller.signal});
        const rejected = assert.rejects(pending, {name:"AbortError"});
        await entered.promise;
        if (lock) await remote.lock();
        else controller.abort();
        resume.resolve();
        await rejected;
        if (lock) await vault.unlock({password});
        assert.equal((await identity.connections.getInfo("saved")).lastUsedAt, first);
    }
});
