import assert from "node:assert/strict";
import test from "node:test";

import SecretPage from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/pages/preferences/vault-secret.js";

const metadata = {
    id:"455afbd3-18a3-4f06-8c11-bb18acca3da4", identityId:null, name:"token", label:"API token", description:"API credential",
    createdAt:"2026-01-01T00:00:00.000Z", modifiedAt:"2026-01-02T00:00:00.000Z", revision:2
};

const expected = {identityId:null, expectedId:metadata.id, expectedRevision:metadata.revision};

function createPage({secretName = "", identityId = null, identities = {async list() { return []; }}, value = "decrypted value", status = "unlocked"} = {}) {
    // Record service calls and deliver status events to the Page's subscription.
    const state = {...structuredClone(SecretPage.state), secretId:secretName ? metadata.id : null, identityId};
    const calls = {get:[], getInfo:[], set:[], close:[]};
    const vault = {
        status,
        async ready() { return this.status; },
        secrets: {
            async get(...args) { calls.get.push(args); return value; },
            async list(scope) { calls.getInfo.push(scope); return [metadata]; },
            async set(...args) {
                calls.set.push(args);
                if (args[0] === metadata.name && args[2].createOnly) throw new Error("A secret with this name already exists.");
            },
        }
    };
    const listeners = new Map();
    const controller = SecretPage.controller({
        state, vault, identities,
        page:{context:secretName ? {resource:metadata} : {}, async close(result) { calls.close.push(result); }},
        bus:{},
        events:{on(target, event, listener) { listeners.set(event, listener); }}
    });
    return {
        state, vault, calls, controller,
        changeStatus(status) {
            vault.status = status;
            listeners.get("vault:status-changed")({detail:{status}});
        },
        invalidateGeneration() { listeners.get("vault:generation-invalidated")(); }
    };
}

test("secret editor creates Text and JSON secrets with optional metadata", async () => {
    assert.match(SecretPage.template, /<x-datafield(?=[^>]*type="slug")(?=[^>]*label="Name")(?=[^>]* required)(?=[^>]*x-attr:readonly="state.editing")/u);
    for (const [type, input, value] of [
        ["text", "secret-value", "secret-value"],
        ["json", '{"project":"demo","active":true}', {project:"demo", active:true}],
        ["json", "null", null]
    ]) {
        const {state, calls, controller} = createPage();
        await controller.load();
        Object.assign(state, {name:"github-token", valueType:type, editorValue:input, label:"GitHub token", description:"API authentication"});

        await controller.save();

        assert.deepEqual(calls.get, []);
        assert.deepEqual(calls.getInfo, []);
        assert.deepEqual(calls.set, [["github-token", value, {identityId:null, createOnly:true, label:"GitHub token", description:"API authentication"}]]);
        assert.deepEqual(calls.close, [undefined]);
        assert.equal(state.editorValue, "");
    }
});

test.skip("Secret editor discards a late read and cannot write to a replacement Vault", async () => {
    const {state, vault, calls, controller, invalidateGeneration} = createPage({secretName:"token"});
    const reading = Promise.withResolvers(), value = Promise.withResolvers();
    vault.secrets.get = () => { reading.resolve(); return value.promise; };
    const loading = controller.load();
    await reading.promise;
    invalidateGeneration();
    value.resolve("obsolete secret");
    await loading;
    await controller.save();
    assert.equal(state.editorValue, "");
    assert.equal(state.ready, false);
    assert.deepEqual(calls.set, []);
});

test("secret editor loads and updates a JSON value and its metadata", async () => {
    const {state, calls, controller} = createPage({secretName:"token", value:{scope:"read"}});
    await controller.load();
    assert.deepEqual(calls.get, [["token", {...expected, interactive:false}]]);
    assert.deepEqual(calls.getInfo, [{identityId:null}]);
    assert.equal(state.name, "token");
    assert.equal(state.label, "API token");
    assert.equal(state.description, "API credential");
    assert.equal(state.valueType, "json");
    assert.equal(state.editorValue, JSON.stringify({scope:"read"}, null, 2));
    assert.equal(state.createdDisplay, new Date(metadata.createdAt).toLocaleString());
    assert.equal(state.modifiedDisplay, new Date(metadata.modifiedAt).toLocaleString());
    assert.equal(state.revision, 2);

    Object.assign(state, {editorValue:'{"scope":"write"}', label:"", description:"Rotated API credential"});
    await controller.save();
    assert.deepEqual(calls.set, [["token", {scope:"write"}, {...expected, label:"", description:"Rotated API credential"}]]);
    assert.deepEqual(calls.close, [undefined]);
});

test("secret editor ignores changes to the immutable name without rewriting the value", async () => {
    const {state, calls, controller} = createPage({secretName:"token"});
    await controller.load();
    state.name = "token-prod";
    assert.equal(state.secretId, metadata.id, "editing the name leaves the original Page query identity intact");
    await controller.save();
    assert.deepEqual(calls.set, []);
    assert.deepEqual(calls.close, [undefined]);
});

test("secret editor finishes an unchanged edit without writing", async () => {
    const {calls, controller} = createPage({secretName:"token", value:""});
    await controller.load();
    await controller.save();
    assert.deepEqual(calls.set, []);
    assert.deepEqual(calls.close, [undefined]);
});

