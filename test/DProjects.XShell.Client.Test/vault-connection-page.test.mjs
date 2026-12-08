import assert from "node:assert/strict";
import test from "node:test";
import Page from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/pages/preferences/vault-connection.js";
import Manager from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/pages/preferences/vault.js";
import SchemaComponent from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/components/x-schema.js";
import JsonValidator from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/json-validator.js";
import PageSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/page.schema.json" with {type:"json"};
import ContractSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/contract.schema.json" with {type:"json"};
import {listProviders} from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/vault/connections/registry.js";
import normalizeRealm from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/vault/connections/realm.js";

const available = [...listProviders(), {id:"testProvider", label:"Synthetic Test Provider", description:"",
    optionsSchema:{type:"object", properties:{newSecret:{type:"string", writeOnly:true, minLength:1}}, required:["newSecret"], additionalProperties:false}}];
const owner = "6a3b965f-7c11-4dcc-aec8-ad4c41bb3524";
const info = {id:"8ba078f2-d1ae-4ce9-a8fe-09495093d324", identityId:owner, name:"existing", label:"Label", description:"Description", authType:"testProvider",
    realm:"https://example.test/", createdAt:"2026-01-01T10:00:00.000Z", modifiedAt:"2026-01-03T11:00:00.000Z", revision:1};
const expected = {identityId:owner, expectedId:info.id, expectedRevision:info.revision};

function fixture(editing = false, ownerMode = "select") {
    const state = {...structuredClone(Page.state), identityId:owner, ownerMode, connectionId:editing ? info.id : null};
    const calls = [], listeners = new Map(), mounted = new Map();
    const connections = {
        async listProviders() { calls.push(["providers"]); return structuredClone(available); },
        async list(scope) { assert.deepEqual(scope, {identityId:owner}); calls.push(["info", info.name]); return [await this.getInfo(info.name)]; },
        async getInfo(name) { return {...info}; },
        async create(...args) { calls.push(["create", ...structuredClone(args)]); },
        async update(...args) { calls.push(["update", ...structuredClone(args)]); },
        async rename(...args) { calls.push(["rename", ...structuredClone(args)]); },
        async test(options, {signal}) {
            calls.push(["test", structuredClone(options), signal]);
            return {status:200, statusText:"", duration:183};
        }
    };
    const vault = {status:"unlocked", async ready() {}, connections};
    const identities = {async has(id) { return id === owner; }, async getInfo(id) { return await this.has(id) ? {id, name:"owner", label:"Owner"} : undefined; },
        async list() { return await this.has(owner) ? [{id:owner, name:"owner", label:"Owner"}] : []; }};
    const page = {host:{querySelector(selector) { return mounted.get(Number(selector.match(/data-revision="(\d+)"/)?.[1])); }},
        async close() { calls.push(["close"]); }};
    const config = {xshell:{assets:{path:"/_assets/xshell/generation"}}};
    const loader = {async load(resource) {
        assert.equal(resource, "esm:/_assets/xshell/generation/services/vault/connections/realm.js");
        return normalizeRealm;
    }};
    const controller = Page.controller({state, page, vault, identities, bus:{}, config, loader, events:{on(_, types, method) {
        for (const type of [types].flat()) listeners.set(type, method);
    }}});
    const render = value => {
        const [editor] = state.editors;
        if (!editor) return undefined;
        const node = {value, validate:() => []};
        mounted.set(editor.revision, node);
        return node;
    };
    const emit = (event, detail) => { const method = listeners.get(event); return typeof method === "function" ? method({detail}) : controller[method]({detail}); };
    return {state, calls, vault, identities, connections, controller, render, emit};
}

