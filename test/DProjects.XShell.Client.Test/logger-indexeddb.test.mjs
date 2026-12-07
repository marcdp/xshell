import assert from "node:assert/strict";
import test from "node:test";
import {setImmediate as waitTurn} from "node:timers/promises";

import LoggerIndexedDB from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-logs/providers/logger-indexeddb.js";
import LogReaderIndexedDB from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-logs/providers/log-reader-indexeddb.js";
import "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/utils/storage-names.js";
import "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/profiles/startup.js";

const framework = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/", import.meta.url);

function logDependencies(basePath = "", profileId) {
    // Point the provider at real Core resources while keeping the browser services under test control.
    const path = "/_assets/xshell";
    return {
        config:{app:{basePath}, xshell:{assets:{path}}},
        resolver:{resolve: key => ({url:new URL(key.slice(("esm:" + path + "/").length), framework).href})},
        services:{has: id => id === "profiles" && profileId !== undefined, resolve: () => ({current:{id:profileId}})}
    };
}

function installIndexedDB(t, value) {
    // Node can omit this browser global entirely.
    const previous = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
    Object.defineProperty(globalThis, "indexedDB", {configurable: true, value});
    t.after(() => {
        if (previous) Object.defineProperty(globalThis, "indexedDB", previous);
        else delete globalThis.indexedDB;
    });
}

test("IndexedDB logger validates its options before opening storage", t => {
    const open = t.mock.fn();
    installIndexedDB(t, {open});
    for (const options of [null, 42, [], new Date()]) {
        assert.throws(() => new LoggerIndexedDB({}, options), /options must be an object/);
    }
    for (const [name, values] of [
        ["databaseName", ["historical", "", 9, null]],
        ["maxEntries", [0, -1, 1.5, Infinity, Number.MAX_SAFE_INTEGER + 1, "100", null]],
        ["retentionDays", [0, -1, Infinity, NaN, "7", null]],
        ["unexpected", [true]]
    ]) {
        for (const value of values) assert.throws(() => new LoggerIndexedDB({}, {[name]: value}), new RegExp(name));
    }
    const provider = new LoggerIndexedDB({}, {maxEntries: 1, retentionDays: 0.5});
    assert.equal(typeof provider.log, "function");
    assert.equal(open.mock.callCount(), 0);
});

test("IndexedDB log reader validates its configuration and reports storage failures", async t => {
    const open = t.mock.fn(() => { throw new Error("Open failed."); });
    installIndexedDB(t, {open});
    assert.throws(() => new LogReaderIndexedDB({}, []), /options must be an object/);
    assert.throws(() => new LogReaderIndexedDB({}, {databaseName: "historical"}), /Unknown.*databaseName/);
    assert.throws(() => new LogReaderIndexedDB({}, {maxEntries: 10}), /Unknown.*maxEntries/);
    const reader = new LogReaderIndexedDB(logDependencies());
    const unsubscribe = await reader.subscribe(() => {});
    assert.equal(open.mock.callCount(), 0);
    unsubscribe();
    await assert.rejects(reader.query(), /Open failed/);
    assert.deepEqual(open.mock.calls[0].arguments, ["xshell-logs", 1]);
});

test("Log readers use only the standard database of the active mount and profile", async t => {
    const open = t.mock.fn(() => { throw new Error("Open attempted."); });
    installIndexedDB(t, {open});
    for (const [mount, id, expected] of [
        ["/", undefined, "xshell-logs"],
        ["/", "work", "xshell-logs@work"],
        ["/", "development", "xshell-logs@development"],
        ["/admin/", "default", "/admin:xshell-logs"],
        ["/admin/", "work", "/admin:xshell-logs@work"]
    ]) {
        const dependencies = logDependencies(mount, id);
        // Neither provider can open a different profile or a different service's database by name.
        for (const databaseName of ["xshell-vault", "/a%40b/nested:xshell-preferences@work", ":logs:/admin:xshell-logs:customer-a@work"]) {
            for (const Implementation of [LogReaderIndexedDB, LoggerIndexedDB]) {
                assert.throws(() => new Implementation(dependencies, {databaseName}), /Unknown.*databaseName/);
            }
        }
        await assert.rejects(new LogReaderIndexedDB(dependencies).query(), /Open attempted/);
        assert.deepEqual(open.mock.calls.at(-1).arguments, [expected, 1]);
    }
    assert.equal(open.mock.callCount(), 5);
});

test("Unavailable IndexedDB warns once through native console and never accesses the XShell logger", async t => {
    const warning = t.mock.method(console, "warn", () => {});
    installIndexedDB(t, undefined);
    const dependencies = {get logger() { assert.fail("Provider tried to log recursively"); }};
    const provider = new LoggerIndexedDB(dependencies);
    for (let index = 0; index < 1200; index++) assert.equal(provider.log("debug", null, "private input"), undefined);
    await waitTurn();
    provider.log("error", null, "more private input");
    await waitTurn();
    assert.deepEqual(warning.mock.calls.map(call => call.arguments), [["IndexedDB logger could not persist a batch."]]);
});

test("IndexedDB logger shares a pending open and recovers after blocked and failed requests", async t => {
    const warning = t.mock.method(console, "warn", () => {});
    const requests = [];
    const open = t.mock.fn(() => {
        const request = {};
        requests.push(request);
        return request;
    });
    installIndexedDB(t, {open});
    const provider = new LoggerIndexedDB(logDependencies("/chosen", "work"));

    // A blocked request may still finish later, so further logs must not pile up more native opens.
    provider.log("debug", null, "first");
    await waitTurn();
    provider.log("debug", null, "while opening");
    await waitTurn();
    assert.equal(requests.length, 1);
    requests[0].onblocked();
    await waitTurn();
    provider.log("warn", null, "while blocked");
    await waitTurn();
    assert.equal(requests.length, 1);
    const close = t.mock.fn();
    requests[0].result = {close};
    requests[0].onsuccess();
    assert.equal(close.mock.callCount(), 1);

    // Failed opens release the writer and the next call can open again.
    provider.log("info", null, "after blocked");
    await waitTurn();
    const request = requests[1];
    request.error = new Error("private storage details");
    request.onerror();
    await waitTurn();
    provider.log("info", null, "after failure");
    await waitTurn();
    assert.deepEqual(open.mock.calls.map(call => call.arguments), Array(3).fill(["/chosen:xshell-logs@work", 1]));
    assert.deepEqual(warning.mock.calls.map(call => call.arguments), [["IndexedDB logger could not persist a batch."]]);
    requests[2].onerror();
    await waitTurn();
});
