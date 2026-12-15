import assert from "node:assert/strict";
import {setImmediate as flush} from "node:timers/promises";
import {afterEach, test} from "node:test";

import {createIndexedDB, controlledPorts, createWorkerEnvironment, dialogServices, Identities, Vault, withIdentityDatabase} from "./fixtures/vault.mjs";
import {managedFixtureHandle, managedVaultFixture, withTestIdentityProvider} from "./fixtures/identity-provider.mjs";
import {signingCredentials} from "./fixtures/vault-http.mjs";
import Dialog from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/services/dialog.js";
import Services from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services.js";
import {VaultWorkerHost} from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/vault/worker.js";
import {VERSION, DISCONNECTED, INCOMPATIBLE, INTERACTION_TIMEOUT, REQUEST_TIMEOUT, STALE_SESSION, SETTINGS_EVENT, requiresSession,
    REMOVE_INDEPENDENT_IDENTITY, isResourceMutation, resourceOptionSpecs} from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/vault/protocol.js";
import IdentitiesRegistry, {identityChangeChannelName} from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/identities/registry.js";
import {identityLifecycleName} from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/utils/identity.js";

const origin = "https://vault.test";
const url = origin + "/_assets/xshell/generation/services/vault/worker.js";
const hello = {type:"hello", version:VERSION, url, basePath:"", profileId:"default"};
const password = "protocol-test master password";
const locked = {status:"locked", sessionExpiresAt:null, sessionMinutes:60, revision:1, barrier:0};
const unlocked = {...locked, status:"unlocked", sessionExpiresAt:"2026-12-01T10:00:00Z", revision:2};
const fixtureOwnerId = "826a71ed-27d7-460c-a0a0-75523ea0c1d9";
const fixtureOwner = {id:fixtureOwnerId, name:"fixture-owner", label:"Fixture owner", description:"", issuer:null, subject:null,
    claims:[], provider:"manual", createdAt:"2026-01-01T00:00:00.000Z", modifiedAt:"2026-01-01T00:00:00.000Z", lastUsedAt:null, revision:1};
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
    let instance, revision, sequence = 0;
    left.onmessage = ({data}) => {
        if (data.type === "welcome") instance = data.instance;
        if (data.state) revision = data.state.revision;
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
        const index = resourceOptionSpecs[method]?.[0];
        // The raw helper gives normally admitted fixtures an explicit owner. Direct post tests malformed envelopes unchanged.
        let interaction;
        if (index !== undefined && !method.startsWith("connections.") && args.length <= index + 1 &&
            (args[index] === undefined || args[index] && Object.getPrototypeOf(args[index]) === Object.prototype)) {
            const {interactive, ...options} = args[index] ?? {};
            interaction = interactive ?? (method === "secrets.get" && args[index]?.identityId !== null);
            args = [...args];
            args[index] = {identityId:fixtureOwnerId, ...options};
        }
        const owner = args[index]?.identityId;
        const management = isResourceMutation(method) && owner && {id:owner, provider:"manual", pending:false};
        const request = {type:"request", id, method, args, ...(requiresSession(method, args[1]) && {revision}),
            ...(management && {scoped:false, management}),
            ...(owner && interaction && {scoped:interaction}), ...extra};
        if (request.revision === undefined) delete request.revision;
        post(request);
        return {id, result:next(message => message.id === id && ["result", "failure"].includes(message.type))};
    };
    // Handshake does not carry an instance yet.
    const open = options => { left.postMessage({...hello, ...options}); return next(message => ["welcome", "hello-error"].includes(message.type)); };
    return {left, right, queued, open, next, post, invoke, instance:() => instance, revision:() => revision};
}

function installDatabases(database = createIndexedDB()) {
    const owners = createIndexedDB({version:3, stores:{identities:{indexes:[{name:"name", keyPath:"name", unique:true}], records:[fixtureOwner]}}});
    setGlobal("indexedDB", withIdentityDatabase(database, owners).indexedDB);
}
function host(database = createIndexedDB()) {
    installDatabases(database);
    return new VaultWorkerHost(url, "xshell-vault", (_, start) => start());
}

async function insertOwner() {
    const id = crypto.randomUUID(), now = new Date().toISOString();
    const registry = new IdentitiesRegistry("xshell-identities", new AbortController().signal, () => {});
    await registry.insert({id, name:"fixture", label:"Fixture", description:"", issuer:null, subject:"fixture", claims:[], provider:"manual",
        createdAt:now, modifiedAt:now, lastUsedAt:null, revision:1});
    return id;
}

function ownershipDatabases() {
    // Keep the worker's two databases distinct and seed only the independent registry via the fixture.
    const now = new Date().toISOString();
    const owner = (name, label) => ({id:crypto.randomUUID(), name, label, description:"", issuer:null, subject:null, claims:[], provider:"manual",
        createdAt:now, modifiedAt:now, lastUsedAt:null, revision:1});
    const first = owner("first", "First"), second = owner("second", "Second"), spare = owner("spare", "Spare");
    const vault = createIndexedDB();
    const identities = createIndexedDB({version:3, stores:{identities:{indexes:[{name:"name", keyPath:"name", unique:true}], records:[first, second, spare]}}});
    const worker = host(vault);
    setGlobal("indexedDB", {open(name, ...args) {
        if (name === "xshell-vault") return vault.indexedDB.open(name, ...args);
        assert.equal(name, "xshell-identities");
        return identities.indexedDB.open(name, ...args);
    }});
    return {vault, identities, worker, first, second, spare};
}

function fixtureVault(dependencies, options) {
    const vault = new Vault(dependencies, options);
    return managedVaultFixture(vault, identityRuntime(() => vault).manage, fixtureOwnerId);
}

function identityRuntime(resolve) {
    let resolutions = 0;
    const events = [];
    const {service, manage} = withTestIdentityProvider(Identities, {config:{app:{}}, bus:{emit:(...args) => events.push(args)}, services:{
        resolve(name) { assert.equal(name, "vault"); resolutions++; return resolve(); }
    }});
    for (const method of ["get", "getByName", "create"]) {
        const call = service[method].bind(service);
        service[method] = async (...args) => managedFixtureHandle(await call(...args), manage);
    }
    service.update = (id, fields, options) => manage(id, identity => identity.update(fields, options));
    dispose.push(() => service.dispose());
    const hold = async id => {
        const handle = Promise.withResolvers(), end = Promise.withResolvers();
        dispose.push(end.resolve);
        void manage(id, async identity => { handle.resolve(identity); await end.promise; }).catch(handle.reject);
        return handle.promise;
    };
    return {service, manage, hold, events, resolutions:() => resolutions, dispose:() => service.dispose()};
}

test("Vault survives child disposal and page suspension, then disconnects permanently on root disposal", async () => {
    const lifecycle = new EventTarget();
    setGlobal("addEventListener", lifecycle.addEventListener.bind(lifecycle));
    setGlobal("indexedDB", withIdentityDatabase(createIndexedDB()).indexedDB);
    const environment = createWorkerEnvironment(setGlobal);
    dispose.push(() => environment.close());
    const root = new Services();
    root.register("bus", {emit() {}});
    root.register("config", {app:{}});
    root.register("logger", {});
    root.register("vault", null, {implementationItem:{class:Vault}});
    const child = root.beginScope();
    try {
        const vault = child.resolve("vault");
        await vault.ready();
        await child.dispose();
        assert.equal(environment.connections[0].left.closed, false);

        // A persisted page can resume using a new port without creating a new Vault instance.
        const persistedEvent = type => Object.assign(new Event(type), {persisted:true});
        lifecycle.dispatchEvent(persistedEvent("pagehide"));
        assert.equal(environment.connections[0].left.closed, true);
        await assert.rejects(vault.ready(), {code:"vault-context-invalid"});
        lifecycle.dispatchEvent(persistedEvent("pageshow"));
        assert.strictEqual(root.resolve("vault"), vault);
        await vault.ready();
        assert.equal(environment.connections.length, 2);

        await root.dispose();
        assert.equal(environment.connections[1].left.closed, true);
        lifecycle.dispatchEvent(persistedEvent("pageshow"));
        await assert.rejects(vault.ready(), {code:"vault-context-invalid"});
        assert.equal(environment.connections.length, 2);
    } finally { await root.dispose(); }
});

test("the worker rejects missing or mismatched Identity management scope", async () => {
    const {worker, first, vault} = ownershipDatabases();
    const port = rawPort(worker);
    await port.open();
    await port.invoke("initialize", [{password}]).result;
    const method = "secrets.set", args = ["token", "synthetic", {identityId:first.id}];
    port.post({type:"request", id:2, method, args, revision:port.revision()});
    const missing = await port.next(message => message.type === "failure" && message.id === 2);
    assert.equal(missing.error.code, "identity-management-required");
    const next = rawPort(worker);
    await next.open();
    for (const mismatch of [{id:first.id, provider:"different", pending:false}, {id:first.id, provider:first.provider, pending:true}]) {
        const {error} = await next.invoke(method, args, {management:mismatch}).result;
        assert.ok(["identity-management-required", "identity-not-found"].includes(error.code));
    }
    const {error} = await next.invoke(method, args, {management:{id:crypto.randomUUID(), provider:first.provider, pending:false}}).result;
    assert.equal(error.name, "TypeError");
    assert.deepEqual(vault.records("secrets"), []);
});

test("the worker rejects missing, malformed, and removed owners in all operational collections", async () => {
    const {worker, vault, first} = ownershipDatabases();
    const port = rawPort(worker);
    await port.open();
    assert.equal((await port.invoke("initialize", [{password}]).result).type, "result");
    const operations = [
        ["secrets.set", ["token", "synthetic"], {}],
        ["keys.create", ["signing"], {}],
        ["certificates.import", ["certificate", Uint8Array.of(1)], {type:"public", format:"der", fileName:"certificate.der"}],
        ["connections.create", ["connection"], {realm:"https://owner.example/", authType:"httpBearer", authInfo:{token:"fixture"}}]
    ];
    let sequence = 1;
    async function create(method, prefix, options) {
        const id = ++sequence;
        const args = options === undefined ? prefix : [...prefix, options];
        const identityId = options?.identityId;
        port.post({type:"request", id, method, args, revision:port.revision(),
            ...(typeof identityId === "string" && {scoped:false, management:{id:identityId, provider:"manual", pending:false}})});
        return port.next(message => message.id === id && ["result", "failure"].includes(message.type));
    }
    for (const [method, prefix, options] of operations) {
        for (const invalid of [undefined, options, {...options, identityId:null}, {...options, identityId:""}, {...options, identityId:"invalid"}]) {
            assert.equal((await create(method, prefix, invalid)).error.name, "TypeError");
        }
        assert.equal((await create(method, prefix, {...options, identityId:crypto.randomUUID()})).error.code, "identity-not-found");
        assert.equal((await create(method, prefix, {...options, identityId:first.id})).type, "result");
        assert.equal(vault.records(method.split(".")[0])[0].identityId, first.id);
    }
    const removed = await rawPort(worker).open();
    port.post({type:"request", id:++sequence, method:REMOVE_INDEPENDENT_IDENTITY, args:[first.id, {cascade:true}], revision:removed.state.revision});
    assert.equal((await port.next(message => message.id === sequence && ["result", "failure"].includes(message.type))).type, "result");
    for (const [method, prefix, options] of operations) {
        assert.equal((await create(method, prefix, {...options, identityId:first.id})).error.code, "identity-not-found");
        assert.deepEqual(vault.records(method.split(".")[0]), []);
    }
});

test("frozen Identity facades lazily delegate every operation in their exact scope", async () => {
    const {first, second, identities} = ownershipDatabases();
    const environment = createWorkerEnvironment(setGlobal);
    dispose.push(() => environment.close());
    let vault, outbound = 0;
    const runtime = identityRuntime(() => vault ??= new Vault({}));
    const one = await runtime.service.get(first.id), two = await runtime.service.get(second.id);
    const created = await runtime.service.create({name:"public-only", label:"Public only"});
    assert.equal((await created.getInfo()).label, "Public only");
    assert.ok(Object.isFrozen(one));
    for (const name of ["secrets", "keys", "certificates", "connections"]) assert.ok(Object.isFrozen(one[name]));
    assert.equal(one.connections.listProviders, undefined);
    assert.equal(one.keys.export, undefined);
    assert.equal((await one.getInfo()).id, first.id);
    const badOptions = [{identityId:first.id}, {identityId:null}, {identity:second.id}, {ownerScope:""}, {all:false},
        {scoped:true}, {interactive:undefined}, {[Symbol()]:true}, Object.defineProperty({}, "interactive", {value:false}),
        Object.defineProperty({}, "interactive", {enumerable:true, get() { assert.fail("Accessor evaluated."); }}), []];
    for (const options of badOptions) {
        await assert.rejects(one.secrets.get("token", options), TypeError);
        await assert.rejects(one.keys.create("key", options), TypeError);
        await assert.rejects(one.connections.fetch("https://example.test/", options), TypeError);
        await assert.rejects(one.connections.test({name:"test"}, options), TypeError);
    }
    assert.equal(runtime.resolutions(), 0);
    assert.equal(environment.connections.length, 0);
    await assert.rejects(one.certificates.list({interactive:false}), /locked/);
    assert.equal(runtime.resolutions(), 1);
    await vault.initialize({password});

    await one.secrets.set("token", {value:1}, {label:"First"});
    await two.secrets.set("token", 2);
    await one.secrets.set("token", {value:3});
    assert.equal(await one.secrets.has("token"), true);
    assert.deepEqual(await one.secrets.get("token"), {value:3});
    assert.equal(await two.secrets.get("token"), 2);
    assert.equal((await one.secrets.getInfo("token")).label, "First");
    assert.deepEqual((await one.secrets.list()).map(record => record.identityId), [first.id]);
    await one.secrets.remove("token");
    assert.equal(await one.secrets.get("token"), undefined);

    const key = await one.keys.create("key", {algorithm:"ECDSA", namedCurve:"P-384"});
    assert.equal(key.identityId, first.id);
    assert.equal(await two.keys.has("key"), false);
    assert.equal(await one.keys.has("key"), true);
    assert.deepEqual(await one.keys.getInfo("key"), key);
    assert.deepEqual((await one.keys.list()).map(record => record.identityId), [first.id]);
    await one.keys.update("key", {description:"Signing"});
    const data = Uint8Array.of(1, 2, 3), signature = await one.keys.sign("key", data);
    assert.equal(await one.keys.verify("key", data, signature), true);
    assert.equal(await one.keys.verify("key", Uint8Array.of(2), signature), false);
    await one.keys.remove("key");
    assert.equal(await one.keys.getInfo("key"), undefined);

    const imported = await one.certificates.import("cert", Uint8Array.of(1, 2), {type:"public", format:"der", fileName:"sample.der"});
    assert.equal(imported.identityId, first.id);
    assert.equal(await one.certificates.has("cert"), true);
    assert.deepEqual(await one.certificates.getInfo("cert"), imported);
    assert.deepEqual((await one.certificates.list()).map(record => record.identityId), [first.id]);
    await one.certificates.update("cert", {label:"Public"});
    assert.equal((await one.certificates.getInfo("cert")).label, "Public");
    await one.certificates.remove("cert");
    assert.equal(await one.certificates.getInfo("cert"), undefined);

    const realm = "https://example.test/team/";
    setGlobal("fetch", async request => { outbound++; return new Response(request.headers.get("authorization")); });
    const credentials = token => ({realm, authType:"httpBearer", authInfo:{token}});
    const connection = await one.connections.create("endpoint", credentials("one"));
    await two.connections.create("endpoint", credentials("two"));
    assert.equal(await one.connections.has("endpoint"), true);
    assert.equal(await one.connections.getInfo("endpoint").then(info => info.authInfo), undefined);
    assert.deepEqual((await one.connections.list()).map(record => record.identityId), [first.id]);
    const expected = {expectedId:connection.id, expectedRevision:connection.revision};
    await one.connections.update("endpoint", {authInfo:{token:"updated"}}, expected);
    await assert.rejects(one.connections.remove("endpoint", expected), /changed/i);
    assert.equal(await (await one.connections.fetch(realm)).text(), "Bearer updated");
    assert.equal(await (await two.connections.fetch(realm)).text(), "Bearer two");
    const latest = await one.connections.getInfo("endpoint");
    assert.equal((await one.connections.test({name:"endpoint", expectedId:latest.id, expectedRevision:latest.revision})).status, 200);
    assert.equal((await one.connections.test(credentials("draft"), {interactive:false})).status, 200);
    await one.connections.remove("endpoint", {expectedId:latest.id, expectedRevision:latest.revision});
    await assert.rejects(one.connections.fetch(realm), {code:"connection-not-found"});
    assert.equal(outbound, 4);
    assert.deepEqual(Object.keys(identities.schema()), ["identities"]);
    assert.ok(identities.records("identities").every(item => !["secrets", "keys", "certificates", "connections"].some(key => key in item)));
    await runtime.service.remove(first.id);
    await assert.rejects(one.secrets.list(), {code:"identity-not-found"});
    runtime.dispose();
    await assert.rejects(two.keys.list(), {code:"identity-context-invalid"});
});

