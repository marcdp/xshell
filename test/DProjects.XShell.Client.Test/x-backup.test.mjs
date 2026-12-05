import assert from "node:assert/strict";
import test from "node:test";

import Backup from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-backup/services/backup.js";
import {resourceId} from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-backup/utils/resources.js";
import {jsonBytes, nameSegment, openZip, readJson, writeZip} from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-backup/utils/archive.js";
import {decrypt, encrypt, envelopeLimit} from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-backup/utils/encryption.js";
import {limits} from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-backup/utils/limits.js";
import {decodeRecords, encodeRecords, newBudget, prepareRecord} from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-backup/utils/serialization.js";

const password = "test backup password 🧪 \ud800";

test("backup CBOR records preserve graph identity, sparse arrays, exact strings, and binary views", async () => {
    const buffer = new ArrayBuffer(16);
    const typed = new Uint16Array(buffer, 2, 3), view = new DataView(buffer, 3, 5);
    typed.set([1, 200, 3000]);
    const file = new File(["test"], "a/💾.txt", {type: "text/plain", lastModified: 101});
    const blob = new Blob([Uint8Array.of(0, 255)], {type: "application/test"});
    const array = new Array(8);
    array[1] = undefined;
    array[5] = file;
    array.extra = "extra";
    const source = {buffer, typed, view, file, blob, array, nil: null, undef: undefined, string: "💾\ud800\udfff\udc00",
        dates: [new Date(0), new Date(NaN)], numeric: [0, -0, NaN, Infinity, -Infinity, Number.MIN_VALUE, 2 ** 53, -3n, true, false], regexp: /a+/gi,
        map: new Map(), set: new Set()};
    for (const name of ["Int8Array", "Uint8Array", "Uint8ClampedArray", "Int16Array", "Int32Array", "Uint32Array", "Float32Array",
        "Float64Array", "BigInt64Array", "BigUint64Array", "Float16Array"]) {
        const Type = globalThis[name];
        if (Type) source[name] = new Type(buffer, 0, 1);
    }
    source.self = source;
    source.map.set(source, source.file);
    source.set.add(source.map);
    source.set.add(source.set);
    Object.defineProperty(source, "__proto__", {enumerable: true, value: {constructor: "literal", polluted: true}});
    const key = ["a", [new Date(55), Uint8Array.of(4, 5).buffer, 25]];
    const payload = await encodeRecords([prepareRecord(key, source, newBudget())]);
    const [record] = await decodeRecords(payload, 1, newBudget());
    const value = record.value;
    assert.deepEqual(record.key, key);
    assert.deepEqual(value.buffer, buffer);
    assert.deepEqual(value.typed, typed);
    assert.equal(value.typed.buffer, value.buffer);
    assert.equal(value.typed.byteOffset, 2);
    assert.equal(value.view.buffer, value.buffer);
    assert.equal(value.view.byteOffset, 3);
    assert.equal(value.view.byteLength, 5);
    assert.equal(value.typed.length, 3);
    for (const [name, original] of Object.entries(source).filter(([name]) => name.endsWith("Array"))) {
        assert.equal(value[name].constructor, original.constructor);
        assert.equal(value[name].buffer, value.buffer);
    }
    assert.equal(value.self, value);
    assert.equal(value.map.get(value), value.file);
    assert.deepEqual([...value.set], [value.map, value.set]);
    assert.deepEqual(value.numeric, source.numeric);
    assert.equal(value.dates[0].getTime(), 0);
    assert.ok(Number.isNaN(value.dates[1].getTime()));
    assert.deepEqual(value.regexp, source.regexp);
    assert.equal(value.string, source.string);
    assert.equal(value.nil, null);
    assert.equal(value.undef, undefined);
    assert.equal(value.array.length, 8);
    assert.deepEqual(Object.keys(value.array), ["1", "5", "extra"]);
    assert.equal(value.array[5], value.file);
    assert.equal(value.array.extra, "extra");
    assert.equal(value.file.name, file.name);
    assert.equal(value.file.type, file.type);
    assert.equal(value.file.lastModified, 101);
    assert.equal(await value.file.text(), "test");
    assert.deepEqual(new Uint8Array(await value.blob.arrayBuffer()), Uint8Array.of(0, 255));
    assert.equal(value.blob.type, blob.type);
    assert.equal(Object.getPrototypeOf(value), Object.prototype);
    assert.equal(Object.hasOwn(value, "__proto__"), true);
    assert.equal(value.__proto__.constructor, "literal");
    assert.equal({}.polluted, undefined);
});

