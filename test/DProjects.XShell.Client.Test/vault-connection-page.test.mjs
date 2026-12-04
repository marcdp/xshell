import assert from "node:assert/strict";
import test from "node:test";
import Page from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/pages/preferences/vault-connection.js";
import Manager from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/pages/preferences/vault.js";
import SchemaComponent from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/components/x-schema.js";
import JsonValidator from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/json-validator.js";
import PageSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/page.schema.json" with {type:"json"};
import ContractSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/contract.schema.json" with {type:"json"};
import {listProviders} from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/vault/connections/registry.js";

const available = [...listProviders(), {id:"testProvider", label:"Synthetic Test Provider", description:"",
    optionsSchema:{type:"object", properties:{newSecret:{type:"string", writeOnly:true, minLength:1}}, required:["newSecret"], additionalProperties:false}}];
const info = {id:"uuid", name:"existing", label:"Label", description:"Description", type:"testProvider",
    realm:"https://example.test/", revision:1};

function fixture(editing = false) {
    const state = {...structuredClone(Page.state), connectionName:editing ? info.name : ""};
    const calls = [], listeners = new Map(), mounted = new Map();
    const vault = {status:"unlocked", async ready() {}, connections:{
        async listProviders() { calls.push(["providers"]); return structuredClone(available); },
        async getInfo(name) { calls.push(["info", name]); return {...info}; },
        async create(...args) { calls.push(["create", ...structuredClone(args)]); },
        async update(...args) { calls.push(["update", ...structuredClone(args)]); },
        async rename(...args) { calls.push(["rename", ...args]); }
    }};
    const page = {host:{querySelector(selector) { return mounted.get(Number(selector.match(/data-revision="(\d+)"/)?.[1])); }},
        async close() { calls.push(["close"]); }};
    const controller = Page.controller({state, page, vault, bus:{}, events:{on(_, type, method) { listeners.set(type, method); }}});
    const render = value => {
        const [editor] = state.editors;
        if (!editor) return undefined;
        const node = {value, validate:() => []};
        mounted.set(editor.revision, node);
        return node;
    };
    const emit = (event, detail) => controller[listeners.get(event)]({detail});
    return {state, calls, vault, controller, render, emit};
}

test("the Connection editor validates as an XShell Page and builds fields for registry metadata only", async () => {
    assert.equal(new JsonValidator().validate({...Page, controller:{}}, PageSchema, {"./contract.schema.json":ContractSchema}).valid, true);
    assert.match(Page.template, /<x-schema[\s\S]*x-prop:schema="editor.schema"/);
    assert.doesNotMatch(Page.template, /httpBasic|httpBearer|httpApiKey|apiKey|username|token/);
    assert.ok(Manager.template.indexOf('label="Connections"') > Manager.template.indexOf('label="Certificates"'));
    const f = fixture();
    await f.controller.load();
    assert.deepEqual(f.calls, [["providers"]]);
    assert.ok(f.state.providerDomain.some(provider => provider.value === "testProvider"));
    const original = f.render({username:"private", password:"old"});
    f.state.type = "testProvider";
    f.controller.providerChanged();
    assert.deepEqual(original.value, {});
    assert.deepEqual(f.state.editors[0].schema, available.at(-1).optionsSchema);
    const newEditor = f.render({newSecret:"synthetic"});
    Object.assign(f.state, {name:"test", realm:"https://example.test/"});
    await f.controller.save();
    assert.deepEqual(f.calls.slice(1), [["create", "test", {label:"", description:"", data:{newSecret:"synthetic"},
        realm:"https://example.test/", type:"testProvider"}], ["close"]]);
    assert.deepEqual(newEditor.value, {});
    assert.deepEqual(f.state.editors, []);
});

test("editing loads metadata only and never submits a configuration unless explicitly replacing", async () => {
    const f = fixture(true);
    await f.controller.load();
    assert.deepEqual(f.calls, [["providers"], ["info", "existing"]]);
    assert.deepEqual(f.state.editors, []);
    assert.equal(f.state.providerLabel, available.at(-1).label);
    f.state.label = "New label";
    await f.controller.save();
    assert.deepEqual(f.calls.slice(2), [["info", "existing"], ["update", "existing", {label:"New label"}], ["close"]]);

    const replacing = fixture(true);
    await replacing.controller.load();
    replacing.state.configMode = "replace";
    replacing.controller.configModeChanged();
    assert.deepEqual(replacing.state.editors[0].schema, available.at(-1).optionsSchema);
    const draft = replacing.render({newSecret:"synthetic replacement"});
    await replacing.controller.save();
    assert.deepEqual(replacing.calls.slice(2), [["info", "existing"], ["update", "existing", {data:{newSecret:"synthetic replacement"}}], ["close"]]);
    assert.deepEqual(draft.value, {});
});

test("replacement drafts clear on mode changes, cancellation, lock, session replacement, and unload", async () => {
    for (const action of ["cancel", "locked", "unlocked", "unload", "keep"]) {
        const f = fixture(true);
        await f.controller.load();
        f.state.configMode = "replace";
        f.controller.configModeChanged();
        const draft = f.render({newSecret:"discard me"});
        if (action === "keep") {
            f.state.configMode = "keep";
            f.controller.configModeChanged();
        } else if (action === "cancel" || action === "unload") await f.controller[action]();
        else await f.emit("vault:status-changed", {status:action});
        assert.deepEqual(draft.value, {}, action);
        assert.deepEqual(f.state.editors, [], action);
        assert.equal(f.calls.some(([method]) => method === "update"), false);
    }
});

test("a cross-tab change invalidates a stale editor and clears replacement values", async () => {
    const f = fixture(true);
    await f.controller.load();
    f.state.configMode = "replace";
    f.controller.configModeChanged();
    const draft = f.render({newSecret:"stale"});
    f.vault.connections.getInfo = async () => ({...info, revision:2});
    await f.emit("vault:changed", {kind:"connection", action:"saved"});
    assert.match(f.state.error, /changed/);
    assert.deepEqual(draft.value, {});
    await f.controller.save();
    assert.equal(f.calls.length, 2);
});

test("x-schema uses a password control without imposing a nonempty Basic password", async () => {
    const schema = available.find(provider => provider.id === "httpBasic").optionsSchema;
    const state = {...structuredClone(SchemaComponent.state), schema, value:{username:"test"}};
    const component = SchemaComponent.controller({state, jsonValidator:new JsonValidator(), postRender() {},
        host:{shadowRoot:{querySelector:() => ({})}}});
    await component.refresh();
    const password = state.generated.match(/<x-datafield[^>]*label="Password"[^>]*>/)?.[0];
    assert.match(password, /type="password"/);
    assert.doesNotMatch(password, /\brequired\b/);
    assert.equal(state.value.password, "");
    assert.deepEqual(component.validate(true), []);
});
