import assert from "node:assert/strict";
import test from "node:test";

import ContractSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/contract.schema.json" with { type: "json" };
import RepositorySchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/repository.schema.json" with { type: "json" };
import { Validator } from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/vendor/json-schema/4.1.1/json-schema.js";

const repositoryValidator = new Validator(RepositorySchema, "2020-12");
repositoryValidator.addSchema(ContractSchema, ContractSchema.$id);

const manifest = { baseUrl: "x/0.9.0.dev/", dependencies: {}, published: { "/manifest.json": null } };
const integrity = "sha256-" + "A".repeat(43) + "=";
const production = { ...manifest, baseUrl: `x/0.9.0.${"a".repeat(64)}/`, published: { "/manifest.json": integrity, "/module.zip": integrity, "/scripts/start here.js": integrity } };
const catalog = (entry = manifest, version = "0.9.0") => ({ modules: { x: { versions: { [version]: entry } } } });

test("repository schema accepts minimal catalogs, complete metadata and empty catalogs", () => {
    // Validate catalog forms shared by Development and Production.
    for (const index of [
        catalog(),
        { modules: {} },
        { id: "", label: "", description: "", author: "", website: "", icon: "", tags: [], modules: {} },
        {
            id: "official", label: "XShell Official", description: "Official XShell modules",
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
        {}, { modules: [] }, { modules: {}, id: 1 }, { modules: {}, extra: true },
        { modules: { X: { versions: {} } } }, { modules: { x: "x/index.json" } },
        { modules: { x: {} } }, { modules: { x: { url: "x/index.json" } } },
        { modules: { x: { versions: [] } } }, { modules: { x: { versions: {}, latest: "0.9.0" } } },
        ...["ui", [1], ["UI"], ["file management"], ["ui", "ui"]].map(tags => ({ modules: {}, tags }))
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
        catalog({ ...manifest, dependencies: { xshell: "module:xshell:*", "x-tools": "module:x-tools:^1" } }),
        { modules: { x: { versions: { "1.0.0-rc.1": manifest, "1.0.0+build.001": manifest, "1.0.0-01a.0+build": manifest } } } }
    ]) {
        const result = repositoryValidator.validate(index);
        assert.equal(result.valid, true, JSON.stringify(result.errors));
    }
});

test("repository schema requires canonical SHA-256 only on production versions", () => {
    const missingIntegrity = { ...production, published: {} };
    for (const entry of [
        missingIntegrity, { ...production, published: { "/manifest.json": integrity } }, { ...manifest, published: { "/manifest.json": integrity } },
        { ...manifest, published: { "/manifest.json": null, "/code.js": integrity } },
        { ...production, published: { ...production.published, "/code.js": null } },
        { ...production, published: { ...production.published, "/module.zip": null } },
        { ...production, published: { ...production.published, "/module.zip": "sha256-AA==" } },
        ...[null, "", "sha384-" + "A".repeat(43) + "=", "sha256-AA==", integrity.slice(0, -1), integrity.slice(0, -2) + "B=",
            integrity + "\n"].map(value => ({ ...production, published: { ...production.published, "/manifest.json": value } }))
    ]) {
        assert.equal(repositoryValidator.validate(catalog(entry)).valid, false, JSON.stringify(entry));
    }
});

test("repository schema rejects malformed identities, versions and entries", () => {
    // Check the version keys and each required entry field.
    for (const index of [
        ...["v1.0.0", "1.0", "01.0.0", "1.0.0-01", "1.0.0-rc..1", "1.0.0+build..1", "1.0.0+"].map(version => catalog(manifest, version)),
        catalog(null), catalog({}), catalog({ ...manifest, baseUrl: 1 }), catalog({ ...manifest, baseUrl: "" }), catalog({ ...manifest, baseUrl: "bad url" }),
        catalog({ url: "x/manifest.json", hash: "dev", dependencies: {} }), catalog({ baseUrl: manifest.baseUrl, dependencies: {} }),
        catalog({ ...manifest, baseUrl: "x/0.9.0.dev/?bad" }), catalog({ ...manifest, baseUrl: "x/0.9.0.dev" }), catalog({ ...manifest, dependencies: [] }),
        ...["a".repeat(16), "a".repeat(63), "a".repeat(65), "A".repeat(64), "g".repeat(64)].map(hash => catalog({ ...production, baseUrl: `x/0.9.0.${hash}/` })),
        catalog({ ...manifest, dependencies: { "X-tools": "module:x-tools:latest" } }),
        ...[null, "latest", "module:X:latest", "module:x:", "module:x:  "].map(reference =>
            catalog({ ...manifest, dependencies: { x: reference } })),
        ...["/module.zip", "/../file", "//assets/file", "/%2e/code.js", "/x//y", "/x#y"].map(path =>
            catalog({ ...manifest, published: { ...manifest.published, [path]: null } })),
        catalog({ ...manifest, latest: true })
    ]) {
        assert.equal(repositoryValidator.validate(index).valid, false, JSON.stringify(index));
    }
});
