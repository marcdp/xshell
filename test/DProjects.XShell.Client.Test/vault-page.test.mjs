import assert from "node:assert/strict";
import test from "node:test";

import Inventory from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/components/x-preferences-vault-inventory.js";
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

const secret = {
    id:"455afbd3-18a3-4f06-8c11-bb18acca3da4", identityId:null, name:"token", label:"API token", description:"API credential",
    createdAt:"2026-01-01T00:00:00.000Z", modifiedAt:"2026-01-02T00:00:00.000Z", lastUsedAt:null, revision:2
};
const passkey = {id:"passkey-id", label:"Laptop", description:"Work computer",
    createdAt:"2026-01-01T00:00:00.000Z", modifiedAt:"2026-01-02T00:00:00.000Z", lastUsedAt:null, revision:2, registration:"a".repeat(64)};
const key = {id:"b057be74-452d-40c9-8439-96118e7891fb", identityId:null, revision:2, name:"Signing", label:"Signing key", algorithm:"ECDSA", namedCurve:"P-256", createdAt:"2026-01-01T00:00:00.000Z", lastUsedAt:null};
const secretButton = {event:{currentTarget:{dataset:{key:"secrets", id:secret.id}}}};
const passkeyButton = {event:{currentTarget:{dataset:{id:passkey.id}}}};
const keyButton = {event:{currentTarget:{dataset:{key:"keys", id:key.id}}}};
const certificateBytes = Uint8Array.of(0xff, 1, 0, 3);
const fingerprint = Buffer.from(await crypto.subtle.digest("SHA-256", certificateBytes)).toString("hex");
const certificate = {
    id:"b1be49d5-0013-40c2-b9dd-f838b3d975f5", identityId:null, revision:2, name:"container", label:"Personal container", type:"personal", format:"pkcs12", size:certificateBytes.length,
    fileName:"original.p12", fingerprint, createdAt:"2026-01-01T00:00:00.000Z", lastUsedAt:null
};
const certificateButton = {event:{currentTarget:{dataset:{key:"certificates", id:certificate.id}}}};
function createPage({status = "locked", sessionMinutes = 60, pageUnlock = "page:x:/pages/preferences/vault-unlock.js", dialogResult = null, confirmResult = "yes"} = {}) {
    // Record calls at the Vault, Navigation, Dialog, and Bus boundaries.
    const state = structuredClone(VaultPage.state);
    const calls = {
        list:0, listPasskeys:0, listKeys:0, listCertificates:0, get:0, lock:0, delete:[], removePasskey:[], deleteKey:[],
        removeCertificate:[], setSessionMinutes:[], open:[], navigate:[], confirm:[], subscriptions:[]
    };
    let controller;
    const listeners = new Map();
    let keys = [key];
    let certificates = [certificate];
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
        secrets: {
            async list() { calls.list++; return [secret]; },
            async get() { calls.get++; throw new Error("Management must not load decrypted values."); },
            async remove(name, scope) { calls.delete.push({name, scope}); await dispatch("vault:changed", {kind:"secret", action:"removed"}); }
        },
        passkeys: {
            async list() { calls.listPasskeys++; return [passkey]; },
            async remove(...args) { calls.removePasskey.push(args); await dispatch("vault:changed", {kind:"passkey", action:"removed"}); }
        },
        keys: {
            async list() { calls.listKeys++; return keys; },
            async remove(name, scope) {
                calls.deleteKey.push({name, scope});
                keys = keys.filter(item => item.name !== name);
                await dispatch("vault:changed", {kind:"key", action:"removed"});
            }
        },
        certificates: {
            async list() { calls.listCertificates++; return certificates; },
            async getInfo(name) { return certificates.find(item => item.name === name); },
            async remove(name, scope) {
                calls.removeCertificate.push({name, scope});
                certificates = certificates.filter(item => item.name !== name);
                await dispatch("vault:changed", {kind:"certificate", action:"removed"});
            }
        },
        connections:{async list() { return []; }},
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
    const navigation = {async navigate({context, ...options}) {
        assert.ok(context.vaultGeneration instanceof AbortSignal);
        calls.navigate.push(options);
    }};
    controller = VaultPage.controller({
        state, vault, dialog, bus, navigation, page, identities:{async list() { return []; }},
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
        change(kind = "secret", action = "saved") { return dispatch("vault:changed", {kind, action}); },
        resetChanged(phase) { return dispatch("vault:reset-changed", {phase}); },
        invalidateGeneration() { return dispatch("vault:generation-invalidated", {}); }
    };
}

test("Vault Pages satisfy the Page schema and expose query-backed editor identities", () => {
    for (const [definition, properties] of [
        [VaultPage, []], [PasswordPage, []], [SecretPage, ["identityId", "ownerMode", "secretId"]], [PasskeyPage, ["passkeyId"]],
        [KeyPage, ["identityId", "ownerMode", "keyId"]], [CertificatePage, ["identityId", "ownerMode", "certificateId"]], [ConnectionPage, ["identityId", "ownerMode", "connectionId"]]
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

test("Vault recovery requires affirmative current confirmation even when Vault discovery fails", async () => {
    const {controller, calls, state, vault, dialog, invalidateGeneration} = createPage({confirmResult:"no"});
    let resets = 0;
    vault.ready = async () => { throw new Error("Unsupported Vault format version."); };
    vault.reset = async () => { resets++; };
    await controller.load();
    assert.match(state.error, /Unsupported Vault format/);
    assert.equal(state.available, false);
    await controller.resetVault();
    assert.equal(resets, 0);
    assert.match(calls.confirm[0].message, /Profile 'default'.*Independent Identities/);

    const choice = Promise.withResolvers();
    dialog.confirm = () => choice.promise;
    const pending = controller.resetVault();
    await invalidateGeneration();
    choice.resolve("yes");
    await pending;
    assert.equal(resets, 0);
});

test("Vault recovery suppresses duplicate submissions and clears old lists until deletion settles", async () => {
    const {controller, calls, state, vault, resetChanged} = createPage({status:"unlocked"});
    const deletion = Promise.withResolvers();
    let resets = 0;
    vault.reset = async options => {
        assert.deepEqual(options, {confirm:true});
        resets++;
        await resetChanged("preparing");
        await resetChanged("blocked");
        await deletion.promise;
        vault.status = "uninitialized";
        await resetChanged("completed");
    };
    await controller.load();
    assert.equal(group(state, "secrets").items.length, 1);
    const pending = controller.resetVault();
    while (state.resetPhase !== "blocked") await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual([state.resourceGroups, state.passkeys], [[], []]);
    assert.equal(state.busy, true);
    await Promise.all([controller.resetVault(), controller.addResource(secretButton), controller.lock()]);
    assert.equal(resets, 1);
    assert.equal(calls.confirm.length, 1);
    assert.deepEqual(calls.navigate, []);
    assert.equal(calls.lock, 0);
    deletion.resolve();
    await pending;
    assert.equal(state.resetPhase, null);
    assert.equal(state.status, "uninitialized");
    assert.equal(state.available, true);
});

// Read complete opening tags so quoted X Template expressions can contain greater-than signs.
const tags = (template, name) => [...template.matchAll(new RegExp(
    '<' + name + '(?=\\s|>)(?:[^"<>]|"[^"]*")*>', "gu"
))];
const attributes = tag => Object.fromEntries([...tag.matchAll(/\s+([^\s=>]+)(?:="([^"]*)")?/gu)]
    .map(([, name, value]) => [name, value ?? ""]));
const authentication = VaultPage.template.match(/<x-details(?=\s)[\s\S]*?<\/x-details>/u)?.[0] ?? "";
const toolbar = VaultPage.template.match(/<x-toolbar(?=\s)[\s\S]*?<\/x-toolbar>/u)?.[0] ?? "";

test("management groups authentication controls under the ready and unlocked disclosure", () => {
    const [details] = tags(authentication, "x-details");
    const section = attributes(details[0]);
    assert.equal(section.label, "Authentication");
    assert.equal(section.description, "Manage authentication methods and session settings.");
    assert.equal(section["x-if"], "state.status == 'unlocked' && state.ready");
    assert.equal(section.class, "datafield");
    assert.equal(Object.hasOwn(section, "open") || Object.hasOwn(section, "x-attr:open"), false);
    assert.equal(Object.hasOwn(attributes(tags(authentication, "x-datafields")[0][0]), "x-if"), false);

    const buttons = tags(authentication, "x-button").map(([tag]) => attributes(tag));
    const password = buttons.find(button => button.command === "changePassword");
    assert.equal(password?.label, "Change master password");
    assert.equal(password["x-attr:disabled"], "state.busy");
    assert.equal(Object.hasOwn(password, "x-if"), false);
    assert.equal(attributes(tags(toolbar, "x-toolbar")[0][0]).slot, "header-actions");
    const headerCommands = tags(toolbar, "x-button").map(([tag]) => attributes(tag).command);
    assert.deepEqual(headerCommands, ["openUnlock", "lock"]);

    const duration = tags(authentication, "x-datafield").map(([tag]) => attributes(tag))
        .find(field => field.label === "Session duration");
    assert.equal(duration?.type, "select");
    assert.equal(duration["x-model"], "state.sessionMinutesDraft");
    assert.equal(duration["x-on:change"], "saveSessionMinutes");
    assert.equal(duration["x-attr:disabled"], "state.busy");
    assert.equal(Object.hasOwn(duration, "x-if"), false);
    assert.doesNotMatch(VaultPage.template, /Save duration/u);
});

test("management keeps Passkeys in Authentication and owner-scoped collections below it", () => {
    assert.match(authentication, /command="addPasskey"/u);
    assert.match(authentication, /x-on:activate="editPasskey"/u);
    assert.match(authentication, /x-on:click="removePasskey"/u);
    const protectedResources = VaultPage.template.slice(VaultPage.template.indexOf(authentication) + authentication.length);
    assert.match(protectedResources, /x-if="state.resourceStatus == 'unlocked'"/u);
    assert.match(Inventory.template, /label="Owner" type="select"/u);
    assert.match(Inventory.template, /x-key="id" x-prop:value="item.id"/u);
    assert.match(protectedResources, /x-on:orphans-open="openOrphans"/u);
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
        assert.deepEqual(state.resourceGroups, []);
        assert.deepEqual(state.passkeys, []);
        assert.equal(calls.list + calls.listPasskeys + calls.listKeys, 0);
    }
});

test("management saves duration changes automatically while unlocked without resetting the countdown", async () => {
    const {state, vault, calls, controller, changeStatus, changeSettings} = createPage({sessionMinutes:30});
    const select = value => {
        state.sessionMinutesDraft = value;
        return controller.saveSessionMinutes({event:{detail:{newValue:value}}});
    };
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
    assert.equal(state.sessionMinutesDraft, "240");
    vault.setSessionMinutes = save;
    await changeSettings(120);
    await select("120");
    assert.equal(state.sessionMinutes, "120");
    assert.equal(state.sessionMinutesDraft, "120");
    assert.deepEqual(calls.setSessionMinutes, [240]);
    assert.equal(state.sessionExpiresAt, deadline);
});

test("management displays a persisted custom duration and allows switching to unlimited", async () => {
    const {state, calls, controller, changeStatus, changeSettings} = createPage({sessionMinutes:61});
    await controller.load();
    assert.equal(state.sessionMinutesDraft, "61");
    assert.deepEqual(state.sessionDurations.at(-1), {value:"61", label:"61 minutes"});
    const deadline = new Date(Date.now() + 60_000).toISOString();
    await changeStatus("unlocked", deadline);
    state.sessionMinutesDraft = "0";
    await controller.saveSessionMinutes({event:{detail:{newValue:"0"}}});
    assert.deepEqual(calls.setSessionMinutes, [0]);
    assert.equal(state.sessionMinutesDraft, "0");
    assert.equal(state.sessionExpiresAt, deadline);
    assert.equal(state.sessionDurations.some(({value}) => value === "61"), false);
    await changeStatus("unlocked");
    await changeSettings(17);
    assert.equal(state.sessionExpiresAt, null);
    assert.equal(state.sessionMinutesDraft, "17");
    assert.deepEqual(state.sessionDurations.at(-1), {value:"17", label:"17 minutes"});
});

test("management delegates creation or unlock to the configured authentication Page", async () => {
    for (const status of ["uninitialized", "locked"]) {
        const {state, calls, controller} = createPage({status, dialogResult:{unlocked:true}, pageUnlock:"/_assets/custom/unlock.js"});
        await controller.load();
        await controller.openUnlock();
        assert.equal(calls.open.length, 1);
        assert.equal(calls.open[0].href, "/_assets/custom/unlock.js");
        assert.ok(calls.open[0].context.vaultGeneration instanceof AbortSignal);
        assert.equal(state.status, "unlocked");
        assert.equal(calls.list, 1);
        assert.equal(calls.listPasskeys, 1);
    }

    const {state, calls, controller} = createPage({pageUnlock:null});
    await controller.load();
    await controller.openUnlock();
    assert.match(state.error, /not configured/u);
    assert.deepEqual(calls.open, []);
});

const group = (state, key) => state.resourceGroups.find(item => item.key === key);
const preconditions = ({id, revision, identityId}) => ({identityId, expectedId:id, expectedRevision:revision});

test("Vault displays its session, and metadata (not confidential values) for each unlocked collection", async () => {
    const {state, vault, calls, controller} = createPage({status:"unlocked"});
    vault.sessionExpiresAt = new Date(Date.now() + 60_000).toISOString();
    await controller.load();
    assert.equal(state.sessionExpiresAt, vault.sessionExpiresAt);
    assert.match(VaultPage.template, /<x-countdown x-attr:value="state\.sessionExpiresAt"/u);
    assert.deepEqual(state.resourceGroups.map(({key, phase}) => [key, phase]),
        [["secrets","loaded"], ["keys","loaded"], ["certificates","loaded"], ["connections","empty"]]);
    assert.match(group(state, "secrets").items[0].summary, /Unassociated.*API token.*Last used: Never/u);
    assert.match(group(state, "keys").items[0].summary, /ECDSA P-256/u);
    assert.match(group(state, "certificates").items[0].summary, /Personal.*PKCS#12.*4 B/u);
    assert.deepEqual(state.passkeys, [{...passkey, createdDisplay:new Date(passkey.createdAt).toLocaleDateString(), lastUsedDisplay:"Never"}]);
    assert.equal(calls.get, 0);
});

test("Vault opens all shared editors as stack entries with exact resource UUIDs and refreshes the affected collection", async () => {
    const manager = createPage({status:"unlocked"});
    const {state, calls, controller, page} = manager;
    await controller.load();
    state.passkeySupported = true;
    for (const [kind, button, item] of [["secret",secretButton,secret], ["key",keyButton,key], ["certificate",certificateButton,certificate]]) {
        await controller.addResource(button);
        await controller.editResource(button);
        const href = `page:x:/pages/preferences/vault-${kind}.js`;
        assert.deepEqual(calls.navigate.slice(-2), [
            {href, page, open:"stack", params:{"owner-mode":"select"}},
            {href, page, open:"stack", params:{[kind + "-id"]:item.id}}
        ]);
    }
    await controller.addPasskey();
    await controller.editPasskey({event:{detail:{value:passkey.id}}});
    assert.deepEqual(calls.navigate.slice(-2).map(item => item.params), [{}, {"passkey-id":passkey.id}]);
    assert.equal(calls.list, 1);
    await manager.change("secret", "saved");
    assert.equal(calls.list, 2);
    assert.equal(calls.listPasskeys, 1);
    assert.equal(calls.get, 0);
});

test("Vault removes resources and passkeys only after exact confirmation", async () => {
    for (const confirmed of [false, true]) {
        const {state, calls, controller} = createPage({status:"unlocked", confirmResult:confirmed ? "yes" : null});
        await controller.load();
        await controller.removeResource(secretButton);
        await controller.removeResource(keyButton);
        await controller.removeResource(certificateButton);
        await controller.removePasskey(passkeyButton);
        assert.match(calls.confirm[0].message, /secret 'token'.*owner: Unassociated/u);
        assert.match(calls.confirm[1].message, /private key/u);
        assert.match(calls.confirm[2].message, /private-key material/u);
        for (const [records, item] of [[calls.delete, secret], [calls.deleteKey, key], [calls.removeCertificate, certificate]]) {
            assert.deepEqual(records, confirmed ? [{name:item.name, scope:preconditions(item)}] : []);
        }
        assert.deepEqual(calls.removePasskey, confirmed ?
            [[passkey.id, {expectedRegistration:passkey.registration, expectedRevision:passkey.revision}]] : []);
        assert.equal(group(state, "keys").phase, confirmed ? "empty" : "loaded");
    }
});

test("Vault confirms the original Passkey even if the inventory refreshes while the dialog is open", async () => {
    const manager = createPage({status:"unlocked"});
    const {calls, controller, dialog, vault} = manager;
    await controller.load();
    const confirmed = Promise.withResolvers();
    dialog.confirm = () => confirmed.promise;
    const pending = controller.removePasskey(passkeyButton);
    vault.passkeys.list = async () => [{...passkey, registration:"b".repeat(64)}];
    await manager.change("passkey", "saved");
    confirmed.resolve("yes");
    await pending;
    assert.deepEqual(calls.removePasskey, [[passkey.id, {expectedRegistration:passkey.registration, expectedRevision:passkey.revision}]]);
});

test("Vault waits for lock acknowledgement, clears protected lists, and reloads them after unlock", async () => {
    const {state, vault, calls, controller, changeStatus} = createPage({status:"unlocked"});
    await controller.load();
    const ack = Promise.withResolvers();
    const lock = vault.lock.bind(vault);
    vault.lock = async () => { await ack.promise; await lock(); await changeStatus("locked"); };
    const locking = controller.lock();
    assert.equal(state.busy, true);
    assert.equal(state.status, "unlocked");
    ack.resolve();
    await locking;
    assert.equal(calls.lock, 1);
    assert.equal(state.status, "locked");
    assert.equal(state.sessionExpiresAt, null);
    assert.deepEqual(state.resourceGroups, []);
    assert.deepEqual(state.passkeys, []);
    await changeStatus("unlocked");
    assert.equal(group(state, "secrets").items.length, 1);
    assert.equal(state.passkeys.length, 1);
});

test("Vault rejects late resource lists and destructive confirmations after lock, new session or unload", async () => {
    for (const unload of [false, true]) {
        const {state, vault, calls, controller, changeStatus, dialog, change} = createPage({status:"unlocked"});
        await controller.load();
        const confirmation = Promise.withResolvers();
        dialog.confirm = () => confirmation.promise;
        const removal = controller.removeResource(secretButton);
        const pending = Promise.withResolvers(), started = Promise.withResolvers();
        vault.keys.list = () => { started.resolve(); return pending.promise; };
        const refresh = change("key");
        await started.promise;

        if (unload) controller.unload();
        else {
            await changeStatus("locked");
            assert.deepEqual(state.resourceGroups, []);
            vault.keys.list = async () => [{...key, name:"new-session"}];
            await changeStatus("unlocked");
        }
        pending.resolve([key]);
        confirmation.resolve("yes");
        await Promise.all([refresh, removal]);
        assert.deepEqual(calls.delete, []);
        assert.deepEqual(group(state, "keys")?.items.map(item => item.name), unload ? undefined : ["new-session"]);
    }
});

test("Vault isolates collection errors and shows stored usage metadata without opening editors", async () => {
    const {state, vault, controller, change} = createPage({status:"unlocked"});
    await controller.load();
    vault.certificates.list = async () => { throw new Error("Unreadable certificate metadata."); };
    await change("certificate");
    assert.equal(group(state, "certificates").phase, "failed");
    assert.equal(group(state, "certificates").error, "Unreadable certificate metadata.");
    assert.equal(group(state, "secrets").phase, "loaded");
    assert.equal(state.passkeys.length, 1);
    for (const editor of [SecretPage, KeyPage, CertificatePage, PasskeyPage, ConnectionPage]) {
        assert.match(editor.template, /label="Last used" readonly x-prop:value="state.lastUsedDisplay"/u);
    }
    assert.doesNotMatch(VaultPage.template, /export|x-download/iu);
    let lastUsedAt = "2026-12-04T15:31:00.002Z";
    vault.passkeys.list = async () => [{...passkey, lastUsedAt}];
    await controller.refresh();
    const first = state.passkeys[0].lastUsedDisplay;
    lastUsedAt = "2026-12-04T15:32:00.002Z";
    await controller.refresh();
    assert.equal(state.passkeys[0].lastUsedDisplay, new Date(lastUsedAt).toLocaleString(undefined, {dateStyle:"short", timeStyle:"short"}));
    assert.notEqual(state.passkeys[0].lastUsedDisplay, first);
});