test("scoped authentication shares the dialog, preserves mutation inputs and never resumes invalidated work", async () => {
    const {vault:storage, identities, first, second} = ownershipDatabases();
    const environment = createWorkerEnvironment(setGlobal);
    dispose.push(() => environment.close());
    let dialog = Promise.withResolvers(), opened = Promise.withResolvers(), prompts = 0;
    const vault = new Vault({services:dialogServices({open() { prompts++; opened.resolve(); return dialog.promise; }})}, {pageUnlock:"/unlock.js"});
    const runtime = identityRuntime(() => vault), one = await runtime.hold(first.id), two = await runtime.hold(second.id);
    const wait = () => { dialog = Promise.withResolvers(); opened = Promise.withResolvers(); return opened.promise; };
    const metadata = {label:"Original"};
    const value = {counter:1};
    const data = Uint8Array.of(1, 2);
    const certOptions = {type:"public", format:"der", fileName:"before.der"};
    const connectionOptions = {realm:"https://example.test/", authType:"httpBearer", authInfo:{token:"before"}};
    const hasher = Buffer.from(await crypto.subtle.digest("SHA-256", data)).toString("hex");
    const set = one.secrets.set("token", value, metadata);
    const importing = one.certificates.import("cert", data, certOptions);
    const connection = one.connections.create("endpoint", connectionOptions);
    value.counter = 99; metadata.label = "Changed"; data.fill(0); certOptions.fileName = "after.der";
    connectionOptions.authInfo.token = "after";
    await opened.promise;
    await assert.rejects(one.keys.list({interactive:false}), /locked/);
    assert.equal(vault.keys, undefined);
    assert.equal(prompts, 1);
    assert.equal(storage.records("secrets").length, 0);
    assert.equal(storage.records("certificates").length, 0);
    assert.equal(storage.records("connections").length, 0);
    // Admission must be released while the dialog is waiting.
    await navigator.locks.request(identityLifecycleName("xshell-identities"), {ifAvailable:true}, lock => assert.ok(lock));
    await vault.initialize({password});
    dialog.resolve();
    await set;
    const imported = await importing;
    assert.equal(imported.fileName, "before.der");
    assert.equal(imported.fingerprint, hasher);
    assert.equal((await connection).revision, 1);
    setGlobal("fetch", async request => new Response(request.headers.get("authorization")));
    assert.equal(await (await one.connections.fetch(connectionOptions.realm)).text(), "Bearer before");
    assert.equal((await one.secrets.getInfo("token")).revision, 1);
    assert.equal((await one.secrets.getInfo("token")).label, "Original");
    assert.deepEqual(await one.secrets.get("token"), {counter:1});

    await one.keys.create("signing");
    await vault.lock();
    let opening = wait();
    const original = Uint8Array.of(4, 5), message = original.slice();
    const signing = one.keys.sign("signing", message);
    message.fill(0);
    await opening;
    await vault.unlock({password});
    dialog.resolve();
    assert.equal(await one.keys.verify("signing", original, await signing), true);

    await vault.lock();
    opening = wait();
    const pending = [
        assert.rejects(one.secrets.set("cancelled", 1), {name:"AbortError"}),
        assert.rejects(one.keys.has("signing"), {name:"AbortError"})
    ];
    await opening;
    dialog.resolve();
    await Promise.all(pending);
    assert.equal(storage.records("secrets").some(item => item.name === "cancelled"), false);

    opening = wait();
    const absent = assert.rejects(two.secrets.set("missing-owner", 1), {code:"identity-not-found"});
    const obsoleteRuntime = identityRuntime(() => vault);
    const stale = await obsoleteRuntime.service.get(first.id);
    const obsolete = assert.rejects(stale.secrets.set("disposed", 1), {code:"identity-context-invalid"});
    await opening;
    identities.deleteRecord("identities", second.id);
    obsoleteRuntime.dispose();
    await vault.unlock({password});
    dialog.resolve();
    await Promise.all([absent, obsolete]);
    assert.equal(storage.records("secrets").length, 1);
});

test("worker resume grants are single-use, session-specific, scoped, and only issued before dispatch", async () => {
    const {worker, vault, first, second} = ownershipDatabases();
    const port = rawPort(worker);
    await port.open();
    const args = ["secret", 42, {identityId:first.id}];
    const start = () => port.invoke("secrets.set", args, {scoped:true});
    const invalid = await port.invoke("secrets.set", ["", 42, {identityId:first.id}], {scoped:true}).result;
    assert.equal(invalid.error.name, "TypeError");
    const attempt = start(), other = start(), stale = start();
    for (const {result} of [attempt, other, stale]) assert.equal((await result).error.code, "authentication-required");
    assert.equal(vault.records("secrets").length, 0);
    await port.invoke("initialize", [{password}]).result;
    const resume = (id, params = args) => port.invoke("secrets.set", params, {scoped:true, resume:id}).result;
    port.post({type:"request-cancel", id:stale.id});
    assert.equal((await resume(stale.id)).type, "failure");
    assert.equal((await resume(attempt.id)).type, "result");
    assert.equal((await resume(attempt.id)).type, "failure");
    assert.equal((await resume(other.id, ["secret", 42, {identityId:second.id}])).type, "failure");
    assert.equal((await resume(other.id)).type, "failure");
    await port.invoke("unlock", [{password}]).result;
    assert.equal((await resume(stale.id)).type, "failure");
    assert.deepEqual(vault.records("secrets").map(item => [item.identityId, item.revision]), [[first.id, 1]]);
});

test("Vault resolves Dialog only for an authentication flight and can retry when Dialog becomes available", async t => {
    // Observe real service lookups and worker challenges while starting with no Dialog registration.
    const {first} = ownershipDatabases();
    const messages = [];
    const environment = createWorkerEnvironment(setGlobal, (_, message) => messages.push(message));
    dispose.push(() => environment.close());
    const services = new Services();
    const has = t.mock.method(services, "has");
    const resolve = t.mock.method(services, "resolve");
    const dialogCalls = method => method.mock.calls.filter(({arguments:args}) => args[0] === "dialog").length;
    const vault = new Vault({services}, {pageUnlock:"/unlock.js"});
    dispose.push(() => vault.dispose());
    assert.equal(dialogCalls(has), 0);
    assert.equal(dialogCalls(resolve), 0);

    const handle = await identityRuntime(() => vault).service.get(first.id);
    assert.equal(await vault.ready(), "uninitialized");
    await vault.initialize({password});
    await handle.secrets.set("token", "value");
    assert.equal(await handle.secrets.get("token"), "value");
    await vault.lock();
    await assert.rejects(handle.secrets.get("token", {interactive:false}), /locked/i);
    await vault.unlock({password});
    assert.equal(await handle.secrets.get("token", {interactive:false}), "value");
    await vault.lock();
    assert.equal(dialogCalls(has), 0);
    assert.equal(dialogCalls(resolve), 0);

    // A missing Dialog rejects the request and revokes its worker grant.
    await assert.rejects(handle.secrets.get("token"), {message:"Vault authentication requires the Dialog service."});
    await flush();
    const challenges = messages.filter(message => message.error?.code === "authentication-required");
    assert.equal(challenges.length, 1);
    assert.deepEqual(messages.filter(message => message.type === "request-cancel").map(({id}) => id), [challenges[0].id]);
    assert.equal(dialogCalls(has), 1);
    assert.equal(dialogCalls(resolve), 0);

    // The failed flight clears, allowing concurrent callers to share one later Dialog lookup and open.
    const navigate = t.mock.fn(async ({href, open}) => {
        assert.equal(href, "/unlock.js");
        assert.equal(open, "dialog");
        await vault.unlock({password});
    });
    services.register("dialog", new Dialog({navigation: {navigate}}));
    assert.deepEqual(await Promise.all([handle.secrets.get("token"), handle.secrets.get("token")]), ["value", "value"]);
    assert.equal(dialogCalls(has), 2);
    assert.equal(dialogCalls(resolve), 1);
    assert.equal(navigate.mock.callCount(), 1);
});

test("abandoned authentication grants are revoked by request without exhausting the port", async () => {
    const {first} = ownershipDatabases();
    const messages = [];
    const environment = createWorkerEnvironment(setGlobal, (_, message) => messages.push(message));
    dispose.push(() => environment.close());
    const missingPage = new Vault();
    const missing = await identityRuntime(() => missingPage).service.get(first.id);
    await assert.rejects(missing.secrets.get("missing"), /No Vault authentication Page/);
    await flush();
    const grants = () => messages.filter(message => message.error?.code === "authentication-required").map(message => message.id);
    const cancellations = () => messages.filter(message => message.type === "request-cancel").map(message => message.id);
    assert.deepEqual(cancellations(), grants());
    messages.length = 0;

    let flight, opened;
    const vault = new Vault({services:dialogServices({open() { opened.resolve(); return flight.promise; }})}, {pageUnlock:"/unlock.js"});
    const runtime = identityRuntime(() => vault), handle = await runtime.service.get(first.id);
    for (let attempt = 0; attempt < 257; attempt++) {
        flight = Promise.withResolvers();
        opened = Promise.withResolvers();
        const access = assert.rejects(handle.secrets.get("missing"), {name:"AbortError"});
        await opened.promise;
        flight.resolve();
        await access;
    }
    await flush();
    assert.equal(grants().length, 257);
    assert.deepEqual(cancellations(), grants());

    // Aborting a signal and disposing an Identity runtime revoke only their requests in a shared flight.
    messages.length = 0;
    flight = Promise.withResolvers();
    opened = Promise.withResolvers();
    const disposed = identityRuntime(() => vault), abandoned = await disposed.service.get(first.id);
    const signal = new AbortController();
    const writes = [
        assert.rejects(abandoned.secrets.set("disposed", 1), {code:"identity-context-invalid"}),
        assert.rejects(vault.connections.fetch("https://example.test/", {signal:signal.signal}), {name:"AbortError"})
    ];
    const survivor = handle.secrets.set("survivor", 1);
    await opened.promise;
    while (grants().length < 3) await flush();
    const revoked = grants().slice(0, 2);
    disposed.dispose();
    signal.abort();
    await Promise.all(writes);
    await flush();
    assert.deepEqual(cancellations().sort((a, b) => a - b), revoked);
    await vault.initialize({password});
    flight.resolve();
    await survivor;
    assert.equal(await handle.secrets.get("survivor"), 1);
    assert.equal(await handle.secrets.has("disposed"), false);
});

test("reset validates exact authorization and holds maintenance through deletion settlement", async () => {
    setGlobal("SharedWorker", undefined);
    const name = "xshell-vault";
    let request, calls = 0, events = [];
    const submitted = Promise.withResolvers();
    setGlobal("indexedDB", {deleteDatabase(database) {
        assert.equal(database, name);
        calls++;
        request = {};
        submitted.resolve();
        return request;
    }});
    const vault = new Vault({bus:{emit(event, detail) { if (event === "vault:reset-changed") events.push(detail); }}});
    const options = [
        undefined, null, [], true, {}, {confirm:false}, {confirm:1}, {confirm:true, profileId:"work"},
        {confirm:true, database:"other"}, {confirm:true, [Symbol()]:true}, Object.create({confirm:true}),
        Object.defineProperty({confirm:true}, "hidden", {value:true}),
        Object.defineProperty({}, "confirm", {value:true}),
        Object.defineProperty({}, "confirm", {enumerable:true, get() { assert.fail("confirmation accessor was called"); }})
    ];
    for (const value of options) await assert.rejects(vault.reset(value), TypeError);
    assert.equal(calls, 0);

    const outcome = vault.reset(Object.assign(Object.create(null), {confirm:true}));
    await submitted.promise;
    request.onblocked();
    assert.deepEqual(events.map(item => item.phase), ["preparing", "deleting", "blocked"]);
    assert.equal(vault.resetProgress, "blocked");
    assert.equal(events.at(-1).code, "vault-reset-blocked");
    await assert.rejects(vault.reset({confirm:true}), {code:"vault-reset-busy"});
    const other = new Vault();
    await assert.rejects(other.reset({confirm:true}), {code:"vault-reset-busy"});
    vault.dispose();
    assert.equal(await navigator.locks.request(name, {ifAvailable:true}, lock => !!lock), false);
    request.onsuccess();
    await outcome;
    assert.equal(events.at(-1).phase, "completed");
    assert.equal(calls, 1);
    await assert.rejects(vault.reset({confirm:true}), {code:"vault-context-invalid"});

    const failure = other.reset({confirm:true});
    while (calls < 2) await flush();
    request.error = new Error("private diagnostic");
    request.onerror();
    await assert.rejects(failure, {code:"vault-reset-failed", message:"Vault database deletion failed. The reset could not be confirmed."});

    // Runtime suspension before submission aborts preparation even when the generation lock is free.
    events = [];
    const obsolete = new Vault({bus:{emit(event, detail) {
        if (event === "vault:reset-changed") events.push(detail.phase);
        if (detail.phase === "preparing") obsolete.dispose();
    }}});
    await assert.rejects(obsolete.reset({confirm:true}), {code:"vault-context-invalid"});
    assert.deepEqual(events, ["preparing", "failed"]);
    assert.equal(calls, 2);
});

