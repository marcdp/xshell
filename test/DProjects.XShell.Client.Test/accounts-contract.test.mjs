import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import test from "node:test";
import {composeModuleIndexes, fillModuleDefaults, fillResolverRules, normalizeConfiguration} from "./helpers/module-index-composition.mjs";
import Contracts from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/contracts.js";
import Services from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services.js";
import JsonValidator from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/json-validator.js";
import Resolver from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/resolver.js";
import contractSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/contract.schema.json" with {type:"json"};
import serviceSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/service.schema.json" with {type:"json"};
import moduleSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/module.schema.json" with {type:"json"};
import configSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/config.schema.json" with {type:"json"};
import accounts from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-accounts/contracts/accounts.json" with {type:"json"};
import AccountsClient from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-accounts/services/accounts/client.js";
import AuthFetch from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-accounts/services/auth-fetch.js";
import {makeAccountHandle} from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-accounts/services/accounts/resources/handle.js";

const root = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/", import.meta.url);
const {types, methods, properties, events} = accounts;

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

test("the Accounts implementation and frozen handles expose the contracted operations", () => {
    // Validate the runtime surface without opening browser storage.
    const root = AccountsClient.prototype;
    for (const method of Object.keys(methods)) assert.equal(typeof root[method], "function", method);
    for (const property of Object.keys(properties)) assert.equal(typeof Object.getOwnPropertyDescriptor(root, property)?.get, "function", property);
    assert.deepEqual(Object.getOwnPropertyNames(root).sort(), ["constructor", "init", "dispose", ...Object.keys(methods), ...Object.keys(properties)].sort());

    const id = "00000000-0000-0000-0000-000000000001";
    const ordinary = makeAccountHandle(id, () => {}, () => {});
    const authorized = makeAccountHandle(id, () => {}, () => {}, {management:true, update:() => {}});
    const pending = makeAccountHandle(id, () => {}, () => {}, {management:true, pending:true});
    assertKeys(ordinary, "id getInfo secrets keys certificates connections");
    assertKeys(authorized, "id getInfo secrets keys certificates connections update");
    const consumption = {
        secrets:"get getInfo has list", keys:"getInfo has list sign verify",
        certificates:"getInfo has list", connections:"fetch getInfo has list test"
    };
    for (const [collection, available] of Object.entries(consumption)) {
        assertKeys(ordinary[collection], available);
        assert.deepEqual(Object.keys(authorized[collection]).sort(), Object.keys(types[collection === "connections"
            ? "accountConnectionsApi" : collection + "Api"].methods).sort());
        assert.ok(Object.isFrozen(ordinary[collection]) && Object.isFrozen(authorized[collection]) && Object.isFrozen(pending[collection]));
    }
    assert.ok(Object.isFrozen(ordinary) && Object.isFrozen(authorized) && Object.isFrozen(pending));
    assert.ok(!pending.update && !pending.connections.fetch && !pending.connections.test);
});

