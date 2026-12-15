import assert from "node:assert/strict";
import test from "node:test";
import {loadDomainItems, normalizeDomainItems, resolveDomainItem} from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/utils/domain.js";
import dropdown from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/components/x-dropdown.js";
import picker from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/pages/picker.js";
import icons from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/queries/x.icons.js";

const queryContract = icons.contract;

test("A dropdown reads its editable trigger class after construction", () => {
    for (const editable of [true, false]) {
        const state = {...dropdown.state};
        const classes = [];
        const host = {classList: {contains: name => classes.includes(name)}, shadowRoot: {addEventListener() {}}};
        const controller = dropdown.controller({state, host, events: {on() {}}, getPage() {}, postRender() {}});
        controller.load();
        if (editable) classes.push("input-dropdown");
        controller.mount?.();
        controller.focusHead();
        assert.equal(state.expanded, !editable);
    }
});

test("Domains copy array items, parse key/value text and search local text and metadata", async () => {
    const source = Object.freeze([Object.freeze({value: 0, label: "Café", icon: "x-file", description: "Drinks", category: "Été", disabled: true}),
        {value: false, label: "Off"}]);
    const items = normalizeDomainItems(source);
    assert.deepEqual(items, source);
    assert.notEqual(items[0], source[0]);
    assert.deepEqual(await loadDomainItems(source, {}, {keyword: "  cAfE  ", limit: 1}), [source[0]]);
    assert.deepEqual(await loadDomainItems(source, {}, {keyword: "ete"}), [source[0]]);
    assert.deepEqual(await loadDomainItems("A=Active|ignored|B=Two=parts", {}, {keyword: "parts"}), [{value: "B", label: "Two=parts"}]);
    assert.deepEqual(await loadDomainItems("A=Active", {}, {keyword: "", limit: 0}), []);
    assert.deepEqual(normalizeDomainItems("=Empty|A=Active"), [{value:"A", label:"Active"}]);
    assert.deepEqual(normalizeDomainItems([{value:null}, {value:""}, {value:0}, {value:false}]),
        [{value:0, label:"0"}, {value:false, label:"false"}]);
});

test("Materialized domains search locally using named columns and preserve positional fallback", async () => {
    const rows = Object.freeze([
        Object.freeze({description:"Drink", label:"Café", value:0, icon:"x-file"}),
        {description:"Switch", value:false, label:"Off"}, {value:null, label:"Null"}, {value:"", label:"Empty"}, {label:"Missing"}
    ]);
    const dataset = {tables:[{name:"items", rows}, {name:"ignored", rows: [{value:1, label:"Ignored"}]}]};
    const services = {loader: {load() { throw new Error("A materialized DataSet must not use the loader"); }}};
    assert.deepEqual(await loadDomainItems(dataset, services), [{value:0, label:"Café", description:"Drink", icon:"x-file"},
        {value:false, label:"Off", description:"Switch"}]);
    assert.deepEqual(await loadDomainItems(dataset, services, {keyword:"cafe", limit:1}), [
        {value:0, label:"Café", description:"Drink", icon:"x-file"}
    ]);
    assert.deepEqual(await resolveDomainItem(dataset, false, services), {value:false, label:"Off", description:"Switch"});
    assert.equal(await resolveDomainItem(dataset, "false", services), null);
    const positional = {tables:[{name:"items", rows:[{id:7}, {id:8, title:"Later"}]}]};
    assert.deepEqual(normalizeDomainItems(positional), [{value:7, label:"7"}, {value:8, label:"Later"}]);
    assert.deepEqual(normalizeDomainItems({tables:[{name:"empty", rows:[]}]}), []);
    await assert.rejects(loadDomainItems({tables:[]}, services), /first table/);
    await assert.rejects(loadDomainItems({tables:[{rows:[null]}]}, services), /object rows/);
    await assert.rejects(loadDomainItems({tables:[{rows, columns:[{name:"label"}, {name:"value"}, {name:"label"}]}]}, services),
        /ambiguous value or label/);
});

