import assert from "node:assert/strict";
import {afterEach, test} from "node:test";
import {setImmediate as flush} from "node:timers/promises";
import {createIndexedDB, createWorkerEnvironment, Vault} from "./fixtures/vault.mjs";
import VaultCore from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/vault/core.js";
import VaultStorage from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/vault/storage.js";
import {normalizeRealm, matchesRealm, requestTarget} from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/vault/connections/realm.js";
import {REQUEST_TIMEOUT} from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/vault/protocol.js";

const password = "connections synthetic test password";
const root = "https://storage.example/";
const bearer = (realm = root, token = "synthetic-token") => ({type:"httpBearer", realm, data:{token}});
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
        ["httpBasic", {username:"a"}], ["httpBasic", {username:"", password:""}],
        ["httpBasic", {username:"a:b", password:""}], ["httpBasic", {username:"a", password:"b\u0000"}],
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

    await vault.connections.create("basic", {type:"httpBasic", realm:root, data:{username:"test", password:""}});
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

test("realm selection is exact and fails closed on tampering or provider failure", async () => {
    assert.equal(normalizeRealm("https://STORAGE.example:443/docs"), root + "docs/");
    assert.equal(normalizeRealm(root + "%c3%a9"), root + "%C3%A9/");
    const scoped = "https://storage.example:8443/Docs/";
    assert.equal(matchesRealm(requestTarget("https://storage.example:8443/Docs?a=1"), scoped), true);
    for (const url of ["https://storage.example/Docs", "https://storage.example:8443/docs", "https://storage.example:8443/Docs2"]) {
        assert.equal(matchesRealm(requestTarget(url), scoped), false);
    }
    for (const url of ["http://localhost/", "https://@storage.example/", root + "a?", root + "#", root + "a//b",
        root + "a%2fb", root + "a%255Cb", root + "a%ff", root + "a;param", root + "%64ocs", "https:\\storage.example"]) {
        assert.throws(() => normalizeRealm(url), TypeError);
    }

    const {database, make} = fixture();
    const vault = make();
    await vault.initialize({password});
    await vault.connections.create("broad", bearer());
    await vault.connections.create("narrow", {type:"httpBasic", realm:root + "docs", data:{username:"e\u0301", password:""}});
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
    assert.equal(outbound[0].headers.get("authorization"), "Basic " + Buffer.from("é:").toString("base64"));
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
    const pending = vault.connections.fetch(root, {method:"POST", body:stream, duplex:"half"});
    await opened.promise;
    assert.equal(stream.locked, false);
    assert.deepEqual(handoffs, []);
    const cancelled = new AbortController();
    const abandoned = vault.connections.fetch(root, {signal:cancelled.signal});
    cancelled.abort();
    await assert.rejects(abandoned, {name:"AbortError"});
    proceed.resolve();
    assert.deepEqual(new Uint8Array(await (await pending).arrayBuffer()), Uint8Array.of(7, 8));
    assert.deepEqual(handoffs, ["stream"]);
    assert.equal(calls.length, 1);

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
