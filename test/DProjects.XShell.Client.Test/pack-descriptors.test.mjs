import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { inflateRawSync } from "node:zlib";

const projectDirectory = dirname(fileURLToPath(new URL("../../src/DProjects.XShell/DProjects.XShell.csproj", import.meta.url)));
const assemblyPath = join(projectDirectory, "bin", "Release", "net10.0", "DProjects.XShell.dll");
let ready = false;

function ensureAssembly() {
    if (ready) return;
    const result = spawnSync("dotnet", ["build", join(projectDirectory, "DProjects.XShell.csproj"), "--configuration", "Release", "--no-restore", "-m:1",
        "-p:UseSharedCompilation=false"], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    ready = true;
}


function fixture(t) {
    ensureAssembly();
    const root = mkdtempSync(join(tmpdir(), "xshell-pack-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    return root;
}

function module(directory, id, references = {}, extra = {}, contributions = {}) {
    mkdirSync(directory, { recursive: true });
    const modules = { [id]: { version: "1.0.0", ...extra }, ...references };
    const content = "// authored configuration\n" + JSON.stringify({ modules, ...contributions });
    writeFileSync(join(directory, "manifest.jsonc"), content);
    writeFileSync(join(directory, "resource.txt"), id);
    return content;
}

function pack(source, output) {
    return spawnSync("dotnet", [assemblyPath, "pack", source, output], { encoding: "utf8", cwd: source });
}

function successfulPack(source, output) {
    const result = pack(source, output);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(existsSync(join(output, ".pack.lock")), false);
    const paths = result.stdout.trim().split(/\r?\n/);
    for (const path of paths) {
        assert.equal(basename(path), "manifest.json");
        assert.equal(dirname(dirname(dirname(path))), output);
        assert.equal(existsSync(path), true);
    }
    return paths;
}

function assertPackFails(source, output, message) {
    const result = pack(source, output);
    assert.notEqual(result.status, 0);
    if (message) assert.match(result.stderr, message);
    assert.equal(existsSync(join(output, ".pack.lock")), false);
}

function readDescriptor(path) {
    return JSON.parse(readFileSync(path, "utf8"));
}

function entries(archivePath) {
    const archive = readFileSync(archivePath);
    const result = new Map();
    for (let offset = 0; offset <= archive.length - 46;) {
        if (archive.readUInt32LE(offset) !== 0x02014b50) {
            offset++;
            continue;
        }
        const nameLength = archive.readUInt16LE(offset + 28);
        const extraLength = archive.readUInt16LE(offset + 30);
        const commentLength = archive.readUInt16LE(offset + 32);
        const name = archive.toString("utf8", offset + 46, offset + 46 + nameLength);
        const localOffset = archive.readUInt32LE(offset + 42);
        const contentOffset = localOffset + 30 + archive.readUInt16LE(localOffset + 26) + archive.readUInt16LE(localOffset + 28);
        const compressed = archive.subarray(contentOffset, contentOffset + archive.readUInt32LE(offset + 20));
        result.set(name, archive.readUInt16LE(offset + 10) === 8 ? inflateRawSync(compressed) : compressed);
        offset += 46 + nameLength + extraLength + commentLength;
    }
    return result;
}

function contentHash(archive) {
    const hash = createHash("sha256");
    for (const [name, content] of [...archive].filter(([name]) => !name.endsWith("/")).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
        const path = Buffer.from(name);
        const pathLength = Buffer.alloc(4);
        pathLength.writeInt32LE(path.length);
        const fileLength = Buffer.alloc(8);
        fileLength.writeBigInt64LE(BigInt(content.length));
        hash.update(pathLength).update(path).update(fileLength).update(content);
    }
    return hash.digest("hex").slice(0, 16);
}

function assertPackage(path, id, version = "1.0.0") {
    const directory = dirname(path);
    assert.equal(basename(dirname(directory)), id);
    assert.deepEqual(readdirSync(directory).sort(), ["manifest.json", "module.zip"]);
    const published = readDescriptor(path);
    const archive = entries(join(directory, "module.zip"));
    const canonical = JSON.parse(archive.get("manifest.json").toString());
    const publishedOwner = id === "xshell" ? published.xshell : published.modules[id];
    const canonicalOwner = id === "xshell" ? canonical.xshell : canonical.modules[id];
    const hash = contentHash(archive);
    assert.equal(publishedOwner.hash, hash);
    assert.equal(basename(directory), version + "." + hash);
    assert.equal(publishedOwner.assets.url, "url:./module.zip");
    assert.equal(publishedOwner.assets.path, undefined);
    assert.equal(canonicalOwner.hash, "");
    assert.equal(canonicalOwner.builtAt, undefined);
    assert.match(publishedOwner.builtAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    assert.deepEqual(canonicalOwner.files, publishedOwner.files);
    return { published, canonical, archive };
}

test("a single module preserves requirements and configuration contributions without resolving them", t => {
    const root = fixture(t);
    const source = join(root, "sources", "app");
    const output = join(root, "repository");
    const dependencies = { child: "module:child:^1.0.0", xshell: "module:xshell:latest", unavailable: "module:unavailable:2.0.0" };
    const child = { configUrl: "url:https://example.invalid/manifest.json?authored=true", label: "Child override" };
    const xshell = { services: { logger: { options: { provider: "indexeddb" } } } };
    const authored = module(source, "app", { child }, {
        dependencies, builtAt: "2000-01-01T00:00:00Z", files: [{ path: "/stale.js" }]
    }, { xshell });
    module(join(root, "sources", "child"), "child");
    module(join(source, "nested"), "nested");

    const [path] = successfulPack(source, output);
    const { published, canonical, archive } = assertPackage(path, "app");

    assert.deepEqual(readdirSync(output), ["app"]);
    assert.equal(published.modules.app.files.some(file => file.path === "/stale.js"), false);
    assert.notEqual(published.modules.app.builtAt, "2000-01-01T00:00:00Z");
    for (const descriptor of [published, canonical]) {
        assert.deepEqual(descriptor.modules.app.dependencies, dependencies);
        assert.deepEqual(descriptor.modules.child, child);
        assert.deepEqual(descriptor.xshell, xshell);
        assert.equal(descriptor.app, undefined);
    }
    for (const name of ["index.html", "sw.js", "bootstrap.js", "manifest.jsonc"]) assert.equal(archive.has(name), false);
    assert.equal(readFileSync(join(source, "manifest.jsonc"), "utf8"), authored);
});

test("the repository packs only immediate sources and reports them in module id order", t => {
    const root = fixture(t);
    const source = join(root, "sources");
    const output = join(root, "repository");
    const framework = join(source, "xshell");
    const dependencies = { missing: "module:missing:latest" };
    mkdirSync(framework, { recursive: true });
    writeFileSync(join(framework, "manifest.json"), JSON.stringify({ xshell: { version: "2.3.4", dependencies, assets: { basePath: "app:/_assets" } } }));
    writeFileSync(join(framework, "xshell.js"), "export default {};");
    module(join(source, "z-first"), "first");
    module(join(source, "a-last"), "last");
    module(join(source, "container", "nested"), "nested");
    mkdirSync(join(source, "bootstrap"));
    writeFileSync(join(source, "bootstrap", "index.js"), "host startup");

    const paths = successfulPack(source, output);

    assert.deepEqual(readdirSync(output).sort(), ["first", "last", "xshell"]);
    assert.equal(paths.length, 3);
    assertPackage(paths[0], "first");
    assertPackage(paths[1], "last");
    const { published, archive } = assertPackage(paths[2], "xshell", "2.3.4");
    assert.deepEqual([...archive.keys()], ["manifest.json", "xshell.js"]);
    assert.deepEqual(published.xshell.dependencies, dependencies);
    assert.equal(published.xshell.assets.basePath, "app:/_assets");
    assert.equal(published.modules, undefined);
});

test("invalid or ambiguous repository manifests fail before publishing any package", t => {
    const root = fixture(t);
    const source = join(root, "sources");
    const output = join(root, "repository");
    const invalidDirectory = join(source, "z-invalid");
    const manifest = join(invalidDirectory, "manifest.jsonc");
    module(join(source, "first"), "first");
    mkdirSync(invalidDirectory);
    for (const [content, message] of [
        ["{", /contains invalid JSON/],
        ["[]", /must contain an object/],
        ['{"modules":{"invalid":{"version":"not-a-version"}}}', /valid semantic version/],
        ['{"modules":{"invalid":{"version":"1.0.0","dependencies":{"x":false}}}}', /invalid dependency/],
        ['{"modules":{"a":{"version":"1.0.0"},"b":{"version":"1.0.0"}}}', /exactly one local module definition/]
    ]) {
        writeFileSync(manifest, content);
        assertPackFails(source, output, message);
        assert.equal(existsSync(output), false);
    }

    module(invalidDirectory, "invalid");
    writeFileSync(join(invalidDirectory, "manifest.json"), "{}");
    assertPackFails(source, output, /contains both manifest.json and manifest.jsonc/);
    assert.equal(existsSync(output), false);
});

test("pack rejects an empty or overlapping source repository", t => {
    const root = fixture(t);
    const source = join(root, "sources");
    module(join(source, "group", "nested"), "nested");

    assertPackFails(source, join(root, "repository"), /No source modules/);
    assertPackFails(source, join(source, "output"), /must not contain one another/);
    assertPackFails(source, root, /must not contain one another/);
});

test("equivalent JSON and JSONC produce the same package identity and archive bytes", t => {
    const root = fixture(t);
    const first = join(root, "source-first");
    const second = join(root, "source-second");
    const dependencies = { "z-base": "module:z-base:latest", "a-override": "module:a-override:latest" };
    module(first, "app", {}, { label: "Application", tags: ["sample"], dependencies });
    mkdirSync(second);
    writeFileSync(join(second, "manifest.json"), JSON.stringify({ modules: { app: { dependencies, tags: ["sample"], label: "Application", version: "1.0.0" } } }, null, 2));
    writeFileSync(join(second, "resource.txt"), "app");

    const [firstPath] = successfulPack(first, join(root, "first"));
    const [secondPath] = successfulPack(second, join(root, "second"));

    assert.equal(basename(dirname(firstPath)), basename(dirname(secondPath)));
    assert.deepEqual(readFileSync(join(dirname(firstPath), "module.zip")), readFileSync(join(dirname(secondPath), "module.zip")));
});

test("dependency order and requirements affect package identity", t => {
    const root = fixture(t);
    const source = join(root, "app");
    const output = join(root, "repository");
    const declared = [["z-base", "module:z-base:latest"], ["a-override", "module:a-override:^1.0.0"]];
    function packDependencies(dependencies) {
        module(source, "app", {}, { dependencies: Object.fromEntries(dependencies) });
        const [path] = successfulPack(source, output);
        const { published, canonical } = assertPackage(path, "app");
        for (const descriptor of [published, canonical]) {
            assert.deepEqual(Object.entries(descriptor.modules.app.dependencies), dependencies);
        }
        return path;
    }

    const first = packDependencies(declared);
    const reversed = [...declared].reverse();
    const reordered = packDependencies(reversed);
    const updated = packDependencies([[reversed[0][0], "module:a-override:^2.0.0"], reversed[1]]);

    assert.equal(new Set([first, reordered, updated]).size, 3);
    assert.deepEqual(readdirSync(join(output, "app")).sort(), [first, reordered, updated].map(path => basename(dirname(path))).sort());
    assert.equal(packDependencies(declared), first);

    const manifest = readDescriptor(first);
    manifest.modules.app.dependencies = Object.fromEntries(reversed);
    writeFileSync(first, JSON.stringify(manifest));
    assertPackFails(source, output, /collides with different or damaged content/);
});

test("repacking creates a generation for changed content and preserves consumers, other modules and legacy files", t => {
    const root = fixture(t);
    const source = join(root, "sources");
    const childSource = join(source, "child");
    const output = join(root, "repository");
    const unrelatedSource = join(root, "unrelated");
    module(join(source, "app"), "app", {}, { dependencies: { child: "module:child:latest" } });
    module(childSource, "child");
    module(unrelatedSource, "unrelated");
    const [unrelated] = successfulPack(unrelatedSource, output);
    const legacyRelease = join(output, "release.json");
    writeFileSync(legacyRelease, '{"root":"legacy/manifest.json"}');
    const [app, child] = successfulPack(source, output);
    const originalApp = readFileSync(app);
    const originalChild = readFileSync(join(dirname(child), "module.zip"));

    writeFileSync(join(childSource, "resource.txt"), "new child asset");
    const [sameApp, newChild] = successfulPack(source, output);

    assert.equal(sameApp, app);
    assert.deepEqual(readFileSync(app), originalApp);
    assert.notEqual(newChild, child);
    assert.deepEqual(readFileSync(join(dirname(child), "module.zip")), originalChild);
    assert.equal(assertPackage(newChild, "child").archive.get("resource.txt").toString(), "new child asset");
    assert.equal(existsSync(unrelated), true);
    assert.equal(readFileSync(legacyRelease, "utf8"), '{"root":"legacy/manifest.json"}');
    assert.deepEqual(readdirSync(output).sort(), ["app", "child", "release.json", "unrelated"]);
    assert.deepEqual(successfulPack(source, output), [app, newChild]);
});

test("immutable validation rejects unexpected files, changed metadata and damaged ZIPs", t => {
    const root = fixture(t);
    const source = join(root, "sources");
    const childSource = join(source, "z-existing");
    const output = join(root, "repository");
    module(childSource, "z-existing");
    const [path] = successfulPack(childSource, output);
    const original = readFileSync(path);
    const archivePath = join(dirname(path), "module.zip");
    const archive = readFileSync(archivePath);
    const extraFile = join(dirname(path), "index.html");
    module(join(source, "a-new"), "a-new");

    writeFileSync(extraFile, "unexpected startup");
    assertPackFails(source, output, /unrecognized representation/);
    rmSync(extraFile);

    writeFileSync(path, "{");
    assertPackFails(source, output, /invalid published manifest/);
    writeFileSync(path, original);
    const published = readDescriptor(path);
    published.modules["z-existing"].builtAt = "not-utc";
    writeFileSync(path, JSON.stringify(published));
    assertPackFails(source, output, /invalid builtAt timestamp/);

    published.modules["z-existing"].builtAt = JSON.parse(original).modules["z-existing"].builtAt;
    published.modules["z-existing"].assets.url = "url:./other.zip";
    writeFileSync(path, JSON.stringify(published));
    assertPackFails(source, output, /collides with different or damaged content/);

    writeFileSync(path, original);
    writeFileSync(archivePath, archive.subarray(0, archive.length - 1));
    assertPackFails(source, output, /damaged archive/);
    assert.deepEqual(readFileSync(path), original);
    assert.deepEqual(readdirSync(output), ["z-existing"]);
});

test("immutable packages without builtAt are reused without rewriting their descriptor", t => {
    const root = fixture(t);
    const source = join(root, "app");
    const output = join(root, "repository");
    module(source, "app");
    const [path] = successfulPack(source, output);
    const descriptor = readDescriptor(path);
    delete descriptor.modules.app.builtAt;
    const legacyDescriptor = JSON.stringify(descriptor);
    writeFileSync(path, legacyDescriptor);

    assert.deepEqual(successfulPack(source, output), [path]);
    assert.equal(readFileSync(path, "utf8"), legacyDescriptor);
});

test("pack enforces descriptor ownership and rejects an immutable package used as source", t => {
    const root = fixture(t);
    const source = join(root, "app");
    const output = join(root, "repository");
    for (const [override, message] of [
        [{ assets: { url: "url:./override/" } }, /cannot override assets/],
        [{ assetsUrl: "url:./override/" }, /obsolete assetsUrl/],
        [{ files: [] }, /cannot define files/]
    ]) {
        module(source, "app", { child: { configUrl: "url:../child/manifest.jsonc", ...override } });
        assertPackFails(source, output, message);
    }
    module(source, "app", {}, {}, { xshell: { files: [] } });
    assertPackFails(source, output, /cannot define xshell\.files/);
    module(source, "app", {}, {}, { app: { label: "obsolete" } });
    assertPackFails(source, output, /must not define top-level app/);
    assert.equal(existsSync(output), false);
    module(source, "app");
    const [path] = successfulPack(source, output);
    assertPackFails(dirname(path), join(root, "second-repository"), /cannot be used as module source/);
});

test("concurrent publication attempts preserve one complete generation", async t => {
    const root = fixture(t);
    const source = join(root, "app");
    const output = join(root, "repository");
    module(source, "app");
    const run = () => new Promise((resolve, reject) => {
        const child = spawn("dotnet", [assemblyPath, "pack", source, output]);
        let stderr = "";
        child.stderr.on("data", chunk => { stderr += chunk; });
        child.on("error", reject);
        child.on("close", status => resolve({ status, stderr }));
    });

    const results = await Promise.all([run(), run()]);

    assert.equal(results.some(result => result.status === 0), true, JSON.stringify(results));
    for (const result of results.filter(result => result.status !== 0)) assert.match(result.stderr, /publication lock/);
    assert.equal(readdirSync(join(output, "app")).length, 1);
    const [path] = successfulPack(source, output);
    assertPackage(path, "app");
});
