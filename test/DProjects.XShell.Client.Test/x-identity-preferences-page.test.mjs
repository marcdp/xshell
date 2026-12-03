import assert from "node:assert/strict";
import test from "node:test";

import IdentitiesPage from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-identity/pages/preferences/identities.js";
import IdentityDetailPage from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-identity/pages/preferences/identities-detail.js";
import ContractSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/contract.schema.json" with {type: "json"};
import PageSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/page.schema.json" with {type: "json"};
import Bus from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/bus.js";
import Events from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/events.js";
import JsonValidator from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/json-validator.js";

const realm = "https://example.test/files/";
const claims = [{type: "role", value: "read"}, {type: "role", value: "write"}];
const optionsSchema = {type: "object", properties: {secret: {type: "string"}}};
const credentialsSchema = {type: "object", required: ["token"], properties: {token: {type: "string", writeOnly: true}}};
const providers = [
    {id: "custom", label: "Custom authentication", defaults: {label: "default"}, optionsSchema: {type: "object", properties: {label: {type: "string"}}}},
    {id: "httpBearer", label: "HTTP Bearer", referenceOption: "secret", defaults: {secret: "default"}, optionsSchema, credentialsSchema},
    {id: "httpSignature", label: "HTTP Message Signature", defaults: {}, optionsSchema: {type: "object", properties: {}}, generatesPublicKey: true}
];
const existing = {realm, authenticationType: "httpBearer", revision: {id: "registration", revision: 3}, claims,
    editable: true, options: {secret: "shared"}, credentialSource: "reference", status: "available"};
const signature = {...existing, authenticationType: "httpSignature", options: {}, credentialSource: "generated",
    publicKey: {fingerprint: "public-fingerprint", pem: "public-pem", jwk: {kty: "EC"}}};

function controller(pageDefinition, input, overrides, confirm = async () => "yes") {
    // Capture service boundaries and run the actual Page controllers with detached state.
    const state = {...structuredClone(pageDefinition.state), ...input};
    const calls = {navigate: [], confirm: [], remove: [], add: [], update: [], close: 0, subscriptions: []};
    const bus = new Bus({});
    bus._channel.port1.unref();
    bus._channel.port2.unref();
    const events = new Events(command => instance[command]());
    const subscribe = events.on.bind(events);
    events.on = (target, type, method) => {
        assert.equal(target, bus);
        calls.subscriptions.push({type, method});
        subscribe(target, type, method);
    };
    let editor;
    const page = {host: {querySelector: selector => selector.includes("credentialsEditor")
        ? selector.includes(`data-revision="${editor?.revision}"`) ? editor : null
        : {validate: () => []}}, async close() { calls.close++; }};
    const principal = {
        async listProviders() { return structuredClone(providers); },
        async listDefinitions() { return [structuredClone(signature)]; },
        async getDefinition() { return structuredClone(existing); },
        async removeIdentity(...args) { calls.remove.push(args); return true; },
        async addIdentity(...args) { calls.add.push(structuredClone(args)); },
        async updateIdentity(...args) { calls.update.push(structuredClone(args)); },
        ...overrides
    };
    const instance = pageDefinition.controller({state, principal, page, bus,
        navigation: {async navigate(value) { calls.navigate.push(value); }},
        dialog: {async confirm(value) { calls.confirm.push(value); return confirm(value); }},
        events
    });
    function changeCredentials(value, source) {
        editor ??= {revision: state.credentialEditors[0].revision, validate: () => []};
        const target = source ?? editor;
        target.value = value;
        instance.credentialsChanged({event: {currentTarget: target, detail: {newValue: value}}});
        return target;
    }
    function vaultStatus(status) {
        // Synchronize with actual MessageChannel delivery, including Page unload before delivery.
        bus._channel.port1.ref();
        return new Promise(resolve => {
            const type = "secrets:status-changed";
            const done = event => {
                bus.removeEventListener(type, done);
                bus._channel.port1.unref();
                resolve(event);
            };
            bus.addEventListener(type, done);
            bus.emit(type, {status, sessionExpiresAt: null});
        });
    }
    return {state, calls, page, instance, changeCredentials, vaultStatus, remount() { editor = undefined; }};
}

test("Identity management Pages satisfy the runtime definition schema and detail uses the realm query property", () => {
    for (const page of [IdentitiesPage, IdentityDetailPage]) {
        const result = new JsonValidator().validate({...page, controller: {}}, PageSchema, {"./contract.schema.json": ContractSchema});
        assert.ok(result.valid, JSON.stringify(result.errors));
    }
    assert.deepEqual(IdentityDetailPage.contract.properties.identityRealm, {type: "string", default: "", state: true, query: true});
});