test("selecting x-accounts registers the optional Accounts services and adds one Preferences entry", async () => {
    const index = readIndex("x-accounts");
    assert.equal(index.type, "module");
    assert.equal(index.id, "x-accounts");
    assert.equal(index.label, "Accounts");
    assert.deepEqual(index.dependencies, {x:"module:x:latest"});
    const authored = index.xshell.services.accounts;
    const authoredAuthFetch = index.xshell.services.authFetch;
    const vault = {pageUnlock:"page:x-accounts:/pages/preferences/accounts-vault-unlock.js", pageManager:"page:x-accounts:/pages/preferences/accounts.js"};
    assert.deepEqual(authored, {contract:"accounts", implementation:"/services/accounts/client.js", lifetime:"singleton", options:{vault}});
    assert.deepEqual(authoredAuthFetch, {contract:"auth-fetch", implementation:"/services/auth-fetch.js", lifetime:"singleton"});

    // Check the effective module against the resolved Module schema and compare both service configurations.
    const framework = selectModule("xshell", ["auth-fetch"]);
    const core = selectModule("x");
    const selected = selectModule("x-accounts", ["accounts"]);
    const baseline = fillModuleDefaults(composeModuleIndexes([framework, core, selected], core));
    const config = fillModuleDefaults(composeModuleIndexes([framework, core, selected], selected));
    assert.equal(baseline.modules["x-accounts"], undefined);
    assert.equal(baseline.xshell.services.accounts, undefined);
    assert.equal(baseline.xshell.services.authFetch, undefined);
    const {accounts:registration, authFetch:authFetchRegistration, menus, ...selectedServices} = config.xshell.services;
    const {menus:baselineMenus, ...baselineServices} = baseline.xshell.services;
    assert.deepEqual(selectedServices, baselineServices);
    const menuItems = menus.options.definitions.preferences.items;
    const baselineItems = baselineMenus.options.definitions.preferences.items;
    assert.deepEqual(menuItems.slice(0, baselineItems.length), baselineItems);
    assert.ok(baselineItems.every(item => !["identities", "vault", "accounts"].includes(item.id)));
    assert.deepEqual(menuItems.slice(baselineItems.length), [{id:"accounts", label:"Accounts", href:vault.pageManager}]);
    const ids = menuItems.flatMap(item => item.id ? [item.id] : []);
    assert.equal(new Set(ids).size, ids.length);
    const override = {services:{accounts:{options:{vault:{pageUnlock:null}}}}};
    const overridden = composeModuleIndexes([framework, core, selected], selected, override);
    assert.deepEqual(overridden.xshell.services.accounts.options.vault, {pageUnlock:null, pageManager:vault.pageManager});
    assert.deepEqual(registration, {...authored, implementation:selected.assetsPath + authored.implementation});
    assert.deepEqual(authFetchRegistration, {...authoredAuthFetch, implementation:selected.assetsPath + authoredAuthFetch.implementation});
    const validator = new JsonValidator();
    assert.equal(validator.validate(registration, configSchema.$defs.xshellService).valid, true);
    const result = validator.validate(config.modules["x-accounts"], moduleSchema, {[contractSchema.$id]:contractSchema});
    assert.equal(result.valid, true, JSON.stringify(result.errors));

    // Load the authored files through the inventory-backed resolver declarations and the real Contracts validator.
    config.app = {baseUrl:"https://example.test/", basePath:"/", environment:"Development"};
    fillResolverRules(config);
    const resolver = new Resolver({config}, config.xshell.resolver);
    for (const [href, file] of [[vault.pageUnlock, "accounts-vault-unlock.js"], [vault.pageManager, "accounts.js"],
        ["page:x-accounts:/pages/preferences/accounts-vault.js", "accounts-vault.js"]]) {
        assert.equal(resolver.resolve(href)?.path, selected.assetsPath + "/pages/preferences/" + file);
    }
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
    assert.equal(registry.getContractItemById("auth-fetch").moduleId, "xshell");
    for (const id of ["identities", "vault", "authenticated-fetch"]) assert.equal(registry.getContractById(id), undefined);
    for (const id of ["identities", "vault", "authenticatedFetch"]) assert.ok(!Object.hasOwn(config.xshell.services, id));
    const {parameters} = registry.getContractById("auth-fetch").methods.fetch;
    assert.deepEqual(parameters.map(({name, required}) => [name, required]), [["input", true], ["init", undefined]]);
    const requestOptions = parameters[1].schema;
    assert.deepEqual(Object.keys(requestOptions.properties), ["connection"]);
    for (const options of [{}, null, {connection:null}, {connection:""}, {connection:"work"}, {connection:"work:api", method:"POST"}]) {
        assert.equal(validator.validate(options, requestOptions).valid, true, JSON.stringify(options));
    }
    for (const options of [{account:"work"}, {connection:"work:"}, {connection:"Work:api"}, {connection:"work:api\n"}, {connection:"work:api:extra"}]) {
        assert.equal(validator.validate(options, requestOptions).valid, false, JSON.stringify(options));
    }

    // Resolve the adapter through Services with an Accounts dependency that needs no browser storage.
    const authConfig = {...config, xshell:{...config.xshell, services:{authFetch:authFetchRegistration}}};
    const authResolver = {resolve(resource, ...args) {
        if (resource === "esm:" + framework.assetsPath + "/utils/connection.js") return {url:new URL("xshell/utils/connection.js", root).href};
        return resolver.resolve(resource, ...args);
    }};
    const authServices = new Services({
        config:authConfig, contracts:registry, resolver:authResolver, loader:{load:async () => AuthFetch}
    });
    authServices.register("config", authConfig);
    authServices.register("resolver", authResolver);
    const response = new Response("OK");
    authServices.register("accounts", {async getByName(name) {
        assert.equal(name, "work");
        return {connections:{async fetch(input, options) {
            assert.equal(input, "https://example.test/data");
            assert.deepEqual(options, {connection:"api"});
            return response;
        }}};
    }});
    await authServices.init();
    const authFetch = authServices.resolve("authFetch");
    assert.equal(authServices.resolve("authFetch", {type:"service", id:"fixture"}), authFetch);
    assert.equal(await authFetch.fetch("https://example.test/data", {connection:"work:api"}), response);

    // Exercise the real Services options-schema validation before any Accounts instance can be constructed.
    const provider = {label:"Fixture", implementation:"esm:x-accounts:/provider.js", options:{label:"private"}};
    const valid = {providers:{fixture:provider}, vault:{pageUnlock:"page:x-accounts:/pages/unlock.js", pageManager:null}};
    const register = options => new Services({
        config:{...config, xshell:{...config.xshell, services:{accounts:{...registration, options}}}}, contracts:registry,
        resolver:{resolve:() => ({definition:{moduleId:"x-accounts"}, path:registration.implementation})},
        loader:{load:async () => AccountsClient}
    });
    const service = register(valid);
    await service.init();
    assert.equal(service.getServiceInfo("accounts").lifetime, "singleton");
    for (const invalid of [{authentication:{}}, {vault:{pageUnlock:"invalid"}}, {vault:{unexpected:true}}, {providers:null},
        {providers:{manual:provider}}, {providers:{"not a slug":provider}}, {providers:{fixture:{label:"missing implementation"}}},
        {providers:{fixture:{...provider, options:[]}}}]) {
        await assert.rejects(register(invalid).init(), /Invalid options.*accounts|accounts.*invalid options/i);
    }
});

