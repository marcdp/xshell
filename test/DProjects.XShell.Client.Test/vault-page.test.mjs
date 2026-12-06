import assert from "node:assert/strict";
import test from "node:test";

import VaultPage from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/pages/preferences/vault.js";
import SecretPage from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/pages/preferences/vault-secret.js";
import PasskeyPage from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/pages/preferences/vault-passkey.js";
import PasswordPage from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/pages/preferences/vault-password.js";
import KeyPage from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/pages/preferences/vault-key.js";
import CertificatePage from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/pages/preferences/vault-certificate.js";
import IdentityPage from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/pages/preferences/vault-identity.js";
import ConnectionPage from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/pages/preferences/vault-connection.js";
import ContractSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/contract.schema.json" with { type: "json" };
import PageSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/page.schema.json" with { type: "json" };
import JsonValidator from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/json-validator.js";

const secret = {
    id:"secret-id", name:"token", label:"API token", description:"API credential",
    createdAt:"2026-01-01T00:00:00.000Z", modifiedAt:"2026-01-02T00:00:00.000Z", lastUsedAt:null, revision:2
};
const passkey = {id:"passkey-id", label:"Laptop", description:"Work computer",
    createdAt:"2026-01-01T00:00:00.000Z", modifiedAt:"2026-01-02T00:00:00.000Z", lastUsedAt:null, revision:2};
const key = {id:"key-id", name:"Signing", label:"Signing key", algorithm:"ECDSA", namedCurve:"P-256", createdAt:"2026-01-01T00:00:00.000Z", lastUsedAt:null};
const secretButton = {event:{currentTarget:{dataset:{name:secret.name}}}};
const passkeyButton = {event:{currentTarget:{dataset:{id:passkey.id}}}};
const keyButton = {event:{currentTarget:{dataset:{name:key.name}}}};
const certificateBytes = Uint8Array.of(0xff, 1, 0, 3);
const fingerprint = Buffer.from(await crypto.subtle.digest("SHA-256", certificateBytes)).toString("hex");
const certificate = {
    id:"certificate-id", name:"container", label:"Personal container", type:"personal", format:"pkcs12", size:certificateBytes.length,
    fileName:"original.p12", fingerprint, createdAt:"2026-01-01T00:00:00.000Z", lastUsedAt:null
};
const certificateButton = {event:{currentTarget:{dataset:{id:certificate.id, name:certificate.name}}}};
const identity = {id:"identity-id", subject:"storage", label:"Storage", issuer:null, realm:"https://example.test/",
    connectionCount:1, createdAt:"2026-01-01T10:00:00.000Z", modifiedAt:"2026-01-01T10:00:00.000Z", lastUsedAt:null, revision:1};
const identityButton = {event:{currentTarget:{dataset:{id:identity.id, name:identity.subject}}}};

