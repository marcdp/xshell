import assert from "node:assert/strict";
import test from "node:test";

import FilesystemsPage from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-filesystem/pages/preferences/filesystems.js";
import FilesystemDetailPage from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-filesystem/pages/preferences/filesystems-detail.js";
import ContractSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/contract.schema.json" with { type: "json" };
import PageSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/page.schema.json" with { type: "json" };
import JsonValidator from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/json-validator.js";
import {chromiumOnly, runInChromium} from "./helpers/chromium.mjs";

const definition = {name: "work", label: "Work Files", description: "Company documents", provider: "secure", options: {path: "/documents"}, connection: "work:documents", source: "preferences"};
const providers = [
    {id: "secure", label: "Secure", defaults: {path: "/default", readonly: false}, optionsSchema: {type: "object"}, authentication: "optional"},
    {id: "mem", label: "Memory", icon: "x-thunder", description: "Temporary storage", defaults: {instance: null}, optionsSchema: {type: "object"}, authentication: "none"},
    {id: "local", label: "local"},
    {id: "legacy"}
];

function createManager({confirmResult = null, navigationError = null} = {}) {
    // Record Filesystems, Navigation, Dialog, and lifecycle-owned event boundaries used by the manager Page.
    const state = structuredClone(FilesystemsPage.state);
    const calls = {list: 0, remove: [], navigate: [], confirm: [], subscriptions: []};
    const bus = {};
    const page = {id: "filesystems-manager"};
    let controller;
    const emit = async (type, detail = {}) => {
        for (const subscription of calls.subscriptions.filter(value => value.type === type)) {
            if (typeof subscription.handler === "string") await controller[subscription.handler]({type, detail});
            else await subscription.handler({type, detail});
        }
    };
    const filesystems = {
        async listDefinitions() { calls.list++; return [definition]; },
        async removeDefinition(name) {
            calls.remove.push(name);
            await emit("filesystems:definitions-changed", {name, action:"removed"});
        }
    };
    const dialog = {
        async confirm(options) { calls.confirm.push(options); return confirmResult; }
    };
    const events = {
        on(target, type, handler) {
            assert.strictEqual(target, bus);
            calls.subscriptions.push({type, handler});
        }
    };
    const navigation = {
        async navigate(options) {
            calls.navigate.push(options);
            if (navigationError) throw navigationError;
        }
    };
    controller = FilesystemsPage.controller({state, filesystems, dialog, bus, events, navigation, page});
    return {state, calls, controller, emit, page};
}