test("scoped Fetch waits for authenticated handoff and a scoped mutation is never replayed after lost acknowledgement", async () => {
    const {vault:storage, first} = ownershipDatabases();
    const messages = [];
    const environment = createWorkerEnvironment(setGlobal, (_, message) => messages.push(message));
    dispose.push(() => environment.close());
    const opened = Promise.withResolvers(), dialog = Promise.withResolvers();
    let prompts = 0;
    const vault = new Vault({services:dialogServices({open() { prompts++; opened.resolve(); return dialog.promise; }})}, {pageUnlock:"/unlock.js"});
    const runtime = identityRuntime(() => vault), identity = await runtime.hold(first.id);
    const url = "https://example.test/team/";
    await vault.initialize({password});
    await identity.connections.create("endpoint", {realm:url, authType:"httpBearer", authInfo:{token:"fixture"}});
    await vault.lock();
    setGlobal("fetch", async request => {
        assert.equal(request.headers.get("authorization"), "Bearer fixture");
        return new Response(await request.text());
    });
    const body = Uint8Array.of(65, 66);
    const response = identity.connections.fetch(url, {connection:"first:endpoint", method:"POST", body});
    body.fill(0);
    await opened.promise;
    assert.equal(messages.some(message => message.type === "fetch-body" || message.type === "fetch-body-required"), false);
    await vault.unlock({password});
    dialog.resolve();
    assert.equal(await (await response).text(), "AB");
    assert.equal(messages.filter(message => message.type === "fetch-body").length, 1);
    const requests = messages.filter(message => message.method === "connections.fetch");
    assert.equal(requests.length, 2);
    assert.equal(requests[1].resume, requests[0].id);
    for (const request of requests) assert.deepEqual(request.args[1], {identityId:first.id, reference:"first:endpoint"});

    // Drop the reply after a confirmed commit; do not prompt, reconnect, or replay the mutation.
    const before = environment.connections.length;
    storage.onNextCommit("secrets", () => environment.connections[0].right.close());
    await assert.rejects(identity.secrets.set("token", "value"), /not retried/);
    assert.equal(storage.records("secrets")[0].revision, 1);
    assert.equal(environment.connections.length, before);
    assert.equal(messages.filter(message => message.method === "secrets.set").length, 1);
    assert.equal(prompts, 1);

    // Reconnecting may restart Vault, but an admitted handle cannot inherit the new worker generation.
    const replacement = createWorkerEnvironment(setGlobal);
    dispose.push(() => replacement.close());
    await vault.unlock({password});
    await assert.rejects(identity.secrets.get("token"), {code:"identity-context-invalid"});
    const fresh = await runtime.service.get(first.id);
    assert.equal(await fresh.secrets.get("token"), "value");
});

test("verified orphan administration inspects primary stores and deletes only an exact observed record", async () => {
    const {vault:storage, identities, first, second} = ownershipDatabases();
    const environment = createWorkerEnvironment(setGlobal);
    dispose.push(() => environment.close());
    const notifications = [];
    const proxy = new Vault({bus:{emit: (...args) => notifications.push(args)}});
    const vault = managedVaultFixture(proxy, identityRuntime(() => proxy).manage);
    await assert.rejects(vault.orphans.list(), /locked/i);
    await vault.initialize({password});
    const scope = owner => ({identityId:owner});
    const creates = {
        secrets:(name, owner) => vault.secrets.set(name, {confidential:"fixture"}, scope(owner)),
        keys:(name, owner) => vault.keys.create(name, scope(owner)),
        certificates:(name, owner) => vault.certificates.import(name, Uint8Array.of(1), {type:"public", format:"der", fileName:"file.der", ...scope(owner)}),
        connections:(name, owner) => vault.connections.create(name, {realm:"https://example.test/", authType:"httpBearer", authInfo:{token:"fixture"}, ...scope(owner)})
    };
    for (const [collection, create] of Object.entries(creates)) {
        await create("same", first.id);
        await create("same", second.id);
    }
    assert.deepEqual(await vault.orphans.list(), []);
    identities.deleteRecord("identities", first.id);
    const inventory = await vault.orphans.list();
    assert.deepEqual(inventory.map(item => item.collection).sort(), Object.keys(creates).sort());
    const projection = ["collection", "id", "identityId", "name", "label", "description", "createdAt", "modifiedAt", "lastUsedAt", "revision"];
    const exact = item => ({collection:item.collection, id:item.id, identityId:item.identityId, expectedRevision:item.revision});
    for (const item of inventory) {
        const test = item.collection === "connections" ? ["lastTestedAt", "lastTestSucceeded"] : [];
        assert.deepEqual(Object.keys(item).sort(), [...projection, ...test].sort());
        assert.equal(item.identityId, first.id);
        assert.deepEqual(await vault.orphans.list({collection:item.collection}), [item]);
        const detached = await vault.orphans.list({collection:item.collection});
        detached[0].name = "modified snapshot";
        assert.deepEqual(await vault.orphans.list({collection:item.collection}), [item]);
        const other = await vault[item.collection].getInfo("same", scope(second.id));
        await assert.rejects(vault.orphans.remove({...exact(item), id:other.id, identityId:second.id}), {code:"vault-orphan-ineligible"});
        await assert.rejects(vault.orphans.remove({...exact(item), collection:"passkeys"}), TypeError);
        await assert.rejects(vault.orphans.remove({...exact(item), id:crypto.randomUUID()}), {code:"vault-orphan-not-found"});
        await assert.rejects(vault.orphans.remove({...exact(item), identityId:second.id}), {code:"vault-orphan-ineligible"});
        await assert.rejects(vault.orphans.remove({...exact(item), expectedRevision:item.revision + 1}), {code:"vault-orphan-conflict"});

        const persisted = storage.records(item.collection).find(record => record.id === item.id);
        const damaged = {...persisted, identityId:crypto.randomUUID()};
        if (item.collection !== "connections") delete damaged.identityId; // The owner index no longer covers this record.
        storage.putRecord(item.collection, damaged);
        await assert.rejects(vault.orphans.list({collection:item.collection}), /damaged|decrypt/i);
        await assert.rejects(vault.orphans.remove(exact(item)), /damaged|decrypt/i);
        storage.putRecord(item.collection, persisted);
    }

    identities.putRecord("identities", first);
    await assert.rejects(vault.orphans.remove(exact(inventory[0])), {code:"vault-orphan-ineligible"});
    identities.putRecord("identities", {...first, label:null});
    await assert.rejects(vault.orphans.list(), {code:"identity-record-invalid"});
    await assert.rejects(vault.orphans.remove(exact(inventory[0])), {code:"identity-record-invalid"});
    const open = globalThis.indexedDB;
    const missing = createIndexedDB();
    setGlobal("indexedDB", {open(name, ...args) {
        return (name === "xshell-identities" ? missing.indexedDB : open).open(name, ...args);
    }});
    await assert.rejects(vault.orphans.list(), {code:"identity-registry-unavailable"});
    await assert.rejects(vault.orphans.remove(exact(inventory[0])), {code:"identity-registry-unavailable"});
    setGlobal("indexedDB", open);
    identities.deleteRecord("identities", first.id);
    const previous = notifications.length;
    for (const item of inventory) {
        await vault.orphans.remove(exact(item));
        assert.equal((await vault[item.collection].getInfo("same", scope(second.id))).identityId, second.id);
    }
    assert.deepEqual(notifications.slice(previous), ["secret", "key", "certificate", "connection"].map(kind => ["vault:changed", {kind, action:"removed"}]));
    assert.deepEqual(await vault.orphans.list(), []);
});

test("orphan deletion keeps exclusive lifecycle admission until its guarded transaction aborts", {timeout:10_000}, async () => {
    const {worker, vault:storage, identities, first} = ownershipDatabases();
    const a = rawPort(worker), b = rawPort(worker);
    await Promise.all([a.open(), b.open()]);
    await a.invoke("initialize", [{password}]).result;
    await a.invoke("secrets.set", ["orphan", "fixture", {identityId:first.id}]).result;
    identities.deleteRecord("identities", first.id);
    const [item] = (await a.invoke("orphans.list").result).value;
    const writing = Promise.withResolvers(), aborting = Promise.withResolvers();
    storage.beforeNextCommit("secrets", () => writing.resolve());
    storage.beforeNextAbort(finish => aborting.resolve(finish));
    a.invoke("orphans.remove", [{collection:item.collection, id:item.id, identityId:item.identityId, expectedRevision:item.revision}]);
    await writing.promise;
    a.left.close();
    const finishAbort = await aborting.promise;
    const name = identityLifecycleName("xshell-identities");
    assert.ok((await navigator.locks.query()).held.some(lock => lock.name === name && lock.mode === "exclusive"));
    finishAbort();
    const stillThere = await b.invoke("orphans.list").result;
    assert.equal(stillThere.value[0].id, item.id);
    assert.equal(b.queued.some(message => message.event === "vault:changed" && message.detail.action === "removed"), false);
});

test("Identity usage is transactional, independent from resource throttling, and only records qualifying operations", async () => {
    const {vault:storage, identities, first, second} = ownershipDatabases();
    const environment = createWorkerEnvironment(setGlobal);
    dispose.push(() => environment.close());
    const NativeDate = Date;
    let now = Math.ceil(NativeDate.now() / 60_000) * 60_000 + 5_000;
    setGlobal("Date", class extends NativeDate {
        constructor(...args) { super(...(args.length ? args : [now])); }
        static now() { return now; }
    });
    const vault = new Vault({});
    const runtime = identityRuntime(() => vault), one = await runtime.service.get(first.id), two = await runtime.service.get(second.id);
    await vault.initialize({password});
    await one.secrets.set("token", null);
    await one.keys.create("key");
    await one.certificates.import("cert", Uint8Array.of(1), {type:"public", format:"der", fileName:"c.der"});
    assert.equal((await one.getInfo()).lastUsedAt, null);
    await one.secrets.getInfo("token");
    await one.keys.list();
    await one.certificates.has("cert");
    assert.equal(await one.secrets.get("missing"), undefined);
    assert.equal((await one.getInfo()).lastUsedAt, null);

    identities.failNextPut("identities");
    assert.equal(await one.secrets.get("token"), null);
    assert.equal((await one.getInfo()).lastUsedAt, null);
    assert.equal(storage.records("secrets")[0].lastUsedAt, new Date(now).toISOString());
    now += 1_000;
    assert.equal(await one.secrets.get("token"), null);
    const used = new Date(now).toISOString();
    assert.deepEqual(await one.getInfo(), {...first, lastUsedAt:used});
    const writes = identities.putCount("identities");
    now += 1_000;
    await one.secrets.get("token");
    assert.equal(identities.putCount("identities"), writes);
    assert.equal((await one.getInfo()).lastUsedAt, used);

    const data = Uint8Array.of(1, 2, 3);
    now += 60_000;
    const signature = await one.keys.sign("key", data), signed = new Date(now).toISOString();
    assert.equal((await one.getInfo()).lastUsedAt, signed);
    now += 60_000;
    assert.equal(await one.keys.verify("key", Uint8Array.of(9), signature), false);
    assert.equal((await one.getInfo()).lastUsedAt, signed);
    assert.equal(await one.keys.verify("key", data, signature), true);
    const verified = new Date(now).toISOString();
    assert.equal((await one.getInfo()).lastUsedAt, verified);
    now -= 60_000;
    await one.secrets.get("token");
    assert.equal((await one.getInfo()).lastUsedAt, verified);
    now += 120_000;

    setGlobal("fetch", async () => new Response(null, {status:401}));
    const definition = {realm:"https://example.test/", authType:"httpBearer", authInfo:{token:"fixture"}};
    await two.connections.test(definition);
    assert.equal((await two.getInfo()).lastUsedAt, null);
    const connection = await two.connections.create("endpoint", definition);
    assert.equal((await two.connections.fetch(definition.realm)).status, 401);
    assert.equal((await two.getInfo()).lastUsedAt, new Date(now).toISOString());
    now += 60_000;
    const modified = await runtime.service.update(two.id, {label:"Changed"});
    assert.equal((await two.connections.test({name:"endpoint", expectedId:connection.id, expectedRevision:connection.revision})).status, 401);
    assert.deepEqual(await two.getInfo(), {...modified, lastUsedAt:new Date(now).toISOString()});
    await vault.lock();
    await vault.unlock({password});
    assert.deepEqual(runtime.events, [["identities:changed", {id:second.id, action:"updated"}]]);
    assert.equal((await one.getInfo()).lastUsedAt, verified);
});

