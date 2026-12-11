import assert from "node:assert/strict";
import test from "node:test";

import VaultPage from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/pages/preferences/vault.js";
import SecretPage from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/pages/preferences/vault-secret.js";
import PasskeyPage from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/pages/preferences/vault-passkey.js";
import PasswordPage from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/pages/preferences/vault-password.js";
import KeyPage from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/pages/preferences/vault-key.js";
import CertificatePage from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/pages/preferences/vault-certificate.js";
import ConnectionPage from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/pages/preferences/vault-connection.js";
import ContractSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/contract.schema.json" with { type: "json" };
import PageSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/page.schema.json" with { type: "json" };
import JsonValidator from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/json-validator.js";

const passkey = {id:"passkey-id", label:"Laptop", description:"Work computer",
    createdAt:"2026-01-01T00:00:00.000Z", modifiedAt:"2026-01-02T00:00:00.000Z", lastUsedAt:null, revision:2, registration:"a".repeat(64)};
const passkeyButton = {event:{currentTarget:{dataset:{id:passkey.id}}}};
function createPage({status = "locked", sessionMinutes = 60, pageUnlock = "page:x:/pages/preferences/vault-unlock.js", dialogResult = null, confirmResult = "yes"} = {}) {
    // Record calls at the Vault, Navigation, Dialog, and Bus boundaries.
    const state = structuredClone(VaultPage.state);
    const calls = {
        listPasskeys:0, lock:0, removePasskey:[], setSessionMinutes:[], open:[], navigate:[], confirm:[], subscriptions:[]
    };
    let controller;
    const listeners = new Map();
    const dispatch = async (type, detail) => {
        await Promise.all((listeners.get(type) ?? []).map(listener => typeof listener === "string" ? controller[listener]({detail}) : listener({detail})));
    };
    const vault = {
        status,
        options:{pageUnlock, pageManager:"page:x:/pages/preferences/vault.js"},
        sessionMinutes,
        sessionExpiresAt:null,
        async ready() { return this.status; },
        async setSessionMinutes(minutes) {
            calls.setSessionMinutes.push(minutes);
            this.sessionMinutes = minutes;
            await dispatch("vault:settings-changed", {sessionMinutes:minutes});
        },
        passkeys: {
            async list() { calls.listPasskeys++; return [passkey]; },
            async remove(...args) { calls.removePasskey.push(args); await dispatch("vault:changed", {kind:"passkey", action:"removed"}); }
        },
        orphans:{async list() { return []; }},
        async lock() { calls.lock++; this.status = "locked"; this.sessionExpiresAt = null; }
    };
    const dialog = {
        async open(options) {
            calls.open.push(options);
            if (dialogResult?.unlocked) vault.status = "unlocked";
            return dialogResult;
        },
        async confirm(options) { calls.confirm.push(options); return confirmResult; }
    };
    const bus = {};
    const page = {id:"vault-manager"};
    const navigation = {async navigate(options) { calls.navigate.push(options); }};
    controller = VaultPage.controller({
        state, vault, dialog, bus, navigation, page, identities:{async list() { return []; }, async listProviders() { return []; }},
        events:{on(target, event, listener) {
            assert.equal(target, bus);
            calls.subscriptions.push({event, listener});
            listeners.set(event, [...(listeners.get(event) ?? []), listener]);
        }}
    });
    return {
        state, vault, dialog, calls, controller, page,
        changeStatus(status, sessionExpiresAt = null) {
            Object.assign(vault, {status, sessionExpiresAt});
            return dispatch("vault:status-changed", {status, sessionExpiresAt});
        },
        changeSettings(minutes) {
            vault.sessionMinutes = minutes;
            return dispatch("vault:settings-changed", {sessionMinutes:minutes});
        },
        change(kind = "secret", action = "saved") { return dispatch("vault:changed", {kind, action}); }
    };
}

test("Vault Pages satisfy the Page schema and expose query-backed editor identities", () => {
    for (const [definition, properties] of [
        [VaultPage, []], [PasswordPage, []], [SecretPage, ["identityId", "secretId"]], [PasskeyPage, ["passkeyId"]],
        [KeyPage, ["identityId", "keyId"]], [CertificatePage, ["identityId", "certificateId"]], [ConnectionPage, ["identityId", "connectionId", "initialName", "initialRealm"]]
    ]) {
        const result = new JsonValidator().validate({...definition, controller:{}}, PageSchema, {"./contract.schema.json":ContractSchema});
        assert.equal(result.valid, true, JSON.stringify(result.errors));
        assert.deepEqual(Object.keys(definition.contract.properties ?? {}), properties);
        for (const property of properties) {
            assert.equal(definition.contract.properties[property].state, true);
            assert.equal(definition.contract.properties[property].query, true);
            assert.equal(Object.hasOwn(definition.contract.properties[property], "context"), false);
        }
    }
});


