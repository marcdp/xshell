import assert from "node:assert/strict";
import {setImmediate as flush} from "node:timers/promises";
import {afterEach, test} from "node:test";

import {createIndexedDB, controlledPorts, createWorkerEnvironment, Vault} from "./fixtures/vault.mjs";
import {VaultWorkerHost} from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/vault/worker.js";
import {VERSION, DISCONNECTED, INCOMPATIBLE, INTERACTION_TIMEOUT} from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/vault/protocol.js";

const origin = "https://vault.test";
const url = origin + "/_assets/xshell/generation/services/vault/worker.js";
const hello = {type:"hello", version:VERSION, url, basePath:"", idleLockMinutes:0, maxSessionMinutes:0};
const password = "protocol-test master password";
const locked = {status:"locked", sessionExpiresAt:null, revision:1, barrier:0};
const unlocked = {...locked, status:"unlocked", revision:2};
const globals = new Map();
const dispose = [];
function setGlobal(name, value) {
    if (!globals.has(name)) globals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, {configurable:true, writable:true, value});
}
afterEach(() => {
    for (const close of dispose.splice(0)) close();
    for (const [name, descriptor] of globals) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else delete globalThis[name];
    }
    globals.clear();
});

function rawPort(host, receive) {
    // Capture messages before handling so the test can inspect the buffers the worker actually received.
    const {left, right} = controlledPorts(receive);
    const queued = [], waiting = [];
    let instance, sequence = 0;
    left.onmessage = ({data}) => {
        if (data.type === "welcome") instance = data.instance;
        const index = waiting.findIndex(item => item.matches(data));
        if (index >= 0) waiting.splice(index, 1)[0].resolve(data);
        else queued.push(data);
    };
    host.connect(right);
    dispose.push(() => { left.close(); right.close(); });
    const next = matches => {
        const index = queued.findIndex(matches);
        if (index >= 0) return Promise.resolve(queued.splice(index, 1)[0]);
        return new Promise(resolve => waiting.push({matches, resolve}));
    };
    const post = data => left.postMessage({instance, ...data});
    const invoke = (method, args = [], extra) => {
        const id = ++sequence;
        post({type:"request", id, method, args, ...extra});
        return {id, result:next(message => message.id === id && ["result", "failure"].includes(message.type))};
    };
    // Handshake does not carry an instance yet.
    const open = options => { left.postMessage({...hello, ...options}); return next(message => ["welcome", "hello-error"].includes(message.type)); };
    return {left, queued, open, next, post, invoke, instance:() => instance};
}

function host(database = createIndexedDB()) {
    setGlobal("indexedDB", database.indexedDB);
    return new VaultWorkerHost(url, "xshell-vault", (_, start) => start());
}