test("the Connection editor validates as an XShell Page and builds fields for registry metadata only", async () => {
    assert.equal(new JsonValidator().validate({...Page, controller:{}}, PageSchema, {"./contract.schema.json":ContractSchema}).valid, true);
    assert.match(Page.template, /<x-schema[\s\S]*x-prop:schema="editor.schema"/);
    assert.doesNotMatch(Page.template, /httpBasic|httpBearer|httpApiKey|httpAuthorization|httpSignature|httpDigest|apiKey|username|token/);
    assert.doesNotMatch(Manager.template, /addIdentity|editIdentity/);
    const f = fixture();
    await f.controller.load();
    assert.deepEqual(f.calls, [["providers"]]);
    assert.deepEqual([f.state.createdDisplay, f.state.modifiedDisplay, f.state.revision], ["", "", null]);
    assert.ok(f.state.providerDomain.some(provider => provider.value === "testProvider"));
    assert.equal(f.state.type, "");
    assert.deepEqual(f.state.editors, []);
    assert.match(Page.template, /label="Provider" placeholder="Select a provider" required/);
    for (const label of ["Save", "Test connection"]) {
        assert.match(Page.template, new RegExp(`<x-button[^>]*label="${label}"[^>]*x-attr:disabled="[^"]*!state.type \|\| !state.ownerReady"`));
    }
    Object.assign(f.state, {name:"test", realm:"https://example.test/"});
    await f.controller.save();
    assert.match(f.state.error, /select a provider/);
    await f.controller.testConnection();
    assert.deepEqual(f.calls, [["providers"]]);

    f.state.type = available[0].id;
    f.controller.providerChanged();
    const original = f.render({username:"private", password:"old"});
    f.state.type = "testProvider";
    f.controller.providerChanged();
    assert.deepEqual(original.value, {});
    assert.deepEqual(f.state.editors[0].schema, available.at(-1).optionsSchema);
    const newEditor = f.render({newSecret:"synthetic"});
    await f.controller.save();
    assert.deepEqual(f.calls.slice(1), [["create", "test", {identityId:owner, label:"", description:"", authInfo:{newSecret:"synthetic"},
        realm:"https://example.test/", authType:"testProvider"}], ["close"]]);
    assert.deepEqual(newEditor.value, {});
    assert.deepEqual(f.state.editors, []);
});

test("editing loads metadata only and never submits a configuration unless explicitly replacing", async () => {
    const f = fixture(true);
    await f.controller.load();
    assert.deepEqual(f.calls, [["providers"], ["info", "existing"]]);
    assert.deepEqual(f.state.editors, []);
    assert.equal(f.state.providerLabel, available.at(-1).label);
    assert.deepEqual([f.state.createdDisplay, f.state.modifiedDisplay, f.state.revision],
        [new Date(info.createdAt).toLocaleString(), new Date(info.modifiedAt).toLocaleString(), info.revision]);
    f.state.label = "New label";
    await f.controller.save();
    assert.deepEqual(f.calls.slice(2), [["update", "existing", {label:"New label"}, expected], ["close"]]);

    const replacing = fixture(true);
    await replacing.controller.load();
    replacing.state.configMode = "replace";
    replacing.controller.configModeChanged();
    assert.deepEqual(replacing.state.editors[0].schema, available.at(-1).optionsSchema);
    const draft = replacing.render({newSecret:"synthetic replacement"});
    await replacing.controller.save();
    assert.deepEqual(replacing.calls.slice(2), [["update", "existing", {authInfo:{newSecret:"synthetic replacement"}}, expected], ["close"]]);
    assert.deepEqual(draft.value, {});
});

