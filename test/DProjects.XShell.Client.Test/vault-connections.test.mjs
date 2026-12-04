import assert from "node:assert/strict";
import {afterEach, test} from "node:test";
import {setImmediate as flush} from "node:timers/promises";
import {createIndexedDB, createWorkerEnvironment, Vault} from "./fixtures/vault.mjs";
import VaultCore from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/vault/core.js";
import VaultStorage from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/vault/storage.js";
import HttpBearerProvider from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/vault/connections/providers/http-bearer.js";
import {normalizeRealm, matchesRealm, requestTarget} from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/vault/connections/realm.js";
import {CONNECTION_TEST_TIMEOUT, REQUEST_TIMEOUT} from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/vault/protocol.js";

const password = "connections synthetic test password";
const root = "https://storage.example/";
const bearer = (realm = root, token = "synthetic-token") => ({type:"httpBearer", realm, data:{token}});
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

test("locked provider discovery returns only cloned schemas; the worker enforces those schemas and semantic constraints", async () => {
    const {make} = fixture();
    const vault = make();
    assert.equal(await vault.ready(), "uninitialized");
    const providers = await vault.connections.listProviders();
    assert.deepEqual(providers.map(p => p.id), ["httpBasic", "httpBearer", "httpApiKey"]);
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
    ]) await assert.rejects(vault.connections.create("invalid", {type, realm:root, data}), {name:"TypeError"});

    await vault.connections.create("basic", {type:"httpBasic", realm:root, data:{username:"test", password:"secret"}});
    await assert.rejects(vault.connections.update("basic", {data:{username:"test"}}), /provider options schema/);
    await assert.rejects(vault.connections.update("basic", {data:{username:"test", password:""}}), /provider options schema/);
    await vault.lock();
    const again = await vault.connections.listProviders();
    assert.equal(again[1].optionsSchema.properties.token.writeOnly, true);
    assert.equal(await vault.connections.has("basic"), true);
    for (const action of [() => vault.connections.getInfo("basic"), () => vault.connections.list(),
        () => vault.connections.update("basic", {}), () => vault.connections.rename("basic", "new"), () => vault.connections.remove("basic"),
        () => vault.connections.create("new", bearer()), () => vault.connections.fetch(root, {interactive:false})]) {
        await assert.rejects(action(), /locked/i);
    }
});

test("Connection mutations preserve encrypted identity, enforce atomic uniqueness, and broadcast no confidential data", async () => {
    const {database, make, events} = fixture();
    const vault = make(), remote = make();
    await Promise.all([vault.ready(), remote.ready()]);
    await vault.initialize({password});
    const store = "connections";
    const created = await vault.connections.create("storage", {...bearer(root + "docs"),
        label:"Synthetic label", description:"Synthetic description"});
    assert.equal(created.realm, root + "docs/");
    assert.equal(created.revision, 1);
    assert.equal(created.createdAt, created.modifiedAt);
    const [persisted] = database.records(store);
    for (const field of ["authenticatedName", "label", "description", "data"]) {
        assert.equal(persisted[field].iv.byteLength, 12);
        assert.ok(persisted[field].ciphertext.byteLength >= 16);
    }
    assert.equal(new Set(["authenticatedName", "label", "description", "data"].map(field => Buffer.from(persisted[field].iv).toString("hex"))).size, 4);
    assert.equal(persisted.name, created.name);
    assert.equal("data" in created, false);
    for (const options of [{type:"httpBearer"}, {realm:root}, {id:created.id}, {data:{}}, {description:5}, {options:{}}]) {
        await assert.rejects(vault.connections.update(created.name, options), {name:"TypeError"});
    }
    await assert.rejects(remote.connections.create("same realm", bearer(root + "docs/")), /already exists/i);
    await assert.rejects(remote.connections.create("storage", bearer()), /already exists/i);
    const competing = await Promise.allSettled([
        vault.connections.create("Z", bearer(root + "similar")),
        remote.connections.create("Y", bearer(root + "similar/"))
    ]);
    assert.equal(competing.filter(x => x.status === "fulfilled").length, 1);
    await remote.connections.update("storage", {});
    await remote.connections.rename("storage", "storage");
    assert.equal((await remote.connections.getInfo("storage")).revision, 1);
    await remote.connections.rename("storage", "A");
    const renamed = database.records(store).find(x => x.id === persisted.id);
    assert.deepEqual(renamed.data, persisted.data);
    assert.notDeepEqual(renamed.authenticatedName, persisted.authenticatedName);
    assert.equal(renamed.revision, 2);
    await Promise.all([
        vault.connections.update("A", {label:"New label", data:{token:"replacement"}}),
        remote.connections.update("A", {description:"New description"})
    ]);
    const safe = await vault.connections.getInfo("A");
    assert.deepEqual(safe, {...created, name:"A", label:"New label", description:"New description", modifiedAt:safe.modifiedAt, revision:4});
    assert.equal((await vault.connections.list())[0].id, created.id);
    assert.notDeepEqual(database.records(store).find(x => x.id === persisted.id).data, persisted.data);
    await remote.connections.remove("A");
    await remote.connections.remove("A");
    assert.equal(await vault.connections.has("A"), false);
    const changes = events.filter(({event}) => event === "vault:changed");
    assert.equal(changes.filter(({detail}) => detail.action === "removed").length, 2);
    assert.ok(changes.every(({detail}) => Object.keys(detail).join(",") === "kind,action"));
});