function createPage({status = "locked", sessionMinutes = 60, pageUnlock = "page:x:/pages/preferences/vault-unlock.js", dialogResult = null, confirmResult = "yes"} = {}) {
    // Record calls at the Vault, Navigation, Dialog, and Bus boundaries.
    const state = structuredClone(VaultPage.state);
    const calls = {
        list:0, listPasskeys:0, listKeys:0, listCertificates:0, get:0, lock:0, delete:[], removePasskey:[], deleteKey:[],
        removeCertificate:[], removeIdentity:[], setSessionMinutes:[], open:[], navigate:[], confirm:[], subscriptions:[]
    };
    let controller;
    let onStatusChanged;
    let onChanged;
    let onSettingsChanged;
    let keys = [key];
    let certificates = [certificate];
    let identities = [identity];
    const dispatch = async (listener, detail) => {
        if (typeof listener === "string") return await controller[listener]({detail});
        return await listener?.({detail});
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
            await dispatch(onSettingsChanged, {sessionMinutes:minutes});
        },
        secrets: {
            async list() { calls.list++; return [secret]; },
            async get() { calls.get++; throw new Error("Management must not load decrypted values."); },
            async remove(name) { calls.delete.push(name); await dispatch(onChanged, {kind:"secret", action:"removed"}); }
        },
        passkeys: {
            async list() { calls.listPasskeys++; return [passkey]; },
            async remove(id) { calls.removePasskey.push(id); await dispatch(onChanged, {kind:"passkey", action:"removed"}); }
        },
        keys: {
            async list() { calls.listKeys++; return keys; },
            async remove(name) {
                calls.deleteKey.push(name);
                keys = keys.filter(item => item.name !== name);
                await dispatch(onChanged, {kind:"key", action:"removed"});
            }
        },
        certificates: {
            async list() { calls.listCertificates++; return certificates; },
            async getInfo(name) { return certificates.find(item => item.name === name); },
            async remove(name) {
                calls.removeCertificate.push(name);
                certificates = certificates.filter(item => item.name !== name);
                await dispatch(onChanged, {kind:"certificate", action:"removed"});
            }
        },
        identities:{
            async list() { return identities; },
            async remove(id, expected) {
                calls.removeIdentity.push([id, expected]);
                const current = identities.find(item => item.id === id);
                if (current?.id !== expected.expectedId || current.revision !== expected.expectedRevision) {
                    throw new Error("This Identity changed. Reload it before continuing.");
                }
                identities = identities.filter(item => item.id !== id);
                await dispatch(onChanged, {kind:"identity", action:"removed"});
            }
        },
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
        state, vault, dialog, bus, navigation, page,
        events:{on(target, event, listener) {
            assert.equal(target, bus);
            calls.subscriptions.push({event, listener});
            if (event === "vault:status-changed") onStatusChanged = listener;
            else if (event === "vault:changed") onChanged = listener;
            else if (event === "vault:settings-changed") onSettingsChanged = listener;
            else assert.fail(`Unexpected event '${event}'.`);
        }}
    });
    return {
        state, vault, dialog, calls, controller, page,
        changeStatus(status, sessionExpiresAt = null) {
            Object.assign(vault, {status, sessionExpiresAt});
            return dispatch(onStatusChanged, {status, sessionExpiresAt});
        },
        changeSettings(minutes) {
            vault.sessionMinutes = minutes;
            return dispatch(onSettingsChanged, {sessionMinutes:minutes});
        },
        change(kind = "secret", action = "saved") { return dispatch(onChanged, {kind, action}); },
        replaceIdentity(item) { identities = [item]; return dispatch(onChanged, {kind:"identity", action:"saved"}); }
    };
}

test("management opens Identity editors and rejects stale removal confirmations", async () => {
    const f = createPage({status:"unlocked"});
    await f.controller.load();
    assert.deepEqual(f.state.identities, [{...identity, connectionCountDisplay:1,
        createdDisplay:new Date(identity.createdAt).toLocaleDateString(), lastUsedDisplay:"Never"}]);
    assert.match(VaultPage.template, /<x-listview-column label="Connections"[^>]*><\/x-listview-column>/);
    assert.match(VaultPage.template, /x-text="identity.connectionCountDisplay"/);
    assert.match(VaultPage.template, /x-text="identity.createdDisplay"/);
    await f.controller.addIdentity();
    await f.controller.editIdentity(identityButton);
    assert.deepEqual(f.calls.navigate.map(({href, params}) => [href, params]), [
        ["page:x:/pages/preferences/vault-identity.js", {}],
        ["page:x:/pages/preferences/vault-identity.js", {"identity-id":"identity-id"}]
    ]);
    // Refresh the list while confirmation is pending, but keep the original snapshot for the worker.
    const confirm = f.dialog.confirm;
    const entered = Promise.withResolvers(), answer = Promise.withResolvers();
    f.dialog.confirm = () => { entered.resolve(); return answer.promise; };
    const removal = f.controller.removeIdentity(identityButton);
    await entered.promise;
    await f.replaceIdentity({...identity, revision:2});
    answer.resolve("yes");
    await removal;
    assert.deepEqual(f.calls.removeIdentity, [[identity.id, {expectedId:identity.id, expectedRevision:1}]]);
    assert.match(f.state.error, /Identity changed.*Reload/);
    assert.equal(f.state.identities[0].revision, 2);

    f.dialog.confirm = confirm;
    await f.controller.removeIdentity(identityButton);
    assert.deepEqual(f.calls.removeIdentity.at(-1), [identity.id, {expectedId:identity.id, expectedRevision:2}]);
    assert.deepEqual(f.state.identities, []);
});