test("secret editor rejects blank names, empty Text, invalid JSON, and duplicate names", async () => {
    const {state, calls, controller} = createPage();
    await controller.load();
    state.name = " ";
    await controller.save();
    assert.match(state.error, /Enter a secret name/u);

    state.name = "new-secret";
    await controller.save();
    assert.match(state.error, /Enter a secret value/u);

    Object.assign(state, {valueType:"json", editorValue:"{invalid}"});
    await controller.save();
    assert.match(state.error, /valid JSON/u);

    Object.assign(state, {name:"token", editorValue:"42"});
    await controller.save();
    assert.match(state.error, /already exists/u);
    assert.deepEqual(calls.getInfo, []);
    assert.deepEqual(calls.set, [["token", 42, {identityId:null, createOnly:true, label:"", description:""}]]);
    assert.deepEqual(calls.close, []);
});

test.skip("secret editor requires an unlocked session and ignores a read finishing after a lock", async () => {
    const locked = createPage({secretName:"token", status:"locked"});
    await locked.controller.load();
    assert.deepEqual(locked.calls.get, []);
    assert.equal(locked.state.ready, false);
    assert.match(locked.state.error, /vault is locked/u);

    const {state, vault, calls, controller, changeStatus} = createPage({secretName:"token"});
    const started = Promise.withResolvers();
    const reading = Promise.withResolvers();
    vault.secrets.get = () => { started.resolve(); return reading.promise; };
    const load = controller.load();
    await started.promise;
    changeStatus("locked");
    changeStatus("unlocked");
    reading.resolve("late decrypted value");
    await load;

    assert.equal(state.editorValue, "");
    assert.equal(state.label, "");
    assert.equal(state.ready, false);
    assert.match(state.error, /reopen the editor/u);
    await controller.save();
    assert.deepEqual(calls.set, []);
});

test.skip("secret editor suppresses duplicate submissions while saving", async () => {
    const {state, vault, calls, controller, changeStatus} = createPage({secretName:"token"});
    await controller.load();
    const writing = Promise.withResolvers();
    const set = vault.secrets.set;
    vault.secrets.set = (...args) => { set(...args); return writing.promise; };
    Object.assign(state, {name:"replacement", editorValue:"replacement value"});
    const save = controller.save();
    await controller.save();
    changeStatus("locked");
    changeStatus("unlocked");
    writing.resolve();
    await save;

    assert.equal(calls.set.length, 1);
    assert.deepEqual(calls.close, []);
    assert.equal(state.editorValue, "");
    assert.equal(state.description, "");
    assert.equal(state.ready, false);
});

test("Secret editor clears the decrypted value on Cancel or unload", async () => {
    for (const method of ["cancel", "unload"]) {
        const {state, calls, controller} = createPage({secretName:"token"});
        await controller.load();
        assert.equal(state.editorValue, "decrypted value");
        await controller[method]();
        assert.equal(state.editorValue, "");
        assert.deepEqual(calls.set, []);
    }
});

test("A fixed-owner Secret editor does not write when cancelled during owner revalidation", async () => {
    const identityId = "88dba6ef-00bd-4b54-86a2-bcbb29d437bf";
    const identity = {id:identityId, name:"owner", label:"Owner"};
    const lookup = Promise.withResolvers();
    const identities = {async getInfo() { return identity; }};
    const {state, calls, controller} = createPage({identityId, identities});
    state.fixedOwner = true;
    await controller.load();
    identities.getInfo = () => lookup.promise;
    Object.assign(state, {name:"new-secret", editorValue:"secret value"});
    const save = controller.save();
    await controller.cancel();
    lookup.resolve(identity);
    await save;
    assert.deepEqual(calls.set, []);
    assert.deepEqual(calls.close, [undefined]);
    assert.equal(state.editorValue, "");
});

test.skip("a Secret editor refuses a changed selected record before reading a value", async () => {
    const {state, vault, calls, controller} = createPage({secretName:"token"});
    vault.secrets.getInfo = async () => ({...metadata, revision:metadata.revision + 1});
    await controller.load();
    assert.equal(state.ready, false);
    assert.match(state.error, /removed or changed/u);
    assert.deepEqual(calls.get, []);
    assert.deepEqual(calls.set, []);
});


test("Fixed-owner secret creation uses only the route Identity and revalidates it before writing", async () => {
    const owner = "6a3b965f-7c11-4dcc-aec8-ad4c41bb3524";
    let exists = true;
    const identities = {
        async list() { assert.fail("Fixed-owner mode should use the UUID directly"); },
        async getInfo(id) { return id === owner && exists ? {id, name:"owner", label:"Owner"} : undefined; }
    };
    const f = createPage({identities});
    Object.assign(f.state, {fixedOwner:true, identityId:owner});
    await f.controller.load();
    assert.equal(SecretPage.contract.properties.fixedOwner.default, false);
    assert.equal(f.state.ownerFixed, true);
    assert.deepEqual(f.state.identityOptions, []);
    assert.match(f.state.identityDisplay, /Owner/u);
    Object.assign(f.state, {name:"owned", editorValue:"synthetic"});
    f.state.identitySelection = "unassociated";
    f.state.identityId = "aa2e4e63-181d-4abe-8751-fe8887863b75";
    exists = false;
    await f.controller.save();
    assert.match(f.state.error, /Identity no longer exists/u);
    assert.deepEqual(f.calls.set.map(call => call[2].identityId), []);
    exists = true;
    await f.controller.save();
    assert.deepEqual(f.calls.set.map(call => call[2].identityId), [owner]);
});
