import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import test from "node:test";
import {composeModuleIndexes, fillModuleDefaults, fillResolverRules, normalizeConfiguration} from "./helpers/module-index-composition.mjs";
import Contracts from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/contracts.js";
import JsonValidator from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/json-validator.js";
import contractSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/contract.schema.json" with {type:"json"};
import serviceSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/service.schema.json" with {type:"json"};
import moduleSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/module.schema.json" with {type:"json"};
import accounts from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-accounts/contracts/accounts.json" with {type:"json"};

const root = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/", import.meta.url);
const {types} = accounts;

function readIndex(id) {
    // Read the authored module descriptor with its section comments.
    return JSON.parse(readFileSync(new URL(id + "/index.jsonc", root), "utf8").replace(/^\s*\/\/[^\r\n]*/gm, ""));
}

function selectModule(id, contracts = []) {
    // Supply the same generation-qualified contract inventory consumed during Bootstrap.
    const index = readIndex(id);
    const assetsPath = "/_assets/" + id + "/" + index.version + ".dev";
    const selection = {name:id, version:index.version, dependencies:index.dependencies, assetsPath,
        assetsUrl:"https://example.test" + assetsPath + "/", indexUrl:"https://example.test" + assetsPath + "/index.json"};
    const manifest = normalizeConfiguration(index, selection);
    manifest.files = contracts.map(name => {
        const path = "/contracts/" + name + ".json";
        const bytes = readFileSync(new URL(id + path, root));
        return {path:assetsPath + path, size:bytes.length, hash:createHash("sha256").update(bytes).digest("hex")};
    });
    return {...selection, manifest};
}

function assertKeys(value, expected) {
    // Compare the public surface independently of declaration order.
    assert.deepEqual(Object.keys(value).sort(), expected.split(" ").sort());
}

test("Accounts composes as an optional module and its inventory resolves alongside legacy contracts", async () => {
    const index = readIndex("x-accounts");
    assert.equal(index.type, "module");
    assert.equal(index.id, "x-accounts");
    assert.equal(index.label, "Accounts");
    assert.deepEqual(index.dependencies, {x:"module:x:latest"});
    assert.equal(readIndex("x-demo").dependencies["x-accounts"], undefined);

    // Check the effective module against the resolved Module schema and compare both service configurations.
    const framework = selectModule("xshell", ["identities", "vault", "authenticated-fetch"]);
    const core = selectModule("x");
    const selected = selectModule("x-accounts", ["accounts"]);
    const baseline = fillModuleDefaults(composeModuleIndexes([framework, core], core));
    const config = fillModuleDefaults(composeModuleIndexes([framework, core, selected], selected));
    assert.deepEqual(config.xshell.services, baseline.xshell.services);
    assert.equal(config.xshell.services.accounts, undefined);
    const result = new JsonValidator().validate(config.modules["x-accounts"], moduleSchema, {[contractSchema.$id]:contractSchema});
    assert.equal(result.valid, true, JSON.stringify(result.errors));

    // Load the authored files through the inventory-backed resolver declarations and the real Contracts validator.
    config.app = {baseUrl:"https://example.test/", basePath:"/", environment:"Development"};
    fillResolverRules(config);
    const loader = {async load(resource) {
        if (resource === "schema:service") return {...serviceSchema, $defs:{[contractSchema.$id]:contractSchema}};
        const id = resource.slice("contract:".length);
        const {src, moduleId, modulePath} = config.xshell.resolver.contract[id];
        return JSON.parse(readFileSync(new URL(moduleId + src.slice(modulePath.length), root), "utf8"));
    }};
    const registry = new Contracts({config, loader}, {xshellAssetsPath:framework.assetsPath, xshellFiles:framework.manifest.files});
    await registry.init();
    assert.deepEqual(registry.getContractById("accounts"), accounts);
    assert.equal(registry.getContractItemById("accounts").moduleId, "x-accounts");
    for (const id of ["identities", "vault", "authenticated-fetch"]) assert.equal(registry.getContractItemById(id).moduleId, "xshell");
});

