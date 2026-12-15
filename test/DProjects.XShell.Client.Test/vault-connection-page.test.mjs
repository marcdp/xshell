import assert from "node:assert/strict";
import test from "node:test";
import Page from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/pages/preferences/vault-connection.js";
import SchemaComponent from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/components/x-schema.js";
import JsonValidator from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/json-validator.js";
import PageSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/page.schema.json" with {type:"json"};
import ContractSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/contract.schema.json" with {type:"json"};
import {listProviders} from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/vault/connections/registry.js";

const available = [...listProviders(), {id:"testProvider", label:"Synthetic Test Provider", description:"",
    optionsSchema:{type:"object", properties:{newSecret:{type:"string", writeOnly:true, minLength:1}}, required:["newSecret"], additionalProperties:false}}];
const owner = "6a3b965f-7c11-4dcc-aec8-ad4c41bb3524";
const info = {id:"8ba078f2-d1ae-4ce9-a8fe-09495093d324", identityId:owner, name:"existing", label:"Label", description:"Description", authType:"testProvider",
    realm:"https://example.test/", createdAt:"2026-01-01T10:00:00.000Z", modifiedAt:"2026-01-03T11:00:00.000Z", revision:1};
const expected = {expectedId:info.id, expectedRevision:info.revision};

function fixture(editing = false, provider = "manual") {
    const state = {...structuredClone(Page.state), identityId:owner, connectionId:editing ? info.id : null};
    const calls = [];
    const connections = {
        async listProviders() { calls.push(["providers"]); return structuredClone(available); },
        async list({interactive, signal, ...scope}) {
            assert.equal(interactive, false);
            assert.ok(signal instanceof AbortSignal);
            assert.deepEqual(scope, {});
            calls.push(["info", info.name]);
            return [await this.getInfo(info.name)];
        },
        async getInfo(name) { return {...info}; },
        async create(name, {interactive, signal, ...options}) {
            signal.throwIfAborted();
            calls.push(["create", name, options]);
        },
        async update(name, changes, {interactive, signal, ...options}) {
            signal.throwIfAborted();
            calls.push(["update", name, changes, options]);
        },
        async rename(...args) { calls.push(["rename", ...structuredClone(args)]); },
        async test(options) {
            calls.push(["test", structuredClone(options)]);
            return {status:200, statusText:"", duration:183};
        }
    };
    const lifetime = new AbortController();
    const vault = {status:"unlocked", sessionSignal:lifetime.signal, async ready() {}, connections};
    const identities = {
        async get(id) {
            assert.equal(id, owner);
            return {connections, async getInfo() { return {id:owner, name:"owner", label:"Owner", provider}; }};
        },
        async manage(id, {edit}, {provider, signal}) {
            assert.equal(id, owner);
            assert.equal(provider, "manual");
            signal.throwIfAborted();
            await connections[edit.method](...edit.args);
            return {ok:true};
        }
    };
    const page = {refs:{}, async close() { calls.push(["close"]); }};
    const controller = Page.controller({state, page, vault, identities});
    const render = value => { page.refs.configuration = {value, validate:() => []}; };
    return {state, calls, lifetime, connections, controller, render};
}


test("the Connection editor builds provider fields from registry metadata", async () => {
    assert.equal(new JsonValidator().validate({...Page, controller:{}}, PageSchema, {"./contract.schema.json":ContractSchema}).valid, true);
    assert.match(Page.template, /x-prop:schema="provider.optionsSchema"/u);
    assert.match(Page.template, /<x-datafield[^>]*type="select" class="rich-options" label="Provider"[^>]*x-prop:domain="state.providerDomain"/u);
    assert.match(Page.template, /<x-datafield[^>]*label="Identity" readonly/u);
    assert.doesNotMatch(Page.template, /httpBasic|httpBearer|httpApiKey|httpAuthorization|httpSignature|httpDigest|username|token/u);
    const f = fixture();
    await f.controller.load();
    assert.deepEqual(f.state.providerDomain, available.map(({id, label, icon, description}) => ({value:id, label, icon, description})));
    assert.equal(f.state.identityDisplay, "owner — Owner · manual");
    assert.equal(f.state.type, "");
    assert.deepEqual(f.state.configurationProviders, []);
    Object.assign(f.state, {name:"test", realm:"https://example.test/"});
    await f.controller.save();
    assert.match(f.state.error, /Select a provider/u);

    f.state.type = "testProvider";
    f.controller.providerChanged();
    assert.deepEqual(f.state.configurationProviders[0].optionsSchema, available.at(-1).optionsSchema);
    f.render({newSecret:"synthetic"});
    await f.controller.save();
    assert.deepEqual(f.calls.slice(1), [["create", "test", {label:"", description:"", authInfo:{newSecret:"synthetic"},
        realm:"https://example.test/", authType:"testProvider"}], ["close"]]);
});

