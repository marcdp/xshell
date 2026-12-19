import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { inflateRawSync } from "node:zlib";

import ContractSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/contract.schema.json" with { type: "json" };
import RepositorySchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/repository.schema.json" with { type: "json" };
import { Validator } from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/vendor/json-schema/4.1.1/json-schema.js";

const repositoryValidator = new Validator(RepositorySchema, "2020-12");
repositoryValidator.addSchema(ContractSchema, ContractSchema.$id);

const projectDirectory = dirname(fileURLToPath(new URL("../../src/DProjects.XShell/DProjects.XShell.csproj", import.meta.url)));
const assemblyPath = process.env.XSHELL_TEST_ASSEMBLY ?? join(projectDirectory, "bin", "Release", "net10.0", "DProjects.XShell.dll");
let ready = Boolean(process.env.XSHELL_TEST_ASSEMBLY);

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
    const index = { type: "module", id, version: "1.0.0", ...extra, ...contributions };
    if (Object.keys(references).length) index.modules = references;
    const content = "// authored configuration\n" + JSON.stringify(index);
    writeFileSync(join(directory, "index.jsonc"), content);
    writeFileSync(join(directory, "resource.txt"), id);
    return content;
}

function pack(source, output, ...flags) {
    return spawnSync("dotnet", [assemblyPath, "pack", source, output, ...flags], { encoding: "utf8", cwd: source });
}

