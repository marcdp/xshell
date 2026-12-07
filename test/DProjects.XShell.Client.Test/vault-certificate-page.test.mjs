import assert from "node:assert/strict";
import test from "node:test";

import CertificatePage from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/pages/preferences/vault-certificate.js";

const original = {
    id:"b1be49d5-0013-40c2-b9dd-f838b3d975f5", identityId:null, name:"company", label:"CA", description:"Original details", type:"public", format:"der", fileName:"original.cer",
    size:4, fingerprint:"a".repeat(64), createdAt:"2026-01-01T00:00:00.000Z", modifiedAt:"2026-01-02T00:00:00.000Z", revision:2
};

const expected = {identityId:null, expectedId:original.id, expectedRevision:original.revision};
const afterUpdate = {...expected, expectedRevision:original.revision + 1};

function createEditor(certificateName = "") {
    // Record calls at the local file, Vault, and Page boundaries.
    const state = {...structuredClone(CertificatePage.state), certificateId:certificateName ? original.id : null};
    const calls = {getInfo:[], import:[], update:[], rename:[], close:0};
    const vault = {
        status:"unlocked",
        async ready() { return this.status; },
        certificates:{
            async getInfo(name) { calls.getInfo.push(name); return name === original.name ? original : undefined; },
            async import(name, data, options) { calls.import.push({name, data:data.slice(), options}); },
            async update(name, metadata, scope) { calls.update.push({name, metadata, scope}); },
            async rename(oldName, newName, scope) { calls.rename.push({oldName, newName, scope}); },
            async export() { assert.fail("Editing must not export file data."); }
        }
    };
    let onStatusChanged;
    const controller = CertificatePage.controller({
        state, vault, identities:{async list() { return []; }}, page:{context:certificateName ? {resource:original} : {}, async close() { calls.close++; }},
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

test("certificate editor imports a local personal file on Save and clears the original buffer and selection", async () => {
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
        options:{identityId:null, type:"personal", format:"pkcs12", fileName:"original.pfx", label:"Work", description:"Local copy"}
    }]);
    assert.deepEqual(bytes, new Uint8Array(4));
    assert.equal(input.value, "");
    assert.equal(calls.close, 1);
    assert.equal(state.name, "");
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
        name:"ca", data:bytes, options:{identityId:null, type:"public", format:"der", fileName:"local.cer", label:"", description:""}
    }]);
    assert.equal(calls.close, 1);
});

test("certificate editor displays immutable metadata and retries only a failed rename after a partial save", async () => {
    const {state, calls, controller, vault} = createEditor(original.name);
    await controller.load();
    assert.equal(state.editing, true);
    assert.deepEqual(calls.getInfo, [original.name]);
    for (const field of ["fileName", "size", "fingerprint", "revision"]) assert.equal(state[field], original[field]);
    assert.equal(state.typeDisplay, "Public");
    assert.equal(state.formatDisplay, "DER");
    assert.ok(state.createdDisplay);
    assert.ok(state.modifiedDisplay);

    Object.assign(state, {name:"new-name", label:"Updated label"});
    const rename = vault.certificates.rename;
    vault.certificates.rename = async (...args) => { await rename(...args); throw new Error("Name already exists."); };
    await controller.save();
    assert.match(state.error, /saved under 'company'.*rename failed/u);
    assert.deepEqual(calls.update, [{name:original.name, metadata:{label:"Updated label"}, scope:expected}]);
    assert.equal(calls.close, 0);
    vault.certificates.rename = rename;
    await controller.save();
    assert.equal(calls.update.length, 1);
    assert.deepEqual(calls.rename, Array(2).fill({oldName:original.name, newName:"new-name", scope:afterUpdate}));
    assert.equal(calls.close, 1);
    assert.equal(state.fingerprint, "");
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
    assert.equal(input.value, "");
    assert.equal(state.name, "");
});

for (const interruption of ["lock", "unload"]) {
    test("certificate editor discards a pending local read on " + interruption, async () => {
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
        assert.equal(input.value, "");
        const bytes = Uint8Array.of(2, 4);
        pending.resolve(bytes.buffer);
        await saving;
        assert.deepEqual(bytes, new Uint8Array(2));
        assert.deepEqual(calls.import, []);
        assert.equal(state.ready, false);
        assert.equal(state.name, "");
    });
}
