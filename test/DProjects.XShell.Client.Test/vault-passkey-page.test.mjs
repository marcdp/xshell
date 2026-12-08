import assert from "node:assert/strict";
import test from "node:test";

import PasskeyPage from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/pages/preferences/vault-passkey.js";

const registration = {id:"passkey-id", label:"Laptop", description:"Work computer",
    createdAt:"2026-01-01T00:00:00.000Z", modifiedAt:"2026-01-02T10:00:00.000Z", revision:2, registration:"a".repeat(64)};

function createPage({passkeyId = "", status = "unlocked", context, sessionSignal} = {}) {
    // Record enrollment, metadata edits, and dialog closure independently.
    const state = {...structuredClone(PasskeyPage.state), passkeyId};
    const calls = {listPasskeys:0, addPasskey:[], updatePasskey:[], close:[]};
    const vault = {
        status, sessionSignal,
        async ready() { return this.status; },
        passkeys: {
            async list() { calls.listPasskeys++; return [registration]; },
            async add(options) { calls.addPasskey.push(options); },
            async update(...args) { calls.updatePasskey.push(args); }
        }
    };
    let onStatusChanged;
    const controller = PasskeyPage.controller({
        state, vault,
        page:{context, async close(result) { calls.close.push(result); }},
        bus:{},
        events:{on(target, event, listener) { onStatusChanged = listener; }}
    });
    return {
        state, vault, calls, controller,
        changeStatus(status) {
            vault.status = status;
            onStatusChanged({detail:{status}});
        }
    };
}

function mockWebAuthn(t, {secure = true, create = true, get = true} = {}) {
    // Expose only the browser capabilities needed by the editor.
    for (const [key, value] of Object.entries({
        isSecureContext:secure,
        navigator:{credentials:{create:create ? async () => {} : undefined, get:get ? async () => {} : undefined}}
    })) {
        const original = Object.getOwnPropertyDescriptor(globalThis, key);
        Object.defineProperty(globalThis, key, {configurable:true, value});
        t.after(() => {
            if (original) Object.defineProperty(globalThis, key, original);
            else delete globalThis[key];
        });
    }
}

test("passkey editor keeps the master password populated during enrollment and clears it on success", async t => {
    mockWebAuthn(t);
    const {state, vault, calls, controller} = createPage();
    await controller.load();
    assert.match(PasskeyPage.template, /descriptions are stored as plaintext local metadata/u);
    assert.match(PasskeyPage.template, /type="slug" label="ID"[^>]*x-attr:required="!state\.editing"/u);

    state.label = "  Tablet  ";
    state.description = "Travel device";
    await controller.save();
    assert.match(state.error, /Passkey ID is required/u);
    state.id = "travel-tablet";
    await controller.save();
    assert.match(state.error, /master password/u);
    state.password = "master password";

    const pending = Promise.withResolvers();
    const addPasskey = vault.passkeys.add;
    vault.passkeys.add = options => { addPasskey(options); return pending.promise; };
    const save = controller.save();
    assert.equal(state.busy, true);
    assert.equal(state.password, "master password");
    await controller.save();
    assert.deepEqual(calls.addPasskey, [{id:"travel-tablet", label:"Tablet", description:"Travel device", password:"master password"}]);
    pending.resolve();
    await save;

    assert.equal(state.password, "");
    assert.deepEqual(calls.close, [undefined]);
});

test("passkey editor loads the immutable ID and updates the label and description", async () => {
    const {state, calls, controller} = createPage({passkeyId:registration.id});
    await controller.load();
    assert.equal(calls.listPasskeys, 1);
    assert.equal(state.id, registration.id);
    assert.equal(state.label, "Laptop");
    assert.equal(state.description, "Work computer");
    assert.equal(state.createdDisplay, new Date(registration.createdAt).toLocaleString());
    assert.equal(state.modifiedDisplay, new Date(registration.modifiedAt).toLocaleString());
    assert.equal(state.revision, registration.revision);
    for (const label of ["Created", "Modified", "Revision"]) {
        assert.match(PasskeyPage.template, new RegExp(`<x-datafield x-if="state.editing"[^>]+label="${label}" readonly`));
    }
    assert.match(PasskeyPage.template, /label="ID"[^>]*x-attr:disabled="state\.busy \|\| state\.editing"/u);
    state.id = "different-id";
    state.label = "Workstation";
    state.description = "Primary workstation";

    await controller.save();

    assert.deepEqual(calls.addPasskey, []);
    assert.deepEqual(calls.updatePasskey, [[registration.id, {label:"Workstation", description:"Primary workstation"},
        {expectedRegistration:registration.registration, expectedRevision:registration.revision}]]);
    assert.deepEqual(calls.close, [undefined]);
    assert.deepEqual([state.createdDisplay, state.modifiedDisplay, state.revision], ["", "", null]);
});

