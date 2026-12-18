import assert from "node:assert/strict";
import test from "node:test";
import Provider from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-accounts-login-native/providers/account-login.js";
import normalizeRealm from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-accounts/services/accounts/connections/realm.js";

const origin = "https://login.example.test";
const options = {endpoint:origin + "/api/login", meEndpoint:origin + "/api/me", resource:origin + "/api"};
const services = {resolve(id) { assert.equal(id, "normalizeRealm"); return normalizeRealm; }};
const access = {value:"fixture-access", expiresAt:"2026-12-15T12:15:00Z"};
const refresh = {value:"fixture-refresh", expiresAt:"2026-12-22T12:00:00Z"};
const identity = {issuer:origin, subject:"original-subject", claims:[], expiresAt:null};
const signal = new AbortController().signal;

test("the Login Account Provider admits only HTTPS destinations on the same origin and valid realms", () => {
    for (const invalid of [{endpoint:"http://login.example.test/api/login"}, {meEndpoint:origin + "/api/me#fragment"},
        {meEndpoint:"https://other.example.test/me"}, {resource:"https://other.example.test/api/"}, {resource:origin + "/api;unsafe"}]) {
        assert.throws(() => new Provider(services, {...options, ...invalid}), TypeError);
    }
});

test("the worker validates input and projects verified claims and credentials into the pending Account", async t => {
    let calls = 0;
    const claims = [
        {type:"name", value:"Example Account"}, {type:"email", value:"user@example.test"},
        {type:"name", value:access.value}, {type:"name", value:refresh.value},
        {type:"scope", value:"private"}, {type:"name", value:"hidden\u202e"}, {type:"name", value:"a".repeat(257)}
    ];
    t.mock.method(globalThis, "fetch", async (url, request) => {
        calls++;
        assert.equal(url, options.meEndpoint);
        assert.equal(request.headers.Authorization, "Bearer " + access.value);
        assert.equal(request.redirect, "error");
        return Response.json({...identity, claims});
    });
    const provider = new Provider(services, options);
    for (const tokens of [undefined, {access, refresh:{...refresh, expiresAt:"invalid"}}]) {
        await assert.rejects(provider.create({input:{tokens}, signal}), /Invalid LoginEndpoint response/u);
    }
    assert.equal(calls, 0);
    const draft = await provider.create({input:{tokens:{access, refresh}, issuer:"forged"}, signal});
    const {name, ...verified} = draft.metadata;
    assert.match(name, /^login-[a-f0-9-]+$/u);
    assert.deepEqual(verified, {issuer:identity.issuer, subject:identity.subject, label:"Example Account", claims:claims.slice(0, 2)});
    let count = 0;
    await draft.provision({connections:{async create(name, info) {
        count++;
        assert.equal(name, "login-bearer");
        assert.deepEqual(info, {authType:"httpBearer", label:"Login API", realm:origin + "/api/", signal,
            authInfo:{token:access.value, expiresAt:access.expiresAt, refresh:{...refresh, endpoint:options.endpoint + "/refresh"}}});
    }}}, {signal});
    assert.equal(count, 1);
});

test("reauthentication rejects mismatched identity and any Account revision changed during Me verification", async t => {
    let info = {...identity, label:"Example", revision:3};
    let verified = identity;
    let duringVerification;
    t.mock.method(globalThis, "fetch", async () => {
        duringVerification?.();
        return Response.json(verified);
    });
    const provider = new Provider(services, options);
    const account = {
        async getInfo() { return {...info}; },
        connections:{
            async getInfo() { return {id:"connection-id", revision:2, realm:origin + "/api/", authType:"httpBearer"}; },
            async update() { assert.fail("Unverified credentials reached the Connection"); }
        },
        async update() { assert.fail("Unverified metadata reached the Account"); }
    };
    const manage = () => provider.manage(account, {input:{tokens:{access}}, signal});
    for (const change of [{issuer:"https://other.example.test"}, {subject:"other-subject"}]) {
        verified = {...identity, ...change};
        await assert.rejects(manage(), /original identity/u);
    }
    verified = identity;
    duringVerification = () => { info.revision++; };
    await assert.rejects(manage(), /Account changed/u);
});

test("reauthentication completes according to the revision-checked credential write", async t => {
    const claims = [{type:"name", value:"Updated label"}];
    t.mock.method(globalThis, "fetch", async () => Response.json({...identity, claims}));
    const provider = new Provider(services, options);
    const info = {...identity, label:"Original label", revision:3};
    const connection = {id:"connection-id", revision:2, realm:origin + "/api/", authType:"httpBearer"};
    const conflict = Object.assign(new Error("Stale Connection"), {code:"vault-resource-conflict"});
    const unknown = Object.assign(new Error("Commit outcome unknown"), {code:"accounts-mutation-indeterminate"});
    const canceled = new DOMException("Canceled", "AbortError");
    const metadataFailure = new Error("Private storage diagnostic");
    const cases = [
        {name:"both writes succeed"},
        {name:"metadata failure after credentials commit", metadataFailure},
        {name:"cancellation after credentials commit", abortAfterCommit:true},
        {name:"stale Connection revision", credentialFailure:conflict},
        {name:"canceled credential write", credentialFailure:canceled},
        {name:"indeterminate credential write", credentialFailure:unknown}
    ];
    for (const {name, abortAfterCommit, credentialFailure, metadataFailure} of cases) await t.test(name, async () => {
        const controller = new AbortController();
        const signal = controller.signal;
        const writes = [];
        const account = {
            async getInfo() { return info; },
            connections:{
                async getInfo() { return connection; },
                async update(...args) {
                    writes.push(args);
                    if (credentialFailure) throw credentialFailure;
                    if (abortAfterCommit) controller.abort();
                }
            },
            async update(...args) {
                writes.push(args);
                if (metadataFailure) throw metadataFailure;
            }
        };
        const expected = {accountRevision:info.revision, connectionId:connection.id, connectionRevision:connection.revision};
        const result = provider.manage(account, {input:{tokens:{access}, expected}, signal});
        if (credentialFailure) await assert.rejects(result, error => error === credentialFailure);
        else assert.equal(await result, true);
        // Require one credential write, followed by at most one metadata write.
        const credentialWrite = ["login-bearer", {authInfo:{token:access.value, expiresAt:access.expiresAt}},
            {expectedId:connection.id, expectedRevision:connection.revision, signal, interactive:false}];
        const metadataWrite = [{label:"Updated label", claims}, {expectedRevision:info.revision}, {bestEffort:true}];
        assert.deepEqual(writes, credentialFailure || abortAfterCommit ? [credentialWrite] : [credentialWrite, metadataWrite]);
    });
});