test("Connection metadata tracks creation and modification across public reads and mutations", async () => {
    const {database, make} = fixture();
    const vault = make();
    await vault.initialize({password});

    // Advance the metadata clock without depending on wall time or changing the session deadline.
    const NativeDate = globalThis.Date;
    const stamps = ["2026-01-01T10:00:00.000Z", "2026-01-01T11:00:00.000Z", "2026-01-01T12:00:00.000Z"];
    let timestamp = stamps[0];
    setGlobal("Date", class extends NativeDate {
        constructor(...args) { super(...(args.length ? args : [timestamp])); }
    });
    const created = await vault.connections.create("example", bearer());
    assert.deepEqual([created.createdAt, created.modifiedAt, created.revision], [stamps[0], stamps[0], 1]);
    assert.deepEqual(await vault.connections.getInfo("example"), created);
    assert.deepEqual(await vault.connections.list(), [created]);

    timestamp = stamps[1];
    await vault.connections.update("example", {});
    await vault.connections.rename("example", "example");
    assert.deepEqual(await vault.connections.getInfo("example"), created);
    await vault.connections.update("example", {label:"New label"});
    const updated = await vault.connections.getInfo("example");
    assert.deepEqual([updated.createdAt, updated.modifiedAt, updated.revision], [stamps[0], stamps[1], 2]);

    timestamp = stamps[2];
    await vault.connections.rename("example", "renamed");
    const renamed = await vault.connections.getInfo("renamed");
    assert.deepEqual([renamed.id, renamed.createdAt, renamed.modifiedAt, renamed.revision], [created.id, stamps[0], stamps[2], 3]);
    assert.deepEqual(await vault.connections.list(), [renamed]);
    const [persisted] = database.records("connections");
    database.putRecord("connections", {...persisted, modifiedAt:"invalid timestamp"});
    await assert.rejects(vault.connections.getInfo("renamed"), /timestamp metadata is damaged/);
});

