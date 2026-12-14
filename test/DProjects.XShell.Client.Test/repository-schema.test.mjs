import assert from "node:assert/strict";
import test from "node:test";

import ContractSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/contract.schema.json" with { type: "json" };
import RepositorySchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/repository.schema.json" with { type: "json" };
import { Validator } from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/vendor/json-schema/4.1.1/json-schema.js";
import dependencyRequirements from "./fixtures/dependency-requirements.json" with { type: "json" };

const repositoryValidator = new Validator(RepositorySchema, "2020-12");
repositoryValidator.addSchema(ContractSchema, ContractSchema.$id);

const developmentFile = path => ({ path, size: null, hash: null });
const productionFile = path => ({ path, size: 13, hash: "a".repeat(64) });
const manifest = { baseUrl: "x/0.9.0.dev/", dependencies: {}, files: [developmentFile("/index.json")] };
const production = { ...manifest, baseUrl: `x/0.9.0.${"a".repeat(64)}/`,
    files: [productionFile("/index.json"), productionFile("/module.zip"), productionFile("/scripts/start here.js")] };
const catalog = (entry = manifest, version = "0.9.0") => ({ type: "repository", modules: { x: { versions: { [version]: entry } } } });

test("repository schema accepts minimal catalogs, complete metadata and empty catalogs", () => {
    // Validate catalog forms shared by Development and Production.
    for (const index of [
        catalog(),
        { type: "repository", modules: {} },
        { type: "repository", id: "", label: "", description: "", author: "", website: "", icon: "", tags: [], modules: {} },
        {
            type: "repository", id: "official", label: "XShell Official", description: "Official XShell modules",
            author: "XShell Team", website: "https://example.test", icon: "x-module", tags: ["framework", "file-management"],
            modules: { xshell: { versions: { "0.9.0": { ...manifest, baseUrl: "xshell/0.9.0.dev/" } } },
                "x-tools": { versions: { "1.0.0": { ...production, baseUrl: `https://packages.example.test/x-tools/1.0.0.${"a".repeat(64)}/` } } } }
        }
    ]) {
        const result = repositoryValidator.validate(index);
        assert.equal(result.valid, true, JSON.stringify(result.errors));
    }
});

test("repository schema rejects malformed catalogs, legacy entries and tags", () => {
    // Check both fixed fields and Module IDs in the catalog map.
    for (const index of [
        {}, { modules: {} }, { type: "repository", modules: [] }, { type: "repository", modules: {}, id: 1 }, { type: "repository", modules: {}, extra: true },
        ...[null, 1, "Repository", "application", "framework"].map(type => ({ type, modules: {} })),
        { type: "repository", modules: { X: { versions: {} } } }, { type: "repository", modules: { x: "x/index.json" } },
        { type: "repository", modules: { x: {} } }, { type: "repository", modules: { x: { url: "x/index.json" } } },
        { type: "repository", modules: { x: { versions: [] } } }, { type: "repository", modules: { x: { versions: {}, latest: "0.9.0" } } },
        ...["ui", [1], ["UI"], ["file management"], ["ui", "ui"]].map(tags => ({ type: "repository", modules: {}, tags }))
    ]) {
        assert.equal(repositoryValidator.validate(index).valid, false, JSON.stringify(index));
    }
});

test("repository schema accepts Development and Production generations and full semantic versions", () => {
    // Accept full published SemVer keys while retaining requirements for later resolution.
    for (const index of [
        catalog(),
        catalog({ ...manifest, dependencies: { xshell: "module:xshell:latest" } }),
        catalog({ ...production, baseUrl: `https://packages.example.test/x/0.9.0.${"a".repeat(64)}/` }),
        catalog({
            ...production,
            dependencies: { xshell: "module:xshell:1.0.0", "x-tools": "module:x-tools:^1.0.0", "x-data": "module:x-data:~1.0.0" }
        }),
        { type: "repository", modules: { x: { versions: { "1.0.0-rc.1": manifest, "1.0.0+build.001": manifest, "1.0.0-01a.0+build": manifest } } } }
    ]) {
        const result = repositoryValidator.validate(index);
        assert.equal(result.valid, true, JSON.stringify(result.errors));
    }
});

test("repository schema checks dependency syntax for Development and Production", () => {
    // ID equality is checked by repository producers and Bootstrap.
    for (const generation of [manifest, production]) {
        for (const [id, reference, outcome] of dependencyRequirements) {
            const dependencies = { [id]: reference };
            const valid = outcome === "valid" || outcome === "mismatchedId";
            assert.equal(repositoryValidator.validate(catalog({ ...generation, dependencies })).valid, valid, JSON.stringify(dependencies));
        }
    }
});

