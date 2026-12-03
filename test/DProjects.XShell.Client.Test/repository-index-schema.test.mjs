import assert from "node:assert/strict";
import test from "node:test";

import ContractSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/contract.schema.json" with { type: "json" };
import ModuleIndexSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/module-index.schema.json" with { type: "json" };
import RepositoryIndexSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/repository-index.schema.json" with { type: "json" };
import { Validator } from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/vendor/json-schema/4.1.1/json-schema.js";

const repositoryValidator = new Validator(RepositoryIndexSchema, "2020-12");
repositoryValidator.addSchema(ContractSchema, ContractSchema.$id);
const moduleValidator = new Validator(ModuleIndexSchema, "2020-12");

const manifest = { url: "0.9.0.dev/manifest.json" };
const moduleIndex = (entry = manifest, version = "0.9.0") => ({ module: "x", versions: { [version]: entry } });

test("repository index schema accepts minimal catalogs, complete metadata and empty catalogs", () => {
    // Validate catalog forms shared by Development and Production.
    for (const index of [
        { modules: { x: { url: "x/index.json" } } },
        { modules: {} },
        { id: "", label: "", description: "", author: "", website: "", icon: "", tags: [], modules: {} },
        {
            id: "official", label: "XShell Official", description: "Official XShell modules",
            author: "XShell Team", website: "https://example.test", icon: "x-module", tags: ["framework", "file-management"],
            modules: { xshell: { url: "xshell/index.json" }, "x-tools": { url: "https://packages.example.test/x-tools/index.json" } }
        }
    ]) {
        const result = repositoryValidator.validate(index);
        assert.equal(result.valid, true, JSON.stringify(result.errors));
    }
});

test("repository index schema rejects malformed catalogs, links and tags", () => {
    // Check both fixed fields and Module IDs in the catalog map.
    for (const index of [
        {}, { modules: [] }, { modules: {}, id: 1 }, { modules: {}, extra: true },
        { modules: { X: { url: "x/index.json" } } }, { modules: { x: "x/index.json" } },
        { modules: { x: {} } }, { modules: { x: { url: 1 } } }, { modules: { x: { url: "" } } },
        { modules: { x: { url: "bad url" } } }, { modules: { x: { url: "x/index.json", latest: "0.9.0" } } },
        ...["ui", [1], ["UI"], ["file management"], ["ui", "ui"]].map(tags => ({ modules: {}, tags }))
    ]) {
        assert.equal(repositoryValidator.validate(index).valid, false, JSON.stringify(index));
    }
});

test("module index schema accepts Development and Production generations and full semantic versions", () => {
    // Exercise optional fields independently and preserve selectors for later resolution.
    for (const index of [
        moduleIndex(),
        moduleIndex({ ...manifest, dependencies: { xshell: "module:xshell:latest" } }),
        moduleIndex({ url: "https://packages.example.test/x/manifest.json", hash: "external-generation" }),
        moduleIndex({
            url: "0.9.0.b72e491ac91f283b/manifest.json", hash: "b72e491ac91f283b",
            dependencies: { xshell: "module:xshell:1.0.0", "x-tools": "module:x-tools:^1.0.0", "x-data": "module:x-data:~1.0.0" }
        }),
        moduleIndex({ ...manifest, dependencies: { xshell: "module:xshell:*", "x-tools": "module:x-tools:^1" } }),
        { module: "xshell", versions: { "1.0.0-rc.1": manifest, "1.0.0+build.001": manifest, "1.0.0-01a.0+build": manifest } },
        { module: "x", versions: {} }
    ]) {
        const result = moduleValidator.validate(index);
        assert.equal(result.valid, true, JSON.stringify(result.errors));
    }
});

test("module index schema rejects malformed identities, versions and entries", () => {
    // Check keys, required fields and the types of optional values.
    for (const index of [
        { versions: {} }, { module: "x" }, { module: "x", versions: [] },
        { ...moduleIndex(), module: "x_tools" }, { ...moduleIndex(), extra: true },
        ...["v1.0.0", "1.0", "01.0.0", "1.0.0-01", "1.0.0-rc..1", "1.0.0+build..1", "1.0.0+"].map(version => moduleIndex(manifest, version)),
        moduleIndex(null), moduleIndex({}), moduleIndex({ url: 1 }), moduleIndex({ url: "" }), moduleIndex({ url: "bad url" }),
        moduleIndex({ ...manifest, hash: 123 }), moduleIndex({ ...manifest, hash: "" }), moduleIndex({ ...manifest, dependencies: [] }),
        moduleIndex({ ...manifest, dependencies: { "X-tools": "module:x-tools:latest" } }),
        ...[null, "latest", "module:X:latest", "module:x:", "module:x:  "].map(reference =>
            moduleIndex({ ...manifest, dependencies: { x: reference } })),
        moduleIndex({ ...manifest, latest: true })
    ]) {
        assert.equal(moduleValidator.validate(index).valid, false, JSON.stringify(index));
    }
});
