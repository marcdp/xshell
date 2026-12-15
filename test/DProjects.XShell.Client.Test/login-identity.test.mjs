import assert from "node:assert/strict";
import test from "node:test";
import LoginIdentityProvider from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-login/providers/identity-login.js";
import normalizeRealm from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/vault/connections/realm.js";
import JsonValidator from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/json-validator.js";

const origin = "https://server.example.test";
const options = {endpoint:origin + "/api/login", meEndpoint:origin + "/api/me", resource:origin + "/api"};
const access = {value:"fixture-access", expiresAt:"2026-12-15T12:15:00Z"};
const refresh = {value:"fixture-refresh", expiresAt:"2026-12-22T12:00:00Z"};
const original = {issuer:" https://Issuer.example ", subject:" Account-123 ", claims:[], expiresAt:null};
const signal = () => new AbortController().signal;
const secretName = connection => connection.description.slice("Login credential details: ".length);
const success = tokens => ({providerId:"Local", response:{status:"success", tokens, data:{confidential:"never project"}}});

function providerFixture(t) {
    // Keep service inputs and the Me response under control without involving the Page.
    const state = {authentication:success({access, refresh}), account:original, calls:[], fetches:[], vaultSession:new AbortController()};
    t.mock.method(globalThis, "fetch", async (url, request) => {
        state.fetches.push({url, request});
        return Response.json(state.account);
    });
    const services = {resolve(name) {
        if (name === "config") return {xshell:{assets:{path:"/_assets/xshell/1.0.0.dev"}}};
        if (name === "vault") return {sessionSignal:state.vaultSession.signal};
        if (name === "loader") return {async load(reference) {
            assert.equal(reference, "esm:/_assets/xshell/1.0.0.dev/services/vault/connections/realm.js");
            return normalizeRealm;
        }};
        assert.equal(name, "login");
        return {async authenticate(args) {
            state.calls.push(args);
            return state.authenticate ? state.authenticate(args) : state.authentication;
        }};
    }};
    return {state, calls:state.calls, fetches:state.fetches, services, provider:new LoginIdentityProvider(services, options)};
}

function managedIdentity(metadata) {
    // Model the existing scoped writes and their UUID and revision preconditions.
    const secrets = new Map(), connections = new Map(), operations = [];
    let info = {...metadata, revision:1};
    const expect = (record, {signal, interactive, ...condition}) => {
        assert.ok(signal instanceof AbortSignal && !signal.aborted);
        assert.equal(interactive, false);
        assert.deepEqual(condition, {expectedId:record.id, expectedRevision:record.revision});
    };
    const identity = {
        async getInfo() { return {...info}; },
        async update(fields, condition) {
            assert.deepEqual(condition, {expectedRevision:info.revision});
            operations.push("update-info");
            info = {...info, ...fields, revision:info.revision + 1};
        },
        secrets:{
            async set(name, value, settings) {
                assert.equal(settings.createOnly, true);
                assert.ok(!secrets.has(name));
                operations.push("write-secret");
                secrets.set(name, {id:crypto.randomUUID(), revision:1, value});
            },
            async getInfo(name) {
                const item = secrets.get(name);
                return item && {id:item.id, revision:item.revision};
            },
            async remove(name, condition) {
                expect(secrets.get(name), condition);
                operations.push("remove-secret");
                secrets.delete(name);
            }
        },
        connections:{
            async create(name, fields) {
                assert.ok(!connections.has(name));
                operations.push("create-connection");
                connections.set(name, {id:crypto.randomUUID(), revision:1, ...fields});
            },
            async getInfo(name) {
                const record = connections.get(name);
                if (!record) return;
                const {authInfo, ...snapshot} = record;
                return snapshot;
            },
            async update(name, fields, condition) {
                const connection = connections.get(name);
                expect(connection, condition);
                assert.ok(secrets.has(secretName(fields)), "Credential details must exist before switching the Connection");
                operations.push("update-connection");
                connections.set(name, {...connection, ...fields, revision:connection.revision + 1});
            }
        }
    };
    return {identity, secrets, connections, operations};
}

test("Login Identity Provider validates its options and all destinations before authentication", async t => {
    const {services, calls, fetches} = providerFixture(t);
    const schema = LoginIdentityProvider.optionsSchema, validator = new JsonValidator();
    assert.equal(validator.validate(options, schema).valid, true);
    assert.equal(validator.validate({...options, renewal:true}, schema).valid, false);
    for (const invalid of [{endpoint:"http://server.example.test"}, {meEndpoint:origin + "/api/me#fragment"},
        {meEndpoint:"https://another.example.test/me"}, {resource:"https://another.example.test/api"},
        {resource:origin + "/x/%2e%2e"}]) {
        assert.throws(() => new LoginIdentityProvider(services, {...options, ...invalid}), TypeError);
    }
    const invalidRealm = new LoginIdentityProvider(services, {...options, resource:origin + "/api;unsafe"});
    await assert.rejects(invalidRealm.create({signal:signal()}), /ambiguous/u);
    assert.deepEqual(calls, []);
    assert.deepEqual(fetches, []);
});