test("backup serialization rejects unsupported values and malformed or excessive CBOR", async () => {
    const key = await crypto.subtle.generateKey({name: "AES-GCM", length: 256}, false, ["encrypt"]);
    for (const value of [key, new Error("private"), new URL("https://example.test/"), new ArrayBuffer(8, {maxByteLength: 16})]) {
        assert.throws(() => prepareRecord(1, value, newBudget()), {code: "unsupported-value"});
    }
    assert.throws(() => prepareRecord(1, new Array(limits.atoms + 1), newBudget()), {code: "limit"});
    const valid = await encodeRecords([prepareRecord(1, "test", newBudget())]);
    for (const malformed of [valid.slice(0, -1), Uint8Array.of(...valid, 0), Uint8Array.of(0x9a, 255, 255, 255, 255),
        Uint8Array.of(0x82, 0x81, 0x00, 0x80), Uint8Array.of(...Array(14).fill(0x81), 0)]) {
        await assert.rejects(decodeRecords(malformed, 1, newBudget()), {code: "invalid"});
    }
    await assert.rejects(decodeRecords(valid, limits.records + 1, newBudget()), {code: "invalid"});
});

test("encrypted envelope round trips, bounds KDF work, authenticates metadata, and uses fresh salts and nonces", async () => {
    const zip = await writeZip(new Map([["manifest.json", jsonBytes({test: 1})]]));
    const blob = await encrypt(zip, password);
    const second = await encrypt(zip, password);
    assert.deepEqual(await decrypt(blob, password), zip);
    const original = new Uint8Array(await blob.arrayBuffer());
    const secondHeader = new Uint8Array(await second.slice(0, 44).arrayBuffer());
    assert.notDeepEqual(original.slice(16, 32), secondHeader.slice(16, 32));
    assert.notDeepEqual(original.slice(32, 44), secondHeader.slice(32, 44));
    await assert.rejects(decrypt(blob, password + " "), {code: "authentication"});
    for (const [offset, code] of [[8, "envelope"], [9, "envelope"], [10, "envelope"], [11, "envelope"],
        [12, "envelope"], [16, "authentication"], [43, "authentication"], [original.length - 1, "authentication"]]) {
        const modified = original.slice();
        modified[offset] ^= 1;
        await assert.rejects(decrypt(new Blob([modified]), password), {code});
    }
    await assert.rejects(decrypt(blob.slice(0, 40), password), {code: "envelope"});
    await assert.rejects(decrypt(blob.slice(0, -1), password), {code: "authentication"});
    const oversized = new Blob(Array(65).fill(new Uint8Array(Math.ceil(envelopeLimit / 64))));
    await assert.rejects(decrypt(oversized, password), {code: "envelope"});
});

