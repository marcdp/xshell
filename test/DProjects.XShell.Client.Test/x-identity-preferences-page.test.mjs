import assert from "node:assert/strict";
import test from "node:test";

import IdentitiesPage from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-identity/pages/preferences/identities.js";
import IdentityDetailPage from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-identity/pages/preferences/identities-detail.js";
import ContractSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/contract.schema.json" with {type: "json"};
import PageSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/page.schema.json" with {type: "json"};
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

function controller(pageDefinition, input, overrides) {
    // Capture service boundaries and run the actual Page controllers with detached state.
    const state = {...structuredClone(pageDefinition.state), ...input};
    const calls = {navigate: [], confirm: [], remove: [], add: [], update: [], close: 0, subscriptions: []};
    const bus = {};
    const page = {host: {querySelector: () => ({validate: () => []})}, async close() { calls.close++; }};
    const principal = {
        async listProviders() { return structuredClone(providers); },
        async listDefinitions() { return [structuredClone(signature)]; },
        async getDefinition() { return structuredClone(existing); },
        async removeIdentity(value) { calls.remove.push(value); return true; },
        async addIdentity(...args) { calls.add.push(structuredClone(args)); },
        async updateIdentity(...args) { calls.update.push(structuredClone(args)); },
        ...overrides
    };
    const instance = pageDefinition.controller({state, principal, page, bus,
        navigation: {async navigate(value) { calls.navigate.push(value); }},
        dialog: {async confirm(value) { calls.confirm.push(value); return "yes"; }},
        events: {on(target, type, method) { assert.equal(target, bus); calls.subscriptions.push({type, method}); }}
    });
    return {state, calls, page, instance};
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
    assert.deepEqual(calls.remove, [realm]);
    await instance.onDefinitionsChanged();
    assert.ok(state.ready);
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
    const {state, calls, instance} = controller(IdentityDetailPage);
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
    instance.credentialsChanged({event: {detail: {newValue: {token: "private-token"}}}});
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

test("Identity editor validates privately and clears credentials on vault lock, cancellation, provider changes and unload", async () => {
    const {state, calls, instance, page} = controller(IdentityDetailPage, {identityRealm: realm});
    await instance.load();
    state.mode = "replace";
    instance.modeChanged();
    instance.credentialsChanged({event: {detail: {newValue: {token: "private-token"}}}});
    page.host.querySelector = selector => ({validate: () => selector.includes("credentialsEditor") ? [{message: "private-token"}] : []});
    await instance.save();
    assert.deepEqual(calls.update, []);
    assert.equal(state.error, "Check the supplied credentials.");
    instance.onVaultStatusChanged({detail: {status: "locked"}});
    assert.deepEqual(state.credentials, {});
    state.credentials = {token: "private-token"};
    await instance.cancel();
    assert.deepEqual(state.credentials, {});

    const fresh = controller(IdentityDetailPage);
    await fresh.instance.load();
    fresh.state.credentials = {token: "private-token"};
    fresh.state.provider = "httpSignature";
    fresh.instance.providerChanged();
    assert.equal(fresh.state.generatesPublicKey, true);
    assert.deepEqual(fresh.state.credentials, {});
    fresh.state.credentials = {token: "private-token"};
    fresh.instance.unload();
    assert.deepEqual(fresh.state.credentials, {});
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