test("Vault renders explicit details tables with header Add actions", () => {
    const advanced = VaultPage.template.match(/<x-details[^>]*label="Advanced"[\s\S]*?<\/x-details>/u)?.[0];
    assert.match(advanced, /Session duration/u);
    assert.match(advanced, /Change master password/u);
    assert.match(advanced, /view="details" aria-label="Passkeys"/u);
    assert.match(advanced, /tooltip="Add passkey"/u);
    assert.doesNotMatch(VaultPage.template, /label="Identity"|tooltip="Add (connection|certificate|key|secret)"/u);
    assert.match(VaultPage.template, /slot="header-actions"/u);
    assert.match(VaultPage.template, /label="Advanced"[\s\S]*Verified orphans[\s\S]*Vault reset/u);
    const orphans = advanced.match(/<x-datafield[^>]*label="Verified orphans"[^]*?<\/x-datafield>/u)?.[0];
    assert.match(orphans, /collapsible/u);
    assert.match(orphans, /view="details"/u);
    assert.deepEqual([...orphans.matchAll(/<x-listview-column label="([^"]+)"/gu)].map(match => match[1]),
        ["Resource", "Collection", "Original Identity UUID", "Last used", "Last tested", "Test result"]);
    assert.match(orphans, /x-attr:icon="item.icon"/u);
    assert.match(orphans, /icon="x-close" tooltip="Remove" x-on:click="removeOrphan"/u);
    assert.match(orphans, /label="No verified orphans"/u);
    assert.match(advanced, /<x-datafield label="Vault reset"[^>]*>\s*<x-button label="Reset vault"/u);
    assert.doesNotMatch(VaultPage.template, /x-preferences-vault-inventory/u);
});

test("Vault reset requires confirmation and is available when discovery fails", async () => {
    const {controller, calls, state, vault, dialog} = createPage({confirmResult:"no"});
    let resets = 0;
    vault.ready = async () => { throw new Error("Unsupported Vault format version."); };
    vault.reset = async options => {
        assert.deepEqual(options, {confirm:true});
        resets++;
        vault.ready = async () => {};
        vault.status = "uninitialized";
    };
    await controller.load();
    assert.match(state.error, /Unsupported Vault format/u);
    await controller.resetVault();
    assert.equal(resets, 0);
    assert.match(calls.confirm[0].message, /Independent Identities and other Profile data are preserved/u);
    dialog.confirm = async () => "yes";
    await controller.resetVault();
    assert.equal(resets, 1);
    assert.equal(state.status, "uninitialized");
});
test("management opens the password editor only while unlocked and passes no credentials", async () => {
    const {calls, controller, page, changeStatus, state} = createPage();
    await controller.load();
    await controller.changePassword();
    assert.deepEqual(calls.navigate, []);
    await changeStatus("unlocked");
    await controller.changePassword();
    assert.deepEqual(calls.navigate, [{href:"page:x:/pages/preferences/vault-password.js", page, open:"stack", params:{}}]);
    await changeStatus("locked");
    await controller.changePassword();
    assert.equal(state.status, "locked");
    assert.equal(calls.navigate.length, 1);
});

test("management discovers an uninitialized or locked vault without reading its lists", async () => {
    for (const status of ["uninitialized", "locked"]) {
        const {state, calls, controller} = createPage({status});
        await controller.load();
        assert.equal(state.ready, true);
        assert.equal(state.status, status);
        assert.equal(state.sessionExpiresAt, null);
        assert.deepEqual(state.passkeys, []);
        assert.equal(calls.listPasskeys, 0);
    }
});

test("management saves duration changes automatically while unlocked without resetting the countdown", async () => {
    const {state, vault, calls, controller, changeStatus, changeSettings} = createPage({sessionMinutes:30});
    const select = value => controller.saveSessionMinutes({event:{detail:{newValue:value}}});
    await controller.load();
    assert.equal(state.sessionMinutes, "30");
    assert.deepEqual(state.sessionDurations.map(({value, label}) => [value, label]), [
        ["15", "15 minutes"], ["30", "30 minutes"], ["60", "1 hour"], ["120", "2 hours"], ["240", "4 hours"], ["480", "8 hours"],
        ["1440", "24 hours"], ["4320", "3 days"], ["10080", "7 days"], ["43200", "30 days"], ["0", "Never automatically lock"]
    ]);
    await select("240");
    assert.deepEqual(calls.setSessionMinutes, []);
    const deadline = new Date(Date.now() + 60_000).toISOString();
    await changeStatus("unlocked", deadline);

    const blocked = Promise.withResolvers();
    const save = vault.setSessionMinutes.bind(vault);
    vault.setSessionMinutes = async minutes => { await blocked.promise; return save(minutes); };
    const saving = select("240");
    assert.equal(state.sessionMinutes, "30");
    assert.equal(state.busy, true);
    blocked.resolve();
    await saving;
    assert.deepEqual(calls.setSessionMinutes, [240]);
    assert.equal(state.sessionMinutes, "240");
    assert.equal(state.sessionExpiresAt, deadline);

    vault.setSessionMinutes = async () => { throw new Error("Write failed."); };
    await select("15");
    assert.equal(state.error, "Write failed.");
    assert.equal(state.sessionMinutes, "240");
    vault.setSessionMinutes = save;
    await changeSettings(120);
    await select("120");
    assert.equal(state.sessionMinutes, "120");
    assert.deepEqual(calls.setSessionMinutes, [240]);
    assert.equal(state.sessionExpiresAt, deadline);
});