test("conditional mutations reject missing, replaced, and revised Connections without emitting events", async () => {
    const {database, make, events} = fixture();
    const vault = make(), remote = make();
    await Promise.all([vault.ready(), remote.ready()]);
    await vault.initialize({password});
    const name = "storage";
    const saved = await vault.connections.create(name, bearer());
    const original = expectRecord(saved);
    await remote.connections.remove(name, original);
    let count = events.filter(({event}) => event === "vault:changed").length;
    await assert.rejects(vault.connections.remove(name, original), conflict);
    await assert.rejects(vault.connections.update(name, {data:{token:"for-original-realm-only"}}, original), conflict);
    await assert.rejects(vault.connections.rename(name, "new", original), conflict);
    assert.equal(events.filter(({event}) => event === "vault:changed").length, count);

    // The same name and revision now identify a different realm; even valid replacement data must not be written.
    const replacement = await remote.connections.create(name, bearer("https://other.example/", "new-realm-token"));
    const before = database.records("connections");
    count = events.filter(({event}) => event === "vault:changed").length;
    await assert.rejects(vault.connections.update(name, {data:{token:"for-original-realm-only"}}, original), conflict);
    await assert.rejects(vault.connections.rename(name, "new", original), conflict);
    await assert.rejects(vault.connections.remove(name, original), conflict);
    assert.deepEqual(database.records("connections"), before);
    assert.equal(events.filter(({event}) => event === "vault:changed").length, count);

    // A valid update advances exactly one revision; old snapshots (including no-op mutations) cannot be reused.
    const expected = expectRecord(replacement);
    for (const invalid of [null, {}, {expectedId:expected.expectedId}, {...expected, expectedId:"invalid"},
        {...expected, expectedRevision:0}, {...expected, expectedRevision:Number.MAX_SAFE_INTEGER + 1}, {...expected, extra:true}]) {
        await assert.rejects(vault.connections.remove(name, invalid), {name:"TypeError"});
    }
    await vault.connections.update(name, {}, expected);
    await vault.connections.rename(name, name, expected);
    assert.equal(events.filter(({event}) => event === "vault:changed").length, count);
    await vault.connections.update(name, {label:"New label"}, expected);
    count = events.filter(({event}) => event === "vault:changed").length;
    await assert.rejects(remote.connections.update(name, {label:"Stale label"}, expected), conflict);
    await assert.rejects(remote.connections.update(name, {}, expected), conflict);
    await assert.rejects(remote.connections.rename(name, name, expected), conflict);
    await assert.rejects(remote.connections.rename(name, "new", expected), conflict);
    await assert.rejects(remote.connections.remove(name, expected), conflict);
    assert.equal(events.filter(({event}) => event === "vault:changed").length, count);
    await vault.connections.rename(name, "new", {...expected, expectedRevision:expected.expectedRevision + 1});
    const renamed = await remote.connections.getInfo("new");
    assert.deepEqual([renamed.id, renamed.revision, renamed.realm, renamed.label],
        [replacement.id, replacement.revision + 2, replacement.realm, "New label"]);
    await remote.connections.remove("new", expectRecord(renamed));
    assert.deepEqual(await vault.connections.list(), []);
});

