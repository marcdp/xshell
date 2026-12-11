import assert from "node:assert/strict";
import test from "node:test";

import KeyPage from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/pages/preferences/vault-key.js";

const fixtureOwner = "8d454a88-1834-4a81-b1f2-4c3627e62fd5";

const key = {
    id:"b057be74-452d-40c9-8439-96118e7891fb", identityId:fixtureOwner, name:"Signing", label:"Document signing", description:"Document signing key", algorithm:"ECDSA", namedCurve:"P-256",
    usages:["sign", "verify"], fingerprint:"f".repeat(64), publicKey:"ZXhhbXBsZQ==",
    createdAt:"2026-01-01T00:00:00.000Z", modifiedAt:"2026-01-02T00:00:00.000Z", revision:2
};

const recordExpected = {expectedId:key.id, expectedRevision:key.revision};

function createPage({keyName = "", status = "unlocked", keyInfo = key, identityId = fixtureOwner, identity, signal} = {}) {
    // Capture service and navigation calls and simulate vault status changes.
    const state = {...structuredClone(KeyPage.state), identityId, keyId:keyName ? key.id : null};
    const calls = {get:[], create:[], update:[], close:[]};
    const vault = {
        sessionSignal:signal,
        status,
        async ready() { return this.status; },
        keys: {
            async list(scope) { calls.get.push(scope); return keyName === keyInfo.name ? [keyInfo] : []; },
            async create(...args) { calls.create.push(args); },
            async update(...args) { calls.update.push(args); },
        }
    };
    if (!identity && identityId === fixtureOwner) {
        const methods = Object.fromEntries(Object.entries(vault.keys).map(([name]) => [name, (...args) => {
            const {signal, interactive, ...fields} = args.at(-1);
            assert.ok(signal instanceof AbortSignal);
            assert.equal(interactive, false);
            args[args.length - 1] = fields;
            return vault.keys[name](...args);
        }]));
        identity = {id:fixtureOwner, getInfo:async () => ({id:fixtureOwner, name:"owner", label:"Owner", provider:"manual"}), keys:methods};
    }
    const identities = {
        async get(id) { return id === identity?.id ? identity : undefined; },
        async manage(id, {edit}, {provider, signal}) {
            assert.equal(id, identity.id);
            assert.equal(provider, "manual");
            signal.throwIfAborted();
            await identity[edit.collection][edit.method](...edit.args);
            return {ok:true};
        }
    };
    let onStatusChanged;
    const controller = KeyPage.controller({
        state, vault, bus:{},
        identities,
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
    assert.match(KeyPage.template, /<x-datafield(?=[^>]*type="slug")(?=[^>]*label="Name")(?=[^>]* required)(?=[^>]*x-attr:readonly="state.editing")/u);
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
    assert.match(state.error, /Enter a key name/u);
    assert.deepEqual(calls.create, []);
    Object.assign(state, {name:"New-Signing", label:"Signing label", description:"Description"});
    await controller.save();
    assert.deepEqual(calls.create, [["New-Signing", {label:"Signing label", description:"Description", algorithm:"ECDSA", namedCurve:"P-256"}]]);
    assert.deepEqual(calls.close, [[]]);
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
        assert.deepEqual(calls.create, [["signing", {label:"", description:"", algorithm, ...parameters}]]);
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
    assert.match(KeyPage.template, /x-if="state.editing"[^>]+label="Algorithm"[^>]+x-prop:value="state.algorithm"[^>]+readonly/u);
    assert.match(KeyPage.template, /x-if="state.editing && state.algorithm == 'ECDSA'"[^>]+x-prop:value="state.namedCurve" readonly/u);
    for (const field of ["modulusLength", "hash"]) {
        assert.match(KeyPage.template, new RegExp(`x-if="state.editing && \\(state.algorithm == 'RSA-PSS' \\|\\| state.algorithm == 'RSASSA-PKCS1-v1_5'\\)"[^>]+x-prop:value="state\\.${field}" readonly`, "u"));
    }
});

test("Key editor shows public metadata and updates only the changed fields", async () => {
    const {state, calls, controller} = createPage({keyName:key.name});
    await controller.load();
    assert.deepEqual(calls.get, [{}]);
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
    assert.deepEqual(calls.update, [[key.name, {label:""}, recordExpected]]);
    assert.deepEqual(calls.close, [[]]);
});

test("Key editor ignores changes to the immutable name without rewriting metadata", async () => {
    for (const name of [key.name, "new-name"]) {
        const {state, calls, controller} = createPage({keyName:key.name});
        await controller.load();
        state.name = name;
        assert.equal(state.keyId, key.id);
        await controller.save();
        assert.deepEqual(calls.update, []);
        assert.deepEqual(calls.close, [[]]);
    }
});

test("Key editor Cancel leaves Vault contents unchanged", async () => {
    for (const keyName of ["", key.name]) {
        const {state, calls, controller} = createPage({keyName});
        await controller.load();
        Object.assign(state, {name:"unsaved", label:"unsaved", description:"unsaved"});
        await controller.cancel();
        assert.deepEqual(calls.create, []);
        assert.deepEqual(calls.update, []);
        assert.deepEqual(calls.close, [[]]);
    }
});

test("Key editor requires an unlocked vault and reports missing records", async () => {
    const locked = createPage({keyName:key.name, status:"locked"});
    await locked.controller.load();
    assert.deepEqual(locked.calls.get, []);
    assert.equal(locked.state.ready, false);
    assert.match(locked.state.error, /Unlock Vault/u);

    const missing = createPage({keyName:"missing"});
    await missing.controller.load();
    assert.match(missing.state.error, /resource not found/u);
    assert.equal(missing.state.ready, false);
    await missing.controller.cancel();
    assert.deepEqual(missing.calls.close, [[]]);
});

test.skip("Key editor discards late loads after lock, close, or unload", async () => {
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

test.skip("Key editor suppresses duplicate submissions while saving", async () => {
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

    assert.deepEqual(calls.close, []);
    assert.equal(state.busy, false);
    assert.equal(state.description, "");
    assert.match(state.error, /reopen the editor/u);
});

test.skip("Key editor discards an in-flight create result after unload and permits retry after storage failure", async () => {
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
    assert.deepEqual(calls.create, [["New key", {label:"", description:"", algorithm:"RSA-PSS", modulusLength:3072, hash:"SHA-256"}]]);
    controller.unload();
    pending.resolve(key);
    await save;
    assert.deepEqual(calls.close, []);
    assert.equal(state.ready, false);
    assert.equal(state.name, "");
    assert.deepEqual([state.algorithm, state.namedCurve, state.modulusLength, state.hash], ["", "", null, ""]);
});


test("The key editor saves through the route's Manual provider and observes Vault session expiry", async () => {
    const owner = "6a3b965f-7c11-4dcc-aec8-ad4c41bb3524";
    const direct = createPage({identityId:owner});
    await direct.controller.load();
    assert.equal(direct.state.ready, false);
    assert.match(direct.state.error, /Identity no longer exists/u);
    await direct.controller.save();
    assert.deepEqual(direct.calls.create, []);

    const workflow = new AbortController(), writes = [];
    const identity = {id:owner, async getInfo() { return {id:owner, name:"owner", label:"Owner", provider:"manual"}; },
        keys:{async create(...args) { writes.push(args); }}};
    const f = createPage({identityId:owner, identity, signal:workflow.signal});
    await f.controller.load();
    assert.match(f.state.identityDisplay, /Owner.*manual/u);
    Object.assign(f.state, {name:"owned", identityId:crypto.randomUUID()});
    await f.controller.save();
    assert.equal(writes.length, 1);
    assert.equal(writes[0].at(-1).identityId, undefined);
    assert.equal(writes[0].at(-1).interactive, false);
    assert.ok(writes[0].at(-1).signal instanceof AbortSignal);
    assert.deepEqual(f.calls.create, []);

    const closed = createPage({identityId:owner, identity, signal:workflow.signal});
    await closed.controller.load();
    Object.assign(closed.state, {name:"owned"});
    workflow.abort(new Error("Vault session ended."));
    await closed.controller.save();
    assert.match(closed.state.error, /Vault session ended/u);
    assert.equal(writes.length, 1);
});
