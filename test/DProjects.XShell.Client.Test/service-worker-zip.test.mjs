import assert from "node:assert/strict";
import test from "node:test";
import { deflateRawSync } from "node:zlib";

import { createZipWorker, obsoleteCacheName, packageUrl, verifiedCacheName, virtualRoot, zipHash, zipIntegrity } from "./helpers/service-worker-zip.mjs";

function createWorker(options) {
    return createZipWorker({ archive: createArchive(), ...options });
}

function crc32(bytes) {
    let value = 0xffffffff;
    for (const byte of bytes) {
        value ^= byte;
        for (let bit = 0; bit < 8; bit++) value = (value & 1) !== 0 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    return (value ^ 0xffffffff) >>> 0;
}

function createArchive(entries = [
    { name: "pages/index.js", content: "export default 'orders';", method: 8 },
    { name: "styles/index.css", content: "body { color: green; }", method: 8 },
    { name: "data/config.json", content: "{\"enabled\":true}", method: 0 },
    { name: "data/blob.unknown", content: "opaque", method: 0 }
], options = {}) {
    const localParts = [];
    const centralParts = [];
    let localOffset = 0;
    for (const definition of entries) {
        const name = Buffer.from(definition.name, "utf8");
        const content = Buffer.from(definition.content);
        const method = definition.method ?? 8;
        const compressed = definition.compressed || (method === 8 ? deflateRawSync(content) : content);
        const checksum = definition.crc ?? crc32(content);
        const flags = definition.flags ?? 0x0800;
        const localFlags = definition.localFlags ?? flags;
        const localMethod = definition.localMethod ?? method;
        const centralFlags = definition.centralFlags ?? flags;
        const centralMethod = definition.centralMethod ?? method;

        const localHeader = Buffer.alloc(30);
        localHeader.writeUInt32LE(0x04034b50, 0);
        localHeader.writeUInt16LE(20, 4);
        localHeader.writeUInt16LE(localFlags, 6);
        localHeader.writeUInt16LE(localMethod, 8);
        localHeader.writeUInt32LE(definition.dataDescriptor ? 0 : checksum, 14);
        localHeader.writeUInt32LE(definition.dataDescriptor ? 0 : compressed.length, 18);
        localHeader.writeUInt32LE(definition.dataDescriptor ? 0 : content.length, 22);
        localHeader.writeUInt16LE(name.length, 26);
        const descriptor = definition.dataDescriptor ? Buffer.alloc(16) : Buffer.alloc(0);
        if (definition.dataDescriptor) {
            descriptor.writeUInt32LE(0x08074b50, 0);
            descriptor.writeUInt32LE(checksum, 4);
            descriptor.writeUInt32LE(compressed.length, 8);
            descriptor.writeUInt32LE(content.length, 12);
        }
        localParts.push(localHeader, name, compressed, descriptor);

        const centralHeader = Buffer.alloc(46);
        centralHeader.writeUInt32LE(0x02014b50, 0);
        centralHeader.writeUInt16LE(20, 4);
        centralHeader.writeUInt16LE(20, 6);
        centralHeader.writeUInt16LE(centralFlags, 8);
        centralHeader.writeUInt16LE(centralMethod, 10);
        centralHeader.writeUInt32LE(checksum, 16);
        centralHeader.writeUInt32LE(compressed.length, 20);
        centralHeader.writeUInt32LE(content.length, 24);
        centralHeader.writeUInt16LE(name.length, 28);
        centralHeader.writeUInt32LE(localOffset, 42);
        centralParts.push(centralHeader, name);
        localOffset += localHeader.length + name.length + compressed.length + descriptor.length;
    }

    const centralDirectory = Buffer.concat(centralParts);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(options.zip64 ? 0xffff : entries.length, 8);
    eocd.writeUInt16LE(options.zip64 ? 0xffff : entries.length, 10);
    eocd.writeUInt32LE(centralDirectory.length, 12);
    eocd.writeUInt32LE(localOffset, 16);
    return Buffer.concat([...localParts, centralDirectory, eocd]);
}

test("ZIP mappings extract DEFLATE JavaScript and CSS and stored JSON with MIME types", async () => {
    const worker = createWorker();
    await worker.register();

    const javascript = await worker.request("pages/index.js");
    assert.equal(javascript.status, 200);
    assert.equal(javascript.headers.get("Content-Type"), "text/javascript");
    assert.equal(javascript.headers.get("Content-Length"), String(Buffer.byteLength("export default 'orders';")));
    assert.equal(await javascript.text(), "export default 'orders';");

    const css = await worker.request("styles/index.css");
    assert.equal(css.headers.get("Content-Type"), "text/css");
    assert.equal(await css.text(), "body { color: green; }");

    const stored = await worker.request("data/config.json");
    assert.equal(stored.headers.get("Content-Type"), "application/json");
    assert.equal(await stored.text(), "{\"enabled\":true}");
    assert.deepEqual(worker.fetches, [packageUrl]);
    assert.equal(worker.parseCount, 1);
    assert.equal(worker.requests[0].init.integrity, zipIntegrity(createArchive()));
    assert.equal(worker.digestCount, 0);
});

test("ZIP lookup ignores queries, supplies the fallback MIME type, and implements HEAD", async () => {
    const worker = createWorker();
    await worker.register();

    const queried = await worker.request("pages/index.js?v=123");
    assert.equal(await queried.text(), "export default 'orders';");
    const unknown = await worker.request("data/blob.unknown");
    assert.equal(unknown.headers.get("Content-Type"), "application/octet-stream");
    const head = await worker.request("styles/index.css", "HEAD");
    assert.equal(head.status, 200);
    assert.equal(head.headers.get("Content-Type"), "text/css");
    assert.equal(head.headers.get("Content-Length"), String(Buffer.byteLength("body { color: green; }")));
    assert.equal(await head.text(), "");
});

test("missing ZIP entries return 404 without falling through to the virtual request", async () => {
    const worker = createWorker();
    await worker.register();
    const response = await worker.request("pages/missing.js");
    assert.equal(response.status, 404);
    assert.deepEqual(worker.fetches, [packageUrl]);
});

test("a restarted worker revalidates the stored ZIP once without another network fetch", async () => {
    const worker = createWorker();
    await worker.register();
    assert.equal((await worker.request("pages/index.js")).status, 200);
    const restarted = createWorker({ cacheStorage: worker.cacheStorage, indexedDBStorage: worker.indexedDBStorage });
    assert.equal((await restarted.request("styles/index.css")).status, 200);
    assert.equal((await restarted.request("pages/index.js")).status, 200);
    assert.deepEqual(restarted.fetches, []);
    assert.equal(restarted.parseCount, 1);
    assert.equal(restarted.digestCount, 1);
});

test("package retrieval uses only the integrity-aware cache even if a URL-only entry exists", async t => {
    const worker = createWorker();
    const obsolete = await worker.cacheStorage.open(obsoleteCacheName);
    await obsolete.put(packageUrl, new Response(createArchive()));
    const open = t.mock.method(worker.cacheStorage, "open");
    const match = worker.cacheStorage.match = t.mock.fn(() => { throw new Error("Unscoped cache lookup"); });
    await worker.register();
    assert.equal((await worker.request("pages/index.js")).status, 200);
    assert.deepEqual(worker.fetches, [packageUrl]);
    assert.deepEqual(open.mock.calls.map(call => call.arguments[0]), [verifiedCacheName]);
    assert.equal(match.mock.callCount(), 0);
    assert.equal(worker.digestCount, 0);
    assert.equal(worker.cacheStorage.storage.get(verifiedCacheName).size, 1);
    assert.equal(worker.cacheStorage.storage.get(obsoleteCacheName).size, 1);
});

test("activation removes only uniquely attributable obsolete caches", async () => {
    const preserved = [verifiedCacheName, "xshell-sw-verified-packages", "xshell-sw-packages-other",
        "xshell-sw-packages-apps-demo", "unrelated-xshell-cache"];
    const worker = createWorker();
    const { cacheStorage } = worker;
    for (const name of [obsoleteCacheName, "xshell-sw-packages", ...preserved]) await cacheStorage.open(name);
    await worker.activate();
    await worker.activate();
    assert.deepEqual([...cacheStorage.storage.keys()], ["xshell-sw-packages", ...preserved]);

    for (const scope of ["https://example.test/apps/demo/", "https://example.test/apps-demo/"]) {
        await createWorker({ scope, cacheStorage }).activate();
    }
    await createWorker({ scope: "https://example.test/other/", scriptPath: "/app/sw.js", cacheStorage }).activate();
    assert.deepEqual([...cacheStorage.storage.keys()], ["xshell-sw-packages", ...preserved]);

    await createWorker({ scope: "https://example.test/", cacheStorage }).activate();
    assert.deepEqual([...cacheStorage.storage.keys()], preserved);
});

test("a cache write failure keeps the parsed ZIP available in memory", async t => {
    const worker = createWorker();
    const cache = await worker.cacheStorage.open(verifiedCacheName);
    const put = t.mock.method(cache, "put", () => { throw new DOMException("Cache quota exceeded", "QuotaExceededError"); });
    t.mock.method(worker.cacheStorage, "open", async () => cache);
    await worker.register();
    assert.equal(await (await worker.request("pages/index.js")).text(), "export default 'orders';");
    assert.equal((await worker.request("styles/index.css")).status, 200);
    assert.equal(worker.parseCount, 1);
    assert.deepEqual(worker.fetches, [packageUrl]);
    assert.equal(put.mock.callCount(), 1);
    assert.equal(worker.cacheStorage.storage.get(verifiedCacheName).size, 0);
    assert.match(worker.warnings[0][0], /Could not cache verified ZIP/);
});

test("corrupted cache recovery is limited to one protected download and one package identity", async () => {
    const archive = createArchive();
    let download = archive;
    const started = createWorker({ async networkFetch() { return new Response(download); } });
    await started.register();
    assert.equal((await started.request("pages/index.js")).status, 200);
    const cache = started.cacheStorage.storage.get(verifiedCacheName);
    const [key, good] = [...cache.entries()][0];
    const otherKey = new URL(key);
    otherKey.searchParams.set("url", "https://cdn.test/unrelated.zip");
    cache.set(otherKey.href, good);
    cache.set(key, new Response("corrupted bytes"));
    download = null;
    const worker = createWorker({ cacheStorage: started.cacheStorage, indexedDBStorage: started.indexedDBStorage,
        async networkFetch() { if (!download) throw new TypeError("Offline"); return new Response(download); } });
    const failed = await worker.request("pages/index.js");
    assert.equal(failed.status, 502);
    assert.equal(await failed.text(), "");
    assert.equal(worker.parseCount, 0);
    assert.equal(cache.has(key), false);
    assert.equal(cache.has(otherKey.href), true);
    assert.deepEqual(worker.fetches, [packageUrl]);
    assert.equal(worker.requests[0].init.integrity, zipIntegrity(archive));
    assert.equal(worker.warnings.at(-1)[1].cause.message, "Offline");

    download = archive;
    assert.equal((await worker.request("pages/index.js")).status, 200);
    assert.equal(cache.has(key), true);
    assert.equal(worker.parseCount, 1);
    assert.deepEqual(worker.requests.map(request => request.init.integrity), [zipIntegrity(archive), zipIntegrity(archive)]);
});

test("concurrent requests isolate cache and loading promises for different digests at the same URL", async () => {
    const archive = createArchive(), second = createArchive([{name: "pages/index.js", content: "other"}]);
    const firstDigest = zipIntegrity(archive), secondDigest = zipIntegrity(second);
    let available = archive;
    const worker = createWorker({ async networkFetch() { return new Response(available); } });
    const other = virtualRoot.slice(0, -64) + "b".repeat(64);
    await worker.register([{ src: virtualRoot, dst: packageUrl, hash: zipHash(archive) }, { src: other, dst: packageUrl, hash: zipHash(second) }]);
    const first = worker.request("pages/index.js"), mismatch = worker.request(other + "/pages/index.js");
    assert.deepEqual((await Promise.all([first, mismatch])).map(response => response.status), [200, 502]);
    assert.deepEqual(worker.requests.map(request => request.init.integrity).sort(), [firstDigest, secondDigest].sort());
    assert.equal(worker.parseCount, 1);
    assert.equal(worker.cacheStorage.storage.get(verifiedCacheName).size, 1);

    available = second;
    assert.equal(await (await worker.request(other + "/pages/index.js")).text(), "other");
    const restarted = createWorker({ cacheStorage: worker.cacheStorage, indexedDBStorage: worker.indexedDBStorage });
    assert.equal(await (await restarted.request("pages/index.js")).text(), "export default 'orders';");
    assert.equal(await (await restarted.request(other + "/pages/index.js")).text(), "other");
    assert.equal(restarted.digestCount, 2);
    assert.deepEqual(restarted.fetches, []);
    assert.equal(worker.fetches.length, 3);
    assert.equal(worker.cacheStorage.storage.get(verifiedCacheName).size, 2);
});

test("concurrent ZIP requests share one load and parse promise", async () => {
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const archive = createArchive();
    const worker = createWorker({
        archive,
        async networkFetch() {
            await gate;
            return new Response(archive, { status: 200 });
        }
    });
    await worker.register();
    const first = worker.request("pages/index.js");
    const second = worker.request("styles/index.css");
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(worker.fetches, [packageUrl]);
    release();
    assert.deepEqual((await Promise.all([first, second])).map(response => response.status), [200, 200]);
    assert.equal(worker.parseCount, 1);
});

test("failed ZIP loads do not poison the in-memory promise cache", async () => {
    const archive = createArchive();
    let attempts = 0;
    const worker = createWorker({
        archive,
        async networkFetch() {
            attempts++;
            return attempts === 1 ? new Response(null, { status: 503 }) : new Response(archive, { status: 200 });
        }
    });
    await worker.register();
    assert.equal((await worker.request("pages/index.js")).status, 502);
    assert.equal((await worker.request("pages/index.js")).status, 200);
    assert.deepEqual(worker.fetches, [packageUrl, packageUrl]);
    assert.equal(worker.parseCount, 1);
});

test("central-directory sizes support entries that use a data descriptor", async () => {
    const archive = createArchive([{ name: "pages/index.js", content: "descriptor", method: 8, flags: 0x0808, dataDescriptor: true }]);
    const worker = createWorker({ archive });
    await worker.register();
    const response = await worker.request("pages/index.js");
    assert.equal(response.status, 200);
    assert.equal(await response.text(), "descriptor");
});

test("ZIP and directory mappings route complete generations at root and nested mounts", async t => {
    for (const mount of ["/", "/app/nested/"]) await t.test(mount, async () => {
        const scope = "https://example.test" + mount;
        const assets = scope + "_assets/";
        const directory = assets + "orders/1.0.0.dev";
        const similar = assets + "orders-extra/1.0.0.dev";
        const zip = assets + "orders/1.0.0." + "a".repeat(64);
        const worker = createWorker({ scope });

        assert.equal((await worker.register([
            { src: directory, dst: "https://cdn.test/orders/" },
            { src: similar, dst: "https://cdn.test/orders-extra/" },
            { src: zip, dst: packageUrl, hash: zipHash(createArchive()) }
        ])).type, "registered");

        assert.equal(await (await worker.request(zip + "/pages/index.js?mode=full")).text(), "export default 'orders';");
        assert.equal((await worker.request(zip)).status, 400);
        await worker.request(directory + "?mode=full");
        await worker.request(similar + "/pages/index.js");
        const unmatched = zip + "a/pages/index.js";
        await worker.request(unmatched);
        assert.equal(await worker.request(directory.replace("example.test", "other.test")), undefined);
        assert.equal(await worker.request(scope + "other/_assets/orders/1.0.0.dev"), undefined);
        assert.deepEqual(worker.fetches, [
            packageUrl, "https://cdn.test/orders/?mode=full", "https://cdn.test/orders-extra/pages/index.js", unmatched
        ]);
    });
});

test("same-version packages coexist with a persisted legacy .dev ZIP mapping", async () => {
    const root = "https://example.test/app/_assets/orders/1.0.0.";
    const packages = new Map();
    const rules = ["a".repeat(64), "b".repeat(64)].map((generation, index) => {
        const dst = `https://cdn.test/orders/1.0.0.${generation}/module.zip`;
        const archive = createArchive([{ name: "pages/index.js", content: `generation ${index}` }]);
        packages.set(dst, archive);
        return { src: root + generation, dst, hash: zipHash(archive) };
    });
    const legacy = { ...rules[0], src: root + "dev" };
    const networkFetch = async url => new Response(packages.get(String(url)));
    const first = createWorker({ networkFetch });
    assert.equal((await first.register([legacy])).type, "registered");

    // Restore the old registry and register each tab's selection without rebinding the legacy source.
    const worker = createWorker({ networkFetch, indexedDBStorage: first.indexedDBStorage });
    for (const rule of rules) assert.equal((await worker.register([rule])).type, "registered");
    const conflict = await worker.register([{ src: legacy.src, dst: "https://cdn.test/orders/live/" }]);
    assert.match(conflict.message, /already registered.*cannot be remapped/);
    for (const [rule, content] of [[legacy, "generation 0"], [rules[0], "generation 0"], [rules[1], "generation 1"]]) {
        const response = await worker.request(rule.src + "/pages/index.js");
        assert.equal(response.status, 200);
        assert.equal(await response.text(), content);
    }
    assert.deepEqual(worker.fetches, rules.map(rule => rule.dst));
});

test("directory mappings retain physical URL resolution, queries, methods, and redirect-header stripping", async () => {
    const worker = createWorker({
        async networkFetch() {
            return new Response("directory", { headers: { Location: "physical", "Content-Location": "physical" } });
        }
    });
    const directoryRoot = "https://example.test/app/_assets/dev/1.0.0.dev";
    await worker.register([{ src: directoryRoot, dst: "https://cdn.test/dev/" }]);
    const response = await worker.request(directoryRoot + "/pages/index.js?mode=full", "HEAD");
    assert.deepEqual(worker.fetches, ["https://cdn.test/dev/pages/index.js?mode=full"]);
    assert.equal(response.headers.has("Location"), false);
    assert.equal(response.headers.has("Content-Location"), false);
});

test("malformed, unsupported, encrypted, ZIP64, duplicate, and CRC-invalid archives return controlled 502 responses", async t => {
    const corrupt = createArchive();
    corrupt.writeUInt32LE(0, corrupt.length - 22);
    const cases = [
        ["malformed EOCD", corrupt],
        ["unsupported compression", createArchive([{ name: "pages/index.js", content: "x", method: 0, centralMethod: 99, localMethod: 99 }])],
        ["encrypted entry", createArchive([{ name: "pages/index.js", content: "x", method: 0, flags: 0x0801 }])],
        ["ZIP64 sentinel", createArchive(undefined, { zip64: true })],
        ["duplicate entry", createArchive([{ name: "same.txt", content: "a", method: 0 }, { name: "same.txt", content: "b", method: 0 }])],
        ["CRC mismatch", createArchive([{ name: "pages/index.js", content: "x", method: 0, crc: 0 }])]
    ];
    for (const [name, archive] of cases) {
        await t.test(name, async () => {
            const worker = createWorker({ archive });
            await worker.register();
            const response = await worker.request(name === "duplicate entry" ? "same.txt" : "pages/index.js");
            assert.equal(response.status, 502);
            assert.equal(await response.text(), "");
            assert.equal(worker.fetches.includes(virtualRoot + "/pages/index.js"), false);
        });
    }
});

test("ZIP entry path normalization rejects empty, absolute, dot, traversal, and backslash paths", async () => {
    const worker = createWorker();
    const rejectedPaths = [
        "", "/pages/index.js", "./pages/index.js", "pages/../index.json", "pages\\index.js", "%2Fpages/index.js", "pages/%2e%2e%2Findex.json"
    ];
    for (const path of rejectedPaths) {
        assert.throws(() => worker.normalizePath(path));
    }
    assert.equal(worker.normalizePath("pages/index.js"), "pages/index.js");

    await worker.register();
    const traversal = await worker.request("pages/%2e%2e%2Findex.json");
    assert.equal(traversal.status, 400);
    assert.deepEqual(worker.fetches, []);
});