test("Identity list uses provider labels, refreshes after domain events, and opens and removes exact realms", async () => {
    const {state, calls, page, instance} = controller(IdentitiesPage);
    await instance.load();
    assert.deepEqual(calls.subscriptions, [{type: "identity:definitions-changed", method: "onDefinitionsChanged"}]);
    assert.equal(state.items[0].provider, "HTTP Message Signature");
    assert.equal(state.items[0].localStatus, "Available locally");
    await instance.add();
    await instance.edit({event: {detail: {value: realm}}});
    const explicit = {event: {currentTarget: {dataset: {realm}}}};
    await instance.edit(explicit);
    const href = "page:x-identity:/pages/preferences/identities-detail.js";
    assert.deepEqual(calls.navigate, [{href, page, open: "stack", params: {}},
        {href, page, open: "stack", params: {"identity-realm": realm}},
        {href, page, open: "stack", params: {"identity-realm": realm}}]);
    await instance.remove(explicit);
    assert.match(calls.confirm[0].message, /remote server/);
    assert.ok(calls.confirm[0].message.includes(realm));
    assert.deepEqual(calls.remove, [[realm, {revision: signature.revision}]]);
    await instance.onDefinitionsChanged();
    assert.ok(state.ready);
});

test("Identity list confirms the captured revision and requires another confirmation after a conflict", async () => {
    const confirmation = Promise.withResolvers();
    const conflict = "Identity changed since it was opened. Refresh the list before removing it.";
    const replacement = {...signature, revision: {id: "replacement", revision: 1}};
    let item = signature;
    const removals = [];
    const {state, calls, instance} = controller(IdentitiesPage, {}, {
        async listDefinitions() { return [structuredClone(item)]; },
        async removeIdentity(value, {revision}) {
            removals.push({value, revision});
            if (revision.id !== item.revision.id) throw Object.assign(new Error(conflict), {code: "IDENTITY_REMOVAL_CONFLICT"});
            return true;
        }
    }, () => confirmation.promise);
    await instance.load();
    const action = {event: {currentTarget: {dataset: {realm}}}};
    const removing = instance.remove(action);
    item = replacement;
    await instance.onDefinitionsChanged();
    confirmation.resolve("yes");
    await removing;
    assert.deepEqual(removals, [{value: realm, revision: signature.revision}]);
    assert.equal(state.error, conflict);
    assert.deepEqual(state.items[0].revision, replacement.revision);
    await instance.remove(action);
    assert.deepEqual(removals[1], {value: realm, revision: replacement.revision});
    assert.equal(calls.confirm.length, 2);
});

test("Identity list handles empty and error states and ignores stale refreshes after unload", async () => {
    let response = [];
    const {state, instance} = controller(IdentitiesPage, {}, {async listDefinitions() { return response; }});
    await instance.load();
    assert.deepEqual(state.items, []);
    response = Promise.reject(new Error("hidden service error"));
    await instance.refresh();
    assert.equal(state.error, "Unable to load identities.");
    const deferred = Promise.withResolvers();
    response = deferred.promise;
    const refresh = instance.refresh();
    instance.unload();
    deferred.resolve([existing]);
    await refresh;
    assert.deepEqual(state.items, []);
});

test("Identity editor discovers additional providers and sends schema-driven creation input with an explicit credential source", async () => {
    const {state, calls, instance, changeCredentials} = controller(IdentityDetailPage);
    await instance.load();
    assert.equal(state.provider, "custom");
    assert.deepEqual(state.options, {label: "default"});
    state.provider = "httpBearer";
    instance.providerChanged();
    assert.equal(state.mode, "reference");
    state.mode = "replace";
    instance.modeChanged();
    assert.equal(state.optionsSchema, null);
    assert.deepEqual(state.credentialsSchema, credentialsSchema);
    changeCredentials({token: "private-token"});
    state.realm = realm;
    instance.claimsChanged({event: {detail: {newValue: {claims}}}});
    await instance.save();
    assert.deepEqual(calls.add, [[{realm, authenticationType: "httpBearer", options: {secret: undefined}, claims}, {token: "private-token"}]]);
    assert.equal(calls.close, 1);
    assert.deepEqual(state.credentials, {});
});

test("Identity editor preserves omitted credentials and settings and treats changing source as explicit", async () => {
    const opened = controller(IdentityDetailPage, {identityRealm: realm});
    await opened.instance.load();
    assert.equal(opened.state.editing, true);
    assert.equal(opened.state.referenceName, "shared");
    assert.deepEqual(opened.state.credentials, {});
    await opened.instance.save();
    assert.deepEqual(opened.calls.update, [[realm, {realm, authenticationType: "httpBearer", claims, revision: existing.revision}, undefined]]);

    const edited = controller(IdentityDetailPage, {identityRealm: realm});
    await edited.instance.load();
    edited.state.mode = "reference";
    edited.instance.modeChanged();
    edited.instance.optionsChanged({event: {detail: {newValue: {secret: "elsewhere"}}}});
    edited.state.mode = "keep";
    edited.instance.modeChanged();
    await edited.instance.save();
    assert.equal(edited.calls.update[0][1].options, undefined);
});