test("management distinguishes zero from unavailable counts and ignores pre-lock Identity results", async () => {
    const {state, vault, calls, controller, change, changeStatus} = createPage({status:"unlocked"});
    const list = vault.identities.list;
    vault.identities.list = async () => [{...identity, connectionCount:null}, {...identity, id:"empty", connectionCount:0}];
    await controller.load();
    assert.deepEqual(state.identities.map(info => [info.id, info.connectionCountDisplay]), [[identity.id, "—"], ["empty", 0]]);
    assert.equal(state.identitiesError, "");
    await controller.editIdentity(identityButton);
    assert.equal(calls.navigate[0].params["identity-id"], identity.id);
    await controller.removeIdentity(identityButton);
    assert.deepEqual(calls.removeIdentity, [[identity.id, {expectedId:identity.id, expectedRevision:1}]]);

    // A genuine collection error still shows separately from the other lists.
    vault.identities.list = async () => { throw new Error("Unreadable Identity metadata."); };
    await change("identity");
    assert.equal(state.identitiesError, "Unreadable Identity metadata.");
    assert.deepEqual(state.identities, []);
    assert.equal(state.keys.length, 1);
    assert.equal(state.certificates.length, 1);
    assert.equal(state.passkeys.length, 1);
    assert.equal(state.items.length, 1);

    const started = Promise.withResolvers(), pending = Promise.withResolvers();
    vault.identities.list = () => { started.resolve(); return pending.promise; };
    const refreshing = change("connection");
    await started.promise;
    await changeStatus("locked");
    assert.equal(state.identitiesError, "");
    pending.resolve([identity]);
    await refreshing;
    assert.deepEqual(state.identities, []);
    vault.identities.list = list;
    await changeStatus("unlocked");
    assert.deepEqual(state.identities, []);
});