test("Vault worker initializes once, rejects incompatible handshakes, and allowlists correlated requests", async () => {
    const database = createIndexedDB();
    const worker = host(database);
    const a = rawPort(worker), b = rawPort(worker);
    const [welcomeA, welcomeB] = await Promise.all([a.open(), b.open()]);
    assert.equal(welcomeA.instance, welcomeB.instance);
    assert.deepEqual(welcomeA.state, welcomeB.state);
    assert.equal(welcomeA.state.status, "uninitialized");
    assert.deepEqual(database.opens, [{name:"xshell-vault", version:1}]);
    for (const options of [{version:VERSION + 1}, {url:url.replace("generation", "old")}, {basePath:"/other"}, {maxSessionMinutes:1},
        {idleLockMinutes:-1}, {extra:true}]) {
        const rejected = await rawPort(worker).open(options);
        assert.equal(rejected.type, "hello-error");
        assert.equal(rejected.error.message, INCOMPATIBLE);
        assert.deepEqual(Object.keys(rejected.error).sort(), ["message", "name"]);
    }

    const first = a.invoke("initialize", [{password}]);
    const second = b.invoke("initialize", [{password}]);
    assert.equal(first.id, second.id, "request IDs are scoped to a connection");
    assert.equal((await second.result).type, "failure");
    assert.equal((await first.result).type, "result");

    for (const [method, args, extra] of [
        ["__proto__", []], ["constructor", []], ["secrets.get.call", []], ["sessionEpoch", []],
        ["keys.sign", ["key", "not binary"]], ["secrets.has", [[]]], ["keys.list", [42]],
        ["secrets.get", ["missing", {interactive:"yes"}]], ["lock", [], {unexpected:true}],
        ["unlock", [{password, remember:true}]], ["unlockWithPasskey", [{remember:true}]]
    ]) {
        const response = await a.invoke(method, args, extra).result;
        assert.equal(response.type, "failure", method);
        assert.equal(response.error.name, "TypeError", method);
        assert.equal(response.state.status, "unlocked");
    }
    assert.equal((await a.invoke("secrets.get", ["missing"]).result).value, undefined);
    const saving = a.invoke("secrets.set", ["token", {test:true}]);
    a.post({type:"request", id:saving.id, method:"secrets.remove", args:["token"]});
    const response = await saving.result;
    assert.deepEqual(Object.keys(response.state).sort(), ["barrier", "revision", "sessionExpiresAt", "status"]);
    assert.deepEqual(Object.keys(response).sort(), ["id", "instance", "state", "type", "value"]);
    assert.deepEqual((await b.invoke("secrets.get", ["token", {interactive:false}]).result).value, {test:true});
    assert.equal(a.queued.some(message => message.id === saving.id), false);
    assert.ok(b.queued.some(({event, detail}) => event === "vault:changed" && detail.kind === "secret"));
});

test("Vault proxy tracks ordered snapshots, rejects transport failures, and reconnects without replay", async () => {
    const connections = [];
    setGlobal("location", {origin});
    setGlobal("SharedWorker", class SharedWorker extends EventTarget {
        constructor(address, options) {
            super();
            assert.equal(address.href, url);
            assert.deepEqual(options, {type:"module", name:"xshell-vault"});
            const instance = "worker-" + connections.length;
            const {left, right} = controlledPorts();
            const requests = [];
            connections.push({left, right, requests, instance, worker:this});
            this.port = left;
            right.onmessage = ({data}) => {
                if (data.type === "hello") right.postMessage({type:"welcome", version:VERSION, instance, state:unlocked});
                if (data.type === "request") {
                    requests.push(data);
                    if (data.method === "ready") right.postMessage({type:"result", id:data.id, instance, state:unlocked, value:"unlocked"});
                }
            };
            dispose.push(() => { left.close(); right.close(); });
        }
    });
    const seen = [];
    const listeners = new Map();
    setGlobal("PointerEvent", class PointerEvent {});
    setGlobal("document", {addEventListener:(type, handler) => listeners.set(type, handler), removeEventListener:type => listeners.delete(type)});
    const vault = new Vault({bus:{emit(event, detail) { seen.push([event, detail.status, vault.status, listeners.size]); }}});
    assert.equal(await vault.ready(), "unlocked");
    assert.deepEqual(seen, [["vault:status-changed", "unlocked", "unlocked", 2]]);

    // Independent completions can arrive in any request order.
    const [first, second] = [vault.secrets.has("first"), vault.secrets.has("second")];
    await flush();
    const a = connections[0];
    const [x, y] = a.requests.slice(-2);
    const send = (id, value, state = unlocked, instance = a.instance) =>
        a.right.postMessage({type:"result", id, instance, state, value});
    send(x.id, "wrong instance", unlocked, "retired-worker");
    send(y.id, false);
    send(y.id, "duplicate");
    send(x.id, true);
    assert.deepEqual(await Promise.all([first, second]), [true, false]);

    const locking = vault.lock();
    await flush();
    assert.equal(vault.status, "unlocked", "lock() must wait for the worker");
    const lockState = {...locked, revision:3, barrier:1};
    a.right.postMessage({type:"event", instance:a.instance, event:"vault:status-changed", detail:{}, state:lockState});
    send(a.requests.at(-1).id, undefined, lockState);
    await locking;
    assert.deepEqual(seen.at(-1), ["vault:status-changed", "locked", "locked", 0]);
    const stale = vault.secrets.has("stale");
    const staleRejection = assert.rejects(stale, /locked during access/i);
    await flush();
    send(a.requests.at(-1).id, true);
    await staleRejection;
    assert.equal(vault.status, "locked");

    await assert.rejects(vault.secrets.set("token", () => {}), /serializable/i);
    await assert.rejects(vault.unlock(Object.defineProperty({password}, "remember", {value:true})), /unknown property/i);
    const pending = assert.rejects(vault.secrets.set("token", {mutated:true}), {message:DISCONNECTED});
    await flush();
    a.left.onmessageerror();
    await pending;
    assert.equal(vault.status, "locked");
    assert.equal(await vault.ready(), "unlocked");
    assert.deepEqual(connections[1].requests.map(request => request.method), ["ready"]);
    const communication = assert.rejects(vault.keys.list(), {message:DISCONNECTED});
    await flush();
    connections[1].right.close();
    await communication;
    assert.equal(vault.status, "locked");
});

