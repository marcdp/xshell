import assert from "node:assert/strict";
import test from "node:test";

import AuthoredIndex from "../../src/DProjects.XShell/Resources/DProjects.XShell/index.json" with { type: "json" };
import AuthoredIndexSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/authored-repository-index.schema.json" with { type: "json" };
import ContractSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/contract.schema.json" with { type: "json" };
import RepositoryIndexSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/repository-index.schema.json" with { type: "json" };
import { Validator } from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/vendor/json-schema/4.1.1/json-schema.js";

const repositoryValidator = new Validator(RepositoryIndexSchema, "2020-12");
repositoryValidator.addSchema(ContractSchema, ContractSchema.$id);

const manifest = { url: "x/0.9.0.dev/manifest.json", hash: "dev", dependencies: {} };
const integrity = "sha256-" + "A".repeat(43) + "=";
const production = { ...manifest, url: `x/0.9.0.${"a".repeat(64)}/manifest.json`, hash: "a".repeat(64), integrity };
const catalog = (entry = manifest, version = "0.9.0") => ({ modules: { x: { versions: { [version]: entry } } } });

test("authored index schema validates bundled and partial metadata and rejects generated fields", () => {
    // Validate the source contract with the same metadata definitions as the generated catalog.
    const validator = new Validator(AuthoredIndexSchema, "2020-12");
    validator.addSchema(RepositoryIndexSchema, RepositoryIndexSchema.$id);
    validator.addSchema(ContractSchema, ContractSchema.$id);
    for (const index of [AuthoredIndex, {}, { label: "" }, { tags: ["framework", "ui"] }]) {
        const result = validator.validate(index);
        assert.equal(result.valid, true, JSON.stringify(result.errors));
    }
    for (const index of [[], { modules: {} }, { extra: true }, { author: null }, { tags: "framework" },
        { tags: ["Framework"] }, { tags: ["ui", "ui"] }]) {
        assert.equal(validator.validate(index).valid, false, JSON.stringify(index));
    }
});

test("repository index schema accepts minimal catalogs, complete metadata and empty catalogs", () => {
    // Validate catalog forms shared by Development and Production.
    for (const index of [
        catalog(),
        { modules: {} },
        { id: "", label: "", description: "", author: "", website: "", icon: "", tags: [], modules: {} },
        {
            id: "official", label: "XShell Official", description: "Official XShell modules",
            author: "XShell Team", website: "https://example.test", icon: "x-module", tags: ["framework", "file-management"],
            modules: { xshell: { versions: { "0.9.0": { ...manifest, url: "xshell/0.9.0.dev/manifest.json" } } },
                "x-tools": { versions: { "1.0.0": { ...production, url: "https://packages.example.test/x-tools/manifest.json" } } } }
        }
    ]) {
        const result = repositoryValidator.validate(index);
        assert.equal(result.valid, true, JSON.stringify(result.errors));
    }
});

test("repository index schema rejects malformed catalogs, legacy entries and tags", () => {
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

test("repository index schema accepts Development and Production generations and full semantic versions", () => {
    // Accept full published SemVer keys while retaining requirements for later resolution.
    for (const index of [
        catalog(),
        catalog({ ...manifest, dependencies: { xshell: "module:xshell:latest" } }),
        catalog({ ...production, url: "https://packages.example.test/x/manifest.json" }),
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

test("repository index schema requires canonical SHA-256 only on production versions", () => {
    const missingIntegrity = { ...production };
    delete missingIntegrity.integrity;
    for (const entry of [
        missingIntegrity, { ...manifest, integrity }, { ...manifest, integrity: null },
        ...[null, "", "sha384-" + "A".repeat(43) + "=", "sha256-AA==", integrity.slice(0, -1), integrity.slice(0, -2) + "B=",
            integrity + "\n"].map(value => ({ ...production, integrity: value }))
    ]) {
        assert.equal(repositoryValidator.validate(catalog(entry)).valid, false, JSON.stringify(entry));
    }
});

test("repository index schema rejects malformed identities, versions and entries", () => {
    // Check the version keys and each required entry field.
    for (const index of [
        ...["v1.0.0", "1.0", "01.0.0", "1.0.0-01", "1.0.0-rc..1", "1.0.0+build..1", "1.0.0+"].map(version => catalog(manifest, version)),
        catalog(null), catalog({}), catalog({ ...manifest, url: 1 }), catalog({ ...manifest, url: "" }), catalog({ ...manifest, url: "bad url" }),
        catalog({ url: manifest.url, hash: "dev" }), catalog({ url: manifest.url, dependencies: {} }),
        catalog({ ...manifest, hash: 123 }), catalog({ ...manifest, hash: "" }), catalog({ ...manifest, dependencies: [] }),
        ...["a".repeat(16), "a".repeat(63), "a".repeat(65), "A".repeat(64), "g".repeat(64)].map(hash => catalog({ ...production, hash })),
        catalog({ ...manifest, dependencies: { "X-tools": "module:x-tools:latest" } }),
        ...[null, "latest", "module:X:latest", "module:x:", "module:x:  "].map(reference =>
            catalog({ ...manifest, dependencies: { x: reference } })),
        catalog({ ...manifest, latest: true })
    ]) {
        assert.equal(repositoryValidator.validate(index).valid, false, JSON.stringify(index));
    }
});