test("the editor collects IDs on creation and saves changes against the original ID", async () => {
    assert.match(Page.template, /<x-datafield x-if="!state.editing" type="slug" label="ID" required autofocus x-model="state.name"/);
    assert.match(Page.template, /<x-datafield x-if="state.editing" type="text" label="ID" (?:disabled|readonly) x-prop:value="state.name"/);
    const f = fixture(true);
    await f.controller.load();

    // Even an unexpected change to the displayed value must not retarget an update or rename the record.
    Object.assign(f.state, {name:"other-id", label:"New label", configMode:"replace"});
    f.controller.configModeChanged();
    const draft = f.render({newSecret:"replacement"});
    await f.controller.save();
    assert.deepEqual(f.calls.slice(2), [["update", info.name, {label:"New label", authInfo:{newSecret:"replacement"}}, expected], ["close"]]);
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

test("the editor ignores an update result after the Vault session is replaced", async () => {
    const f = fixture(true);
    await f.controller.load();
    f.state.label = "Saved before lock";
    const started = Promise.withResolvers(), proceed = Promise.withResolvers();
    const update = f.connections.update;
    f.connections.update = async (...args) => {
        await update(...args);
        started.resolve();
        await proceed.promise;
    };
    const save = f.controller.save();
    await started.promise;
    await f.emit("vault:status-changed", {status:"unlocked"});
    proceed.resolve();
    await save;
    assert.deepEqual(f.calls.slice(2), [["update", info.name, {label:"Saved before lock"}, expected]]);
    assert.match(f.state.error, /session changed.*Reopen/);
    assert.equal(f.state.ready, false);
});

test("a cross-tab change invalidates a stale editor and clears replacement values", async () => {
    const f = fixture(true);
    await f.controller.load();
    f.state.configMode = "replace";
    f.controller.configModeChanged();
    const draft = f.render({newSecret:"stale"});
    f.connections.getInfo = async () => ({...info, revision:2});
    await f.emit("vault:changed", {kind:"connection", action:"saved"});
    assert.match(f.state.error, /changed/);
    assert.deepEqual(draft.value, {});
    await f.controller.save();
    assert.equal(f.calls.length, 2);
});

test("parent removal invalidates an unsaved Connection and clears its provider draft", async () => {
    const f = fixture(false, "fixed");
    await f.controller.load();
    f.state.type = "testProvider";
    f.controller.providerChanged();
    const draft = f.render({newSecret:"unsaved"});
    await f.emit("identities:changed", {id:owner, action:"removed"});
    assert.equal(f.state.ready, true);
    f.identities.has = async () => false;
    await f.emit("identities:changed", {id:owner, action:"removed"});
    assert.deepEqual(draft.value, {});
    assert.equal(f.state.ready, false);
    assert.match(f.state.error, /owning Identity.*removed/);
    await f.controller.save();
    assert.equal(f.calls.some(([method]) => method === "create"), false);
});

test("the Test connection section uses saved or draft credentials and does not gate saving", async () => {
    const advanced = Page.template.match(/<x-details label="Advanced">([\s\S]*?)<\/x-details>/)?.[1];
    assert.match(advanced, /label="Test URL"[\s\S]*label="Test connection"[\s\S]*x-if="state.testResult"/);
    assert.match(Page.template, /<x-schema[^>]*x-on:change="resetTest"/s);
    assert.match(Page.template, /label="Test URL"[^>]*x-on:change="resetTest"/s);
    assert.match(Page.template, /label="Realm URL"[^>]*x-on:change="resetTest"/s);
    for (const mode of ["create", "keep", "replace"]) {
        const f = fixture(mode !== "create");
        await f.controller.load();
        if (mode === "create") {
            Object.assign(f.state, {name:"new", realm:info.realm});
            f.state.type = info.authType;
            f.controller.providerChanged();
        } else if (mode === "replace") {
            f.state.configMode = "replace";
            f.controller.configModeChanged();
        }
        const draft = f.render({newSecret:"draft"});
        if (mode !== "create") f.state.testUrl = info.realm + "check";
        const send = f.connections.test;
        f.connections.test = async (...args) => {
            await send(...args);
            return {status:401, statusText:"remote text", duration:183};
        };
        await f.controller.testConnection();
        const [, options, signal] = f.calls.at(-1);
        assert.deepEqual(options, {
            identityId:owner,
            ...(mode === "keep" ? {name:info.name, ...expected} : {authType:info.authType, realm:info.realm, authInfo:{newSecret:"draft"}}),
            ...(mode === "create" ? {} : {url:info.realm + "check"})
        });
        assert.ok(signal instanceof AbortSignal);
        assert.equal(f.state.testResult.message, "Authentication rejected — HTTP 401 — 183 ms");
        if (draft) assert.deepEqual(draft.value, {newSecret:"draft"});
        assert.equal(f.calls.some(([method]) => ["close", "create", "update", "rename"].includes(method)), false);
        if (mode === "keep") f.state.label = "Updated after a failed test";
        await f.controller.save();
        const [, , saved] = f.calls.find(([method]) => method === (mode === "create" ? "create" : "update"));
        assert.equal(Object.hasOwn(saved, "url"), false);
        assert.equal(Object.hasOwn(saved, "status"), false);
        assert.deepEqual(f.calls.at(-1), ["close"]);
    }
});

test("the Test URL section previews only a valid normalized fallback", async () => {
    assert.match(Page.template, /x-if="state.fallbackTestUrl">Testing the realm URL <code x-text="state.fallbackTestUrl"/);
    const f = fixture();
    await f.controller.load();
    assert.equal(f.state.fallbackTestUrl, "");
    f.state.realm = "https://EXAMPLE.test:443/scope%3a";
    await f.emit("change:realm");
    const normalized = "https://example.test/scope%3A/";
    assert.equal(f.state.fallbackTestUrl, normalized);
    f.state.testUrl = normalized + "health";
    await f.emit("change:testUrl");
    assert.equal(f.state.fallbackTestUrl, "");
    f.state.testUrl = " ";
    await f.emit("change:testUrl");
    assert.equal(f.state.fallbackTestUrl, normalized);
    f.state.realm += "?query";
    await f.emit("change:realm");
    assert.equal(f.state.fallbackTestUrl, "");

    const saved = fixture(true);
    await saved.controller.load();
    assert.equal(saved.state.fallbackTestUrl, info.realm);
});

test("the editor gives origin-specific help when the browser cannot complete a test", async t => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, "location");
    Object.defineProperty(globalThis, "location", {configurable:true, value:{origin:"http://127.0.0.1:5000"}});
    t.after(() => {
        if (descriptor) Object.defineProperty(globalThis, "location", descriptor);
        else delete globalThis.location;
    });
    const f = fixture();
    await f.controller.load();
    f.state.realm = "http://localhost:5000/service1/";
    f.state.type = info.authType;
    f.controller.providerChanged();
    f.render({synthetic:"value"});
    f.connections.test = async () => { throw new TypeError("Unable to complete the connection test."); };
    await f.controller.testConnection();
    assert.match(f.state.testResult.message, /CORS permits http:\/\/127\.0\.0\.1:5000 and the authentication header/);

    f.state.realm = "http://127.0.0.1:5000/service1/";
    await f.controller.testConnection();
    assert.match(f.state.testResult.message, /GET without a redirect/);
    assert.doesNotMatch(f.state.testResult.message, /CORS/);
});