function createDetail({filesystemName = "", validationErrors = [], record = definition, owners = [{id:"id-work", name:"work"}],
    connections = [], unavailableOwners = [], vaultStatus = "locked",
    getUrl = async provider => `${provider}:`, testConnection = async () => ({success: true, url: "secure:", duration: 1}), saveDefinition
} = {}) {
    // Provide generated-schema validators and capture the generic Filesystems editor calls.
    const state = {...structuredClone(FilesystemDetailPage.state), filesystemName};
    const calls = {listProviders: 0, getDefinition: [], getUrl: [], test: [], saveDefinition: [], close: [], unlock: [], inventory: [],
        picker:[], accountEditor:[], createAccount:[], connectionEditor:[]};
    const filesystems = {
        async listProviders() { calls.listProviders++; return structuredClone(providers); },
        async getDefinition(name) { calls.getDefinition.push(name); return name === record.name ? structuredClone(record) : null; },
        getUrl(...args) { calls.getUrl.push(structuredClone(args)); return getUrl(...args); },
        test(...args) { calls.test.push(args); return testConnection(...args); },
        async saveDefinition(...args) { calls.saveDefinition.push(structuredClone(args)); await saveDefinition?.(...args); }
    };
    const editors = {
        optionsEditor: {validate() { return structuredClone(validationErrors); }}
    };
    const host = new EventTarget();
    host.querySelector = selector => editors[selector.match(/ref="([^"]+)"/)?.[1]] ?? null;
    const page = {
        host,
        async close(result) { calls.close.push(result); }
    };
    const bus = new EventTarget();
    const events = {on(target, type, listener) {
        target.addEventListener(type, typeof listener === "string" ? event => controller[listener]({event}) : listener);
    }};
    const vault = {status:vaultStatus, generationSignal:new AbortController().signal,
        options:{pageUnlock:"page:x-accounts:/pages/preferences/accounts-vault-unlock.js"}, async ready() {}};
    const config = {xshell:{assets:{path:"/_assets/xshell"}}};
    const resolver = {resolve(id) {
        assert.equal(id, "esm:/_assets/xshell/utils/connection.js");
        return {url:new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/utils/connection.js", import.meta.url).href};
    }};
    const dialog = {async open(args) {
        if (args.context.create) {
            calls.accountEditor.push(args);
            return {name:args.params["initial-name"] || "new-account"};
        }
        calls.unlock.push(args);
        assert.equal(args.context.vaultGeneration, vault.generationSignal);
        vault.status = "unlocked";
    },
        async picker(args) { calls.picker.push(args); return args.domain[0]?.value; }};
    const accounts = {vault, async list() { return structuredClone(owners); },
        async get(id) {
            if (!owners.some(owner => owner.id === id)) return;
            return {connections:{
                async list(options) {
                    assert.deepEqual(options, {interactive:false});
                    calls.inventory.push({accountId:id});
                    if (unavailableOwners.includes(id)) throw new Error("Account inventory unavailable");
                    return structuredClone(connections.filter(item => item.accountId === id));
                },
                async getInfo(name, options) {
                    assert.deepEqual(options, {interactive:false});
                    return connections.find(item => item.accountId === id && item.name === name);
                }
            }};
        },
        async create(draft) { calls.createAccount.push(draft); }};
    const navigation = {async navigate(args) {
        assert.equal(args.page, page);
        assert.equal(args.open, "stack");
        assert.equal(args.waitForClose, true);
        calls.connectionEditor.push({href:args.href, params:args.params});
    }};
    const controller = FilesystemDetailPage.controller({state, filesystems, page, events, dialog, accounts, bus, config, resolver, navigation});
    return {state, calls, controller, host, bus};
}

test("Filesystem preference Pages satisfy the Page schema and keep storage Services private", () => {
    // Validate both definitions and ensure the detail identity comes from Page query parameters.
    for (const [page, properties] of [[FilesystemsPage, []], [FilesystemDetailPage, ["filesystemName"]]]) {
        const result = new JsonValidator().validate({...page, controller: {}}, PageSchema, {"./contract.schema.json": ContractSchema});
        assert.equal(result.valid, true, JSON.stringify(result.errors));
        assert.deepEqual(Object.keys(page.contract.properties ?? {}), properties);
    }
    assert.equal(FilesystemDetailPage.contract.properties.filesystemName.state, true);
    assert.equal(FilesystemDetailPage.contract.properties.filesystemName.query, true);
    assert.equal(Object.hasOwn(FilesystemDetailPage.contract.properties.filesystemName, "context"), false);
    assert.match(FilesystemsPage.controller.toString(), /^controller\(\{state, filesystems, dialog, bus, events, navigation, page\}\)/u);
});

test("Filesystem manager opens stacked editors and refreshes from the Filesystems domain event", async () => {
    // Subscribe before the initial list and keep stack navigation independent from child close results.
    const manager = createManager();
    await manager.controller.load();
    assert.deepEqual(manager.calls.subscriptions, [{type: "filesystems:definitions-changed", handler: "onDefinitionsChanged"}]);
    assert.equal(manager.calls.list, 1);
    assert.match(FilesystemsPage.template, /<x-listview-column label="Label">/u);
    assert.match(FilesystemsPage.template, /x-text="item\.label"/u);

    await manager.controller.add();
    await manager.controller.edit({event: {detail: {value: "work"}, currentTarget: {dataset: {}}}});
    assert.deepEqual(manager.state.items, [definition]);
    assert.deepEqual(manager.calls.navigate, [
        {href: "page:x-filesystem:/pages/preferences/filesystems-detail.js", page: manager.page, open: "stack", params: {}},
        {href: "page:x-filesystem:/pages/preferences/filesystems-detail.js", page: manager.page, open: "stack", params: {"filesystem-name": "work"}}
    ]);
    assert.equal(manager.calls.list, 1, "opening an editor must not refresh before a mutation event");

    await manager.emit("filesystems:definitions-changed", {name: "work", action: "saved"});
    assert.equal(manager.calls.list, 2);

    const failed = createManager({navigationError:new Error("Navigation failed.")});
    await failed.controller.load();
    await failed.controller.add();
    assert.equal(failed.state.error, "Navigation failed.");
    assert.equal(failed.state.busy, false);
});

test("Filesystem manager confirms removal and relies on the Filesystems event for one refresh", async () => {
    // Keep cancellation side-effect free and use the same domain notification path as other callers.
    for (const [confirmResult, removed, label, displayName] of [[null, false, "Work Files", "Work Files"], ["yes", true, "", "work"]]) {
        const {state, calls, controller} = createManager({confirmResult});
        await controller.load();
        state.items = [{...definition, label}];
        await controller.remove({event: {currentTarget: {dataset: {name: "work"}}}});
        assert.deepEqual(calls.confirm, [{title: "Delete filesystem", message: `Delete filesystem '${displayName}'?`}]);
        assert.deepEqual(calls.remove, removed ? ["work"] : []);
        assert.equal(calls.list, removed ? 2 : 1);
    }
});

test("Filesystem detail selects Memory for new definitions and switches provider-driven schemas", async () => {
    // Initialize the preferred provider, then prove a provider change replaces schemas and defaults.
    const {state, calls, controller} = createDetail();
    await controller.load();
    assert.equal(state.editing, false);
    assert.equal(calls.listProviders, 1);
    assert.deepEqual(calls.getDefinition, []);
    assert.equal(state.provider, "mem");
    assert.deepEqual(state.providerDomain, [
        {value: "secure", label: "Secure", icon: undefined, description: undefined},
        {value: "mem", label: "Memory", icon: "x-thunder", description: "Temporary storage"},
        {value: "local", label: "local", icon: undefined, description: undefined},
        {value: "legacy", label: "legacy", icon: undefined, description: undefined}
    ]);
    assert.deepEqual(state.options, {instance: null});
    assert.equal(state.authentication, "none");

    assert.equal(state.url, "mem:");
    assert.equal(state.reference, "");
    await controller.providerChanged({event: {detail: {newValue: "secure"}}});
    assert.deepEqual(state.optionsSchema, providers[0].optionsSchema);
    assert.equal(state.authentication, "optional");
    assert.deepEqual(state.options, providers[0].defaults);
    assert.equal(state.url, "secure:");
    assert.deepEqual(calls.getUrl, [["mem", {instance: null}], ["secure", providers[0].defaults]]);
    assert.match(FilesystemDetailPage.template, /type="slug" label="Name"[^>]*x-attr:disabled="state\.busy \|\| state\.editing"/u);
    assert.match(FilesystemDetailPage.template, /type="textarea" label="Description" x-model="state\.description"/u);
    assert.match(FilesystemDetailPage.template, /x-prop:schema="state\.optionsSchema"/u);
    assert.match(FilesystemDetailPage.template, /label="URL" readonly x-prop:value="state\.url"/u);
    assert.match(FilesystemDetailPage.template, /label="Reference" readonly x-prop:value="state\.reference"/u);
    assert.equal([...FilesystemDetailPage.template.matchAll(/type="select" label="Connection"/gu)].length, 1);
    assert.deepEqual(state.connectionDomain, [{value:"work", label:"work — Automatic"}]);
    assert.deepEqual(calls.unlock, []);
});

test("Filesystem detail loads existing values, merges defaults, and locks identity fields", async () => {
    // Overlay authored options while retaining unavailable references.
    const {state, calls, controller} = createDetail({filesystemName: "work"});
    await controller.load();
    assert.deepEqual(calls.getDefinition, ["work"]);
    assert.equal(state.editing, true);
    assert.equal(state.name, "work");
    assert.equal(state.url, "secure:");
    assert.equal(state.reference, "named:work");
    assert.equal(state.label, "Work Files");
    assert.equal(state.description, "Company documents");
    assert.equal(state.provider, "secure");
    assert.deepEqual(state.options, {path: "/documents", readonly: false});
    assert.equal(state.connection, "work:documents");
    assert.deepEqual(calls.unlock, []);
    assert.deepEqual(calls.inventory, []);
    assert.match(state.connectionDomain.find(item => item.value === state.connection).label, /metadata unavailable/u);
    assert.deepEqual(calls.getUrl, [["secure", {path: "/documents", readonly: false}]]);
    assert.deepEqual(providers[0].defaults, {path: "/default", readonly: false});
    assert.match(FilesystemDetailPage.template, /label="Name"[^>]*x-attr:disabled="state\.busy \|\| state\.editing"/u);
    assert.match(FilesystemDetailPage.template, /label="Provider"[^>]*x-attr:disabled="state\.busy \|\| state\.editing"/u);
});

test("Filesystem detail lists exact references after explicit unlock and distinguishes missing metadata", async () => {
    const owners = [{id:"id-work", name:"work"}, {id:"id-personal", name:"personal"}];
    const connections = [{accountId:"id-work", name:"z", label:"Z"}, {accountId:"id-work", name:"a"}, {accountId:"id-personal", name:"files"}];
    const unavailableOwners = [];
    const {state, calls, controller} = createDetail({filesystemName:"work", owners, connections, unavailableOwners});
    await controller.load();
    assert.deepEqual(state.connectionDomain.map(item => item.value), ["personal", "work", "work:documents"]);
    assert.match(state.connectionDomain.at(-1).label, /metadata unavailable/);
    assert.deepEqual(calls.unlock, []);
    assert.deepEqual(calls.inventory, []);
    await controller.unlockVault();
    assert.deepEqual(calls.unlock.map(({href}) => href), ["page:x-accounts:/pages/preferences/accounts-vault-unlock.js"]);
    assert.deepEqual(calls.inventory, [{accountId:"id-personal"}, {accountId:"id-work"}]);
    assert.deepEqual(state.connectionDomain.map(item => item.value), ["personal", "personal:files", "work", "work:a", "work:z", "work:documents"]);
    assert.match(state.connectionDomain.at(-1).label, /Connection missing/);
    unavailableOwners.push("id-work");
    await controller.refreshConnections();
    assert.deepEqual(state.connectionDomain.map(item => item.value), ["personal", "personal:files", "work", "work:documents"]);
    assert.match(state.connectionDomain.at(-1).label, /metadata unavailable/);
    await controller.save();
    assert.equal(calls.saveDefinition[0][0].connection, "work:documents");

    state.connection = "missing:files";
    await controller.refreshConnections();
    assert.match(state.connectionDomain.at(-1).label, /Account missing/);
});

test("Filesystem detail uses Accounts editors to create and edit Connections and retains the draft", async () => {
    const owners = [], connections = [];
    const {state, calls, controller} = createDetail({owners, connections, getUrl:async () => "https://files.test/documents"});
    await controller.load();
    await controller.providerChanged({event:{detail:{newValue:"secure"}}});
    Object.assign(state, {name:"Documents.V2", label:"Draft", options:{path:"/documents"}});
    await controller.manageConnection();
    assert.deepEqual(calls.accountEditor[0], {href:"page:x-accounts:/pages/preferences/accounts-detail.js",
        params:{"initial-name":""}, context:{create:true}});
    assert.deepEqual(calls.createAccount[0], {name:"new-account"});
    assert.deepEqual(calls.unlock, []);
    owners.push({id:"work-id", name:"work"});
    await controller.refreshConnections();
    assert.deepEqual(state.connectionDomain.map(item => item.value), ["work"]);
    state.connection = "company:company-files";
    await controller.manageConnection();
    assert.deepEqual(calls.accountEditor[1].params, {"initial-name":"company"});
    assert.deepEqual(calls.createAccount[1], {name:"company"});
    assert.deepEqual(calls.unlock, []);
    owners.push({id:"company-id", name:"company"});
    await controller.refreshConnections();
    await controller.manageConnection();
    assert.deepEqual(calls.connectionEditor[0], {href:"page:x-accounts:/pages/preferences/accounts-vault-connection.js",
        params:{"account-id":"company-id", "initial-name":"company-files", "initial-realm":"https://files.test/documents/"}});
    connections.push({accountId:"company-id", name:"company-files", id:"connection-id"});
    await controller.manageConnection();
    assert.deepEqual(calls.connectionEditor[1].params, {"account-id":"company-id", "connection-id":"connection-id"});
    assert.deepEqual(state.connectionDomain.map(item => item.value), ["company", "company:company-files", "work"]);
    assert.deepEqual([state.name, state.label, state.options, state.connection], ["Documents.V2", "Draft", {path:"/documents"}, "company:company-files"]);
    assert.deepEqual(calls.close, []);
    await controller.save();
    assert.equal(calls.saveDefinition[0][0].connection, "company:company-files");

    // Automatic routing uses the Filesystem slug, or the Connection editor's empty default.
    state.connection = "work";
    await controller.manageConnection();
    assert.equal(calls.connectionEditor[2].params["initial-name"], "documents-v2");
    state.name = "";
    await controller.manageConnection();
    assert.equal(calls.connectionEditor[3].params["initial-name"], "");
    await controller.providerChanged({event:{detail:{newValue:"mem"}}});
    assert.equal(controller.connectionReference(), null);
});

test("configured Filesystems are inspectable without save or remove actions", async () => {
    const record = {...definition, source:"configured", conflict:true};
    const detail = createDetail({filesystemName:record.name, record});
    await detail.controller.load();
    assert.equal(detail.state.configured, true);
    assert.match(detail.state.registrationNote, /hidden/);
    await detail.controller.save();
    assert.deepEqual(detail.calls.saveDefinition, []);
    const manager = createManager({confirmResult:"yes"});
    await manager.controller.load();
    manager.state.items = [record];
    await manager.controller.remove({event:{currentTarget:{dataset:{name:record.name}}}});
    assert.deepEqual(manager.calls.confirm, []);
    assert.deepEqual(manager.calls.remove, []);
});

test("Filesystem detail updates the URL from options and the reference from a valid name", async () => {
    // Keep projection inputs separate from credentials and registration metadata.
    const {state, calls, controller} = createDetail({
        async getUrl(provider, options) { return `${provider}:${options.instance ?? ""}`; }
    });
    await controller.load();
    await controller.optionsChanged({event: {detail: {newValue: {instance: "documents"}}}});
    assert.equal(state.url, "mem:documents");

    for (const [name, reference] of [["documents", "named:documents"], ["", ""], ["bad/name", ""], ["-bad", ""], ["Work.v2", "named:Work.v2"]]) {
        controller.nameChanged({event: {detail: {newValue: name}}});
        assert.equal(state.reference, reference);
    }
    controller.connectionChanged();
    state.label = "My files";
    state.description = "Shared documents";
    assert.deepEqual(calls.getUrl, [["mem", {instance: null}], ["mem", {instance: "documents"}]]);
});

test("Filesystem detail clears stale URLs and discards results after unload", async () => {
    // Control completion order independently from the order of options changes.
    const pending = new Map();
    const {state, controller} = createDetail({
        getUrl(provider, options) {
            if (!options.instance) return Promise.resolve(`${provider}:`);
            const result = Promise.withResolvers();
            pending.set(options.instance, result);
            return result.promise;
        }
    });
    await controller.load();
    const change = instance => controller.optionsChanged({event: {detail: {newValue: {instance}}}});
    const older = change("older");
    assert.equal(state.url, "");
    const latest = change("latest");
    pending.get("latest").resolve("mem:latest");
    await latest;
    pending.get("older").resolve("mem:older");
    await older;
    assert.equal(state.url, "mem:latest");

    const invalid = change("invalid");
    assert.equal(state.url, "");
    pending.get("invalid").reject(new Error("Projection failed"));
    await invalid;
    assert.equal(state.url, "");
    assert.equal(state.error, "");

    const obsoleteProvider = change("before-switch");
    await controller.providerChanged({event: {detail: {newValue: "secure"}}});
    pending.get("before-switch").resolve("mem:before-switch");
    await obsoleteProvider;
    assert.equal(state.url, "secure:");

    const afterClose = change("before-close");
    controller.unload();
    pending.get("before-close").resolve("secure:before-close");
    await afterClose;
    assert.equal(state.url, "");
});

test("Filesystem detail validates generated schemas before saving", async () => {
    // Prevent Service calls when either generated editor reports a validation error.
    const {state, calls, controller} = createDetail({filesystemName: "work", validationErrors: [{label: "Schema", message: "Token is required."}]});
    await controller.load();
    await controller.save();
    assert.deepEqual(calls.saveDefinition, []);
    assert.match(state.error, /Token is required/u);
});

test("Filesystem detail tests detached unsaved values with or without a registration name", async () => {
    // Both modes use the generated configuration fields and leave the save flow alone.
    for (const filesystemName of ["", "work"]) {
        const {state, calls, controller} = createDetail({filesystemName});
        await controller.load();
        if (!filesystemName) await controller.providerChanged({event: {detail: {newValue: "secure"}}});
        await controller.optionsChanged({event: {detail: {newValue: {path: "/unsaved"}}}});
        state.connection = "work:unsaved";
        controller.connectionChanged();
        state.error = "Previous save error.";
        await controller.testConnection();
        assert.equal(state.name, filesystemName);
        const [[provider, options, connection, {signal}]] = calls.test;
        assert.equal(provider, "secure");
        assert.deepEqual(options, {path: "/unsaved"});
        assert.equal(connection, "work:unsaved");
        assert.notStrictEqual(options, state.options);
        assert.equal(signal.aborted, false);
        assert.equal(state.testResult.success, true);
        assert.equal(state.testing, false);
        assert.equal(state.error, "Previous save error.");
        assert.deepEqual(calls.saveDefinition, []);
        assert.deepEqual(calls.close, []);
    }
    assert.match(FilesystemDetailPage.template, /<x-button slot="footer" label="Test" x-on:click="testConnection" x-attr:disabled="state\.busy \|\| state\.testing">/u);
    assert.match(FilesystemDetailPage.template, /<x-button x-if="!state\.configured" slot="footer" class="submit" label="Save"[^>]+state\.busy \|\| state\.testing/u);
    assert.match(FilesystemDetailPage.template, /<x-notice x-if="state\.testing" type="working"/u);
});

test("Filesystem detail validates generated options before testing without exposing validation details", async () => {
    const invalid = [{label:"Options", message:"Detail contains a private value."}];
    const {state, calls, controller} = createDetail({filesystemName:"work", validationErrors:invalid});
    await controller.load();
    await controller.testConnection();
    assert.deepEqual(calls.test, []);
    assert.equal(state.testResult.success, false);
    assert.doesNotMatch(state.testResult.error, /private value/u);
    assert.equal(state.error, "");
});

test("Filesystem detail invalidates results on provider field changes and discards stale completions", async () => {
    const change = newValue => ({event: {detail: {newValue}}});
    for (const update of [
        controller => controller.optionsChanged(change({instance: "updated"})),
        controller => controller.connectionChanged(),
        controller => controller.providerChanged(change("secure"))
    ]) {
        let next = Promise.withResolvers();
        const {state, calls, controller} = createDetail({testConnection: () => next.promise});
        await controller.load();
        const result = {success: true, url: "mem:", duration: 1};
        const first = controller.testConnection();
        next.resolve(result);
        await first;
        controller.nameChanged(change("new-name"));
        Object.assign(state, {label: "New label", description: "New description"});
        assert.deepEqual(state.testResult, result);
        await update(controller);
        assert.equal(state.testResult, null);

        // A provider that completes after cancellation must not restore an obsolete result.
        next = Promise.withResolvers();
        const second = controller.testConnection();
        await update(controller);
        assert.equal(calls.test.at(-1)[3].signal.aborted, true);
        assert.equal(state.testing, true);
        next.resolve(result);
        await second;
        assert.equal(state.testResult, null);
        assert.equal(state.testing, false);
    }
});

test("Filesystem detail prevents concurrent tests and still saves after a failed test", async () => {
    const pending = Promise.withResolvers();
    const saving = Promise.withResolvers();
    const {state, calls, controller} = createDetail({filesystemName: "work", testConnection: () => pending.promise, saveDefinition: () => saving.promise});
    await controller.load();
    const testing = controller.testConnection();
    assert.equal(state.testing, true);
    assert.equal(state.busy, false);
    await controller.testConnection();
    await controller.save();
    assert.equal(calls.test.length, 1);
    assert.deepEqual(calls.saveDefinition, []);

    pending.resolve({success: false, error: "Unable to access the filesystem root directory.", duration: 2});
    await testing;
    assert.equal(state.testResult.success, false);
    assert.equal(state.error, "");
    const save = controller.save();
    assert.equal(state.busy, true);
    await controller.testConnection();
    assert.equal(calls.test.length, 1);
    saving.resolve();
    await save;
    assert.deepEqual(calls.close, [undefined]);
});

test("Filesystem detail cancels pending tests on Cancel, host close, and unload", async () => {
    for (const close of ["cancel", "host close", "unload"]) {
        const pending = Promise.withResolvers();
        const {state, calls, controller, host} = createDetail({filesystemName: "work", testConnection: () => pending.promise});
        await controller.load();
        controller.mount();
        const testing = controller.testConnection();
        if (close === "host close") host.dispatchEvent(new Event("close"));
        else await controller[close]();
        assert.equal(calls.test[0][3].signal.aborted, true);
        assert.equal(state.testing, false);
        assert.deepEqual(calls.close, close === "cancel" ? [undefined] : []);
        const closedState = structuredClone(state);
        pending.reject(new Error("Unexpected private provider failure."));
        await testing;
        assert.deepEqual(state, closedState);
    }
});

test("Filesystem Preferences render Test feedback, configured inspection, and the conflict tooltip in Chromium", chromiumOnly, async () => {
    await runInChromium(async () => {
        // Exercise the real XTemplate event bindings and rendered attributes with controlled Service completion.
        const [{default: detail}, {default: manager}, {default: createRenderEngine}] = await Promise.all([
            import("/resources/x-filesystem/pages/preferences/filesystems-detail.js"),
            import("/resources/x-filesystem/pages/preferences/filesystems.js"),
            import("/resources/xshell/render-engines/x-client.js")
        ]);
        const check = (condition, message) => { if (!condition) throw new Error(message); };
        const host = document.body.appendChild(document.createElement("section"));
        const state = structuredClone(detail.state);
        const response = Promise.withResolvers();
        let operation;
        const controller = detail.controller({state, page: {host}, events:{on() {}}, accounts:{vault:{}}, filesystems: {
            async listProviders() {
                return [{id: "mem", label: "Memory", icon: "x-thunder", description: "Temporary storage", authentication: "none", optionsSchema: {type: "object"}}];
            },
            async getUrl() { return "mem:"; },
            test: () => response.promise
        }});
        await controller.load();
        const factory = createRenderEngine(detail.template, {});
        factory.init();
        const renderer = factory.create({host, state, handler(name, args) { operation = controller[name](args); }});
        renderer.mount();
        renderer.render();

        // Check the Provider bindings queued for the component loader.
        const form = host.querySelector("x-form");
        const providerField = form.querySelector('x-datafield[label="Provider"]');
        check(providerField.classList.contains("rich-options"), "The Provider selector did not enable rich options");
        const bindings = providerField._propertiesToInitialize;
        const provider = bindings.find(({name}) => name === "domain").value[0];
        check(provider.label === "Memory" && provider.value === "mem", "The Provider selector did not bind the display label and ID separately");
        check(provider.icon === "x-thunder" && provider.description === "Temporary storage", "The Provider selector did not receive rich option metadata");
        check(bindings.find(({name}) => name === "value").value === "mem", "The bound Provider value did not retain the ID");

        // Follow the footer click and check that the form stays mounted throughout the test.
        form.querySelector('x-schema[ref="optionsEditor"]').validate = () => [];
        const testButton = form.querySelector('x-button[label="Test"][slot="footer"]');
        const saveButton = form.querySelector('x-button[label="Save"][slot="footer"]');
        check(testButton && saveButton, "The footer actions did not render");
        testButton.click();
        renderer.render();
        check(testButton.hasAttribute("disabled") && saveButton.hasAttribute("disabled"), "The test did not disable both actions");
        check(host.querySelector('x-notice[type="working"]'), "The working notice did not render");
        response.resolve({success: true, url: "mem:", duration: 1});
        await operation;
        renderer.render();
        const notice = host.querySelector('x-notice[type="success"]');
        check(notice?.getAttribute("message") === "Connection successful. Filesystem root is accessible.", "The result notice did not render");
        check(form === host.querySelector("x-form") && !testButton.hasAttribute("disabled") && !saveButton.hasAttribute("disabled"), "The editor did not resume");

        // Inspect configured controls and render a shadowed registration in the inventory.
        check(form.querySelector('x-button[label="Cancel"]'), "The editable definition did not offer Cancel");
        Object.assign(state, {configured:true, editing:true, authentication:"optional"});
        renderer.render();
        for (const label of ["Name", "Provider", "Connection", "Label", "Description"]) {
            check(form.querySelector(`x-datafield[label="${label}"]`)?.hasAttribute("disabled"), `${label} was editable`);
        }
        check(form.querySelector("x-schema[disabled]"), "Provider options were editable");
        check(form.querySelector('x-button[label="Close"]') && !form.querySelector('x-button[label="Cancel"]'), "Configured inspection did not offer Close");
        check(!form.querySelector('x-button[label="Save"], x-button[command="addConnection"]'), "Configured inspection showed edit actions");
        check(form.querySelector('x-button[label="Test"]:not([disabled])'), "Configured inspection did not offer Test");

        const listHost = document.body.appendChild(document.createElement("section"));
        const listFactory = createRenderEngine(manager.template, {});
        listFactory.init();
        const list = listFactory.create({host:listHost, state:{...manager.state, ready:true, items:[
            {name:"shadowed", source:"configured", conflict:true}, {name:"configured", source:"configured"}
        ]}, handler() {}});
        list.mount();
        list.render();
        const tooltip = name => listHost.querySelector(`x-button[data-name="${name}"]`)?.getAttribute("tooltip");
        check(tooltip("shadowed") === "Application configuration shadows a stored registration", "The inventory did not disclose the conflict");
        check(tooltip("configured") === "Inspect configured filesystem", "The inventory reported an unexpected conflict");
    }, [""]);
});

test("Filesystem detail saves exactly one definition and keeps selection separate from options", async () => {
    // Send detached provider options and preserve the chosen qualified reference.
    const saved = createDetail({filesystemName: "work"});
    await saved.controller.load();
    saved.state.name = "other";
    saved.state.description = " Updated company documents ";
    saved.controller.optionsChanged({event: {detail: {newValue: {path: "/updated", readonly: true}}}});
    saved.state.connection = "work:replacement";
    saved.controller.connectionChanged();
    await saved.controller.save();
    assert.deepEqual(saved.calls.saveDefinition, [[
        {name: "work", label: "Work Files", description: "Updated company documents", provider: "secure", connection:"work:replacement", options: {path: "/updated", readonly: true}}
    ]]);
    assert.deepEqual(saved.calls.close, [undefined]);

    const cancelled = createDetail({filesystemName: "work"});
    await cancelled.controller.load();
    await cancelled.controller.cancel();
    assert.deepEqual(cancelled.calls.close, [undefined]);

    const unloaded = createDetail({filesystemName: "work"});
    await unloaded.controller.load();
    unloaded.controller.unload();
    assert.equal(unloaded.state.description, "");
});

test("Filesystem detail saves a blank label and a null Connection for ordinary execution", async () => {
    // Keep an omitted label separate from the registration name.
    const {state, calls, controller} = createDetail();
    await controller.load();
    Object.assign(state, {name: "scratch", label: "", options: {instance: "scratch"}});
    await controller.save();
    assert.deepEqual(calls.saveDefinition, [[
        {name: "scratch", label: "", description: "", provider: "mem", connection:null, options: {instance: "scratch"}}
    ]]);
    assert.deepEqual(calls.close, [undefined]);
});