test("Vault fails closed when SharedWorker is unavailable or its script fails", async () => {
    setGlobal("location", {origin});
    setGlobal("SharedWorker", undefined);
    await assert.rejects(new Vault({}).ready(), /support for module SharedWorker/i);
    setGlobal("SharedWorker", class SharedWorker extends EventTarget {
        constructor() {
            super();
            this.port = controlledPorts().left;
            queueMicrotask(() => this.dispatchEvent(new Event("error")));
        }
    });
    await assert.rejects(new Vault({}).ready(), /could not be started.*reload/i);
});

test("WebAuthn responses and cancellation are bound to the initiating request and port", async () => {
    const database = createIndexedDB();
    const worker = host(database);
    const prfs = [];
    const capture = (_, message) => { if (message.type === "interaction-result" && message.value) prfs.push(message.value.prfOutput); };
    const a = rawPort(worker, capture), b = rawPort(worker, capture);
    const interaction = port => port.next(message => message.type === "interaction");
    const reply = (port, query, id, byte) => port.post({type:"interaction-result", id:query.id, request:query.request,
        value:{rawId:Uint8Array.of(id), prfEnabled:true, prfOutput:new Uint8Array(32).fill(byte)}});
    await Promise.all([a.open(), b.open()]);
    await a.invoke("initialize", [{password}]).result;
    const one = a.invoke("passkeys.add", [{id:"a", label:"A", password}]);
    const two = b.invoke("passkeys.add", [{id:"b", label:"B", password}]);
    const [first, second] = await Promise.all([interaction(a), interaction(b)]);
    assert.notEqual(first.id, second.id);
    assert.equal(first.request, one.id);
    assert.equal(second.request, two.id);
    assert.equal(first.options.publicKey.authenticatorSelection.userVerification, "required");

    // Wrong-port responses and duplicates are not accepted even with concurrent enrollments.
    reply(b, first, 9, 99);
    await flush();
    assert.deepEqual(prfs[0], new Uint8Array(32));
    assert.deepEqual(database.records("passkeys"), []);
    reply(a, first, 1, 21);
    reply(a, first, 9, 99);
    reply(b, second, 2, 22);
    assert.equal((await one.result).value.id, "a");
    assert.equal((await two.result).value.id, "b");
    assert.ok(prfs.every(output => output.every(byte => byte === 0)));
    await b.invoke("lock").result;

    const assertion = a.invoke("unlockWithPasskey", [{id:"a"}]);
    const query = await interaction(a);
    assert.equal(query.options.publicKey.userVerification, "required");
    assert.match((await b.invoke("unlock", [{password}]).result).error.message, /already in progress/i);
    await b.invoke("lock").result;
    assert.equal((await a.next(message => message.type === "interaction-cancel")).id, query.id);
    assert.match((await assertion.result).error.message, /locked during WebAuthn/i);
    reply(a, query, 1, 21);
    await flush();
    assert.deepEqual(prfs.at(-1), new Uint8Array(32));
    assert.equal((await b.invoke("ready").result).value, "locked");

    a.invoke("unlockWithPasskey", [{id:"a"}]);
    await interaction(a);
    a.left.close();
    await flush();
    assert.equal((await b.invoke("unlock", [{password}]).result).type, "result");
    assert.equal((await b.invoke("ready").result).value, "unlocked");
});