test("management displays a persisted custom duration and allows switching to unlimited", async () => {
    const {state, calls, controller, changeStatus, changeSettings} = createPage({sessionMinutes:61});
    await controller.load();
    assert.equal(state.sessionMinutes, "61");
    assert.deepEqual(state.sessionDurations.at(-1), {value:"61", label:"61 minutes"});
    const deadline = new Date(Date.now() + 60_000).toISOString();
    await changeStatus("unlocked", deadline);

    await controller.saveSessionMinutes({event:{detail:{newValue:"0"}}});
    assert.deepEqual(calls.setSessionMinutes, [0]);
    assert.equal(state.sessionMinutes, "0");
    assert.equal(state.sessionExpiresAt, deadline);
    assert.equal(state.sessionDurations.some(({value}) => value === "61"), false);
    await changeStatus("unlocked");
    await changeSettings(17);
    assert.equal(state.sessionExpiresAt, null);
    assert.equal(state.sessionMinutes, "17");
    assert.deepEqual(state.sessionDurations.at(-1), {value:"17", label:"17 minutes"});
});

test("management delegates creation or unlock to the configured authentication Page", async () => {
    for (const status of ["uninitialized", "locked"]) {
        const {state, calls, controller} = createPage({status, dialogResult:{unlocked:true}, pageUnlock:"/_assets/custom/unlock.js"});
        await controller.load();
        await controller.openUnlock();
        assert.equal(calls.open.length, 1);
        assert.equal(calls.open[0].href, "/_assets/custom/unlock.js");
        assert.equal(state.status, "unlocked");
        assert.equal(calls.listPasskeys, 1);
        assert.equal(calls.listPasskeys, 1);
    }

    const {state, calls, controller} = createPage({pageUnlock:null});
    await controller.load();
    await controller.openUnlock();
    assert.match(state.error, /not configured/u);
    assert.deepEqual(calls.open, []);
});


const preconditions = ({id, revision, identityId}) => ({identityId, expectedId:id, expectedRevision:revision});

test("Vault displays Passkey metadata and inventory failures", async () => {
    const {state, vault, controller} = createPage({status:"unlocked"});
    await controller.load();
    assert.equal(state.passkeys[0].id, passkey.id);
    assert.equal(state.passkeys[0].label, passkey.label);
    assert.match(state.passkeys[0].lastUsed, /Never/u);
    vault.passkeys.list = async () => { throw new Error("Registrations unavailable"); };
    await controller.refresh();
    assert.deepEqual(state.passkeys, []);
    assert.equal(state.inventoryErrors.passkeys, "Registrations unavailable");
});

test("Vault opens Passkey editors using the exact registration and refreshes on the Bus", async () => {
    const {calls, controller, page, change} = createPage({status:"unlocked"});
    await controller.load();
    await controller.addPasskey();
    await controller.editPasskey(passkeyButton);
    const href = "page:x:/pages/preferences/vault-passkey.js";
    assert.deepEqual(calls.navigate, [{href, page, open:"stack", params:{}},
        {href, page, open:"stack", params:{"passkey-id":passkey.id}}]);
    const before = calls.listPasskeys;
    await change("passkey");
    assert.equal(calls.listPasskeys, before + 1);
});

test("Vault removes Passkeys only after affirmative confirmation", async () => {
    for (const confirmResult of ["no", "yes"]) {
        const {calls, controller} = createPage({status:"unlocked", confirmResult});
        await controller.load();
        await controller.removePasskey(passkeyButton);
        assert.equal(calls.confirm.length, 1);
        assert.deepEqual(calls.removePasskey, confirmResult === "yes"
            ? [[passkey.id, {expectedRegistration:passkey.registration, expectedRevision:passkey.revision}]] : []);
    }
});

test("Vault clears Passkeys after lock and loads them after unlock", async () => {
    const {state, controller, changeStatus} = createPage({status:"unlocked"});
    await controller.load();
    assert.equal(state.passkeys.length, 1);
    await controller.lock();
    assert.deepEqual(state.passkeys, []);
    await changeStatus("unlocked");
    assert.equal(state.passkeys.length, 1);
});