test("DataSet domains preserve existing parameters and map the first table with optional metadata", async () => {
    const calls = [];
    const services = {loader: {async load(resource) {
        calls.push(resource);
        return {tables: [{name:"products", columns:[{name:"id"}, {name:"name"}, {name:"icon"}, {name:"category"}, {name:"disabled"}],
            rows:[{id:7, name:"Notebook", icon:"x-file", category:"Stationery", disabled:true}]}]};
    }}};
    const source = "dataset:myapp:inventory?table=products&select=id,name,icon&searchin=name&orderby=name+asc&offset=2&limit=2#example";
    assert.deepEqual(await loadDomainItems(source, services, {keyword: "été & +", limit: 50}),
        [{value:7, label:"Notebook", icon:"x-file", category:"Stationery", disabled:true}]);
    const [locator, fragment] = calls[0].split("#");
    assert.equal(fragment, "example");
    assert.deepEqual(Object.fromEntries(new URLSearchParams(locator.split("?")[1])), {
        table:"products", select:"id,name,icon", searchin:"name", orderby:"name asc", offset:"2", limit:"50", search:"été & +"
    });
    await loadDomainItems(source, services);
    assert.equal(calls[1], source);
    await assert.rejects(loadDomainItems("dataset:invalid", {loader: {load: async () => ({tables: [{rows:[{id:"A"}]}]})}}),
        /value column and a label column/);
});

test("Query domains bind search and limit and reject incompatible contracts and result items", async () => {
    const source = "query:crm.customers";
    const calls = [];
    const result = [{value:7, label:"Acme", description:"Customer"}];
    let contract = queryContract;
    let items = result;
    const services = {
        loader: {async load(resource) { assert.equal(resource, source); return {contract}; }},
        queries: {async run(call) { calls.push(call); return items; }}
    };
    assert.deepEqual(await loadDomainItems(source, services, {keyword:"acme", limit:20}), result);
    assert.deepEqual(calls, [{id:"crm.customers", args:{search:"acme", limit:20}}]);
    contract = {query:{returns:{type:"array"}, parameters:[{name:"search", type:"string"}]}};
    await assert.rejects(loadDomainItems(source, services), /must declare search \(string\), limit \(integer\), and an array result/);
    contract = {query:{...queryContract.query, parameters:[...queryContract.query.parameters, {name:"tenant", type:"string", required:true}]}};
    await assert.rejects(loadDomainItems(source, services), /requires unsupported argument 'tenant'/);
    assert.equal(calls.length, 1);
    contract = queryContract;
    items = {tables:[]};
    await assert.rejects(loadDomainItems(source, services), /must return an array/);
    items = result;
    await assert.rejects(loadDomainItems(source, services, {limit:0}), /returned more than 0 items/);
    for (const invalid of [{label:"Missing value"}, {value:null, label:"Null"}, {value:"", label:"Empty"},
        {value:"a"}, {value:"a", label:"A", disabled:"yes"}]) {
        items = [invalid];
        await assert.rejects(loadDomainItems(source, services), /Query 'crm.customers' item 1/);
    }
});

test("Selected-value resolution checks the initial Query batch and searches for an exact match", async () => {
    const searches = [];
    const services = {loader: {async load() { return {contract:queryContract}; }}, queries: {async run({args}) {
        searches.push(args.search);
        if (args.search === "") return [{value:0, label:"Zero"}];
        return [{value:"false", label:"Text"}, {value:false, label:"Off"}];
    }}};
    assert.deepEqual(await resolveDomainItem("query:example", 0, services), {value:0, label:"Zero"});
    assert.deepEqual(await resolveDomainItem("query:example", false, services), {value:false, label:"Off"});
    assert.equal(await resolveDomainItem("query:example", 1, services), null);
    assert.equal(await resolveDomainItem("query:example", "", services), null);
    assert.deepEqual(await resolveDomainItem("A=Active", "A", services), {value:"A", label:"Active"});
    assert.deepEqual(searches, ["", "", "false", "", "1"]);
});

