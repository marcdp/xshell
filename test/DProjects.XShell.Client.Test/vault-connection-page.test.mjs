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
const expected = {identityId:owner, expectedId:info.id, expectedRevision:info.revision};

function fixture(editing = false) {
    const state = {...structuredClone(Page.state), identityId:owner, connectionId:editing ? info.id : null};
    const calls = [];
    const connections = {
        async listProviders() { calls.push(["providers"]); return structuredClone(available); },
        async list(scope) { assert.deepEqual(scope, {identityId:owner}); calls.push(["info", info.name]); return [await this.getInfo(info.name)]; },
        async getInfo(name) { return {...info}; },
        async create(...args) { calls.push(["create", ...structuredClone(args)]); },
        async update(...args) { calls.push(["update", ...structuredClone(args)]); },
        async rename(...args) { calls.push(["rename", ...structuredClone(args)]); },
        async test(options) {
            calls.push(["test", structuredClone(options)]);
            return {status:200, statusText:"", duration:183};
        }
    };
    const vault = {status:"unlocked", async ready() {}, connections};
    const identities = {async has(id) { return id === owner; }, async getInfo(id) {
        return await this.has(id) ? {id, name:"owner", label:"Owner", description:"Owns this Connection"} : undefined;
    }, async list() { const identity = await this.getInfo(owner); return identity ? [identity] : []; }};
    const page = {refs:{}, async close() { calls.push(["close"]); }};
    const controller = Page.controller({state, page, vault, identities});
    const render = value => { page.refs.configuration = {value, validate:() => []}; };
    return {state, calls, identities, connections, controller, render};
}


test("the Connection editor builds provider fields from registry metadata", async () => {
    assert.equal(new JsonValidator().validate({...Page, controller:{}}, PageSchema, {"./contract.schema.json":ContractSchema}).valid, true);
    assert.match(Page.template, /x-prop:schema="provider.optionsSchema"/u);
    assert.match(Page.template, /<x-datafield[^>]*type="select" class="rich-options" label="Provider"[^>]*x-prop:domain="state.providerDomain"/u);
    assert.match(Page.template, /<x-datafield[^>]*type="select" class="rich-options" label="Identity"[^>]*x-prop:domain="state.identityOptions"/u);
    assert.doesNotMatch(Page.template, /httpBasic|httpBearer|httpApiKey|httpAuthorization|httpSignature|httpDigest|username|token/u);
    const f = fixture();
    await f.controller.load();
    assert.deepEqual(f.state.providerDomain, available.map(({id, label, icon, description}) => ({value:id, label, icon, description})));
    assert.deepEqual(f.state.identityOptions, [{value:owner, label:"owner — Owner", icon:"x-profile", description:"Owns this Connection"}]);
    assert.equal(f.state.identitySelection, owner);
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
    assert.deepEqual(f.calls.slice(1), [["create", "test", {identityId:owner, label:"", description:"", authInfo:{newSecret:"synthetic"},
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
    saved.connections.getInfo = async (name, scope) => {
        assert.equal(name, info.name);
        assert.deepEqual(scope, {identityId:owner});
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
    assert.deepEqual(draft.calls.at(-1), ["test", {identityId:owner, authType:info.authType, realm:info.realm,
        authInfo:{newSecret:"synthetic"}, url:"https://example.test/items"}]);
    draft.connections.test = async () => { throw new Error("Test URL must be within the Connection's realm."); };
    await draft.controller.testConnection();
    assert.equal(draft.state.testResult.type, "error");
    assert.match(draft.state.testResult.message, /within the Connection's realm/u);
    assert.equal(draft.state.lastTestResult, "Not tested");
    await draft.controller.save();
    assert.equal(draft.calls.at(-2)[0], "create");
});

test("Connection creation requires an existing Identity selection", async () => {
    const f = fixture();
    f.identities.list = async () => [];
    await f.controller.load();
    assert.deepEqual(f.state.identityOptions, []);
    assert.equal(f.state.identitySelection, "");
    f.state.name = "test";
    await f.controller.save();
    assert.match(f.state.error, /Select an Identity/u);
    assert.equal(f.calls.some(([operation]) => operation === "create"), false);
});
test("x-schema renders a required Basic password field and rejects an empty string", async () => {
    const schema = available.find(provider => provider.id === "httpBasic").optionsSchema;
    const state = {...structuredClone(SchemaComponent.state), schema, value:{username:"test", password:""}};
    const component = SchemaComponent.controller({state, jsonValidator:new JsonValidator(), postRender() {},
        host:{shadowRoot:{querySelector:() => ({})}}});
    await component.refresh();
    const password = state.generated.match(/<x-datafield[^>]*label="Password"[^>]*>/)?.[0];
    assert.match(password, /type="password"/);
    assert.match(password, /\brequired\b/);
    assert.ok(component.validate(true).length > 0);
    state.value.password = "synthetic password";
    assert.deepEqual(component.validate(true), []);
});


test("Fixed-owner connection creation uses only the route Identity and revalidates it before writing", async () => {
    const owner = info.identityId;
    let exists = true;
    const f = fixture();
    f.identities.list = () => assert.fail("Fixed-owner mode should use the UUID directly");
    f.identities.has = async id => exists && id === owner;
    Object.assign(f.state, {fixedOwner:true, identityId:owner});
    await f.controller.load();
    assert.equal(Page.contract.properties.fixedOwner.default, false);
    assert.equal(f.state.ownerFixed, true);
    assert.deepEqual(f.state.identityOptions, []);
    assert.match(f.state.identityDisplay, /Owner/u);
    await f.render({newSecret:"synthetic"});
    Object.assign(f.state, {name:"owned", type:"testProvider", realm:"https://example.test/"});
    f.state.identitySelection = "unassociated";
    f.state.identityId = "aa2e4e63-181d-4abe-8751-fe8887863b75";
    exists = false;
    await f.controller.save();
    assert.match(f.state.error, /Identity no longer exists/u);
    assert.deepEqual(f.calls.filter(call => call[0] === "create").map(call => call[2].identityId), []);
    exists = true;
    await f.controller.save();
    assert.deepEqual(f.calls.filter(call => call[0] === "create").map(call => call[2].identityId), [owner]);
});