test("conditional writes recheck identity and revision at the transaction boundary", {timeout:10_000}, async t => {
    const {database, make, events} = fixture();
    const vault = make(), remote = make();
    await Promise.all([vault.ready(), remote.ready()]);
    await vault.initialize({password});
    const original = await vault.connections.create("storage", bearer());
    const storageWrite = VaultStorage.prototype.write;
    let gate;
    t.mock.method(VaultStorage.prototype, "write", async function (store, ...args) {
        // Hold one operation after its initial lookup and crypto work, before it opens the write transaction.
        if (store === "connections" && gate) {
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
        expected => vault.connections.update("storage", {label:"Stale label"}, expected),
        expected => vault.connections.rename("storage", "stale-name", expected),
        expected => vault.connections.remove("storage", expected)
    ]) {
        const snapshot = await vault.connections.getInfo("storage");
        const {entered, proceed} = suspend();
        const rejection = assert.rejects(mutate(expectRecord(snapshot)), conflict);
        await entered.promise;
        await remote.connections.update("storage", {description:"Concurrent edit"}, expectRecord(snapshot));
        const count = countChanges();
        proceed.resolve();
        await rejection;
        assert.equal(countChanges(), count);
        assert.equal((await vault.connections.getInfo("storage")).revision, snapshot.revision + 1);
    }

    // Swap the record in the same gap, after the update has already selected and authenticated the original.
    const latest = await vault.connections.getInfo("storage");
    const {entered, proceed} = suspend();
    const rejection = assert.rejects(vault.connections.update("storage", {data:{token:"stale-token"}}, expectRecord(latest)), conflict);
    await entered.promise;
    await remote.connections.remove("storage", expectRecord(latest));
    const replacement = await remote.connections.create("storage", {type:"httpBasic", realm:"https://other.example/",
        data:{username:"test", password:"secret"}});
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
    await vault.connections.create("broad", bearer());
    await vault.connections.create("narrow", {type:"httpBasic", realm:root + "docs", data:{username:"e\u0301", password:"secret"}});
    await vault.connections.create("custom", {type:"httpApiKey", realm:root + "files", data:{headerName:"X-API-Key", apiKey:"synth-key"}});
    const outbound = [];
    setGlobal("fetch", async request => {
        outbound.push(request);
        return new Response(null, {status:401, statusText:"Unauthorized"});
    });
    const reply = await vault.connections.fetch(new URL(root + "docs?a=1"));
    assert.ok(reply instanceof Response);
    assert.equal(reply.status, 401);
    assert.equal(reply.body, null);
    assert.equal(outbound[0].headers.get("authorization"), "Basic " + Buffer.from("é:secret").toString("base64"));
    assert.deepEqual([outbound[0].credentials, outbound[0].redirect, outbound[0].cache, outbound[0].referrerPolicy],
        ["omit", "error", "no-store", "no-referrer"]);
    await vault.connections.fetch(new Request(root + "docs10"));
    assert.equal(outbound[1].headers.get("authorization"), "Bearer synthetic-token");
    await vault.connections.fetch(root + "files/download");
    assert.equal(outbound[2].headers.get("x-api-key"), "synth-key");
    for (const [url, options, expected] of [
        ["https://other.example/", {}, /No Vault Connection/], [root, {mode:"no-cors"}, /mode/], [root, {keepalive:true}, /keepalive/],
        [root, {headers:{Authorization:"caller"}}, /authentication/], [root + "files/", {headers:{"X-API-Key":"caller"}}, /authentication/]
    ]) await assert.rejects(vault.connections.fetch(url, options), expected);
    assert.equal(outbound.length, 3);

    const record = database.records("connections").find(x => x.name === "narrow");
    for (const fields of [{realm:root + "elsewhere/"}, {name:"manipulated"}, {type:"httpBearer"}, {data:record.description}]) {
        database.putRecord("connections", {...record, ...fields});
        await assert.rejects(vault.connections.fetch(root + "docs/a"), /damaged|validated/);
        assert.equal(outbound.length, 3);
    }
    database.putRecord("connections", record);
    setGlobal("fetch", async () => { throw new Error("private diagnostic"); });
    await assert.rejects(vault.connections.fetch(root + "docs/a"), /Connection network request failed/);
});

test("HTTP Basic Fetch and tests enforce the selected realm's scheme, origin and path scope", async () => {
    const {make} = fixture();
    const vault = make();
    await vault.initialize({password});
    const http = "http://storage.example:8080/";
    const https = "https://storage.example:8080/";
    const basic = (realm, password) => ({type:"httpBasic", realm, data:{username:"test", password}});
    const secure = await vault.connections.create("secure", basic(https + "docs", "secure"));
    assert.equal(secure.realm, https + "docs/");
    await assert.rejects(vault.connections.fetch(http + "docs"), /No Vault Connection/);
    await assert.rejects(vault.connections.create("bearer-http", bearer(http)), /requires an HTTPS realm/);
    await assert.rejects(vault.connections.create("api-http", {type:"httpApiKey", realm:http,
        data:{headerName:"X-API-Key", apiKey:"test"}}), /requires an HTTPS realm/);
    const plain = await vault.connections.create("plain", basic(http + "docs", "plain"));
    assert.equal(plain.realm, http + "docs/");

    // Both realms use the same host, port and path. Only the scheme selects the credentials.
    const outbound = [];
    setGlobal("fetch", async request => { outbound.push(request); return new Response(null, {status:204}); });
    await vault.connections.fetch(http + "docs/file");
    await vault.connections.fetch(https + "docs/file");
    assert.deepEqual(outbound.map(request => [request.url, request.headers.get("authorization"), request.redirect]), [
        [http + "docs/file", "Basic " + Buffer.from("test:plain").toString("base64"), "error"],
        [https + "docs/file", "Basic " + Buffer.from("test:secure").toString("base64"), "error"]
    ]);

    // Both saved and draft testing admit HTTP Basic and keep the exact saved or supplied scope.
    assert.equal((await vault.connections.test({name:"plain", ...expectRecord(plain), url:http + "docs/test"})).status, 204);
    assert.equal((await vault.connections.test(basic(http + "docs", "draft"))).status, 204);
    assert.equal((await vault.connections.test({name:"secure", url:https + "docs/test"})).status, 204);
    assert.deepEqual(outbound.slice(2).map(request => [request.url, request.method, request.body, request.headers.get("authorization")]), [
        [http + "docs/test", "GET", null, "Basic " + Buffer.from("test:plain").toString("base64")],
        [http + "docs/", "GET", null, "Basic " + Buffer.from("test:draft").toString("base64")],
        [https + "docs/test", "GET", null, "Basic " + Buffer.from("test:secure").toString("base64")]
    ]);
    for (const url of [https + "docs/test", http + "docs-other/test", "http://storage.example:8081/docs/test", "http://other.example:8080/docs/test"]) {
        await assert.rejects(vault.connections.test({name:"plain", url}), /within the Connection's realm/);
        await assert.rejects(vault.connections.test({...basic(http + "docs", "draft"), url}), /within the Connection's realm/);
    }
    await assert.rejects(vault.connections.test(bearer(http)), /requires an HTTPS realm/);
    await assert.rejects(vault.connections.test({type:"httpApiKey", realm:http, data:{headerName:"X-API-Key", apiKey:"test"}}),
        /requires an HTTPS realm/);
    await assert.rejects(vault.connections.create("local", bearer("http://localhost:8080/")), /requires an HTTPS realm/);
    await assert.rejects(vault.connections.test(bearer("http://localhost:8080/")), /requires an HTTPS realm/);
    assert.equal(outbound.length, 5);
});

test("native Request inheritance reaches the provider and preserves request-local cancellation", {timeout:10_000}, async t => {
    const {make} = fixture();
    const vault = make();
    await vault.initialize({password});
    await vault.connections.create("storage", bearer());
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
    const response = await vault.connections.fetch(request, inherited);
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
    const pending = assert.rejects(vault.connections.fetch(source(), inherited), {name:"AbortError"});
    await entered.promise;
    inputs.at(-1).signal.addEventListener("abort", aborted.resolve, {once:true});
    controller.abort();
    await Promise.all([pending, aborted.promise]);
    const count = inputs.length;
    const cancelled = source();
    await assert.rejects(vault.connections.fetch(cancelled, inherited), {name:"AbortError"});
    assert.equal(cancelled.bodyUsed, false);
    assert.equal(cancelled.body.locked, false);
    assert.equal(inputs.length, count);

    // Null body inherits; null signal opts out. A real override replaces the inherited value.
    setGlobal("fetch", async request => new Response(await request.text()));
    assert.equal(await (await vault.connections.fetch(cancelled, {body:null, signal:null})).text(), "payload");
    assert.equal(inputs.at(-1).signal.aborted, false);
    const explicit = await vault.connections.fetch(source(), {method:"PUT", body:"", headers:{"X-Replaced":"yes"},
        mode:"cors", integrity:"", signal:new AbortController().signal});
    assert.equal(await explicit.text(), "");
    const overridden = inputs.at(-1);
    assert.deepEqual([overridden.method, overridden.headers.get("x-test-inherited"), overridden.headers.get("x-replaced"),
        overridden.mode, overridden.integrity, overridden.signal.aborted], ["PUT", null, "yes", "cors", "", false]);
    await assert.rejects(vault.connections.fetch(source(), {signal:null, headers:null}), TypeError);
});

test("Connection upload bodies are admitted once and active operations do not inherit the 150-second timeout", async () => {
    const handoffs = [], calls = [];
    const {make} = fixture((_source, message) => {
        if (message.type === "fetch-body") handoffs.push(message.body.kind);
    });
    const opened = Promise.withResolvers(), proceed = Promise.withResolvers();
    let vault = make({dialog:{async open() { opened.resolve(); await proceed.promise; await vault.unlock({password}); }}});
    await vault.initialize({password});
    await vault.connections.create("storage", bearer());
    await vault.lock();

    setGlobal("fetch", async request => {
        calls.push(request);
        return new Response(await request.arrayBuffer(), {status:201});
    });
    const stream = new ReadableStream({start(controller) { controller.enqueue(Uint8Array.of(7, 8)); controller.close(); }});
    const source = new Request(root, {method:"POST", body:stream, duplex:"half"});
    const pending = vault.connections.fetch(source, {method:undefined, body:undefined, signal:undefined});
    await opened.promise;
    assert.equal(source.body.locked, false);
    assert.equal(source.bodyUsed, false);
    assert.deepEqual(handoffs, []);
    const cancelled = new AbortController();
    const abandoned = vault.connections.fetch(root, {signal:cancelled.signal});
    cancelled.abort();
    await assert.rejects(abandoned, {name:"AbortError"});
    proceed.resolve();
    assert.deepEqual(new Uint8Array(await (await pending).arrayBuffer()), Uint8Array.of(7, 8));
    assert.deepEqual(handoffs, ["stream"]);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, "POST");

    const original = Uint8Array.of(9, 1, 2, 9);
    const binary = await vault.connections.fetch(root, {method:"POST", body:new DataView(original.buffer, 1, 2)});
    assert.deepEqual(new Uint8Array(await binary.arrayBuffer()), Uint8Array.of(1, 2));
    assert.deepEqual(original, Uint8Array.of(9, 1, 2, 9));
    const consumed = new Response("read already");
    await consumed.text();
    await assert.rejects(vault.connections.fetch(root, {method:"POST", body:consumed.body, duplex:"half"}), /consumed or locked/);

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
    const long = vault.connections.fetch(root);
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
    await vault.connections.create("storage", bearer());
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
    const a = (await vault.connections.fetch(root + "a", {signal:controller.signal})).body.getReader();
    const b = (await remote.connections.fetch(root + "b")).body.getReader();
    assert.equal(new TextDecoder().decode((await a.read()).value), root + "a");
    assert.equal(new TextDecoder().decode((await b.read()).value), root + "b");
    controller.abort();
    await assert.rejects(a.read(), {name:"AbortError"});
    assert.equal(active[0].signal.aborted, true);
    assert.equal(active[1].signal.aborted, false);
    await vault.setSessionMinutes(120);
    await vault.connections.update("storage", {label:"Editable"});
    assert.equal(active[1].signal.aborted, false);
    await vault.connections.update("storage", {data:{token:"replaced"}});
    await assert.rejects(b.read(), {name:"AbortError"});
    const c = (await vault.connections.fetch(root + "c")).body.getReader();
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
    await vault.setSessionMinutes(1);
    await vault.connections.create("storage", bearer());
    const gates = new Map(Array.from({length:6}, (_, i) => ["/" + i, Promise.withResolvers()]));
    setGlobal("fetch", request => new Promise((resolve, reject) => {
        const signal = request.signal;
        signal.addEventListener("abort", () => reject(signal.reason), {once:true});
        gates.get(new URL(request.url).pathname).resolve({signal, resolve});
    }));
    const caller = new AbortController();
    const a = assert.rejects(vault.connections.fetch(root + 0, {signal:caller.signal}), {name:"AbortError"});
    const b = remote.connections.fetch(root + 1);
    const [first, second] = await Promise.all([gates.get("/0").promise, gates.get("/1").promise]);
    caller.abort();
    await a;
    assert.equal(first.signal.aborted, true);
    assert.equal(second.signal.aborted, false);
    second.resolve(new Response(null, {status:204}));
    assert.equal((await b).status, 204);

    const replaced = assert.rejects(vault.connections.fetch(root + 2), {name:"AbortError"});
    await gates.get("/2").promise;
    await remote.unlock({password});
    await replaced;
    const disconnected = assert.rejects(vault.connections.fetch(root + 3), /connection.*lost/i);
    const other = remote.connections.fetch(root + 4);
    const [, remaining] = await Promise.all([gates.get("/3").promise, gates.get("/4").promise]);
    worker.connections[0].right.close();
    await disconnected;
    assert.equal(remaining.signal.aborted, false);
    const removed = assert.rejects(other, {name:"AbortError"});
    await remote.connections.remove("storage");
    await removed;

    await remote.connections.create("storage", bearer());
    const expired = assert.rejects(remote.connections.fetch(root + 5), {name:"AbortError"});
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
    const configurations = [
        [bearer(root, "synth-bearer"), "authorization", "Bearer synth-bearer", 200],
        [{type:"httpBasic", realm:root, data:{username:"test", password:"synth-basic"}}, "authorization",
            "Basic " + Buffer.from("test:synth-basic").toString("base64"), 401],
        [{type:"httpApiKey", realm:root, data:{headerName:"X-API-Key", apiKey:"synth-key"}}, "x-api-key", "synth-key", 503]
    ];
    const changes = () => events.filter(({event}) => event === "vault:changed");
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
        const result = await vault.connections.test(configuration);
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
    await assert.rejects(vault.connections.test(bearer()), /locked/);
});

test("Connection testing selects the named configuration and validates before network execution", async () => {
    const {database, make, events} = fixture();
    const vault = make(), remote = make();
    await Promise.all([vault.ready(), remote.ready()]);
    await vault.initialize({password});
    const broad = await vault.connections.create("broad", bearer(root, "synth-broad"));
    await vault.connections.create("narrow", bearer(root + "docs", "synth-narrow"));
    const url = root + "docs/status";
    const sent = [];
    const changed = () => events.filter(({event}) => event === "vault:changed").length;
    const count = changed(), before = database.records("connections");
    setGlobal("fetch", async request => {
        sent.push(request.headers.get("authorization"));
        return new Response(null, {status:204});
    });
    await vault.connections.fetch(url);
    await vault.connections.test({name:"broad", ...expectRecord(broad), url});
    assert.deepEqual(sent, ["Bearer synth-narrow", "Bearer synth-broad"]);
    for (const candidate of [
        {name:"broad", ...bearer()}, {...bearer(), method:"POST"}, {...bearer(), headers:{}}, {...bearer(), body:"data"},
        {name:"broad", expectedId:broad.id}, {name:"broad", ...expectRecord(broad), expectedRevision:0},
        {name:"broad", url:root + "#fragment"}, {name:"narrow", url:root + "docs-other"}, {...bearer(), url:"https://other.example/"},
        {...bearer(), url:root + "docs%2Fstatus"}, {...bearer(), url:"not-a-url"}, {...bearer(), url:null},
        bearer("http://storage.example/"),
        bearer(root, "bad token"), {type:"unknown", realm:root, data:{}}
    ]) await assert.rejects(vault.connections.test(candidate), TypeError);
    await assert.rejects(vault.connections.test({name:"broad", expectedId:crypto.randomUUID(), expectedRevision:broad.revision}), conflict);
    await assert.rejects(vault.connections.test({name:"broad", expectedId:broad.id, expectedRevision:broad.revision + 1}), conflict);
    assert.equal(sent.length, 2);

    // Destination validation precedes opening saved provider ciphertext, even if it is damaged.
    const record = before.find(record => record.id === broad.id);
    database.putRecord("connections", {...record, data:record.description});
    await assert.rejects(vault.connections.test({name:"broad", url:"https://other.example/"}), /within the Connection's realm/);
    await assert.rejects(vault.connections.test({name:"broad"}), /configuration cannot be validated/);
    database.putRecord("connections", record);
    setGlobal("fetch", async () => { throw new Error("synth-sensitive-network-message"); });
    await assert.rejects(vault.connections.test({name:"broad"}), {message:"Unable to complete the connection test."});
    assert.equal(changed(), count);
    assert.deepEqual(database.records("connections"), before);

    // Removing and recreating the same name must not satisfy the old expected identity.
    await remote.connections.remove("broad");
    await remote.connections.create("broad", bearer("https://other.example/"));
    await assert.rejects(vault.connections.test({name:"broad", ...expectRecord(broad)}), conflict);
});

test("a saved test rechecks its revision after provider preparation", {timeout:10_000}, async t => {
    const {make} = fixture();
    const vault = make(), remote = make();
    await Promise.all([vault.ready(), remote.ready()]);
    await vault.initialize({password});
    const record = await vault.connections.create("saved", bearer());
    const entered = Promise.withResolvers(), proceed = Promise.withResolvers();
    const originalFetch = HttpBearerProvider.fetch;
    t.mock.method(HttpBearerProvider, "fetch", async function (...args) {
        entered.resolve();
        await proceed.promise;
        return originalFetch.apply(this, args);
    });
    setGlobal("fetch", () => assert.fail("A changed Connection must not reach network execution."));
    const pending = assert.rejects(vault.connections.test({name:"saved", ...expectRecord(record)}), conflict);
    await entered.promise;
    await remote.connections.update("saved", {label:"Different revision"}, expectRecord(record));
    proceed.resolve();
    await pending;
});

test("Connection test timeout and caller cancellation are request-local", {timeout:10_000}, async () => {
    const {make} = fixture();
    const vault = make();
    await vault.initialize({password});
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
    const cancelled = assert.rejects(vault.connections.test({...bearer(), url:root + "0"}, {signal:caller.signal}), {name:"AbortError"});
    await entries.get("/0").promise;
    const timedOut = assert.rejects(vault.connections.test({...bearer(), url:root + "1"}), /Connection test timed out/);
    const timed = await entries.get("/1").promise;
    const other = vault.connections.test({...bearer(), url:root + "2"});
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
    await assert.rejects(vault.connections.test(bearer(), {signal:caller.signal}), {name:"AbortError"});
    await assert.rejects(vault.connections.test(bearer(), {signal:null}), TypeError);
});

test("Vault invalidation and saved credential mutations cancel tests", {timeout:10_000}, async () => {
    const {make} = fixture();
    const vault = make(), remote = make();
    await Promise.all([vault.ready(), remote.ready()]);
    await vault.initialize({password});
    let entered;
    setGlobal("fetch", request => new Promise((resolve, reject) => {
        const {signal} = request;
        signal.addEventListener("abort", () => reject(signal.reason), {once:true});
        entered.resolve({signal, resolve});
    }));
    const start = options => {
        entered = Promise.withResolvers();
        return {result:vault.connections.test(options), outbound:entered.promise};
    };
    await vault.connections.create("saved", bearer());
    for (const [options, invalidate] of [
        [{name:"saved"}, () => remote.connections.update("saved", {data:{token:"new-token"}})],
        [{name:"saved"}, () => remote.connections.remove("saved")],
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
    const expired = assert.rejects(remote.connections.test(bearer()), {name:"AbortError"});
    await entered.promise;
    const NativeDate = globalThis.Date;
    setGlobal("Date", class extends NativeDate { static now() { return NativeDate.now() + 120_000; } });
    assert.equal(await remote.ready(), "locked");
    await expired;
});

test("an incompatible five-store database is not migrated, and a lock can abort a pending Connection write", async () => {
    const old = createIndexedDB({version:1, stores:{metadata:{}, keys:{}, certificates:{}, passkeys:{}, secrets:{}}});
    setGlobal("indexedDB", old.indexedDB);
    await assert.rejects(new VaultCore({storage:new VaultStorage("old")}).ready(), /missing a required store/);
    assert.equal(Object.keys(old.schema()).length, 5);
    const incorrect = createIndexedDB({version:1, stores:{metadata:{}, keys:{}, certificates:{}, passkeys:{}, secrets:{}, connections:{}}});
    setGlobal("indexedDB", incorrect.indexedDB);
    await assert.rejects(new VaultCore({storage:new VaultStorage("wrong-indexes")}).ready(), /incompatible Connection indexes/);

    const {database, make} = fixture();
    const vault = make();
    await vault.initialize({password});
    const commit = Promise.withResolvers();
    database.beforeNextCommit("connections", commit.resolve);
    const creating = assert.rejects(vault.connections.create("cancelled", bearer()), /lock|abort/i);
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