test("Accounts declares its root, nested facades and scoped management methods", () => {
    // The Contracts service checks all local refs during init. Also verify the actual schema named by the author.
    const schema = JSON.parse(readFileSync(new URL(accounts.$schema, new URL("x-accounts/contracts/accounts.json", root))));
    assert.deepEqual(schema, contractSchema);
    const result = new JsonValidator().validate(accounts, schema);
    assert.equal(result.valid, true, JSON.stringify(result.errors));
    assertKeys(accounts.properties, "identities vault connections generationSignal");
    assertKeys(accounts.methods, "reset");
    for (const name of ["identities", "vault", "connections"]) assert.equal(accounts.properties[name].ref, name + "Api");
    for (const property of Object.values(accounts.properties)) assert.equal(property.readonly, true);
    assertKeys(types.identitiesApi.methods, "list get getByName getInfo has listProviders create createWithProvider manage remove");
    assertKeys(types.identity.schema.properties, "id getInfo secrets keys certificates connections");
    assertKeys(types.identity.methods, "getInfo");
    assertKeys(types.managementIdentity.methods, "getInfo update");
    assertKeys(types.secretsApi.methods, "set has get getInfo list remove");
    assertKeys(types.keysApi.methods, "create has getInfo list update remove sign verify");
    assertKeys(types.certificatesApi.methods, "import has getInfo list update remove");
    assertKeys(types.identityConnectionsApi.methods, "create has getInfo list update remove fetch test");
    assertKeys(types.connectionsApi.methods, "listProviders fetch");
    assert.equal(types.connectionsApi.methods.fetch.parameters[1].ref, "connectionFetchOptions");
    assert.equal(types.identityConnectionsApi.methods.fetch.parameters[1].ref, "identityConnectionFetchOptions");
    assert.match(types.identity.schema.properties.connections.description, /identityConnectionsApi/);
    assertKeys(types.vaultApi.methods, "ready initialize unlock unlockWithPasskey lock changePassword setSessionMinutes reset");
    assertKeys(types.vaultApi.schema.properties, "status options generationSignal sessionSignal sessionMinutes sessionExpiresAt resetProgress passkeys orphans");
    assert.deepEqual(types.vaultApi.schema.properties.status.enum, ["unknown", "uninitialized", "locked", "unlocked"]);
    assertKeys(types.passkeysApi.methods, "add list update remove");
    assertKeys(types.orphansApi.methods, "list remove");
});

test("Accounts distinguishes reset scopes, metadata availability and generation lifetimes", () => {
    // Both destructive operations require the same explicit confirmation and have different storage effects.
    for (const reset of [accounts.methods.reset, types.vaultApi.methods.reset]) {
        assert.deepEqual(reset.parameters, [{name:"options", ref:"resetOptions", required:true}]);
        assert.match(reset.description, /coordinated maintenance/);
    }
    assert.equal(types.resetOptions.schema.properties.confirm.const, true);
    assert.match(accounts.methods.reset.description, /complete Accounts database.*current Profile/);
    assert.match(types.vaultApi.methods.reset.description, /preserving Identity metadata/);
    assert.match(types.identitiesApi.description, /readonly IndexedDB without an active worker or unlocked Vault/);
    assert.match(types.identitiesApi.description, /damaged storage rejects/);
    assert.match(accounts.properties.generationSignal.description, /Accounts storage and Profile generation/);
    assert.match(types.vaultApi.schema.properties.generationSignal.description, /Vault worker generation/);
    assert.match(types.vaultApi.schema.properties.sessionSignal.description, /authenticated session revision/);
    assertKeys(accounts.events, "accounts:identities-changed accounts:resources-changed accounts:vault-status-changed accounts:vault-settings-changed accounts:generation-invalidated accounts:vault-generation-invalidated accounts:reset-changed");
});
