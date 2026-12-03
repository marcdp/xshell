import assert from "node:assert/strict";
import test from "node:test";

import KeyPage from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/pages/preferences/secrets-key.js";

const key = {
    id:"key-id", name:"Signing", label:"Document signing", description:"Document signing key", algorithm:"ECDSA", namedCurve:"P-256",
    usages:["sign", "verify"], fingerprint:"f".repeat(64), publicKey:"ZXhhbXBsZQ==",
    createdAt:"2026-01-01T00:00:00.000Z", modifiedAt:"2026-01-02T00:00:00.000Z", revision:2
};

function createPage({keyName = "", status = "unlocked"} = {}) {
    // Capture service and navigation calls and simulate vault status changes.
    const state = {...structuredClone(KeyPage.state), keyName};
    const calls = {get:[], create:[], update:[], rename:[], close:[]};
    const secrets = {
        status,
        async ready() { return this.status; },
        async getKeyInfo(name) { calls.get.push(name); return name === key.name ? key : undefined; },
        async createKey(...args) { calls.create.push(args); },
        async updateKey(...args) { calls.update.push(args); },
        async renameKey(...args) { calls.rename.push(args); }
    };
    let onStatusChanged;
    const controller = KeyPage.controller({
        state, secrets, bus:{},
        page:{async close(...args) { calls.close.push(args); }},
        events:{on(target, event, listener) {
            assert.equal(event, "secrets:status-changed");
            onStatusChanged = listener;
        }}
    });
    return {
        state, secrets, calls, controller,
        changeStatus(status) {
            secrets.status = status;
            onStatusChanged({detail:{status}});
        }
    };
}

test("Key editor generates a Key only on valid submission and closes without a result", async () => {
    const {state, calls, controller} = createPage();
    await controller.load();
    assert.equal(state.ready, true);
    assert.equal(state.editing, false);
    assert.deepEqual(calls.get, []);
    assert.deepEqual(calls.create, []);
    assert.match(KeyPage.template, /label="Algorithm" value="ECDSA" readonly/u);
    assert.match(KeyPage.template, /label="Named curve" value="P-256" readonly/u);

    state.name = " ";
    await controller.save();
    assert.match(state.error, /name is required/u);
    assert.deepEqual(calls.create, []);
    Object.assign(state, {name:"New-Signing", label:"Signing label", description:"Description"});
    await controller.save();
    assert.deepEqual(calls.create, [["New-Signing", {label:"Signing label", description:"Description"}]]);
    assert.deepEqual(calls.close, [[]]);
    assert.equal(state.name, "");
    assert.equal(state.description, "");
});

test("Key editor shows public metadata and updates only the changed fields", async () => {
    const {state, calls, controller} = createPage({keyName:key.name});
    await controller.load();
    assert.deepEqual(calls.get, [key.name]);
    assert.equal(state.editing, true);
    assert.equal(state.name, key.name);
    assert.equal(state.label, key.label);
    assert.equal(state.description, key.description);
    assert.equal(state.publicKey, key.publicKey);
    assert.equal(state.fingerprint, key.fingerprint);
    assert.equal(state.createdDisplay, new Date(key.createdAt).toLocaleString());
    assert.equal(state.modifiedDisplay, new Date(key.modifiedAt).toLocaleString());
    assert.equal(state.revision, key.revision);
    assert.equal(Object.hasOwn(state, "privateKey"), false);
    assert.match(KeyPage.template, /<x-code x-prop:value="state.publicKey" wrap>/u);
    state.label = "";
    await controller.save();
    assert.deepEqual(calls.create, []);
    assert.deepEqual(calls.rename, []);
    assert.deepEqual(calls.update, [[key.name, {label:""}]]);
    assert.deepEqual(calls.close, [[]]);
    assert.equal(state.publicKey, "");
    assert.equal(state.fingerprint, "");
});

test("Key editor renames without rewriting unchanged metadata", async () => {
    for (const name of [key.name, "new-name"]) {
        const {state, calls, controller} = createPage({keyName:key.name});
        await controller.load();
        state.name = name;
        assert.equal(state.keyName, key.name);
        await controller.save();
        assert.deepEqual(calls.update, []);
        assert.deepEqual(calls.rename, name === key.name ? [] : [[key.name, name]]);
        assert.deepEqual(calls.close, [[]]);
    }
});

