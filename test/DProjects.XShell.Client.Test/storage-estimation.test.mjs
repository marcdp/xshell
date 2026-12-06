import assert from "node:assert/strict";
import test from "node:test";

import {estimateLogicalSize, estimateOpfsSize, inspectIndexedDB, inspectOpfsEntry} from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/utils/storage-estimation.js";
import storagePage from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/pages/preferences/storage.js";

test("logical size uses UTF-8 names and strings, fixed primitives and decimal BigInt", () => {
    assert.deepEqual(estimateLogicalSize({}), {bytes:0, complete:true});
    assert.deepEqual(estimateLogicalSize([]), {bytes:0, complete:true});
    assert.deepEqual(estimateLogicalSize("é😀\ud800"), {bytes:9, complete:true});
    assert.deepEqual(estimateLogicalSize({a:[1, true, null, undefined], "é":-12n}), {bytes:27, complete:true});
    assert.deepEqual(estimateLogicalSize(new Date(0)), {bytes:8, complete:true});
    assert.deepEqual(estimateLogicalSize(/é/gi), {bytes:4, complete:true});
    const sparse = [];
    sparse[1000000] = false;
    assert.deepEqual(estimateLogicalSize(sparse), {bytes:8, complete:true});
});

test("Storage Preferences cancels overlapping and unloaded scans and discards late results", async t => {
    // Hold each open of the same catalogued database until the next scan or the Page cancels it.
    const opens = [], notifications = [];
    let closed = 0;
    for (const [name, value] of Object.entries({
        location:{origin:"http://inventory.test"},
        indexedDB:{async databases() { return [{name:"unrelated", version:1}]; }, open() {
            const request = {result:{objectStoreNames:[], close() { closed++; }}};
            opens.push(request);
            notifications.shift()?.();
            return request;
        }}
    })) {
        const previous = Object.getOwnPropertyDescriptor(globalThis, name);
        Object.defineProperty(globalThis, name, {configurable:true, value});
        t.after(() => previous ? Object.defineProperty(globalThis, name, previous) : delete globalThis[name]);
    }
    const opened = () => new Promise(resolve => notifications.push(resolve));
    const framework = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/", import.meta.url);
    const state = {};
    const controller = storagePage.controller({
        state, config:{app:{}, xshell:{assets:{path:"/xshell"}}},
        profiles:{current:{id:"default", label:"Default"}},
        resolver:{resolve(key) { return {url:new URL(key.slice("esm:/xshell/".length), framework).href}; }}
    });

    // Refresh aborts the first open and publishes only the second scan.
    const firstOpen = opened(), first = controller.refresh();
    await firstOpen;
    const secondOpen = opened(), second = controller.refresh();
    await secondOpen;
    await first;
    opens[0].onsuccess();
    assert.equal(state.busy, true);
    assert.deepEqual(state.groups, []);
    opens[1].onsuccess();
    await second;
    const groups = state.groups;
    assert.deepEqual(groups.map(group => group.label), ["Default — Active (default)", "Shared application storage", "Shared origin storage", "Other or unclassified storage"]);
    assert.equal(groups[1].items.length, 0);
    assert.equal(groups[3].items.find(item => item.name === "unrelated").sizeLabel, "0 B");
    assert.equal(groups[0].items[0].sizeLabel, "Unavailable");
    assert.match(groups[0].items[0].note, /Partial/);

    // Unloading aborts the in-flight scan and still closes a late native connection.
    const thirdOpen = opened(), third = controller.refresh();
    await thirdOpen;
    controller.unload();
    await third;
    opens[2].onsuccess();
    assert.deepEqual(state.groups, []);
    assert.equal(closed, 3);
});

test("logical size counts common structured-clone graphs and shared backing buffers once", () => {
    const buffer = new ArrayBuffer(17);
    const object = {buffer, typed:new Uint8Array(buffer, 1, 3), view:new DataView(buffer, 5, 2)};
    object.cycle = object;
    const map = new Map([["one", object], ["two", new Set([object, buffer])]]);
    assert.deepEqual(estimateLogicalSize(map), {bytes:43, complete:true});
    assert.deepEqual(estimateLogicalSize(new Uint8Array(buffer, 1, 2)), {bytes:17, complete:true});
    assert.deepEqual(estimateLogicalSize(map), {bytes:43, complete:true});
    assert.deepEqual(estimateLogicalSize(new Set([new Blob(["é"]), new File(["abc"], "name.txt")])), {bytes:5, complete:true});
});

