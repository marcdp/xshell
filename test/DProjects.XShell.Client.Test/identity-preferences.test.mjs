import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";

import IdentitiesPage from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/pages/preferences/identities.js";
import IdentityRemovalPage from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/pages/preferences/identities-remove.js";
import IdentityPage from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/pages/preferences/identities-detail.js";
import VaultPage from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/pages/preferences/vault.js";
import JsonValidator from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/json-validator.js";
import ContractSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/contract.schema.json" with {type:"json"};
import PageSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/page.schema.json" with {type:"json"};

const first = {id:"6d9fc7bd-abcb-4e75-901d-3d9d4f87c879", revision:1, name:"first", provider:"manual", label:"Shared label", issuer:"Registry", subject:"first",
    description:"Metadata only", claims:[], createdAt:"2026-01-01T10:00:00.000Z", modifiedAt:"2026-01-01T10:00:00.000Z", lastUsedAt:null};
const second = {...first, id:"ecbbae5a-c53f-47b6-ac37-c080e70cc8bc", name:"second", provider:"corporate", subject:"second"};
const code = (code, message = code) => Object.assign(new Error(message), {code});
const fromRow = (id, collection) => ({event:{currentTarget:{dataset:{id, collection}}}});

function fixture(definition, settings = {}) {
    // Mocks record dependency resolution; asynchronous gates control exactly when an operation can complete.
    const listeners = new Map(), calls = {resolved:[], confirm:[], open:[], navigate:[], list:[], remove:[], update:[], create:[], close:0,
        manage:[], picker:[], workflows:[]};
    const state = {...structuredClone(definition.state), ...settings.state};
    let records = new Map([first, second].map(item => [item.id, structuredClone(item)]));
    let generation = new AbortController(), session = new AbortController();
    const collections = ["secrets", "keys", "certificates", "connections"];
    const vault = {
        status:"locked", sessionMinutes:60, resetProgress:null, options:{pageUnlock:"page:x:/pages/preferences/vault-unlock.js"},
        get generationSignal() { return generation.signal; }, get sessionSignal() { return session.signal; },
        async ready() { return this.status; },
        ...Object.fromEntries(collections.map(collection => [collection, {
            async list(scope) { calls.list.push({collection, scope}); return []; },
            async remove(name, scope) { calls.remove.push({collection, name, scope}); }
        }])),
        passkeys:{async list() { return []; }},
        orphans:{async list() { return []; }, async remove(options) { calls.remove.push(options); }}
    };
    vault.connections.listProviders = async () => [{id:"httpBasic", label:"HTTP Basic"}];
    const identities = {
        generationSignal:settings.generationSignal,
        async get(id) {
            if (!records.has(id)) return;
            return {id, ...Object.fromEntries(collections.map(collection => [collection, {
                list:options => vault[collection].list({identityId:id, ...options}),
            }]))};
        },
        async list() { return [...records.values()].map(item => structuredClone(item)); },
        async listProviders() { return [{id:"manual", label:"Manual", icon:"x-profile", description:"Edit locally"},
            {id:"corporate", label:"Corporate", icon:"x-lock"}]; },
        async createWithProvider(id) { calls.workflows.push(id); return {id:first.id}; },
        async manage(id, input, options) {
            if (!input?.edit) return void calls.manage.push(id);
            const {provider, signal} = options;
            signal.throwIfAborted();
            const {collection, args} = input.edit;
            try {
                if (!records.has(id)) throw code("identity-not-found");
                assert.equal(records.get(id).provider, provider);
                if (collection === undefined) return {ok:true, value:await this.update(id, ...args)};
                await vault[collection].remove(args[0], {identityId:id, ...args[1]});
                await emit("vault:changed", {kind:kinds[collection]});
                return {ok:true};
            } catch (error) { return {ok:false, error}; }
        },
        async has(id) { return records.has(id); },
        async getInfo(id) { return structuredClone(records.get(id)); },
        async getByName(name) { return [...records.values()].find(record => record.name === name); },
        async update(id, changes, options) {
            calls.update.push({id, changes, options});
            const current = records.get(id);
            if (!current) throw code("identity-not-found");
            if (options.expectedRevision !== current.revision) throw code("identity-conflict");
            const saved = {...current, ...changes, revision:current.revision + 1};
            records.set(id, saved);
            return saved;
        },
        async remove(id, options) {
            calls.remove.push({id, options});
            records.delete(id);
        }
    };
    const dialog = {
        async confirm(options) { calls.confirm.push(options); return "yes"; },
        async open(options) { calls.open.push(options); return null; },
        async picker(options) { calls.picker.push(options); return null; }
    };
    const navigation = {async navigate(options) { calls.navigate.push(options); }};
    const page = {async close(result) { calls.close++; calls.result = result; }};
    const bus = new EventTarget();
    let controller;
    const events = {on(target, type, listener) {
        if (target !== bus) return target.addEventListener(type, listener);
        listeners.set(type, [...(listeners.get(type) ?? []), listener]);
    }};
    const emit = async (type, detail) => {
        await Promise.all((listeners.get(type) ?? []).map(listener => typeof listener === "string" ? controller[listener]({detail}) : listener({detail})));
    };
    const services = {resolve(name) { calls.resolved.push(name); return vault; }};
    const context = settings.context ?? (definition === IdentityPage && state.identityId == null ? {stage(options) {
        calls.create.push(options);
        return options;
    }} : {});
    const params = {state, vault, getVault:() => services.resolve("vault"), identities, dialog, services, navigation, page, bus, events, context};
    controller = definition.controller(params);
    return {state, calls, vault, identities, dialog, controller, records, emit, page,
        changeSession(status, replace = false, notify = true) {
            // State and direct signals change before the notification, as in the document Vault proxy.
            vault.status = status;
            const old = session;
            session = new AbortController();
            old.abort();
            if (replace) { const prior = generation; generation = new AbortController(); prior.abort(); }
            if (notify) return emit("vault:status-changed", {status});
        }
    };
}