function successfulPack(source, output, ...flags) {
    const result = pack(source, output, ...flags);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(existsSync(join(dirname(output), "." + basename(output) + ".pack.lock")), true);
    assert.equal(existsSync(join(output, ".pack.lock")), false);
    const paths = result.stdout.trim().split(/\r?\n/);
    for (const path of paths) {
        assert.equal(basename(path), "index.json");
        assert.equal(existsSync(path), true);
        assert.equal(realpathSync.native(dirname(dirname(dirname(path)))), realpathSync.native(output));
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

const sri = bytes => "sha256-" + createHash("sha256").update(bytes).digest("base64");

const fileMetadata = (path, bytes) => ({ path, size: Buffer.byteLength(bytes), hash: createHash("sha256").update(bytes).digest("hex") });
const semanticVersion = identity => identity.slice(0, identity.lastIndexOf("."));
const selectedEntry = (versions, version) => versions.findLast(entry => semanticVersion(entry.version) === version);

const physicalFile = (entry, path) => entry.files.find(file => file.path === path);

function pinManifest(output, id, version, path, bytes, zipBytes) {
    // Pin fixture bytes so tests can reach validations that follow the manifest digest check.
    const catalogPath = join(output, "index.json");
    const catalog = readDescriptor(catalogPath);
    const entry = selectedEntry(catalog.modules[id].versions, version);
    Object.assign(physicalFile(entry, "/index.json"), fileMetadata("/index.json", bytes));
    if (zipBytes) Object.assign(physicalFile(entry, "/module.zip"), fileMetadata("/module.zip", zipBytes));
    writeFileSync(path, bytes);
    writeFileSync(catalogPath, JSON.stringify(catalog));
}

function assertCatalog(output, ids) {
    // Check the single discovery index and follow its manifest URLs.
    const { modules, ...metadata } = readDescriptor(join(output, "index.json"));
    const result = repositoryValidator.validate({ ...metadata, modules });
    assert.equal(result.valid, true, JSON.stringify(result.errors));
    assert.deepEqual(metadata, { type: "repository", id: "", label: "", description: "", author: "", website: "", icon: "", tags: [] });
    assert.deepEqual(Object.keys(modules), [...ids].sort());
    assert.ok(ids.every(id => !existsSync(join(output, id, "index.json"))));
    for (const [id, { versions }] of Object.entries(modules)) {
        for (const entry of versions) {
            const version = semanticVersion(entry.version);
            const hash = entry.version.slice(version.length + 1);
            assert.match(hash, /^[0-9a-f]{64}$/);
            const manifestPath = join(output, id, entry.version, "index.json");
            const manifest = readDescriptor(manifestPath);
            const owner = manifest;
            assertPackageLayout(dirname(manifestPath), owner.package?.publish);
            assert.equal(owner.version, version);
            assert.equal(owner.hash, hash);
            assert.deepEqual(Object.keys(entry), ["version", "dependencies", "files"]);
            assert.deepEqual(entry.files.map(file => file.path), ["/index.json", "/module.zip", ...(owner.package?.publish ?? [])].sort());
            for (const file of entry.files) {
                assert.deepEqual(file, fileMetadata(file.path, readFileSync(join(dirname(manifestPath), file.path.slice(1)))));
            }
            assert.equal(owner.assets, undefined);
            assert.deepEqual(Object.entries(entry.dependencies), Object.entries(owner.dependencies ?? {}));
        }
    }
}

function generationNames(output, id) {
    return readdirSync(join(output, id), { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
}

function assertNoTemporaryFiles(root) {
    assert.equal(readdirSync(root, { recursive: true }).some(name => name.endsWith(".tmp")), false);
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
    return hash.digest("hex");
}

function assertPackageLayout(directory, published = []) {
    // Require precisely the base artifacts, the selected files, and their parent directories.
    const expected = new Set(["index.json", "module.zip"]);
    for (const file of published) {
        const segments = file.slice(1).split("/");
        for (let count = 1; count <= segments.length; count++) expected.add(segments.slice(0, count).join("/"));
    }
    assert.deepEqual(readdirSync(directory, { recursive: true }).map(path => path.replaceAll("\\", "/")).sort(), [...expected].sort());
    for (const file of published) assert.ok(statSync(join(directory, file.slice(1))).isFile());
}

function assertPackage(path, id, version = "1.0.0") {
    const directory = dirname(path);
    assert.equal(basename(dirname(directory)), id);
    const published = readDescriptor(path);
    const archive = entries(join(directory, "module.zip"));
    const canonical = JSON.parse(archive.get("index.json").toString());
    const publishedOwner = published;
    const canonicalOwner = canonical;
    const files = [...(publishedOwner.package?.publish ?? []),
        ...Object.keys(publishedOwner.package?.bootstraps ?? {}).map(name => "/bootstrap." + name + ".zip")];
    assertPackageLayout(directory, files);
    assert.deepEqual(canonicalOwner.package, publishedOwner.package);
    for (const file of files) {
        assert.deepEqual(readFileSync(join(directory, file.slice(1))), archive.get(file.slice(1)), file);
    }
    const hash = contentHash(archive);
    assert.equal(publishedOwner.hash, hash);
    assert.equal(basename(directory), version + "." + hash);
    assert.equal(publishedOwner.assets, undefined);
    assert.equal(canonicalOwner.assets, undefined);
    assert.equal(canonicalOwner.hash, "");
    assert.equal(canonicalOwner.builtAt, undefined);
    assert.match(publishedOwner.builtAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    assert.deepEqual(canonicalOwner.files, publishedOwner.files);
    return { published, canonical, archive };
}

test("modules and the framework publish selected root and nested canonical files in the same generation", t => {
    const root = fixture(t), output = join(root, "repository"), source = join(root, "source");
    const demo = join(source, "demo"), xshell = join(source, "xshell");
    const page = "/pages/tutorial.js", authoredPage = "<template><p>Packed tutorial</p></template><script type=\"module\">export default {};</script>";
    const publication = {publish: ["/resource.txt", page, "/pages/data/index.json"]};
    module(demo, "demo", {}, {package: publication});
    mkdirSync(join(demo, "pages", "data"), {recursive: true});
    writeFileSync(join(demo, "pages", "tutorial.html"), authoredPage);
    writeFileSync(join(demo, "pages", "data", "index.json"), '{"count":2}');
    writeFileSync(join(demo, "archive-only.txt"), "ZIP only");
    const frameworkPublication = {publish: ["/bootstrap.js", "/workers/sw.js"]};
    mkdirSync(join(xshell, "workers"), {recursive: true});
    writeFileSync(join(xshell, "index.jsonc"), JSON.stringify({type: "module", id: "xshell", version: "1.0.0", package: frameworkPublication}));
    writeFileSync(join(xshell, "bootstrap.js"), "export const bootstrap = true;\n");
    writeFileSync(join(xshell, "workers", "sw.js"), "// worker\n");

    const [regular, framework] = successfulPack(source, output);
    const {published, archive} = assertPackage(regular, "demo");
    assert.deepEqual(published.package, publication);
    assert.deepEqual(assertPackage(framework, "xshell").published.package, frameworkPublication);
    assert.match(archive.get(page.slice(1)).toString(), /Packed tutorial/);
    assert.notEqual(archive.get(page.slice(1)).toString(), authoredPage);
    assert.equal(archive.has("pages/tutorial.html"), false);
    assert.equal(archive.get("archive-only.txt").toString(), "ZIP only");

    // Repack unchanged sources without replacing their external copies, then verify both retention modes.
    const copy = join(dirname(regular), page.slice(1));
    utimesSync(copy, new Date("2020-01-01T00:00:00Z"), new Date("2020-01-01T00:00:00Z"));
    const modified = statSync(copy).mtimeMs;
    assert.deepEqual(successfulPack(source, output), [regular, framework]);
    assert.equal(statSync(copy).mtimeMs, modified);
    writeFileSync(join(demo, "pages", "tutorial.html"), authoredPage.replace("Packed tutorial", "Updated tutorial"));
    const [updated] = successfulPack(demo, output, "--keep-generations");
    assert.notEqual(updated, regular);
    assertPackage(regular, "demo");
    assertPackage(updated, "demo");
    assertCatalog(output, ["demo", "xshell"]);
    module(demo, "demo", {}, {package: {publish: []}});
    const [empty] = successfulPack(demo, output);
    assert.notEqual(empty, updated);
    assert.equal(existsSync(dirname(regular)), false);
    assert.equal(existsSync(dirname(updated)), false);
    assert.deepEqual(assertPackage(empty, "demo").published.package, {publish: []});
    module(demo, "demo");
    const [absent] = successfulPack(demo, output);
    assert.notEqual(absent, empty);
    assert.equal(assertPackage(absent, "demo").published.package, undefined);
    module(demo, "demo", {}, {package: {}});
    assert.deepEqual(assertPackage(successfulPack(demo, output)[0], "demo").published.package, {});
});

test("Pack rejects invalid publication paths, declarations, and ownership", t => {
    const root = fixture(t), source = join(root, "demo"), output = join(root, "repository");
    mkdirSync(join(source, "nested"), {recursive: true});
    writeFileSync(join(source, "nested", "page.html"), "<template><p>Compiled</p></template>");
    for (const declaration of [
        null, [], "bad", {publish: null}, {publish: {}}, {integrity: "unsupported"},
        ...[
            [2], [""], ["/"], ["resource.txt"], ["/resource.txt", "/resource.txt"],
            ["/resource.txt", "/RESOURCE.txt"], ["/Nested/a.txt", "/nested/b.txt"], ["/a/b", "/a"],
            ["/missing.txt"], ["/nested"], ["/nested/"], ["/nested/page.html"], ["/RESOURCE.txt"],
            ["/*"], ["/**/foo"], ["/{one,two}.js"], ["/[ab].js"], ["C:/users/asset.txt"], ["/C:/users/asset.txt"],
            ["https://example.test/asset.txt"], ["//example.test/asset.txt"], ["url:asset.txt"], ["/foo?bar"], ["/foo#bar"],
            ["/foo\\bar"], ["/foo//bar"], ["/./foo"], ["/foo/../bar"], ["/foo "], ["/foo."], ["/AUX.txt"],
            ...["index.json", "index.jsonc", "module.zip", "manifest.json", "manifest.jsonc"].flatMap(name =>
                [[`/${name}`], [`/${name.toUpperCase()}`], [`/${name.toUpperCase()}/nested.txt`]])
        ].map(publish => ({publish}))
    ]) {
        module(source, "demo", {}, {package: declaration});
        assertPackFails(source, output, /package(?:\.publish)?/);
    }
    module(source, "demo", {another: {configUrl: "module:another:latest", package: {publish: []}}});
    assertPackFails(source, output, /cannot define top-level modules|cannot define framework-owned metadata/);
    module(source, "demo", {}, {}, {xshell: {package: {}}});
    assertPackFails(source, output, /cannot define top-level modules|cannot define framework-owned metadata/);
    const framework = join(root, "xshell");
    mkdirSync(framework);
    writeFileSync(join(framework, "index.jsonc"), JSON.stringify({type: "module", xshell: {version: "1.0.0"}, modules: {demo: {package: {}}}}));
    assertPackFails(framework, output, /cannot define top-level modules|cannot define framework-owned metadata/);
    assert.equal(existsSync(join(output, "index.json")), false);
});

test("Pack rejects redirected source and installed publication directories when links are available", t => {
    const root = fixture(t), source = join(root, "demo"), output = join(root, "repository");
    const external = join(root, "outside"), resource = join(source, "nested");
    const linkType = process.platform === "win32" ? "junction" : "dir";
    module(source, "demo", {}, {package: {publish: ["/nested/resource.txt"]}});
    mkdirSync(external);
    writeFileSync(join(external, "resource.txt"), "demo");
    try {
        symlinkSync(external, resource, linkType);
    } catch (error) {
        if (["EPERM", "EACCES", "ENOSYS"].includes(error.code)) return t.skip("Directory redirections are unavailable");
        throw error;
    }
    assertPackFails(source, output, /redirected path/);
    rmSync(resource);
    mkdirSync(resource);
    writeFileSync(join(resource, "resource.txt"), "demo");
    const [manifest] = successfulPack(source, output);
    const installed = join(dirname(manifest), "nested");
    rmSync(installed, {recursive: true});
    symlinkSync(external, installed, linkType);
    const catalog = readFileSync(join(output, "index.json"));
    assertPackFails(source, output, /unrecognized representation/);
    assert.deepEqual(readFileSync(join(output, "index.json")), catalog);
    assert.equal(readFileSync(join(external, "resource.txt"), "utf8"), "demo");
});

test("immutable generations reject missing, changed, and unexpected files before catalog replacement", t => {
    const root = fixture(t), source = join(root, "demo"), output = join(root, "repository");
    const other = join(root, "other");
    module(source, "demo", {}, {package: {publish: ["/nested/resource.txt"]}});
    module(other, "other");
    mkdirSync(join(source, "nested"));
    writeFileSync(join(source, "nested", "resource.txt"), "original");
    const [manifest] = successfulPack(source, output);
    const directory = dirname(manifest), published = join(directory, "nested", "resource.txt");
    const extra = join(directory, "nested", "extra.txt"), extraDirectory = join(directory, "extra");
    const catalog = readFileSync(join(output, "index.json"));
    for (const [damage, restore, expected] of [
        [() => rmSync(published), () => writeFileSync(published, "original"), /incomplete or unrecognized representation/],
        [() => writeFileSync(published, "modified"), () => writeFileSync(published, "original"), /does not match its canonical ZIP entry/],
        [() => writeFileSync(extra, "undeclared"), () => rmSync(extra), /incomplete or unrecognized representation/],
        [() => mkdirSync(extraDirectory), () => rmSync(extraDirectory, {recursive: true}), /incomplete or unrecognized representation/]
    ]) {
        damage();
        assertPackFails(source, output, expected);
        assertPackFails(other, output, expected);
        assert.deepEqual(readFileSync(join(output, "index.json")), catalog);
        assert.equal(existsSync(join(output, "other")), false);
        restore();
    }
    assert.deepEqual(successfulPack(source, output), [manifest]);
    successfulPack(other, output);
    assertCatalog(output, ["demo", "other"]);
});

test("framework and Cookbook inventories omit retired browser authentication and retain selected resources", t => {
    const root = fixture(t), output = join(root, "repository");
    const resources = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/", import.meta.url);
    const cases = [
        ["xshell", ["contracts/auth-fetch.json", "services/profiles/profiles.js"],
            /^(?:services\/(?:identities\/|vault\/|authenticated-fetch\.js$)|contracts\/(?:identities|vault|authenticated-fetch)\.json$|utils\/identity\.js$)/u],
        ["x", ["pages/preferences/profiles.js"], /^(?:pages\/preferences\/(?:identities|vault)[.-]|(?:utils\/(?:identity|vault)|providers\/identity-manual)\.js$)/u],
        ["x-demo", ["pages/90-advanced/11-accounts.js"], /^pages\/90-advanced\/10-vault\.js$/u],
        ["x-accounts", ["contracts/accounts.json", "services/accounts/worker.js", "services/auth-fetch.js", "pages/preferences/accounts-vault.js"]],
        ["x-vault", ["services/xvault.js", "providers/filter-filesystem-xvault.js"]]
    ];
    for (const [id, retained, retired] of cases) {
        const [path] = successfulPack(fileURLToPath(new URL(id + "/", resources)), output);
        const {published, archive} = assertPackage(path, id, "0.9.0");
        const inventory = published.files.map(file => file.path.slice(1));
        for (const file of retained) assert.ok(inventory.includes(file) && archive.has(file), id + "/" + file);
        if (retired) {
            assert.ok(inventory.every(file => !retired.test(file)), id);
            assert.ok([...archive.keys()].every(file => !retired.test(file)), id);
        }
    }
});

test("the optional OIDC package preserves its native callback and pinned local browser modules", t => {
    const root = fixture(t), output = join(root, "repository");
    const source = fileURLToPath(new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/x-accounts-login-oidc/", import.meta.url));
    const [path] = successfulPack(source, output);
    assertCatalog(output, ["x-accounts-login-oidc"]);
    const {published, archive} = assertPackage(path, "x-accounts-login-oidc", "0.9.0");
    assert.deepEqual(published.dependencies, {x:"module:x:latest", "x-accounts":"module:x-accounts:latest"});
    assert.equal(published.xshell, undefined);
    for (const file of ["pages/account-oidc.js", "providers/account-oidc.js", "providers/provisioning.js", "utils/oidc.js"]) {
        assert.ok(archive.has(file));
    }
    assert.match(archive.get("callback/return.htm").toString(), /script-src 'self'.*\n(?:.*\n)*.*src="\.\/return\.js"/u);
    assert.ok(archive.has("callback/return.js"));
    for (const [file, hash] of Object.entries({
        "oidc-client-ts/oidc-client-ts.js":"c291b5d41f5ec79bb2860c8235adeb6c9aa60a6f49e367b5ffa3bea3a840f302",
        "oidc-client-ts/LICENSE":"24ac7cd1e3c72b3f1c3b6d6d2d1c54ad6192facac96537fb004fcf3a995a319f",
        "oidc-client-ts/LICENSE.jwt-decode":"2144eb6894cb440fde6b2b3aaae3b617c8f1dc9bb19813079dcf62ec6c517042",
        "jose/jose.js":"d74fe64b362ded8880686d5ba244b01a5f43a655dea77185045f3dacbc0557ce",
        "jose/LICENSE.md":"8078b0829d6c3e9ecde2f003e1966e4cad3efc6e7a640efbab0313cc166b1af1"
    })) {
        assert.equal(createHash("sha256").update(archive.get("vendor/" + file)).digest("hex"), hash);
    }
});

test("the optional native Login package includes its Account Provider, Page, utilities and icon", t => {
    const root = fixture(t), output = join(root, "repository");
    const source = fileURLToPath(new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/x-accounts-login-native/", import.meta.url));
    const [path] = successfulPack(source, output);
    assertCatalog(output, ["x-accounts-login-native"]);
    const {published, archive} = assertPackage(path, "x-accounts-login-native", "0.9.0");
    assert.equal(published.icon, "x-accounts-login-native");
    assert.deepEqual(published.dependencies, {x:"module:x:latest", "x-accounts":"module:x-accounts:latest"});
    assert.equal(published.xshell?.services, undefined);
    assert.ok(!archive.has("services/login.js") && !archive.has("contracts/login.json"));
    // Pack precompiles Page templates. The provider, clients and icon keep their authored bytes.
    const page = archive.get("pages/login.js");
    assert.match(page.toString(), /templateRenderer:/u);
    const authored = ["providers/account-login.js", "utils/me-client.js", "utils/login-client.js", "icons/x-accounts-login-native.svg"];
    for (const resource of authored) {
        assert.ok(archive.get(resource).equals(readFileSync(join(source, resource))), resource);
    }
    for (const resource of [...authored, "pages/login.js"]) {
        assert.ok(published.files.some(file => file.path === "/" + resource), resource);
    }
});

test("the unified canonical descriptor changes legacy identities and produces full hashes", t => {
    const root = fixture(t);
    const source = join(root, "sources");
    const output = join(root, "repository");
    const baseline = [
        ["demo", { type: "module", id: "demo", version: "1.0.0" }, "unchanged module content", "30056e82d2ed1c4f"],
        ["xshell", { type: "module", id: "xshell", version: "1.0.0" }, "unchanged framework content", "89b18906079d0e20"]
    ];
    for (const [id, descriptor, content] of baseline) {
        const directory = join(source, id);
        mkdirSync(directory, { recursive: true });
        writeFileSync(join(directory, "index.json"), JSON.stringify(descriptor));
        writeFileSync(join(directory, "example.txt"), content);
    }

    // These prefixes were captured by packing the same sources before full hashes and artifact integrity.
    const paths = successfulPack(source, output);
    const original = readFileSync(join(output, "index.json"));
    for (const [index, [id, , , prefix]] of baseline.entries()) {
        const { published } = assertPackage(paths[index], id);
        const publishedOwner = published;
        assert.notEqual(publishedOwner.hash.slice(0, 16), prefix);
    }
    assert.deepEqual(successfulPack(source, output), paths);
    assert.deepEqual(readFileSync(join(output, "index.json")), original);
    assertCatalog(output, ["demo", "xshell"]);
});

test("a single module preserves requirements and configuration contributions without resolving them", t => {
    const root = fixture(t);
    const source = join(root, "sources", "app");
    const output = join(root, "repository");
    const dependencies = { child: "module:child:^1.0.0", xshell: "module:xshell:latest", unavailable: "module:unavailable:2.0.0" };
    const xshell = { services: { logger: { options: { provider: "indexeddb" } } } };
    const authored = module(source, "app", {}, {
        dependencies, builtAt: "2000-01-01T00:00:00Z", files: [{ path: "/stale.js" }]
    }, { xshell });
    module(join(root, "sources", "child"), "child");
    module(join(source, "nested"), "nested");

    const [path] = successfulPack(source, output);
    const { published, canonical, archive } = assertPackage(path, "app");

    assert.deepEqual(readdirSync(output).sort(), ["app", "index.json"]);
    assertCatalog(output, ["app"]);
    assert.equal(published.files.some(file => file.path === "/stale.js"), false);
    assert.notEqual(published.builtAt, "2000-01-01T00:00:00Z");
    for (const descriptor of [published, canonical]) {
        assert.deepEqual(descriptor.dependencies, dependencies);
        assert.equal(descriptor.modules, undefined);
        assert.deepEqual(descriptor.xshell, xshell);
        assert.equal(descriptor.app, undefined);
    }
    for (const name of ["index.html", "sw.js", "bootstrap.js", "index.jsonc"]) assert.equal(archive.has(name), false);
    assert.equal(readFileSync(join(source, "index.jsonc"), "utf8"), authored);
});

test("the repository packs only immediate sources and reports them in module id order", t => {
    const root = fixture(t);
    const source = join(root, "sources");
    const output = join(root, "repository");
    const framework = join(source, "xshell");
    const dependencies = { missing: "module:missing:latest" };
    mkdirSync(framework, { recursive: true });
    writeFileSync(join(framework, "index.json"), JSON.stringify({ type: "module", id: "xshell", version: "2.3.4", dependencies }));
    writeFileSync(join(framework, "xshell.js"), "export default {};");
    module(join(source, "z-first"), "first");
    module(join(source, "a-last"), "last");
    module(join(source, "container", "nested"), "nested");
    mkdirSync(join(source, "bootstrap"));
    writeFileSync(join(source, "bootstrap", "index.js"), "host startup");

    const paths = successfulPack(source, output);

    assert.deepEqual(readdirSync(output).sort(), ["first", "index.json", "last", "xshell"]);
    assertCatalog(output, ["first", "last", "xshell"]);
    assert.equal(paths.length, 3);
    assertPackage(paths[0], "first");
    assertPackage(paths[1], "last");
    const { published, archive } = assertPackage(paths[2], "xshell", "2.3.4");
    assert.deepEqual([...archive.keys()], ["index.json", "xshell.js"]);
    assert.deepEqual(published.dependencies, dependencies);
    assert.equal(published.assets, undefined);
    assert.equal(published.modules, undefined);
});

test("invalid or ambiguous repository manifests fail before publishing any package", t => {
    const root = fixture(t);
    const source = join(root, "sources");
    const output = join(root, "repository");
    const invalidDirectory = join(source, "z-invalid");
    const manifest = join(invalidDirectory, "index.jsonc");
    module(join(source, "first"), "first");
    mkdirSync(invalidDirectory);
    for (const [content, message] of [
        ["{", /contains invalid JSON/],
        ["[]", /must contain an object/],
        ['{"type":"repository","id":"invalid","version":"1.0.0"}', /root-level type 'module'/],
        ['{"type":"module","id":"invalid","version":"not-a-version"}', /valid semantic version/],
        ['{"type":"module","id":"invalid","version":"1.0.0","dependencies":{"x":false}}', /invalid dependency/],
        ['{"type":"module","modules":{"a":{"version":"1.0.0"},"b":{"version":"1.0.0"}}}', /cannot define top-level modules/]
    ]) {
        writeFileSync(manifest, content);
        assertPackFails(source, output, message);
        assert.equal(existsSync(output), false);
    }

    module(invalidDirectory, "invalid");
    writeFileSync(join(invalidDirectory, "index.json"), "{}");
    assertPackFails(source, output, /contains both index.json and index.jsonc/);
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
    writeFileSync(join(second, "index.json"), JSON.stringify({ type: "module", id: "app", dependencies, tags: ["sample"], label: "Application", version: "1.0.0" }, null, 2));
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
        const [path] = successfulPack(source, output, "--keep-generations");
        const { published, canonical } = assertPackage(path, "app");
        assertCatalog(output, ["app"]);
        for (const descriptor of [published, canonical]) {
            assert.deepEqual(Object.entries(descriptor.dependencies), dependencies);
        }
        return path;
    }

    const first = packDependencies(declared);
    const reversed = [...declared].reverse();
    const reordered = packDependencies(reversed);
    const updated = packDependencies([[reversed[0][0], "module:a-override:^2.0.0"], reversed[1]]);

    assert.equal(new Set([first, reordered, updated]).size, 3);
    assert.deepEqual(generationNames(output, "app"), [first, reordered, updated].map(path => basename(dirname(path))).sort());
    assert.equal(packDependencies(declared), first);

    const manifest = readDescriptor(first);
    manifest.dependencies = Object.fromEntries(reversed);
    pinManifest(output, "app", "1.0.0", first, JSON.stringify(manifest));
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
    writeFileSync(legacyRelease, '{"root":"legacy/index.json"}');
    const [app, child] = successfulPack(source, output);
    const originalApp = readFileSync(app);
    const originalChild = readFileSync(join(dirname(child), "module.zip"));

    writeFileSync(join(childSource, "resource.txt"), "new child asset");
    const [sameApp, newChild] = successfulPack(source, output, "--keep-generations");

    assert.equal(sameApp, app);
    assert.deepEqual(readFileSync(app), originalApp);
    assert.notEqual(newChild, child);
    assert.deepEqual(readFileSync(join(dirname(child), "module.zip")), originalChild);
    assert.equal(assertPackage(newChild, "child").archive.get("resource.txt").toString(), "new child asset");
    assert.equal(existsSync(unrelated), true);
    assert.equal(readFileSync(legacyRelease, "utf8"), '{"root":"legacy/index.json"}');
    assert.deepEqual(readdirSync(output).sort(), ["app", "child", "index.json", "release.json", "unrelated"]);
    assertCatalog(output, ["app", "child", "unrelated"]);
    // Change the consumer and reuse the current dependency in one default-retention publication.
    writeFileSync(join(source, "app", "resource.txt"), "new app asset");
    const [newApp, sameChild] = successfulPack(source, output);
    assert.notEqual(newApp, app);
    assert.equal(sameChild, newChild);
    assert.deepEqual(generationNames(output, "app"), [basename(dirname(newApp))]);
    assert.deepEqual(generationNames(output, "child"), [basename(dirname(newChild))]);
    assert.equal(existsSync(unrelated), true);
    assertCatalog(output, ["app", "child", "unrelated"]);
});

test("immutable validation rejects unexpected files, changed metadata and damaged ZIPs", t => {
    const root = fixture(t);
    const source = join(root, "sources");
    const childSource = join(source, "z-existing");
    const output = join(root, "repository");
    module(childSource, "z-existing");
    const [path] = successfulPack(childSource, output);
    const original = readFileSync(path);
    const catalogPath = join(output, "index.json");
    const originalCatalog = readFileSync(catalogPath);
    const archivePath = join(dirname(path), "module.zip");
    const archive = readFileSync(archivePath);
    const extraFile = join(dirname(path), "index.html");
    module(join(source, "a-new"), "a-new");

    writeFileSync(extraFile, "unexpected startup");
    assertPackFails(source, output, /unrecognized representation/);
    rmSync(extraFile);

    writeFileSync(path, "{");
    assertPackFails(source, output, /module index integrity or size does not match the repository index/);
    assert.deepEqual(readFileSync(catalogPath), originalCatalog);
    pinManifest(output, "z-existing", "1.0.0", path, "{");
    assertPackFails(source, output, /invalid published module index/);
    writeFileSync(path, original);
    const published = readDescriptor(path);
    published.builtAt = "not-utc";
    pinManifest(output, "z-existing", "1.0.0", path, JSON.stringify(published));
    assertPackFails(source, output, /invalid builtAt timestamp/);

    published.builtAt = JSON.parse(original).builtAt;
    for (const [key, value] of [["url", "url:./module.zip"], ["integrity", sri(archive)], ["hash", "a".repeat(64)]]) {
        writeFileSync(catalogPath, originalCatalog);
        published.assets = { [key]: value };
        const bytes = JSON.stringify(published);
        pinManifest(output, "z-existing", "1.0.0", path, bytes);
        assertPackFails(source, output, /cannot define assets/);
        assert.equal(readFileSync(path, "utf8"), bytes);
        writeFileSync(catalogPath, '{"type":"repository","modules":{}}');
        assertPackFails(source, output, /cannot define assets/);
        assert.equal(readFileSync(path, "utf8"), bytes);
    }
    writeFileSync(path, original);
    writeFileSync(catalogPath, originalCatalog);
    writeFileSync(archivePath, archive.subarray(0, archive.length - 1));
    assertPackFails(source, output, /ZIP integrity or size does not match the repository index/);
    const badZip = readFileSync(archivePath);
    pinManifest(output, "z-existing", "1.0.0", path, original, badZip);
    assertPackFails(source, output, /damaged archive/);
    assert.deepEqual(readdirSync(output).sort(), ["index.json", "z-existing"]);
});

test("immutable packages without builtAt are reused without rewriting their descriptor", t => {
    const root = fixture(t);
    const source = join(root, "app");
    const output = join(root, "repository");
    module(source, "app");
    const [path] = successfulPack(source, output);
    const descriptor = readDescriptor(path);
    delete descriptor.builtAt;
    const legacyDescriptor = JSON.stringify(descriptor);
    pinManifest(output, "app", "1.0.0", path, legacyDescriptor);

    assert.deepEqual(successfulPack(source, output), [path]);
    assert.equal(readFileSync(path, "utf8"), legacyDescriptor);
});

for (const indexed of [true, false]) {
    test(`reuses the bytes of an ${indexed ? "indexed" : "unindexed"} generation with alternate ZIP metadata`, t => {
        const root = fixture(t);
        const source = join(root, "app");
        const output = join(root, "repository");
        module(source, "app");
        const [manifestPath] = successfulPack(source, output);
        const zipPath = join(dirname(manifestPath), "module.zip");
        const zip = readFileSync(zipPath);
        const stagedZipIntegrity = sri(zip);
        const canonicalHash = contentHash(entries(zipPath));

        // Change the DOS timestamp in the first local and central header without changing any entry bytes.
        const firstCentral = zip.readUInt32LE(zip.length - 22 + 16);
        const newTime = zip.readUInt16LE(10) ^ 1;
        zip.writeUInt16LE(newTime, 10);
        zip.writeUInt16LE(newTime, firstCentral + 12);
        writeFileSync(zipPath, zip);
        assert.equal(contentHash(entries(zipPath)), canonicalHash);
        assert.notEqual(sri(zip), stagedZipIntegrity);

        const manifest = readDescriptor(manifestPath);
        manifest.builtAt = "2001-02-03T00:00:00Z";
        const publishedBytes = JSON.stringify(manifest) + "\n";
        pinManifest(output, "app", "1.0.0", manifestPath, publishedBytes, zip);
        if (!indexed) writeFileSync(join(output, "index.json"), '{"type":"repository","modules":{}}');

        assert.deepEqual(successfulPack(source, output), [manifestPath]);
        assert.equal(readFileSync(manifestPath, "utf8"), publishedBytes);
        assert.deepEqual(readFileSync(zipPath), zip);
        const selection = readDescriptor(join(output, "index.json")).modules.app.versions[0];
        assert.deepEqual(physicalFile(selection, "/index.json"), fileMetadata("/index.json", publishedBytes));
        assert.deepEqual(physicalFile(selection, "/module.zip"), fileMetadata("/module.zip", zip));
        assert.equal(selection.version, "1.0.0." + canonicalHash);
    });
}

test("pack enforces descriptor ownership and rejects an immutable package used as source", t => {
    const root = fixture(t);
    const source = join(root, "app");
    const output = join(root, "repository");
    for (const [override, message] of [
        [{ assets: { url: "url:./override/" } }, /cannot define top-level modules/],
        [{ assetsUrl: "url:./override/" }, /cannot define top-level modules/],
        [{ files: [] }, /cannot define top-level modules/]
    ]) {
        module(source, "app", { child: { configUrl: "url:../child/index.jsonc", ...override } });
        assertPackFails(source, output, message);
    }
    module(source, "app", {}, {}, { xshell: { files: [] } });
    assertPackFails(source, output, /cannot define framework-owned metadata/);
    module(source, "app", {}, {}, { app: { label: "obsolete" } });
    assertPackFails(source, output, /cannot define top-level modules or app/);
    assert.equal(existsSync(output), false);
    module(source, "app");
    const [path] = successfulPack(source, output);
    assertPackFails(dirname(path), join(root, "second-repository"), /cannot be used as module source/);
});

test("packing additional versions and reselecting a historical generation preserves the other selections", t => {
    const root = fixture(t);
    const source = join(root, "app");
    const output = join(root, "repository");
    module(source, "app");
    const [original] = successfulPack(source, output);
    const originalManifest = readFileSync(original);
    const originalZip = readFileSync(join(dirname(original), "module.zip"));
    writeFileSync(join(source, "resource.txt"), "changed");
    const [changed] = successfulPack(source, output, "--keep-generations");
    assert.notEqual(changed, original);
    const indexPath = join(output, "index.json");
    assert.deepEqual(readDescriptor(indexPath).modules.app.versions.map(entry => entry.version), [original, changed].map(path => basename(dirname(path))));

    module(source, "app", {}, { version: "2.0.0" });
    const [newer] = successfulPack(source, output);
    module(source, "app", {}, { version: "0.9.0" });
    const [older] = successfulPack(source, output);
    module(source, "app");
    assert.deepEqual(successfulPack(source, output, "--keep-generations"), [original]);

    const history = readDescriptor(indexPath).modules.app.versions;
    assert.deepEqual(history.map(entry => entry.version), [changed, newer, older, original].map(path => basename(dirname(path))));
    assert.equal(selectedEntry(history, "1.0.0").version, basename(dirname(original)));
    assert.equal(generationNames(output, "app").length, 4);
    assert.deepEqual(readFileSync(original), originalManifest);
    assert.deepEqual(readFileSync(join(dirname(original), "module.zip")), originalZip);
    assertCatalog(output, ["app"]);
});

test("repacking identical content leaves the manifest, archive, catalog and stable lock untouched", t => {
    const root = fixture(t);
    const source = join(root, "app");
    const output = join(root, "repository");
    module(source, "app");
    const [manifest] = successfulPack(source, output);
    const lock = join(root, ".repository.pack.lock");
    writeFileSync(lock, "stable lock");
    const paths = [manifest, join(dirname(manifest), "module.zip"), join(output, "index.json"), lock];
    const stamp = new Date("2001-02-03T04:05:06Z");
    for (const path of paths) utimesSync(path, stamp, stamp);
    const snapshot = paths.map(path => [readFileSync(path), statSync(path).mtimeMs]);
    // Simulate unindexed artifacts left by a previous publication.
    const stale = join(output, "app", "1.0.0." + "0".repeat(64));
    mkdirSync(stale);

    assert.deepEqual(successfulPack(source, output), [manifest]);
    assert.equal(existsSync(stale), false);
    assert.deepEqual(successfulPack(source, output), [manifest]);

    assert.deepEqual(paths.map(path => [readFileSync(path), statSync(path).mtimeMs]), snapshot);
    assert.deepEqual(generationNames(output, "app"), [basename(dirname(manifest))]);
    assertCatalog(output, ["app"]);
    assertNoTemporaryFiles(root);
});

test("pack rejects incompatible legacy catalogs and preserves their selections and packages", t => {
    const root = fixture(t);
    const output = join(root, "repository");
    const existingSource = join(root, "existing");
    const incoming = join(root, "incoming");
    module(existingSource, "existing");
    module(incoming, "incoming");
    const [existing] = successfulPack(existingSource, output);
    const catalogPath = join(output, "index.json");
    const legacyPath = join(output, "existing", "index.json");
    const { versions } = readDescriptor(catalogPath).modules.existing;
    const generation = { ...versions[0], url: versions[0].version + "/index.json" };
    const legacyIndex = JSON.stringify({ module: "existing", versions: { "1.0.0": generation } });
    const legacyCatalog = JSON.stringify({ type: "repository", modules: { existing: { url: "existing/index.json" } } });
    writeFileSync(legacyPath, legacyIndex);
    writeFileSync(catalogPath, legacyCatalog);

    assertPackFails(incoming, output, /Incompatible legacy repository index.*Regenerate.*new destination/);
    assert.equal(readFileSync(catalogPath, "utf8"), legacyCatalog);
    rmSync(catalogPath);
    assertPackFails(incoming, output, /Incompatible legacy repository index/);
    assert.equal(existsSync(catalogPath), false);
    assert.equal(readFileSync(legacyPath, "utf8"), legacyIndex);
    assert.equal(existsSync(existing), true);
    assert.equal(existsSync(join(output, "incoming")), false);
});

test("pack rejects truncated generation catalogs without changing legacy files or metadata", t => {
    const root = fixture(t);
    const source = join(root, "source");
    const output = join(root, "repository");
    module(join(source, "demo"), "demo");
    writeFileSync(join(source, "index.json"), JSON.stringify({ type: "repository", label: "Existing repository", tags: ["demo"] }));
    const [current] = successfulPack(source, output);
    const catalogPath = join(output, "index.json");
    const catalog = readDescriptor(catalogPath);
    const entry = catalog.modules.demo.versions[0];
    const oldHash = entry.version.slice("1.0.0.".length, "1.0.0.".length + 16);
    const legacy = join(output, "demo", "1.0.0." + oldHash);
    mkdirSync(legacy);
    const legacyManifest = readDescriptor(current);
    legacyManifest.hash = oldHash;
    const manifestBytes = Buffer.from(JSON.stringify(legacyManifest));
    const zipBytes = readFileSync(join(dirname(current), "module.zip"));
    writeFileSync(join(legacy, "index.json"), manifestBytes);
    writeFileSync(join(legacy, "module.zip"), zipBytes);
    catalog.modules.demo.versions[0] = {
        ...entry, version: "1.0.0." + oldHash, files: entry.files.map(file => file.path === "/index.json" ? fileMetadata(file.path, manifestBytes) : file)
    };
    const legacyCatalog = Buffer.from(JSON.stringify(catalog));
    writeFileSync(catalogPath, legacyCatalog);

    const incoming = join(root, "incoming");
    module(incoming, "incoming");
    assertPackFails(incoming, output, /legacy 16-character generation hash.*Regenerate.*new destination/);
    assert.deepEqual(readFileSync(catalogPath), legacyCatalog);
    assert.deepEqual(readFileSync(join(legacy, "index.json")), manifestBytes);
    assert.deepEqual(readFileSync(join(legacy, "module.zip")), zipBytes);
    assert.equal(existsSync(join(output, "incoming")), false);
    assertNoTemporaryFiles(root);
});

test("Pack rejects incomplete or inconsistent published metadata before installing another module", t => {
    const root = fixture(t), output = join(root, "repository"), existing = join(root, "existing");
    module(existing, "existing", {}, { package: { publish: ["/resource.txt"] } });
    const [manifestPath] = successfulPack(existing, output);
    const originalManifest = readFileSync(manifestPath);
    const catalogPath = join(output, "index.json");
    const catalog = readDescriptor(catalogPath);
    const entry = catalog.modules.existing.versions[0];
    const incoming = join(root, "incoming");
    module(incoming, "incoming");
    for (const files of [
        entry.files.filter(file => file.path !== "/resource.txt"),
        entry.files.map(file => file.path === "/resource.txt" ? fileMetadata(file.path, "different bytes") : file),
        entry.files.map(file => file.path === "/resource.txt" ? { ...file, size: file.size + 1 } : file),
        [...entry.files, fileMetadata("/unexpected.js", "unexpected bytes")]
    ]) {
        entry.files = files;
        const catalogBytes = JSON.stringify(catalog);
        writeFileSync(catalogPath, catalogBytes);
        assertPackFails(incoming, output, /Published artifact.*(?:repository index|canonical inventory metadata)/);
        assert.equal(existsSync(join(output, "incoming")), false);
        assert.equal(readFileSync(catalogPath, "utf8"), catalogBytes);
        assert.deepEqual(readFileSync(manifestPath), originalManifest);
    }
});

test("Pack validates the catalog ZIP and installed bytes for a generation with no declared publications", t => {
    const root = fixture(t), output = join(root, "repository"), existing = join(root, "existing");
    module(existing, "existing");
    const [manifestPath] = successfulPack(existing, output);
    const archivePath = join(dirname(manifestPath), "module.zip");
    const catalogPath = join(output, "index.json");
    const original = readFileSync(catalogPath);
    const catalog = JSON.parse(original);
    const entry = catalog.modules.existing.versions[0];
    const files = entry.files;
    const incoming = join(root, "incoming");
    module(incoming, "incoming");

    for (const [inventory, expected] of [
        [files.filter(file => file.path !== "/module.zip"), /must list \/module.zip/],
        [files.map(file => file.path === "/module.zip" ? { ...file, hash: "bad" } : file), /invalid published file metadata/],
        [files.map(file => file.path === "/module.zip" ? { ...file, hash: "a".repeat(64) } : file), /ZIP integrity or size does not match the repository index/],
        [files.map(file => file.path === "/module.zip" ? { ...file, size: file.size + 1 } : file), /ZIP integrity or size does not match/]
    ]) {
        entry.files = inventory;
        const modified = JSON.stringify(catalog);
        writeFileSync(catalogPath, modified);
        assertPackFails(incoming, output, expected);
        assert.equal(readFileSync(catalogPath, "utf8"), modified);
        assert.equal(existsSync(join(output, "incoming")), false);
    }

    writeFileSync(catalogPath, original);
    writeFileSync(archivePath, Buffer.concat([readFileSync(archivePath), Buffer.from("modified")]));
    assertPackFails(incoming, output, /ZIP integrity or size does not match the repository index/);
    assert.deepEqual(readFileSync(catalogPath), original);
    assert.equal(existsSync(join(output, "incoming")), false);
});

test("invalid existing selections and filesystem conflicts are rejected before anything is installed", t => {
    const root = fixture(t);
    const output = join(root, "repository");
    const source = join(root, "existing");
    const incoming = join(root, "incoming");
    module(source, "existing");
    module(incoming, "incoming");
    const [existing] = successfulPack(source, output);
    const catalogPath = join(output, "index.json");
    const catalogBytes = readFileSync(catalogPath);
    const catalog = JSON.parse(catalogBytes);
    const entry = catalog.modules.existing.versions[0];

    for (const [value, message] of [
        ["{", /contains invalid JSON/],
        [JSON.stringify({ ...catalog, modules: { existing: { versions: [{ ...entry, files: [] }] } } }),
            /must list \/index.json/],
        [JSON.stringify({ ...catalog, modules: { existing: { versions: [{ ...entry, version: "bad." + "a".repeat(64) }] } } }), /valid semantic version/],
        [catalogBytes.toString().replace(entry.version, "1.0.0.invalid"), /lowercase hexadecimal hash/],
        [catalogBytes.toString().replace(entry.version, "../" + entry.version), /valid semantic version/]
    ]) {
        writeFileSync(catalogPath, value);
        assertPackFails(incoming, output, message);
        assert.equal(readFileSync(catalogPath, "utf8"), value);
        assert.equal(existsSync(join(output, "incoming")), false);
        assert.deepEqual(physicalFile(entry, "/index.json"), fileMetadata("/index.json", readFileSync(existing)));
    }
    writeFileSync(catalogPath, catalogBytes);

    const zip = join(dirname(existing), "module.zip");
    const archive = readFileSync(zip);
    rmSync(zip);
    assertPackFails(incoming, output, /incomplete or unrecognized representation/);
    writeFileSync(zip, archive);

    const manifestBytes = readFileSync(existing);
    const altered = JSON.parse(manifestBytes);
    altered.hash = "a".repeat(64);
    const alteredBytes = JSON.stringify(altered);
    writeFileSync(existing, alteredBytes);
    assertPackFails(incoming, output, /module index integrity or size does not match the repository index/);
    assert.deepEqual(readFileSync(catalogPath), catalogBytes);
    pinManifest(output, "existing", "1.0.0", existing, alteredBytes);
    assertPackFails(incoming, output, /metadata does not match the repository index/);
    writeFileSync(existing, manifestBytes);
    writeFileSync(catalogPath, catalogBytes);

    writeFileSync(join(output, "incoming"), "path conflict");
    assertPackFails(incoming, output, /occupied by a conflicting entry/);
    rmSync(join(output, "incoming"));

    rmSync(catalogPath);
    mkdirSync(catalogPath);
    assertPackFails(incoming, output, /directory occupies its path/);
    assert.equal(existsSync(join(output, "incoming")), false);
    rmSync(catalogPath, { recursive: true });
    writeFileSync(catalogPath, catalogBytes);
    successfulPack(incoming, output);
    assertCatalog(output, ["existing", "incoming"]);
    assertNoTemporaryFiles(root);
});

for (const [description, secondId, secondVersion] of [
    ["identical packages", "app", "1.0.0"],
    ["different modules", "other", "1.0.0"],
    ["different versions of one module", "app", "2.0.0"]
]) {
    test("concurrent publication preserves successful updates for " + description, async t => {
        const root = fixture(t);
        const output = join(root, "repository");
        const inputs = [
            { source: join(root, "first"), id: "app", version: "1.0.0" },
            { source: join(root, "second"), id: secondId, version: secondVersion }
        ];
        for (const { source, id, version } of inputs) module(source, id, {}, { version });
        const run = ({ source }) => new Promise((resolve, reject) => {
            const child = spawn("dotnet", [assemblyPath, "pack", source, output]);
            let stderr = "";
            child.stderr.on("data", chunk => { stderr += chunk; });
            child.on("error", reject);
            child.on("close", status => resolve({ status, stderr }));
        });

        const results = await Promise.all(inputs.map(run));

        assert.equal(results.some(result => result.status === 0), true, JSON.stringify(results));
        const successful = inputs.filter((_, index) => results[index].status === 0);
        assertCatalog(output, [...new Set(successful.map(input => input.id))]);
        for (const { id, version } of successful) assert.ok(selectedEntry(readDescriptor(join(output, "index.json")).modules[id].versions, version));
        for (const [index, result] of results.entries()) {
            if (result.status !== 0) {
                assert.match(result.stderr, /publication lock/);
                successfulPack(inputs[index].source, output);
            }
        }
        const ids = [...new Set(inputs.map(input => input.id))];
        assertCatalog(output, ids);
        for (const id of ids) {
            const versions = [...new Set(inputs.filter(input => input.id === id).map(input => input.version))].sort();
            assert.deepEqual(readDescriptor(join(output, "index.json")).modules[id].versions.map(entry => semanticVersion(entry.version)).sort(), versions);
            assert.equal(generationNames(output, id).length, versions.length);
        }
        assertNoTemporaryFiles(root);
    });
}

test("Pack reserves retired root descriptors and publishes nested descriptor-named resources", t => {
    const root = fixture(t), source = join(root, "demo"), output = join(root, "repository");
    for (const name of ["manifest.json", "manifest.jsonc"]) {
        module(source, "demo", {}, { package: { publish: ["/" + name] } });
        writeFileSync(join(source, name), "actual bytes at a reserved root path");
        assertPackFails(source, output, /package.publish contains an invalid/);
        assert.equal(existsSync(join(output, "index.json")), false);
    }

    const names = ["index.json", "index.jsonc", "manifest.json", "manifest.jsonc"];
    const publish = names.map(name => "/data/" + name);
    module(source, "demo", {}, { package: { publish } });
    mkdirSync(join(source, "data"));
    for (const name of names) writeFileSync(join(source, "data", name), "{}");
    const [index] = successfulPack(source, output);
    assertCatalog(output, ["demo"]);
    assert.deepEqual(successfulPack(source, output), [index]);
    const { archive } = assertPackage(index, "demo");
    for (const path of publish) assert.deepEqual(archive.get(path.slice(1)), readFileSync(join(dirname(index), path.slice(1))));
});