test("editing loads metadata only and replaces configuration only when requested", async () => {
    const f = fixture(true);
    await f.controller.load();
    assert.deepEqual(f.calls, [["providers"], ["info", "existing"]]);
    assert.deepEqual(f.state.configurationProviders, []);
    assert.equal(f.state.providerLabel, available.at(-1).label);
    assert.equal(f.state.uuid, info.id);
    f.state.label = "Updated";
    await f.controller.save();
    assert.deepEqual(f.calls.slice(-2), [["update", "existing", {label:"Updated"}, expected], ["close"]]);

    const replacement = fixture(true);
    await replacement.controller.load();
    replacement.state.configMode = "replace";
    replacement.controller.configModeChanged();
    replacement.render({newSecret:"replacement"});
    await replacement.controller.save();
    assert.deepEqual(replacement.calls.slice(-2), [["update", "existing", {authInfo:{newSecret:"replacement"}}, expected], ["close"]]);
});

test("Connection testing uses saved or draft credentials and does not gate saving", async () => {
    const saved = fixture(true);
    await saved.controller.load();
    assert.equal(saved.state.lastTested, "Never");
    assert.equal(saved.state.lastTestResult, "Not tested");
    const lastTestedAt = "2026-01-03T11:10:00.000Z";
    saved.connections.list = async () => assert.fail("Refreshing a test must read only the Connection under test.");
    saved.connections.getInfo = async (name, {interactive, signal, ...scope}) => {
        assert.equal(name, info.name);
        assert.deepEqual(scope, {});
        assert.equal(interactive, false);
        assert.ok(signal instanceof AbortSignal);
        return {...info, lastTestedAt, lastTestSucceeded:true};
    };
    await saved.controller.testConnection();
    assert.deepEqual(saved.calls.at(-1), ["test", {name:info.name, ...expected}]);
    assert.match(saved.state.testResult.message, /HTTP 200/u);
    assert.equal(saved.state.lastTested, new Date(lastTestedAt).toLocaleString());
    assert.equal(saved.state.lastTestResult, "Successful");
    saved.connections.getInfo = async () => ({...info, lastTestedAt, lastTestSucceeded:false});
    saved.connections.test = async () => { throw new Error("offline"); };
    await saved.controller.testConnection();
    assert.equal(saved.state.testResult.type, "error");
    assert.equal(saved.state.lastTestResult, "Failed");

    const draft = fixture();
    await draft.controller.load();
    Object.assign(draft.state, {name:"new", realm:info.realm, type:info.authType, testUrl:"https://example.test/items"});
    draft.controller.providerChanged();
    draft.render({newSecret:"synthetic"});
    await draft.controller.testConnection();
    assert.deepEqual(draft.calls.at(-1), ["test", {authType:info.authType, realm:info.realm,
        authInfo:{newSecret:"synthetic"}, url:"https://example.test/items"}]);
    draft.connections.test = async () => { throw new Error("Test URL must be within the Connection's realm."); };
    await draft.controller.testConnection();
    assert.equal(draft.state.testResult.type, "error");
    assert.match(draft.state.testResult.message, /within the Connection's realm/u);
    assert.equal(draft.state.lastTestResult, "Not tested");
    await draft.controller.save();
    assert.equal(draft.calls.at(-2)[0], "create");
});

test("The Manual Connection editor declines Identities owned by another provider", async () => {
    const f = fixture(false, "corporate");
    await f.controller.load();
    assert.equal(f.state.ready, false);
    f.state.name = "test";
    await f.controller.save();
    assert.match(f.state.error, /Open the Identity's provider/u);
    assert.equal(f.calls.some(([operation]) => operation === "create"), false);
});
test("x-schema renders a required Basic password field and rejects an empty string", async () => {
    const schema = available.find(provider => provider.id === "httpBasic").optionsSchema;
    const state = {...structuredClone(SchemaComponent.state), schema, value:{username:"test", password:""}, ready: false};
    let editor;
    const component = SchemaComponent.controller({state, jsonValidator:new JsonValidator(), postRender() {},
        host:{shadowRoot:{querySelector:() => editor}, dispatchEvent() {}}});
    await component.mount();
    const {template, revision} = state.editors[0];
    const password = template.match(/<x-datafield[^>]*label="Password"[^>]*>/)?.[0];
    assert.match(password, /type="password"/);
    assert.match(password, /\brequired\b/);
    editor = {dataset: {revision: String(revision)}, template, value: state.value, ready: true};
    component.editorReadyChanged({event: {currentTarget: editor}});
    assert.ok(component.validate(true).some(error => error.path.endsWith("/password")));
    state.value.password = "synthetic password";
    assert.deepEqual(component.validate(true), []);
});


test("x-schema renders the Bearer renewal endpoint and masks credentials while supporting token-only replacement", async () => {
    const schema = available.find(provider => provider.id === "httpBearer").optionsSchema;
    const state = {...structuredClone(SchemaComponent.state), schema, value:{token:"manual-token"}, ready:false};
    let editor;
    const component = SchemaComponent.controller({state, jsonValidator:new JsonValidator(), postRender() {},
        host:{shadowRoot:{querySelector:() => editor}, dispatchEvent() {}}});
    await component.mount();
    const {template, revision} = state.editors[0];
    assert.match(template, /<x-datafield[^>]*type="password"[^>]*label="Refresh credential value"/u);
    const endpoint = template.match(/<x-datafield[^>]*label="Refresh endpoint"[^>]*>/u)?.[0];
    assert.match(endpoint, /type="text"/u);
    editor = {dataset:{revision:String(revision)}, template, value:state.value, ready:true};
    component.editorReadyChanged({event:{currentTarget:editor}});
    assert.deepEqual(component.validate(true), []);
    assert.deepEqual(JSON.parse(JSON.stringify(state.value)), {token:"manual-token"});

    state.value.expiresAt = "2026-12-15T18:00:00Z";
    state.value.refresh = {endpoint:"https://server.example/api/login/refresh"};
    assert.deepEqual(component.validate(true), []);
    state.value.refresh.value = "fixture refresh";
    assert.notEqual(component.validate(true).length, 0);
    state.value.refresh.expiresAt = "2026-12-22T18:00:00Z";
    assert.deepEqual(component.validate(true), []);
});

test("Connection creation uses the Identity in the route and stops when the Vault session ends", async () => {
    const f = fixture();
    await f.controller.load();
    assert.match(f.state.identityDisplay, /Owner/u);
    f.render({newSecret:"synthetic"});
    Object.assign(f.state, {name:"owned", type:"testProvider", realm:"https://example.test/"});
    f.state.identityId = "aa2e4e63-181d-4abe-8751-fe8887863b75";
    await f.controller.save();
    assert.equal(f.calls.filter(call => call[0] === "create").length, 1);
    assert.equal(f.calls.find(call => call[0] === "create")[2].identityId, undefined);
    const closed = fixture();
    await closed.controller.load();
    Object.assign(closed.state, {name:"closed", type:"testProvider", realm:"https://example.test/"});
    closed.lifetime.abort(new Error("Vault session ended."));
    await closed.controller.save();
    assert.match(closed.state.error, /Vault session ended/u);
    assert.equal(closed.calls.some(call => call[0] === "create"), false);
});