test("Core Preferences registers peer Identities and Vault entries and new Pages validate", async () => {
    const manifest = await readFile(new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/x/manifest.jsonc", import.meta.url), "utf8");
    assert.match(manifest, /"id": "identities", "label": "Identities", "href": "\/pages\/preferences\/identities\.js"/u);
    assert.match(manifest, /"id": "vault", "label": "Vault"/u);
    for (const definition of [IdentitiesPage, IdentityPage, IdentityRemovalPage, VaultPage]) {
        const result = new JsonValidator().validate({...definition, controller:{}}, PageSchema, {"./contract.schema.json":ContractSchema});
        assert.equal(result.valid, true, JSON.stringify(result.errors));
    }
});

test("Identity creation prefills a suggested name and preserves the draft on a duplicate", async () => {
    const f = fixture(IdentityPage, {state:{initialName:first.name}});
    await f.controller.load();
    assert.equal(IdentityPage.contract.properties.initialName.query, true);
    assert.equal(f.state.name, first.name);
    f.state.description = "Keep this draft";
    await f.controller.save();
    assert.match(f.state.error, /Choose a different name/u);
    assert.equal(f.calls.close, 0);
    assert.deepEqual([f.state.persistedId, f.state.name, f.state.label, f.state.description], [null, first.name, "", "Keep this draft"]);
    f.state.name = "available";
    await f.controller.save();
    assert.equal(f.calls.result.name, "available");
    assert.equal(f.calls.result.label, "");
    assert.equal(f.calls.close, 1);
    assert.equal(f.state.persistedId, null);
});

test("Identity inventory is independent, uniquely keyed and refreshes on registry changes", async () => {
    for (const status of ["locked", "uninitialized", "incompatible"]) {
        const f = fixture(IdentitiesPage);
        f.vault.status = status;
        await f.controller.load();
        assert.deepEqual(f.calls.resolved, []);
        assert.deepEqual(f.calls.list, []);
        assert.deepEqual(f.calls.open, []);
        assert.deepEqual(f.state.items.map(item => [item.name, item.label, item.id]), [
            ["first", "Shared label", first.id], ["second", "Shared label", second.id]
        ]);
        assert.equal(f.state.items[0].createdDisplay, new Date(first.createdAt).toLocaleDateString());
        assert.equal(f.state.items[0].lastUsedDisplay, "Never");
        await f.controller.edit(fromRow(second.id));
        assert.deepEqual(f.calls.manage, [second.id]);
        assert.deepEqual(f.state.items.map(item => item.providerLabel), ["Manual", "Corporate"]);
    }

    const f = fixture(IdentitiesPage);
    await f.controller.load();
    f.records.delete(first.id);
    await f.emit("identities:changed", {id:first.id, action:"removed"});
    assert.deepEqual(f.state.items.map(item => item.id), [second.id]);
    assert.equal(f.state.loadError, "");
    const list = f.identities.list;
    f.identities.list = async () => { throw code("identity-record-invalid"); };
    await f.controller.refresh();
    assert.equal(f.state.loadError, "identity-record-invalid");
    assert.equal(f.state.loading, false);
    f.identities.list = list;
    await f.emit("identities:changed", {id:second.id, action:"updated"});
    assert.equal(f.state.loadError, "");
});

test("Identity creation stages the exact public fields and management respects the observed revision", async () => {
    const f = fixture(IdentityPage);
    await f.controller.load();
    assert.equal(f.state.persistedId, null);
    f.state.name = "new-principal";
    f.state.issuer = "  ExTernal issuer  ";
    f.state.subject = " CaseSensitive ";
    f.state.claims = [{type:"", value:"first"}];
    await f.controller.save();
    assert.match(f.state.error, /nonblank type/u);
    assert.deepEqual(f.calls.create, []);
    assert.equal(f.calls.close, 0);
    f.state.claims = [{type:"department", value:""}, {type:"department", value:"first"}];
    await f.controller.save();
    assert.deepEqual(f.calls.create[0], {name:"new-principal", label:"", description:"", issuer:"  ExTernal issuer  ", subject:" CaseSensitive ",
        claims:[{type:"department", value:""}, {type:"department", value:"first"}]});
    assert.equal(f.calls.close, 1);
    assert.equal(f.state.persistedId, null);
    assert.deepEqual(f.calls.resolved, []);
    const saved = {...first, ...f.calls.result, revision:2};

    const unchanged = fixture(IdentityPage, {state:{identityId:first.id}});
    unchanged.records.set(first.id, saved);
    await unchanged.controller.load();
    await unchanged.controller.save();
    assert.deepEqual(unchanged.calls.update, []);
    assert.equal(unchanged.calls.close, 1);

    // Even a changed query cannot change the originally admitted identity.
    const edit = fixture(IdentityPage, {state:{identityId:first.id}});
    edit.records.set(first.id, {...saved, label:"Friendly name"});
    await edit.controller.load();
    edit.state.identityId = second.id;
    edit.state.name = "not-an-edit";
    edit.state.label = "";
    edit.state.issuer = edit.state.subject = "";
    edit.state.claims[0].value = "Updated after creation";
    await edit.controller.save();
    assert.deepEqual(edit.calls.update, [{id:first.id, changes:{label:"", issuer:null, subject:null, claims:[
        {type:"department", value:"Updated after creation"}, {type:"department", value:"first"}
    ]}, options:{expectedRevision:2}}]);
    assert.equal(edit.calls.close, 1);
    for (const identityId of ["", "invalid", "2cebafa4-4f3d-41c5-976a-e2d6ae5cc85f"]) {
        const invalid = fixture(IdentityPage, {state:{identityId}});
        await invalid.controller.load();
        assert.equal(invalid.state.ready, false);
        assert.match(invalid.state.error, /valid Identity UUID|no longer exists/u);
        await invalid.controller.save();
        assert.deepEqual(invalid.calls.create, []);
    }
});

test("An initial Identity read failure reports a load error and leaves editing unavailable", async () => {
    const f = fixture(IdentityPage, {state:{identityId:first.id}});
    f.identities.getInfo = async () => { throw new Error("Registry unavailable"); };
    await f.controller.load();
    assert.deepEqual([f.state.persistedId, f.state.ready, f.state.error], [null, false, "Registry unavailable"]);
    await f.controller.save();
    assert.deepEqual([f.calls.create, f.calls.update], [[], []]);
});

test("Obsolete Identity operations report the usual errors in the inventory and editor", async () => {
    const active = new AbortController();
    const list = fixture(IdentitiesPage), editor = fixture(IdentityPage, {state:{identityId:first.id}});
    for (const f of [list, editor]) f.identities.generationSignal = active.signal;
    const update = editor.identities.update, removeIdentity = list.identities.remove, listIdentities = list.identities.list;
    editor.identities.update = (...args) => { active.signal.throwIfAborted(); return update(...args); };
    list.identities.remove = (...args) => { active.signal.throwIfAborted(); return removeIdentity(...args); };
    list.identities.list = () => { active.signal.throwIfAborted(); return listIdentities(); };
    await Promise.all([list.controller.load(), editor.controller.load()]);
    editor.state.label = "Unsaved obsolete draft";
    const confirmation = Promise.withResolvers();
    list.dialog.open = () => confirmation.promise;
    const remove = list.controller.remove(fromRow(first.id));
    active.abort(code("identity-context-invalid", "The Identity storage context is no longer active. Reload XShell to continue."));
    for (const f of [list, editor]) f.records.set(first.id, {...first, description:"Replaced at the same revision"});
    confirmation.resolve({confirmed:true, cascade:false});
    await remove;
    await editor.controller.save();
    assert.deepEqual(list.calls.remove, []);
    assert.deepEqual(editor.calls.update, []);
    assert.ok(list.state.items.some(item => item.id === first.id));
    assert.match(list.state.error, /Reload XShell/u);
    await list.controller.refresh();
    assert.deepEqual(list.state.items, []);
    assert.deepEqual(editor.calls.resolved, ["vault"]);
    assert.equal(editor.state.ready, true);
    assert.equal(editor.state.label, "Unsaved obsolete draft");
    assert.equal(editor.records.get(first.id).label, first.label);
    assert.match(editor.state.error, /Reload XShell/u);
    assert.match(list.state.loadError, /Reload XShell/u);

    const delayed = fixture(IdentityPage, {state:{identityId:first.id}});
    delayed.identities.getInfo = () => active.signal.throwIfAborted();
    await delayed.controller.load();
    assert.equal(delayed.state.ready, false);
    assert.match(delayed.state.error, /Reload XShell/u);
});

test("The Identity editor reads metadata on open and reports stale or missing records on save", async () => {
    const f = fixture(IdentityPage, {state:{identityId:first.id}});
    const getInfo = f.identities.getInfo;
    let reads = 0;
    f.identities.getInfo = (...args) => { reads++; return getInfo(...args); };
    await f.controller.load();
    f.state.description = "Unsaved draft";
    f.records.set(first.id, {...first, revision:2, description:"Updated remotely"});
    await f.emit("identities:changed", {id:first.id});
    assert.equal(f.state.error, "");
    assert.equal(f.state.description, "Unsaved draft");
    await f.controller.save();
    assert.deepEqual(f.calls.update, [{id:first.id, changes:{description:"Unsaved draft"}, options:{expectedRevision:1}}]);
    assert.equal(f.state.error, "This Identity changed. Reopen it before making further changes.");
    assert.equal(f.state.description, "Unsaved draft");
    assert.equal(f.records.get(first.id).description, "Updated remotely");

    f.state.label = "Keep this draft";
    f.records.delete(first.id);
    await f.emit("identities:changed", {id:first.id, action:"removed"});
    assert.deepEqual([f.state.ready, f.state.persistedId], [true, first.id]);
    assert.match(f.state.error, /no longer exists/u);
    await f.controller.save();
    assert.equal(f.calls.update.length, 1);
    assert.equal(f.state.error, "This Identity no longer exists.");
    assert.equal(f.state.label, "Keep this draft");
    assert.deepEqual(f.calls.create, []);
    assert.equal(f.calls.close, 0);
    assert.deepEqual(f.calls.resolved, ["vault"]);
    assert.equal(reads, 1);
});

test("Identity confirmation defaults to restricted removal and returns explicit choices", async () => {
    const state = {...IdentityRemovalPage.state}, closed = [];
    const dialog = IdentityRemovalPage.controller({state, page:{close(result) { closed.push(result); }}});
    assert.equal(state.cascade, false);
    assert.match(IdentityRemovalPage.template, /type="checkbox" label="Remove all associated Vault resources" x-model="state.cascade"/u);
    dialog.cancel();
    dialog.remove();
    state.cascade = true;
    dialog.remove();
    assert.deepEqual(closed, [undefined, {confirmed:true, cascade:false}, {confirmed:true, cascade:true}]);
});

test("Identity removal uses the observed revision and selected scope without unlocking or retrying", async () => {
    for (const behavior of ["decline", "removed", "cascade", "locked", "stale", "owned", "partial", "uncertain", "reset"]) {
        const f = fixture(IdentitiesPage);
        await f.controller.load();
        let attempts = 0;
        f.identities.remove = async (id, expected) => {
            assert.equal(id, second.id);
            assert.deepEqual(expected, {cascade:["cascade", "partial"].includes(behavior), expectedRevision:second.revision});
            attempts++;
            if (["removed", "cascade"].includes(behavior)) { f.records.delete(id); return; }
            if (behavior === "partial") throw code("identity-removal-partial");
            if (behavior === "owned") throw code("identity-owned-resources");
            if (behavior === "stale") throw code("identity-conflict");
            if (behavior === "uncertain") throw new Error("Vault worker connection was lost.");
            if (behavior === "reset") throw new Error("Vault reset is in progress.");
            throw code("identity-removal-locked", "Vault is locked.");
        };
        f.dialog.open = async options => {
            f.calls.open.push(options);
            return behavior === "decline" ? undefined : {confirmed:true, cascade:["cascade", "partial"].includes(behavior)};
        };
        await f.controller.remove(fromRow(second.id));
        assert.equal(attempts, behavior === "decline" ? 0 : 1);
        assert.equal(f.state.items.some(item => item.id === second.id), !["removed", "cascade"].includes(behavior));
        assert.deepEqual(f.calls.open, [{href:"page:x:/pages/preferences/identities-remove.js", context:{name:second.name}}]);
        assert.deepEqual(f.calls.resolved, []);
        if (behavior === "owned") {
            assert.match(f.state.error, /Remove all associated Vault resources/u);
            assert.deepEqual(f.calls.navigate, []);
        }
        if (behavior === "stale") assert.match(f.state.error, /Identity changed/u);
        if (behavior === "uncertain") assert.match(f.state.error, /connection was lost/u);
        if (behavior === "locked") assert.equal(f.state.error, "Unlock Vault before removing this Identity.");
        if (behavior === "partial") assert.match(f.state.error, /resources were removed.*Refresh and retry/u);
        if (behavior === "reset") assert.equal(f.state.error, "Vault reset is in progress.");
    }
});


test("Vault displays distinct providers and routes owned changes to the Identity workflow", async () => {
    const f = fixture(VaultPage);
    const items = [first, second].map(({id, revision, createdAt}, index) => ({id:crypto.randomUUID(), identityId:id, revision,
        name:"same-token", label:index ? "Other token" : "First token", createdAt}));
    f.vault.connections.listProviders = async () => [];
    for (const collection of ["secrets", "connections"]) {
        f.vault[collection].list = async scope => {
            f.calls.list.push({collection, scope});
            return items.filter(item => scope.all || scope.identityId === item.identityId);
        };
    }
    await f.changeSession("unlocked");
    f.records.set(first.id, {...first, label:first.name});
    f.records.set(second.id, {...second, label:""});
    await f.controller.load();
    assert.deepEqual(f.state.identityOptions.map(option => option.label), ["All", "Unassociated", "first", "second"]);
    assert.deepEqual(f.state.secrets.map(item => item.id), items.map(item => item.id));
    assert.deepEqual(f.state.secrets.map(({identity, label}) => [identity, label]), [["first · Manual", "First token"], ["second · Corporate", "Other token"]]);
    await f.controller.editResource(fromRow(items[1].id, "secrets"));
    assert.deepEqual(f.calls.manage, [second.id]);
    await f.controller.removeResource(fromRow(items[1].id, "secrets"));
    assert.deepEqual(f.calls.remove, []);

    const select = value => f.controller.changeIdentity({event:{detail:{newValue:value}}});
    await select(first.id);
    assert.deepEqual(f.state.secrets.map(item => item.id), [items[0].id]);
    await f.controller.addResource(fromRow(undefined, "secrets"));
    assert.deepEqual(f.calls.manage, [second.id, first.id]);
    await select("unassociated");
    assert.deepEqual(f.state.connections, []);
    assert.deepEqual(f.state.secrets, []);
    assert.equal(f.calls.list.some(item => item.collection === "connections" && item.scope.identityId === null), false);

    f.vault.secrets.list = async () => { throw code("vault-orphaned-resource"); };
    await select("all");
    assert.match(f.state.inventoryErrors.secrets, /verified orphans/u);
});

test("The Vault lists verified orphans independently and refreshes after confirmed removal", async () => {
    const f = fixture(VaultPage);
    const orphan = {collection:"keys", identityId:first.id, id:crypto.randomUUID(), revision:3, name:"selected orphan", label:"Previous signing key"};
    const row = fromRow("keys:" + orphan.id);
    let records = [orphan], orphanReads = 0;
    f.vault.orphans.list = async (...args) => {
        assert.deepEqual(args, []);
        orphanReads++;
        return records;
    };
    f.vault.orphans.remove = async options => {
        f.calls.remove.push(options);
        records = [];
    };
    await f.controller.load();
    assert.equal(orphanReads, 0);
    await f.changeSession("unlocked");
    assert.equal(orphanReads, 1);
    assert.deepEqual(f.state.orphans[0], {...orphan, rowId:"keys:" + orphan.id, kind:"key", icon:"x-key", lastUsed:"Never"});

    await f.controller.changeIdentity({event:{detail:{newValue:"unassociated"}}});
    assert.equal(f.state.orphans[0].id, orphan.id);
    assert.equal(orphanReads, 1);
    f.dialog.confirm = async () => "no";
    await f.controller.removeOrphan(row);
    assert.deepEqual(f.calls.remove, []);
    assert.equal(f.state.orphans.length, 1);

    f.dialog.confirm = async () => "yes";
    const listCalls = f.calls.list.length;
    await f.controller.removeOrphan(row);
    assert.deepEqual(f.calls.remove, [{collection:"keys", id:orphan.id, identityId:first.id, expectedRevision:3}]);
    assert.deepEqual(f.state.orphans, []);
    assert.equal(orphanReads, 2);
    assert.ok(f.calls.list.length > listCalls);

    f.vault.orphans.list = async () => { throw new Error("Identity registry unavailable."); };
    await f.controller.refresh();
    assert.equal(f.state.inventoryErrors.orphans, "Identity registry unavailable.");
    await f.changeSession("locked");
    assert.deepEqual(f.state.orphans, []);
    assert.equal(f.state.inventoryErrors.orphans, undefined);
});


const kinds = {connections:"connection", secrets:"secret", keys:"key", certificates:"certificate"};

test("Identity detail lists metadata and manages each collection by owner and exact resource UUID", async () => {
    const f = fixture(IdentityPage, {state:{identityId:first.id}});
    const inventories = {};
    for (const collection of Object.keys(kinds)) {
        const records = inventories[collection] = [first.id, second.id, null].map(identityId => ({
            id:crypto.randomUUID(), identityId, revision:3, name:"shared", label:"Display label", createdAt:first.createdAt,
            algorithm:"ECDSA", namedCurve:"P-256", type:"public", format:"pem", size:128, authType:"httpBasic", realm:"https://example.test/"
        }));
        f.vault[collection].list = async scope => {
            assert.deepEqual(scope, {identityId:first.id, interactive:false});
            return records;
        };
        f.vault[collection].remove = async (name, scope) => {
            f.calls.remove.push({collection, name, scope});
            records.splice(records.findIndex(record => record.id === scope.expectedId), 1);
        };
        f.vault[collection].get = () => assert.fail("Inventories must not read confidential values");
    }
    await f.controller.load();
    await f.changeSession("unlocked");
    for (const [collection, kind] of Object.entries(kinds)) {
        const item = inventories[collection][0];
        assert.deepEqual(f.state[collection].map(row => row.id), [item.id]);
        assert.equal(Object.hasOwn(f.state[collection][0], "identityId"), false);
        await f.controller.editResource(fromRow(inventories[collection][1].id, collection));
        await f.controller.addResource(fromRow(undefined, collection));
        await f.controller.editResource(fromRow(item.id, collection));
        assert.ok(f.calls.navigate.slice(-2).every(options => !Object.hasOwn(options, "context")));
        assert.deepEqual(f.calls.navigate.slice(-2).map(({href, open, params}) => ({href, open, params})), [
            {href:"page:x:/pages/preferences/vault-" + kind + ".js", open:"stack", params:{"identity-id":first.id}},
            {href:"page:x:/pages/preferences/vault-" + kind + ".js", open:"stack",
                params:{"identity-id":first.id, [kind + "-id"]:item.id}}
        ]);
        f.dialog.confirm = async () => "no";
        await f.controller.removeResource(fromRow(item.id, collection));
        assert.equal(f.state[collection].length, 1);
        f.dialog.confirm = async options => { f.calls.confirm.push(options); return "yes"; };
        await f.controller.removeResource(fromRow(item.id, collection));
        assert.deepEqual(f.calls.confirm.at(-1), {title:"Remove " + kind + "?", variant:"yesno",
            message:"Permanently remove " + kind + " 'shared'?"});
        const {signal, ...scope} = f.calls.remove.at(-1).scope;
        assert.ok(signal instanceof AbortSignal);
        assert.deepEqual(scope, {identityId:first.id, expectedId:item.id, expectedRevision:3, interactive:false});
        assert.deepEqual(f.state[collection], []);
        assert.deepEqual(inventories[collection].map(record => record.identityId), [second.id, null]);
    }
    assert.equal(f.calls.navigate.length, 8);
});

test("Identity detail requires explicit authentication and keeps drafts through events and errors", async () => {
    const f = fixture(IdentityPage, {state:{identityId:first.id}});
    const entry = {id:crypto.randomUUID(), identityId:first.id, revision:1, name:"test", label:"test", createdAt:first.createdAt};
    let records = [];
    f.vault.secrets.list = async () => records;
    f.vault.keys.list = async () => { throw new Error("Keys unavailable."); };
    await f.controller.load();
    await f.controller.refreshResources();
    assert.equal(f.state.vaultStatus, "locked");
    assert.deepEqual(f.calls.open, []);
    assert.deepEqual(f.calls.list, []);
    assert.equal(f.state.name, first.name);
    f.state.description = "Draft description";
    f.state.claims = [{type:"test", value:"Draft claim"}];
    await f.changeSession("uninitialized");
    assert.equal(f.state.vaultStatus, "uninitialized");
    f.dialog.open = async options => { f.calls.open.push(options); await f.changeSession("unlocked"); };
    await f.controller.openUnlock();
    assert.deepEqual(f.calls.open, [{href:f.vault.options.pageUnlock}]);
    assert.equal(f.state.vaultStatus, "unlocked");
    assert.equal(f.state.inventoryErrors.keys, "Keys unavailable.");
    records = [entry];
    await f.emit("vault:changed", {kind:"secret", action:"saved"});
    assert.equal(f.state.secrets[0].id, entry.id);
    await f.changeSession("locked");
    assert.deepEqual(f.state.secrets, []);
    assert.deepEqual(f.state.inventoryErrors, {});
    assert.equal(f.state.description, "Draft description");
    assert.deepEqual(f.state.claims, [{type:"test", value:"Draft claim"}]);

    f.vault.ready = async () => { throw new Error("Incompatible Vault database."); };
    await f.controller.refreshResources();
    assert.equal(f.state.vaultStatus, "unavailable");
    assert.equal(f.state.vaultError, "Incompatible Vault database.");
    await f.controller.save();
    assert.equal(f.calls.update.length, 1);
    assert.equal(f.calls.close, 1);
});

test("Identity inventories discard out-of-order results, invalidated sessions, and disposed work", async () => {
    const f = fixture(IdentityPage, {state:{identityId:first.id}});
    const row = {identityId:first.id, id:crypto.randomUUID(), revision:1, name:"secret", label:"secret", createdAt:first.createdAt};
    await f.controller.load();
    await f.changeSession("unlocked");
    for (const behavior of ["newer refresh", "lock", "generation", "disposal"]) {
        const listed = Promise.withResolvers(), delayed = Promise.withResolvers();
        f.vault.secrets.list = () => { listed.resolve(); return delayed.promise; };
        const refresh = f.controller.refreshResources();
        await listed.promise;
        f.vault.secrets.list = async () => [];
        if (behavior === "newer refresh") await f.emit("vault:changed", {kind:"secret", action:"saved"});
        if (behavior === "lock") await f.changeSession("locked");
        if (behavior === "generation") await f.changeSession("unlocked", true);
        if (behavior === "disposal") f.controller.unload();
        delayed.resolve([row]);
        await refresh;
        assert.deepEqual(f.state.secrets, [], behavior);
        if (behavior === "lock") await f.changeSession("unlocked");
    }
    assert.deepEqual(f.calls.open, []);
});

test("Identity resource removal preserves stale errors and rejects confirmations after invalidation", async () => {
    for (const result of ["stale", "removed owner", "new session", "Identity generation", "disposed"]) {
        const generation = new AbortController();
        const f = fixture(IdentityPage, {state:{identityId:first.id}, generationSignal:generation.signal});
        const row = {identityId:first.id, id:crypto.randomUUID(), revision:1, name:"secret", label:"secret", createdAt:first.createdAt};
        f.vault.secrets.list = async () => [row];
        await f.controller.load();
        await f.changeSession("unlocked");
        const confirm = Promise.withResolvers(), opened = Promise.withResolvers();
        f.dialog.confirm = () => { opened.resolve(); return confirm.promise; };
        f.vault.secrets.remove = async () => { f.calls.remove.push(row.id); throw new Error("Vault record changed."); };
        const removing = f.controller.removeResource(fromRow(row.id, "secrets"));
        await opened.promise;
        if (result === "removed owner") {
            f.records.delete(first.id);
            await f.emit("identities:changed", {id:first.id, action:"removed"});
        }
        if (result === "new session") await f.changeSession("unlocked", true);
        if (result === "Identity generation") generation.abort(new Error("Reload XShell"));
        if (result === "disposed") f.controller.unload();
        confirm.resolve("yes");
        await removing;
        assert.deepEqual(f.calls.remove, result === "stale" ? [row.id] : [], result);
        if (result === "stale") assert.equal(f.state.resourceError, "Vault record changed.");
        if (result === "Identity generation") assert.equal(f.state.vaultError, "Reload XShell");
        if (result === "removed owner") {
            await f.controller.addResource(fromRow(undefined, "secrets"));
            assert.deepEqual(f.calls.navigate, []);
        }
    }
});


test("Add lists available providers and missing providers allow read-only inspection", async () => {
    const f = fixture(IdentitiesPage);
    await f.controller.load();
    await f.controller.add();
    assert.deepEqual(f.calls.picker[0].domain, [{value:"manual", label:"Manual", icon:"x-profile", description:"Edit locally"},
        {value:"corporate", label:"Corporate", icon:"x-lock"}]);
    assert.deepEqual(f.calls.workflows, []);
    f.dialog.picker = async () => "corporate";
    await f.controller.add();
    assert.deepEqual(f.calls.workflows, ["corporate"]);
    f.identities.listProviders = async () => [];
    await f.controller.refresh();
    assert.equal(f.state.items[1].providerLabel, "corporate (unavailable)");
    await f.controller.edit(fromRow(second.id));
    assert.deepEqual(f.calls.manage, []);
    assert.equal(f.calls.navigate[0].open, "stack");
    assert.deepEqual(f.calls.navigate[0].params, {"identity-id":second.id});
    const detail = fixture(IdentityPage, {state:{identityId:second.id}, context:{}});
    const item = {id:crypto.randomUUID(), identityId:second.id, revision:1, name:"owned", label:"owned", createdAt:second.createdAt};
    detail.vault.secrets.list = async () => [item];
    await detail.controller.load();
    await detail.changeSession("unlocked");
    assert.equal(detail.state.provider, "corporate");
    assert.equal(detail.state.readOnly, true);
    assert.equal(detail.state.secrets[0].id, item.id);
    await detail.controller.editResource(fromRow(item.id, "secrets"));
    await detail.controller.save();
    assert.deepEqual(detail.calls.update, []);
    assert.deepEqual(detail.calls.navigate, []);
});