test("ZIP verifies native deflate bounds, CRC, duplicate names, path traversal and layout", async () => {
    const payload = jsonBytes({input: "data".repeat(512)});
    const archive = await writeZip(new Map([["abcd.json", payload], ["wxyz.json", Uint8Array.of(1, 2)]]));
    const zip = openZip(archive);
    assert.deepEqual(await zip.read("abcd.json"), payload);
    assert.ok(archive.length < payload.length);
    assert.equal(new Set(["", "/", "\\", "a", "A", "é", "é", "💾", "\ud800"].map(nameSegment)).size, 9);
    const end = archive.length - 22;
    const directory = new DataView(archive.buffer).getUint32(end + 16, true);
    const secondHeader = new DataView(archive.buffer).getUint32(directory + 55 + 42, true);
    const encoder = new TextEncoder();
    const corrupt = edit => { const copy = archive.slice(); edit(copy, new DataView(copy.buffer)); return copy; };

    for (const [name, error] of [["abcd.json", /duplicate/i], ["../a.json", /unsafe/i]]) {
        const copy = corrupt(bytes => {
            bytes.set(encoder.encode(name), secondHeader + 30);
            bytes.set(encoder.encode(name), directory + 55 + 46);
        });
        assert.throws(() => openZip(copy), error);
    }
    assert.throws(() => openZip(archive.slice(1)), {code: "invalid"});
    const large = corrupt((bytes, view) => { view.setUint32(22, limits.entry + 1, true); view.setUint32(directory + 24, limits.entry + 1, true); });
    assert.throws(() => openZip(large), /uncompressed size/);
    const bomb = corrupt((bytes, view) => { view.setUint32(22, 1, true); view.setUint32(directory + 24, 1, true); });
    await assert.rejects(openZip(bomb).read("abcd.json"), /allowed size/);
    const badCRC = corrupt(bytes => { bytes[secondHeader + 39] ^= 1; });
    await assert.rejects(openZip(badCRC).read("wxyz.json"), /corrupt/i);
    await assert.rejects(writeZip(new Map([["a/../b", payload]])), /invalid/i);
    await assert.rejects(writeZip(new Map(Array.from({length: limits.entries + 1}, (_, i) => ["a" + i, payload]))), {code: "limit"});
});

test("backup validates authenticated configuration archives and skips legacy resources outside the scope", async () => {
    const urls = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/utils/urls.js", import.meta.url);
    const config = {app: {basePath: ""}, xshell: {assets: {path: "/_assets/xshell/test"}}};
    const resolver = {resolve(resource) {
        assert.equal(resource, "esm:/_assets/xshell/test/utils/urls.js");
        return {url: urls.href};
    }};
    const backup = new Backup({config, resolver});
    const name = "xshell-preferences", id = resourceId("indexeddb", null, name), local = resourceId("localstorage", null, "");
    const path = "default/indexeddb/" + nameSegment(name) + "/schema.json";
    const schema = jsonBytes({name, version: 1, stores: []}), data = jsonBytes([["legacy", "input"]]);
    const manifest = {format: "xshell-backup", version: 1, createdAt: new Date().toISOString(),
        compatibility: {scope: "origin-storage-partition", crossResourceAtomic: false, portableCredentials: false},
        resources: [
            {id, name, technology: "indexeddb", container: null, serialization: 1, records: 0, entries: [{path, size: schema.length}]},
            {id: local, name: "", technology: "localstorage", container: null, serialization: 1, records: 1,
                entries: [{path: "localstorage.json", size: data.length}]}
        ]};
    const archive = async manifest => encrypt(await writeZip(new Map([
        ["manifest.json", jsonBytes(manifest)], [path, schema], ["localstorage.json", data]
    ])), password);
    const file = await archive(manifest), options = {resources: [id], password, authorizeReplacement: true, quiescent: true};
    const inspection = await backup.inspect(file, {password});
    assert.equal(inspection.resources[0].label, "Preferences");
    assert.equal(inspection.resources[1].restorable, false);
    assert.match(inspection.resources[1].reason, /Preferences and Vault/);
    const legacy = await backup.restore(file, {...options, resources: [local]});
    assert.equal(legacy.resources[0].status, "skipped");
    assert.equal(legacy.reloadRequired, false);
    await assert.rejects(backup.restore(file, {...options, authorizeReplacement: false}), {code: "authorization"});
    await assert.rejects(backup.restore(file, {...options, password: "wrong"}), {code: "authentication"});
    for (const mutate of [manifest => manifest.version++, manifest => manifest.resources.push(manifest.resources[0]),
        manifest => manifest.resources[0].entries[0].size++, manifest => manifest.resources[0].records++]) {
        const bad = structuredClone(manifest);
        mutate(bad);
        await assert.rejects(backup.restore(await archive(bad), options), {code: "invalid"});
    }
    manifest.resources[0].serialization++;
    const unsupported = await archive(manifest);
    assert.match((await backup.inspect(unsupported, {password})).resources[0].reason, /unsupported IndexedDB serialization/);
    assert.equal((await backup.restore(unsupported, options)).resources[0].status, "skipped");
});