test("creation associates exact account identifiers and provisions only the required scoped resources", async t => {
    const {provider, state, calls, fetches} = providerFixture(t);
    state.account = {...original, claims:[{type:"name", value:"Demo Account"}, {type:"email", value:"hello@example.test"},
        {type:"name", value:access.value}, {type:"scope", value:"never project"}, {type:"name", value:"hidden\u202e"}]};
    for (const tokens of [{access}, {access, refresh}]) {
        state.authentication = success(tokens);
        const outer = signal();
        const draft = await provider.create({signal:outer});
        assert.deepEqual(calls.at(-1), {endpoint:options.endpoint, label:"Create Identity", signal:outer});
        assert.equal(fetches.at(-1).url, options.meEndpoint);
        assert.equal(fetches.at(-1).request.headers.Authorization, "Bearer " + access.value);
        assert.match(draft.metadata.name, /^login-[a-f0-9-]+$/u);
        assert.deepEqual({...draft.metadata, name:undefined}, {name:undefined, issuer:original.issuer, subject:original.subject,
            claims:state.account.claims.slice(0, 2), label:"Demo Account"});
        const managed = managedIdentity(draft.metadata);
        await draft.provision(managed.identity, {signal:signal()});
        const connection = managed.connections.get("login-bearer");
        assert.equal(connection.authType, "httpBearer");
        assert.equal(connection.realm, options.resource + "/");
        assert.deepEqual(connection.authInfo, {token:access.value});
        const details = managed.secrets.get(secretName(connection)).value;
        assert.deepEqual(details, {accessExpiresAt:access.expiresAt, ...(tokens.refresh && {refresh})});
        assert.doesNotMatch(JSON.stringify(details), /fixture-access/u);
        assert.deepEqual(managed.operations, ["write-secret", "create-connection"]);
    }
});

test("creation handles cancellation and refuses credential-free or unidentified accounts", async t => {
    const {provider, state, fetches, calls} = providerFixture(t);
    state.authentication = undefined;
    assert.equal(await provider.create({signal:signal()}), undefined);
    state.authentication = success(undefined);
    await assert.rejects(provider.create({signal:signal()}), /did not issue an access credential/u);
    assert.deepEqual(fetches, []);
    state.authentication = success({access});
    for (const invalid of [{issuer:null}, {subject:" "}, {subject:access.value}]) {
        state.account = {...original, ...invalid};
        await assert.rejects(provider.create({signal:signal()}), /stable issuer and subject/u);
    }
    const caller = new AbortController();
    const count = calls.length;
    caller.abort();
    await assert.rejects(provider.create({signal:caller.signal}), {name:"AbortError"});
    assert.equal(calls.length, count);
});

test("management verifies the original account before replacing the one Connection", async t => {
    const {provider, state} = providerFixture(t);
    const draft = await provider.create({signal:signal()});
    const {identity, secrets, connections, operations} = managedIdentity(draft.metadata);
    await draft.provision(identity, {signal:signal()});
    await identity.secrets.set("unrelated", {keep:true}, {createOnly:true});
    const connection = connections.get("login-bearer");
    operations.length = 0;
    for (const invalid of [{issuer:original.issuer.toUpperCase()}, {subject:original.subject.trim()}]) {
        state.account = {...original, ...invalid};
        await assert.rejects(provider.manage(identity, {signal:signal()}), /original account/u);
        assert.strictEqual(connections.get("login-bearer"), connection);
        assert.equal(secrets.get(secretName(connection)).value.refresh, refresh);
        assert.deepEqual(operations, []);
    }
    state.account = {...original, claims:[{type:"name", value:"Updated Account"}]};
    const replacement = {value:"fixture-renewed-access", expiresAt:"2026-12-16T12:15:00Z"};
    state.authentication = success({access:replacement});
    assert.equal(await provider.manage(identity, {signal:signal()}), true);
    const updated = connections.get("login-bearer");
    assert.equal(connections.size, 1);
    assert.equal(updated.id, connection.id);
    assert.deepEqual(updated.authInfo, {token:replacement.value});
    assert.deepEqual(secrets.get(secretName(updated)).value, {accessExpiresAt:replacement.expiresAt});
    assert.equal(secrets.has(secretName(connection)), false);
    assert.deepEqual(secrets.get("unrelated").value, {keep:true});
    assert.equal((await identity.getInfo()).label, "Updated Account");
    assert.deepEqual(operations, ["write-secret", "update-connection", "remove-secret", "update-info"]);
});

test("management stops on cancellation and obsolete records, and leaves committed credentials intact on failed replacement", async t => {
    const {provider, state} = providerFixture(t);
    const draft = await provider.create({signal:signal()});
    const {identity, connections, secrets, operations} = managedIdentity(draft.metadata);
    await draft.provision(identity, {signal:signal()});
    operations.length = 0;
    const connection = connections.get("login-bearer");
    const caller = new AbortController();
    state.authenticate = () => { caller.abort(); return state.authentication; };
    await assert.rejects(provider.manage(identity, {signal:caller.signal}), {name:"AbortError"});
    assert.deepEqual(operations, []);
    state.authenticate = () => {
        connections.set("login-bearer", {...connection, revision:connection.revision + 1});
        return state.authentication;
    };
    await assert.rejects(provider.manage(identity, {signal:signal()}), /Connection changed during authentication/u);
    assert.deepEqual(operations, []);
    state.authenticate = () => {
        const details = secrets.get(secretName(connection));
        details.revision++;
        return state.authentication;
    };
    await assert.rejects(provider.manage(identity, {signal:signal()}), /credential details changed during authentication/u);
    assert.deepEqual(operations, []);
    state.authenticate = undefined;
    identity.connections.update = async () => { throw new Error("Write failed"); };
    await assert.rejects(provider.manage(identity, {signal:signal()}), /Write failed/u);
    assert.equal(connections.get("login-bearer").description, connection.description);
    assert.ok(secrets.has(secretName(connection)));
    assert.deepEqual(operations, ["write-secret"]);
    state.authenticate = () => { state.vaultSession.abort(); return state.authentication; };
    await assert.rejects(provider.manage(identity, {signal:signal()}), {name:"AbortError"});
    assert.deepEqual(operations, ["write-secret"]);
});