test("large supported values are counted in full and cancellation propagates", () => {
    assert.deepEqual(estimateLogicalSize({known:"ok", error:new Error("hidden payload")}), {bytes:12, complete:false});
    assert.deepEqual(estimateLogicalSize(Symbol()), {bytes:0, complete:false});

    let deep = {};
    for (let i = 0; i < 25000; i++) deep = {deep};
    assert.deepEqual(estimateLogicalSize(deep), {bytes:100000, complete:true});
    assert.deepEqual(estimateLogicalSize("x".repeat(1048577)), {bytes:1048577, complete:true});
    assert.deepEqual(estimateLogicalSize(10n ** 4097n), {bytes:4098, complete:true});
    assert.throws(() => estimateLogicalSize("ignored", {signal:AbortSignal.abort(new Error("stop"))}), /stop/);
});

test("IndexedDB inspection waits for slow opens and closes late connections after cancellation", async t => {
    t.mock.timers.enable({apis:["setTimeout"]});
    let request, closed = 0, aborted = 0;
    const previous = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
    Object.defineProperty(globalThis, "indexedDB", {configurable:true, value:{open() {
        request = {result:{objectStoreNames:[], close() { closed++; }}, transaction:{abort() { aborted++; }}};
        return request;
    }}});
    t.after(() => previous ? Object.defineProperty(globalThis, "indexedDB", previous) : delete globalThis.indexedDB);
    // Let a blocked open last beyond the former deadline, then return an existing empty database.
    const opening = inspectIndexedDB("owned");
    request.onblocked?.();
    t.mock.timers.tick(10000);
    request.onsuccess();
    assert.deepEqual(await opening, {bytes:0, complete:true, records:0, stores:0});
    assert.equal(closed, 1);

    const controller = new AbortController();
    const canceled = inspectIndexedDB("owned", {signal:controller.signal});
    controller.abort(new Error("stop open"));
    await assert.rejects(canceled, /stop open/);
    request.onsuccess();
    assert.equal(closed, 2);

    // If a deleted database reaches the upgrade callback, abort the creation.
    const missing = inspectIndexedDB("owned");
    request.onupgradeneeded({oldVersion:0});
    assert.equal((await missing).bytes, 0);
    assert.equal(aborted, 1);
});

test("OPFS estimation opens only the owned directory without creation and uses file metadata only", async t => {
    // Expose only size metadata, plus nested, empty and unreadable directories.
    const file = size => ({kind:"file", async getFile() {
        return {size, get stream() { assert.fail("Read file contents"); }, get arrayBuffer() { assert.fail("Read file contents"); }};
    }});
    const directory = children => ({kind:"directory", async *entries() { yield* Object.entries(children); }});
    const unreadable = {kind:"directory", async *entries() { throw new DOMException("Denied", "NotAllowedError"); }};
    const calls = [];
    let owned = directory({nested:directory({payload:file(32), empty:directory({})}), top:file(10)});
    const storage = {async getDirectory() { return {async getDirectoryHandle(...args) {
        calls.push(args);
        if (!owned) throw new DOMException("Missing", "NotFoundError");
        return owned;
    }}; }};
    Object.defineProperty(navigator, "storage", {configurable:true, value:storage});
    t.after(() => delete navigator.storage);
    const estimate = options => estimateOpfsSize("/apps/demo/", "work", options);
    assert.deepEqual(await estimate(), {bytes:42, complete:true});
    assert.deepEqual(calls, [["%2Fapps%2Fdemo:xshell-opfs@work"]]);
    assert.deepEqual(await inspectOpfsEntry(owned), {bytes:42, complete:true, files:2, directories:2});
    assert.deepEqual(await inspectOpfsEntry(file(3)), {bytes:3, complete:true, files:1, directories:0});
    owned = directory({unreadable, top:file(10)});
    assert.deepEqual(await estimate(), {bytes:10, complete:false});
    assert.deepEqual(await inspectOpfsEntry(owned), {bytes:10, complete:false, files:1, directories:1});
    owned = unreadable;
    assert.deepEqual(await estimate(), {bytes:null, complete:false});
    owned = null;
    assert.deepEqual(await estimate(), {bytes:0, complete:true});

    // Abort during native metadata lookup, and confirm the iterator stops before the next file.
    const controller = new AbortController();
    let visited = 0;
    owned = {kind:"directory", async *entries() {
        yield ["first", {kind:"file", async getFile() { controller.abort(new Error("stop")); return {size:1}; }}];
        visited++;
        yield ["second", file(200)];
    }};
    await assert.rejects(estimate({signal:controller.signal}), /stop/);
    assert.equal(visited, 0);

    // Include files beyond the former entry and depth limits.
    let deep = directory({payload:file(32)});
    for (let i = 0; i < 160; i++) deep = directory({deep});
    owned = {kind:"directory", async *entries() {
        for (let i = 0; i < 4000; i++) yield [String(i), file(1)];
        yield ["nested", deep];
    }};
    assert.deepEqual(await estimate(), {bytes:4032, complete:true});
    storage.getDirectory = undefined;
    assert.deepEqual(await estimate(), {bytes:null, complete:false});
});