test("the worker authenticates ownership independently of index entries and rejects legacy operations", async () => {
    const {vault, identities, worker, first, second, spare} = ownershipDatabases();
    const port = rawPort(worker);
    const call = (method, ...args) => port.invoke(method, args).result;
    await port.open();
    assert.equal((await call("initialize", {password})).type, "result");
    const oldIdentity = crypto.randomUUID();
    assert.match((await call("identities.create", {realm:"legacy", subject:"legacy"})).error.message, /Unsupported Vault request/);
    const selected = {identityId:first.id}, other = {identityId:second.id};
    const file = Uint8Array.of(0xff, 1);
    const collections = [
        ["secrets", (name, options) => call("secrets.set", name, "synthetic", options)],
        ["keys", (name, options) => call("keys.create", name, options)],
        ["certificates", (name, options) => call("certificates.import", name, file, {type:"public", format:"der", fileName:"fixture.der", ...options})]
    ];
    for (const [store, create] of collections) {
        assert.equal((await create("legacy", {identityId:oldIdentity})).error.code, "identity-not-found");
        assert.equal((await create("original", selected)).type, "result");
        assert.equal((await create("same-scope", selected)).type, "result");
        assert.equal((await create("original", {identityId:null})).type, "failure");
        assert.equal((await create("original", {...selected, ...(store === "secrets" && {createOnly:true})})).type, "failure");
        assert.equal((await create("original", other)).type, "result");
        const otherInfo = (await call(store + ".getInfo", "original", other)).value;
        const expected = {expectedId:otherInfo.id, expectedRevision:otherInfo.revision};
        assert.equal(otherInfo.identityId, second.id);
        assert.equal((await call(store + ".remove", "original", {...selected, ...expected})).error.code, "vault-resource-conflict");
        assert.equal((await call(store + ".remove", "original", {...other, ...expected, expectedRevision:otherInfo.revision + 1})).error.code,
            "vault-resource-conflict");
        assert.equal((await call(store + ".remove", "original", {...other, ...expected})).type, "result");
        assert.equal((await call(store + ".getInfo", "original", other)).value, undefined);
        assert.equal((await call(store + ".remove", "original", {...other, ...expected})).error.code, "vault-resource-conflict");
        const records = vault.records(store);
        const original = records.find(record => record.name === "original");
        const misplaced = [
            [{...original, identityId:null, ownerScope:""}, {identityId:null}, "original"],
            [{...original, ownerScope:""}, selected, "original"],
            [{...original, ownerScope:first.id}, selected, "original"],
            [{...original, identityId:second.id}, other, "original"],
            [{...original, name:"tampered"}, selected, "tampered"],
            [{...original, id:crypto.randomUUID()}, selected, "original"],
            [{...original, version:3}, selected, "original"],
            [{...original, authenticatedName:records.find(record => record.name === "same-scope").authenticatedName}, selected, "original"]
        ];
        if (store === "keys") misplaced.push([{...original, namedCurve:"P-384"}, selected, "original"],
            [{...original, fingerprint:"1".repeat(64)}, selected, "original"], [{...original, publicKey:"AAAA"}, selected, "original"]);
        if (store === "certificates") misplaced.push([{...original, size:original.size + 1}, selected, "original"]);
        for (const [damaged, scope, name] of misplaced) {
            vault.deleteRecord(store, original.id);
            vault.putRecord(store, damaged);
            assert.equal((await call(store + ".getInfo", name, scope)).type, "failure", store);
            assert.equal((await call(store + ".remove", name, scope)).type, "failure", store);
            assert.notEqual((await call(REMOVE_INDEPENDENT_IDENTITY, spare.id)).type, "result");
            vault.deleteRecord(store, damaged.id);
            vault.putRecord(store, original);
        }
        // An incompatible name is neither hidden nor treated as evidence that an owner has no resources.
        vault.putRecord(store, {...original, name:"legacy:name"});
        assert.equal((await call(store + ".list", selected)).error.code, "vault-resource-name-incompatible");
        assert.equal((await call("orphans.list", {collection:store})).error.code, "vault-resource-name-incompatible");
        assert.equal((await call(REMOVE_INDEPENDENT_IDENTITY, first.id)).error.code, "vault-resource-name-incompatible");
        vault.putRecord(store, original);

        identities.putRecord("identities", {...second, label:null});
        assert.equal((await create("bad-owner", other)).error.code, "identity-record-invalid");
        identities.putRecord("identities", second);
        assert.equal((await call(REMOVE_INDEPENDENT_IDENTITY, first.id)).error.code, "identity-owned-resources");
        for (const options of [{identityId:""}, {identityId:1}, {identityId:{}}, {ownerScope:""},
            {all:true, identityId:null}, {all:"yes"}]) {
            assert.equal((await port.invoke(store + ".list", [options]).result).error.name, "TypeError");
        }
    }

    // Verify that reads report an authenticated orphan when its Identity is missing.
    identities.deleteRecord("identities", first.id);
    for (const [store] of collections) {
        assert.equal((await call("orphans.list", {collection:store})).value[0].identityId, first.id);
        assert.equal((await call(store + ".getInfo", "original", selected)).error.code, "identity-not-found");
    }
    assert.equal((await call(REMOVE_INDEPENDENT_IDENTITY, spare.id)).type, "result");
});

test("owned writes hold admission through abort and committed Identity removal survives port loss", {timeout:10_000}, async () => {
    const {vault, identities, worker, first, second} = ownershipDatabases();
    const creator = rawPort(worker), remover = rawPort(worker);
    await Promise.all([creator.open(), remover.open()]);
    await creator.invoke("initialize", [{password}]).result;
    const abortStarted = Promise.withResolvers(), writeStarted = Promise.withResolvers();
    vault.beforeNextCommit("secrets", () => writeStarted.resolve());
    vault.beforeNextAbort(finish => abortStarted.resolve(finish));
    const creating = creator.invoke("secrets.set", ["aborted", "synthetic", {identityId:first.id}]);
    await writeStarted.promise;
    const deleting = remover.invoke(REMOVE_INDEPENDENT_IDENTITY, [first.id]);
    await flush();
    assert.ok((await navigator.locks.query()).pending.some(lock => lock.name === identityLifecycleName("xshell-identities") &&
        lock.mode === "exclusive"));
    await remover.invoke("lock").result;
    const finishAbort = await abortStarted.promise;
    assert.ok((await navigator.locks.query()).held.some(lock => lock.name === identityLifecycleName("xshell-identities") && lock.mode === "shared"));
    finishAbort();
    assert.equal((await creating.result).type, "failure");
    assert.equal((await deleting.result).type, "failure");
    assert.deepEqual(vault.records("secrets"), []);
    assert.ok(identities.records("identities").find(({id}) => id === first.id));
    await remover.invoke("unlock", [{password}]).result;

    // Installing a new session also aborts a pending write admitted under the old epoch.
    const replacing = Promise.withResolvers();
    vault.beforeNextCommit("secrets", replacing.resolve);
    const obsolete = creator.invoke("secrets.set", ["obsolete", "synthetic", {identityId:first.id}]).result;
    await replacing.promise;
    await remover.invoke("unlock", [{password}]).result;
    assert.equal((await obsolete).type, "failure");
    assert.deepEqual(vault.records("secrets"), []);

    // Let the deletion commit, then disconnect before the transaction's completion callback runs.
    const committed = Promise.withResolvers(), channel = new BroadcastChannel(identityChangeChannelName("xshell-identities"));
    dispose.push(() => channel.close());
    channel.onmessage = ({data}) => committed.resolve(data);
    identities.onNextCommit("identities", () => remover.left.close());
    remover.invoke(REMOVE_INDEPENDENT_IDENTITY, [second.id]);
    assert.deepEqual(await committed.promise, {id:second.id, action:"removed"});
    assert.equal(identities.records("identities").some(({id}) => id === second.id), false);
});

test("owner operations fail closed when coordination or the independent registry is unavailable", async () => {
    const {vault, identities, worker, first} = ownershipDatabases();
    const port = rawPort(worker);
    const call = (method, ...args) => port.invoke(method, args).result;
    await port.open();
    await call("initialize", {password});
    const registry = indexedDB;
    setGlobal("indexedDB", {open(name, ...args) {
        if (name === "xshell-identities") throw new Error("Unusable Identity database.");
        return registry.open(name, ...args);
    }});
    const options = {identityId:first.id};
    for (const [operation, args] of [["secrets.set", ["secret", "value", options]], ["keys.create", ["key", options]],
        ["certificates.import", ["certificate", Uint8Array.of(1), {...options, type:"public", format:"der", fileName:"fixture.der"}]],
        [REMOVE_INDEPENDENT_IDENTITY, [first.id]]]) {
        const {error} = await call(operation, ...args);
        assert.match(error.message, /Unable to open the Identity database/);
    }

    setGlobal("indexedDB", registry);
    setGlobal("navigator", {});
    assert.match((await call("secrets.set", "secret", "value", options)).error.message, /requires Web Locks/);
    assert.match((await call(REMOVE_INDEPENDENT_IDENTITY, first.id)).error.message, /requires Web Locks/);
    assert.equal(vault.records("secrets").length, 0);
    for (const store of ["secrets", "keys", "certificates"]) assert.deepEqual(vault.records(store), []);
    assert.ok(identities.records("identities").some(({id}) => id === first.id));
});

test("explicit Identity cascade deletes resources by UUID and invalidates their Connections", {timeout:10_000}, async () => {
    const {vault:storage, identities, first, second, spare} = ownershipDatabases();
    const environment = createWorkerEnvironment(setGlobal);
    dispose.push(() => environment.close());
    setGlobal("isSecureContext", true);
    setGlobal("navigator", {locks:navigator.locks, credentials:{get() {}, async create() {
        return {rawId:Uint8Array.of(1).buffer, getClientExtensionResults:() =>
            ({prf:{enabled:true, results:{first:new Uint8Array(32).fill(42).buffer}}})};
    }}});
    const events = [];
    const proxy = new Vault({bus:{emit:(event, detail) => { if (event === "vault:changed") events.push(detail); }}});
    const runtime = identityRuntime(() => proxy), service = runtime.service;
    const vault = managedVaultFixture(proxy, runtime.manage);
    assert.equal(await vault.ready(), "uninitialized");
    await service.remove(spare.id, {cascade:true});
    assert.equal(await vault.ready(), "uninitialized");
    await vault.initialize({password});
    await vault.passkeys.add({id:"device", password});

    const scope = identityId => ({identityId});
    const file = Uint8Array.of(1);
    const creates = {
        secrets:(name, owner) => vault.secrets.set(name, {value:"fixture"}, scope(owner)),
        keys:(name, owner) => vault.keys.create(name, scope(owner)),
        certificates:(name, owner) => vault.certificates.import(name, file, {type:"public", format:"der", fileName:"file.der", ...scope(owner)}),
        connections:(name, owner) => vault.connections.create(name, {realm:origin + "/" + name + "/", authType:"httpBearer",
            authInfo:{token:owner === first.id ? "first-fixture" : "second-fixture"}, ...scope(owner)})
    };
    for (const [collection, create] of Object.entries(creates)) {
        await create("same", first.id);
        await create("second-resource", first.id);
        await create("same", second.id);
    }
    const names = Object.keys(creates);
    const before = Object.fromEntries([...names, "passkeys", "metadata"].map(name => [name, storage.records(name)]));
    await assert.rejects(service.remove(first.id), {code:"identity-owned-resources"});
    await assert.rejects(service.remove(first.id, {cascade:false, expectedRevision:first.revision}), {code:"identity-owned-resources"});
    await assert.rejects(service.remove(first.id, {cascade:true, expectedRevision:first.revision + 1}), {code:"identity-conflict"});
    for (const name of names) assert.deepEqual(storage.records(name), before[name]);

    await vault.lock();
    await assert.rejects(service.remove(first.id, {cascade:true}), {code:"identity-removal-locked"});
    await vault.unlock({password});
    const started = Promise.withResolvers(), endpoint = origin + "/same/file";
    let requests = 0;
    setGlobal("fetch", request => {
        requests++;
        if (request.headers.get("authorization") === "Bearer second-fixture") return Promise.resolve(new Response(null, {status:204}));
        return new Promise((_, reject) => {
            request.signal.addEventListener("abort", () => reject(request.signal.reason), {once:true});
            started.resolve(request.signal);
        });
    });
    const firstIdentity = await service.get(first.id), secondIdentity = await service.get(second.id);
    const pending = assert.rejects(firstIdentity.connections.fetch(endpoint, {interactive:false}), {name:"AbortError"});
    const signal = await started.promise;
    events.length = 0;
    await service.remove(first.id, {cascade:true, expectedRevision:first.revision});
    await pending;
    assert.equal(signal.aborted, true);
    assert.deepEqual(identities.records("identities").map(({id}) => id), [second.id]);
    for (const name of names) assert.deepEqual(storage.records(name), before[name].filter(item => item.identityId !== first.id));
    assert.deepEqual(storage.records("passkeys"), before.passkeys);
    assert.deepEqual(storage.records("metadata"), before.metadata);
    assert.deepEqual(events, ["secret", "key", "certificate", "connection"].map(kind => ({kind, action:"removed"})));
    assert.deepEqual(await vault.orphans.list(), []);
    await assert.rejects(firstIdentity.connections.fetch(endpoint, {interactive:false}), {code:"identity-not-found"});
    assert.equal((await secondIdentity.connections.fetch(endpoint, {interactive:false})).status, 204);
    assert.equal(requests, 2);
});