test("Key editor reports duplicate names and retries a partial save without rewriting metadata", async () => {
    const {state, secrets, calls, controller} = createPage({keyName:key.name});
    await controller.load();
    const renameKey = secrets.renameKey;
    secrets.renameKey = async (...args) => { await renameKey(...args); throw new Error("A key with that name already exists."); };
    Object.assign(state, {name:"duplicate", description:"Saved description"});
    await controller.save();
    assert.match(state.error, /changes were saved under 'Signing'.*rename failed.*already exists/u);
    assert.deepEqual(calls.update, [[key.name, {description:"Saved description"}]]);
    assert.deepEqual(calls.rename, [[key.name, "duplicate"]]);
    assert.deepEqual(calls.close, []);
    assert.equal(state.busy, false);

    secrets.renameKey = renameKey;
    state.name = "available";
    await controller.save();
    assert.equal(calls.update.length, 1);
    assert.deepEqual(calls.rename[1], [key.name, "available"]);
    assert.deepEqual(calls.close, [[]]);

    const creation = createPage();
    await creation.controller.load();
    creation.state.name = key.name;
    creation.secrets.createKey = async () => { throw new Error("A key with that name already exists."); };
    await creation.controller.save();
    assert.match(creation.state.error, /already exists/u);
    assert.equal(creation.state.ready, true);
    assert.deepEqual(creation.calls.close, []);
});

test("Key editor Cancel clears the form and keeps vault contents unchanged", async () => {
    for (const keyName of ["", key.name]) {
        const {state, calls, controller} = createPage({keyName});
        await controller.load();
        Object.assign(state, {name:"unsaved", label:"unsaved", description:"unsaved"});
        await controller.cancel();
        await controller.save();
        assert.deepEqual(calls.create, []);
        assert.deepEqual(calls.update, []);
        assert.deepEqual(calls.rename, []);
        assert.deepEqual(calls.close, [[]]);
        for (const field of ["keyName", "name", "label", "description", "fingerprint", "publicKey"]) assert.equal(state[field], "");
        assert.equal(state.ready, false);
    }
});

test("Key editor requires an unlocked vault and reports missing records", async () => {
    const locked = createPage({keyName:key.name, status:"locked"});
    await locked.controller.load();
    assert.deepEqual(locked.calls.get, []);
    assert.equal(locked.state.ready, false);
    assert.match(locked.state.error, /vault is locked/u);

    const missing = createPage({keyName:"missing"});
    await missing.controller.load();
    assert.match(missing.state.error, /not found/u);
    assert.equal(missing.state.ready, false);
    await missing.controller.cancel();
    assert.deepEqual(missing.calls.close, [[]]);
});

test("Key editor discards late loads after lock, close, or unload", async () => {
    for (const invalidate of ["lock", "close", "unload"]) {
        const {state, secrets, calls, controller, changeStatus} = createPage({keyName:key.name});
        const started = Promise.withResolvers();
        const pending = Promise.withResolvers();
        secrets.getKeyInfo = () => { started.resolve(); return pending.promise; };
        const load = controller.load();
        await started.promise;
        if (invalidate === "lock") {
            changeStatus("locked");
            changeStatus("unlocked");
        } else if (invalidate === "close") await controller.cancel();
        else controller.unload();
        pending.resolve(key);
        await load;

        assert.equal(state.ready, false);
        assert.equal(state.publicKey, "");
        assert.equal(state.label, "");
        if (invalidate === "lock") assert.match(state.error, /reopen the editor/u);
        await controller.save();
        assert.deepEqual(calls.update, []);
    }
});

test("Key editor suppresses duplicate submissions and skips rename after locking mid-save", async () => {
    const {state, secrets, calls, controller, changeStatus} = createPage({keyName:key.name});
    await controller.load();
    const pending = Promise.withResolvers();
    const updateKey = secrets.updateKey;
    secrets.updateKey = (...args) => { void updateKey(...args); return pending.promise; };
    Object.assign(state, {name:"new-name", label:"Updated label"});
    const save = controller.save();
    await controller.save();
    assert.deepEqual(calls.update, [[key.name, {label:"Updated label"}]]);
    changeStatus("locked");
    changeStatus("unlocked");
    pending.resolve();
    await save;

    assert.deepEqual(calls.rename, []);
    assert.deepEqual(calls.close, []);
    assert.equal(state.busy, false);
    assert.equal(state.description, "");
    assert.match(state.error, /reopen the editor/u);
});

test("Key editor discards an in-flight create result after unload and permits retry after storage failure", async () => {
    const {state, secrets, calls, controller} = createPage();
    await controller.load();
    state.name = "New key";
    secrets.createKey = async () => { throw new Error("Storage unavailable."); };
    await controller.save();
    assert.match(state.error, /Storage unavailable/u);
    assert.equal(state.busy, false);
    assert.equal(state.name, "New key");

    const pending = Promise.withResolvers();
    secrets.createKey = () => pending.promise;
    const save = controller.save();
    controller.unload();
    pending.resolve(key);
    await save;
    assert.deepEqual(calls.close, []);
    assert.equal(state.ready, false);
    assert.equal(state.name, "");
});