test("Vault Pages satisfy the Page schema and expose query-backed editor identities", () => {
    for (const [definition, properties] of [
        [VaultPage, []], [PasswordPage, []], [SecretPage, ["secretName"]], [PasskeyPage, ["passkeyId"]],
        [KeyPage, ["keyName"]], [CertificatePage, ["certificateName"]], [IdentityPage, ["identityId"]]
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

test("the Identity editor owns its Connection navigation and saves validated claim metadata conditionally", async () => {
    const id = crypto.randomUUID(), connectionId = crypto.randomUUID();
    const state = {...structuredClone(IdentityPage.state), identityId:id};
    const claims = [{type:"role", value:"reader"}, {type:"role", value:"author"}];
    const item = {...identity, id, description:"", claims:[], revision:4};
    const calls = [];
    const owner = {id, connections:{
        async list() { return [{id:connectionId, name:"login", authType:"httpBasic", createdAt:item.createdAt, revision:1}]; },
        async remove(...args) { calls.push(["remove", ...args]); }
    }};
    const vault = {status:"unlocked", async ready() {}, identities:{
        async get() { return owner; },
        async getInfo() { return item; },
        async update(...args) { calls.push(["update", ...args]); }
    }};
    const page = {refs:{claims:{value:{claims}, validate:() => []}}, async close() { calls.push(["close"]); }};
    const controller = IdentityPage.controller({state, page, vault, dialog:{async confirm() { return "yes"; }},
        bus:{}, events:{on() {}}, navigation:{async navigate({href, params}) { calls.push([href, params]); }}});
    await controller.load();
    assert.ok(state.editing && state.ready);
    assert.equal(state.connections[0].id, connectionId);
    await controller.addConnection();
    await controller.editConnection({event:{detail:{value:connectionId}}});
    await controller.removeConnection({event:{currentTarget:{dataset:{id:connectionId}}}});
    state.label = "Updated";
    await controller.save();
    assert.deepEqual(calls, [
        ["page:x:/pages/preferences/vault-connection.js", {"identity-id":id}],
        ["page:x:/pages/preferences/vault-connection.js", {"identity-id":id, "connection-id":connectionId}],
        ["remove", "login", {expectedId:connectionId, expectedRevision:1}],
        ["update", id, {label:"Updated", description:"", claims}, {expectedId:id, expectedRevision:4}],
        ["close"]
    ]);
});

test("the Identity editor reports child failures independently, recovers on refresh, and clears on lock", async () => {
    const state = {...structuredClone(IdentityPage.state), identityId:identity.id};
    const item = {...identity, description:"description", claims:[]};
    const initial = Promise.withResolvers(), entered = Promise.withResolvers();
    const connections = {list() { entered.resolve(); return initial.promise; }};
    const updates = [];
    const vault = {status:"unlocked", async ready() {}, identities:{
        async get() { return {id:identity.id, connections}; },
        async getInfo() { return item; },
        async update(...args) { updates.push(args); throw new Error("Keep editor open for test."); }
    }};
    const page = {refs:{claims:{value:{claims:[]}, validate:() => []}}};
    const controller = IdentityPage.controller({state, page, vault, bus:{}, events:{on() {}}});
    const loading = controller.load();
    await entered.promise;
    assert.equal(state.ready, true);
    assert.equal(state.connectionsReady, false);
    initial.reject(new Error("Private storage details"));
    await loading;
    assert.equal(state.ready, true);
    assert.equal(state.error, "");
    assert.equal(state.connectionsError, "Connection metadata is unavailable.");
    assert.equal(state.connectionsReady, false);
    assert.match(IdentityPage.template, /x-notice x-if="state.connectionsError"/);
    assert.match(IdentityPage.template, /x-empty x-elseif="state.connectionsReady"/);
    state.label = "Pending edit";
    await controller.save();
    assert.deepEqual(updates, [[identity.id, {label:"Pending edit", description:item.description, claims:[]},
        {expectedId:identity.id, expectedRevision:identity.revision}]]);

    const stale = Promise.withResolvers();
    connections.list = () => stale.promise;
    const refreshing = controller.onChanged({detail:{kind:"connection"}});
    connections.list = async () => [{id:"healthy", createdAt:item.createdAt}];
    await controller.onChanged({detail:{kind:"connection"}});
    stale.reject(new Error("Obsolete failure"));
    await refreshing;
    assert.equal(state.connectionsError, "");
    assert.equal(state.connectionsReady, true);
    assert.equal(state.connections[0].id, "healthy");
    assert.equal(state.label, "Pending edit");

    const late = Promise.withResolvers();
    connections.list = () => late.promise;
    const pending = controller.onChanged({detail:{kind:"connection"}});
    vault.status = "locked";
    controller.onStatusChanged();
    late.reject(new Error("Late failure"));
    await pending;
    assert.equal(state.ready, false);
    assert.equal(state.connectionsReady, false);
    assert.equal(state.connectionsError, "");
    assert.deepEqual(state.connections, []);
    assert.equal(state.label, "");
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

test("management keeps Passkeys in Authentication and stored collections below it", () => {
    const collections = tags(VaultPage.template, "x-datafield").flatMap(tag => {
        const label = attributes(tag[0])["x-attr:label"]?.match(/^'([^']+)'/u)?.[1];
        return label ? [{label, tag}] : [];
    });
    assert.deepEqual(collections.map(({label}) => label), ["Passkeys", "Certificates", "Identities", "Keys", "Secrets"]);
    const start = VaultPage.template.indexOf(authentication);
    const end = start + authentication.length;
    for (const [{label, tag}, add, edit, remove] of [
        [collections[0], "addPasskey", "editPasskey", "removePasskey"],
        [collections[1], "addCertificate", "editCertificate", "removeCertificate"],
        [collections[2], "addIdentity", "editIdentity", "removeIdentity"],
        [collections[3], "addKey", "editKey", "removeKey"],
        [collections[4], "add", "edit", "remove"]
    ]) {
        const field = attributes(tag[0]);
        if (label === "Passkeys") {
            assert.ok(tag.index > start && tag.index < end);
            assert.equal(Object.hasOwn(field, "x-if"), false);
        } else {
            assert.ok(tag.index >= end);
            assert.equal(field["x-if"], "state.status == 'unlocked'");
        }
        const body = VaultPage.template.slice(tag.index, VaultPage.template.indexOf("</x-datafield>", tag.index));
        const buttons = tags(body, "x-button").map(([button]) => attributes(button));
        assert.ok(buttons.some(button => button.command === add), label + " add action");
        assert.ok(buttons.some(button => button["x-on:click"] === edit), label + " edit action");
        assert.ok(buttons.some(button => button["x-on:click"] === remove), label + " removal action");
        assert.ok(tags(body, "x-listview").some(([list]) => attributes(list)["x-on:activate"] === edit), label + " activation");
    }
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
        assert.deepEqual(state.items, []);
        assert.deepEqual(state.passkeys, []);
        assert.deepEqual(state.keys, []);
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
    const deadline = "2026-12-01T10:00:00Z";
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
    const deadline = "2026-12-01T10:00:00Z";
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
        assert.deepEqual(calls.open, [{href:"/_assets/custom/unlock.js", context:{}}]);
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

test("management displays session expiration, secret metadata, and passkey metadata", async () => {
    const {state, vault, calls, controller} = createPage({status:"unlocked"});
    vault.sessionExpiresAt = "2026-01-04T00:00:00.000Z";
    await controller.load();
    assert.equal(state.sessionExpiresAt, vault.sessionExpiresAt);
    assert.match(VaultPage.template, /<x-countdown x-attr:value="state\.sessionExpiresAt"/u);
    assert.deepEqual(state.items, [{
        ...secret,
        createdDisplay:new Date(secret.createdAt).toLocaleDateString(), lastUsedDisplay:"Never",
        modifiedDisplay:new Date(secret.modifiedAt).toLocaleDateString()
    }]);
    assert.deepEqual(state.passkeys, [{...passkey, createdDisplay:new Date(passkey.createdAt).toLocaleDateString(), lastUsedDisplay:"Never"}]);
    assert.match(VaultPage.template, /x-attr:label="passkey\.id" x-attr:description="[^"]*passkey\.label[^"]*"/u);
    assert.equal(calls.get, 0);
    for (const field of ["editorValue", "password", "originalEditorValue"]) assert.equal(Object.hasOwn(state, field), false);
    for (const label of ["Session", "Secrets", "Passkeys", "Keys"]) {
        const selector = label === "Session" ? '<x-datafield label="Session"' : `<x-datafield x-attr:label="'${label}'`;
        assert.equal(VaultPage.template.split(selector).length, 2);
    }
});

test("management opens stacked editors and refreshes from Vault mutation events", async () => {
    const manager = createPage({status:"unlocked"});
    const {state, calls, controller} = manager;
    await controller.load();
    state.passkeySupported = true;

    await controller.add();
    await controller.edit(secretButton);
    await controller.addPasskey();
    await controller.editPasskey({event:{detail:{value:passkey.id}}});

    assert.deepEqual(calls.navigate, [
        {href:"page:x:/pages/preferences/vault-secret.js", page:manager.page, open:"stack", params:{}},
        {href:"page:x:/pages/preferences/vault-secret.js", page:manager.page, open:"stack", params:{"secret-name":secret.name}},
        {href:"page:x:/pages/preferences/vault-passkey.js", page:manager.page, open:"stack", params:{}},
        {href:"page:x:/pages/preferences/vault-passkey.js", page:manager.page, open:"stack", params:{"passkey-id":passkey.id}}
    ]);
    assert.equal(calls.list, 1);
    assert.equal(calls.listPasskeys, 1);
    await manager.change("secret", "saved");
    assert.equal(calls.list, 2);
    assert.equal(calls.listPasskeys, 2);
    assert.equal(calls.get, 0);
});

test("management keeps the lists when secret or passkey editing is cancelled", async () => {
    const {state, calls, controller} = createPage({status:"unlocked"});
    await controller.load();
    const {items, passkeys} = state;

    await controller.edit({event:{detail:{value:secret.name}}});
    await controller.editPasskey(passkeyButton);

    assert.equal(calls.navigate.length, 2);
    assert.equal(calls.list, 1);
    assert.equal(calls.listPasskeys, 1);
    assert.equal(state.items, items);
    assert.equal(state.passkeys, passkeys);
});

test("management deletes secrets and removes passkeys only after confirmation", async () => {
    for (const confirmed of [false, true]) {
        const {calls, controller} = createPage({status:"unlocked", confirmResult:confirmed ? "yes" : null});
        await controller.load();
        await controller.remove(secretButton);
        await controller.removePasskey(passkeyButton);

        assert.deepEqual(calls.confirm, [
            {title:"Delete secret", message:"Delete secret 'token'?"},
            {title:"Remove passkey", message:`Remove passkey '${passkey.id}' from this local vault?`}
        ]);
        assert.deepEqual(calls.delete, confirmed ? [secret.name] : []);
        assert.deepEqual(calls.removePasskey, confirmed ? [passkey.id] : []);
        assert.equal(calls.list, confirmed ? 3 : 1);
        assert.equal(calls.listPasskeys, calls.list);
    }
});

test("management waits for lock acknowledgement, clears lists on the event, and reloads them on unlock", async () => {
    const {state, vault, calls, controller, changeStatus} = createPage({status:"unlocked"});
    await controller.load();
    await changeStatus("unlocked", "2026-01-04T00:00:00.000Z");
    assert.equal(state.sessionExpiresAt, vault.sessionExpiresAt);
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
    assert.deepEqual(state.items, []);
    assert.deepEqual(state.passkeys, []);
    await changeStatus("unlocked");
    assert.equal(state.items.length, 1);
    assert.equal(state.passkeys.length, 1);
    assert.equal(state.status, "unlocked");
});

test("management ignores a list result from before an external lock or unload", async () => {
    for (const unload of [false, true]) {
        const {state, vault, calls, controller, changeStatus} = createPage({status:"unlocked"});
        await controller.load();
        const pending = Promise.withResolvers();
        const started = Promise.withResolvers();
        vault.secrets.list = () => { started.resolve(); return pending.promise; };
        const refresh = controller.refresh();
        await started.promise;

        if (unload) controller.unload();
        else await changeStatus("locked");

        pending.resolve([secret]);
        await refresh;
        assert.deepEqual(state.items, []);
        assert.deepEqual(state.passkeys, []);
        assert.equal(calls.lock, 0);
    }
});

test("management ignores confirmation from a previous vault session", async () => {
    const {dialog, calls, controller, changeStatus} = createPage({status:"unlocked"});
    await controller.load();
    const confirmation = Promise.withResolvers();
    dialog.confirm = () => confirmation.promise;
    const removal = controller.remove(secretButton);
    await changeStatus("locked");
    await changeStatus("unlocked");
    confirmation.resolve("yes");
    await removal;
    assert.deepEqual(calls.delete, []);
});

test("management displays Keys only while unlocked and refreshes after Key mutations", async () => {
    const {state, vault, calls, controller, change, changeStatus} = createPage({status:"unlocked"});
    await controller.load();
    assert.deepEqual(state.keys, [{
        id:key.id, name:key.name, label:key.label, algorithmDisplay:"ECDSA P-256", createdDisplay:new Date(key.createdAt).toLocaleDateString(), lastUsedDisplay:"Never"
    }]);
    assert.equal(calls.listKeys, 1);
    vault.keys.list = async () => [
        {...key, label:"Updated label"},
        {id:"ecdsa384", name:"ECDSA 384", algorithm:"ECDSA", namedCurve:"P-384"},
        {id:"ecdsa521", name:"ECDSA 521", algorithm:"ECDSA", namedCurve:"P-521"},
        {id:"ed", name:"Ed", algorithm:"Ed25519"},
        {id:"pss", name:"RSA PSS", algorithm:"RSA-PSS", modulusLength:3072, hash:"SHA-256"},
        {id:"pkcs", name:"RSA PKCS", algorithm:"RSASSA-PKCS1-v1_5", modulusLength:4096, hash:"SHA-512"},
        ...["ML-DSA-44", "ML-DSA-65", "ML-DSA-87"].map(algorithm => ({id:algorithm, name:algorithm, algorithm}))
    ];
    await change("key", "saved");
    assert.equal(state.keys[0].label, "Updated label");
    assert.deepEqual(state.keys.map(item => item.algorithmDisplay), [
        "ECDSA P-256", "ECDSA P-384", "ECDSA P-521", "Ed25519", "RSA-PSS · 3072 bits", "RSA PKCS#1 v1.5 · 4096 bits",
        "ML-DSA-44", "ML-DSA-65", "ML-DSA-87"
    ]);

    await changeStatus("locked");
    assert.deepEqual(state.keys, []);
    assert.equal(state.keysError, "");
});

test("management opens the Key editor as a stack entry using the canonical query parameter", async () => {
    const {state, page, calls, controller, changeStatus} = createPage({status:"unlocked"});
    await controller.load();
    await controller.addKey();
    await controller.editKey({event:{detail:{value:key.name}}});
    await controller.editKey(keyButton);
    const href = "page:x:/pages/preferences/vault-key.js";
    assert.deepEqual(calls.navigate, [
        {href, page, open:"stack", params:{}},
        {href, page, open:"stack", params:{"key-name":key.name}},
        {href, page, open:"stack", params:{"key-name":key.name}}
    ]);

    state.busy = true;
    await controller.addKey();
    await controller.editKey(keyButton);
    state.busy = false;
    await changeStatus("locked");
    await controller.addKey();
    assert.equal(calls.navigate.length, 3);
});

test("management deletes Keys only after confirmation and refreshes the list", async () => {
    for (const confirmed of [false, true]) {
        const {state, calls, controller} = createPage({status:"unlocked", confirmResult:confirmed ? "yes" : null});
        await controller.load();
        await controller.removeKey(keyButton);
        assert.equal(calls.confirm[0].title, "Delete key");
        assert.match(calls.confirm[0].message, /permanently removes its locally stored private key.*prevent future signing/u);
        assert.deepEqual(calls.deleteKey, confirmed ? [key.name] : []);
        assert.equal(state.keys.length, confirmed ? 0 : 1);
        assert.equal(calls.listKeys, confirmed ? 2 : 1);
        assert.equal(state.busy, false);
    }

    const {state, dialog, calls, controller, changeStatus} = createPage({status:"unlocked"});
    await controller.load();
    const confirmation = Promise.withResolvers();
    dialog.confirm = () => confirmation.promise;
    const removal = controller.removeKey(keyButton);
    await changeStatus("locked");
    await changeStatus("unlocked");
    confirmation.resolve("yes");
    await removal;
    assert.deepEqual(calls.deleteKey, []);
    assert.equal(state.keys.length, 1);
});

test("management isolates Keys load errors and discards stale Keys metadata after lock or unload", async () => {
    const {state, vault, controller, changeStatus} = createPage({status:"unlocked"});
    await controller.load();
    vault.keys.list = async () => { throw new Error("Keys require the current vault layout."); };
    await controller.refresh();
    assert.match(state.keysError, /current vault layout/u);
    assert.deepEqual(state.keys, []);
    assert.equal(state.items.length, 1);
    assert.equal(state.passkeys.length, 1);

    for (const unload of [false, true]) {
        const started = Promise.withResolvers();
        const pending = Promise.withResolvers();
        vault.keys.list = () => { started.resolve(); return pending.promise; };
        const refresh = controller.refresh();
        await started.promise;
        if (unload) controller.unload();
        else {
            await changeStatus("locked");
            vault.keys.list = async () => [{...key, name:"new-session"}];
            await changeStatus("unlocked");
        }
        pending.resolve([key]);
        await refresh;
        assert.deepEqual(state.keys.map(item => item.name), unload ? [] : ["new-session"]);
        assert.equal(state.keysError, "");
    }
});

test("management lists Certificates before Keys, refreshes mutations, and isolates certificate errors", async () => {
    const {state, vault, calls, controller, page, change, changeStatus} = createPage({status:"unlocked"});
    await controller.load();
    assert.equal(calls.listCertificates, 1);
    assert.deepEqual(state.certificates.map(item => [item.id, item.name, item.label, item.typeDisplay, item.formatDisplay, item.sizeDisplay]),
        [[certificate.id, certificate.name, certificate.label, "Personal", "PKCS#12", "4 B"]]);
    assert.match(VaultPage.template, /certificate in state\.certificates" x-key="id"/u);
    assert.ok(VaultPage.template.indexOf("x-attr:label=\"'Certificates'") < VaultPage.template.indexOf("x-attr:label=\"'Keys'"));
    assert.doesNotMatch(VaultPage.template, /export|x-download/iu);
    assert.equal("exportCertificate" in controller, false);
    assert.equal("downloadCertificate" in controller, false);

    await controller.addCertificate();
    await controller.editCertificate(certificateButton);
    const href = "page:x:/pages/preferences/vault-certificate.js";
    assert.deepEqual(calls.navigate, [
        {href, page, open:"stack", params:{}},
        {href, page, open:"stack", params:{"certificate-name":certificate.name}}
    ]);
    const list = vault.certificates.list;
    vault.certificates.list = async () => { throw new Error("Unreadable certificate metadata."); };
    await change("certificate");
    assert.equal(state.certificatesError, "Unreadable certificate metadata.");
    assert.deepEqual(state.certificates, []);
    assert.deepEqual(state.items.map(item => item.id), [secret.id]);
    assert.deepEqual(state.passkeys.map(item => item.id), [passkey.id]);
    assert.deepEqual(state.keys.map(item => item.id), [key.id]);

    vault.certificates.list = list;
    await change("certificate");
    await controller.removeCertificate(certificateButton);
    assert.deepEqual(calls.removeCertificate, [certificate.name]);
    assert.match(calls.confirm[0].message, /locally stored original container.*private-key/u);
    assert.deepEqual(state.certificates, []);

    const pending = Promise.withResolvers();
    const started = Promise.withResolvers();
    vault.certificates.list = () => { started.resolve(); return pending.promise; };
    const refreshing = change("certificate");
    await started.promise;
    await changeStatus("locked");
    pending.resolve([certificate]);
    await refreshing;
    assert.deepEqual(state.certificates, []);
    controller.unload();
    assert.equal(state.certificatesError, "");
});

test("all five collections and saved entity editors display read-only usage metadata", async () => {
    assert.equal([...VaultPage.template.matchAll(/label="Created"[^>]*><\/x-listview-column>\s+<x-listview-column label="Last used"[^>]*><\/x-listview-column>\s+<x-listview-column label="Actions"/gu)].length, 5);
    for (const page of [SecretPage, KeyPage, CertificatePage, PasskeyPage, IdentityPage, ConnectionPage]) {
        assert.match(page.template, /label="Last used" readonly x-prop:value="state.lastUsedDisplay"/u);
        assert.equal(page.state.lastUsedDisplay, "");
    }

    // Normal refreshes pick up committed usage without a usage-specific event.
    const {state, vault, controller} = createPage({status:"unlocked"});
    await controller.load();
    for (const row of [state.certificates, state.identities, state.keys, state.passkeys, state.items]) {
        assert.equal(row[0].lastUsedDisplay, "Never");
    }
    let lastUsedAt = "2026-12-04T15:31:00.002Z";
    vault.passkeys.list = async () => [{...passkey, lastUsedAt}];
    await controller.refresh();
    const firstDisplay = new Date(lastUsedAt).toLocaleString(undefined, {dateStyle:"short", timeStyle:"short"});
    assert.equal(state.passkeys[0].lastUsedDisplay, firstDisplay);

    lastUsedAt = "2026-12-04T15:32:00.002Z";
    await controller.refresh();
    assert.equal(state.passkeys[0].lastUsedDisplay, new Date(lastUsedAt).toLocaleString(undefined, {dateStyle:"short", timeStyle:"short"}));
    assert.notEqual(state.passkeys[0].lastUsedDisplay, firstDisplay);
});