test("repository schema requires the generated files and Production size and SHA-256 metadata", () => {
    const indexWithFile = file => catalog({ ...production, files: [...production.files.slice(0, 2), file] });
    for (const index of [
        catalog({ ...production, files: [] }),
        catalog({ ...production, files: production.files.slice(0, 1) }),
        catalog({ ...manifest, files: [...manifest.files, developmentFile("/module.zip")] }),
        catalog({ ...manifest, files: [productionFile("/index.json")] }),
        indexWithFile(developmentFile("/start.js")),
        ...[null, -1, 0.5, 9007199254740992, "12"].map(size =>
            indexWithFile({ ...productionFile("/start.js"), size })),
        ...[null, "", "a".repeat(63), "A".repeat(64), "a".repeat(64) + "\n"].map(hash =>
            indexWithFile({ ...productionFile("/start.js"), hash })),
        indexWithFile({ path: "/start.js", hash: "a".repeat(64) }),
        indexWithFile({ ...productionFile("/start.js"), resource: {} }),
        catalog({ ...manifest, published: { "/index.json": null } })
    ]) {
        assert.equal(repositoryValidator.validate(index).valid, false, JSON.stringify(index));
    }
});

test("repository schema rejects malformed identities, versions and entries", () => {
    // Check the version keys and each required entry field.
    for (const index of [
        ...["v1.0.0", "1.0", "01.0.0", "1.0.0-01", "1.0.0-rc..1", "1.0.0+build..1", "1.0.0+"].map(version => catalog(manifest, version)),
        catalog(null), catalog({}), catalog({ ...manifest, baseUrl: 1 }), catalog({ ...manifest, baseUrl: "" }), catalog({ ...manifest, baseUrl: "bad url" }),
        catalog({ url: "x/index.json", hash: "dev", dependencies: {} }), catalog({ baseUrl: manifest.baseUrl, dependencies: {} }),
        catalog({ ...manifest, baseUrl: "x/0.9.0.dev/?bad" }), catalog({ ...manifest, baseUrl: "x/0.9.0.dev" }), catalog({ ...manifest, dependencies: [] }),
        ...["a".repeat(16), "a".repeat(63), "a".repeat(65), "A".repeat(64), "g".repeat(64)].map(hash => catalog({ ...production, baseUrl: `x/0.9.0.${hash}/` })),
        catalog({ ...manifest, dependencies: { "X-tools": "module:x-tools:latest" } }),
        ...[null, "latest", "module:X:latest", "module:x:", "module:x:  "].map(reference =>
            catalog({ ...manifest, dependencies: { x: reference } })),
        ...["/module.zip", "/../file", "//assets/file", "/%2e/code.js", "/x//y", "/x#y"].map(path =>
            catalog({ ...manifest, files: [...manifest.files, developmentFile(path)] })),
        catalog({ ...manifest, latest: true })
    ]) {
        assert.equal(repositoryValidator.validate(index).valid, false, JSON.stringify(index));
    }
});

test("the schema reserves descriptor names only at the artifact root", () => {
    const names = ["index.json", "index.jsonc", "manifest.json", "manifest.jsonc"];
    assert.equal(repositoryValidator.validate(catalog({ ...manifest, files: [...manifest.files, ...names.map(name =>
        developmentFile("/data/" + name))] })).valid, true);
    for (const name of [...names, "module.zip"]) {
        for (const path of [`/${name.toUpperCase()}`, `/${name}/child.js`]) {
            assert.equal(repositoryValidator.validate(catalog({ ...manifest, files: [...manifest.files, developmentFile(path)] })).valid, false, path);
        }
    }
    for (const name of names.slice(1)) {
        assert.equal(repositoryValidator.validate(catalog({ ...manifest, files: [...manifest.files, developmentFile("/" + name)] })).valid, false, name);
    }
});

test("the schema reserves canonical Bootstrap archive paths for Production", () => {
    // Nested files with matching names remain ordinary resources.
    for (const [generation, path, accepted] of [
        [production, "/bootstrap.default.zip", true],
        [production, "/Bootstrap.Default.ZIP", false],
        [production, "/bootstrap.default.zip/file.js", false],
        [manifest, "/bootstrap.default.zip", false],
        [manifest, "/data/bootstrap.default.zip", true]
    ]) {
        const file = (generation === manifest ? developmentFile : productionFile)(path);
        assert.equal(repositoryValidator.validate(catalog({ ...generation, files: [...generation.files, file] })).valid, accepted, path);
    }
});