test("WebAuthn adapter clears native PRF data when the worker cancels a late browser interaction", async () => {
    const database = createIndexedDB();
    setGlobal("indexedDB", database.indexedDB);
    const environment = createWorkerEnvironment(setGlobal);
    dispose.push(() => environment.close());
    setGlobal("isSecureContext", true);
    const started = Promise.withResolvers(), browser = Promise.withResolvers();
    setGlobal("navigator", {credentials:{get() {}, create(options) {
        started.resolve(options);
        return browser.promise;
    }}});
    const a = new Vault({}), b = new Vault({});
    await a.initialize({password});
    const enrollment = assert.rejects(a.passkeys.add({id:"test", label:"Test", password}), /locked during WebAuthn/i);
    const {signal} = await started.promise;
    await b.lock();
    await enrollment;
    assert.equal(signal.aborted, true);
    const nativeOutput = new Uint8Array(32).fill(42);
    browser.resolve({rawId:Uint8Array.of(1).buffer, getClientExtensionResults:() =>
        ({prf:{enabled:true, results:{first:nativeOutput.buffer}}})});
    await flush();
    assert.deepEqual(nativeOutput, new Uint8Array(32));
    assert.deepEqual(await a.passkeys.list(), []);
});

test("an abandoned WebAuthn interaction times out without locking other clients", async () => {
    const nativeTimeout = setTimeout;
    setGlobal("setTimeout", (callback, delay) => {
        const timer = nativeTimeout(callback, delay === INTERACTION_TIMEOUT ? 15 : delay);
        if (delay === INTERACTION_TIMEOUT) timer.unref = () => timer;
        return timer;
    });
    const worker = host();
    const a = rawPort(worker), b = rawPort(worker);
    await Promise.all([a.open(), b.open()]);
    await a.invoke("initialize", [{password}]).result;
    const result = await a.invoke("passkeys.add", [{id:"test", label:"Test", password}]).result;
    assert.match(result.error.message, /interaction timed out/i);
    assert.equal((await b.invoke("ready").result).value, "unlocked");
});

test("global lock invalidates pending interactive reads without opening dialogs for non-interactive callers", async () => {
    const database = createIndexedDB();
    setGlobal("indexedDB", database.indexedDB);
    const environment = createWorkerEnvironment(setGlobal);
    dispose.push(() => environment.close());
    const opened = Promise.withResolvers(), dialog = Promise.withResolvers();
    let prompts = 0;
    const a = new Vault({dialog:{open() { prompts++; opened.resolve(); return dialog.promise; }}}, {pageUnlock:"/unlock.js"});
    const b = new Vault({});
    await a.initialize({password});
    await a.secrets.set("token", "value");
    await b.lock();
    const blocked = assert.rejects(a.secrets.get("token"), /locked during access/i);
    await opened.promise;
    await assert.rejects(a.secrets.get("token", {interactive:false}), /locked/i);
    assert.equal(prompts, 1);
    await b.lock(); // Also cancels work when the worker is already locked.
    await blocked;
    await b.unlock({password});
    dialog.resolve({unlocked:true});
    assert.equal(await a.secrets.get("token"), "value");
    assert.equal(prompts, 1);
});

test("an activity message for an old revision and ordinary requests cannot renew the current session", async () => {
    const native = Date;
    let now = native.now();
    setGlobal("Date", class extends native { static now() { return now; } });
    const worker = host();
    const a = rawPort(worker), b = rawPort(worker);
    await Promise.all([a.open({idleLockMinutes:1}), b.open({idleLockMinutes:1})]);
    const first = (await a.invoke("initialize", [{password}]).result).state;
    await a.invoke("lock").result;
    await b.invoke("unlock", [{password}]).result;
    now += 45_000;
    a.post({type:"activity", revision:first.revision});
    assert.equal((await a.invoke("ready").result).value, "unlocked");
    now += 15_000;
    assert.equal((await b.invoke("ready").result).value, "locked");
});