test("the editor clears diagnostics on input changes and ignores cancelled or superseded tests", async () => {
    const f = fixture(true);
    await f.controller.load();
    await f.controller.testConnection();
    assert.equal(f.state.testResult.message, "Test request succeeded — HTTP 200 — 183 ms");
    f.state.configMode = "replace";
    f.controller.configModeChanged();
    assert.equal(f.state.testResult, null);
    const draft = f.render({newSecret:"draft"});
    for (const action of ["change", "external", "session", "cancel", "unload"]) {
        const editor = action === "change" ? f : fixture(true);
        if (editor !== f) await editor.controller.load();
        const entered = Promise.withResolvers(), proceed = Promise.withResolvers();
        editor.connections.test = (_options, {signal}) => { entered.resolve(signal); return proceed.promise; };
        const pending = editor.controller.testConnection();
        const signal = await entered.promise;
        await editor.controller.testConnection();
        await editor.controller.save();
        assert.ok(editor.state.testing);
        assert.equal(editor.calls.some(([method]) => ["close", "create", "update", "rename"].includes(method)), false);
        if (action === "change") editor.controller.resetTest();
        if (action === "external") {
            const refreshed = Promise.withResolvers();
            editor.connections.getInfo = () => refreshed.promise;
            const refresh = editor.emit("vault:changed", {kind:"connection", action:"saved"});
            proceed.resolve({status:200, duration:12});
            assert.equal(editor.state.testResult, null);
            refreshed.resolve({...info, revision:info.revision + 1});
            await refresh;
        }
        if (action === "session") await editor.emit("vault:status-changed", {status:"unlocked"});
        if (action === "cancel" || action === "unload") await editor.controller[action]();
        assert.equal(signal.aborted, true);
        proceed.resolve({status:200, duration:12});
        await pending;
        assert.equal(editor.state.testResult, null, action);
    }
    assert.deepEqual(draft.value, {newSecret:"draft"});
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

test("x-schema renders the new providers and keeps replacement confidential fields blank", async () => {
    for (const [type, visible, confidential, selector] of [
        ["httpAuthorization", "scheme", "token"], ["httpSignature", "keyId", "key", "algorithm"], ["httpDigest", "username", "password"]
    ]) {
        const editor = fixture(true);
        editor.connections.getInfo = async () => ({...info, authType:type});
        await editor.controller.load();
        assert.deepEqual(editor.state.editors, []);
        editor.state.configMode = "replace";
        editor.controller.configModeChanged();
        const [replacement] = editor.state.editors;
        const state = {...structuredClone(SchemaComponent.state), schema:replacement.schema, value:{}};
        const component = SchemaComponent.controller({state, jsonValidator:new JsonValidator(), postRender() {},
            host:{shadowRoot:{querySelector:() => ({})}}});
        await component.refresh();
        const fields = [[visible, "text"], [confidential, "password"]];
        if (selector) fields.push([selector, "select"]);
        for (const [name, type] of fields) {
            const title = replacement.schema.properties[name].title;
            const field = state.generated.match(new RegExp(`<x-datafield[^>]*label="${title}"[^>]*>`))?.[0];
            assert.match(field, new RegExp(`type="${type}"`));
            assert.match(field, /\brequired\b/);
            assert.equal(state.value[name] ?? "", "");
        }
        assert.ok(component.validate(true).length > 0);
    }
});

test("changing a selectable Connection owner aborts testing and revalidates the new scope", async () => {
    const f = fixture();
    const another = "5757da96-8260-489c-8a11-064471e05de3";
    f.identities.list = async () => [{id:owner, name:"work", label:"Shared label"}, {id:another, name:"personal", label:"Shared label"}];
    f.identities.has = async id => [owner, another].includes(id);
    await f.controller.load();
    assert.deepEqual(f.state.ownerDomain.slice(1), [{value:owner, label:"work — Shared label"}, {value:another, label:"personal — Shared label"}]);
    Object.assign(f.state, {name:"connection", realm:"https://example.test/", type:"testProvider"});
    f.controller.providerChanged();
    f.render({newSecret:"synthetic"});
    const started = Promise.withResolvers(), response = Promise.withResolvers();
    f.connections.test = (options, {signal}) => { started.resolve({options, signal}); return response.promise; };
    const pending = f.controller.testConnection();
    const firstTest = await started.promise;
    assert.equal(firstTest.options.identityId, owner);
    f.controller.ownerChanged({event:{detail:{newValue:another}}});
    assert.equal(firstTest.signal.aborted, true);
    response.resolve({status:200, duration:1});
    await pending;
    assert.equal(f.state.testResult, null);
    await f.controller.save();
    assert.equal(f.calls.find(([operation]) => operation === "create")[2].identityId, another);
});

test("Connection diagnostics retain sanitized native ML-DSA capability failures", () => {
    const f = fixture();
    const message = "This browser does not support the required Web Crypto operation for ML-DSA-65.";
    assert.equal(f.controller.testError(new Error(message), "https://example.test/"), message);
    assert.doesNotMatch(f.controller.testError(new Error(message + " private configuration"), "https://example.test/"), /private configuration/u);
});