test("cascade aborts atomically and reports registry failure after committed Vault deletion", {timeout:10_000}, async () => {
    const {vault, identities, worker, first, second} = ownershipDatabases();
    const port = rawPort(worker), peer = rawPort(worker);
    await Promise.all([port.open(), peer.open()]);
    const call = (method, ...args) => port.invoke(method, args).result;
    await call("initialize", {password});
    const selection = {identityId:first.id}, cascade = {cascade:true, expectedRevision:first.revision};
    for (const args of [[first.id, {cascade:"true"}], [first.id, {cascade:true, expectedRevision:0}],
        [first.id, {cascade:false, unknown:true}], [first.id, null], [first.id, 1], ["invalid", cascade]]) {
        assert.equal((await port.invoke(REMOVE_INDEPENDENT_IDENTITY, args).result).error.name, "TypeError");
    }
    await call("secrets.set", "one", "fixture", selection);
    await call("keys.create", "two", selection);
    await call("certificates.import", "three", Uint8Array.of(1), {...selection, type:"public", format:"der", fileName:"file.der"});
    await call("connections.create", "four", {...selection, realm:origin, authType:"httpBearer", authInfo:{token:"fixture"}});
    const stores = ["secrets", "keys", "certificates", "connections"];
    const original = stores.map(store => vault.records(store));
    const baseline = () => assert.deepEqual(stores.map(store => vault.records(store)), original);
    const remove = () => call(REMOVE_INDEPENDENT_IDENTITY, first.id, cascade);
    const removedEvents = () => peer.queued.filter(({event, detail}) => event === "vault:changed" && detail.action === "removed");

    vault.putRecord("secrets", {...original[0][0], identityId:second.id});
    assert.match((await remove()).error.message, /authenticated name/i);
    assert.ok(identities.records("identities").some(({id}) => id === first.id));
    vault.putRecord("secrets", original[0][0]);
    baseline();

    // Detect a changed selected record during the deleting transaction.
    vault.observeReads(({mode, store, method}) => {
        if (mode === "readwrite" && store === "certificates" && method === "get") {
            vault.putRecord(store, {...original[2][0], name:"changed"});
        }
    });
    assert.match((await remove()).error.message, /changed during the operation/u);
    baseline();

    const reads = [];
    vault.observeReads(({mode, scope, store, method}) => {
        if (mode === "readwrite" && method === "get") reads.push({scope, store});
    });
    vault.failNextDelete("connections");
    assert.equal((await remove()).type, "failure");
    assert.deepEqual(reads, stores.map(store => ({scope:stores, store})));
    baseline();
    assert.equal(removedEvents().length, 0);
    assert.ok(identities.records("identities").some(({id}) => id === first.id));

    let settled = false;
    vault.onNextCommit("connections", () => { settled = true; });
    identities.observeReads(({mode}) => { if (mode === "readwrite") assert.ok(settled); });
    identities.failNextDelete("identities");
    assert.equal((await remove()).error.code, "identity-removal-partial");
    assert.ok(identities.records("identities").some(({id}) => id === first.id));
    assert.deepEqual(stores.map(store => vault.records(store)), [[], [], [], []]);
    assert.deepEqual(removedEvents().map(({detail}) => detail.kind), ["secret", "key", "certificate", "connection"]);
    assert.equal((await call(REMOVE_INDEPENDENT_IDENTITY, first.id, {expectedRevision:first.revision})).type, "result");

    // Competing resource creation remains queued until the Identity removal settles.
    await call("secrets.set", "five", "fixture", {identityId:second.id});
    const deletingRegistry = Promise.withResolvers(), finish = Promise.withResolvers();
    identities.beforeNextCommit("identities", commit => { deletingRegistry.resolve(); void finish.promise.then(commit); });
    const deleting = call(REMOVE_INDEPENDENT_IDENTITY, second.id, {cascade:true});
    await deletingRegistry.promise;
    const creating = peer.invoke("secrets.set", ["late", "fixture", {identityId:second.id}]).result;
    try {
        await flush();
        assert.ok((await navigator.locks.query()).pending.some(lock => lock.name === identityLifecycleName("xshell-identities") &&
            lock.mode === "shared"));
    } finally { finish.resolve(); }
    assert.equal((await deleting).type, "result");
    assert.equal((await creating).error.code, "identity-not-found");
});

test("cascade publishes committed resource removals when a later session loss aborts the Identity transaction", {timeout:10_000}, async () => {
    const {vault, identities, worker, first} = ownershipDatabases();
    const port = rawPort(worker), peer = rawPort(worker);
    await Promise.all([port.open(), peer.open()]);
    await port.invoke("initialize", [{password}]).result;
    await port.invoke("secrets.set", ["one", "fixture", {identityId:first.id}]).result;
    const pendingRegistry = Promise.withResolvers();
    identities.beforeNextCommit("identities", pendingRegistry.resolve);
    const deleting = port.invoke(REMOVE_INDEPENDENT_IDENTITY, [first.id, {cascade:true}]).result;
    await pendingRegistry.promise;
    assert.deepEqual(vault.records("secrets"), []);
    const notification = await peer.next(message => message.event === "vault:changed" && message.detail.action === "removed");
    assert.deepEqual(notification.detail, {kind:"secret", action:"removed"});
    await peer.invoke("lock").result;
    assert.equal((await deleting).error.code, "identity-removal-partial");
    assert.ok(identities.records("identities").some(({id}) => id === first.id));
});

for (const cascade of [false, true]) test("Identity removal rechecks the revision after its Vault scan (cascade: " + cascade + ")", {timeout:10_000}, async () => {
    const {vault, identities, worker, first, second} = ownershipDatabases();
    const port = rawPort(worker);
    await port.open();
    await port.invoke("initialize", [{password}]).result;
    await port.invoke("secrets.set", ["token", "value", {identityId:cascade ? first.id : second.id}]).result;
    const original = vault.records("secrets");
    const entered = Promise.withResolvers(), proceed = Promise.withResolvers();
    const native = crypto;
    setGlobal("crypto", {subtle:new Proxy(native.subtle, {get(target, property) {
        const execute = target[property].bind(target);
        if (property !== "decrypt") return execute;
        return async (options, ...args) => {
            // Pause the Vault scan after the worker has captured the independent Identity revision.
            if (new TextDecoder().decode(options.additionalData).startsWith('xshell-vault:v2:["secret",4,"name",')) {
                entered.resolve();
                await proceed.promise;
            }
            return execute(options, ...args);
        };
    }})});
    const deleting = port.invoke(REMOVE_INDEPENDENT_IDENTITY, [first.id, {cascade, expectedRevision:1}]).result;
    await entered.promise;
    const registry = new IdentitiesRegistry("xshell-identities", new AbortController().signal, () => {});
    try { assert.equal((await registry.update(first.id, {label:"Edited"}, 1, "manual")).info.revision, 2); }
    finally { proceed.resolve(); }
    assert.equal((await deleting).error.code, "identity-conflict");
    assert.deepEqual(vault.records("secrets"), original);
    assert.equal(identities.records("identities").find(({id}) => id === first.id).label, "Edited");
});

test("password changes require an admitted revision and strict credential envelopes", async () => {
    const port = rawPort(host());
    const options = {currentPassword:password, newPassword:"replacement master password"};
    await port.open();
    assert.equal((await port.invoke("changePassword", [options]).result).error.message, "Vault is locked.");
    await port.invoke("initialize", [{password}]).result;
    for (const [args, extra] of [
        [[], {}], [[options, {}], {}], [[null], {}], [[{...options, confirmation:options.newPassword}], {}],
        [[{newPassword:options.newPassword}], {}], [[options], {revision:undefined}], [[options], {resume:true}]
    ]) {
        assert.equal((await port.invoke("changePassword", args, extra).result).error.name, "TypeError");
    }
    const stale = await port.invoke("changePassword", [options], {revision:port.revision() - 1}).result;
    assert.equal(stale.error.code, STALE_SESSION);
    assert.equal(stale.state.status, "unlocked");
    const equivalent = await port.invoke("changePassword", [{...options, newPassword:password + "\u0000"}]).result;
    assert.deepEqual(equivalent.error, {name:"TypeError", message:"The new master password must be cryptographically different from the current password."});
    assert.deepEqual(equivalent.state, stale.state);
    const success = await port.invoke("changePassword", [options]).result;
    assert.equal(success.type, "result");
    assert.equal(success.value, undefined);
    assert.equal(success.state.status, "locked");
    assert.equal(success.state.barrier, stale.state.barrier + 1);
    assert.equal(success.state.revision, stale.state.revision + 1);
    assert.equal((await port.invoke("unlock", [{password}]).result).type, "failure");
    assert.equal((await port.invoke("unlock", [{password:options.newPassword}]).result).type, "result");
});

test("the password commit preserves settings and invalidates obsolete unlock, enrollment, and protected network work", {timeout:10_000}, async () => {
    const database = createIndexedDB();
    const worker = host(database);
    const a = rawPort(worker), b = rawPort(worker);
    await Promise.all([a.open(), b.open()]);
    await a.invoke("initialize", [{password}]).result;
    const owner = await insertOwner();

    // Hold an old-password unlock after it has authenticated the old wrapper.
    const decrypted = Promise.withResolvers(), resumeUnlock = Promise.withResolvers();
    const bothWrapped = Promise.withResolvers(), resumeChanges = Promise.withResolvers();
    const native = crypto;
    let first = true, wraps = 0;
    setGlobal("crypto", {
        randomUUID:native.randomUUID.bind(native), getRandomValues:native.getRandomValues.bind(native),
        subtle:new Proxy(native.subtle, {get(target, name) {
            const method = target[name].bind(target);
            if (name === "decrypt") return async (algorithm, ...args) => {
                const wait = first;
                first = false;
                const result = await method(algorithm, ...args);
                if (wait) {
                    decrypted.resolve(new Uint8Array(result));
                    await resumeUnlock.promise;
                }
                return result;
            };
            if (name === "encrypt") return async (algorithm, ...args) => {
                if (++wraps === 2) bothWrapped.resolve();
                await resumeChanges.promise;
                return method(algorithm, ...args);
            };
            return method;
        }})
    });
    const obsoleteUnlock = b.invoke("unlock", [{password}]).result;
    const rawDek = await decrypted.promise;
    const enrollment = b.invoke("passkeys.add", [{id:"device", label:"Device", password}]);
    const interaction = await b.next(({type}) => type === "interaction");

    // Keep an authenticated request in flight until global lock cancels it.
    const fetching = Promise.withResolvers();
    setGlobal("fetch", request => new Promise((resolve, reject) => {
        request.signal.addEventListener("abort", () => reject(request.signal.reason), {once:true});
        fetching.resolve(request.signal);
    }));
    const network = b.invoke("connections.test", [{identityId:owner, authType:"httpBearer", realm:origin, authInfo:{token:"synthetic"}}]).result;
    const signal = await fetching.promise;

    const passwords = ["first replacement passphrase", "second replacement passphrase"];
    const changes = [a, b].map((port, index) => port.invoke("changePassword", [{currentPassword:password, newPassword:passwords[index]}]).result);
    await bothWrapped.promise;
    assert.equal((await b.invoke("setSessionMinutes", [90]).result).type, "result");
    const revision = b.revision();
    resumeChanges.resolve();
    const results = await Promise.all(changes);
    const winner = results.findIndex(({type}) => type === "result");
    assert.notEqual(winner, -1);
    assert.equal(results[1 - winner].type, "failure");
    assert.equal(results[winner].state.status, "locked");
    assert.equal(results[winner].state.revision, revision + 1);
    assert.equal(results[winner].state.sessionMinutes, 90);
    assert.equal(database.records("metadata")[0].sessionMinutes, 90);
    assert.equal((await network).error.name, "AbortError");
    assert.equal(signal.aborted, true);

    assert.equal((await b.next(({type}) => type === "interaction-cancel")).id, interaction.id);
    b.post({type:"interaction-result", id:interaction.id, request:interaction.request,
        value:{rawId:Uint8Array.of(1), prfEnabled:true, prfOutput:new Uint8Array(32).fill(1)}});
    assert.equal((await enrollment.result).type, "failure");
    assert.deepEqual(database.records("passkeys"), []);
    resumeUnlock.resolve();
    assert.equal((await obsoleteUnlock).type, "failure");
    assert.ok(rawDek.every(value => value === 0));
    for (const port of [a, b]) {
        assert.equal((await port.invoke("ready").result).value, "locked");
        assert.ok(port.queued.some(({event, state}) => event === "vault:status-changed" && state.status === "locked"));
    }
    assert.equal((await a.invoke("unlock", [{password}]).result).type, "failure");
    assert.equal((await a.invoke("unlock", [{password:passwords[winner]}]).result).type, "result");
});

for (const committed of [false, true]) {
    test(`disconnecting ${committed ? "after" : "before"} a password commit preserves the authoritative wrapper`, {timeout:10_000}, async () => {
        const database = createIndexedDB();
        const worker = host(database);
        const a = rawPort(worker), b = rawPort(worker);
        await Promise.all([a.open(), b.open()]);
        await a.invoke("initialize", [{password}]).result;
        const before = database.records("metadata");
        const newPassword = "replacement master password";
        const closed = Promise.withResolvers(), canCommit = Promise.withResolvers();
        a.left.addEventListener("close", closed.resolve, {once:true});
        const disconnect = () => a.right.dispatchEvent(new Event("close"));
        if (committed) database.onNextCommit("metadata", disconnect);
        else database.beforeNextCommit("metadata", canCommit.resolve);
        let acknowledged = false;
        const request = a.invoke("changePassword", [{currentPassword:password, newPassword}]);
        void request.result.then(() => { acknowledged = true; });
        if (!committed) {
            const complete = await canCommit.promise;
            disconnect();
            complete();
        }
        await closed.promise;
        await flush();
        assert.equal(acknowledged, false);
        assert.equal((await b.invoke("ready").result).value, committed ? "locked" : "unlocked");
        if (!committed) assert.deepEqual(database.records("metadata"), before);
        else assert.notDeepEqual(database.records("metadata"), before);
        assert.equal((await b.invoke("unlock", [{password:committed ? password : newPassword}]).result).type, "failure");
        assert.equal((await b.invoke("unlock", [{password:committed ? newPassword : password}]).result).type, "result");
    });
}

test("document, Identity facade, and worker reject exact invalid resource names", async () => {
    const {worker, first} = ownershipDatabases();
    const environment = createWorkerEnvironment(setGlobal);
    dispose.push(() => environment.close());
    const vault = new Vault();
    await vault.initialize({password});
    const {service, manage} = identityRuntime(() => vault);
    const scopedVault = managedVaultFixture(vault, manage, first.id);
    const identity = await service.get(first.id);
    const port = rawPort(worker);
    await port.open();

    const file = Uint8Array.of(1);
    const options = {type:"public", format:"der", fileName:"Original File.der"};
    const operations = {
        secrets:{set:["value"], get:[], getInfo:[], has:[], remove:[]},
        keys:{create:[], getInfo:[], has:[], update:[{label:"Edited"}], remove:[], sign:[file], verify:[file, file]},
        certificates:{import:[file, options], getInfo:[], has:[], update:[{label:"Edited"}], remove:[]}
    };
    for (const [collection, methods] of Object.entries(operations)) {
        assert.equal(vault[collection]?.rename, undefined);
        assert.equal(identity[collection].rename, undefined);
        for (const [method, args] of Object.entries(methods)) {
            for (const name of ["", "API-Token", "api token", " api-token", "api-token ", "api_token", "api.token",
                "/api-token", "-api-token", "api-token-", "api--token", "api-token\n"]) {
                await assert.rejects(scopedVault[collection][method](name, ...args), TypeError);
                await assert.rejects(identity[collection][method](name, ...args), TypeError);
                const result = await port.invoke(collection + "." + method, [name, ...args]).result;
                assert.equal(result.type, "failure");
                assert.equal(result.error.name, "TypeError");
                assert.match(result.error.message, /lowercase ASCII/u);
            }
        }
        assert.equal(await scopedVault[collection].has("api-token"), false);
        assert.equal(await scopedVault[collection].getInfo("api-token"), undefined);
    }
});

