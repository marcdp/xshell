import assert from "node:assert/strict";
import test from "node:test";

import KeyPage from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/pages/preferences/vault-key.js";

const key = {
    id:"b057be74-452d-40c9-8439-96118e7891fb", identityId:null, name:"Signing", label:"Document signing", description:"Document signing key", algorithm:"ECDSA", namedCurve:"P-256",
    usages:["sign", "verify"], fingerprint:"f".repeat(64), publicKey:"ZXhhbXBsZQ==",
    createdAt:"2026-01-01T00:00:00.000Z", modifiedAt:"2026-01-02T00:00:00.000Z", revision:2
};

const recordExpected = {identityId:null, expectedId:key.id, expectedRevision:key.revision};
const afterUpdate = {...recordExpected, expectedRevision:key.revision + 1};

function createPage({keyName = "", status = "unlocked", keyInfo = key} = {}) {
    // Capture service and navigation calls and simulate vault status changes.
    const state = {...structuredClone(KeyPage.state), keyId:keyName ? key.id : null};
    const calls = {get:[], create:[], update:[], rename:[], close:[]};
    const vault = {
        status,
        async ready() { return this.status; },
        keys: {
            async getInfo(name) { calls.get.push(name); return name === keyInfo.name ? keyInfo : undefined; },
            async create(...args) { calls.create.push(args); },
            async update(...args) { calls.update.push(args); },
            async rename(...args) { calls.rename.push(args); }
        }
    };
    let onStatusChanged;
    const controller = KeyPage.controller({
        state, vault, bus:{},
        identities:{async list() { return []; }},
        page:{context:keyName ? {resource:{...key, name:keyName}} : {}, async close(...args) { calls.close.push(args); }},
        events:{on(target, event, listener) {
            if (event !== "vault:status-changed") return;
            onStatusChanged = listener;
        }}
    });
    return {
        state, vault, calls, controller,
        changeStatus(status) {
            vault.status = status;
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
    assert.equal(state.algorithm, "ECDSA");
    assert.equal(state.namedCurve, "P-256");
    assert.deepEqual(state.algorithms.map(option => option.value),
        ["ECDSA", "Ed25519", "RSA-PSS", "RSASSA-PKCS1-v1_5", "ML-DSA-44", "ML-DSA-65", "ML-DSA-87"]);
    assert.deepEqual(state.curves.map(option => option.value), ["P-256", "P-384", "P-521"]);
    assert.equal(state.modulusLength, "3072");
    assert.equal(state.hash, "SHA-256");
    assert.deepEqual(state.modulusLengths.map(option => option.value), ["2048", "3072", "4096"]);
    assert.deepEqual(state.hashes.map(option => option.value), ["SHA-256", "SHA-384", "SHA-512"]);
    assert.match(KeyPage.template, /x-if="!state.editing" type="select" label="Algorithm"/u);
    for (const [field, condition] of [
        ["Named curve", "state.algorithm == 'ECDSA'"],
        ["Key size", "(state.algorithm == 'RSA-PSS' || state.algorithm == 'RSASSA-PKCS1-v1_5')"],
        ["Hash algorithm", "(state.algorithm == 'RSA-PSS' || state.algorithm == 'RSASSA-PKCS1-v1_5')"]
    ]) {
        assert.ok(KeyPage.template.includes(`x-if="!state.editing && ${condition}" type="select" label="${field}"`));
    }

    state.name = " ";
    await controller.save();
    assert.match(state.error, /name is required/u);
    assert.deepEqual(calls.create, []);
    Object.assign(state, {name:"New-Signing", label:"Signing label", description:"Description"});
    await controller.save();
    assert.deepEqual(calls.create, [["New-Signing", {identityId:null, label:"Signing label", description:"Description", algorithm:"ECDSA", namedCurve:"P-256"}]]);
    assert.deepEqual(calls.close, [[]]);
    assert.equal(state.name, "");
    assert.equal(state.description, "");
});

test("Key editor submits only the selected algorithm and applicable parameters", async () => {
    for (const [algorithm, parameters] of [
        ["ECDSA", {namedCurve:"P-521"}],
        ["Ed25519", {}],
        ["RSA-PSS", {modulusLength:4096, hash:"SHA-384"}],
        ["RSASSA-PKCS1-v1_5", {modulusLength:4096, hash:"SHA-384"}],
        ["ML-DSA-44", {}], ["ML-DSA-65", {}], ["ML-DSA-87", {}]
    ]) {
        const {state, calls, controller} = createPage();
        await controller.load();
        // Simulate switching algorithms after other parameter selectors were used.
        Object.assign(state, {name:"signing", algorithm, namedCurve:"P-521", modulusLength:"4096", hash:"SHA-384"});
        await controller.save();
        assert.deepEqual(calls.create, [["signing", {identityId:null, label:"", description:"", algorithm, ...parameters}]]);
    }
});

test("Key editor validates applicable selectors and preserves the form when a browser lacks support", async () => {
    const {state, vault, calls, controller} = createPage();
    await controller.load();
    Object.assign(state, {name:"signing", algorithm:"RSA-PSS", modulusLength:"", hash:""});
    await controller.save();
    assert.match(state.error, /key size/u);
    state.modulusLength = "3072";
    await controller.save();
    assert.match(state.error, /hash algorithm/u);
    assert.deepEqual(calls.create, []);

    for (const algorithm of ["Ed25519", "ML-DSA-65"]) {
        state.algorithm = algorithm;
        const message = `This browser does not support generating ${algorithm} keys.`;
        vault.keys.create = async () => { throw new Error(message); };
        await controller.save();
        assert.equal(state.error, message);
        assert.equal(state.algorithm, algorithm);
    }
    assert.equal(state.ready, true);
    assert.equal(state.busy, false);
    assert.deepEqual(calls.close, []);
});

test("Key editor loads the stored algorithm and shows only its immutable parameters", async () => {
    const {namedCurve, ...base} = key;
    for (const [parameters, expected] of [
        [{algorithm:"ECDSA", namedCurve:"P-384"}, ["P-384", null, ""]],
        [{algorithm:"Ed25519"}, ["", null, ""]],
        [{algorithm:"RSA-PSS", modulusLength:3072, hash:"SHA-512"}, ["", 3072, "SHA-512"]],
        [{algorithm:"RSASSA-PKCS1-v1_5", modulusLength:2048, hash:"SHA-384"}, ["", 2048, "SHA-384"]],
        [{algorithm:"ML-DSA-44"}, ["", null, ""]], [{algorithm:"ML-DSA-65"}, ["", null, ""]], [{algorithm:"ML-DSA-87"}, ["", null, ""]]
    ]) {
        const {state, calls, controller} = createPage({keyName:key.name, keyInfo:{...base, ...parameters}});
        await controller.load();
        assert.equal(state.algorithm, parameters.algorithm);
        assert.deepEqual([state.namedCurve, state.modulusLength, state.hash], expected);
        state.description = "Edited";
        await controller.save();
        assert.deepEqual(calls.update, [[key.name, {description:"Edited"}, recordExpected]]);
        assert.deepEqual(calls.create, []);
    }
    assert.match(KeyPage.template, /x-if="state.editing"[^>]+label="Algorithm"[^>]+x-prop:value="state.algorithm"[^>]+disabled/u);
    assert.match(KeyPage.template, /x-if="state.editing && state.algorithm == 'ECDSA'"[^>]+x-prop:value="state.namedCurve" disabled/u);
    for (const field of ["modulusLength", "hash"]) {
        assert.match(KeyPage.template, new RegExp(`x-if="state.editing && \\(state.algorithm == 'RSA-PSS' \\|\\| state.algorithm == 'RSASSA-PKCS1-v1_5'\\)"[^>]+x-prop:value="state\\.${field}" disabled`, "u"));
    }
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
    assert.deepEqual(calls.update, [[key.name, {label:""}, recordExpected]]);
    assert.deepEqual(calls.close, [[]]);
    assert.equal(state.publicKey, "");
    assert.equal(state.fingerprint, "");
});

test("Key editor renames without rewriting unchanged metadata", async () => {
    for (const name of [key.name, "new-name"]) {
        const {state, calls, controller} = createPage({keyName:key.name});
        await controller.load();
        state.name = name;
        assert.equal(state.keyId, key.id);
        await controller.save();
        assert.deepEqual(calls.update, []);
        assert.deepEqual(calls.rename, name === key.name ? [] : [[key.name, name, recordExpected]]);
        assert.deepEqual(calls.close, [[]]);
    }
});

test("Key editor reports duplicate names and retries a partial save without rewriting metadata", async () => {
    const {state, vault, calls, controller} = createPage({keyName:key.name});
    await controller.load();
    const renameKey = vault.keys.rename;
    vault.keys.rename = async (...args) => { await renameKey(...args); throw new Error("A key with that name already exists."); };
    Object.assign(state, {name:"duplicate", description:"Saved description"});
    await controller.save();
    assert.match(state.error, /changes were saved under 'Signing'.*rename failed.*already exists/u);
    assert.deepEqual(calls.update, [[key.name, {description:"Saved description"}, recordExpected]]);
    assert.deepEqual(calls.rename, [[key.name, "duplicate", afterUpdate]]);
    assert.deepEqual(calls.close, []);
    assert.equal(state.busy, false);

    vault.keys.rename = renameKey;
    state.name = "available";
    await controller.save();
    assert.equal(calls.update.length, 1);
    assert.deepEqual(calls.rename[1], [key.name, "available", afterUpdate]);
    assert.deepEqual(calls.close, [[]]);

    const creation = createPage();
    await creation.controller.load();
    creation.state.name = key.name;
    creation.vault.keys.create = async () => { throw new Error("A key with that name already exists."); };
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
        for (const field of ["name", "label", "description", "fingerprint", "publicKey", "algorithm", "namedCurve", "hash"]) assert.equal(state[field], "");
        assert.equal(state.modulusLength, null);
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
    assert.match(missing.state.error, /removed or changed/u);
    assert.equal(missing.state.ready, false);
    await missing.controller.cancel();
    assert.deepEqual(missing.calls.close, [[]]);
});

test("Key editor discards late loads after lock, close, or unload", async () => {
    for (const invalidate of ["lock", "close", "unload"]) {
        const {state, vault, calls, controller, changeStatus} = createPage({keyName:key.name});
        const started = Promise.withResolvers();
        const pending = Promise.withResolvers();
        vault.keys.getInfo = () => { started.resolve(); return pending.promise; };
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
        assert.deepEqual([state.algorithm, state.namedCurve, state.modulusLength, state.hash], ["", "", null, ""]);
        if (invalidate === "lock") assert.match(state.error, /reopen the editor/u);
        await controller.save();
        assert.deepEqual(calls.update, []);
    }
});

test("Key editor suppresses duplicate submissions and skips rename after locking mid-save", async () => {
    const {state, vault, calls, controller, changeStatus} = createPage({keyName:key.name});
    await controller.load();
    const pending = Promise.withResolvers();
    const updateKey = vault.keys.update;
    vault.keys.update = (...args) => { void updateKey(...args); return pending.promise; };
    Object.assign(state, {name:"new-name", label:"Updated label"});
    const save = controller.save();
    await controller.save();
    assert.deepEqual(calls.update, [[key.name, {label:"Updated label"}, recordExpected]]);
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
    const {state, vault, calls, controller} = createPage();
    await controller.load();
    state.name = "New key";
    vault.keys.create = async () => { throw new Error("Storage unavailable."); };
    await controller.save();
    assert.match(state.error, /Storage unavailable/u);
    assert.equal(state.busy, false);
    assert.equal(state.name, "New key");

    const pending = Promise.withResolvers();
    Object.assign(state, {algorithm:"RSA-PSS", modulusLength:"3072", hash:"SHA-256"});
    vault.keys.create = (...args) => { calls.create.push(args); return pending.promise; };
    const save = controller.save();
    assert.equal(state.busy, true);
    Object.assign(state, {algorithm:"Ed25519", modulusLength:"4096", hash:"SHA-512"});
    await controller.save();
    await Promise.resolve();
    assert.deepEqual(calls.create, [["New key", {identityId:null, label:"", description:"", algorithm:"RSA-PSS", modulusLength:3072, hash:"SHA-256"}]]);
    controller.unload();
    pending.resolve(key);
    await save;
    assert.deepEqual(calls.close, []);
    assert.equal(state.ready, false);
    assert.equal(state.name, "");
    assert.deepEqual([state.algorithm, state.namedCurve, state.modulusLength, state.hash], ["", "", null, ""]);
});
