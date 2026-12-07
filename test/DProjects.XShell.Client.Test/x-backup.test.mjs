import assert from "node:assert/strict";
import test from "node:test";
import {readFile} from "node:fs/promises";

import Backup from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-backup/services/backup.js";
import {resourceId} from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-backup/utils/resources.js";
import {jsonBytes, nameSegment, openZip, readJson, writeZip} from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-backup/utils/archive.js";
import {decrypt, encrypt, envelopeLimit} from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-backup/utils/encryption.js";
import {encode, measure} from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-backup/utils/cbor.js";
import {limits} from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-backup/utils/limits.js";
import {decodeRecords, encodeRecords, newBudget, prepareRecord, stringBytes} from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-backup/utils/serialization.js";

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
    assert.equal(new DataView(archive.buffer).getUint16(8, true), 0);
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
    const bomb = await decrypt(new Blob([await readFile(new URL("./fixtures/x-backup/v1-deflate.xbackup", import.meta.url))]), "v1");
    const bombView = new DataView(bomb.buffer);
    const bombDirectory = bombView.getUint32(bomb.length - 6, true);
    const firstPath = openZip(bomb).sizes.keys().next().value;
    bombView.setUint32(22, limits.entry + 1, true);
    bombView.setUint32(bombDirectory + 24, limits.entry + 1, true);
    assert.throws(() => openZip(bomb), /uncompressed size/);
    bombView.setUint32(22, 1, true);
    bombView.setUint32(bombDirectory + 24, 1, true);
    await assert.rejects(openZip(bomb).read(firstPath), /allowed size/);
    const badCRC = corrupt(bytes => { bytes[secondHeader + 39] ^= 1; });
    await assert.rejects(openZip(badCRC).read("wxyz.json"), /corrupt/i);
    await assert.rejects(writeZip(new Map([["a/../b", payload]])), /invalid/i);
    await assert.rejects(writeZip(new Map(Array.from({length: limits.entries + 1}, (_, i) => ["a" + i, payload]))), {code: "limit"});
});