test("the worker rejects removed rename requests", async () => {
    const port = rawPort(host());
    await port.open();
    await port.invoke("initialize", [{password}]).result;
    const owner = await insertOwner();
    const created = await port.invoke("connections.create", ["original", {identityId:owner, authType:"httpBearer", realm:origin, authInfo:{token:"synthetic"}}]).result;
    assert.equal(created.type, "result");

    // A client sending the obsolete RPC cannot change the name or revision.
    for (const collection of ["connections", "secrets", "keys", "certificates"]) {
        const result = await port.invoke(collection + ".rename", ["original", "other"]).result;
        assert.equal(result.type, "failure");
        assert.equal(result.error.message, "Unsupported Vault request.");
    }
    assert.deepEqual((await port.invoke("connections.list", [{identityId:owner}]).result).value, [created.value]);
});

test("Connection body handoff requires its exact port, instance, revision and one-use admission ticket", async () => {
    const worker = host();
    const a = rawPort(worker), b = rawPort(worker);
    await Promise.all([a.open(), b.open()]);
    assert.ok((await a.invoke("connections.listProviders").result).value.every(provider => provider.optionsSchema.type === "object"));
    await a.invoke("initialize", [{password}]).result;
    const owner = await insertOwner();
    await a.invoke("connections.create", ["wire", {identityId:owner, authType:"httpBearer", realm:origin, authInfo:{token:"wire-synthetic"}}]).result;
    const metadata = {url:origin, method:"POST", headers:[], mode:"cors", integrity:"", interactive:false};
    const calls = [];
    setGlobal("fetch", async request => {
        calls.push(await request.text());
        return new Response(null, {status:204});
    });
    const pending = a.invoke("connections.fetch", [metadata, {}]);
    const bodyRequired = ({type, id}) => type === "fetch-body-required" && id === pending.id;
    const {ticket, revision} = await a.next(bodyRequired);
    b.post({type:"request", id:pending.id, method:"connections.fetch", args:[metadata, {}], revision});
    const other = await b.next(bodyRequired);
    assert.notEqual(ticket, other.ticket);
    const handoff = {type:"fetch-body", id:pending.id, ticket, revision, body:{kind:"text", value:"original"}};
    b.post(handoff);
    a.post({...handoff, instance:"stale-worker"});
    a.post({...handoff, revision:revision - 1});
    a.post({...handoff, id:pending.id + 1});
    await flush();
    assert.deepEqual(calls, []);
    a.post(handoff);
    a.post({...handoff, body:{kind:"text", value:"duplicate"}});
    const result = await pending.result;
    assert.equal(result.value.status, 204);
    assert.deepEqual(calls, ["original"]);
    assert.equal(JSON.stringify(result).includes("wire-synthetic"), false);
    await a.next(({type, id}) => type === "fetch-done" && id === pending.id);
    b.post({type:"fetch-cancel", id:pending.id});
    assert.equal((await b.next(({type, id}) => type === "failure" && id === pending.id)).error.name, "AbortError");
    b.post({...handoff, ticket:other.ticket});
    await flush();
    assert.deepEqual(calls, ["original"]);
    assert.equal((await a.invoke("connections.list", [{identityId:owner}]).result).value.length, 1);
});

test("the worker validates Fetch references before prompting and binds the exact reference and owner to a resume", async () => {
    const {worker, first, second} = ownershipDatabases();
    const port = rawPort(worker);
    await port.open();
    await port.invoke("initialize", [{password}]).result;
    await port.invoke("lock").result;
    const metadata = {url:origin, method:"POST", headers:[], mode:"cors", integrity:"", interactive:true};
    setGlobal("fetch", () => assert.fail("Malformed or substituted selections reached Fetch."));

    // Reject obsolete wire forms, malformed references and UUID bindings outside scoped admission.
    for (const [selection, extra] of [
        [null], [first.id], [undefined], [[]], [{identity:"first", identityId:first.id}], [{connection:"api"}],
        [{connectionId:first.id}], [{identityId:first.id}], [{identityId:"broken"}, {scoped:true}], [{all:true}],
        [{reference:"first:api"}, {scoped:true}], [{}, {scoped:true}],
        ...[null, undefined, "", 42, "First", "first:", ":api", "first:api:extra", "first:bad_name"].map(reference => [{reference}])
    ]) {
        const result = await port.invoke("connections.fetch", [metadata, selection], extra).result;
        assert.equal(result.type, "failure");
        assert.equal(result.error.name, "TypeError");
        assert.equal(result.error.code, undefined);
    }

    // A grant authorizes only the exact submitted reference and bound UUID.
    const attempts = [
        [{reference:"first:api"}, {reference:"spare:api"}],
        [{reference:"first"}, {reference:"first:api"}],
        [{identityId:first.id, reference:"first:api"}, {identityId:first.id, reference:"first:different"}],
        [{identityId:first.id, reference:"first:api"}, {identityId:second.id, reference:"first:api"}]
    ];
    for (const [original, replacement] of attempts) {
        const scoped = original.identityId === undefined ? undefined : {scoped:true};
        const admission = port.invoke("connections.fetch", [metadata, original], scoped);
        assert.equal((await admission.result).error.code, "authentication-required");
        await port.invoke("unlock", [{password}]).result;
        const resumed = await port.invoke("connections.fetch", [metadata, replacement], {...scoped, resume:admission.id}).result;
        assert.equal(resumed.type, "failure");
        assert.match(resumed.error.message, /session changed/);
        await port.invoke("lock").result;
    }
    assert.equal(port.queued.some(message => message.type === "fetch-body-required"), false);
});

test("Connection test requests accept strict envelopes and cancel only on their owning port and instance", {timeout:10_000}, async () => {
    const worker = host();
    const a = rawPort(worker), b = rawPort(worker);
    await Promise.all([a.open(), b.open()]);
    await a.invoke("initialize", [{password}]).result;
    const owner = await insertOwner();
    const input = {identityId:owner, authType:"httpBearer", realm:origin, authInfo:{token:"wire-synthetic"}};
    for (const [args, extra] of [
        [[input, {}], {}], [[input], {resume:true}], [[input], {revision:a.revision() - 1}],
        [[{...input, method:"PUT"}], {}], [[{...input, name:"mixed"}], {}]
    ]) {
        assert.equal((await a.invoke("connections.test", args, extra).result).type, "failure");
    }

    const entered = Promise.withResolvers();
    setGlobal("fetch", request => new Promise((resolve, reject) => {
        request.signal.addEventListener("abort", () => reject(request.signal.reason), {once:true});
        entered.resolve({signal:request.signal, resolve});
    }));
    const pending = a.invoke("connections.test", [input]);
    const {signal} = await entered.promise;
    b.post({type:"fetch-cancel", id:pending.id});
    a.post({type:"fetch-cancel", id:pending.id, instance:"stale-worker"});
    a.post({type:"fetch-cancel", id:pending.id, extra:true});
    await flush();
    assert.equal(signal.aborted, false);
    a.post({type:"fetch-cancel", id:pending.id});
    assert.equal((await pending.result).error.name, "AbortError");
    assert.equal(signal.aborted, true);

    setGlobal("fetch", async () => new Response(null, {status:204}));
    const next = a.invoke("connections.test", [input]);
    const result = await next.result;
    assert.deepEqual(result.value, {status:204, statusText:"", duration:result.value.duration});
    assert.equal(a.queued.some(message => message.type.startsWith("fetch-")), false);
});

test("the worker keeps new provider configurations and intermediate Digest responses out of replies", async () => {
    const port = rawPort(host());
    await port.open();
    await port.invoke("initialize", [{password}]).result;
    const owner = await insertOwner();
    const providers = (await port.invoke("connections.listProviders").result).value;
    const signer = signingCredentials().data;
    const fixtures = [
        ["httpAuthorization", {scheme:"Token", token:"wire-private-token"}, "token"],
        ["httpSignature", signer, "key"],
        ["httpDigest", {username:"fixture", password:"wire-private-password"}, "password"]
    ];
    let uploads = 0;
    setGlobal("fetch", async request => {
        uploads++;
        if (request.url.endsWith("/httpDigest/") && !request.headers.has("authorization")) {
            return new Response("private intermediate body", {status:401, headers:{"WWW-Authenticate":
                'Digest realm="private-wire-realm", nonce="private-wire-nonce", algorithm=SHA-256, qop="auth"'}});
        }
        return new Response("private response body", {status:403, statusText:"private server phrase", headers:{"X-Private":"private header"}});
    });
    for (const [type, data, field] of fixtures) {
        const realm = origin + "/" + type + "/";
        const name = type.toLowerCase();
        assert.equal(providers.find(provider => provider.id === type).optionsSchema.properties[field].writeOnly, true);
        const created = await port.invoke("connections.create", [name, {identityId:owner, authType:type, realm, authInfo:data}]).result;
        const {id:expectedId, revision:expectedRevision} = created.value;
        const saved = await port.invoke("connections.test", [{identityId:owner, name, expectedId, expectedRevision}]).result;
        const draft = await port.invoke("connections.test", [{identityId:owner, authType:type, realm, authInfo:data}]).result;
        const info = await port.invoke("connections.getInfo", [name, {identityId:owner}]).result;
        for (const {value} of [saved, draft]) {
            assert.deepEqual(value, {status:403, statusText:"", duration:value.duration});
            assert.ok(Number.isSafeInteger(value.duration) && value.duration >= 0);
        }
        const reply = JSON.stringify([created, saved, draft, info, providers]);
        for (const privateValue of [data[field], "private intermediate body", "private-wire-", "private server phrase", "private header"]) {
            assert.equal(reply.includes(privateValue), false);
        }
    }
    assert.equal(uploads, 8);
    assert.equal(port.queued.some(message => message.type.startsWith("fetch-")), false);
});

test("the same Vault worker retries storage startup after an incompatible database is removed", async () => {
    const old = createIndexedDB({version:1, stores:{metadata:{}, keys:{}, certificates:{}, passkeys:{}, secrets:{}}});
    const worker = host(old);
    const errors = await Promise.all([rawPort(worker).open(), rawPort(worker).open()]);
    for (const result of errors) {
        assert.equal(result.type, "hello-error");
        assert.match(result.error.message, /incompatible storage version/);
    }
    assert.equal(old.opens.length, 1, "concurrent clients share the failed startup attempt");

    // Replace the database backing the fixture, keeping the worker instance alive.
    const fresh = createIndexedDB();
    setGlobal("indexedDB", fresh.indexedDB);
    const [a, b] = await Promise.all([rawPort(worker).open(), rawPort(worker).open()]);
    assert.equal(a.type, "welcome");
    assert.equal(b.instance, a.instance);
    assert.equal(a.state.status, "uninitialized");
    assert.equal(fresh.opens.length, 1, "reconnecting clients share the successful startup attempt");
    assert.deepEqual(Object.keys(fresh.schema()).sort(), ["certificates", "connections", "keys", "metadata", "passkeys", "secrets"]);
});

test("Vault worker initializes once, rejects incompatible handshakes, and allowlists correlated requests", async () => {
    const database = createIndexedDB();
    const worker = host(database);
    const a = rawPort(worker), b = rawPort(worker);
    const [welcomeA, welcomeB] = await Promise.all([a.open(), b.open()]);
    assert.equal(welcomeA.instance, welcomeB.instance);
    assert.deepEqual(welcomeA.state, welcomeB.state);
    assert.equal(welcomeA.state.status, "uninitialized");
    assert.equal(welcomeA.state.sessionMinutes, 60);
    assert.deepEqual(database.opens, [{name:"xshell-vault", version:6}]);
    for (const options of [{version:VERSION - 1}, {version:VERSION + 1}, {url:url.replace("generation", "old")}, {basePath:"/other"}, {maxSessionMinutes:1},
        {idleLockMinutes:-1}, {extra:true}]) {
        const rejected = await rawPort(worker).open(options);
        assert.equal(rejected.type, "hello-error");
        assert.equal(rejected.error.message, INCOMPATIBLE);
        assert.deepEqual(Object.keys(rejected.error).sort(), ["code", "message", "name"]);
        assert.equal(rejected.error.code, "vault-worker-incompatible");
    }

    const first = a.invoke("initialize", [{password}]);
    const second = b.invoke("initialize", [{password}]);
    assert.equal(first.id, second.id, "request IDs are scoped to a connection");
    assert.equal((await second.result).type, "failure");
    assert.equal((await first.result).type, "result");

    for (const [method, args, extra] of [
        ["__proto__", []], ["constructor", []], ["secrets.get.call", []], ["sessionEpoch", []],
        ["keys.sign", ["key", "not binary"]], ["secrets.has", [[]]], ["keys.list", [42]],
        ["secrets.list", [{identityId:fixtureOwnerId}, {}]], ["connections.list", []],
        ["connections.list", [{identityId:fixtureOwnerId}, {}]], ["connections.list", [{identityId:fixtureOwnerId, extra:true}]],
        ["secrets.get", ["missing", {interactive:"yes"}]], ["lock", [], {unexpected:true}],
        ["unlock", [{password, remember:true}]], ["unlockWithPasskey", [{remember:true}]]
    ]) {
        const response = await a.invoke(method, args, extra).result;
        assert.equal(response.type, "failure", method);
        assert.equal(response.error.name, "TypeError", method);
        assert.equal(response.state.status, "unlocked");
    }
    for (const options of [{expectedId:fixtureOwnerId}, {expectedRevision:1}, {expectedId:"invalid", expectedRevision:1},
        {expectedId:fixtureOwnerId, expectedRevision:0}, {expectedId:fixtureOwnerId, expectedRevision:Number.MAX_SAFE_INTEGER + 1}]) {
        const response = await a.invoke("secrets.remove", ["missing", options]).result;
        assert.equal(response.error.name, "TypeError");
        assert.equal(response.error.message, "Invalid Vault record preconditions.");
    }
    const conflicting = await a.invoke("secrets.set", ["missing", "value",
        {createOnly:true, expectedId:fixtureOwnerId, expectedRevision:1}]).result;
    assert.equal(conflicting.error.message, "Invalid Vault record preconditions.");
    assert.equal((await a.invoke("secrets.get", ["missing"]).result).value, undefined);
    const saving = a.invoke("secrets.set", ["token", {test:true}]);
    a.post({type:"request", id:saving.id, method:"secrets.remove", args:["token"]});
    const response = await saving.result;
    assert.deepEqual(Object.keys(response.state).sort(), ["barrier", "revision", "sessionExpiresAt", "sessionMinutes", "status"]);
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
            assert.deepEqual(options, {type:"module", name:"xshell-vault", extendedLifetime:true});
            const instance = "worker-" + connections.length;
            const {left, right} = controlledPorts();
            const requests = [];
            connections.push({left, right, requests, instance, worker:this});
            this.port = left;
            right.onmessage = ({data}) => {
                if (data.type === "hello") {
                    assert.deepEqual(Object.keys(data).sort(), ["basePath", "profileId", "type", "url", "version"]);
                    assert.equal(data.profileId, "default");
                    right.postMessage({type:"welcome", version:VERSION, instance, state:unlocked});
                }
                if (data.type === "request") {
                    requests.push(data);
                    if (data.method === "ready") right.postMessage({type:"result", id:data.id, instance, state:unlocked, value:"unlocked"});
                }
            };
            dispose.push(() => { left.close(); right.close(); });
        }
    });
    const seen = [];
    const vault = fixtureVault({bus:{emit(event, detail) { seen.push([event, detail.status, vault.status]); }}});
    assert.equal(await vault.ready(), "unlocked");
    assert.deepEqual(seen, [["vault:status-changed", "unlocked", "unlocked"]]);
    assert.equal(vault.sessionMinutes, 60);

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
    assert.deepEqual(seen.at(-1), ["vault:status-changed", "locked", "locked"]);
    const stale = vault.secrets.has("stale");
    const staleRejection = assert.rejects(stale, /locked during access/i);
    await flush();
    send(a.requests.at(-1).id, true);
    await staleRejection;
    assert.equal(vault.status, "locked");

    await assert.rejects(vault.changePassword({currentPassword:() => {}, newPassword:password}), /serializable/i);
    await assert.rejects(vault.unlock(Object.defineProperty({password}, "remember", {value:true})), /unknown property/i);
    const pending = assert.rejects(vault.setSessionMinutes(120), {message:DISCONNECTED});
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

    // A settings change must not interrupt a pending assertion or renew the active deadline.
    const reauthentication = a.invoke("unlockWithPasskey", [{id:"a"}]);
    const pending = await interaction(a);
    const {state:before} = await b.invoke("ready").result;
    const {state:changed} = await b.invoke("setSessionMinutes", [0]).result;
    assert.deepEqual(changed, {...before, sessionMinutes:0});
    reply(a, pending, 1, 21);
    const replacement = await reauthentication.result;
    assert.equal(replacement.type, "result");
    assert.equal(replacement.state.sessionMinutes, 0);
    assert.equal(replacement.state.sessionExpiresAt, null);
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