test("Accounts declares its root, nested facades and scoped management methods", () => {
    // The Contracts service checks all local refs during init. Also verify the actual schema named by the author.
    const schema = JSON.parse(readFileSync(new URL(accounts.$schema, new URL("x-accounts/contracts/accounts.json", root))));
    assert.deepEqual(schema, contractSchema);
    const result = new JsonValidator().validate(accounts, schema);
    assert.equal(result.valid, true, JSON.stringify(result.errors));
    assertKeys(properties, "vault generationSignal");
    assertKeys(methods, "list get getByName getInfo has listProviders listConnectionProviders create createWithProvider manage remove");
    assert.equal(properties.vault.ref, "vaultApi");
    for (const property of Object.values(properties)) assert.equal(property.readonly, true);

    // Verify Account names in the lifecycle, handle, metadata and owner declarations.
    for (const name of ["identitiesApi", "identity", "identityId", "identityName", "identityInfo", "managementIdentity"]) {
        assert.equal(Object.hasOwn(types, name), false, name);
    }
    for (const name of ["get", "getByName", "create", "createWithProvider"]) assert.equal(methods[name].returns.ref, "account");
    assert.equal(methods.getByName.parameters[0].ref, "accountName");
    assert.equal(methods.get.parameters[0].ref, "accountId");
    assert.equal(methods.getInfo.returns.ref, "accountInfo");
    assertKeys(types.accountInfo.schema.properties, "id name provider label description issuer subject claims createdAt modifiedAt lastUsedAt revision");
    assertKeys(types.account.schema.properties, "id getInfo secrets keys certificates connections");
    assertKeys(types.account.methods, "getInfo");
    assertKeys(types.managementAccount.schema.properties, "id getInfo secrets keys certificates connections update");
    assertKeys(types.managementAccount.methods, "getInfo update");
    assert.equal(types.managementAccount.methods.update.returns.ref, "accountInfo");
    for (const name of ["secretInfo", "keyInfo", "certificateInfo", "connectionInfo"]) {
        const {schema} = types[name];
        assert.ok(schema.required.includes("accountId"), name);
        assert.equal(schema.properties.accountId.readOnly, true, name);
    }

    // Keep the resource methods on the Account facades with Vault administration separate.
    assertKeys(types.secretsApi.methods, "set has get getInfo list remove");
    assertKeys(types.keysApi.methods, "create has getInfo list update remove sign verify");
    assertKeys(types.certificatesApi.methods, "import has getInfo list update remove");
    assertKeys(types.accountConnectionsApi.methods, "create has getInfo list update remove fetch test");
    assert.equal(types.accountConnectionsApi.methods.fetch.parameters[1].ref, "accountConnectionFetchOptions");
    assert.match(types.account.schema.properties.connections.description, /accountConnectionsApi/);
    assert.match(types.managementAccount.schema.properties.connections.description, /accountConnectionsApi/);
    assertKeys(types.vaultApi.methods, "ready initialize unlock unlockWithPasskey lock changePassword setSessionMinutes reset");
    assertKeys(types.vaultApi.schema.properties, "status options generationSignal sessionSignal sessionMinutes sessionExpiresAt resetProgress passkeys");
    assert.deepEqual(types.vaultApi.schema.properties.status.enum, ["unknown", "uninitialized", "locked", "unlocked"]);
    assertKeys(types.passkeysApi.methods, "add list update remove");
    for (const name of ["connectionsApi", "connectionFetchOptions", "orphansApi", "orphanFilter", "orphanRemoval"]) {
        assert.equal(Object.hasOwn(types, name), false, name);
    }
});