test("backup validates authenticated configuration archives and skips legacy resources outside the scope", async () => {
    const framework = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/", import.meta.url);
    const config = {app: {basePath: ""}, xshell: {assets: {path: "/_assets/xshell/test"}}};
    const resolver = {resolve(resource) {
        assert.ok(resource.startsWith("esm:/_assets/xshell/test/"));
        return {url: new URL(resource.slice("esm:/_assets/xshell/test/".length), framework).href};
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
    const file = await archive(manifest), options = {resources: ["preferences"], password, authorizeReplacement: true};
    const inspection = await backup.inspect(file, {password});
    assert.equal(inspection.resources[0].label, "Preferences");
    assert.equal(inspection.resources[1].restorable, false);
    assert.match(inspection.resources[1].reason, /Preferences and Vault/);
    assert.deepEqual(inspection.resources.map(item => item.id), ["preferences", null]);
    assert.match(inspection.resources[0].reason, /not use a supported Preferences layout/);
    const unsupportedLayout = await backup.restore(file, options);
    assert.equal(unsupportedLayout.resources[0].status, "skipped");
    assert.equal(unsupportedLayout.reloadRequired, false);
    await assert.rejects(backup.restore(file, {...options, resources: [local]}), {code: "selection"});
    await assert.rejects(backup.restore(file, {...options, resources: ["vault"]}), {code: "selection"});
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


test("v1 encrypted STORE and DEFLATE fixtures retain their original format and graph values", async () => {
    // Fixtures were authored independently from the production writer. "v1" intentionally exercises old short passwords.
    for (const [mode, method] of [["store", 0], ["deflate", 8]]) {
        const fixture = new Blob([await readFile(new URL(`./fixtures/x-backup/v1-${mode}.xbackup`, import.meta.url))]);
        const bytes = await decrypt(fixture, "v1");
        assert.equal(new DataView(bytes.buffer).getUint16(8, true), method);
        const zip = openZip(bytes), manifest = readJson(await zip.read("manifest.json"));
        const [resource] = manifest.resources;
        const [schemaPath, recordsPath] = resource.entries.map(x => x.path);
        const schema = readJson(await zip.read(schemaPath));
        assert.equal(schema.name, resource.name);
        assert.equal(schema.stores[0].indexes[0].unique, true);
        const [{key, value}] = await decodeRecords(await zip.read(recordsPath), 1, newBudget());
        assert.equal(key, value.id);
        const graph = value.value;
        assert.equal(graph.text, "Café 🌎\ud800");
        assert.equal(graph.self, graph);
        assert.equal(graph.sparse, graph.shared);
        assert.equal(graph.sparse.length, 8);
        assert.deepEqual(Object.keys(graph.sparse), ["2"]);
        assert.equal(graph.view.buffer, graph.buffer);
        assert.deepEqual([...graph.view], [255, 2]);
        assert.equal(graph.big, -10_000_000_000n);
        assert.equal(Object.getPrototypeOf(graph), Object.prototype);
        assert.equal(graph.__proto__, "literal");
    }
});

test("STORE remains readable without raw DEFLATE and compressed archives give a capability error", async () => {
    const bytes = new Uint8Array(1024);
    const raw = await writeZip(new Map([["sample", bytes]]));
    const compressed = await decrypt(new Blob([await readFile(new URL("./fixtures/x-backup/v1-deflate.xbackup", import.meta.url))]), "v1");
    const zip = openZip(compressed), compressedPath = zip.sizes.keys().next().value;
    const native = globalThis.DecompressionStream;
    try {
        globalThis.DecompressionStream = undefined;
        assert.deepEqual(await openZip(raw).read("sample"), bytes);
        await assert.rejects(zip.read(compressedPath), {code: "compression-unavailable"});
    } finally { globalThis.DecompressionStream = native; }
});

test("graph decoding bounds declared capacities and checks every reachable node", async () => {
    const obj = (entries) => [0, entries.map(([name, value]) => [stringBytes(name), value])];
    const record = (value, ...nodes) => [[0], [obj([["key", 1], ["value", value]]), ...nodes]];
    const payload = async wire => {
        const length = measure(wire, newBudget());
        return encode(wire, length, new Uint8Array(length));
    };
    const sparse = record([1], obj([["left", [2]], ["right", [3]]]),
        [1, limits.arraySlots / 2 + 1, []], [1, limits.arraySlots / 2, []]);
    const overflow = await payload(sparse);
    assert.ok(overflow.length < 100);
    await assert.rejects(decodeRecords(overflow, 1, newBudget()), {code: "limit"});
    assert.throws(() => prepareRecord(1, [new Array(limits.arraySlots / 2 + 1), new Array(limits.arraySlots / 2)], newBudget()), {code: "limit"});

    const bigint = await payload(record([null, stringBytes("9".repeat(16_385))]));
    await assert.rejects(decodeRecords(bigint, 1, newBudget()), {code: "invalid"});
    const atomBomb = new Uint8Array(limits.recordAtoms + 10);
    new DataView(atomBomb.buffer).setUint32(1, limits.recordAtoms + 1);
    atomBomb[0] = 0x9a;
    await assert.rejects(decodeRecords(atomBomb, 1, newBudget()), {code: "limit"});

    const one = await payload(record([1], [1, 2, []]));
    const shared = newBudget();
    shared.arraySlots = limits.arraySlots - 3;
    await decodeRecords(one, 1, shared);
    await assert.rejects(decodeRecords(one, 1, shared), {code: "limit"});
    const nodes = newBudget();
    nodes.graphNodes = limits.graphNodes - 1;
    await assert.rejects(decodeRecords(one, 1, nodes), {code: "limit"});
    for (const wire of [record([9]), record(null, [1, 0, []]), record([1], [1, 1, [[stringBytes("1"), 0]]]),
        record([1], obj([["__proto__", 0], ["__proto__", 1]])), record([1], [4, 4, [2], 1, 1], [3, Uint8Array.of(0, 0)]),
        record([1], [4, 2, [2], 0, 3], [3, Uint8Array.of(0, 0)]), record([1], [4, 2, [1], 0, 0])]) {
        await assert.rejects(decodeRecords(await payload(wire), 1, newBudget()), {code: "invalid"});
    }

    // One array reused by many references consumes its declared length only once.
    const reuse = new Array(512_000);
    const decoded = await encodeRecords([prepareRecord(1, Array(64).fill(reuse), newBudget())]);
    const [{value}] = await decodeRecords(decoded, 1, newBudget());
    assert.equal(value.length, 64);
    assert.ok(value.every(item => item === value[0] && item.length === 512_000));
});

test("decoding large entries yields to an abort before reconstructing records", async () => {
    const data = await encodeRecords([prepareRecord(1, "x".repeat(300_000), newBudget())]);
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 0);
    await assert.rejects(decodeRecords(data, 1, newBudget(), controller.signal), {name: "AbortError"});
});

test("logical selection rejects physical IDs, duplicate resources, forged sources and unsupported layouts", async () => {
    const framework = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/", import.meta.url);
    const config = {app:{basePath:"/destination"}, xshell:{assets:{path:"/xshell"}}};
    const backup = new Backup({config, resolver:{resolve: resource => ({url:new URL(resource.slice("esm:/xshell/".length), framework).href})}});
    const {indexedDBName} = await import(new URL("utils/storage-names.js", framework));
    const id = name => resourceId("indexeddb", null, name);
    const first = indexedDBName("preferences", ""), mounted = indexedDBName("preferences", "/first//nested%20path");
    const local = indexedDBName("preferences", config.app.basePath), forged = "%2f-xshell-preferences";
    const archive = async (...sources) => {
        const entries = new Map(), resources = [];
        for (const [name, version, physicalId = id(name)] of sources) {
            const prefix = "default/indexeddb/" + nameSegment(name) + "/";
            const path = prefix + "stores/" + nameSegment("preferences") + ".cbor";
            const schema = jsonBytes({name, version, stores:[{name:"preferences", records:0, keyPath:"id", autoIncrement:false,
                indexes:[{name:"name", keyPath:"name", unique:true, multiEntry:false}]}]});
            entries.set(prefix + "schema.json", schema);
            entries.set(path, new Uint8Array(0));
            resources.push({id:physicalId, name, technology:"indexeddb", container:null, serialization:1, records:0,
                entries:[{path:prefix + "schema.json", size:schema.length}, {path, size:0}]});
        }
        entries.set("manifest.json", jsonBytes({format:"xshell-backup", version:1, createdAt:"2026-01-02T03:04:05.000Z", resources,
            compatibility:{scope:"origin-storage-partition", crossResourceAtomic:false, portableCredentials:false}}));
        return encrypt(await writeZip(entries), password);
    };
    const file = await archive([first, 1], [forged, 1], [mounted, 1]);
    const options = {password, authorizeReplacement:true};
    const [item, forgedItem, mountedItem] = (await backup.inspect(file, {password})).resources;
    assert.equal(item.id, "preferences");
    assert.equal(item.label, "Preferences");
    assert.ok(!("name" in item) && !("destination" in item));
    assert.deepEqual([forgedItem.id, forgedItem.restorable], [null, false]);
    assert.deepEqual([mountedItem.id, mountedItem.restorable], [null, false]);
    for (const resources of [[id(first)], ["preferences", "preferences"], ["unknown"]]) {
        await assert.rejects(backup.restore(file, {...options, resources}), {code:"selection"});
        await assert.rejects(backup.export({password, resources}), {code:"selection"});
    }
    const duplicate = await archive([first, 1], [first, 1]);
    await assert.rejects(backup.inspect(duplicate, {password}), /Duplicate resource/);
    await assert.rejects(backup.restore(duplicate, {...options, resources:["preferences"]}), /Duplicate resource/);
    await assert.rejects(backup.inspect(await archive([first, 1, id(local)]), {password}), {code:"invalid"});
    for (const [name, version] of [[first, 9], [indexedDBName("vault", ""), 2]]) {
        const layout = await archive([name, version]);
        const [resource] = (await backup.inspect(layout, {password})).resources;
        assert.match(resource.reason, /not use a supported .* layout/);
        const report = await backup.restore(layout, {...options, resources:[resource.id]});
        assert.deepEqual([report.resources[0].status, report.reloadRequired], ["skipped", false]);
    }
});

test("bounded seeded structured-clone graphs preserve identities and arbitrary property names", async () => {
    let seed = 0x25101;
    const random = max => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed % max;
    };
    const fixtures = [];
    for (let n = 0; n < 32; n++) {
        const length = 4 + random(64), sparse = new Array(length), value = {sparse, again:sparse};
        const name = String.fromCharCode(random(65536), random(65536));
        Object.defineProperty(value, name, {value:random(100), enumerable:true});
        sparse[random(length)] = value;
        sparse.extra = new Uint8Array([0, random(256), 255]);
        fixtures.push(value);
    }
    const budget = newBudget();
    const payload = await encodeRecords(fixtures.map((value, index) => prepareRecord(index, value, budget)));
    const decoded = await decodeRecords(payload, fixtures.length, newBudget());
    for (const {key, value} of decoded) {
        assert.deepEqual(value, fixtures[key]);
        assert.equal(value.sparse, value.again);
        assert.equal(Object.values(value.sparse)[0], value);
    }
});