test("the Passkey wire operations enforce exact registrations and reject obsolete authentication", async () => {
    const worker = host(), a = rawPort(worker), b = rawPort(worker);
    const query = port => port.next(({type}) => type === "interaction");
    const reply = (port, {id, request}, credential) => port.post({type:"interaction-result", id, request,
        value:{rawId:Uint8Array.of(credential), prfEnabled:true, prfOutput:new Uint8Array(32).fill(credential)}});
    const enroll = async credential => {
        const adding = b.invoke("passkeys.add", [{id:"device", label:"Device", password}]).result;
        reply(b, await query(b), credential);
        return (await adding).value;
    };
    await Promise.all([a.open(), b.open()]);
    await a.invoke("initialize", [{password}]).result;
    const first = await enroll(1);
    const expected = {expectedRegistration:first.registration, expectedRevision:first.revision};
    for (const [method, args] of [["passkeys.remove", ["device", {expectedRevision:1}]],
        ["passkeys.update", ["device", {label:"New"}, {...expected, identityId:crypto.randomUUID()}]]]) {
        assert.equal((await a.invoke(method, args).result).error.name, "TypeError");
    }

    // Perform reauthentication while the existing session allows another port to replace the registration.
    const authenticating = a.invoke("unlockWithPasskey", [{id:"device"}]).result;
    const pending = await query(a);
    const revision = b.revision();
    assert.equal((await b.invoke("passkeys.remove", ["device", expected]).result).type, "result");
    const second = await enroll(2);
    assert.equal(second.revision, first.revision);
    reply(a, pending, 1);
    assert.equal((await authenticating).error.code, "vault-passkey-conflict");
    assert.equal(a.revision(), revision);
    assert.equal((await a.invoke("passkeys.update", ["device", {label:"Old editor"}, expected]).result).error.code, "vault-passkey-conflict");
    assert.equal((await a.invoke("passkeys.remove", ["device", expected]).result).error.code, "vault-passkey-conflict");
    assert.deepEqual((await b.invoke("passkeys.list").result).value, [second]);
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
    installDatabases(database);
    const environment = createWorkerEnvironment(setGlobal);
    dispose.push(() => environment.close());
    const opened = Promise.withResolvers(), dialog = Promise.withResolvers();
    let prompts = 0;
    const a = fixtureVault({services:dialogServices({open() { prompts++; opened.resolve(); return dialog.promise; }})}, {pageUnlock:"/unlock.js"});
    const b = fixtureVault({});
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

test("obsolete activity messages and ordinary requests cannot renew the current session", async () => {
    const native = Date;
    let now = native.now();
    setGlobal("Date", class extends native { static now() { return now; } });
    const worker = host();
    const a = rawPort(worker), b = rawPort(worker);
    await Promise.all([a.open(), b.open()]);
    const {state:initial} = await a.invoke("initialize", [{password}]).result;
    now += 59 * 60_000;
    a.post({type:"activity", revision:initial.revision});
    await a.next(message => message.type === "closed");
    assert.equal((await b.invoke("ready").result).state.sessionExpiresAt, initial.sessionExpiresAt);
    now += 60_000;
    assert.equal((await b.invoke("ready").result).value, "locked");
});

test("late protected requests cannot use a replacement session or worker instance", async () => {
    const database = createIndexedDB();
    const worker = host(database);
    const a = rawPort(worker), b = rawPort(worker);
    await Promise.all([a.open(), b.open()]);
    const {state:original} = await a.invoke("initialize", [{password}]).result;
    const valid = [a.invoke("secrets.set", ["token", "first"]), b.invoke("keys.create", ["signing"])];
    assert.ok((await Promise.all(valid.map(call => call.result))).every(message =>
        message.type === "result" && message.state.revision === original.revision));
    const [before] = database.records("secrets");

    // Missing and malformed revisions fail before any protected dispatch.
    assert.equal((await a.invoke("keys.list", [], {revision:undefined}).result).error.name, "TypeError");
    for (const revision of [-1, null, String(original.revision), Number.MAX_SAFE_INTEGER + 1]) {
        assert.equal((await a.invoke("secrets.get", ["token"], {revision}).result).error.name, "TypeError");
    }
    await b.invoke("lock").result;
    const {state:current} = await b.invoke("unlock", [{password}]).result;
    const native = crypto;
    const invoked = [];
    setGlobal("crypto", {randomUUID:native.randomUUID.bind(native), getRandomValues:native.getRandomValues.bind(native),
        subtle:new Proxy(native.subtle, {get(target, key) {
        return (...args) => { invoked.push(key); return target[key](...args); };
    }})});

    for (const [method, args] of [["secrets.set", ["token", "stale"]], ["keys.sign", ["signing", Uint8Array.of(1)]],
        ["secrets.get", ["token"]], ["setSessionMinutes", [240]]]) {
        const response = await a.invoke(method, args, {revision:original.revision}).result;
        assert.equal(response.type, "failure");
        assert.equal(response.error.code, STALE_SESSION);
        assert.equal(Object.hasOwn(response, "value"), false);
        assert.equal(response.state.revision, current.revision);
    }
    assert.equal(database.records("metadata")[0].sessionMinutes, 60);
    assert.deepEqual(invoked, []);
    assert.deepEqual(database.records("secrets"), [before]);

    // Old-worker messages are discarded before they can execute or advance this connection's request IDs.
    const differentWorker = host(database);
    const previous = await rawPort(differentWorker).open();
    a.post({type:"request", instance:previous.instance, id:900, method:"secrets.remove", revision:current.revision, args:["token"]});
    assert.equal((await a.invoke("secrets.has", ["token"]).result).value, true);
    assert.equal(a.queued.some(message => message.id === 900), false);
    assert.deepEqual(database.records("secrets"), [before]);

    // Global lock is available even when a client has missed a session change.
    const receive = a.left.onmessage;
    a.left.onmessage = event => { if (event.data.type !== "event") receive(event); };
    setGlobal("crypto", native);
    await b.invoke("lock").result;
    await b.invoke("unlock", [{password}]).result;
    assert.equal(a.revision(), current.revision);
    assert.equal((await a.invoke("lock").result).state.status, "locked");
});

test("Vault proxy captures the handshake revision and the revision at call entry", async () => {
    const connections = [];
    setGlobal("location", {origin});
    setGlobal("SharedWorker", class SharedWorker extends EventTarget {
        constructor() {
            super();
            const {left, right} = controlledPorts();
            const instance = "worker-" + connections.length;
            const requests = [];
            connections.push({left, right, requests, instance});
            this.port = left;
            right.onmessage = ({data}) => {
                if (data.type === "hello") {
                    left.onmessage({data:{type:"welcome", version:VERSION, instance, state:unlocked}});
                    left.onmessage({data:{type:"event", instance, event:"vault:status-changed", state:{...unlocked, revision:3}}});
                }
                if (data.type === "request") {
                    requests.push(data);
                    right.postMessage({type:"result", id:data.id, instance, state:{...unlocked, revision:5}, value:true});
                }
            };
            dispose.push(() => { left.close(); right.close(); });
        }
    });
    const vault = fixtureVault({});
    const first = vault.keys.list();
    assert.equal(await first, true);
    const {left, requests, instance} = connections[0];
    assert.equal(requests[0].revision, unlocked.revision);
    const value = {get observed() {
        left.onmessage({data:{type:"event", instance, event:"vault:status-changed", state:{...unlocked, revision:6}}});
        return 42;
    }};
    await assert.rejects(vault.changePassword({get currentPassword() { return value.observed; }, newPassword:password}), /locked during access/i);
    assert.equal(requests[1].revision, 5);

    // Reentrant disconnection during argument capture may not send the work over a replacement port.
    const disconnecting = {get observed() { left.onmessageerror(); return 42; }};
    await assert.rejects(vault.changePassword({get currentPassword() { return disconnecting.observed; }, newPassword:password}), {message:DISCONNECTED});
    assert.equal(connections.length, 1);
    await vault.secrets.has("token");
    assert.deepEqual(connections[1].requests.map(({method}) => method), ["secrets.has"]);
});

test("remote authentication resumes a pending Secret read only in the resulting session", async () => {
    installDatabases();
    const environment = createWorkerEnvironment(setGlobal);
    dispose.push(() => environment.close());
    const dialogs = [];
    const a = fixtureVault({services:dialogServices({open() {
        return new Promise(resolve => dialogs.push(resolve));
    }})}, {pageUnlock:"/unlock.js"});
    const b = fixtureVault({});
    await a.initialize({password});
    await a.secrets.set("token", "value");
    await b.lock();

    const pending = a.secrets.get("token");
    await flush();
    assert.equal(dialogs.length, 1);
    await b.unlock({password});
    dialogs.shift()();
    assert.equal(await pending, "value");

    await b.lock();
    const replaced = assert.rejects(a.secrets.get("token"), /session changed/i);
    await flush();
    assert.equal(dialogs.length, 1);
    await b.unlock({password});
    await b.unlock({password});
    dialogs.shift()();
    await replaced;
    assert.equal(dialogs.length, 0);
});

test("Secret authentication resumes the captured owner scope and revalidates the registry", async () => {
    const {identities, first, second} = ownershipDatabases();
    const environment = createWorkerEnvironment(setGlobal);
    dispose.push(() => environment.close());
    const dialogs = [];
    const proxy = new Vault({services:dialogServices({open() { return new Promise(resolve => dialogs.push(resolve)); }})}, {pageUnlock:"/unlock.js"});
    const {manage} = identityRuntime(() => proxy);
    const vault = managedVaultFixture(proxy, manage);
    await vault.initialize({password});
    for (const owner of [first, second]) await manage(owner.id, identity => identity.secrets.set("token", owner.label));
    await vault.lock();
    let read = false;
    const accessor = Object.defineProperty({}, "identityId", {enumerable:true, get() { read = true; return first.id; }});
    for (const options of [accessor, {identityId:first.id, [Symbol()]:1}, Object.defineProperty({}, "interactive", {value:true}),
        {identityId:first.id, interactive:"yes"}, {identityId:first.id, ownerScope:first.id}]) {
        await assert.rejects(vault.secrets.get("token", options), TypeError);
    }
    assert.equal(read, false);
    assert.deepEqual(dialogs, []);
    await assert.rejects(vault.secrets.get("token", {identityId:first.id, interactive:false}), /locked/);
    const options = {identityId:first.id};
    const pending = vault.secrets.get("token", options);
    options.identityId = second.id;
    await flush();
    await vault.unlock({password});
    dialogs.shift()();
    assert.equal(await pending, first.label);

    await vault.lock();
    const orphaned = assert.rejects(vault.secrets.get("token", {identityId:first.id}), {code:"identity-not-found"});
    await flush();
    identities.deleteRecord("identities", first.id);
    await vault.unlock({password});
    dialogs.shift()();
    await orphaned;
});

test("an explicitly owned ML-DSA Key signs and verifies only in its selected scope", async t => {
    const {worker, first, second} = ownershipDatabases();
    const port = rawPort(worker);
    const call = (method, ...args) => port.invoke(method, args).result;
    await port.open();
    await call("initialize", {password});
    const selected = {identityId:first.id}, other = {identityId:second.id};
    const created = await call("keys.create", "signing", {...selected, algorithm:"ML-DSA-65"});
    if (created.error?.message.includes("does not support")) return t.skip(created.error.message);
    assert.equal(created.value.identityId, first.id);
    assert.equal((await call("keys.create", "signing", {...other, algorithm:"ML-DSA-65"})).value.identityId, second.id);
    const message = Uint8Array.of(1, 2, 3);
    const {value:signature} = await call("keys.sign", "signing", message, selected);
    assert.ok(signature instanceof ArrayBuffer);
    assert.equal((await call("keys.verify", "signing", message, signature, selected)).value, true);
    assert.equal((await call("keys.verify", "signing", message, signature, other)).value, false);
    assert.equal((await call("keys.sign", "signing", message)).type, "failure");
});

test("a disconnected port discards late encryption and signing while other clients keep their requests and session", async () => {
    const database = createIndexedDB();
    installDatabases(database);
    const messages = [];
    const environment = createWorkerEnvironment(setGlobal, (source, message) => messages.push({source, message}));
    dispose.push(() => environment.close());
    const a = fixtureVault({}), b = fixtureVault({});
    await a.initialize({password});
    await b.keys.create("signing");
    await b.secrets.set("token", "protected value");
    const expires = b.sessionExpiresAt;
    const encryption = Promise.withResolvers(), signing = Promise.withResolvers(), reading = Promise.withResolvers();
    const survivingWrite = Promise.withResolvers(), proceed = Promise.withResolvers();
    const native = crypto;
    setGlobal("crypto", {
        randomUUID:native.randomUUID.bind(native), getRandomValues:native.getRandomValues.bind(native),
        subtle:new Proxy(native.subtle, {get(target, method) {
            if (method === "encrypt") return async (params, key, data) => {
                const result = await target.encrypt(params, key, data);
                if (new TextDecoder().decode(params.additionalData).startsWith('xshell-vault:v2:["secret",4,"value",')) {
                    const value = new TextDecoder().decode(data);
                    (value.includes("discard") ? encryption : survivingWrite).resolve(data);
                    await proceed.promise;
                }
                return result;
            };
            if (method === "decrypt") return async (params, key, data) => {
                const result = await target.decrypt(params, key, data);
                if (new TextDecoder().decode(params.additionalData).startsWith('xshell-vault:v2:["secret",4,"value",')) {
                    reading.resolve(new Uint8Array(result));
                    await proceed.promise;
                }
                return result;
            };
            if (method === "sign") return async (params, key, data) => {
                const result = await target.sign(params, key, data);
                signing.resolve(data);
                await proceed.promise;
                return result;
            };
            return target[method].bind(target);
        }})
    });
    messages.length = 0;
    const write = assert.rejects(a.secrets.set("abandoned", "discard this plaintext"), {message:DISCONNECTED});
    const sign = assert.rejects(a.keys.sign("signing", Uint8Array.of(9)), {message:DISCONNECTED});
    const read = assert.rejects(a.secrets.get("token"), {message:DISCONNECTED});
    const survivor = b.secrets.set("survivor", "still active");
    const buffers = await Promise.all([encryption.promise, signing.promise, reading.promise]);
    await survivingWrite.promise;

    // Release native work only after the initiating port disconnects with the other client still active.
    const old = environment.connections[0];
    const requestIds = messages.filter(({source, message}) => source === old.left && message.type === "request").map(({message}) => message.id);
    old.left.onmessageerror();
    await Promise.all([write, sign, read]);
    proceed.resolve();
    await survivor;
    assert.equal(await b.secrets.get("survivor"), "still active");
    assert.ok(buffers.every(buffer => buffer.every(byte => byte === 0)));
    assert.equal(b.status, "unlocked");
    assert.equal(b.sessionExpiresAt, expires);
    assert.deepEqual(database.records("secrets").map(record => record.name).sort(), ["survivor", "token"]);
    assert.equal(messages.some(({source, message}) =>
        source === old.right && message.type === "result" && requestIds.includes(message.id)), false);
    assert.equal(messages.filter(({source, message}) =>
        source === environment.connections[1].right && message.event === "vault:changed").length, 1);
    assert.equal(await a.ready(), "unlocked");
    assert.equal(await a.secrets.has("abandoned"), false);
    assert.deepEqual(messages.filter(({source, message}) =>
        source === environment.connections[2].left && message.type === "request").map(({message}) => message.method), ["ready", "secrets.has"]);
});

for (const stage of ["abortable", "timeout", "committed"]) {
    test(`client loss at the ${stage} boundary preserves transaction ownership and committed notifications`, async () => {
        const database = createIndexedDB();
        const worker = host(database);
        const a = rawPort(worker), b = rawPort(worker);
        await Promise.all([a.open(), b.open()]);
        await a.invoke("initialize", [{password}]).result;
        const closed = Promise.withResolvers(), canCommit = Promise.withResolvers();
        a.left.addEventListener("close", closed.resolve, {once:true});
        const loseConnection = () => a.right.dispatchEvent(new Event("close"));
        const committed = stage === "committed";
        if (committed) database.onNextCommit("secrets", loseConnection);
        else database.beforeNextCommit("secrets", canCommit.resolve);

        let expire;
        if (stage === "timeout") {
            const native = setTimeout;
            setGlobal("setTimeout", (callback, delay) => {
                if (delay !== REQUEST_TIMEOUT) return native(callback, delay);
                expire = callback;
                return {unref() {}};
            });
        }
        a.invoke("secrets.set", ["target", "value"]);
        if (!committed) {
            const complete = await canCommit.promise;
            if (stage === "timeout") expire();
            else loseConnection();
            // The final write request already succeeded. Only the signal can abort the held transaction.
            complete();
        }
        await closed.promise;
        await flush();
        assert.deepEqual(database.records("secrets").map(record => record.name), committed ? ["target"] : []);
        assert.equal(b.queued.filter(({event}) => event === "vault:changed").length, committed ? 1 : 0);
        assert.equal((await b.invoke("ready").result).value, "unlocked");
        assert.equal((await b.invoke("secrets.set", ["other", 2]).result).type, "result");
    });
}

test("ordered settings events synchronize an unchanged session and stale snapshots cannot undo them", async () => {
    const database = createIndexedDB();
    installDatabases(database);
    const environment = createWorkerEnvironment(setGlobal);
    dispose.push(() => environment.close());
    const events = [];
    const a = fixtureVault({bus:{emit(event, detail) { events.push([event, detail, a.sessionMinutes]); }}});
    const b = fixtureVault({});
    await a.initialize({password});
    const expires = a.sessionExpiresAt;
    await a.secrets.set("token", "ready");
    const aPort = environment.connections[0];
    const received = [];
    const receive = aPort.left.onmessage;
    let staleResultState;
    aPort.left.onmessage = event => {
        received.push(event.data);
        if (staleResultState && event.data.type === "result") {
            receive({data:{...event.data, state:staleResultState}});
            staleResultState = null;
        } else receive(event);
    };
    assert.equal(await a.secrets.has("token"), true);
    const previous = received.find(({type}) => type === "result");
    const startingStatusCount = events.filter(([event]) => event === "vault:status-changed").length;
    const queuedRead = Promise.withResolvers();
    const bPort = environment.connections[1].left;
    const post = bPort.postMessage.bind(bPort);
    bPort.postMessage = (message, transfers) => {
        if (message.method === "secrets.get") queuedRead.resolve(() => post(message, transfers));
        else post(message, transfers);
    };
    const read = b.secrets.get("token");
    const releaseRead = await queuedRead.promise;
    await a.setSessionMinutes(0);
    releaseRead();
    assert.equal(await read, "ready");
    assert.equal(a.sessionMinutes, 0);
    assert.equal(b.sessionMinutes, 0);
    assert.deepEqual(events.filter(([event]) => event === SETTINGS_EVENT), [[SETTINGS_EVENT, {sessionMinutes:0}, 0]]);
    const committed = received.find(({event}) => event === SETTINGS_EVENT);
    assert.deepEqual(committed.state, {...previous.state, sessionMinutes:0});
    assert.equal(a.sessionExpiresAt, expires);
    assert.equal(events.filter(([event]) => event === "vault:status-changed").length, startingStatusCount);

    // Probe a pending request with an older same-revision result and replay a previous lifecycle snapshot.
    staleResultState = previous.state;
    assert.equal(await a.secrets.has("token"), true);
    assert.equal(staleResultState, null);
    assert.equal(a.sessionMinutes, 0);
    const latest = received.at(-1);
    aPort.left.onmessage({data:{...latest, type:"event", event:"vault:status-changed", state:{...latest.state, sessionMinutes:60}}});
    aPort.left.onmessage({data:{...committed, detail:{sessionMinutes:60}, state:{...committed.state, sessionMinutes:60, revision:committed.state.revision - 1}}});
    aPort.left.onmessage({data:{...committed, detail:{sessionMinutes:60}, state:{...committed.state, sessionMinutes:60, status:"locked", sessionExpiresAt:null}}});
    aPort.left.onmessage({data:committed});
    assert.equal(a.sessionMinutes, 0);
    assert.equal(a.status, "unlocked");
    assert.equal(events.filter(([event]) => event === SETTINGS_EVENT).length, 1);
    await a.setSessionMinutes(0);
    assert.equal(events.filter(([event]) => event === SETTINGS_EVENT).length, 1);
    aPort.left.onmessageerror();
    assert.equal(a.sessionMinutes, 0);
    await b.lock();
    await b.unlock({password});
    await b.setSessionMinutes(120);
    assert.equal(await a.ready(), "unlocked");
    assert.equal(a.sessionMinutes, 120);
    assert.equal(a.sessionExpiresAt, null);
    assert.equal(b.sessionExpiresAt, null);
});

for (const committed of [false, true]) {
    test(`a disconnect ${committed ? "after" : "before"} a duration commit synchronizes only persisted values`, async () => {
        const database = createIndexedDB();
        const worker = host(database);
        const a = rawPort(worker), b = rawPort(worker);
        await Promise.all([a.open(), b.open()]);
        assert.equal((await a.invoke("setSessionMinutes", [240]).result).error.message, "Vault is locked.");
        const {state:before} = await a.invoke("initialize", [{password}]).result;
        assert.equal((await a.invoke("setSessionMinutes", [240], {revision:undefined}).result).error.name, "TypeError");
        const closed = Promise.withResolvers(), canCommit = Promise.withResolvers();
        a.left.addEventListener("close", closed.resolve, {once:true});
        const loseConnection = () => a.right.dispatchEvent(new Event("close"));
        if (committed) database.onNextCommit("metadata", loseConnection);
        else database.beforeNextCommit("metadata", canCommit.resolve);
        a.invoke("setSessionMinutes", [240]);
        if (!committed) {
            const complete = await canCommit.promise;
            loseConnection();
            complete();
        }
        await closed.promise;
        // The surviving client can continue using the same session and observe the committed value.
        const {state} = await b.invoke("ready").result;
        const minutes = committed ? 240 : 60;
        assert.deepEqual(state, {...before, sessionMinutes:minutes});
        assert.equal(database.records("metadata")[0].sessionMinutes, minutes);
        assert.equal(b.queued.filter(({event}) => event === SETTINGS_EVENT).length, committed ? 1 : 0);
        const restarted = rawPort(host(database));
        assert.deepEqual((await restarted.open()).state, {...locked, sessionMinutes:minutes, revision:0});
    });
}

test("conditional named operations reject stale revisions and replacement records across worker ports", async () => {
    const {worker, first, second} = ownershipDatabases();
    const a = rawPort(worker), b = rawPort(worker);
    await a.open();
    await b.open();
    const call = (port, method, ...args) => port.invoke(method, args).result;
    await call(a, "initialize", {password});
    await b.next(message => message.type === "event" && message.state?.status === "unlocked");
    const scope = {identityId:first.id}, other = {identityId:second.id};

    // Both creates start with the same absent name; only one may commit, and unrelated scopes still succeed.
    const writes = await Promise.all([call(a, "secrets.set", "shared", "A", {...scope, createOnly:true}),
        call(b, "secrets.set", "shared", "B", {...scope, createOnly:true})]);
    assert.deepEqual(writes.map(item => item.type).sort(), ["failure", "result"]);
    assert.equal((await call(a, "secrets.set", "shared", "unrelated", {...other, createOnly:true})).type, "result");
    const value = await call(a, "secrets.get", "shared", {...scope, interactive:false});
    assert.equal(value.value, writes[0].type === "result" ? "A" : "B");
    assert.equal((await call(a, "secrets.get", "shared", {...other, interactive:false})).value, "unrelated");
    assert.equal((await call(a, "secrets.set", "shared", "unsafe", {...scope, expectedRevision:1})).error.name, "TypeError");
    assert.equal((await call(a, "secrets.set", "shared", "unsafe", {...scope, createOnly:true, expectedRevision:1, expectedId:first.id})).error.name, "TypeError");

    const createKey = (port, name) => call(port, "keys.create", name, scope);
    const importCertificate = (port, name) => call(port, "certificates.import", name, Uint8Array.of(48, 1),
        {...scope, type:"public", format:"der", fileName:"fixture.der"});
    for (const [collection, create, update] of [
        ["secrets", (port, name) => call(port, "secrets.set", name, null, {...scope, createOnly:true}),
            (port, name, options) => call(port, "secrets.set", name, null, {...options, label:"edited"})],
        ["keys", createKey, (port, name, options) => call(port, "keys.update", name, {label:"edited"}, options)],
        ["certificates", importCertificate, (port, name, options) => call(port, "certificates.update", name, {label:"edited"}, options)]
    ]) {
        const name = "target";
        assert.equal((await create(a, name)).type, "result");
        const {id, revision} = (await call(a, collection + ".getInfo", name, scope)).value;
        const expected = {...scope, expectedId:id, expectedRevision:revision};
        assert.equal((await update(b, name, expected)).type, "result");
        assert.equal((await call(a, collection + ".remove", name, expected)).error.code, "vault-resource-conflict");
        assert.equal((await update(a, name, expected)).error.code, "vault-resource-conflict");
        const current = {...expected, expectedRevision:revision + 1};
        assert.equal((await call(b, collection + ".remove", name, current)).type, "result");
        assert.equal((await create(b, name)).type, "result");
        assert.equal((await call(a, collection + ".remove", name, expected)).error.code, "vault-resource-conflict");
        if (collection === "secrets") {
            assert.equal((await call(a, "secrets.get", name, {...expected, interactive:false})).error.code, "vault-resource-conflict");
        }
        assert.notEqual((await call(a, collection + ".getInfo", name, scope)).value.id, id);
    }
    await call(b, "lock");
    await a.next(message => message.type === "event" && message.state?.status === "locked");
    assert.equal((await call(a, REMOVE_INDEPENDENT_IDENTITY, first.id, {expectedRevision:first.revision})).error.code, "identity-removal-locked");
});

test("Vault invalidates captured session and generation signals before related Bus notifications", async () => {
    setGlobal("indexedDB", withIdentityDatabase(createIndexedDB()).indexedDB);
    const environment = createWorkerEnvironment(setGlobal);
    dispose.push(() => environment.close());
    let selected;
    const vault = new Vault({bus:{emit(type) {
        if (type === "vault:status-changed" && vault.status === "locked" && selected) assert.equal(selected.aborted, true);
    }}});
    await vault.ready();
    await vault.initialize({password});
    const generation = vault.generationSignal;
    selected = vault.sessionSignal;
    await vault.lock();
    assert.equal(selected.aborted, true);
    assert.equal(generation.aborted, false);
    await vault.unlock({password});
    assert.notEqual(vault.sessionSignal, selected);
    const replacement = vault.sessionSignal;
    vault.dispose();
    assert.equal(replacement.aborted, true);
    assert.equal(generation.aborted, true);
});