test("Connection discovery exposes shared metadata and Fetch accepts only scoped selection", () => {
    // Provider discovery exposes descriptive records while Fetch selects through the handle.
    const accountProvider = methods.listProviders.returns.schema.items;
    const connectionProvider = methods.listConnectionProviders.returns.schema.items;
    assertKeys(accountProvider.properties, "id label description icon page");
    assertKeys(connectionProvider.properties, "id label description icon optionsSchema");
    assert.equal(connectionProvider.additionalProperties, false);

    const schema = types.accountConnectionFetchOptions.schema;
    const validator = new JsonValidator();
    assert.equal(validator.validate({}, schema).valid, true);
    assert.equal(validator.validate({connection:"company-api"}, schema).valid, true);
    for (const options of [{connection:"work:company-api"}, {connection:""}, {connection:null}, {accountId:"work"}, {ownerScope:"work"}]) {
        assert.equal(validator.validate(options, schema).valid, false, JSON.stringify(options));
    }
});

test("resource ownership binds to the Account generation and cascade removal is atomic", () => {
    assert.match(accounts.description, /exactly one Account and has an immutable accountId/);
    assert.match(accounts.description, /Resource names are unique within the owning Account and collection/);
    assert.match(types.account.description, /immutable Account UUID and admitted Accounts storage generation/);
    assert.match(types.account.description, /reject stale handles and caller-selected accountId, owner scope/);
    assert.match(types.managementAccount.description, /worker verifies Account existence, authenticated ownership, management authority, cancellation and supplied revision preconditions/);
    assert.match(methods.remove.description, /cascade true, atomically delete the Account and all its Secrets, Keys, Certificates and Connections in one transaction/);
});

