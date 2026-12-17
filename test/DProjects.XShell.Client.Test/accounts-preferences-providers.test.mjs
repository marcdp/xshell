import assert from "node:assert/strict";
import test from "node:test";
import inventory from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-accounts/pages/preferences/accounts.js";
import detail from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-accounts/pages/preferences/accounts-detail.js";

const manual = {id:"manual", label:"Manual"};
const provider = {id:"configured", label:"Configured Provider", page:"page:example:/pages/account.js"};
const accountId = "8f6ddcd4-59c4-4d18-beb2-849f197655f5";
const info = {id:accountId, name:"example-account", label:"Example", provider:provider.id, claims:[], revision:1};

test("Accounts Preferences keeps manual creation and opens a selected Provider Page", async () => {
    const created = [], dialogs = [];
    let selected = manual.id;
    const accounts = {
        generationSignal:new AbortController().signal,
        listProviders() { return [manual, provider]; },
        async list() { return []; },
        async create(draft) { created.push(draft); }
    };
    const dialog = {
        async picker({domain}) {
            assert.deepEqual(domain.map(item => item.value), [manual.id, provider.id]);
            return selected;
        },
        async open(options) { dialogs.push(options); return {name:"manual-account"}; }
    };
    const controller = inventory.controller({state:structuredClone(inventory.state), accounts, dialog, page:{}, bus:new EventTarget()});
    controller.mount();
    await controller.add();
    assert.deepEqual(created, [{name:"manual-account"}]);
    assert.deepEqual(dialogs[0], {href:"page:x-accounts:/pages/preferences/accounts-detail.js", context:{create:true}});
    selected = provider.id;
    await controller.add();
    const {context:{signal, ...context}, ...open} = dialogs[1];
    assert.deepEqual(open, {href:provider.page, params:{provider:provider.id}});
    assert.deepEqual(context, {providerId:provider.id});
    assert.equal(signal.aborted, false);
    await controller.unload();
    assert.equal(signal.aborted, true);
    assert.equal(created.length, 1);
});

test("Account detail keeps Provider metadata read-only and routes management using the current owner", async () => {
    const dialogs = [];
    const state = {...structuredClone(detail.state), accountId};
    const accounts = {
        generationSignal:new AbortController().signal,
        listProviders:() => [manual, provider],
        async get(id) { return id === accountId ? {getInfo:async () => info} : undefined; },
        vault:{status:"locked", ready:async () => {}, generationSignal:new AbortController().signal}
    };
    const page = {close() { assert.fail("Managing the Provider should leave the detail Page open"); }};
    const dialog = {async open(options) { dialogs.push(options); }};
    const controller = detail.controller({state, accounts, page, dialog, events:{on() {}}});
    await controller.load();
    assert.equal(state.readOnly, true);
    assert.equal(state.providerManage, true);
    await controller.save();
    await controller.manageProvider();
    const {context:{signal, ...context}, ...open} = dialogs[0];
    assert.deepEqual(open, {href:provider.page, params:{provider:provider.id}});
    assert.deepEqual(context, {providerId:provider.id, accountId});
    controller.unload();
    assert.equal(signal.aborted, true);
});