test("Picker Page debounces searches, suppresses stale work and delegates selection to the list", async t => {
    t.mock.timers.enable({apis: ["setTimeout"]});
    const state = {...structuredClone(picker.state), domain:"query:example", value:2};
    const responses = new Map();
    const results = [];
    const renders = [];
    const selectionCalls = [];
    const list = {
        select: path => selectionCalls.push(["select", path]),
        moveSelection: direction => selectionCalls.push(["move", direction]),
        activateSelection: () => selectionCalls.push(["activate"]),
        querySelector: () => null
    };
    const controller = picker.controller({state, context:{deferSearch:true}, postRender: (...args) => renders.push(args),
        page:{id:"fixture", host:{dispatchEvent() {}}, refs:{options:list}, close: item => results.push(item)},
        loader:{load: async () => ({contract:queryContract})},
        queries:{run({args}) { const result = Promise.withResolvers(); responses.set(args.search, result); return result.promise; }}});
    controller.mount();
    const old = controller.search({keyword:"old", immediate:true});
    controller.search({keyword:"n"});
    t.mock.timers.tick(100);
    controller.search({keyword:"new"});
    t.mock.timers.tick(199);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual([...responses.keys()], ["old"]);
    t.mock.timers.tick(1);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual([...responses.keys()], ["old", "new"]);
    assert.equal(state.loading, true);
    responses.get("new").resolve([{value:1, label:"Disabled", disabled:true}, {value:2, label:"Selected"}, {value:3, label:"Next"}]);
    await new Promise(resolve => setImmediate(resolve));
    responses.get("old").reject(new Error("Stale failure"));
    await old;
    assert.equal(state.error, "");
    for (const [command, ...args] of renders.splice(0)) controller[command](...args);
    controller.moveSelection({direction:-1});
    controller.acceptSelection();
    assert.deepEqual(selectionCalls.slice(-3), [["select", "fixture-options-1"], ["move", -1], ["activate"]]);
    controller.acceptItem({event:{detail:{value:{value:4, label:"Stale"}}}});
    controller.acceptItem({event:{detail:{value:state.items[2]}}});
    assert.deepEqual(results, [{value:3, label:"Next"}]);

    controller.search({keyword:"queued"});
    controller.unmount();
    t.mock.timers.tick(200);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(responses.has("queued"), false);
    controller.mount();
    const displayed = state.items;
    const pending = controller.search({keyword:"closing", immediate:true});
    await new Promise(resolve => setImmediate(resolve));
    controller.unload();
    responses.get("closing").resolve([{value:5, label:"Obsolete"}]);
    await pending;
    assert.equal(state.items, displayed);
    assert.equal(state.loading, false);

    controller.mount();
    const failed = controller.search({keyword:"failure", immediate:true});
    await new Promise(resolve => setImmediate(resolve));
    responses.get("failure").reject(new Error("Domain unavailable"));
    await failed;
    assert.equal(state.error, "Domain unavailable");
    assert.equal(state.loading, false);
});

test("x.icons discovers valid, unique values without loading SVGs", () => {
    const path = name => "/_assets/x/dev/icons/" + name + ".svg";
    const files = ["x-folder", "x-file", "x-file", "unknown", "nested/x-hidden"].map(name => ({path:path(name)}));
    const module = {assets:{path:"/_assets/x/dev"}, label:"XShell Tools", description:"Fichiers", tags:["interface"], files};
    const known = new Map([["icon:x-folder", path("x-folder")], ["icon:x-file", path("x-file")]]);
    const {query} = icons.controller({config:{modules:{x:module}}, resolver:{
        has: resource => known.has(resource),
        resolve: resource => ({path:known.get(resource)})
    }});
    assert.deepEqual(query().map(item => item.value), ["x-file", "x-folder"]);
    assert.deepEqual(query("FICHIERS", 1), [{value:"x-file", label:"x-file", icon:"x-file", category:"x", description:"XShell Tools"}]);
    assert.deepEqual(query("folder").map(item => item.value), ["x-folder"]);
    assert.deepEqual(query("", 0), []);
});