test("resource change events identify the owning Account except for Vault passkeys", () => {
    // The event schema supports unconditional required flags. The description specifies when the Account ID is present.
    const {description, detail} = events["accounts:resources-changed"];
    assertKeys(detail, "kind action accountId");
    assert.deepEqual(detail.kind, {type:"string", required:true, schema:{enum:["secret", "passkey", "key", "certificate", "connection"]}});
    assert.deepEqual(detail.action, {type:"string", required:true, schema:{enum:["saved", "removed", "tested"]}});
    assert.deepEqual(detail.accountId, {ref:"accountId", required:false});
    assert.match(description, /kind secret, key, certificate or connection, accountId is required and identifies the owning Account/);
    assert.match(description, /kind passkey, omit accountId because Passkeys belong to the Vault/);
});

test("Vault reset preserves Account metadata and requires explicit confirmation", () => {
    const reset = types.vaultApi.methods.reset;
    assert.deepEqual(reset.parameters, [{name:"options", ref:"resetOptions", required:true}]);
    assert.match(reset.description, /coordinated maintenance/);
    assert.equal(types.resetOptions.schema.properties.confirm.const, true);
    assert.match(reset.description, /preserving Account metadata/);
    assert.deepEqual(events["accounts:reset-changed"].detail.scope.schema.enum, ["vault"]);
    assert.match(accounts.description, /Profile-scoped local principal/);
    assert.match(accounts.description, /indexedDBName\("accounts", basePath, profileId\)/);
    assert.match(accounts.description, /primary entity object store is named "accounts"/);
    assert.match(accounts.description, /readonly IndexedDB without an active worker or unlocked Vault/);
    assert.match(accounts.description, /never-initialized Accounts database represents an empty Account registry/);
    assert.match(accounts.description, /Readonly access never creates the database/);
    assert.match(accounts.description, /reject an invalidated context or an existing database that is inaccessible, incompatible or damaged/);
    assert.match(properties.generationSignal.description, /Accounts storage and Profile generation/);
    assert.match(types.vaultApi.schema.properties.generationSignal.description, /Vault worker generation/);
    assert.match(types.vaultApi.schema.properties.sessionSignal.description, /authenticated session revision/);
    assertKeys(events, "accounts:changed accounts:resources-changed accounts:vault-status-changed accounts:vault-settings-changed accounts:generation-invalidated accounts:vault-generation-invalidated accounts:reset-changed");
    assert.equal(events["accounts:changed"].detail.id.ref, "accountId");
});

test("Account provisioning reserves pending records and recovers incomplete workflows", () => {
    // Check visibility, authority and settlement of the Provider workflow.
    const creation = methods.createWithProvider.description;
    assert.match(creation, /reserve the generated UUID and immutable name.*hidden from ordinary reads and Connection routing/);
    assert.match(creation, /short-lived provisioning handle scoped to that Provider and pending Account/);
    assert.match(creation, /cannot update Account metadata or call connections\.fetch or connections\.test/);
    assert.match(creation, /Publish only after the callback and all admitted operations succeed/);
    assert.match(creation, /failure or abandonment, atomically remove the pending record and its resources/);
    assert.match(creation, /name reserved until recovery.*exclude live workflows/);
});

test("new Connections and unsaved Connection tests describe the same HTTP loopback policy", () => {
    // Both realm inputs must describe the same host and provider restrictions.
    const draft = types.connectionTestOptions.schema.oneOf.find(branch => branch.required.includes("realm"));
    for (const {realm} of [types.connectionCreate.schema.properties, draft.properties]) {
        assert.match(realm.description, /exact hosts localhost and 127\.0\.0\.1/);
        assert.match(realm.description, /HTTP Basic accepts HTTP in any environment and other providers accept HTTP only with a Development framework generation/);
    }
});
