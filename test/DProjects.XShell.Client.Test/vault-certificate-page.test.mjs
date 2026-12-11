import assert from "node:assert/strict";
import test from "node:test";

import CertificatePage from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/pages/preferences/vault-certificate.js";

const fixtureOwner = "8d454a88-1834-4a81-b1f2-4c3627e62fd5";

const original = {
    id:"b1be49d5-0013-40c2-b9dd-f838b3d975f5", identityId:fixtureOwner, name:"company", label:"CA", description:"Original details", type:"public", format:"der", fileName:"original.cer",
    size:4, fingerprint:"a".repeat(64), createdAt:"2026-01-01T00:00:00.000Z", modifiedAt:"2026-01-02T00:00:00.000Z", revision:2
};

const expected = {expectedId:original.id, expectedRevision:original.revision};

function createEditor(certificateName = "", {identityId = fixtureOwner, identity, signal} = {}) {
    // Record calls at the local file, Vault, and Page boundaries.
    const state = {...structuredClone(CertificatePage.state), identityId, certificateId:certificateName ? original.id : null};
    const calls = {getInfo:[], import:[], update:[], close:0};
    const vault = {
        sessionSignal:signal,
        status:"unlocked",
        async ready() { return this.status; },
        certificates:{
            async list(scope) { calls.getInfo.push(scope); return certificateName === original.name ? [original] : []; },
            async import(name, data, options) { calls.import.push({name, data:data.slice(), options}); },
            async update(name, metadata, scope) { calls.update.push({name, metadata, scope}); },
            async export() { assert.fail("Editing must not export file data."); }
        }
    };
    if (!identity && identityId === fixtureOwner) {
        const methods = Object.fromEntries(Object.entries(vault.certificates).map(([name]) => [name, (...args) => {
            const {signal, interactive, ...fields} = args.at(-1);
            assert.ok(signal instanceof AbortSignal);
            assert.equal(interactive, false);
            args[args.length - 1] = fields;
            return vault.certificates[name](...args);
        }]));
        identity = {id:fixtureOwner, getInfo:async () => ({id:fixtureOwner, name:"owner", label:"Owner", provider:"manual"}), certificates:methods};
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
    const controller = CertificatePage.controller({
        state, vault, identities, page:{context:certificateName ? {resource:original} : {}, async close() { calls.close++; }},
        events:{on(bus, name, listener) {
            if (name !== "vault:status-changed") return;
            onStatusChanged = listener;
        }},
        temp:{async upload() { assert.fail("Certificate file must stay local."); }}
    });
    return {state, calls, vault, controller, lock() {
        vault.status = "locked";
        onStatusChanged({detail:{status:"locked"}});
    }};
}

function pickFile(controller, file) {
    // Feed the native file-input event shape into the picker handler.
    const input = {value:file.name, files:[file]};
    controller.selectFile({event:{currentTarget:input}});
    return input;
}

test("certificate editor imports a local personal file on Save and clears the original buffer", async () => {
    assert.match(CertificatePage.template, /<x-datafield(?=[^>]*type="slug")(?=[^>]*label="Name")(?=[^>]* required)(?=[^>]*x-attr:readonly="state.editing")/u);
    const {state, calls, controller} = createEditor();
    await controller.load();
    assert.equal(state.ready, true);
    assert.deepEqual(calls.getInfo, []);
    assert.match(CertificatePage.template, /<input type="file"[^>]+x-on:change="selectFile"/u);
    assert.doesNotMatch(CertificatePage.template, /<x-datafield[^>]*type="file"|password/u);
    Object.assign(state, {name:"signing", type:"personal", label:"Work", description:"Local copy"});
    const bytes = Uint8Array.of(255, 0, 3, 5);
    let reads = 0;
    const input = pickFile(controller, {
        name:"original.pfx", size:bytes.length,
        async arrayBuffer() { reads++; return bytes.buffer; }
    });
    assert.equal(reads, 0);
    assert.equal(Object.values(state).some(value => value === input.files[0]), false);
    await controller.save();
    assert.equal(reads, 1);
    assert.deepEqual(calls.import, [{
        name:"signing", data:Uint8Array.of(255, 0, 3, 5),
        options:{type:"personal", format:"pkcs12", fileName:"original.pfx", label:"Work", description:"Local copy"}
    }]);
    assert.deepEqual(bytes, new Uint8Array(4));
    assert.equal(calls.close, 1);
});

test("certificate editor validates size before reading and can retry a failed public import", async () => {
    const {state, calls, controller, vault} = createEditor();
    await controller.load();
    state.name = "ca";
    state.format = "der";
    await controller.save();
    assert.match(state.error, /Select a certificate file/u);
    pickFile(controller, {
        name:"large.der", size:10 * 1024 * 1024 + 1,
        async arrayBuffer() { assert.fail("Oversize file was read."); }
    });
    await controller.save();
    assert.match(state.error, /10 MiB/u);

    const bytes = Uint8Array.of(1, 0, 5);
    const input = pickFile(controller, new File([bytes], "local.cer"));
    const importFile = vault.certificates.import;
    vault.certificates.import = async () => { throw new Error("Duplicate name."); };
    await controller.save();
    assert.equal(state.error, "Duplicate name.");
    assert.equal(state.busy, false);
    assert.equal(input.value, "local.cer");
    vault.certificates.import = importFile;
    await controller.save();
    assert.deepEqual(calls.import, [{
        name:"ca", data:bytes, options:{type:"public", format:"der", fileName:"local.cer", label:"", description:""}
    }]);
    assert.equal(calls.close, 1);
});

test("certificate editor displays immutable metadata and updates descriptive fields by the original name", async () => {
    const {state, calls, controller} = createEditor(original.name);
    await controller.load();
    assert.equal(state.editing, true);
    assert.deepEqual(calls.getInfo, [{}]);
    for (const field of ["fileName", "size", "fingerprint", "revision"]) assert.equal(state[field], original[field]);
    assert.equal(state.typeDisplay, "Public");
    assert.equal(state.formatDisplay, "DER");
    assert.ok(state.createdDisplay);
    assert.ok(state.modifiedDisplay);

    Object.assign(state, {name:"new-name", label:"Updated label"});
    await controller.save();
    assert.deepEqual(calls.update, [{name:original.name, metadata:{label:"Updated label"}, scope:expected}]);
    assert.equal(calls.close, 1);
});

test("certificate editor cancellation releases the selection without reading or writing", async () => {
    const {state, calls, controller} = createEditor();
    await controller.load();
    state.name = "cancelled";
    const input = pickFile(controller, {
        name:"original.der", size:4,
        async arrayBuffer() { assert.fail("Cancelled file was read."); }
    });
    await controller.cancel();
    assert.deepEqual(calls.import, []);
    assert.equal(calls.close, 1);
});

for (const interruption of ["lock", "unload"]) {
    test.skip("certificate editor discards a pending local read on " + interruption, async () => {
        const {state, calls, controller, lock} = createEditor();
        await controller.load();
        state.name = "late";
        const pending = Promise.withResolvers();
        let reads = 0;
        const input = pickFile(controller, {
            name:"late.pem", size:2, arrayBuffer() { reads++; return pending.promise; }
        });
        const saving = controller.save();
        await controller.save();
        await controller.cancel();
        assert.equal(reads, 1);
        assert.equal(calls.close, 0);
        if (interruption === "lock") lock();
        else controller.unload();
            const bytes = Uint8Array.of(2, 4);
        pending.resolve(bytes.buffer);
        await saving;
        assert.deepEqual(bytes, new Uint8Array(2));
        assert.deepEqual(calls.import, []);
        assert.equal(state.ready, false);
        });
}


test("The certificate editor saves through the route's Manual provider and observes Vault session expiry", async () => {
    const owner = "6a3b965f-7c11-4dcc-aec8-ad4c41bb3524";
    const direct = createEditor("", {identityId:owner});
    await direct.controller.load();
    assert.equal(direct.state.ready, false);
    assert.match(direct.state.error, /Identity no longer exists/u);
    await direct.controller.save();
    assert.deepEqual(direct.calls.import, []);

    const workflow = new AbortController(), writes = [];
    const identity = {id:owner, async getInfo() { return {id:owner, name:"owner", label:"Owner", provider:"manual"}; },
        certificates:{async import(...args) { writes.push(args); }}};
    const f = createEditor("", {identityId:owner, identity, signal:workflow.signal});
    await f.controller.load();
    assert.match(f.state.identityDisplay, /Owner.*manual/u);
    Object.assign(f.state, {name:"owned", identityId:crypto.randomUUID()});
    pickFile(f.controller, new File([Uint8Array.of(48, 1, 0)], "test.pem"));
    await f.controller.save();
    assert.equal(writes.length, 1);
    assert.equal(writes[0].at(-1).identityId, undefined);
    assert.equal(writes[0].at(-1).interactive, false);
    assert.ok(writes[0].at(-1).signal instanceof AbortSignal);
    assert.deepEqual(f.calls.import, []);

    const closed = createEditor("", {identityId:owner, identity, signal:workflow.signal});
    await closed.controller.load();
    Object.assign(closed.state, {name:"owned"});
    workflow.abort(new Error("Vault session ended."));
    await closed.controller.save();
    assert.match(closed.state.error, /Vault session ended/u);
    assert.equal(writes.length, 1);
});