test("Identity editor clears rendered credentials on Bus lock or reset and ignores stale editors", async () => {
    const opened = controller(IdentityDetailPage, {identityRealm: realm});
    const {state, calls, instance, changeCredentials, remount, vaultStatus} = opened;
    await instance.load();
    state.mode = "replace";
    instance.modeChanged();
    const pending = {token: "private-token", password: "private-password"};
    const editor = changeCredentials(pending);
    editor.validate = () => [{message: "private-token"}];
    await instance.save();
    assert.deepEqual(calls.update, []);
    assert.equal(state.error, "Check the supplied credentials.");
    assert.deepEqual(state.credentials, pending);
    const event = await vaultStatus("locked");
    assert.equal(event.type, "secrets:status-changed");
    assert.equal(event.detail.status, "locked");
    assert.deepEqual(editor.value, {});
    assert.deepEqual(state.credentials, {});
    changeCredentials(pending, editor);
    instance.credentialsChanged({event: {currentTarget: null, detail: {newValue: pending}}});
    assert.deepEqual(state.credentials, {});
    assert.deepEqual(state.claims, {claims});
    assert.equal(state.referenceName, "shared");
    assert.equal(state.realm, realm);
    assert.equal(state.mode, "replace");
    await vaultStatus("unlocked");
    remount();
    changeCredentials({token: "fresh-token"});
    changeCredentials(pending, editor);
    assert.deepEqual(state.credentials, {token: "fresh-token"});
    await vaultStatus("uninitialized");
    assert.deepEqual(state.credentials, {});
    remount();
    changeCredentials({token: "another-token"});
    await instance.cancel();
    assert.deepEqual(state.credentials, {});

    const fresh = controller(IdentityDetailPage);
    await fresh.instance.load();
    fresh.state.credentials = {token: "private-token"};
    fresh.state.provider = "httpSignature";
    fresh.instance.providerChanged();
    assert.equal(fresh.state.generatesPublicKey, true);
    assert.deepEqual(fresh.state.credentials, {});
    const queued = fresh.vaultStatus("locked");
    fresh.instance.unload();
    const revision = fresh.state.credentialEditors[0].revision;
    await queued;
    assert.equal(fresh.state.credentialEditors[0].revision, revision);
    assert.deepEqual(fresh.state.credentials, {});
});

test("Identity editor does not restore credentials when a write finishes after the vault locks", async () => {
    const pending = Promise.withResolvers();
    const {state, instance, changeCredentials, vaultStatus, remount} = controller(IdentityDetailPage, {identityRealm: realm}, {
        async updateIdentity() { await pending.promise; }
    });
    await instance.load();
    state.mode = "replace";
    instance.modeChanged();
    const editor = changeCredentials({token: "submitted-token"});
    const saving = instance.save();
    assert.equal(state.busy, true);
    await vaultStatus("locked");
    assert.deepEqual(editor.value, {});
    assert.deepEqual(state.credentials, {});
    pending.reject(new Error("vault closed"));
    await saving;
    assert.deepEqual(state.credentials, {});
    remount();
    changeCredentials({token: "retry-token"});
    assert.deepEqual(state.credentials, {token: "retry-token"});
    state.mode = "keep";
    instance.modeChanged();
    assert.deepEqual(state.credentials, {});
});

test("Identity editor prevents duplicate saves and supports copying only public key formats", async () => {
    const deferred = Promise.withResolvers();
    let writes = 0;
    const {state, calls, instance} = controller(IdentityDetailPage, {identityRealm: realm}, {
        async getDefinition() { return structuredClone(signature); },
        async updateIdentity() { writes++; await deferred.promise; }
    });
    await instance.load();
    assert.deepEqual(state.publicKey, signature.publicKey);
    const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    const copied = [];
    Object.defineProperty(navigator, "clipboard", {configurable: true, value: {async writeText(value) { copied.push(value); }}});
    try {
        for (const format of ["pem", "jwk", "private"]) await instance.copyPublicKey({event: {currentTarget: {dataset: {format}}}});
    } finally {
        if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
        else delete navigator.clipboard;
    }
    assert.deepEqual(copied, ["public-pem", JSON.stringify({kty: "EC"}, null, 2)]);
    const saving = instance.save();
    await instance.save();
    assert.equal(writes, 1);
    instance.unload();
    deferred.resolve();
    await saving;
    assert.equal(calls.close, 0);
});