test("passkey editor rejects a replaced row on delayed navigation and a replaced session before save", async () => {
    const navigation = createPage({passkeyId:registration.id, context:{passkey:{...registration, registration:"b".repeat(64)}}});
    await navigation.controller.load();
    assert.equal(navigation.state.ready, false);
    assert.match(navigation.state.error, /registration changed/u);
    await navigation.controller.save();
    assert.deepEqual(navigation.calls.updatePasskey, []);

    const session = new AbortController();
    const page = createPage({passkeyId:registration.id, sessionSignal:session.signal});
    await page.controller.load();
    page.state.description = "Unsaved";
    session.abort();
    page.vault.sessionSignal = new AbortController().signal;
    await page.controller.save();
    assert.deepEqual(page.calls.updatePasskey, []);
    assert.equal(page.state.description, "");
    assert.match(page.state.error, /reopen the editor/iu);
});

for (const capabilities of [{secure:false}, {create:false}, {get:false}]) {
    test(`passkey editor blocks enrollment when ${Object.keys(capabilities)[0]} support is missing`, async t => {
        mockWebAuthn(t, capabilities);
        const {state, calls, controller} = createPage();
        await controller.load();
        assert.equal(state.ready, false);
        assert.match(state.error, /secure origin and WebAuthn/u);
        await controller.save();
        assert.deepEqual(calls.addPasskey, []);
        await controller.cancel();
        assert.deepEqual(calls.close, [undefined]);
    });
}

test("passkey editor reports enrollment failure and keeps nonsensitive input available for retry", async t => {
    mockWebAuthn(t);
    const {state, vault, calls, controller} = createPage();
    await controller.load();
    Object.assign(state, {id:"tablet", label:"Tablet", description:"Travel device", password:"mistyped password"});
    const pending = Promise.withResolvers();
    vault.passkeys.add = () => pending.promise;
    const save = controller.save();
    assert.equal(state.password, "mistyped password");
    pending.reject(new Error("The master password is incorrect."));
    await save;

    assert.match(state.error, /master password is incorrect/u);
    assert.equal(state.password, "");
    assert.equal(state.label, "Tablet");
    assert.equal(state.description, "Travel device");
    assert.equal(state.busy, false);
    assert.deepEqual(calls.close, []);
});

test("passkey editor requires an unlocked vault before reading a registration", async () => {
    const {state, calls, controller} = createPage({passkeyId:registration.id, status:"locked"});
    await controller.load();
    assert.equal(calls.listPasskeys, 0);
    assert.equal(state.ready, false);
    assert.match(state.error, /vault is locked/u);
});

test("passkey editor clears the form on lock and ignores a late enrollment result", async t => {
    mockWebAuthn(t);
    const {state, vault, calls, controller, changeStatus} = createPage();
    await controller.load();
    const enrollment = Promise.withResolvers();
    vault.passkeys.add = () => enrollment.promise;
    Object.assign(state, {id:"tablet", label:"Tablet", description:"Travel device", password:"master password"});
    const save = controller.save();

    changeStatus("locked");
    assert.equal(state.password, "");
    changeStatus("unlocked");
    enrollment.resolve();
    await save;

    assert.equal(state.password, "");
    assert.equal(state.id, "");
    assert.equal(state.description, "");
    assert.equal(state.ready, false);
    assert.match(state.error, /reopen the editor/u);
    assert.deepEqual(calls.close, []);
    await controller.cancel();
    assert.deepEqual(calls.close, [undefined]);
});

test("passkey editor ignores a metadata update finishing after an external lock", async () => {
    const {state, vault, calls, controller, changeStatus} = createPage({passkeyId:registration.id});
    await controller.load();
    const update = Promise.withResolvers();
    vault.passkeys.update = () => update.promise;
    state.description = "Updated description";
    const save = controller.save();
    changeStatus("locked");
    update.reject(new Error("Vault was locked during the operation."));
    await save;

    assert.equal(state.label, "");
    assert.equal(state.description, "");
    assert.match(state.error, /reopen the editor/u);
    assert.deepEqual(calls.close, []);
});

test("passkey editor clears the password on cancel or unload and ignores late completion", async t => {
    mockWebAuthn(t);
    for (const cancel of [false, true]) {
        const {state, vault, calls, controller} = createPage();
        await controller.load();
        const enrollment = Promise.withResolvers();
        vault.passkeys.add = () => enrollment.promise;
        Object.assign(state, {id:"tablet", label:"Tablet", password:"master password"});
        const save = controller.save();
        if (cancel) await controller.cancel();
        else controller.unload();
        assert.equal(state.password, "");
        enrollment.resolve();
        await save;

        assert.equal(state.password, "");
        assert.equal(state.ready, false);
        assert.deepEqual(calls.close, cancel ? [undefined] : []);
    }
});
