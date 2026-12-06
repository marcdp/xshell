import assert from "node:assert/strict";
import test from "node:test";

import {estimateLogicalSize, inspectIndexedDB} from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/utils/storage-estimation.js";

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

test("unsupported and overly complex graphs produce a partial estimate and cancellation propagates", () => {
    assert.deepEqual(estimateLogicalSize({known:"ok", error:new Error("hidden payload")}), {bytes:12, complete:false});
    assert.deepEqual(estimateLogicalSize(Symbol()), {bytes:0, complete:false});

    let deep = {};
    for (let i = 0; i < 25000; i++) deep = {deep};
    assert.equal(estimateLogicalSize(deep).complete, false);
    assert.deepEqual(estimateLogicalSize("x".repeat(1048577)), {bytes:0, complete:false});
    assert.deepEqual(estimateLogicalSize(10n ** 4097n), {bytes:0, complete:false});
    assert.throws(() => estimateLogicalSize("ignored", {signal:AbortSignal.abort(new Error("stop"))}), /stop/);
});

test("blocked and canceled opens close late connections and still abort attempts to recreate a database", async t => {
    let request, closed = 0, aborted = 0;
    const previous = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
    Object.defineProperty(globalThis, "indexedDB", {configurable:true, value:{open() {
        request = {result:{close() { closed++; }}, transaction:{abort() { aborted++; }}};
        return request;
    }}});
    t.after(() => previous ? Object.defineProperty(globalThis, "indexedDB", previous) : delete globalThis.indexedDB);
    const blocked = inspectIndexedDB("owned");
    request.onblocked();
    assert.equal((await blocked).bytes, null);
    request.onsuccess();
    assert.equal(closed, 1);

    const controller = new AbortController();
    const canceled = inspectIndexedDB("owned", {signal:controller.signal});
    controller.abort(new Error("stop open"));
    await assert.rejects(canceled, /stop open/);
    request.onupgradeneeded({oldVersion:0});
    assert.equal(aborted, 1);
});
