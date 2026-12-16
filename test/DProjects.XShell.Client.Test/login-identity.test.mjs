import assert from "node:assert/strict";
import test from "node:test";
import LoginIdentityProvider from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-login/providers/identity-login.js";
import normalizeRealm from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/vault/connections/realm.js";
import JsonValidator from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/json-validator.js";

const origin = "https://server.example.test";
const options = {endpoint:origin + "/api/login", meEndpoint:origin + "/api/me", resource:origin + "/api"};
const access = {value:"fixture-access", expiresAt:"2026-12-15T12:15:00Z"};
const refresh = {value:"fixture-refresh", expiresAt:"2026-12-22T12:00:00Z"};
const savedRefresh = {...refresh, endpoint:origin + "/api/login/refresh"};
const original = {issuer:" https://Issuer.example ", subject:" Account-123 ", claims:[], expiresAt:null};
const providerId = "local-login";
const signal = () => new AbortController().signal;
const success = tokens => ({providerId:"Local", response:{status:"success", tokens, data:{confidential:"never project"}}});

function providerFixture(t) {
    // Control dialog acknowledgment and the Me response independently.
    const state = {authentication:success({access, refresh}), account:original, calls:[], fetches:[], vaultSession:new AbortController()};
    t.mock.method(globalThis, "fetch", async (url, request) => {
        state.fetches.push({url, request});
        return Response.json(state.account, {status:state.meStatus ?? 200});
    });
    const services = {resolve(name) {
        if (name === "config") return {xshell:{assets:{path:"/_assets/xshell/1.0.0.dev"}}};
        if (name === "vault") return {sessionSignal:state.vaultSession.signal};
        if (name === "loader") return {async load(reference) {
            assert.equal(reference, "esm:/_assets/xshell/1.0.0.dev/services/vault/connections/realm.js");
            return normalizeRealm;
        }};
        assert.equal(name, "navigation");
        return {async navigate(args) {
            state.calls.push(args);
            if (state.navigate) return state.navigate(args);
            const result = state.authenticate ? state.authenticate(args) : state.authentication;
            if (!result) return;
            const delivery = new AbortController();
            const accepted = args.context.onAuthenticated(result, {signal:delivery.signal});
            delivery.abort();
            return accepted || undefined;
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
        if (condition.expectedId !== record?.id || condition.expectedRevision !== record?.revision) {
            throw new Error("Connection changed during authentication.");
        }
    };
    const identity = {
        async getInfo() { return {...info}; },
        async update(fields, condition) {
            assert.deepEqual(condition, {expectedRevision:info.revision});
            operations.push("update-info");
            info = {...info, ...fields, revision:info.revision + 1};
        },
        secrets:{
            async set() { assert.fail("Login provisioning must not write Secrets"); },
            async getInfo() { assert.fail("Login management must not resolve Secrets"); },
            async remove() { assert.fail("Login management must not remove Secrets"); }
        },
        connections:{
            async create(name, {signal, ...fields}) {
                assert.ok(signal instanceof AbortSignal && !signal.aborted);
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
    await assert.rejects(invalidRealm.create({providerId, signal:signal()}), /ambiguous/u);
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
        const draft = await provider.create({providerId, signal:outer});
        const {context, ...invocation} = calls.at(-1);
        assert.deepEqual(invocation, {href:"page:x-login:/pages/login.js", params:{provider:providerId}, open:"dialog"});
        assert.deepEqual({...context, onAuthenticated:typeof context.onAuthenticated},
            {providerId, signal:outer, onAuthenticated:"function"});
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
        assert.deepEqual(connection.authInfo, {token:access.value, expiresAt:access.expiresAt, ...(tokens.refresh && {refresh:savedRefresh})});
        assert.equal(connection.description, undefined);
        assert.deepEqual(managed.operations, ["create-connection"]);
    }
});

test("creation handles cancellation and refuses credential-free or unidentified accounts", async t => {
    const {provider, state, fetches, calls} = providerFixture(t);
    state.authentication = undefined;
    assert.equal(await provider.create({providerId, signal:signal()}), undefined);
    state.authentication = success(undefined);
    await assert.rejects(provider.create({providerId, signal:signal()}), /did not issue an access credential/u);
    assert.deepEqual(fetches, []);
    state.authentication = success({access});
    state.meStatus = 403;
    await assert.rejects(provider.create({providerId, signal:signal()}), /did not return valid authenticated account information/u);
    state.meStatus = 200;
    for (const invalid of [{issuer:null}, {subject:" "}, {subject:access.value}]) {
        state.account = {...original, ...invalid};
        await assert.rejects(provider.create({providerId, signal:signal()}), /stable issuer and subject/u);
    }
    const caller = new AbortController();
    const count = calls.length;
    caller.abort();
    await assert.rejects(provider.create({providerId, signal:caller.signal}), {name:"AbortError"});
    assert.equal(calls.length, count);
});

test("overlapping dialogs accept one private result each and only use an acknowledged result", async t => {
    const {provider, state, fetches} = providerFixture(t);
    state.navigate = ({context, params}) => {
        // Model the acknowledgment arriving after Page disposal.
        const delivery = new AbortController(), closed = Promise.withResolvers();
        pending.set(params.provider, {closed, delivery, accept:result => context.onAuthenticated(result, {signal:delivery.signal})});
        if (pending.size === 2) opened.resolve();
        return closed.promise;
    };
    const pending = new Map(), opened = Promise.withResolvers(), caller = new AbortController();
    const first = provider.create({providerId, signal:caller.signal});
    const cancelled = assert.rejects(first, {name:"AbortError"});
    const second = provider.create({providerId:"alternate", signal:signal()});
    await opened.promise;
    const local = pending.get(providerId), alternate = pending.get("alternate");
    const otherAccess = {...access, value:"other-access"};
    assert.equal(local.accept(success({access})), true);
    assert.equal(alternate.accept(success({access:otherAccess})), true);
    assert.equal(alternate.accept(success({access})), false);
    assert.deepEqual(fetches, []);
    caller.abort();
    assert.equal(local.accept(success({access})), false);
    alternate.delivery.abort();
    alternate.closed.resolve(true);
    local.closed.resolve(true);
    assert.ok(await second);
    await cancelled;
    assert.deepEqual(fetches.map(({request}) => request.headers.Authorization), ["Bearer " + otherAccess.value]);
    assert.equal(alternate.accept(success({access})), false);
});

test("dismissal and Navigation failure discard credentials and sanitize diagnostics", async t => {
    const {provider, state, fetches} = providerFixture(t);
    const closedWith = state => async ({context}) => {
        const delivery = new AbortController();
        if (state === "aborted") delivery.abort();
        if (state !== "empty") {
            assert.equal(context.onAuthenticated(success({access}), {signal:delivery.signal}), state !== "aborted");
        }
        delivery.abort();
        if (state === "failed") throw new Error(access.value);
        if (state !== "dismissed") return true;
    };
    state.navigate = closedWith("dismissed");
    assert.equal(await provider.create({providerId, signal:signal()}), undefined);
    for (const mode of ["empty", "aborted", "failed"]) {
        state.navigate = closedWith(mode);
        await assert.rejects(provider.create({providerId, signal:signal()}),
            error => error.message === "The sign-in workflow could not be completed." && error.cause === undefined);
    }
    assert.deepEqual(fetches, []);
});

test("management verifies the original account before replacing the one Connection", async t => {
    const {provider, state} = providerFixture(t);
    const draft = await provider.create({providerId, signal:signal()});
    const {identity, secrets, connections, operations} = managedIdentity(draft.metadata);
    await draft.provision(identity, {signal:signal()});
    secrets.set("unrelated", {keep:true});
    const connection = connections.get("login-bearer");
    operations.length = 0;
    for (const invalid of [{issuer:original.issuer.toUpperCase()}, {subject:original.subject.trim()}]) {
        state.account = {...original, ...invalid};
        await assert.rejects(provider.manage(identity, {providerId, signal:signal()}), /original account/u);
        assert.strictEqual(connections.get("login-bearer"), connection);
        assert.deepEqual(connection.authInfo, {token:access.value, expiresAt:access.expiresAt, refresh:savedRefresh});
        assert.deepEqual(operations, []);
    }
    state.account = {...original, claims:[{type:"name", value:"Updated Account"}]};
    const replacement = {value:"fixture-renewed-access", expiresAt:"2026-12-16T12:15:00Z"};
    state.authentication = success({access:replacement});
    assert.equal(await provider.manage(identity, {providerId, signal:signal()}), true);
    const updated = connections.get("login-bearer");
    assert.equal(connections.size, 1);
    assert.equal(updated.id, connection.id);
    assert.deepEqual(updated.authInfo, {token:replacement.value, expiresAt:replacement.expiresAt});
    assert.deepEqual(secrets.get("unrelated"), {keep:true});
    assert.equal((await identity.getInfo()).label, "Updated Account");
    assert.deepEqual(operations, ["update-connection", "update-info"]);
});

test("management stops on cancellation and obsolete records, and leaves committed credentials intact on failed replacement", async t => {
    const {provider, state} = providerFixture(t);
    const draft = await provider.create({providerId, signal:signal()});
    const {identity, connections, operations} = managedIdentity(draft.metadata);
    await draft.provision(identity, {signal:signal()});
    operations.length = 0;
    const connection = connections.get("login-bearer");
    const caller = new AbortController();
    state.authenticate = () => { caller.abort(); return state.authentication; };
    await assert.rejects(provider.manage(identity, {providerId, signal:caller.signal}), {name:"AbortError"});
    assert.deepEqual(operations, []);
    state.authenticate = () => {
        connections.set("login-bearer", {...connection, revision:connection.revision + 1});
        return state.authentication;
    };
    await assert.rejects(provider.manage(identity, {providerId, signal:signal()}), /Connection changed during authentication/u);
    assert.deepEqual(operations, []);
    const getInfo = identity.getInfo;
    state.authenticate = () => {
        identity.getInfo = async () => ({...await getInfo(), revision:2});
        return state.authentication;
    };
    await assert.rejects(provider.manage(identity, {providerId, signal:signal()}), /Identity changed during authentication/u);
    assert.deepEqual(operations, []);
    identity.getInfo = getInfo;
    state.authenticate = undefined;
    identity.connections.update = async () => { throw new Error("Write failed"); };
    await assert.rejects(provider.manage(identity, {providerId, signal:signal()}), /Write failed/u);
    assert.deepEqual(connections.get("login-bearer").authInfo, connection.authInfo);
    assert.deepEqual(operations, []);
    state.authenticate = () => { state.vaultSession.abort(); return state.authentication; };
    await assert.rejects(provider.manage(identity, {providerId, signal:signal()}), {name:"AbortError"});
    assert.deepEqual(operations, []);
});

test("committed credentials remain successful when informational metadata cannot be updated", async t => {
    const {provider, state} = providerFixture(t);
    const draft = await provider.create({providerId, signal:signal()});
    const {identity, connections, operations} = managedIdentity(draft.metadata);
    await draft.provision(identity, {signal:signal()});
    identity.update = async () => { throw new Error("Identity metadata revision changed"); };
    const next = {value:"replacement-access", expiresAt:"2026-12-17T12:15:00Z"};
    state.authentication = success({access:next, refresh});

    assert.equal(await provider.manage(identity, {providerId, signal:signal()}), true);
    assert.deepEqual(connections.get("login-bearer").authInfo, {token:next.value, expiresAt:next.expiresAt, refresh:savedRefresh});
    assert.equal((await identity.getInfo()).revision, 1);
    assert.deepEqual(operations, ["create-connection", "update-connection"]);
});

test("reauthentication upgrades a legacy token-only Connection without following its description", async t => {
    const {provider} = providerFixture(t);
    const {identity, connections, secrets} = managedIdentity(original);
    const legacy = "login-credential-details-12345678-1234-1234-1234-123456789abc";
    const description = "Login credential details: " + legacy;
    await identity.connections.create("login-bearer", {
        authType:"httpBearer", realm:options.resource + "/", description, authInfo:{token:"old-access"}, signal:signal()
    });
    const previous = connections.get("login-bearer");
    const oldDetails = {accessExpiresAt:access.expiresAt, refresh:{...refresh, value:"old-refresh"}};
    secrets.set(legacy, oldDetails);

    assert.equal(await provider.manage(identity, {providerId, signal:signal()}), true);
    const current = connections.get("login-bearer");
    assert.equal(current.id, previous.id);
    assert.equal(current.description, description);
    assert.deepEqual(current.authInfo, {token:access.value, expiresAt:access.expiresAt, refresh:savedRefresh});
    assert.strictEqual(secrets.get(legacy), oldDetails);
});
