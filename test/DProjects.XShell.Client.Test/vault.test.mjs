import assert from "node:assert/strict";
import {createHash, createPrivateKey, sign as nativeSign, verify as nativeVerify} from "node:crypto";
import {readFileSync} from "node:fs";
import { afterEach, test } from "node:test";

import contract from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/contracts/vault.json" with { type: "json" };
import identityContract from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/contracts/identities.json" with { type: "json" };
import {resourceOptionSpecs} from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/vault/protocol.js";
import {LEGACY_CLEANUP_ID, legacyVaultStores} from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/vault/storage-schema.js";
import commonSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/contract.schema.json" with { type: "json" };
import serviceSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/service.schema.json" with { type: "json" };
import JsonValidator from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/json-validator.js";
import Contracts from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/contracts.js";
import VaultCore from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/vault/core.js";
import VaultStorage from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/vault/storage.js";
import {indexedDBName} from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/utils/storage-names.js";
import {createIndexedDB, createWorkerEnvironment, rewrapTestPassword, Vault, withIdentityDatabase, Identities} from "./fixtures/vault.mjs";
import {managedVaultFixture, withTestIdentityProvider} from "./fixtures/identity-provider.mjs";
import {mlDsaPublicKey, mlDsaVectors} from "./fixtures/vault-http.mjs";
import {vaultAuthentication} from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/vault/authentication.js";
import Logger from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/logger.js";
import {createThrowingLogger} from "./fixtures/throwing-logger.mjs";

const nativeLocks = navigator.locks;
const logger = new Logger({});
let workers;
const dispose = [];
const ownerId = "02d9f93d-707d-4cfd-a9d5-dc8f649e7702";
const owner = {id:ownerId, name:"vault-fixture", label:"Vault fixture", description:"", issuer:null, subject:null,
    claims:[], provider:"manual", createdAt:"2026-01-01T00:00:00.000Z", modifiedAt:"2026-01-01T00:00:00.000Z", lastUsedAt:null, revision:1};

function makeCore({bus, config}) {
    // Exercise the confidential implementation with its internal dependencies.
    const core = new VaultCore({storage:new VaultStorage(indexedDBName("vault", config?.app?.basePath ?? "")),
        authentication:vaultAuthentication, notify:(type, detail) => bus?.emit(type, detail)});
    // Bind crypto and storage unit tests to the scope normally admitted by the worker.
    const groups = {secrets:{}, keys:{}, certificates:{}};
    for (const [operation, [index]] of Object.entries(resourceOptionSpecs)) {
        const [collection, method] = operation.split(".");
        const requestIndex = ["secrets.set", "keys.create", "certificates.import"].includes(operation) ? index + 1 : index;
        groups[collection][method] = (...args) => {
            args[requestIndex] = {epoch:core.sessionEpoch(), ...args[requestIndex], scope:{identityId:ownerId, ...args[requestIndex]?.scope}};
            return core[collection][method](...args);
        };
    }
    return new Proxy(core, {get(target, key) {
        if (Object.hasOwn(groups, key)) return groups[key];
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
    }});
}

const originalDescriptors = new Map();
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

function setGlobal(name, value) {
    if (!originalDescriptors.has(name)) originalDescriptors.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
}

afterEach(() => {
    workers?.close();
    workers = null;
    for (const resource of dispose.splice(0)) resource.dispose();
    for (const [name, descriptor] of originalDescriptors) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else delete globalThis[name];
    }
    originalDescriptors.clear();
});

function copy(value) {
    return value === undefined ? undefined : structuredClone(value);
}

function vaultConfig(pageUnlock = null, pageManager = null) {
    return {xshell:{services:{vault:{options:{pageUnlock, pageManager}}}}};
}

function createVault(config, dependencies = {config}, options = config?.xshell?.services?.vault?.options) {
    // Use a registered provider for browser-side resource writes.
    const vault = new Vault({logger, ...dependencies}, options);
    const {service, manage} = withTestIdentityProvider(Identities, {config:{app:{}, ...config}, services:{resolve:() => vault}});
    dispose.push(service);
    return managedVaultFixture(vault, manage, ownerId, config);
}

function createConfiguredCore(config, dependencies = { config }) {
    return makeCore(dependencies);
}

function installClock(initial) {
    const NativeDate = globalThis.Date;
    let now = initial;
    let nextId = 0;
    const timers = new Map();
    class FakeDate extends NativeDate {
        constructor(...args) { super(...(args.length ? args : [now])); }
        static now() { return now; }
    }
    setGlobal("Date", FakeDate);
    setGlobal("setTimeout", (callback, delay) => {
        const timer = { id: ++nextId, at: now + delay, callback, unref() {} };
        timers.set(timer.id, timer);
        return timer;
    });
    setGlobal("clearTimeout", timer => timers.delete(timer?.id ?? timer));
    return {
        advance(milliseconds, {runTimers = true} = {}) {
            now += milliseconds;
            if (!runTimers) return;
            for (const timer of [...timers.values()].filter(item => item.at <= now).sort((left, right) => left.at - right.at)) {
                timers.delete(timer.id);
                timer.callback();
            }
        },
        get now() { return now; },
        get pendingTimers() { return timers.size; },
        get nextDelay() { return Math.min(...[...timers.values()].map(timer => timer.at - now)); }
    };
}

function base64url(value) {
    return Buffer.from(value).toString("base64url");
}

function createWebAuthn({ registrationEnabled = true, registrationResult = false, assertionResult = true } = {}) {
    const credentials = new Map();
    const calls = { create: [], get: [] };
    let counter = 0;
    let selectedId = null;
    let createError = null;
    let getError = null;

    const result = (id, output, registration = false) => ({
        id,
        rawId: Uint8Array.from(Buffer.from(id, "base64url")).buffer,
        type: "public-key",
        getClientExtensionResults() {
            if (registration) {
                return {
                    prf: {
                        enabled: registrationEnabled,
                        ...(registrationResult && output ? { results: { first: Uint8Array.from(output).buffer } } : {})
                    }
                };
            }
            return { prf: assertionResult && output ? { results: { first: Uint8Array.from(output).buffer } } : {} };
        }
    });

    const api = {
        credentials,
        calls,
        set selectedId(value) { selectedId = value; },
        set createError(value) { createError = value; },
        set getError(value) { getError = value; },
        credentialsContainer: {
            async create(options) {
                calls.create.push(copy(options));
                if (createError) throw createError;
                counter++;
                const rawId = Uint8Array.from([counter, counter + 1, counter + 2, counter + 3]);
                const id = base64url(rawId);
                const output = new Uint8Array(32).fill(16 + counter);
                credentials.set(id, output);
                return result(id, output, true);
            },
            async get(options) {
                calls.get.push(copy(options));
                if (getError) throw getError;
                const allowed = options.publicKey.allowCredentials.map(item => base64url(new Uint8Array(item.id)));
                const id = selectedId || allowed[0];
                return result(id, credentials.get(id), false);
            }
        }
    };
    return api;
}

function installEnvironment(database, webauthn = createWebAuthn()) {
    workers?.close();
    workers = createWorkerEnvironment(setGlobal);
    const identities = new Map();
    setGlobal("indexedDB", {open(name, ...args) {
        if (!name.endsWith("xshell-identities")) return database.indexedDB.open(name, ...args);
        if (!identities.has(name)) identities.set(name, createIndexedDB({version:3, stores:{
            identities:{indexes:[{name:"name", keyPath:"name", unique:true}], records:[owner]}
        }}));
        return identities.get(name).indexedDB.open(name, ...args);
    }});
    setGlobal("isSecureContext", true);
    setGlobal("navigator", {credentials:webauthn.credentialsContainer, locks:nativeLocks});
    return webauthn;
}

test("Vault contract validates and exposes only the declared Service and entity APIs", async () => {
    // Register the Vault contract through the production schema and local reference checks.
    const path = "/_assets/xshell/contracts/vault.json";
    const schema = {...serviceSchema, $defs: {...serviceSchema.$defs, [commonSchema.$id]: commonSchema}};
    const contracts = new Contracts({
        config: {app: {baseUrl:"https://example.test/"}, modules:{}},
        loader: {async load(resource) {
            assert.ok(resource === "contract:vault" || resource === "schema:service", resource);
            return resource === "contract:vault" ? contract : schema;
        }}
    }, {xshellAssetsPath:"/_assets/xshell", xshellFiles:[{path}]});
    await contracts.init();
    assert.equal(contracts.getContractById("vault"), contract);

    // Match the exact public Service surface and reject assignment through read-only getters.
    const lifecycle = ["changePassword", "initialize", "lock", "ready", "reset", "setSessionMinutes", "unlock", "unlockWithPasskey"];
    const properties = ["connections", "generationSignal", "options", "orphans", "passkeys", "resetProgress",
        "sessionExpiresAt", "sessionMinutes", "sessionSignal", "status"];
    const descriptors = Object.getOwnPropertyDescriptors(Vault.prototype);
    assert.deepEqual(Object.keys(contract.methods).sort(), lifecycle);
    for (const method of lifecycle) assert.equal(descriptors[method].value.constructor.name, "AsyncFunction");
    assert.deepEqual(Object.keys(contract.properties).sort(), properties);
    assert.deepEqual(Object.keys(descriptors).filter(name => !["constructor", "dispose"].includes(name) &&
        typeof descriptors[name].value === "function").sort(), lifecycle);
    assert.deepEqual(Object.keys(descriptors).filter(name => descriptors[name].get).sort(), properties);
    assert.deepEqual(contract.types.options.schema.required, ["pageUnlock", "pageManager"]);
    assert.equal(contract.types.options.schema.additionalProperties, false);

    installEnvironment(createIndexedDB());
    const vault = new Vault({logger});
    await vault.ready();
    assert.deepEqual(Reflect.ownKeys(vault), []);
    for (const property of properties) {
        assert.equal(contract.properties[property].readonly, true);
        assert.equal(descriptors[property].set, undefined);
        assert.throws(() => { vault[property] = {}; }, TypeError);
    }

    // Verify the named type metadata against the actual frozen, stable API objects.
    for (const [property, methods] of Object.entries({
        orphans:["list", "remove"],
        passkeys:["add", "list", "remove", "update"],
        connections:["fetch", "listProviders"]
    })) {
        const api = vault[property];
        const type = contract.types[contract.properties[property].ref];
        assert.equal(contract.properties[property].ref, property + "Api");
        assert.equal(type.type, "object");
        assert.deepEqual(Object.keys(type.methods).sort(), methods);
        assert.deepEqual(Reflect.ownKeys(api).sort(), methods);
        assert.equal(vault[property], api);
        assert.ok(Object.isFrozen(api));
        for (const method of methods) assert.equal(typeof api[method], "function");
        assert.throws(() => { api[methods[0]] = () => {}; }, TypeError);
    }
    for (const collection of ["secrets", "keys", "certificates"]) assert.equal(collection in vault, false);
    assert.equal(Object.hasOwn(identityContract.types.certificatesApi.methods, "export"), false);
    assert.equal(Object.hasOwn(contract.types, "certificateExport"), false);
    for (const name of [
        "setSecret", "hasSecret", "getSecret", "getSecretInfo", "listSecrets", "renameSecret", "deleteSecret",
        "createKey", "hasKey", "getKeyInfo", "listKeys", "updateKey", "renameKey", "deleteKey", "signKey", "verifyKey",
        "addPasskey", "listPasskeys", "updatePasskey", "removePasskey"
    ]) {
        assert.equal(name in vault, false, name);
    }
    // Each projection declares the same required, nullable usage metadata.
    const validator = new JsonValidator();
    for (const [type, api] of [["secretInfo", "secretsApi"], ["keyInfo", "keysApi"], ["certificateInfo", "certificatesApi"],
        ["passkeyInfo", "passkeysApi"], ["connectionInfo", "connectionsApi"]]) {
        const {required, properties} = (type === "passkeyInfo" ? contract : identityContract).types[type].schema;
        assert.ok(required.includes("lastUsedAt"), type);
        for (const [value, valid] of [[null, true], ["2026-12-04T15:31:00.002Z", true], ["invalid", false], [1, false]]) {
            assert.equal(validator.validate(value, properties.lastUsedAt).valid, valid, type);
        }
        assert.ok((type === "passkeyInfo" ? contract : identityContract).types[api].methods.list);
    }

    // Connection ownership is mandatory and immutable.
    const {schema:connectionSchema} = identityContract.types.connectionInfo;
    assert.ok(connectionSchema.required.includes("identityId"));
    assert.equal(connectionSchema.properties.identityId.readOnly, true);
    assert.equal(validator.validate(null, connectionSchema.properties.identityId).valid, false);
    assert.equal("authInfo" in connectionSchema.properties, false);
    assert.equal("identities" in vault, false);
    for (const [field, valid, invalid] of [["lastTestedAt", "2026-12-04T15:31:00.002Z", "invalid"], ["lastTestSucceeded", false, 1]]) {
        assert.ok(connectionSchema.required.includes(field));
        const schema = connectionSchema.properties[field];
        assert.equal(schema.readOnly, true);
        for (const value of [valid, null]) assert.equal(validator.validate(value, schema).valid, true);
        assert.equal(validator.validate(invalid, schema).valid, false);
    }

    assert.deepEqual(Object.keys(contract.events), ["vault:generation-invalidated", "vault:reset-changed",
        "vault:changed", "vault:settings-changed", "vault:status-changed"]);
    assert.deepEqual(contract.events["vault:changed"].detail.kind.schema.enum, ["secret", "passkey", "key", "certificate", "connection"]);
    assert.deepEqual(contract.events["vault:changed"].detail.action.schema.enum, ["saved", "removed", "tested"]);
});

test("Detached Passkey methods stay bound to the Vault and follow its current session", async () => {
    installEnvironment(createIndexedDB());
    const password = "synthetic master passphrase";
    const vault = new Vault({logger});
    const {add, list} = vault.passkeys;
    await vault.initialize({password});
    await add({id:"laptop", label:"Laptop", password});
    await vault.lock();
    assert.deepEqual((await list()).map(entry => entry.id), ["laptop"]);
    await assert.rejects(add({id:"desk", password}), /locked/u);
    await vault.unlock({password});
    await add({id:"desk", password});
    assert.equal((await list()).length, 2);
});

test("framework registration and Core defaults point to the Vault resources", () => {
    const resources = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/", import.meta.url);
    const readManifest = id => JSON.parse(readFileSync(new URL(id + "/manifest.jsonc", resources), "utf8").replace(/^\s*\/\/[^\r\n]*/gm, ""));
    const framework = readManifest("xshell").xshell.services;
    const core = readManifest("x").xshell.services;
    assert.equal(Object.hasOwn(framework, "secrets"), false);
    assert.equal(Object.hasOwn(core, "secrets"), false);
    assert.deepEqual(framework.vault, {
        contract:"vault", implementation:"/services/vault/vault.js", lifetime:"singleton",
        options:{pageUnlock:null, pageManager:null}
    });
    assert.deepEqual(core.vault.options, {pageUnlock:"/pages/preferences/vault-unlock.js", pageManager:"/pages/preferences/vault.js"});
});

test("Vault Service options schema accepts normalized Pages and rejects obsolete or invalid options", () => {
    const validator = new JsonValidator();
    for (const page of [null, "page:x:/pages/preferences/vault-unlock.js", "/_assets/x/pages/preferences/vault-unlock.js", "https://example.test/pages/unlock.js"]) {
        assert.equal(validator.validate({pageUnlock:page, pageManager:page}, Vault.optionsSchema).valid, true);
    }
    for (const options of [{page:"page:x:/pages/preferences/vault-unlock.js"}, {pageUnlock:"page:"}, {pageManager:" "}, {idleLockMinutes:-1}, {maxSessionMinutes:43201}]) {
        assert.equal(validator.validate(options, Vault.optionsSchema).valid, false);
    }
});

test("Vault creates the current database schema and preserves JSON CRUD across password unlocks", async () => {
    const database = createIndexedDB();
    installEnvironment(database);
    const events = [];
    const vault = makeCore({ logger, bus: { emit(name, detail) { events.push({ name, detail }); } } });

    assert.equal(await vault.ready(), "uninitialized");
    const namedStore = {keyPath:"id", indexes:{name:{keyPath:["identityId", "name"], unique:true}, identityId:{keyPath:"identityId", unique:false}}};
    const store = {keyPath:"id", indexes:{}};
    assert.deepEqual(database.opens, [{name:"xshell-vault", version:5}]);
    assert.deepEqual(database.schema(), {metadata:store, secrets:namedStore, passkeys:store, keys:namedStore, certificates:namedStore,
        connections:{keyPath:"id", indexes:{identityId:{keyPath:"identityId", unique:false},
            name:{keyPath:["identityId", "name"], unique:true}, realm:{keyPath:["identityId", "realm"], unique:true}}}});
    await vault.initialize({ password: "correct horse battery staple" });
    assert.equal(vault.status, "unlocked");

    const [metadata] = database.records("metadata");
    assert.equal(metadata.version, 2);
    assert.equal(metadata.user.name, "xshell-vault");
    assert.equal(metadata.user.displayName, "XShell Vault");
    assert.equal(metadata.password.kdf.algorithm, "PBKDF2-SHA-256");
    assert.equal(metadata.password.kdf.iterations, 600_000);
    assert.equal(metadata.password.kdf.salt.byteLength, 16);
    assert.equal(metadata.password.wrappedDek.iv.byteLength, 12);
    assert.ok(metadata.password.wrappedDek.ciphertext.byteLength > 32);
    assert.equal(JSON.stringify(metadata).includes("correct horse battery staple"), false);
    assert.deepEqual(Object.keys(metadata).sort(), ["id", "password", "sessionMinutes", "user", "vaultId", "version"]);

    await vault.secrets.set("text", "sensitive value");
    await vault.secrets.set("structured", { enabled: true, values: [1, "two", null] }, { label: "" });
    const listed = await vault.secrets.list();
    assert.deepEqual(listed.map(item => ({ name:item.name, label:item.label, description:item.description })), [
        { name: "structured", label:"", description: "" },
        { name: "text", label:"", description: "" }
    ]);
    const validator = new JsonValidator();
    assert.equal(validator.validate(listed, {type:"array", items:identityContract.types.secretInfo.schema}).valid, true);
    assert.equal(validator.validate(await vault.secrets.getInfo("text"), identityContract.types.secretInfo.schema).valid, true);
    assert.ok(listed.every(item => UUID_PATTERN.test(item.id)));
    assert.equal(new Set(listed.map(item => item.id)).size, 2);
    assert.ok(listed.every(item => typeof item.createdAt === "string"));
    assert.ok(listed.every(item => item.modifiedAt === item.createdAt && item.revision === 1));
    assert.equal(await vault.secrets.get("text"), "sensitive value");
    assert.deepEqual(await vault.secrets.get("structured"), { enabled: true, values: [1, "two", null] });
    assert.equal(await vault.secrets.get("missing"), undefined);

    const storedSecrets = database.records("secrets");
    assert.equal(storedSecrets.length, 2);
    assert.ok(storedSecrets.every(record => record.version === 4 && record.identityId === ownerId && !Object.hasOwn(record, "ownerScope") && record.iv.byteLength === 12 && record.description.iv.byteLength === 12));
    assert.ok(storedSecrets.every(record => record.label.iv.byteLength === 12 && record.label.ciphertext.byteLength === 16));
    assert.equal(storedSecrets.some(record => JSON.stringify(record).includes("sensitive value")), false);
    assert.notDeepEqual([...storedSecrets[0].iv], [...storedSecrets[1].iv]);

    await vault.lock();
    await assert.rejects(vault.secrets.get("text"), /locked/u);
    const reopened = makeCore({ logger, bus: { emit(name, detail) { events.push({ name, detail }); } } });
    assert.equal(await reopened.ready(), "locked");
    const metadataBeforeWrongPassword = database.records("metadata");
    await assert.rejects(reopened.unlock({ password: "wrong" }), /Invalid master password/u);
    assert.equal(reopened.status, "locked");
    assert.deepEqual(database.records("metadata"), metadataBeforeWrongPassword);
    await reopened.unlock({ password: "correct horse battery staple" });
    assert.equal(await reopened.secrets.get("text"), "sensitive value");
    await reopened.secrets.remove("text");
    assert.equal(await reopened.secrets.get("text"), undefined);
    assert.ok(events.some(event => event.name === "vault:status-changed" && event.detail.status === "unlocked"));
    assert.deepEqual(events.filter(event => event.name === "vault:changed"), [
        {name:"vault:changed", detail:{kind:"secret", action:"saved"}},
        {name:"vault:changed", detail:{kind:"secret", action:"saved"}},
        {name:"vault:changed", detail:{kind:"secret", action:"removed"}}
    ]);
});

test("Vault mutation notifications and diagnostics cannot turn committed writes into failures", async t => {
    // Preserve successful encrypted persistence when a mutation listener throws.
    const database = createIndexedDB();
    installEnvironment(database);
    const {logger: recordingLogger, calls: {warn: warning}} = await createThrowingLogger(t);
    const vault = createVault(undefined, {logger: recordingLogger, bus:{emit(name) {
        if (name === "vault:changed") throw new Error("private vault identifier");
    }}});
    await vault.ready();
    await vault.initialize({password:"synthetic master passphrase"});
    await vault.secrets.set("private-secret-name", "private secret value");
    assert.equal(await vault.secrets.get("private-secret-name"), "private secret value");
    await vault.secrets.remove("private-secret-name");
    assert.equal(await vault.secrets.has("private-secret-name"), false);
    const key = await vault.keys.create("private-key-name");
    assert.deepEqual(await vault.keys.getInfo(key.name), key);
    await vault.keys.remove(key.name);
    assert.equal(await vault.keys.has(key.name), false);
    assert.deepEqual(warning.mock.calls.map(call => call.arguments), Array(4).fill(["Vault: change notification failed"]));
});

test("secrets.has authenticates the exact name within an unlocked Identity scope", async () => {
    // Store one Secret, then verify boolean-only indexed lookup in every vault state.
    const database = createIndexedDB();
    installEnvironment(database);
    let dialogCalls = 0;
    const config = vaultConfig("page:x:/pages/preferences/vault-unlock.js");
    const vault = createVault(config, {config, dialog:{async open() { dialogCalls++; throw new Error("must not authenticate"); }}});

    await assert.rejects(vault.secrets.has("stored"), /locked/u);
    assert.equal(vault.status, "uninitialized");
    await vault.initialize({password:"synthetic master passphrase"});
    await vault.secrets.set("stored", {token:"private-value"});
    assert.strictEqual(await vault.secrets.has("stored"), true);
    assert.strictEqual(await vault.secrets.has("missing"), false);

    await vault.lock();
    await assert.rejects(vault.secrets.has("stored"), /locked/u);
    assert.equal(vault.status, "locked");
    assert.equal(dialogCalls, 0);
    await assert.rejects(() => vault.secrets.has(" "), /Secret name is required/u);
    await assert.rejects(() => vault.secrets.has(null), /Secret name is required/u);
    assert.equal(dialogCalls, 0);
});

test("Vault namespaces independent databases by normalized application base path", async () => {
    // The configured hosting prefix selects storage without changing the schema or Service API.
    const cases = [
        ["", "xshell-vault"],
        ["/admin", "/admin:xshell-vault"],
        ["/admin/", "/admin:xshell-vault"],
        ["/company/admin/", "/company/admin:xshell-vault"],
        ["/encoded%20path/", "/encoded%2520path:xshell-vault"]
    ];
    for (const [basePath, name] of cases) {
        const database = createIndexedDB();
        installEnvironment(database);
        const vault = makeCore({logger, config:{app:{basePath}}});
        assert.equal(await vault.ready(), "uninitialized");
        assert.deepEqual(database.opens, [{name, version:5}]);
        assert.equal(database.hasIndex("secrets", "name"), true);
    }
    assert.notEqual(cases[1][1], cases[3][1]);
});

test("Vault rejects a damaged database without replacing records or creating stores", async () => {
    const metadata = {id:"vault", version:2};
    const database = createIndexedDB({version:1, stores:{metadata:{records:[metadata]}}});
    installEnvironment(database);
    const vault = makeCore({logger});

    await assert.rejects(vault.ready(), /incompatible storage version/u);
    assert.deepEqual(database.records("metadata"), [metadata]);
    assert.deepEqual(Object.keys(database.schema()), ["metadata"]);
});

test("secrets.get transparently shares one configured authentication dialog and resumes each caller", async () => {
    const database = createIndexedDB();
    installEnvironment(database);
    const config = vaultConfig("page:x:/pages/preferences/vault-unlock.js", "page:x:/pages/preferences/vault.js");
    let vault;
    const calls = [];
    const dialog = {
        async open(options) {
            calls.push(options);
            await vault.unlock({password:"synthetic master passphrase"});
            return {unlocked:true};
        }
    };
    vault = createVault(config, {config, dialog});
    assert.equal(vault.options.pageManager, "page:x:/pages/preferences/vault.js");
    await vault.ready();
    await vault.initialize({password:"synthetic master passphrase"});
    await vault.secrets.set("first", "one");
    await vault.secrets.set("second", "two");
    assert.equal(await vault.secrets.get("first"), "one");
    assert.deepEqual(calls, []);
    await vault.lock();

    assert.deepEqual(await Promise.all([vault.secrets.get("first"), vault.secrets.get("second")]), ["one", "two"]);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].href, "page:x:/pages/preferences/vault-unlock.js");
    assert.ok(calls[0].context.vaultGeneration instanceof AbortSignal);
});

test("secrets.get distinguishes authentication cancellation, retries later, and honors non-interactive policy", async () => {
    const database = createIndexedDB();
    installEnvironment(database);
    const config = vaultConfig("page:x:/pages/preferences/vault-unlock.js");
    let opens = 0;
    const opened = Promise.withResolvers();
    const release = Promise.withResolvers();
    const vault = createVault(config, {config, dialog:{async open() {
        opens++;
        opened.resolve();
        await release.promise;
        return null;
    }}});
    await vault.ready();
    await vault.initialize({password:"synthetic master passphrase"});
    await vault.secrets.set("token", "value");
    await vault.lock();

    const pending = Promise.allSettled([vault.secrets.get("token"), vault.secrets.get("token")]);
    await opened.promise;
    try { await assert.rejects(vault.secrets.get("token", {interactive:false}), /locked/u); }
    finally { release.resolve(); }
    const cancelled = await pending;
    assert.equal(opens, 1);
    assert.ok(cancelled.every(result => result.status === "rejected" && result.reason.name === "AbortError"));
    await assert.rejects(vault.secrets.get("token"), error => error.name === "AbortError");
    assert.equal(opens, 2, "a later request starts a fresh authentication attempt");
    await assert.rejects(vault.secrets.get("token", {interactive:false}), /locked/u);
    assert.equal(opens, 2);

    const disabled = createVault(vaultConfig(), {dialog:{async open() { throw new Error("must not open"); }}});
    assert.equal(await disabled.ready(), "locked");
    await assert.rejects(disabled.secrets.get("token"), /locked/u);
});

test("secrets.get supports dialog initialization without creating a missing secret and preserves dialog load failures", async () => {
    const database = createIndexedDB();
    installEnvironment(database);
    const config = vaultConfig("page:x:/pages/preferences/vault-unlock.js");
    let vault;
    let received;
    vault = createVault(config, {config, dialog:{async open(options) {
        received = options;
        await vault.initialize({password:"synthetic master passphrase"});
        return {unlocked:true};
    }}});
    assert.equal(await vault.secrets.get("missing"), undefined);
    assert.ok(received.context.vaultGeneration instanceof AbortSignal);
    assert.equal(JSON.stringify(received).includes("synthetic master passphrase"), false);

    await vault.lock();
    const failure = new Error("Authentication Page could not be loaded.");
    const failing = createVault(config, {config, dialog:{async open() { throw failure; }}});
    assert.equal(await failing.ready(), "locked");
    await assert.rejects(failing.secrets.get("missing"), error => error === failure);
});

test("secret metadata tracks timestamps, revisions, and encrypted descriptions", async () => {
    const database = createIndexedDB();
    installEnvironment(database);
    const vault = makeCore({logger});
    await vault.ready();
    await vault.initialize({ password: "synthetic master passphrase" });

    const NativeDate = Date;
    let now = Date.parse("2026-11-17T10:00:00.000Z");
    class ControlledDate extends NativeDate {
        constructor(...args) { super(...(args.length ? args : [now])); }
        static now() { return now; }
    }
    setGlobal("Date", ControlledDate);

    await vault.secrets.set("api-token", "first", { label:"Production token", description: "Production API token" });
    const originalInfo = await vault.secrets.getInfo("api-token");
    const originalRecord = database.records("secrets")[0];
    assert.deepEqual(originalInfo, {
        id:originalRecord.id,
        identityId:ownerId,
        name:"api-token",
        label:"Production token",
        description:"Production API token",
        createdAt:"2026-11-17T10:00:00.000Z",
        modifiedAt:"2026-11-17T10:00:00.000Z",
        lastUsedAt:null,
        revision:1
    });
    assert.match(originalInfo.id, UUID_PATTERN);
    assert.equal(await vault.secrets.get("api-token"), "first", "secrets.get() continues to return only the decrypted value");
    assert.equal(JSON.stringify(originalRecord).includes("Production API token"), false);
    assert.equal(JSON.stringify(originalRecord).includes("Production token"), false);
    assert.deepEqual(Object.keys(originalRecord).sort(), ["authenticatedName", "ciphertext", "createdAt", "description", "id", "identityId", "iv", "label", "lastUsedAt", "modifiedAt", "name", "revision", "version"]);

    now = Date.parse("2026-11-17T10:05:00.000Z");
    await vault.secrets.set("api-token", "first");
    const preservedRecord = database.records("secrets")[0];
    assert.deepEqual(preservedRecord.description, originalRecord.description, "omitted descriptions are not re-encrypted");
    assert.deepEqual(await vault.secrets.getInfo("api-token"), {
        ...originalInfo,
        modifiedAt:"2026-11-17T10:05:00.000Z",
        lastUsedAt:originalInfo.createdAt,
        revision:2
    });

    now = Date.parse("2026-11-17T10:10:00.000Z");
    await vault.secrets.set("api-token", "first", { description: "Rotated token" });
    assert.deepEqual(await vault.secrets.getInfo("api-token"), {
        ...originalInfo,
        description:"Rotated token",
        modifiedAt:"2026-11-17T10:10:00.000Z",
        lastUsedAt:originalInfo.createdAt,
        revision:3
    });
    assert.deepEqual(await vault.secrets.list(), [await vault.secrets.getInfo("api-token")]);

    database.failNextPut("secrets");
    await assert.rejects(vault.secrets.set("api-token", "failed update"), /Injected put failure/u);
    assert.equal((await vault.secrets.getInfo("api-token")).revision, 3, "a failed write does not persist a revision increment");
    assert.equal(await vault.secrets.get("api-token"), "first");

    const invalid = database.records("secrets")[0];
    for (const revision of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
        database.putRecord("secrets", {...invalid, revision});
        await assert.rejects(vault.secrets.getInfo("api-token"), /positive safe integer/u);
        await assert.rejects(vault.secrets.set("api-token", "invalid revision update"), /positive safe integer/u);
        assert.equal(database.records("secrets")[0].revision, revision);
    }
    database.putRecord("secrets", {...invalid, revision:Number.MAX_SAFE_INTEGER});
    await assert.rejects(vault.secrets.set("api-token", "overflow update"), /maximum safe integer/u);
    assert.equal(database.records("secrets")[0].revision, Number.MAX_SAFE_INTEGER);

    await vault.secrets.remove("api-token");
    now = Date.parse("2026-11-17T10:20:00.000Z");
    await vault.secrets.set("api-token", "recreated");
    const recreated = await vault.secrets.getInfo("api-token");
    assert.deepEqual(recreated, {
        id:recreated.id,
        identityId:ownerId,
        name:"api-token",
        label:"",
        description:"",
        createdAt:"2026-11-17T10:20:00.000Z",
        modifiedAt:"2026-11-17T10:20:00.000Z",
        lastUsedAt:null,
        revision:1
    });
    assert.match(recreated.id, UUID_PATTERN);
    assert.notEqual(recreated.id, originalInfo.id);
});

test("concurrent secret updates serialize revision increments", async () => {
    const database = createIndexedDB();
    installEnvironment(database);
    const vault = makeCore({logger});
    await vault.ready();
    await vault.initialize({ password: "synthetic master passphrase" });
    await vault.secrets.set("api-token", "first");

    await Promise.all([
        vault.secrets.set("api-token", "second"),
        vault.secrets.set("api-token", "third"),
        vault.secrets.set("api-token", "fourth")
    ]);

    assert.equal((await vault.secrets.getInfo("api-token")).revision, 4);
    assert.equal(database.records("secrets")[0].revision, 4);
});

test("Secret updates preserve the immutable name, UUID, and authenticated name", async () => {
    const database = createIndexedDB();
    installEnvironment(database);
    const vault = makeCore({logger});
    await vault.ready();
    await vault.initialize({ password:"synthetic master passphrase" });

    const NativeDate = Date;
    let now = Date.parse("2026-11-17T11:00:00.000Z");
    class ControlledDate extends NativeDate {
        constructor(...args) { super(...(args.length ? args : [now])); }
        static now() { return now; }
    }
    setGlobal("Date", ControlledDate);

    await vault.secrets.set("token", "value", {description:"Primary token"});
    const created = await vault.secrets.getInfo("token");
    assert.match(created.id, UUID_PATTERN);
    assert.equal(created.label, "");

    now += 60_000;
    await vault.secrets.set("token", "value", {label:"Readable token"});
    assert.equal((await vault.secrets.getInfo("token")).id, created.id);
    now += 60_000;
    await vault.secrets.set("token", "value");
    assert.equal((await vault.secrets.getInfo("token")).label, "Readable token");
    now += 60_000;
    await vault.secrets.set("token", "value", {label:""});
    assert.equal((await vault.secrets.getInfo("token")).label, "");

    const [before] = database.records("secrets");
    now += 60_000;
    await vault.secrets.set("token", "updated", {description:"New description"});
    const updated = await vault.secrets.getInfo("token");
    const [after] = database.records("secrets");
    assert.deepEqual(updated, {...created, description:"New description", modifiedAt:"2026-11-17T11:04:00.000Z", revision:5});
    assert.equal(await vault.secrets.get("token"), "updated");
    assert.deepEqual(after.authenticatedName, before.authenticatedName);
    assert.equal(vault.secrets.rename, undefined);
    await assert.rejects(vault.secrets.set("managed", "value", {id:"caller-id"}), /unknown property/u);
});

test("Vault reports legacy resource names without rewriting or deleting records", async () => {
    const database = createIndexedDB();
    installEnvironment(database);
    const vault = createVault();
    const password = "synthetic master passphrase";
    await vault.initialize({password});
    await vault.secrets.set("token-2", "value");
    await vault.keys.create("token-2");
    await vault.certificates.import("token-2", Uint8Array.of(1), {type:"public", format:"der", fileName:"Original File.der"});
    const stores = ["secrets", "keys", "certificates"];
    const originals = stores.map(store => database.records(store)[0]);
    const metadata = database.records("metadata");
    const legacyNames = ["old:secret", "Old Key", "old_cert"];
    for (const [index, store] of stores.entries()) {
        database.putRecord(store, {...originals[index], name:legacyNames[index]});
        await assert.rejects(vault[store].list(), {code:"vault-resource-name-incompatible"});
        database.putRecord(store, originals[index]);
    }
    for (const [index, store] of stores.entries()) {
        const original = originals[index];
        const incompatible = {...original, name:legacyNames[index]};
        database.putRecord(store, incompatible);
        installEnvironment(database);
        const restarted = createVault();
        await assert.rejects(restarted.ready(), {code:"vault-resource-name-incompatible"});
        assert.deepEqual(database.records(store), [incompatible]);
        assert.deepEqual(database.records("metadata"), metadata);
        database.putRecord(store, original);
    }
    const compatible = createVault();
    await compatible.ready();
    await compatible.unlock({password});
    for (const [index, store] of stores.entries()) {
        const {id, name} = await compatible[store].getInfo("token-2");
        assert.deepEqual({id, name}, {id:originals[index].id, name:"token-2"});
    }
});

test("concurrent creation uses one unique name and monotonic revisions", async () => {
    const database = createIndexedDB();
    installEnvironment(database);
    const vault = makeCore({logger});
    await vault.ready();
    await vault.initialize({ password:"synthetic master passphrase" });

    await Promise.all([
        vault.secrets.set("shared", "first"),
        vault.secrets.set("shared", "second"),
        vault.secrets.set("shared", "third")
    ]);

    const matches = (await vault.secrets.list()).filter(item => item.name === "shared");
    assert.equal(matches.length, 1);
    assert.match(matches[0].id, UUID_PATTERN);
    assert.equal(matches[0].revision, 3);
});

test("multiple PRF passkeys wrap the same DEK without re-encrypting secrets", async () => {
    const database = createIndexedDB();
    const webauthn = installEnvironment(database, createWebAuthn());
    const events = [];
    const vault = makeCore({logger, bus:{emit(name, detail) { events.push({name, detail}); }}});
    await vault.ready();
    await vault.initialize({ password: "synthetic master passphrase" });
    await vault.secrets.set("token", { value: "unchanged" });
    const encryptedSecret = database.records("secrets")[0];

    const laptop = await vault.passkeys.add({ id: "work-laptop", label: "Laptop", password: "synthetic master passphrase", description: "Work computer" });
    const phone = await vault.passkeys.add({ id: "phone-2", password: "synthetic master passphrase" });
    assert.equal(laptop.id, "work-laptop");
    assert.equal(phone.id, "phone-2");
    assert.equal(webauthn.calls.create.length, 2);
    assert.equal(webauthn.calls.get.length, 2, "registration without PRF output must obtain an assertion");
    assert.deepEqual(await vault.passkeys.list(), [
        { id: laptop.id, label: "Laptop", description: "Work computer", createdAt: laptop.createdAt, modifiedAt:laptop.createdAt, lastUsedAt:null,
            revision:1, registration:laptop.registration },
        { id: phone.id, label: "", description: "", createdAt: phone.createdAt, modifiedAt:phone.createdAt, lastUsedAt:null,
            revision:1, registration:phone.registration }
    ]);
    assert.deepEqual([laptop.modifiedAt, laptop.revision, phone.modifiedAt, phone.revision], [laptop.createdAt, 1, phone.createdAt, 1]);
    assert.deepEqual(database.records("secrets")[0], encryptedSecret);

    const [laptopRegistration, phoneRegistration] = database.records("passkeys");
    assert.deepEqual(Object.keys(laptopRegistration).sort(),
        ["createdAt", "credentialId", "description", "id", "label", "lastUsedAt", "modifiedAt", "prfSalt", "revision", "version", "wrappedDek"]);
    const credentialIds = [...webauthn.credentials.keys()];
    assert.deepEqual([laptopRegistration.credentialId, phoneRegistration.credentialId], credentialIds);
    assert.deepEqual(webauthn.calls.create[0].publicKey.excludeCredentials, []);
    assert.deepEqual(webauthn.calls.create[1].publicKey.excludeCredentials.map(item => base64url(item.id)), [credentialIds[0]]);
    assert.deepEqual(webauthn.calls.get.map(({publicKey}) => publicKey.allowCredentials.map(item => base64url(item.id))),
        credentialIds.map(id => [id]));
    assert.equal(webauthn.calls.create[0].publicKey.authenticatorSelection.userVerification, "required");
    const [laptopUser, phoneUser] = webauthn.calls.create.map(({publicKey}) => publicKey.user);
    assert.deepEqual(phoneUser, {...laptopUser, displayName:phone.id});
    assert.equal(laptopUser.displayName, laptop.label);
    assert.equal(phoneRegistration.label, "");
    assert.notDeepEqual(laptopRegistration.prfSalt, phoneRegistration.prfSalt);
    assert.notDeepEqual(laptopRegistration.wrappedDek.ciphertext, phoneRegistration.wrappedDek.ciphertext);

    // Verify that the persisted wrappings use the credential ID for HKDF and AES-GCM.
    const metadata = database.records("metadata")[0];
    const encoder = new TextEncoder();
    const rawKeys = [];
    for (const {credentialId, wrappedDek} of [laptopRegistration, phoneRegistration]) {
        const material = await crypto.subtle.importKey("raw", webauthn.credentials.get(credentialId), "HKDF", false, ["deriveKey"]);
        const key = await crypto.subtle.deriveKey({
            name:"HKDF", hash:"SHA-256", salt:metadata.user.id, info:encoder.encode(`xshell-vault:v2:passkey-kek:${credentialId}`)
        }, material, {name:"AES-GCM", length:256}, false, ["decrypt"]);
        rawKeys.push(await crypto.subtle.decrypt({
            name:"AES-GCM", iv:wrappedDek.iv, additionalData:encoder.encode(`xshell-vault:v2:wrapped-dek:passkey:${metadata.vaultId}:${credentialId}`)
        }, key, wrappedDek.ciphertext));
    }
    assert.deepEqual(rawKeys[0], rawKeys[1]);

    await assert.rejects(vault.passkeys.update(laptop.id, { id: "new-id", label: "Renamed" }), /metadata/u);
    await assert.rejects(vault.passkeys.update(laptop.id, {revision:42}), /metadata/u);
    await vault.passkeys.update(laptop.id, { label: "Workstation" });
    const updatedLabel = (await vault.passkeys.list()).find(item => item.id === laptop.id);
    assert.ok(Date.parse(updatedLabel.modifiedAt) >= Date.parse(laptop.createdAt));
    assert.deepEqual(updatedLabel, {...laptop, label:"Workstation", modifiedAt:updatedLabel.modifiedAt, revision:2});
    await vault.passkeys.update(laptop.id, { description: "Primary workstation" });
    const updatedLaptop = database.records("passkeys").find(item => item.id === laptop.id);
    assert.deepEqual(updatedLaptop, {...laptopRegistration, label:"Workstation", description:"Primary workstation",
        modifiedAt:updatedLaptop.modifiedAt, revision:3});
    assert.deepEqual((await vault.passkeys.list()).find(item => item.id === laptop.id),
        {...updatedLabel, description:"Primary workstation", modifiedAt:updatedLaptop.modifiedAt, revision:3});

    await vault.passkeys.update(laptop.id, {label:""});
    const cleared = (await vault.passkeys.list()).find(item => item.id === laptop.id);
    assert.deepEqual(cleared, {...updatedLabel, label:"", description:"Primary workstation", modifiedAt:cleared.modifiedAt, revision:4});

    const clock = installClock(Date.parse("2027-01-01T10:15:05.321Z"));
    await vault.lock();
    await vault.unlockWithPasskey({ id: laptop.id });
    const firstUse = new Date().toISOString();
    assert.deepEqual((await vault.passkeys.list()).map(item => item.lastUsedAt), [firstUse, null]);
    const laptopRequest = webauthn.calls.get.at(-1).publicKey;
    assert.deepEqual(laptopRequest.allowCredentials.map(item => base64url(item.id)), [laptopRegistration.credentialId]);
    assert.deepEqual(laptopRequest.extensions.prf.eval.first, laptopRegistration.prfSalt);
    assert.deepEqual(await vault.secrets.get("token"), { value: "unchanged" });
    await vault.lock();
    clock.advance(60_000);
    webauthn.selectedId = phoneRegistration.credentialId;
    await vault.unlockWithPasskey();
    assert.deepEqual(await vault.secrets.get("token"), { value: "unchanged" });
    assert.deepEqual((await vault.passkeys.list()).map(item => item.lastUsedAt), [firstUse, new Date().toISOString()]);
    const lastRequest = webauthn.calls.get.at(-1).publicKey;
    assert.deepEqual(lastRequest.allowCredentials.map(item => base64url(item.id)), credentialIds);
    assert.deepEqual(lastRequest.extensions.prf.evalByCredential, {
        [laptopRegistration.credentialId]: {first:laptopRegistration.prfSalt},
        [phoneRegistration.credentialId]: {first:phoneRegistration.prfSalt}
    });
    assert.equal(lastRequest.userVerification, "required");

    await vault.passkeys.remove(laptop.id);
    assert.deepEqual(events.filter(event => event.name === "vault:changed" && event.detail.kind === "passkey"), [
        {name:"vault:changed", detail:{kind:"passkey", action:"saved"}},
        {name:"vault:changed", detail:{kind:"passkey", action:"saved"}},
        {name:"vault:changed", detail:{kind:"passkey", action:"saved"}},
        {name:"vault:changed", detail:{kind:"passkey", action:"saved"}},
        {name:"vault:changed", detail:{kind:"passkey", action:"saved"}},
        {name:"vault:changed", detail:{kind:"passkey", action:"removed"}}
    ]);
    assert.deepEqual((await vault.passkeys.list()).map(item => item.id), [phone.id]);
    assert.deepEqual(database.records("secrets")[0], {...encryptedSecret, lastUsedAt:new Date().toISOString()});
    await vault.lock();
    await assert.rejects(vault.unlockWithPasskey({ id: laptop.id }), /not registered/u);
    await vault.unlockWithPasskey({ id: phone.id });
    assert.deepEqual(await vault.secrets.get("token"), { value: "unchanged" });
    await vault.lock();
    const registrationBeforePassword = await vault.passkeys.list();
    clock.advance(60_000);
    await vault.unlock({ password: "synthetic master passphrase" });
    assert.deepEqual(await vault.passkeys.list(), registrationBeforePassword);
    assert.deepEqual(await vault.secrets.get("token"), { value: "unchanged" });
});

test("incompatible passkey records are rejected without rewriting them", async () => {
    const database = createIndexedDB();
    installEnvironment(database, createWebAuthn({registrationResult:true}));
    const vault = new Vault();
    const password = "synthetic master passphrase";
    await vault.initialize({password});
    const {id} = await vault.passkeys.add({id:"old", label:"Old passkey", password});
    const [fresh] = database.records("passkeys");
    await vault.lock();
    for (const field of ["lastUsedAt", "modifiedAt", "revision"]) {
        const { [field]: omitted, ...old } = fresh;
        database.putRecord("passkeys", old);
        await assert.rejects(vault.passkeys.list(), /damaged|revision metadata/u);
        await assert.rejects(vault.unlockWithPasskey({id}), /damaged|revision metadata/u);
        assert.deepEqual(database.records("passkeys"), [old]);
    }
});

test("passkey enrollment validates application IDs and passwords before prompting", async () => {
    const database = createIndexedDB();
    const webauthn = installEnvironment(database, createWebAuthn({ registrationResult: true }));
    const vault = makeCore({logger});
    const options = {id:"security-key-2", label:"Security key", password:"synthetic master passphrase"};
    await vault.initialize({ password: options.password });

    for (const id of [undefined, "", " ", "Upper-case", "under_score", "two words", "café", "-leading", "trailing-", "two--hyphens", "line\n", 23]) {
        await assert.rejects(vault.passkeys.add({ ...options, id }), /non-empty slug/u);
    }
    for (const label of [null, 1, undefined]) {
        await assert.rejects(vault.passkeys.add({...options, label}), /Passkey label must be a string/u);
    }
    await assert.rejects(vault.passkeys.add({ ...options, password:"wrong password" }), /Invalid master password/u);
    assert.equal(webauthn.calls.create.length, 0);

    await vault.passkeys.add(options);
    await assert.rejects(vault.passkeys.add({ ...options, label:"Duplicate" }), /ID 'security-key-2' is already in use/u);
    assert.equal(webauthn.calls.create.length, 1);
    assert.equal(database.records("passkeys").length, 1);
});

for (const duplicate of ["id", "credentialId"]) {
    test(`passkey enrollment checks duplicate ${duplicate} when concurrent registrations commit`, async () => {
        const database = createIndexedDB();
        const webauthn = installEnvironment(database, createWebAuthn({ registrationResult: true }));
        const vault = makeCore({logger});
        const otherTab = makeCore({logger});
        const options = {id:"security-key", label:"First tab", password:"synthetic master passphrase"};
        await vault.initialize({ password: options.password });
        await otherTab.unlock({ password: options.password });

        // Let the second registration commit while the first is still awaiting WebAuthn.
        const started = Promise.withResolvers();
        const resume = Promise.withResolvers();
        const create = webauthn.credentialsContainer.create;
        let first = true;
        let credential;
        webauthn.credentialsContainer.create = async request => {
            if (first) {
                first = false;
                started.resolve();
                await resume.promise;
                return duplicate === "credentialId" ? credential : create(request);
            }
            credential = await create(request);
            return credential;
        };
        const pending = vault.passkeys.add(options);
        const rejected = assert.rejects(pending, duplicate === "id" ? /ID 'security-key' is already in use/u : /already registered/u);
        await started.promise;
        const winner = await otherTab.passkeys.add({ ...options, id:duplicate === "id" ? options.id : "backup-key", label:"Second tab" });
        resume.resolve();
        await rejected;
        assert.deepEqual(await vault.passkeys.list(), [winner]);
        assert.equal(database.records("passkeys").length, 1);
    });
}

test("passkey enrollment rejects missing passwords, unsupported PRF, missing PRF output, and cancellation", async () => {
    const database = createIndexedDB();
    const unsupported = installEnvironment(database, createWebAuthn({ registrationEnabled: false }));
    const vault = makeCore({logger});
    await vault.ready();
    await vault.initialize({ password: "synthetic master passphrase" });

    await assert.rejects(vault.passkeys.add({ id: "no-password", label: "No password" }), /master password/u);
    assert.equal(unsupported.calls.create.length, 0);
    await assert.rejects(vault.passkeys.add({ id: "unsupported", label: "Unsupported", password: "synthetic master passphrase" }), /does not support.*PRF/u);
    assert.deepEqual(await vault.passkeys.list(), []);

    const missing = createWebAuthn({ registrationEnabled: true, assertionResult: false });
    setGlobal("navigator", { credentials: missing.credentialsContainer });
    await assert.rejects(vault.passkeys.add({ id: "missing-result", label: "Missing result", password: "synthetic master passphrase" }), /did not return.*PRF/u);
    assert.deepEqual(await vault.passkeys.list(), []);

    const cancelled = createWebAuthn();
    cancelled.createError = new DOMException("Cancelled", "NotAllowedError");
    setGlobal("navigator", { credentials: cancelled.credentialsContainer });
    await assert.rejects(vault.passkeys.add({ id: "cancelled", label: "Cancelled", password: "synthetic master passphrase" }), /cancelled, timed out/u);
    assert.deepEqual(await vault.passkeys.list(), []);
});

test("passkey unlocking rejects cancellation, unexpected credentials, missing output, and incorrect PRF material", async () => {
    const database = createIndexedDB();
    const webauthn = installEnvironment(database, createWebAuthn());
    const vault = makeCore({logger});
    await vault.ready();
    await vault.initialize({ password: "synthetic master passphrase" });
    await vault.secrets.set("token", "value");
    const registration = await vault.passkeys.add({ id: "laptop", label: "Laptop", password: "synthetic master passphrase" });
    const [{credentialId}] = database.records("passkeys");
    await vault.lock();

    webauthn.getError = new DOMException("Cancelled", "NotAllowedError");
    await assert.rejects(vault.unlockWithPasskey({ id: registration.id }), /cancelled, timed out/u);
    assert.equal(vault.status, "locked");
    webauthn.getError = null;

    webauthn.selectedId = base64url(Uint8Array.from([99, 98, 97]));
    await assert.rejects(vault.unlockWithPasskey({ id: registration.id }), /not registered/u);
    webauthn.selectedId = null;

    const originalOutput = webauthn.credentials.get(credentialId);
    webauthn.credentials.set(credentialId, new Uint8Array(32).fill(255));
    await assert.rejects(vault.unlockWithPasskey({ id: registration.id }), /could not unlock/u);
    webauthn.credentials.set(credentialId, originalOutput);

    const missing = createWebAuthn({ assertionResult: false });
    missing.credentials.set(credentialId, originalOutput);
    setGlobal("navigator", { credentials: missing.credentialsContainer });
    await assert.rejects(vault.unlockWithPasskey({ id: registration.id }), /did not return.*PRF/u);
    assert.equal(vault.status, "locked");
});

test("locking invalidates in-flight password unlock and encrypted writes", async () => {
    const database = createIndexedDB();
    installEnvironment(database);
    const vault = makeCore({logger});
    await vault.ready();
    await vault.initialize({ password: "synthetic master passphrase" });
    await vault.lock();

    const unlocking = vault.unlock({ password: "synthetic master passphrase" });
    await vault.lock();
    await assert.rejects(unlocking, /locked during unlocking/u);
    assert.equal(vault.status, "locked");
    await vault.unlock({ password: "synthetic master passphrase" });

    const nativeCrypto = globalThis.crypto;
    let releaseEncryption;
    let encryptionStarted;
    const started = new Promise(resolve => { encryptionStarted = resolve; });
    const gate = new Promise(resolve => { releaseEncryption = resolve; });
    const subtle = new Proxy(nativeCrypto.subtle, {
        get(target, property) {
            if (property === "encrypt") {
                return async (...args) => {
                    encryptionStarted();
                    await gate;
                    return target.encrypt(...args);
                };
            }
            const value = Reflect.get(target, property, target);
            return typeof value === "function" ? value.bind(target) : value;
        }
    });
    setGlobal("crypto", {
        subtle,
        randomUUID() { return nativeCrypto.randomUUID(); },
        getRandomValues(value) { return nativeCrypto.getRandomValues(value); }
    });

    const writing = vault.secrets.set("late", "must not persist");
    await started;
    await vault.lock();
    releaseEncryption();
    await assert.rejects(writing, /locked during the operation/u);
    assert.equal(database.records("secrets").some(record => record.id === "late"), false);
});

test("locking during an in-flight secrets.get never returns the decrypted value", async () => {
    const database = createIndexedDB();
    installEnvironment(database);
    const vault = makeCore({logger});
    await vault.ready();
    await vault.initialize({password:"synthetic master passphrase"});
    await vault.secrets.set("token", "must not return");

    const nativeCrypto = globalThis.crypto;
    let releaseDecryption;
    let decryptionStarted;
    const started = new Promise(resolve => { decryptionStarted = resolve; });
    const gate = new Promise(resolve => { releaseDecryption = resolve; });
    const subtle = new Proxy(nativeCrypto.subtle, {
        get(target, property) {
            if (property === "decrypt") {
                return async (...args) => {
                    decryptionStarted();
                    await gate;
                    return target.decrypt(...args);
                };
            }
            const value = Reflect.get(target, property, target);
            return typeof value === "function" ? value.bind(target) : value;
        }
    });
    setGlobal("crypto", {subtle, randomUUID() { return nativeCrypto.randomUUID(); }, getRandomValues(value) { return nativeCrypto.getRandomValues(value); }});

    const reading = vault.secrets.get("token");
    await started;
    await vault.lock();
    releaseDecryption();
    await assert.rejects(reading, /locked during the operation/u);
});

for (const interruption of ["locking", "a changed password wrapper"]) {
    test(`${interruption} during passkey registration prevents it from committing`, {timeout:10_000}, async () => {
        const database = createIndexedDB();
        const started = Promise.withResolvers(), proceed = Promise.withResolvers();
        const webauthn = createWebAuthn({registrationResult:true});
        const nativeCreate = webauthn.credentialsContainer.create;
        webauthn.credentialsContainer.create = async options => {
            started.resolve();
            await proceed.promise;
            return nativeCreate(options);
        };
        installEnvironment(database, webauthn);
        const vault = makeCore({logger});
        const password = "synthetic master passphrase";
        await vault.initialize({password});

        const locking = interruption === "locking";
        const rejection = assert.rejects(vault.passkeys.add({id:"interrupted", label:"Interrupted", password}),
            locking ? /locked during the operation/u : /password metadata changed during enrollment/u);
        await started.promise;
        if (locking) vault.lock();
        else {
            // Change only one KDF parameter, without invalidating the in-memory session.
            const [metadata] = database.records("metadata");
            metadata.password.kdf.iterations++;
            database.putRecord("metadata", metadata);
        }
        proceed.resolve();
        await rejection;
        assert.deepEqual(database.records("passkeys"), []);
        assert.equal(vault.status, locking ? "locked" : "unlocked");
    });
}

test("Vault options are immutable, defaulted, and validated independently", async () => {
    installEnvironment(createIndexedDB());
    const defaults = new Vault({logger});
    assert.deepEqual(defaults.options, {pageUnlock:null, pageManager:null});
    const validator = new JsonValidator();
    for (const options of [{idleLockMinutes:15}, {maxSessionMinutes:60}, {sessionMinutes:60}]) {
        assert.throws(() => new Vault({logger}, options), /unknown option/u);
        assert.equal(validator.validate(options, Vault.optionsSchema).valid, false);
    }
    for (const page of ["page:", " "]) {
        assert.throws(() => new Vault({logger}, {pageUnlock:page}), /Page resource reference/u);
        assert.throws(() => new Vault({logger}, {pageManager:page}), /Page resource reference/u);
    }
    const configured = {pageUnlock:"/_assets/x/pages/preferences/vault-unlock.js",
        pageManager:"page:x:/pages/preferences/vault.js"};
    const vault = new Vault({logger, config:{app:{basePath:"/configured"}}}, configured);
    assert.deepEqual(vault.options, configured);
    configured.pageUnlock = null;
    assert.equal(vault.options.pageUnlock, "/_assets/x/pages/preferences/vault-unlock.js");
    assert.ok(Object.isFrozen(vault.options));
    await Promise.all([defaults.ready(), vault.ready()]);
});

test("The WebAuthn adapter returns cloneable identity and PRF data only, and clears native PRF bytes", async () => {
    const nativeOutput = new Uint8Array(32).fill(42);
    const credential = {
        rawId: Uint8Array.of(1, 2, 3).buffer,
        id: "unused",
        response: {clientDataJSON:new ArrayBuffer(16)},
        getClientExtensionResults() { return {prf:{enabled:true, results:{first:nativeOutput.buffer}}, other:{}}; }
    };
    const request = {publicKey:{challenge:Uint8Array.of(1), userVerification:"required"}};
    setGlobal("isSecureContext", true);
    setGlobal("navigator", {credentials:{
        async create(options) { assert.equal(options, request); return credential; },
        async get(options) { assert.equal(options, request); return credential; }
    }});
    vaultAuthentication.requireSupport(true);
    const expected = {rawId:Uint8Array.of(1, 2, 3), prfOutput:new Uint8Array(32).fill(42)};
    assert.deepEqual(structuredClone(await vaultAuthentication.create(request)), {...expected, prfEnabled:true});
    assert.deepEqual(nativeOutput, new Uint8Array(32));
    nativeOutput.fill(42);
    assert.deepEqual(structuredClone(await vaultAuthentication.get(request)), expected);
    assert.deepEqual(nativeOutput, new Uint8Array(32));
    setGlobal("isSecureContext", false);
    assert.throws(() => vaultAuthentication.requireSupport(true), /secure context/u);
});

test("Authentication stays in memory; reopening discovers metadata without authentication or storage changes", async () => {
    const database = createIndexedDB();
    const webauthn = installEnvironment(database);
    const password = "synthetic master passphrase";
    installClock(Date.parse("2026-11-17T10:05:01.153Z"));
    const source = makeCore({logger});
    await source.initialize({password});
    await source.secrets.set("token", "value");
    await source.passkeys.add({id:"laptop", label:"Laptop", password});

    // Keep the original session active while a second instance opens the same storage.
    const wrapRequests = [];
    interceptCrypto({
        deriveKey(derive, ...args) { wrapRequests.push(args[0].name); return derive(...args); }
    });
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
    originalDescriptors.set("sessionStorage", descriptor);
    let reads = 0;
    Object.defineProperty(globalThis, "sessionStorage", {configurable:true, get() {
        reads++;
        throw new Error("Vault must not consult Web Storage.");
    }});
    const snapshot = () => Object.fromEntries(Object.keys(database.schema()).map(store => [store, database.records(store)]));
    const before = snapshot();
    const browserCalls = copy(webauthn.calls);
    const reopened = makeCore({logger});
    assert.equal(await reopened.ready(), "locked");
    assert.equal(reopened.sessionExpiresAt, null);
    await assert.rejects(reopened.secrets.get("token"), /locked/u);
    assert.deepEqual(wrapRequests, []);
    assert.deepEqual(webauthn.calls, browserCalls);
    assert.deepEqual(snapshot(), before);
    assert.equal(await source.secrets.get("token"), "value");

    await reopened.unlock({password});
    assert.equal(await reopened.secrets.get("token"), "value");
    const locking = reopened.lock();
    assert.equal(locking, undefined); // Core locking is immediate; the public Service waits for an acknowledgement.
    assert.equal(reopened.status, "locked");
    assert.equal(reopened.sessionExpiresAt, null);
    await locking;
    await reopened.unlockWithPasskey({id:"laptop"});
    assert.equal(await reopened.secrets.get("token"), "value");
    const lastUsedAt = new Date().toISOString();
    assert.deepEqual(snapshot(), {...before, secrets:[{...before.secrets[0], lastUsedAt}], passkeys:[{...before.passkeys[0], lastUsedAt}]});
    assert.deepEqual(wrapRequests, ["PBKDF2", "HKDF"]);
    assert.equal(reads, 0);
});

function interceptCrypto(overrides) {
    // Let tests observe or suspend native cryptographic operations.
    const native = crypto;
    const subtle = new Proxy(native.subtle, {
        get(target, name) {
            const method = target[name].bind(target);
            return Object.hasOwn(overrides, name) ? (...args) => overrides[name](method, ...args) : method;
        }
    });
    setGlobal("crypto", {subtle, randomUUID:native.randomUUID.bind(native), getRandomValues:native.getRandomValues.bind(native)});
}

function keyRecordPurpose(record, field) {
    // Construct AAD independently to inspect the encrypted records and manually build fixtures.
    const {id, identityId, algorithm, namedCurve, modulusLength, hash, publicKey, fingerprint} = record;
    const parameters = namedCurve ? [namedCurve] : modulusLength ? [modulusLength, hash] : [];
    return JSON.stringify(["key", 4, field, id, identityId, algorithm, parameters, publicKey, fingerprint]);
}

function vaultCipher(field, purpose) {
    // Construct the exact persisted AES-GCM context independently of the service.
    return {name:"AES-GCM", iv:field.iv, additionalData:new TextEncoder().encode("xshell-vault:v2:" + purpose)};
}

async function unwrapTestDek(database, password) {
    // Use the fixture password and persisted wrapping to verify stored key material.
    const [vault] = database.records("metadata");
    const {kdf, wrappedDek} = vault.password;
    const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveKey"]);
    const kek = await crypto.subtle.deriveKey({name:"PBKDF2", hash:"SHA-256", salt:kdf.salt, iterations:kdf.iterations},
        material, {name:"AES-GCM", length:256}, false, ["decrypt"]);
    const raw = new Uint8Array(await crypto.subtle.decrypt(vaultCipher(wrappedDek, "wrapped-dek:password:" + vault.vaultId), kek, wrappedDek.ciphertext));
    try { return await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]); }
    finally { raw.fill(0); }
}

async function legacyOwnershipFixture() {
    // Reproduce the v4 layout and authenticate legacy fixtures independently of the cleanup code.
    const database = createIndexedDB();
    const webauthn = installEnvironment(database);
    const vault = createVault();
    const password = "legacy ownership synthetic passphrase";
    const name = "same-name";
    await vault.initialize({password});
    await vault.secrets.set(name, {value:"preserved"});
    await vault.keys.create(name);
    await vault.certificates.import(name, Uint8Array.of(1, 2), {type:"public", format:"der", fileName:"example.der"});
    await vault.passkeys.add({id:"laptop", password});
    await vault.connections.create("endpoint", {identityId:ownerId, realm:"https://migration.test/", authType:"httpBearer",
        authInfo:{token:"fixture"}});
    const dek = await unwrapTestDek(database, password);
    const layouts = Object.fromEntries(legacyVaultStores.map(layout => [layout.name, {...layout, records:database.records(layout.name)}]));
    const owned = [["connections", layouts.connections.records[0]]], legacy = [];
    for (const [collection, purpose, payloads] of [
        ["secrets", (row, field) => JSON.stringify(["secret", 4, field, row.id, row.identityId]), [[null, "value"]]],
        ["keys", keyRecordPurpose, [["privateKey", "private"]]],
        ["certificates", (row, field) => JSON.stringify(["certificate", 4, field, row.id, row.identityId, row.type,
            row.format, row.size, row.fingerprint]), [["data", "data"], ["fileName", "fileName"]]]
    ]) {
        const original = {...layouts[collection].records[0], ownerScope:ownerId};
        const old = {...original, id:crypto.randomUUID(), identityId:null, ownerScope:""};
        for (const [field, context] of [["authenticatedName", "name"], ["label", "label"], ["description", "description"], ...payloads]) {
            const source = field === null ? original : original[field];
            const plaintext = new Uint8Array(await crypto.subtle.decrypt(vaultCipher(source, purpose(original, context)), dek, source.ciphertext));
            try {
                const iv = crypto.getRandomValues(new Uint8Array(12));
                const ciphertext = await crypto.subtle.encrypt(vaultCipher({iv}, purpose(old, context)), dek, plaintext);
                if (field === null) Object.assign(old, {iv, ciphertext});
                else old[field] = {iv, ciphertext};
            } finally { plaintext.fill(0); }
        }
        layouts[collection].records = [original, old];
        owned.push([collection, original]);
        legacy.push([collection, old]);
    }
    const upgraded = createIndexedDB({version:4, stores:layouts});
    return {upgraded, webauthn, name, password, owned, legacy, metadata:layouts.metadata.records[0], passkeys:layouts.passkeys.records};
}

test("v4 ownership cleanup is atomic and preserves owned ciphertext, password, and Passkey authentication", async () => {
    const {upgraded, webauthn, name, password, owned, legacy, metadata, passkeys} = await legacyOwnershipFixture();
    installEnvironment(upgraded, webauthn);
    const vault = createVault();
    assert.equal(await vault.ready(), "locked");
    assert.deepEqual(upgraded.records("metadata"), [metadata, {id:LEGACY_CLEANUP_ID}]);
    assert.deepEqual(upgraded.records("passkeys"), passkeys);
    for (const [collection, record] of legacy) assert.ok(upgraded.records(collection).some(({id}) => id === record.id));

    // Force a write failure after cleanup queues multiple deletes. A restarted worker must retry the same transition.
    upgraded.failNextDelete("keys");
    await assert.rejects(vault.unlock({password}));
    assert.equal(vault.status, "locked");
    assert.deepEqual(upgraded.records("metadata"), [metadata, {id:LEGACY_CLEANUP_ID}]);
    for (const [collection, record] of legacy) assert.ok(upgraded.records(collection).some(({id}) => id === record.id));
    installEnvironment(upgraded, webauthn);
    const restarted = createVault();
    await restarted.unlockWithPasskey({id:"laptop"});
    assert.deepEqual(upgraded.records("metadata"), [metadata]);
    for (const [collection, record] of owned) assert.deepEqual(upgraded.records(collection), [record]);
    assert.deepEqual(await restarted.secrets.get(name), {value:"preserved"});
    const payload = Uint8Array.of(42);
    assert.ok(await restarted.keys.verify(name, payload, await restarted.keys.sign(name, payload)));
    assert.equal((await restarted.certificates.getInfo(name)).identityId, ownerId);
    setGlobal("fetch", async request => new Response(request.headers.get("authorization")));
    assert.equal(await (await restarted.connections.fetch("https://migration.test/endpoint")).text(), "Bearer fixture");
    await restarted.lock();
    assert.equal(await restarted.unlock({password}), undefined);

    // An older worker cannot reopen the upgraded database at its original version.
    const outcome = await new Promise(resolve => {
        const request = upgraded.indexedDB.open("xshell-vault", 4);
        request.onerror = () => resolve(request.error.name);
        request.onsuccess = () => resolve("success");
    });
    assert.equal(outcome, "VersionError");
});

test("v4 ownership cleanup preserves candidates with damaged ownership or ciphertext", async () => {
    const {upgraded, webauthn, password, owned, legacy} = await legacyOwnershipFixture();
    const original = owned.find(([collection]) => collection === "keys")[1];
    const validLegacy = legacy.find(([collection]) => collection === "keys")[1];
    const forged = {...validLegacy, authenticatedName:original.authenticatedName};
    const damaged = {...validLegacy, privateKey:{...validLegacy.privateKey, ciphertext:validLegacy.label.ciphertext}};
    for (const record of [forged, damaged]) {
        upgraded.putRecord("keys", record);
        installEnvironment(upgraded, webauthn);
        const vault = createVault();
        await assert.rejects(vault.unlock({password}), {code:"vault-ownership-cleanup-damaged"});
        assert.equal(vault.status, "locked");
        assert.ok(upgraded.records("metadata").some(({id}) => id === LEGACY_CLEANUP_ID));
        for (const [collection, item] of legacy) assert.ok(upgraded.records(collection).some(({id}) => id === item.id));
        assert.deepEqual(upgraded.records("keys"), [original, record]);
    }
});

test("Keys use the vault DEK to store valid native signing pairs and authenticated metadata", async () => {
    installClock(Date.parse("2026-11-17T10:05:01.153Z"));
    const database = createIndexedDB();
    installEnvironment(database);
    const vault = makeCore({logger});
    const password = "synthetic master passphrase";
    await vault.initialize({password});
    const dek = await unwrapTestDek(database, password);
    const validator = new JsonValidator();
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();
    const decryptField = (field, purpose) => crypto.subtle.decrypt(vaultCipher(field, purpose), dek, field.ciphertext);
    let privateBuffer;
    interceptCrypto({
        encrypt(encrypt, algorithm, key, data) {
            if (decoder.decode(algorithm.additionalData).startsWith('xshell-vault:v2:["key",4,"private",')) privateBuffer = data;
            return encrypt(algorithm, key, data);
        }
    });
    const cases = [
        ["default", {}, {algorithm:"ECDSA", namedCurve:"P-256"}, {hash:"SHA-256"}, 64],
        ["ecdsa-384", {namedCurve:"P-384"}, {algorithm:"ECDSA", namedCurve:"P-384"}, {hash:"SHA-384"}, 96],
        ["ecdsa-521", {algorithm:"ECDSA", namedCurve:"P-521"}, {algorithm:"ECDSA", namedCurve:"P-521"}, {hash:"SHA-512"}, 132],
        ["ed25519", {algorithm:"Ed25519"}, {algorithm:"Ed25519"}, {}, 64],
        ["pss-default", {algorithm:"RSA-PSS"}, {algorithm:"RSA-PSS", modulusLength:3072, hash:"SHA-256"}, {saltLength:32}, 384],
        ["pss-2048", {algorithm:"RSA-PSS", modulusLength:2048, hash:"SHA-384"},
            {algorithm:"RSA-PSS", modulusLength:2048, hash:"SHA-384"}, {saltLength:48}, 256],
        ["pss-4096", {algorithm:"RSA-PSS", modulusLength:4096, hash:"SHA-512"},
            {algorithm:"RSA-PSS", modulusLength:4096, hash:"SHA-512"}, {saltLength:64}, 512],
        ["pkcs1-2048", {algorithm:"RSASSA-PKCS1-v1_5", modulusLength:2048, hash:"SHA-256"},
            {algorithm:"RSASSA-PKCS1-v1_5", modulusLength:2048, hash:"SHA-256"}, {}, 256],
        ["pkcs1-3072", {algorithm:"RSASSA-PKCS1-v1_5", modulusLength:3072, hash:"SHA-384"},
            {algorithm:"RSASSA-PKCS1-v1_5", modulusLength:3072, hash:"SHA-384"}, {}, 384],
        ["pkcs1-4096", {algorithm:"RSASSA-PKCS1-v1_5", modulusLength:4096, hash:"SHA-512"},
            {algorithm:"RSASSA-PKCS1-v1_5", modulusLength:4096, hash:"SHA-512"}, {}, 512]
    ];
    const infos = [];
    for (const [name, options, effective, operationParameters, signatureLength] of cases) {
        // Check the effective public contract and require the temporary PKCS#8 buffer to be cleared.
        privateBuffer = undefined;
        const info = await vault.keys.create(name, {...options, label:"Signing label", description:"Signing description"});
        const {algorithm, namedCurve, modulusLength, hash, ...metadata} = info;
        assert.deepEqual(Object.keys(metadata).sort(), identityContract.types.keyInfo.schema.required.filter(field => field !== "algorithm").sort());
        const record = database.records("keys").find(record => record.name === name);
        for (const field of ["algorithm", "namedCurve", "modulusLength", "hash"]) {
            for (const value of [info, record]) {
                assert.equal(Object.hasOwn(value, field), Object.hasOwn(effective, field), name + " " + field);
                assert.equal(value[field], effective[field], name + " " + field);
            }
        }
        assert.equal(validator.validate(info, identityContract.types.keyInfo.schema).valid, true, name);
        assert.match(info.id, UUID_PATTERN);
        assert.equal(record.id, info.id);
        assert.deepEqual(info.usages, ["sign", "verify"]);
        assert.equal(info.revision, 1);
        assert.equal(info.createdAt, info.modifiedAt);
        assert.ok(privateBuffer?.length > 32);
        assert.ok(privateBuffer.every(byte => byte === 0));

        // Independently verify the exact public bytes and the authenticated storage fields.
        const spki = Buffer.from((await vault.keys.getInfo(name)).publicKey, "base64");
        assert.equal(spki.toString("base64"), info.publicKey);
        assert.equal(Buffer.from(await crypto.subtle.digest("SHA-256", spki)).toString("hex"), info.fingerprint);
        for (const field of ["privateKey", "description", "label"]) {
            assert.deepEqual(Object.keys(record[field]).sort(), ["ciphertext", "iv"]);
            assert.equal(record[field].iv.byteLength, 12);
            assert.ok(record[field].ciphertext instanceof ArrayBuffer);
        }
        assert.equal(new Set(["privateKey", "description", "label"].map(field => Buffer.from(record[field].iv).toString("hex"))).size, 3);

        const purpose = (field, overrides) => keyRecordPurpose({...record, ...overrides}, field);
        const pkcs8 = new Uint8Array(await decryptField(record.privateKey, purpose("private")));
        try {
            // Import the persisted pair and verify a signature using the algorithm's native parameters.
            const importAlgorithm = {name:algorithm};
            if (namedCurve) importAlgorithm.namedCurve = namedCurve;
            if (hash) importAlgorithm.hash = hash;
            const signing = {name:algorithm, ...operationParameters};
            const privateKey = await crypto.subtle.importKey("pkcs8", pkcs8, importAlgorithm, false, ["sign"]);
            const publicKey = await crypto.subtle.importKey("spki", spki, importAlgorithm, false, ["verify"]);
            if (modulusLength) {
                assert.equal(publicKey.algorithm.modulusLength, modulusLength);
                assert.deepEqual(publicKey.algorithm.publicExponent, new Uint8Array([1, 0, 1]));
                assert.equal(publicKey.algorithm.hash.name, hash);
            }
            const data = encoder.encode("test signing pair");
            const nativeSignature = await crypto.subtle.sign(signing, privateKey, data);
            assert.equal(await vault.keys.verify(name, data, nativeSignature), true, name);
            const signature = await vault.keys.sign(name, data);
            assert.ok(signature instanceof ArrayBuffer, name);
            assert.equal(signature.byteLength, signatureLength, name);
            assert.equal(await crypto.subtle.verify(signing, publicKey, signature, data), true, name);
            assert.equal(await vault.keys.verify(name, data, signature), true, name);
            for (const length of [0, signatureLength - 1, signatureLength + 1]) {
                assert.equal(await vault.keys.verify(name, data, new ArrayBuffer(length)), false, name);
            }
            assert.equal(record.privateKey.ciphertext.byteLength, pkcs8.byteLength + 16);
            assert.equal(Buffer.from(record.privateKey.ciphertext).includes(Buffer.from(pkcs8)), false);
        } finally { pkcs8.fill(0); }
        assert.equal(decoder.decode(await decryptField(record.label, purpose("label"))), info.label);
        assert.equal(decoder.decode(await decryptField(record.description, purpose("description"))), info.description);
        for (const field of [info.label, info.description]) assert.equal(JSON.stringify(record).includes(field), false);
        await assert.rejects(decryptField(record.privateKey, purpose("description")));
        await assert.rejects(decryptField(record.privateKey, purpose("private", {id:crypto.randomUUID()})));
        await assert.rejects(decryptField(record.privateKey, purpose("private", {publicKey:"other-public-key"})));
        assert.equal(info.lastUsedAt, null);
        infos.push({...info, lastUsedAt:new Date().toISOString()});
    }

    // Reopen the mixed collection and verify the version, ordering, and list contract.
    assert.equal(database.hasIndex("keys", "name"), true);
    assert.deepEqual(database.opens, [{name:"xshell-vault", version:5}]);
    await vault.lock();
    await vault.unlock({password});
    const listed = await vault.keys.list();
    assert.deepEqual(listed, infos.sort((left, right) => left.name.localeCompare(right.name)));
    assert.equal(validator.validate(listed, {type:"array", items:identityContract.types.keyInfo.schema}).valid, true);
});

for (const {name, signatureLength} of mlDsaVectors) test(`${name} Keys persist RFC 9881 keys and interoperate`, async t => {
    const database = createIndexedDB();
    installEnvironment(database);
    const password = "synthetic master passphrase";
    let vault = makeCore({logger});
    await vault.initialize({password});
    const dek = await unwrapTestDek(database, password);
    const slug = name.toLowerCase();
    let info, signature, second;
    const data = Uint8Array.of(0, 127, 255);
    try {
        info = await vault.keys.create(slug, {algorithm:name, label:"Original"});
        const importKey = crypto.subtle.importKey;
        const imports = [];
        const observed = t.mock.method(crypto.subtle, "importKey", async function (format, bytes, algorithm, extractable, usages) {
            const key = await importKey.call(this, format, bytes, algorithm, extractable, usages);
            if (algorithm.name === name) imports.push({format, bytes, key});
            return key;
        });
        signature = await vault.keys.sign(slug, data);
        assert.equal(await vault.keys.verify(slug, data, signature), true);
        observed.mock.restore();
        assert.deepEqual(imports.map(({format, key}) => [format, key.type, key.extractable, [...key.usages]]),
            [["pkcs8", "private", false, ["sign"]], ["spki", "public", false, ["verify"]]]);
        assert.ok(imports[0].bytes.every(byte => byte === 0));
        second = await vault.keys.create(slug + "-other", {algorithm:name});
    } catch (error) {
        if (/does not support.*(?:generating|Web Crypto)/.test(error.message)) return t.skip(error.message);
        throw error;
    }
    assert.equal(signature.byteLength, signatureLength);
    const validator = new JsonValidator();
    assert.equal(validator.validate(info, identityContract.types.keyInfo.schema).valid, true);
    assert.deepEqual(Object.keys(info).sort(), identityContract.types.keyInfo.schema.required.slice().sort());
    assert.deepEqual(info.usages, ["sign", "verify"]);
    const spki = Buffer.from(info.publicKey, "base64");
    assert.equal(createHash("sha256").update(spki).digest("hex"), info.fingerprint);
    const publicKey = mlDsaPublicKey(spki);
    assert.deepEqual(publicKey.export({format:"der", type:"spki"}), spki);
    assert.equal(nativeVerify(null, data, publicKey, Buffer.from(signature)), true);
    const record = database.records("keys").find(record => record.id === info.id);
    const purpose = keyRecordPurpose(record, "private");
    const plain = Buffer.from(await crypto.subtle.decrypt(vaultCipher(record.privateKey, purpose), dek, record.privateKey.ciphertext));
    try {
        const privateKey = createPrivateKey({key:plain, type:"pkcs8", format:"der"});
        const externallySigned = nativeSign(null, data, privateKey);
        assert.equal(await vault.keys.verify(slug, data, externallySigned), true);
        assert.equal(await vault.keys.verify(second.name, data, externallySigned), false);
        const otherVariant = mlDsaVectors.find(vector => vector.name !== name);
        assert.equal(await vault.keys.verify(slug, otherVariant.message, otherVariant.signature), false);
        assert.equal(record.privateKey.ciphertext.byteLength, plain.byteLength + 16);
        assert.equal(Buffer.from(record.privateKey.ciphertext).includes(plain), false);
    } finally { plain.fill(0); }

    assert.equal(await vault.keys.verify(slug, Uint8Array.of(1, 127, 255), signature), false);
    const flipped = Buffer.from(signature.slice(0));
    flipped[0] ^= 1;
    for (const bad of [flipped, flipped.subarray(1), Buffer.concat([flipped, Buffer.alloc(1)])]) {
        assert.equal(await vault.keys.verify(slug, data, bad), false);
    }

    // Even a valid-looking replacement of an authenticated field must fail before cryptographic use.
    for (const field of [{algorithm:name === "ML-DSA-44" ? "ML-DSA-65" : "ML-DSA-44"}, {algorithm:"Ed25519"},
        {id:crypto.randomUUID()}, {name:"tampered"}, {publicKey:second.publicKey}, {fingerprint:second.fingerprint}]) {
        const tampered = {...record, ...field};
        database.deleteRecord("keys", record.id);
        database.putRecord("keys", tampered);
        try {
            await assert.rejects(vault.keys.getInfo(tampered.name), /cannot be decrypted|damaged/);
            await assert.rejects(vault.keys.sign(tampered.name, data), /cannot be decrypted|damaged/);
            await assert.rejects(vault.keys.verify(tampered.name, data, signature), /cannot be decrypted|damaged/);
            await assert.rejects(vault.keys.update(tampered.name, {label:"Tampered"}), /cannot be decrypted|damaged/);
        } finally {
            database.deleteRecord("keys", tampered.id);
            database.putRecord("keys", record);
        }
    }
    await vault.keys.update(slug, {label:"Edited"});
    const edited = await vault.keys.getInfo(slug);
    assert.equal(edited.label, "Edited");
    assert.equal(edited.id, info.id);
    assert.equal(edited.fingerprint, info.fingerprint);
    await vault.keys.remove(second.name);
    assert.equal(await vault.keys.has(second.name), false);

    await vault.lock();
    vault = makeCore({logger});
    await vault.ready();
    await vault.unlock({password});
    const newPassword = "replacement synthetic master passphrase";
    await vault.changePassword({currentPassword:password, newPassword});
    await vault.unlock({password:newPassword});
    assert.equal((await vault.keys.getInfo(edited.name)).fingerprint, edited.fingerprint);
    assert.equal(await vault.keys.verify(edited.name, data, signature), true);
});

test("unsupported ML-DSA operations leave authenticated Keys manageable", async () => {
    const database = createIndexedDB();
    installEnvironment(database);
    const password = "synthetic master passphrase";
    const vault = makeCore({logger});
    await vault.initialize({password});
    await vault.keys.create("classical");
    const dek = await unwrapTestDek(database, password);
    const original = database.records("keys")[0];
    const validator = new JsonValidator();
    const {name:algorithm, spki} = mlDsaVectors[0];
    const record = {...original, id:crypto.randomUUID(), name:"pq", algorithm,
        publicKey:spki.toString("base64"), fingerprint:createHash("sha256").update(spki).digest("hex")};
    delete record.namedCurve;
    for (const [field, stored, data] of [["name", "authenticatedName", JSON.stringify(record.name)], ["label", "label", ""],
        ["description", "description", ""], ["private", "privateKey", "opaque fixture"]]) {
        const payload = {iv:crypto.getRandomValues(new Uint8Array(12))};
        payload.ciphertext = await crypto.subtle.encrypt(vaultCipher(payload, keyRecordPurpose(record, field)), dek, new TextEncoder().encode(data));
        record[stored] = payload;
    }
    database.putRecord("keys", record);
    const unsupported = (execute, format, keyBytes, algorithm, ...args) => {
        if (algorithm?.name === record.algorithm) throw new DOMException("native diagnostic", "NotSupportedError");
        return execute(format, keyBytes, algorithm, ...args);
    };
    interceptCrypto({
        generateKey(generate, algorithm, ...args) {
            if (algorithm.name === record.algorithm) throw new DOMException("native diagnostic", "NotSupportedError");
            return generate(algorithm, ...args);
        },
        importKey:unsupported
    });
    await vault.lock();
    await vault.unlock({password});
    assert.deepEqual((await vault.keys.list()).map(({algorithm}) => algorithm), ["ECDSA", record.algorithm]);
    for (const bad of [{algorithm:"ml-dsa-44"}, {algorithm:"ML-DSA-99"}, {algorithm:"Dilithium2"}, {algorithm, namedCurve:"P-256"},
        {algorithm, modulusLength:3072}, {algorithm, hash:"SHA-256"}, {algorithm, publicExponent:65537}, {algorithm, saltLength:32}]) {
        assert.equal(validator.validate(bad, identityContract.types.keyCreation.schema).valid, false);
        await assert.rejects(vault.keys.create("invalid", bad), TypeError);
    }
    const data = Uint8Array.of(1);
    await assert.rejects(vault.keys.create("unsupported", {algorithm}), /does not support generating ML-DSA/);
    await assert.rejects(vault.keys.sign("pq", data), /does not support.*Web Crypto.*ML-DSA/);
    await assert.rejects(vault.keys.verify("pq", data, data), /does not support.*Web Crypto.*ML-DSA/);
    await vault.keys.update("pq", {description:"Edited"});
    assert.equal((await vault.keys.getInfo("pq")).description, "Edited");
    assert.equal((await vault.keys.getInfo("pq")).id, record.id);
    await vault.keys.remove("pq");
    const signature = await vault.keys.sign("classical", data);
    assert.equal(await vault.keys.verify("classical", data, signature), true);
});

test("ML-DSA Key operations cannot complete after cancellation, removal, lock, or expiration", {timeout:10_000}, async t => {
    const clock = installClock(Date.parse("2026-01-01T00:00:00Z"));
    const database = createIndexedDB();
    installEnvironment(database);
    const vault = makeCore({logger});
    const password = "synthetic master passphrase";
    const options = {algorithm:"ML-DSA-65"};
    const native = crypto;
    const data = Uint8Array.of(1, 2);
    await vault.initialize({password});
    let signature;
    try {
        await vault.keys.create("native", options);
        signature = await vault.keys.sign("native", data);
        assert.equal(await vault.keys.verify("native", data, signature), true);
    } catch (error) {
        if (/does not support.*(?:generating|Web Crypto)/.test(error.message)) return t.skip(error.message);
        throw error;
    }

    // Suspend each native operation after success and change its admission state while it is in flight.
    for (const [operation, interrupt, failure] of [
        ["generateKey", () => vault.lock(), /locked/],
        ["verify", signal => signal.abort(), /abort|cancel/i],
        ["verify", () => clock.advance(60 * 60_000, {runTimers:false}), /locked/],
        ["sign", () => vault.lock(), /locked/],
        ["sign", () => vault.keys.remove("native"), /changed during/]
    ]) {
        setGlobal("crypto", native);
        if (vault.status === "locked") await vault.unlock({password});
        const entered = Promise.withResolvers(), proceed = Promise.withResolvers();
        interceptCrypto({
            async [operation](execute, ...args) {
                const result = await execute(...args);
                entered.resolve();
                await proceed.promise;
                return result;
            }
        });
        const controller = new AbortController();
        const pending = operation === "generateKey" ? vault.keys.create("too-late", options)
            : operation === "verify" ? vault.keys.verify("native", data, signature, {epoch:vault.sessionEpoch(), signal:controller.signal})
            : vault.keys.sign("native", data);
        const rejected = assert.rejects(pending, failure);
        try {
            await entered.promise;
            await interrupt(controller);
        } finally { proceed.resolve(); }
        await rejected;
    }
    assert.deepEqual(database.records("keys"), []);
});

test("Key signing and verification snapshot exact input ranges and change only usage metadata", async () => {
    const clock = installClock(Date.parse("2026-01-01T00:00:00Z"));
    const database = createIndexedDB();
    installEnvironment(database);
    const changes = [];
    const vault = makeCore({logger, bus:{emit(event, detail) {
        if (event === "vault:changed") changes.push(detail);
    }}});
    await vault.initialize({password:"synthetic master passphrase"});
    await vault.keys.create("signing-primary", {algorithm:"Ed25519"});
    await vault.keys.create("signing", {algorithm:"Ed25519"});
    const records = database.records("keys");
    const events = changes.slice();
    clock.advance(58 * 60_000);

    // Mutate the caller's typed-array view immediately after signing begins.
    const bytes = Uint8Array.of(9, 8, 1, 2, 3, 4, 7, 6);
    const view = new Uint16Array(bytes.buffer, 2, 2);
    const message = bytes.buffer.slice(2, 6);
    const signing = vault.keys.sign("signing-primary", view);
    bytes.fill(0);
    const signature = await signing;
    const repeated = await vault.keys.sign("signing-primary", message);
    assert.notEqual(signature, repeated);
    assert.deepEqual(signature, repeated);

    clock.advance(60_000);
    assert.equal(await vault.keys.verify("signing-primary", Uint8Array.of(0), signature), false);
    assert.equal((await vault.keys.getInfo("signing-primary")).lastUsedAt, "2026-01-01T00:58:00.000Z");

    // Verify offset DataView and typed-array inputs before mutating both backing buffers.
    bytes.set(new Uint8Array(message), 3);
    const paddedSignature = new Uint8Array(signature.byteLength + 5).fill(0xff);
    paddedSignature.set(new Uint8Array(signature), 3);
    const verifying = vault.keys.verify("signing-primary", new DataView(bytes.buffer, 3, 4), paddedSignature.subarray(3, -2));
    bytes.fill(0);
    paddedSignature.fill(0);
    assert.equal(await verifying, true);
    assert.equal(await vault.keys.verify("signing-primary", bytes, signature), false);
    assert.equal(await vault.keys.verify("signing", message, signature), false);
    const altered = new Uint8Array(signature.slice(0));
    altered[0] ^= 1;
    assert.equal(await vault.keys.verify("signing-primary", message, new DataView(altered.buffer)), false);
    const empty = new ArrayBuffer(0);
    assert.equal(await vault.keys.verify("signing-primary", empty, await vault.keys.sign("signing-primary", new DataView(bytes.buffer, 4, 0))), true);

    // Only the used Key gains a timestamp, without events or a change to the original deadline.
    assert.deepEqual(database.records("keys"), [{...records[0], lastUsedAt:"2026-01-01T00:59:00.000Z"}, records[1]]);
    assert.deepEqual(changes, events);
    clock.advance(60_000, {runTimers:false});
    await assert.rejects(vault.keys.sign("signing-primary", message), /locked/u);
    assert.equal(vault.status, "locked");
});

test("Key signing and verification reject invalid arguments, missing Keys, and locked access without prompting", async () => {
    installEnvironment(createIndexedDB());
    const config = vaultConfig("page:x:/preferences/vault-unlock.js");
    let prompts = 0;
    const vault = createConfiguredCore(config, {config, dialog:{open() { prompts++; }}});
    await vault.initialize({password:"synthetic master passphrase"});
    await vault.keys.create("named");
    const data = Uint8Array.of(1, 2);
    const signature = await vault.keys.sign("named", data);

    // Reject non-binary, detached, and shared input for either binary argument.
    const detached = new ArrayBuffer(2);
    const detachedView = new Uint8Array(detached);
    structuredClone(detached, {transfer:[detached]});
    const shared = new SharedArrayBuffer(2);
    for (const invalid of [undefined, null, "bytes", 12, [1, 2], {buffer:data.buffer}, detached, detachedView,
        shared, new Uint8Array(shared), new DataView(shared)]) {
        await assert.rejects(vault.keys.sign("named", invalid), TypeError);
        await assert.rejects(vault.keys.verify("named", invalid, signature), TypeError);
        await assert.rejects(vault.keys.verify("named", data, invalid), TypeError);
    }
    for (const name of ["", " ", null, 12]) {
        await assert.rejects(vault.keys.sign(name, data), TypeError);
        await assert.rejects(vault.keys.verify(name, data, signature), TypeError);
    }
    await assert.rejects(vault.keys.sign("missing-name", data), /not found/u);
    await assert.rejects(vault.keys.verify("missing-name", data, signature), /not found/u);
    await vault.lock();
    await assert.rejects(vault.keys.sign("named", data), /locked/u);
    await assert.rejects(vault.keys.verify("named", data, signature), /locked/u);
    assert.equal(prompts, 0);
});

test("Key signing and verification reject unauthenticated identity and verification uses only public material", async () => {
    const database = createIndexedDB();
    installEnvironment(database);
    const vault = makeCore({logger});
    await vault.initialize({password:"synthetic master passphrase"});
    await vault.keys.create("selected", {algorithm:"RSA-PSS", modulusLength:2048, hash:"SHA-384"});
    await vault.keys.create("other");
    const [original, other] = database.records("keys");
    const data = Uint8Array.of(1, 2);
    const signature = await vault.keys.sign("selected", data);

    // Change the underlying name or public identity without re-authenticating it.
    for (const fields of [{name:"tampered"}, {authenticatedName:other.authenticatedName}, {hash:"SHA-512"},
        {algorithm:"Unknown"}, {modulusLength:3072}, {publicKey:other.publicKey}, {fingerprint:other.fingerprint}]) {
        const record = {...original, ...fields};
        database.putRecord("keys", record);
        await assert.rejects(vault.keys.sign(record.name, data), /authenticated name|parameters are damaged/u);
        await assert.rejects(vault.keys.verify(record.name, data, signature), /authenticated name|parameters are damaged/u);
    }

    // Substituted private ciphertext fails authentication for signing and is unused during verification.
    database.putRecord("keys", {...original, privateKey:other.privateKey});
    await assert.rejects(vault.keys.sign("selected", data), {name:"OperationError"});
    const purposes = [];
    const imports = [];
    interceptCrypto({
        decrypt(decrypt, algorithm, ...args) {
            purposes.push(new TextDecoder().decode(algorithm.additionalData).slice("xshell-vault:v2:".length));
            return decrypt(algorithm, ...args);
        },
        importKey(importKey, format, bytes, algorithm, extractable, usages) {
            imports.push([format, extractable, usages]);
            return importKey(format, bytes, algorithm, extractable, usages);
        }
    });
    assert.equal(await vault.keys.verify("selected", data, signature), true);
    assert.deepEqual(purposes.map(purpose => JSON.parse(purpose).slice(0, 3)), [["key", 4, "name"]]);
    assert.deepEqual(imports, [["spki", false, ["verify"]]]);
});

test("Key signing imports a fresh non-extractable signing handle and clears PKCS#8 on success and failure", async () => {
    installEnvironment(createIndexedDB());
    const vault = makeCore({logger});
    await vault.initialize({password:"synthetic master passphrase"});
    await vault.keys.create("selected");
    const native = crypto;
    const data = Uint8Array.of(1, 2);
    for (const failure of [null, "import", "sign"]) {
        let pkcs8;
        const error = new Error("Injected " + failure + " failure");
        setGlobal("crypto", native);
        interceptCrypto({
            importKey(importKey, format, bytes, algorithm, extractable, usages) {
                assert.equal(format, "pkcs8");
                assert.equal(extractable, false);
                assert.deepEqual(usages, ["sign"]);
                assert.ok(bytes.some(byte => byte !== 0));
                pkcs8 = bytes;
                if (failure === "import") throw error;
                return importKey(format, bytes, algorithm, extractable, usages);
            },
            sign(sign, algorithm, key, message) {
                assert.equal(key.extractable, false);
                assert.deepEqual(key.usages, ["sign"]);
                assert.ok(pkcs8?.every(byte => byte === 0));
                if (failure === "sign") throw error;
                return sign(algorithm, key, message);
            }
        });
        const result = vault.keys.sign("selected", data);
        if (failure) await assert.rejects(result, error);
        else assert.ok(await result instanceof ArrayBuffer);
        assert.ok(pkcs8?.length);
        assert.deepEqual(pkcs8, new Uint8Array(pkcs8.length));
    }
});

test("Key signing and verification reject when lock or expiration interrupts native operations", async () => {
    const clock = installClock(Date.parse("2026-01-01T00:00:00Z"));
    const database = createIndexedDB();
    installEnvironment(database);
    const vault = makeCore({logger});
    const password = "synthetic master passphrase";
    await vault.initialize({password});
    await vault.keys.create("selected");
    const data = Uint8Array.of(1, 2);
    const signature = await vault.keys.sign("selected", data);
    const records = database.records("keys");
    const native = crypto;

    for (const operation of ["sign", "verify"]) {
        for (const interruption of ["lock", "expiration"]) {
            setGlobal("crypto", native);
            await vault.unlock({password});
            const completed = Promise.withResolvers();
            const resume = Promise.withResolvers();
            interceptCrypto({
                async [operation](method, ...args) {
                    const result = await method(...args);
                    completed.resolve();
                    await resume.promise;
                    return result;
                }
            });
            const pending = operation === "sign" ? vault.keys.sign("selected", data) : vault.keys.verify("selected", data, signature);
            await completed.promise;
            if (interruption === "lock") {
                await vault.lock();
                await vault.unlock({password});
            } else {
                clock.advance(60 * 60_000, {runTimers:false});
            }
            resume.resolve();
            await assert.rejects(pending, /locked/u);
            assert.equal(vault.status, interruption === "lock" ? "unlocked" : "locked");
        }
    }
    assert.deepEqual(database.records("keys"), records);
});

test("Key signing and verification reject concurrent identity changes and allow descriptive edits", async () => {
    installEnvironment(createIndexedDB());
    const vault = makeCore({logger});
    await vault.initialize({password:"synthetic master passphrase"});
    const data = Uint8Array.of(1, 2);
    const native = crypto;
    const edits = [
        ["remove", name => vault.keys.remove(name)],
        ["replacement", async name => {
            await vault.keys.remove(name);
            await vault.keys.create(name);
        }],
        ["metadata", name => vault.keys.update(name, {label:"New label", description:"New description"})]
    ];

    for (const operation of ["sign", "verify"]) {
        for (const [edit, change] of edits) {
            setGlobal("crypto", native);
            const name = operation + "-" + edit;
            await vault.keys.create(name);
            const signature = await vault.keys.sign(name, data);
            interceptCrypto({
                async [operation](method, ...args) {
                    const result = await method(...args);
                    await change(name);
                    return result;
                }
            });
            const pending = operation === "sign" ? vault.keys.sign(name, data) : vault.keys.verify(name, data, signature);
            if (edit === "metadata") {
                const result = await pending;
                if (operation === "sign") {
                    setGlobal("crypto", native);
                    assert.equal(await vault.keys.verify(name, data, result), true);
                } else {
                    assert.equal(result, true);
                }
                assert.equal((await vault.keys.getInfo(name)).label, "New label");
            } else {
                await assert.rejects(pending, /changed during/u);
            }
        }
    }
});

test("ECDSA P-256 records use the documented authenticated identity", async () => {
    const database = createIndexedDB();
    installEnvironment(database);
    const vault = makeCore({logger});
    const password = "synthetic master passphrase";
    await vault.initialize({password});
    const dek = await unwrapTestDek(database, password);

    // Construct a record independently of keys.create() using the documented P-256 identity.
    const {publicKey, privateKey} = await crypto.subtle.generateKey({name:"ECDSA", namedCurve:"P-256"}, true, ["sign", "verify"]);
    const spki = await crypto.subtle.exportKey("spki", publicKey);
    const timestamp = new Date().toISOString();
    const record = {
        id:crypto.randomUUID(), name:"previous", version:4, identityId:ownerId, algorithm:"ECDSA", namedCurve:"P-256",
        publicKey:Buffer.from(spki).toString("base64"), fingerprint:Buffer.from(await crypto.subtle.digest("SHA-256", spki)).toString("hex"),
        createdAt:timestamp, modifiedAt:timestamp, lastUsedAt:null, revision:1
    };
    const encryptField = async (field, bytes) => {
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const purpose = keyRecordPurpose(record, field);
        return {iv, ciphertext:await crypto.subtle.encrypt(vaultCipher({iv}, purpose), dek, bytes)};
    };
    const pkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", privateKey));
    try { record.privateKey = await encryptField("private", pkcs8); }
    finally { pkcs8.fill(0); }
    record.authenticatedName = await encryptField("name", new TextEncoder().encode(JSON.stringify(record.name)));
    record.label = await encryptField("label", new TextEncoder().encode("Old label"));
    record.description = await encryptField("description", new TextEncoder().encode("Old description"));
    database.putRecord("keys", record);

    const previous = await vault.keys.getInfo("previous");
    assert.equal(previous.label, "Old label");
    assert.equal(previous.description, "Old description");
    assert.equal(previous.namedCurve, "P-256");
    await vault.keys.update("previous", {description:"New description"});
    const edited = await vault.keys.getInfo("previous");
    assert.deepEqual(edited, {...previous, description:"New description", modifiedAt:edited.modifiedAt, revision:2});
    assert.deepEqual(database.records("keys")[0].privateKey, record.privateKey);
    await vault.keys.remove("previous");
    assert.equal(await vault.keys.has("previous"), false);
});

test("Changing a persisted algorithm identity cannot re-authenticate it through a metadata edit", async () => {
    const database = createIndexedDB();
    installEnvironment(database);
    const events = [];
    const vault = makeCore({logger, bus:{emit(event, detail) {
        if (event === "vault:changed") events.push(detail);
    }}});
    await vault.initialize({password:"synthetic master passphrase"});
    await vault.keys.create("signing", {algorithm:"RSA-PSS", modulusLength:2048, hash:"SHA-384"});
    const [original] = database.records("keys");
    for (const fields of [
        {algorithm:"RSASSA-PKCS1-v1_5"}, {modulusLength:3072}, {hash:"SHA-512"},
        {modulusLength:undefined}, {hash:"SHA-1"}, {namedCurve:undefined}
    ]) {
        const tampered = {...original, ...fields};
        database.putRecord("keys", tampered);
        await assert.rejects(vault.keys.getInfo("signing"), /cannot be decrypted|are damaged/u);
        await assert.rejects(vault.keys.update("signing", {label:"Changed", description:"Replacement"}), /cannot be decrypted|are damaged/u);
        assert.deepEqual(database.records("keys"), [tampered]);
    }

    // Detect a valid-looking replacement of the identity after the authentication read.
    database.putRecord("keys", original);
    const changed = {...original, hash:"SHA-512"};
    interceptCrypto({
        encrypt(encrypt, algorithm, key, data) {
            if (new TextDecoder().decode(algorithm.additionalData).startsWith('xshell-vault:v2:["key",4,"label",')) database.putRecord("keys", changed);
            return encrypt(algorithm, key, data);
        }
    });
    await assert.rejects(vault.keys.update("signing", {label:"New label"}), /changed during/u);
    assert.deepEqual(database.records("keys"), [changed]);
    assert.deepEqual(events, [{kind:"key", action:"saved"}]);
});

test("Keys have immutable slug names and edit metadata without touching private key material", async () => {
    const clock = installClock(Date.parse("2026-01-01T00:00:00Z"));
    const database = createIndexedDB();
    installEnvironment(database);
    const changes = [];
    const vault = makeCore({logger, bus:{emit(event, detail) {
        if (event === "vault:changed" && detail.kind === "key") changes.push(detail);
    }}});
    await vault.initialize({password:"synthetic master passphrase"});
    await vault.secrets.set("signing", "a Secret with the same name");
    const original = await vault.keys.create("signing", {label:"Label", description:"Description", algorithm:"ECDSA", namedCurve:"P-256"});
    const [stored] = database.records("keys");
    const variant = await vault.keys.create("signing-alt");
    assert.equal(variant.label, "");
    assert.equal(variant.description, "");
    assert.notEqual(variant.id, original.id);
    assert.deepEqual((await vault.keys.list()).map(key => key.name), ["signing", "signing-alt"].sort((left, right) => left.localeCompare(right)));
    assert.equal(await vault.secrets.get("signing"), "a Secret with the same name");
    await assert.rejects(vault.keys.create("signing"), /already exists/u);
    await assert.rejects(vault.keys.has("SIGNING"), TypeError);

    // Remove private material from the fixture record to prove metadata never needs to decrypt it.
    database.putRecord("keys", {...stored, privateKey:{...stored.privateKey, ciphertext:new ArrayBuffer(16)}});
    const corrupted = database.records("keys").find(record => record.id === original.id).privateKey;
    assert.deepEqual(await vault.keys.getInfo("signing"), original);
    clock.advance(1000);
    await vault.keys.update("signing", {label:"", description:"Updated"});
    const updated = await vault.keys.getInfo("signing");
    assert.deepEqual(updated, {...original, label:"", description:"Updated", modifiedAt:new Date().toISOString(), revision:2});
    await vault.keys.update("signing", {});
    assert.deepEqual(await vault.keys.getInfo("signing"), updated);
    assert.deepEqual(database.records("keys").find(record => record.id === original.id).privateKey, corrupted);

    await vault.keys.remove("signing");
    await vault.keys.remove("signing");
    assert.equal(await vault.keys.has("signing"), false);
    assert.equal(database.records("keys").some(record => record.id === original.id), false);
    assert.deepEqual(changes, ["saved", "saved", "saved", "removed"].map(action => ({kind:"key", action})));
});

test("Keys persist across explicit password and passkey authentication", async () => {
    const database = createIndexedDB();
    installEnvironment(database);
    const config = vaultConfig("page:x:/pages/preferences/vault-unlock.js");
    const dependencies = {config, dialog:{open() { assert.fail("Key operations must never prompt for authentication."); }}};
    const vault = createConfiguredCore(config, dependencies);
    await assert.rejects(vault.keys.has("persisted"), /locked/u);
    await assert.rejects(vault.keys.create("persisted"), /locked/u);
    await vault.initialize({password:"synthetic master passphrase"});
    const original = await vault.keys.create("persisted");
    await vault.passkeys.add({id:"work-laptop", password:"synthetic master passphrase", label:"Work laptop"});
    await vault.lock();

    await assert.rejects(vault.keys.has("persisted"), /locked/u);
    await assert.rejects(vault.keys.getInfo("persisted"), /locked/u);
    await assert.rejects(vault.keys.list(), /locked/u);
    await assert.rejects(vault.keys.update("persisted", {label:"Updated"}), /locked/u);
    await assert.rejects(vault.keys.remove("persisted"), /locked/u);

    const reopened = createConfiguredCore(config, dependencies);
    await reopened.unlock({password:"synthetic master passphrase"});
    assert.deepEqual(await reopened.keys.list(), [original]);
    await reopened.lock();
    await reopened.unlockWithPasskey({id:"work-laptop"});
    assert.deepEqual(await reopened.keys.getInfo("persisted"), original);
    const independent = createConfiguredCore(config, dependencies);
    assert.equal(await independent.ready(), "locked");
    await assert.rejects(independent.keys.getInfo("persisted"), /locked/u);
    await independent.unlockWithPasskey({id:"work-laptop"});
    assert.deepEqual(await independent.keys.getInfo("persisted"), original);
    await independent.lock();
    await reopened.lock();
});

test("Keys reject invalid options, immutable properties, and invalid names", async () => {
    const database = createIndexedDB();
    installEnvironment(database);
    const vault = makeCore({logger});
    await vault.initialize({password:"synthetic master passphrase"});
    const invalidJson = [
        null, [], 42, {algorithm:null}, {algorithm:"RSA-OAEP"}, {namedCurve:"P-224"},
        {namedCurve:false}, {label:42}, {description:null}, {privateKey:"x"}, {revision:1}, {usages:["sign"]},
        {algorithm:"Ed25519", namedCurve:"P-256"}, {algorithm:"Ed25519", hash:"SHA-256"}, {algorithm:"Ed25519", modulusLength:3072},
        {algorithm:"ECDSA", modulusLength:2048}, {algorithm:"ECDSA", hash:"SHA-256"}, {algorithm:"RSA-PSS", namedCurve:"P-384"},
        {algorithm:"RSA-PSS", modulusLength:1024}, {algorithm:"RSA-PSS", modulusLength:"3072"},
        {algorithm:"RSA-PSS", hash:"SHA-1"}, {algorithm:"RSA-PSS", publicExponent:[3]}
    ];
    const validator = new JsonValidator();
    for (const options of invalidJson) {
        await assert.rejects(vault.keys.create("valid", options), TypeError);
        assert.equal(validator.validate(options, identityContract.types.keyCreation.schema).valid, false, JSON.stringify(options));
    }
    for (const options of [new Date(), {algorithm:undefined}, {namedCurve:undefined}, {label:undefined},
        {algorithm:"RSA-PSS", modulusLength:undefined}, {algorithm:"RSA-PSS", hash:undefined}]) {
        await assert.rejects(vault.keys.create("valid", options), TypeError);
    }
    for (const name of ["", "  ", 42, null, undefined]) {
        await assert.rejects(vault.keys.create(name), TypeError);
        await assert.rejects(vault.keys.has(name), TypeError);
    }
    assert.deepEqual(database.records("keys"), []);
    const original = await vault.keys.create("valid");
    for (const options of [undefined, null, [], {label:null}, {description:42}, {algorithm:"ECDSA"}, {name:"other"}, {id:original.id},
        {namedCurve:"P-384"}, {modulusLength:3072}, {hash:"SHA-256"}]) {
        await assert.rejects(vault.keys.update("valid", options), TypeError);
    }
    await assert.rejects(vault.keys.update("missing", {label:"x"}), /not found/u);
    assert.deepEqual(await vault.keys.getInfo("valid"), original);
});

test("Key contracts require effective parameters, and unsupported browser generation is isolated", async () => {
    const database = createIndexedDB();
    installEnvironment(database);
    const events = [];
    const vault = makeCore({logger, bus:{emit(event, detail) {
        if (event === "vault:changed") events.push(detail);
    }}});
    await vault.initialize({password:"synthetic master passphrase"});
    const validator = new JsonValidator();
    let generation;
    interceptCrypto({
        async generateKey(generate, algorithm, extractable, usages) {
            if (algorithm.name === "ECDSA") return generate(algorithm, extractable, usages);
            generation = {algorithm, extractable, usages};
            throw new DOMException("Unsupported native algorithm.", "NotSupportedError");
        }
    });

    // Validate every RSA combination and both sets of defaults without generating 18 expensive pairs.
    for (const algorithm of ["RSA-PSS", "RSASSA-PKCS1-v1_5"]) {
        const sizes = [2048, 3072, 4096];
        const hashes = ["SHA-256", "SHA-384", "SHA-512"];
        for (const options of [{algorithm}, ...sizes.flatMap(modulusLength => hashes.map(hash => ({algorithm, modulusLength, hash})))]) {
            assert.equal(validator.validate(options, identityContract.types.keyCreation.schema).valid, true);
            await assert.rejects(vault.keys.create("unsupported", options), error => error.message.includes(algorithm));
            assert.deepEqual(generation, {
                algorithm:{name:algorithm, modulusLength:options.modulusLength ?? 3072, hash:options.hash ?? "SHA-256", publicExponent:new Uint8Array([1, 0, 1])},
                extractable:true, usages:["sign", "verify"]
            });
        }
    }
    await assert.rejects(vault.keys.create("unsupported", {algorithm:"Ed25519"}), /does not support generating Ed25519/u);
    assert.deepEqual(generation, {algorithm:{name:"Ed25519"}, extractable:true, usages:["sign", "verify"]});
    assert.deepEqual(database.records("keys"), []);
    assert.deepEqual(events, []);

    // An unsupported algorithm does not affect the rest of the vault.
    const ecdsa = await vault.keys.create("ecdsa");
    const {namedCurve, ...base} = ecdsa;
    const ed25519 = {...base, algorithm:"Ed25519"};
    const rsa = {...base, algorithm:"RSA-PSS", modulusLength:3072, hash:"SHA-384"};
    for (const info of [ecdsa, ed25519, rsa]) assert.equal(validator.validate(info, identityContract.types.keyInfo.schema).valid, true);
    for (const info of [base, {...ecdsa, hash:"SHA-256"}, {...ed25519, namedCurve}, {...ed25519, hash:"SHA-256"},
        {...base, algorithm:"RSA-PSS", hash:"SHA-384"}, {...base, algorithm:"RSASSA-PKCS1-v1_5", modulusLength:3072}, {...rsa, namedCurve}]) {
        assert.equal(validator.validate(info, identityContract.types.keyInfo.schema).valid, false, JSON.stringify(info));
        assert.equal(validator.validate([info], {type:"array", items:identityContract.types.keyInfo.schema}).valid, false);
    }
    assert.deepEqual(events, [{kind:"key", action:"saved"}]);
});

test("Concurrent Key creation and updates enforce uniqueness and preserve committed fields", async () => {
    const database = createIndexedDB();
    installEnvironment(database);
    const vault = makeCore({logger});
    await vault.initialize({password:"synthetic master passphrase"});
    const duplicateCreates = await Promise.allSettled([vault.keys.create("name"), vault.keys.create("name")]);
    const [winner] = duplicateCreates.filter(result => result.status === "fulfilled");
    assert.equal(duplicateCreates.filter(result => result.status === "fulfilled").length, 1);
    assert.match(duplicateCreates.find(result => result.status === "rejected").reason.message, /already exists/u);
    assert.deepEqual(await vault.keys.getInfo("name"), winner.value);

    await Promise.all([
        vault.keys.update("name", {label:"A"}),
        vault.keys.update("name", {description:"B"})
    ]);
    const revised = await vault.keys.getInfo("name");
    assert.deepEqual(revised, {...winner.value, label:"A", description:"B", revision:3, modifiedAt:revised.modifiedAt});
    const target = await vault.keys.getInfo("name");
    const results = await Promise.allSettled([vault.keys.update("name", {label:"C"}), vault.keys.remove("name")]);
    assert.equal(results[1].status, "fulfilled");
    assert.equal(await vault.keys.has("name"), false);
    assert.equal(database.records("keys").some(record => record.id === target.id), false);
});

test("Key storage failures and aborted writes leave no partial records or mutation events", async () => {
    const database = createIndexedDB();
    installEnvironment(database);
    const events = [];
    const vault = makeCore({logger, bus:{emit(event, detail) {
        if (event === "vault:changed") events.push(detail);
    }}});
    await vault.initialize({password:"synthetic master passphrase"});
    database.onNextAdd("keys", () => { throw new Error("Injected add failure."); });
    await assert.rejects(vault.keys.create("failed"), /Injected add failure/u);
    assert.deepEqual(database.records("keys"), []);
    assert.deepEqual(events, []);
    const original = await vault.keys.create("original");
    database.failNextPut("keys");
    await assert.rejects(vault.keys.update("original", {label:"failed"}), /Injected put failure/u);
    assert.deepEqual(await vault.keys.getInfo("original"), original);
    assert.deepEqual(events, [{kind:"key", action:"saved"}]);

    database.onNextAdd("keys", () => vault.lock());
    await assert.rejects(vault.keys.create("aborted"), /aborted/u);
    await assert.rejects(vault.keys.has("aborted"), /locked/u);
    assert.deepEqual(events, [{kind:"key", action:"saved"}]);
});

test("Key operations reject late generation and metadata from a locked or expired session", async () => {
    const clock = installClock(Date.parse("2026-01-01T00:00:00Z"));
    const database = createIndexedDB();
    installEnvironment(database);
    const vault = makeCore({logger});
    await vault.initialize({password:"synthetic master passphrase"});
    await vault.keys.create("stored", {description:"Preserved"});
    const generating = Promise.withResolvers();
    const resumeGeneration = Promise.withResolvers();
    let exported = 0;
    interceptCrypto({
        async generateKey(generate, algorithm, ...args) {
            if (algorithm.name === "ECDSA") {
                generating.resolve();
                await resumeGeneration.promise;
            }
            return generate(algorithm, ...args);
        },
        exportKey(exportKey, ...args) { exported++; return exportKey(...args); }
    });
    const creation = vault.keys.create("too-late");
    await generating.promise;
    await vault.lock();
    await vault.unlock({password:"synthetic master passphrase"});
    resumeGeneration.resolve();
    await assert.rejects(creation, /locked/u);
    assert.equal(exported, 0);
    assert.equal(await vault.keys.has("too-late"), false);

    const reading = Promise.withResolvers();
    const resumeReading = Promise.withResolvers();
    interceptCrypto({
        async decrypt(decrypt, ...args) {
            const plaintext = await decrypt(...args);
            reading.resolve();
            await resumeReading.promise;
            return plaintext;
        }
    });
    const read = vault.keys.list();
    await reading.promise;
    clock.advance(60 * 60_000, {runTimers:false});
    resumeReading.resolve();
    await assert.rejects(read, /locked/u);
    assert.equal(vault.status, "locked");
    await assert.rejects(vault.keys.has("stored"), /locked/u);

    // Expiration during a different algorithm's generation also prevents persistence.
    await vault.unlock({password:"synthetic master passphrase"});
    const generatingEd = Promise.withResolvers();
    const resumeEd = Promise.withResolvers();
    interceptCrypto({
        async generateKey(generate, algorithm, ...args) {
            if (algorithm.name === "Ed25519") {
                generatingEd.resolve();
                await resumeEd.promise;
            }
            return generate(algorithm, ...args);
        }
    });
    const edCreation = vault.keys.create("expired-ed", {algorithm:"Ed25519"});
    await generatingEd.promise;
    clock.advance(60 * 60_000, {runTimers:false});
    resumeEd.resolve();
    await assert.rejects(edCreation, /locked/u);
    await assert.rejects(vault.keys.has("expired-ed"), /locked/u);
    assert.equal(database.records("keys").some(({name}) => name === "expired-ed"), false);
    assert.equal(exported, 0);
});

const pemOptions = {type:"public", format:"pem", fileName:"original.pem"};
const opaqueFile = Uint8Array.of(0xff, 0x00, 0x42, 0x13);
const certificatePurpose = (record, field) =>
    JSON.stringify(["certificate", 4, field, record.id, record.identityId, record.type, record.format, record.size, record.fingerprint]);

test("Named records always encrypt both metadata fields and merge independent edits", async () => {
    const database = createIndexedDB();
    installEnvironment(database);
    const vault = makeCore({logger});
    const password = "synthetic master passphrase";
    await vault.initialize({password});
    const dek = await unwrapTestDek(database, password);
    const name = "entry";
    await vault.secrets.set(name, "value");
    await vault.keys.create(name);
    await vault.certificates.import(name, opaqueFile, pemOptions);

    for (const [store, update, purpose] of [
        ["secrets", options => vault.secrets.set(name, "value", options), (record, field) => JSON.stringify(["secret", 4, field, record.id, record.identityId])],
        ["keys", options => vault.keys.update(name, options), keyRecordPurpose],
        ["certificates", options => vault.certificates.update(name, options), certificatePurpose]
    ]) {
        const api = vault[store];
        const [created] = database.records(store);
        const read = async (record, field) => new TextDecoder().decode(await crypto.subtle.decrypt(
            vaultCipher(record[field], purpose(record, field)), dek, record[field].ciphertext));
        assert.equal(await read(created, "label"), "");
        assert.equal(await read(created, "description"), "");
        assert.notDeepEqual(created.label.iv, created.description.iv);

        await Promise.all([update({label:"Label"}), update({description:"Description"})]);
        const [edited] = database.records(store);
        assert.equal(await read(edited, "label"), "Label");
        assert.equal(await read(edited, "description"), "Description");
        assert.equal(edited.revision, 3);

        await update({label:""});
        const [cleared] = database.records(store);
        assert.equal(await read(cleared, "label"), "");
        assert.notDeepEqual(cleared.label.iv, edited.label.iv);
        assert.deepEqual(cleared.description, edited.description);

        for (const field of ["label", "description"]) {
            const damaged = {...cleared};
            delete damaged[field];
            database.putRecord(store, damaged);
            await assert.rejects(api.has(name), /metadata is damaged/u);
            await assert.rejects(api.getInfo(name), /metadata is damaged/u);
            await assert.rejects(api.remove(name), /metadata is damaged/u);
            assert.deepEqual(database.records(store), [damaged]);
        }
        database.putRecord(store, cleared);
    }
});

test("Certificates accept opaque PEM, DER, and password-free PKCS#12 imports and preserve the original bytes", async () => {
    const database = createIndexedDB();
    installEnvironment(database);
    const vault = makeCore({logger});
    await vault.initialize({password:"synthetic master passphrase"});
    const api = vault.certificates;
    const source = Uint8Array.of(7, ...opaqueFile, 8);
    const view = source.subarray(1, -1);
    const importing = api.import("pem", view, {...pemOptions, label:"CA", description:"Synthetic file"});
    assert.deepEqual(source, Uint8Array.of(7, ...opaqueFile, 8));
    view[0] = 9;
    const pem = await importing;
    assert.equal(view[0], 9);
    const der = await api.import("der", opaqueFile.slice().buffer, {type:"public", format:"der", fileName:"original.crt"});
    const personal = await api.import("personal", opaqueFile, {type:"personal", format:"pkcs12", fileName:"container.p12"});
    const fingerprint = Buffer.from(await crypto.subtle.digest("SHA-256", opaqueFile)).toString("hex");

    const validator = new JsonValidator();
    const dek = await unwrapTestDek(database, "synthetic master passphrase");
    const records = database.records("certificates");
    // The synthetic bytes need not be a valid certificate in any of the selected formats.
    for (const info of [pem, der, personal]) {
        assert.match(info.id, UUID_PATTERN);
        assert.equal(info.size, opaqueFile.length);
        assert.equal(info.fingerprint, fingerprint);
        assert.equal(info.createdAt, info.modifiedAt);
        assert.equal(info.lastUsedAt, null);
        assert.equal(info.revision, 1);
        assert.equal(validator.validate(info, identityContract.types.certificateInfo.schema).valid, true);
        const record = records.find(item => item.id === info.id);
        assert.equal(record.data.iv.byteLength, 12);
        const plaintext = await crypto.subtle.decrypt(vaultCipher(record.data, certificatePurpose(record, "data")), dek, record.data.ciphertext);
        assert.deepEqual(new Uint8Array(plaintext), opaqueFile);
        assert.deepEqual(await api.getInfo(info.name), info);
    }
    assert.equal(personal.label, "");
    assert.equal(personal.description, "");
    assert.equal(pem.label, "CA");
    assert.equal(await api.getInfo("missing"), undefined);

    // Check independent ciphertexts and the exact authenticated contexts.
    const record = records.find(item => item.id === pem.id);
    const fields = { fileName:pem.fileName, label:pem.label, description:pem.description};
    const ivs = new Set([Buffer.from(record.data.iv).toString("hex")]);
    for (const [field, expected] of Object.entries(fields)) {
        const {iv, ciphertext} = record[field];
        ivs.add(Buffer.from(iv).toString("hex"));
        assert.equal(iv.byteLength, 12);
        const plaintext = await crypto.subtle.decrypt(vaultCipher(record[field], certificatePurpose(record, field)), dek, ciphertext);
        assert.deepEqual(new Uint8Array(plaintext), typeof expected === "string" ? new TextEncoder().encode(expected) : expected);
    }
    assert.equal(ivs.size, 4);
    const listed = await api.list();
    assert.deepEqual(listed, [der, pem, personal]);
    assert.ok(validator.validate(listed, {type:"array", items:identityContract.types.certificateInfo.schema}).valid);
    assert.equal(validator.validate([{...personal, format:"pem"}], {type:"array", items:identityContract.types.certificateInfo.schema}).valid, false);
    assert.equal(validator.validate({...pemOptions, format:"pkcs12"}, identityContract.types.certificateImport.schema).valid, false);
});

test("Certificate options validate before writing and require authentication", async () => {
    const database = createIndexedDB();
    installEnvironment(database);
    const vault = makeCore({logger, dialog:{open() { assert.fail("Certificates must never prompt."); }}});
    await vault.initialize({password:"synthetic master passphrase"});
    const {import:importFile, has, getInfo, list, update, remove} = vault.certificates;
    for (const options of [
        undefined, [], null, {}, {...pemOptions, type:"unknown"}, {...pemOptions, format:"PKCS7"}, {...pemOptions, type:"personal"},
        {...pemOptions, format:"pkcs12"}, {...pemOptions, password:"should not exist"}, {...pemOptions, label:10},
        {...pemOptions, description:null}, {...pemOptions, [Symbol("unknown")]:true}
    ]) {
        await assert.rejects(importFile("invalid", opaqueFile, options), TypeError);
    }
    for (const fileName of ["", ".", "..", "sub/file.pem", "sub\\file.pem", "file.pem\0", "CON.pfx", "NUL", "file.pem. ", "foo:bar"]) {
        await assert.rejects(importFile("invalid", opaqueFile, {...pemOptions, fileName}), /filename/u);
    }
    const limit = 10 * 1024 * 1024;
    for (const data of ["text", [], new ArrayBuffer(0), new Uint8Array(limit + 1)]) {
        await assert.rejects(importFile("invalid", data, pemOptions), /binary.*10 MiB/u);
    }
    await assert.rejects(importFile("   ", opaqueFile, pemOptions), /name/u);
    assert.deepEqual(database.records("certificates"), []);
    const boundary = await importFile("limit", new ArrayBuffer(limit), pemOptions);
    assert.equal(boundary.size, limit);
    await importFile("stored", opaqueFile, pemOptions);
    for (const options of [undefined, null, [], {fileName:"changed"}, {type:"personal"}, {size:4}, {fingerprint:"changed"}]) {
        await assert.rejects(update("stored", options), TypeError);
    }

    await vault.lock();
    await assert.rejects(has("stored"), /locked/u);
    await assert.rejects(has("Stored"), TypeError);
    for (const operation of [
        () => importFile("late", opaqueFile, pemOptions), () => getInfo("stored"), list,
        () => update("stored", {}), () => remove("missing")
    ]) {
        await assert.rejects(operation, /locked/u);
    }
    await vault.unlock({password:"synthetic master passphrase"});
    assert.equal((await getInfo("stored")).revision, 1);
});

test("Certificate writes merge concurrent edits, preserve binary material, and emit only committed mutations", async () => {
    const database = createIndexedDB();
    installEnvironment(database);
    const events = [];
    const vault = makeCore({logger, bus:{emit(event, detail) {
        if (event === "vault:changed") events.push(detail);
    }}});
    await vault.initialize({password:"synthetic master passphrase"});
    await vault.secrets.set("name", "secret");
    await vault.keys.create("name");
    await vault.passkeys.add({id:"name", label:"Passkey", password:"synthetic master passphrase"});
    events.length = 0;
    const api = vault.certificates;

    // A competing import can never overwrite the committed record.
    const results = await Promise.allSettled([api.import("name", opaqueFile, pemOptions), api.import("name", opaqueFile, pemOptions)]);
    const [winner] = results.filter(result => result.status === "fulfilled");
    assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
    assert.match(results.find(result => result.status === "rejected").reason.message, /already exists/u);
    const [initialRecord] = database.records("certificates");
    await api.import("other", opaqueFile, pemOptions);
    await api.update("name", {});
    await api.remove("missing");

    // Metadata operations leave file ciphertext unopened, even if it is corrupt.
    const damaged = {...initialRecord, data:null};
    database.putRecord("certificates", damaged);
    assert.deepEqual(await api.getInfo("name"), winner.value);
    assert.deepEqual(await Promise.all([api.update("name", {label:"A"}), api.update("name", {description:"B"})]), [undefined, undefined]);
    const revised = await api.getInfo("name");
    assert.deepEqual(revised, {...winner.value, label:"A", description:"B", revision:3, modifiedAt:revised.modifiedAt});
    const persisted = database.records("certificates").find(record => record.id === winner.value.id);
    assert.equal(persisted.data, null);
    assert.deepEqual(persisted.fileName, initialRecord.fileName);
    assert.equal((await api.list()).length, 2);
    assert.equal(await api.remove("name"), undefined);
    assert.equal(await api.has("name"), false);
    assert.equal(await vault.secrets.get("name"), "secret");
    assert.equal(await vault.keys.has("name"), true);
    assert.equal((await vault.passkeys.list())[0].id, "name");
    assert.deepEqual(events, ["saved", "saved", "saved", "saved", "removed"].map(action => ({kind:"certificate", action})));
});

test("Certificate identity, metadata, ciphertext, size, and file fingerprint are authenticated", async () => {
    const database = createIndexedDB();
    installEnvironment(database);
    const vault = makeCore({logger});
    await vault.initialize({password:"synthetic master passphrase"});
    const api = vault.certificates;
    await api.import("stored", opaqueFile, pemOptions);
    const [original] = database.records("certificates");
    for (const fields of [
        {type:"personal", format:"pkcs12"}, {format:"der"}, {size:original.size + 1}, {fingerprint:"f".repeat(64)},
        {fileName:original.label}, {format:"bad:format"}, {size:-1}
    ]) {
        const tampered = {...original, ...fields};
        database.putRecord("certificates", tampered);
        await assert.rejects(api.getInfo("stored"), /damaged/u);
        await assert.rejects(api.update("stored", {description:"Changed"}), /damaged/u);
        assert.deepEqual(database.records("certificates"), [tampered]);
    }
    // Check payload authentication directly against encrypted storage.
    const dek = await unwrapTestDek(database, "synthetic master passphrase");
    const ciphertext = original.data.ciphertext.slice(0);
    new Uint8Array(ciphertext)[0] ^= 1;
    const cipher = vaultCipher(original.data, certificatePurpose(original, "data"));
    await assert.rejects(crypto.subtle.decrypt(cipher, dek, ciphertext), {name:"OperationError"});
    await assert.rejects(crypto.subtle.decrypt(cipher, dek, ciphertext.slice(1)), {name:"OperationError"});
});

test("Certificate write failures and aborted transactions preserve existing records", async () => {
    const clock = installClock(Date.parse("2026-01-01T00:00:00Z"));
    const database = createIndexedDB();
    installEnvironment(database);
    const events = [];
    const vault = makeCore({logger, bus:{emit(event, detail) {
        if (event === "vault:changed") events.push(detail);
    }}});
    await vault.initialize({password:"synthetic master passphrase"});
    const api = vault.certificates;
    database.onNextAdd("certificates", () => { throw new Error("Injected add failure."); });
    await assert.rejects(api.import("failed", opaqueFile, pemOptions), /Injected add failure/u);
    assert.deepEqual(database.records("certificates"), []);
    const original = await api.import("stored", opaqueFile, pemOptions);
    database.failNextPut("certificates");
    await assert.rejects(api.update("stored", {description:"failed"}), /Injected put failure/u);
    assert.deepEqual(await api.getInfo("stored"), original);
    database.onNextAdd("certificates", () => vault.lock());
    await assert.rejects(api.import("aborted", opaqueFile, pemOptions), /aborted|locked/u);
    await assert.rejects(api.has("aborted"), /locked/u);
    await vault.unlock({password:"synthetic master passphrase"});
    database.onNextAdd("certificates", () => clock.advance(60 * 60_000, {runTimers:false}));
    await assert.rejects(api.import("expired-on-write", opaqueFile, pemOptions), /locked/u);
    await assert.rejects(api.has("expired-on-write"), /locked/u);
    assert.deepEqual(events, [{kind:"certificate", action:"saved"}]);
});

for (const interruption of ["lock", "expiration"]) {
    test("Certificate import discards late data after " + interruption, async () => {
        const clock = installClock(Date.parse("2026-01-01T00:00:00Z"));
        const database = createIndexedDB();
        installEnvironment(database);
        const vault = makeCore({logger});
        const password = "synthetic master passphrase";
        await vault.initialize({password});
        const api = vault.certificates;
        const interrupt = () => {
            if (interruption === "lock") vault.lock();
            else clock.advance(60 * 60_000, {runTimers:false});
        };
        await vault.unlock({password});
        const encrypting = Promise.withResolvers();
        const resumeEncryption = Promise.withResolvers();
        interceptCrypto({
            async encrypt(encrypt, algorithm, key, data) {
                if (new TextDecoder().decode(algorithm.additionalData).startsWith('xshell-vault:v2:["certificate",4,"data",')) {
                    encrypting.resolve(data);
                    await resumeEncryption.promise;
                }
                return encrypt(algorithm, key, data);
            }
        });
        const importing = api.import("late", opaqueFile, pemOptions);
        const ownedImportBytes = await encrypting.promise;
        interrupt();
        if (interruption === "lock") await vault.unlock({password});
        resumeEncryption.resolve();
        await assert.rejects(importing, /locked/u);
        assert.deepEqual(ownedImportBytes, new Uint8Array(opaqueFile.length));
        assert.deepEqual(opaqueFile, Uint8Array.of(0xff, 0x00, 0x42, 0x13));
        if (vault.status === "locked") await vault.unlock({password});
        assert.equal(await api.has("late"), false);

    });
}

test("initialization enforces the Unicode password policy before deriving a key", async () => {
    const database = createIndexedDB();
    installEnvironment(database);
    const vault = makeCore({logger});
    const validator = new JsonValidator();
    const schema = contract.types.credentials.schema;
    let derivations = 0;
    interceptCrypto({
        deriveKey(method, ...args) { derivations++; return method(...args); }
    });

    for (const password of ["short pass", "🔑".repeat(11)]) {
        assert.equal(validator.validate({password}, schema).valid, false);
        await assert.rejects(vault.initialize({password}), /at least 12 Unicode code points/u);
    }
    assert.equal(derivations, 0);
    assert.deepEqual(database.records("metadata"), []);

    const password = "  " + "🔑".repeat(14) + " cafe\u0301 " + "synthetic words ".repeat(20) + " ";
    assert.equal(validator.validate({password:"🔑".repeat(12)}, schema).valid, true);
    assert.equal(validator.validate({password}, schema).valid, true);
    await vault.initialize({password});
    await vault.lock();
    await assert.rejects(vault.unlock({password:password.trim()}), /Invalid master password/u);
    await assert.rejects(vault.unlock({password:password.normalize()}), /Invalid master password/u);
    await vault.unlock({password});
    assert.equal(vault.status, "unlocked");
    assert.equal(validator.validate({password:"x"}, contract.types.unlockCredentials.schema).valid, true);
    assert.equal(validator.validate({password:"x", id:"test"}, contract.types.passkeyEnrollment.schema).valid, true);
    assert.equal(validator.validate({password:"x", id:"test", label:""}, contract.types.passkeyEnrollment.schema).valid, true);
    assert.equal(validator.validate({label:""}, contract.types.passkeyMetadata.schema).valid, true);
    assert.equal(validator.validate({label:null}, contract.types.passkeyMetadata.schema).valid, false);

    // Check an exact 12-code-point password through the Service too.
    installEnvironment(createIndexedDB());
    const minimum = makeCore({logger});
    await minimum.initialize({password:"🔑".repeat(12)});
    assert.equal(minimum.status, "unlocked");
});

test("Vault rejects malformed and unsupported persisted KDFs before Web Crypto and stays initialized", async () => {
    const database = createIndexedDB();
    installEnvironment(database);
    const vault = new Vault({logger});
    const password = "synthetic master passphrase";
    await vault.initialize({password});
    await vault.lock();
    const [valid] = database.records("metadata");
    let derivations = 0;
    interceptCrypto({
        deriveKey(method, ...args) { derivations++; return method(...args); }
    });

    for (const [changes, error] of [
        [{iterations:599_999}, /metadata is damaged/u], [{iterations:5_000_001}, /metadata is damaged/u],
        [{iterations:undefined}, /metadata is damaged/u], [{salt:new Uint8Array(15)}, /metadata is damaged/u],
        [{unexpected:true}, /metadata is damaged/u], [{algorithm:"PBKDF2-SHA-512"}, /Unsupported Vault password KDF algorithm/u]
    ]) {
        const metadata = {...valid, password:{...valid.password, kdf:{...valid.password.kdf, ...changes}}};
        database.putRecord("metadata", metadata);
        await assert.rejects(vault.unlock({password}), error);
        assert.equal(vault.status, "locked");
    }
    installEnvironment(database);
    const restarted = new Vault({logger});
    assert.equal(await restarted.ready(), "locked");
    await assert.rejects(restarted.unlock({password}), /Unsupported Vault password KDF algorithm/u);
    await assert.rejects(restarted.initialize({password}), /already initialized/u);
    assert.equal(derivations, 0);
    database.putRecord("metadata", valid);
    await restarted.unlock({password});
    assert.equal(derivations, 1);
});

test("password unlock uses the stored PBKDF2 parameters once and never rewrites the wrapper", async () => {
    const database = createIndexedDB();
    installEnvironment(database);
    const vault = makeCore({logger});
    const password = "  synthetic stronger 🔑 password  ";
    await vault.initialize({password});
    await vault.secrets.set("token", "protected by the original DEK");
    await vault.lock();
    const [original] = database.records("metadata");
    const stronger = await rewrapTestPassword(original, password, 1_200_000);
    const {kdf} = stronger.password;
    const calls = [];
    interceptCrypto({
        deriveKey(derive, params, ...args) {
            calls.push([params.iterations, params.salt]);
            return derive(params, ...args);
        }
    });

    // Both classic and stronger wrappers unlock with the same encrypted records.
    for (const metadata of [original, stronger]) {
        database.putRecord("metadata", metadata);
        calls.length = 0;
        await vault.unlock({password});
        assert.deepEqual(calls, [[metadata.password.kdf.iterations, metadata.password.kdf.salt]]);
        assert.equal(await vault.secrets.get("token"), "protected by the original DEK");
        assert.deepEqual(database.records("metadata"), [metadata]);
        await vault.lock();
    }

    // A valid but altered iteration count or salt cannot decrypt the original wrapper; no retry uses the defaults.
    const alteredSalt = kdf.salt.slice();
    alteredSalt[0] ^= 1;
    const damaged = copy(stronger);
    new Uint8Array(damaged.password.wrappedDek.ciphertext)[0] ^= 1;
    for (const [metadata, candidate] of [[stronger, password.trim()], [damaged, password],
        [{...stronger, password:{...stronger.password, kdf:{...kdf, iterations:600_001}}}, password],
        [{...stronger, password:{...stronger.password, kdf:{...kdf, salt:alteredSalt}}}, password]]) {
        database.putRecord("metadata", metadata);
        calls.length = 0;
        await assert.rejects(vault.unlock({password:candidate}), /Invalid master password or damaged Vault/u);
        assert.deepEqual(calls, [[metadata.password.kdf.iterations, metadata.password.kdf.salt]]);
        assert.deepEqual(database.records("metadata"), [metadata]);
        assert.equal(vault.status, "locked");
    }
});

for (const interruption of ["lock", "cancellation", "wrapper conflict"]) {
    test(`late password derivation cannot activate a session after ${interruption}`, {timeout:10_000}, async () => {
        const database = createIndexedDB();
        installEnvironment(database);
        const vault = makeCore({logger});
        const password = "synthetic master passphrase";
        await vault.initialize({password});
        await vault.lock();
        const ready = Promise.withResolvers(), proceed = Promise.withResolvers();
        const abort = new AbortController();
        interceptCrypto({
            async deriveKey(derive, ...args) {
                const pending = derive(...args);
                ready.resolve();
                await proceed.promise;
                return pending;
            }
        });
        const expected = interruption === "lock" ? /locked during unlocking/u
            : interruption === "cancellation" ? {name:"AbortError"} : /metadata changed during authentication/u;
        const rejection = assert.rejects(vault.unlock({password}, abort.signal), expected);
        await ready.promise;
        await assert.rejects(vault.unlock({password}), /authentication is already in progress/u);
        if (interruption === "lock") vault.lock();
        if (interruption === "cancellation") abort.abort();
        if (interruption === "wrapper conflict") {
            const [metadata] = database.records("metadata");
            metadata.password.kdf.iterations++;
            database.putRecord("metadata", metadata);
        }
        proceed.resolve();
        await rejection;
        assert.equal(vault.status, "locked");
    });
}

const minute = 60_000;

test("the duration is persisted, bounded, and applied at the next successful authentication", async () => {
    const clock = installClock(Date.parse("2026-01-01T00:00:00Z"));
    const database = createIndexedDB();
    installEnvironment(database);
    const events = [];
    const vault = makeCore({logger, bus:{emit(type, detail) { events.push({type, detail}); }}});
    const password = "synthetic master passphrase";
    const schema = contract.types.sessionMinutes.schema;
    const validator = new JsonValidator();
    assert.deepEqual(schema, {type:"integer", minimum:0, maximum:43_200, default:60});
    assert.equal(await vault.ready(), "uninitialized");
    assert.equal(vault.sessionMinutes, schema.default);
    assert.equal(vault.sessionExpiresAt, null);
    await assert.rejects(vault.setSessionMinutes(240), /locked/u);
    await vault.initialize({password});
    const initialDeadline = new Date(clock.now + 60 * minute).toISOString();
    assert.equal(vault.sessionExpiresAt, initialDeadline);
    const [initialMetadata] = database.records("metadata");
    assert.equal(initialMetadata.sessionMinutes, 60);
    assert.equal(clock.pendingTimers, 1);
    clock.advance(minute);

    for (const invalid of [-1, 15.5, 43_201, "60", null, undefined, true, {}, [60]]) {
        if (invalid !== undefined) assert.equal(validator.validate(invalid, schema).valid, false);
        await assert.rejects(vault.setSessionMinutes(invalid), /Unsupported Vault session duration/u);
    }
    const epoch = vault.sessionEpoch();
    const settingsEvents = () => events.filter(({type}) => type === "vault:settings-changed");
    for (const minutes of [0, 1, 15, 17, 30, 60, 61, 120, 240, 480, 1441, 4320, 10080, 43_199, 43_200, 1440]) {
        assert.equal(validator.validate(minutes, schema).valid, true);
        await vault.setSessionMinutes(minutes);
        assert.equal(vault.sessionMinutes, minutes);
        assert.equal(vault.sessionExpiresAt, initialDeadline);
        assert.equal(vault.sessionEpoch(), epoch);
        assert.equal(clock.pendingTimers, 1);
        assert.equal(clock.nextDelay, 59 * minute);
        assert.deepEqual(database.records("metadata"), [{...initialMetadata, sessionMinutes:minutes}]);
    }
    const saved = settingsEvents();
    await vault.setSessionMinutes(1440);
    assert.deepEqual(settingsEvents(), saved);
    database.failNextPut("metadata");
    await assert.rejects(vault.setSessionMinutes(15), /Injected put failure/u);
    assert.equal(vault.sessionMinutes, 1440);
    assert.deepEqual(settingsEvents(), saved);

    clock.advance(59 * minute);
    assert.equal(vault.status, "locked");
    assert.equal(vault.sessionExpiresAt, null);
    assert.equal(clock.pendingTimers, 0);
    const reopened = makeCore({logger});
    assert.equal(await reopened.ready(), "locked");
    assert.equal(reopened.sessionMinutes, 1440);
    await reopened.unlock({password});
    assert.equal(reopened.sessionExpiresAt, new Date(clock.now + 1440 * minute).toISOString());
    await reopened.lock();
    assert.equal(reopened.sessionExpiresAt, null);
    assert.equal(clock.pendingTimers, 0);
});

test("Vault discovery rejects missing or invalid durations without modifying the metadata", async () => {
    const database = createIndexedDB();
    installEnvironment(database);
    const vault = makeCore({logger});
    await vault.initialize({password:"synthetic master passphrase"});
    await vault.lock();
    const [valid] = database.records("metadata");
    for (const setting of [undefined, -1, null, "60", 15.5, 43_201]) {
        const metadata = {...valid, sessionMinutes:setting};
        if (setting === undefined) delete metadata.sessionMinutes;
        database.putRecord("metadata", metadata);
        await assert.rejects(makeCore({logger}).ready(), /invalid session duration/u);
        assert.deepEqual(database.records("metadata"), [metadata]);
    }
});

test("switching to and from unlimited duration preserves the active session until authentication", async () => {
    const clock = installClock(Date.parse("2026-01-01T00:00:00Z"));
    installEnvironment(createIndexedDB());
    const vault = makeCore({logger});
    const password = "synthetic master passphrase";
    await vault.initialize({password});
    await vault.secrets.set("token", "value");
    const deadline = vault.sessionExpiresAt;
    const finiteEpoch = vault.sessionEpoch();
    await vault.setSessionMinutes(0);
    assert.equal(vault.sessionExpiresAt, deadline);
    assert.equal(vault.sessionEpoch(), finiteEpoch);
    assert.equal(clock.pendingTimers, 1);
    await vault.lock();
    await vault.unlock({password});
    assert.equal(vault.status, "unlocked");
    assert.equal(vault.sessionExpiresAt, null);
    assert.equal(clock.pendingTimers, 0);

    // Saving a finite duration leaves the current unlimited session valid.
    clock.advance(43_201 * minute);
    const unlimitedEpoch = vault.sessionEpoch();
    assert.equal(await vault.secrets.get("token"), "value");
    await vault.setSessionMinutes(17);
    assert.equal(vault.sessionExpiresAt, null);
    assert.equal(vault.sessionEpoch(), unlimitedEpoch);
    assert.equal(clock.pendingTimers, 0);
    clock.advance(18 * minute);
    assert.equal(await vault.secrets.get("token"), "value");
    await vault.lock();
    assert.equal(vault.status, "locked");
    await assert.rejects(vault.secrets.get("token"), /locked/u);
    await vault.unlock({password});
    assert.equal(vault.sessionExpiresAt, new Date(clock.now + 17 * minute).toISOString());
    assert.equal(clock.nextDelay, 17 * minute);
});

test("a 30-day session reschedules at the browser timer ceiling and locks at its actual deadline", async () => {
    const clock = installClock(Date.parse("2026-01-01T00:00:00Z"));
    installEnvironment(createIndexedDB());
    const vault = makeCore({logger});
    const password = "synthetic master passphrase";
    await vault.initialize({password});
    await vault.setSessionMinutes(43_200);
    await vault.lock();
    await vault.unlock({password});
    const duration = 43_200 * minute;
    const deadline = new Date(clock.now + duration).toISOString();
    const timerLimit = 2_147_483_647;
    assert.equal(vault.sessionExpiresAt, deadline);
    assert.equal(clock.nextDelay, timerLimit);

    clock.advance(timerLimit);
    assert.equal(vault.status, "unlocked");
    assert.equal(vault.sessionExpiresAt, deadline);
    assert.equal(clock.nextDelay, duration - timerLimit);
    clock.advance(duration - timerLimit - 1);
    assert.equal(vault.status, "unlocked");
    clock.advance(1);
    assert.equal(vault.status, "locked");
    assert.equal(vault.sessionExpiresAt, null);
    assert.equal(clock.pendingTimers, 0);
});

test("authentication uses settings committed while Web Crypto was in flight", async () => {
    const clock = installClock(Date.parse("2026-01-01T00:00:00Z"));
    const database = createIndexedDB();
    installEnvironment(database);
    const vault = makeCore({logger});
    const password = "synthetic master passphrase";
    await vault.initialize({password});
    const previousDeadline = vault.sessionExpiresAt;
    const started = Promise.withResolvers(), proceed = Promise.withResolvers();
    interceptCrypto({
        async deriveKey(method, ...args) {
            started.resolve();
            await proceed.promise;
            return method(...args);
        }
    });
    const authenticating = vault.unlock({password});
    await started.promise;
    await Promise.all([vault.setSessionMinutes(30), vault.setSessionMinutes(480)]);
    assert.equal(vault.sessionExpiresAt, previousDeadline);
    assert.equal(vault.sessionMinutes, 480);
    clock.advance(minute);
    proceed.resolve();
    await authenticating;
    assert.equal(vault.sessionExpiresAt, new Date(clock.now + 480 * minute).toISOString());
    assert.equal(database.records("metadata")[0].sessionMinutes, 480);
});

test("suspended timers cannot permit late data disclosure or revive an expired session", async () => {
    const clock = installClock(Date.parse("2026-01-01T00:00:00Z"));
    const database = createIndexedDB();
    installEnvironment(database);
    const password = "synthetic master passphrase";
    const vault = makeCore({logger});
    await vault.initialize({password});
    await vault.secrets.set("token", "value");
    const started = Promise.withResolvers();
    const gate = Promise.withResolvers();
    interceptCrypto({
        async decrypt(method, params, ...args) {
            if (new TextDecoder().decode(params.additionalData).startsWith('xshell-vault:v2:["secret",4,"value",')) {
                started.resolve();
                await gate.promise;
            }
            return method(params, ...args);
        }
    });
    const read = vault.secrets.get("token");
    await started.promise;
    clock.advance(60 * minute, {runTimers:false});
    gate.resolve();
    await assert.rejects(read, /locked during/u);
    assert.equal(vault.status, "locked");
    assert.equal(clock.pendingTimers, 0);

    await vault.unlock({password});
    clock.advance(60 * minute, {runTimers:false});
    await assert.rejects(vault.keys.list(), /locked/u);
    await vault.unlock({password});
    clock.advance(60 * minute, {runTimers:false});
    assert.equal(await makeCore({logger}).ready(), "locked");
});

test("passkey authentication applies the configured deadline and expiration aborts tracked writes", async () => {
    const clock = installClock(Date.parse("2026-01-01T00:00:00Z"));
    const database = createIndexedDB();
    installEnvironment(database);
    const password = "synthetic master passphrase";
    const vault = makeCore({logger});
    await vault.initialize({password});
    await vault.passkeys.add({id:"test", label:"Test", password});
    await vault.setSessionMinutes(30);
    await vault.lock();
    await vault.unlockWithPasskey({id:"test"});
    assert.equal(vault.sessionExpiresAt, new Date(clock.now + 30 * minute).toISOString());

    database.onNextAdd("secrets", () => clock.advance(30 * minute));
    await assert.rejects(vault.secrets.set("token", "value"), /aborted|locked/u);
    assert.equal(vault.status, "locked");
    assert.equal(clock.pendingTimers, 0);
    assert.deepEqual(database.records("secrets"), []);
});

test("Secrets, Keys, and Certificates authenticate exact names for every protected operation", async () => {
    const database = createIndexedDB();
    installEnvironment(database);
    const vault = makeCore({logger});
    const password = "synthetic master passphrase";
    await vault.initialize({password});
    const oldName = "original";
    const collections = [
        {store:"secrets", add:name => vault.secrets.set(name, "value"), change:name => vault.secrets.set(name, "new value"), read:name => vault.secrets.get(name)},
        {store:"keys", add:name => vault.keys.create(name), change:name => vault.keys.update(name, {label:"new"}), read:name => vault.keys.getInfo(name)},
        {store:"certificates", add:name => vault.certificates.import(name, Uint8Array.of(1, 2, 3), {type:"public", format:"der", fileName:"test.der"}),
            change:name => vault.certificates.update(name, {label:"new"}), read:name => vault.certificates.getInfo(name)}
    ];
    for (const {add} of collections) {
        await add(oldName);
        await add("duplicate");
    }
    const records = collections.map(({store}) => database.records(store).find(record => record.name === oldName));
    for (const [index, {store, change, read}] of collections.entries()) {
        const api = vault[store];
        const original = records[index];
        const other = database.records(store).find(record => record.name === "duplicate");
        assert.equal(original.authenticatedName.iv.byteLength, 12);
        const tamperedName = "tampered";
        database.putRecord(store, {...original, name:tamperedName});
        await assert.rejects(api.has(tamperedName), /authenticated name/u);
        for (const operation of [
            () => read(tamperedName), () => api.getInfo(tamperedName), () => api.list(), () => change(tamperedName),
            () => api.remove(tamperedName)
        ]) await assert.rejects(operation, /authenticated name/u);
        assert.equal(database.records(store).find(record => record.id === original.id).name, tamperedName);

        for (const authenticatedName of [undefined, {iv:new Uint8Array(12), ciphertext:"invalid"},
            other.authenticatedName, records[(index + 1) % records.length].authenticatedName]) {
            database.putRecord(store, {...original, authenticatedName});
            await assert.rejects(api.getInfo(oldName), /authenticated name/u);
            await assert.rejects(change(oldName), /authenticated name/u);
        }
        database.putRecord(store, original);

        assert.deepEqual(database.records(store).find(record => record.id === original.id), original);
    }

    await vault.lock();
    for (const {store} of collections) await assert.rejects(vault[store].has(oldName), /locked/u);
    await vault.unlock({password});
    const purposes = [];
    interceptCrypto({
        decrypt(method, params, ...args) {
            purposes.push(new TextDecoder().decode(params.additionalData));
            return method(params, ...args);
        }
    });
    for (const {store} of collections) await vault[store].remove(oldName);
    assert.deepEqual(purposes.map(purpose => JSON.parse(purpose.slice("xshell-vault:v2:".length)).slice(0, 3)),
        [["secret", 4, "name"], ["key", 4, "name"], ["certificate", 4, "name"]]);
});

test("named mutations reject stale authenticated-name ciphertext and replacement identities", async () => {
    const database = createIndexedDB();
    installEnvironment(database);
    const vault = makeCore({logger});
    await vault.initialize({password:"synthetic master passphrase"});
    const certOptions = {type:"public", format:"der", fileName:"test.der"};
    const operations = [
        {store:"secrets", add:name => vault.secrets.set(name, "value"), update:() => vault.secrets.set("selected", "new")},
        {store:"keys", add:name => vault.keys.create(name), update:() => vault.keys.update("selected", {label:"new"})},
        {store:"certificates", add:name => vault.certificates.import(name, Uint8Array.of(1), certOptions),
            update:() => vault.certificates.update("selected", {label:"new"})}
    ];
    const native = crypto;
    for (const {store, add, update} of operations) {
        const api = vault[store];
        await add("selected");
        const original = database.records(store).find(record => record.name === "selected");
        let suspend;
        setGlobal("crypto", native);
        interceptCrypto({
            async decrypt(method, params, ...args) {
                const pending = suspend;
                if (pending && new TextDecoder().decode(params.additionalData).includes('",4,"name",')) {
                    suspend = null;
                    const plaintext = await method(params, ...args);
                    pending.started.resolve();
                    await pending.gate.promise;
                    return plaintext;
                }
                return method(params, ...args);
            }
        });
        const pause = async operation => {
            const pending = {started:Promise.withResolvers(), gate:Promise.withResolvers()};
            suspend = pending;
            const result = operation();
            await pending.started.promise;
            return {result, finish:pending.gate.resolve};
        };

        // An out-of-band replacement of the name ciphertext invalidates a verified snapshot.
        const updating = await pause(update);
        database.putRecord(store, {...original, authenticatedName:{...original.authenticatedName, iv:new Uint8Array(12)}});
        updating.finish();
        await assert.rejects(updating.result, /changed during/u);
        database.putRecord(store, original);

        // A replacement under the old index must never be the target of an in-flight deletion.
        const removing = await pause(() => api.remove("selected"));
        await api.remove("selected");
        await add("selected");
        const replacement = await api.getInfo("selected");
        assert.notEqual(replacement.id, original.id);
        removing.finish();
        await assert.rejects(removing.result, /changed during/u);
        assert.equal((await api.getInfo("selected")).id, replacement.id);
        setGlobal("crypto", native);
    }
});

test("initialization and unlock reject unknown authentication properties", async () => {
    const database = createIndexedDB();
    installEnvironment(database);
    const vault = makeCore({logger});
    const password = "synthetic master passphrase";
    await assert.rejects(vault.initialize({password, remember:true}), /unknown property/u);
    await assert.rejects(vault.initialize({password, kdf:{iterations:1_200_000}}), /unknown property/u);
    assert.deepEqual(database.records("metadata"), []);
    let derived;
    interceptCrypto({
        deriveKey(derive, params, ...args) {
            derived = params;
            return derive(params, ...args);
        }
    });
    await vault.initialize({password});
    const [{password:{kdf}}] = database.records("metadata");
    assert.equal(kdf.iterations, 600_000);
    assert.deepEqual(derived, {name:"PBKDF2", hash:"SHA-256", iterations:kdf.iterations, salt:kdf.salt});
    await vault.lock();
    await assert.rejects(vault.unlock({password, rememberSession:false}), /unknown property/u);
    await assert.rejects(vault.unlockWithPasskey({id:"device", remember:true}), /unknown property/u);
    assert.equal(vault.status, "locked");

    // A separate initialization persists the same policy with its own salt.
    const separate = createIndexedDB();
    installEnvironment(separate);
    await makeCore({logger}).initialize({password});
    const second = separate.records("metadata")[0].password.kdf;
    assert.equal(second.iterations, kdf.iterations);
    assert.notDeepEqual(second.salt, kdf.salt);
});

test("password changes preserve stronger KDF settings, the same DEK, all stored entities, and passkeys", async t => {
    const database = createIndexedDB();
    const webauthn = installEnvironment(database);
    const vault = createVault();
    const currentPassword = "  original synthetic 🔑  ";
    const newPassword = "  e\u0301 🗝️🗝️🗝️  ";
    const options = {currentPassword, newPassword};
    await vault.initialize({password:currentPassword});
    await vault.setSessionMinutes(137);
    await vault.secrets.set("token", {value:"synthetic"});
    await vault.keys.create("signature");
    await vault.certificates.import("certificate", Uint8Array.of(1, 2), {type:"public", format:"der", fileName:"certificate.der"});
    const indexedDB = globalThis.indexedDB;
    const identityId = ownerId;
    await vault.connections.create("service", {identityId, authType:"httpBearer", realm:"https://service.test/", authInfo:{token:"synthetic"}});
    const [original] = database.records("metadata");
    database.putRecord("metadata", await rewrapTestPassword(original, currentPassword, 1_200_000));
    const derivations = [];
    interceptCrypto({
        deriveKey(derive, params, ...args) {
            derivations.push(params);
            return derive(params, ...args);
        }
    });
    await vault.passkeys.add({id:"laptop", label:"Laptop", password:currentPassword});
    assert.deepEqual(derivations.map(params => [params.name, params.hash, params.iterations]), [
        ["PBKDF2", "SHA-256", 1_200_000], ["HKDF", "SHA-256", undefined], ["PBKDF2", "SHA-256", 1_200_000]
    ]);
    const oldDek = await unwrapTestDek(database, currentPassword);
    const [before] = database.records("metadata");
    const snapshot = () => Object.fromEntries(Object.keys(database.schema()).filter(store => store !== "metadata")
        .map(store => [store, database.records(store)]));
    const entities = snapshot();

    // Both an incorrect credential and a failed metadata write leave storage and the session untouched.
    const deadline = vault.sessionExpiresAt;
    await assert.rejects(vault.changePassword({...options, currentPassword:currentPassword.trim()}), /Invalid master password/u);
    database.failNextPut("metadata");
    await assert.rejects(vault.changePassword(options));
    assert.deepEqual(database.records("metadata"), [before]);
    assert.equal(vault.status, "unlocked");
    assert.equal(vault.sessionExpiresAt, deadline);

    await vault.unlockWithPasskey({id:"laptop"});
    const usedEntities = snapshot();
    assert.deepEqual({...usedEntities, passkeys:entities.passkeys}, entities);
    await assert.rejects(vault.changePassword({newPassword}), TypeError);
    await assert.rejects(vault.changePassword({...options, currentPassword:"wrong password"}), /Invalid master password/u);
    assert.equal(await vault.changePassword(options), undefined);
    assert.equal(vault.status, "locked");
    assert.equal(vault.sessionExpiresAt, null);
    assert.equal(vault.sessionMinutes, 137);
    const [after] = database.records("metadata");
    assert.deepEqual({...after, password:before.password}, before);
    assert.deepEqual(snapshot(), usedEntities);
    assert.equal(after.password.kdf.algorithm, "PBKDF2-SHA-256");
    assert.equal(after.password.kdf.iterations, 1_200_000);
    assert.equal(after.password.kdf.salt.byteLength, 16);
    assert.equal(after.password.wrappedDek.iv.byteLength, 12);
    assert.notDeepEqual(after.password.kdf.salt, before.password.kdf.salt);
    assert.notDeepEqual(after.password.wrappedDek.iv, before.password.wrappedDek.iv);
    assert.notDeepEqual(after.password.wrappedDek.ciphertext, before.password.wrappedDek.ciphertext);
    const newDek = await unwrapTestDek(database, newPassword);
    assert.equal(newDek.extractable, false);
    const proof = key => crypto.subtle.encrypt({name:"AES-GCM", iv:new Uint8Array(12)}, key, Uint8Array.of(42));
    assert.deepEqual(await proof(newDek), await proof(oldDek));

    // Rediscover the persisted Vault in a new worker, then authenticate with both remaining credentials.
    installEnvironment(database, webauthn);
    setGlobal("indexedDB", indexedDB);
    const restarted = createVault();
    assert.equal(await restarted.ready(), "locked");
    for (const password of [currentPassword, newPassword.trim(), newPassword.normalize()]) {
        await assert.rejects(restarted.unlock({password}), /Invalid master password/u);
    }
    await restarted.unlock({password:newPassword});
    assert.deepEqual(await restarted.secrets.get("token", {interactive:false}), {value:"synthetic"});
    const payload = Uint8Array.of(42);
    assert.equal(await restarted.keys.verify("signature", payload, await restarted.keys.sign("signature", payload)), true);
    assert.equal((await restarted.certificates.getInfo("certificate")).size, 2);
    assert.equal((await restarted.connections.getInfo("service", {identityId})).authType, "httpBearer");
    await restarted.lock();
    await restarted.unlockWithPasskey({id:"laptop"});
    assert.equal(restarted.status, "unlocked");
    const creates = webauthn.calls.create.length;
    const enrollment = {id:"second", label:"Second"};
    await assert.rejects(restarted.passkeys.add({...enrollment, password:currentPassword}), /Invalid master password/u);
    assert.equal(webauthn.calls.create.length, creates);
    assert.equal((await restarted.passkeys.add({...enrollment, password:newPassword})).id, "second");
});

test("password change rejects malformed, unknown, and short credentials and never prompts", async () => {
    const database = createIndexedDB();
    installEnvironment(database);
    const currentPassword = "original synthetic passphrase";
    const newPassword = "🗝".repeat(12);
    const options = {currentPassword, newPassword};
    let prompts = 0;
    const vault = new Vault({logger, dialog:{open() { prompts++; }}}, {pageUnlock:"page:x:/pages/preferences/vault-unlock.js"});
    await assert.rejects(vault.changePassword(options), /Vault is locked/u);
    await vault.initialize({password:currentPassword});
    const before = database.records("metadata");
    const hidden = Object.defineProperty({...options}, "confirmation", {value:newPassword});
    for (const value of [undefined, null, [], "bad", {}, {currentPassword}, {...options, currentPassword:7},
        {...options, newPassword:null}, {...options, newPassword:"🗝".repeat(11)}, {...options, newPassword:currentPassword},
        {...options, confirmPassword:newPassword}, {...options, iterations:1_200_000}, {...options, [Symbol()]:true}, hidden]) {
        await assert.rejects(vault.changePassword(value), TypeError);
    }
    assert.deepEqual(database.records("metadata"), before);
    assert.equal(vault.status, "unlocked");
    await vault.lock();
    await assert.rejects(vault.changePassword(options), /Vault is locked/u);
    assert.equal(prompts, 0);
    await vault.unlock({password:currentPassword});
    await vault.changePassword(options);
    assert.equal(database.records("metadata")[0].password.kdf.iterations, 600_000);
    await assert.rejects(vault.unlock({password:currentPassword}), /Invalid master password/u);
    await vault.unlock({password:newPassword});
});

for (const [equivalence, currentPassword, newPassword] of [
    ["identical strings", "synthetic-password", "synthetic-password"],
    ["HMAC key padding", "synthetic-password", "synthetic-password\u0000"],
    ["Unicode surrogate replacement", "synthetic-password\uD800", "synthetic-password\uFFFD"]
]) {
    test(`password change rejects ${equivalence} without changing storage or the session`, async () => {
        const database = createIndexedDB();
        installEnvironment(database);
        const core = makeCore({logger});
        await core.initialize({password:currentPassword});
        await core.secrets.set("token", "synthetic");
        if (equivalence !== "identical strings") {
            const [original] = database.records("metadata");
            database.putRecord("metadata", await rewrapTestPassword(original, currentPassword, 1_200_000));
        }
        const snapshot = () => Object.fromEntries(Object.keys(database.schema()).map(store => [store, database.records(store)]));
        const before = snapshot(), epoch = core.sessionEpoch(), deadline = core.sessionExpiresAt;
        const plaintexts = [], configurations = [];
        interceptCrypto({
            deriveKey(derive, params, ...args) {
                configurations.push(params);
                return derive(params, ...args);
            },
            async decrypt(decrypt, ...args) {
                const result = await decrypt(...args);
                plaintexts.push(new Uint8Array(result));
                return result;
            }
        });

        await assert.rejects(core.changePassword({currentPassword, newPassword}), {
            name:"TypeError", message:equivalence === "identical strings"
                ? "The new master password must differ from the current password."
                : "The new master password must be cryptographically different from the current password."
        });
        assert.equal(plaintexts.length, equivalence === "identical strings" ? 0 : 2);
        if (equivalence !== "identical strings") {
            assert.deepEqual(configurations.map(params => params.iterations), [1_200_000, 1_200_000, 1_200_000]);
            assert.notDeepEqual(configurations[0].salt, configurations[1].salt);
            assert.deepEqual(configurations[1].salt, configurations[2].salt);
        }
        assert.ok(plaintexts.every(plaintext => plaintext.every(value => value === 0)));
        assert.equal(database.putCount("metadata"), 0);
        assert.deepEqual(snapshot(), before);
        assert.equal(core.sessionEpoch(), epoch);
        assert.equal(core.sessionExpiresAt, deadline);
        assert.equal(core.status, "unlocked");
        assert.equal(await core.secrets.get("token"), "synthetic");
    });
}

for (const interruption of ["lock", "expiration", "cancellation", "session replacement"]) {
    test(`password change rejects ${interruption} during credential verification and clears both DEK buffers`, {timeout:10_000}, async () => {
        const clock = installClock(Date.parse("2026-01-01T00:00:00Z"));
        const database = createIndexedDB();
        installEnvironment(database);
        const core = makeCore({logger});
        const currentPassword = "synthetic-password";
        await core.initialize({password:currentPassword});
        const before = database.records("metadata");
        const entered = Promise.withResolvers(), proceed = Promise.withResolvers();
        let unwraps = 0, rawDek;
        interceptCrypto({
            async decrypt(decrypt, ...args) {
                const result = await decrypt(...args);
                if (++unwraps === 1) rawDek = new Uint8Array(result);
                if (unwraps === 2) {
                    entered.resolve(new Uint8Array(result));
                    await proceed.promise;
                }
                return result;
            }
        });

        const abort = new AbortController();
        const rejection = assert.rejects(core.changePassword({currentPassword, newPassword:currentPassword + "\u0000"},
            {epoch:core.sessionEpoch(), signal:abort.signal}), interruption === "cancellation" ? {name:"AbortError"} : /locked during/u);
        const verifiedDek = await entered.promise;
        assert.ok(rawDek.every(value => value === 0));
        if (interruption === "lock") core.lock();
        if (interruption === "expiration") clock.advance(60 * minute, {runTimers:false});
        if (interruption === "cancellation") abort.abort();
        if (interruption === "session replacement") await core.unlock({password:currentPassword});
        proceed.resolve();
        await rejection;
        assert.ok(verifiedDek.every(value => value === 0));
        assert.equal(database.putCount("metadata"), 0);
        assert.deepEqual(database.records("metadata"), before);
        assert.equal(core.status, ["lock", "expiration"].includes(interruption) ? "locked" : "unlocked");
    });
}

for (const [operation, invocation, failure] of [
    ["deriveKey", 3, new DOMException("Synthetic derivation failure.", "OperationError")],
    ["decrypt", 2, new DOMException("Synthetic key failure.", "InvalidAccessError")]
]) {
    test(`password change propagates an unexpected ${operation} failure during credential verification`, async () => {
        const database = createIndexedDB();
        installEnvironment(database);
        const core = makeCore({logger});
        const currentPassword = "synthetic-password";
        await core.initialize({password:currentPassword});
        const before = database.records("metadata"), epoch = core.sessionEpoch();
        let calls = 0;
        interceptCrypto({
            [operation](method, ...args) {
                if (++calls === invocation) throw failure;
                return method(...args);
            }
        });

        await assert.rejects(core.changePassword({currentPassword, newPassword:"genuinely different synthetic password"}),
            operation === "deriveKey" ? {message:"Vault password key derivation failed."} : error => error === failure);
        assert.equal(database.putCount("metadata"), 0);
        assert.deepEqual(database.records("metadata"), before);
        assert.equal(core.sessionEpoch(), epoch);
    });
}

for (const interruption of ["lock", "expiration", "cancellation", "session replacement", "conflict"]) {
    test(`password change clears the raw DEK and rejects ${interruption} during rewrapping`, {timeout:10_000}, async () => {
        const clock = installClock(Date.parse("2026-01-01T00:00:00Z"));
        const database = createIndexedDB();
        installEnvironment(database);
        const core = makeCore({logger});
        const currentPassword = "original synthetic passphrase";
        const newPassword = "new synthetic passphrase";
        await core.initialize({password:currentPassword});
        let expected = database.records("metadata");
        const entered = Promise.withResolvers(), proceed = Promise.withResolvers();
        interceptCrypto({
            async encrypt(encrypt, parameters, key, plaintext) {
                entered.resolve(plaintext);
                await proceed.promise;
                return encrypt(parameters, key, plaintext);
            }
        });
        const abort = new AbortController();
        const rejection = assert.rejects(core.changePassword({currentPassword, newPassword}, {epoch:core.sessionEpoch(), signal:abort.signal}),
            interruption === "cancellation" ? {name:"AbortError"} : interruption === "conflict" ? /metadata changed/u : /locked during/u);
        const rawDek = await entered.promise;
        if (interruption === "lock") core.lock();
        if (interruption === "expiration") clock.advance(60 * minute, {runTimers:false});
        if (interruption === "cancellation") abort.abort();
        if (interruption === "session replacement") await core.unlock({password:currentPassword});
        if (interruption === "conflict") {
            // Replace one ciphertext byte to prove the final write compares persisted content, not object identity alone.
            new Uint8Array(expected[0].password.wrappedDek.ciphertext)[0] ^= 1;
            database.putRecord("metadata", expected[0]);
        }
        proceed.resolve();
        await rejection;
        assert.ok(rawDek.every(value => value === 0));
        assert.deepEqual(database.records("metadata"), expected);
        assert.equal(core.status, ["lock", "expiration"].includes(interruption) ? "locked" : "unlocked");
    });
}

test("Certificate filenames reject Windows devices with superscript digits", async () => {
    installEnvironment(createIndexedDB());
    const vault = makeCore({logger});
    await vault.initialize({password:"synthetic master passphrase"});
    const options = {type:"public", format:"der"};
    for (const digit of ["\u00B9", "\u00B2", "\u00B3"]) {
        for (const prefix of ["COM", "lpt"]) {
            await assert.rejects(vault.certificates.import("test", Uint8Array.of(1), {...options, fileName:`${prefix}${digit}.der`}),
                /safe original filename/u);
        }
    }
    await vault.certificates.import("test", Uint8Array.of(1), {...options, fileName:"document\u00B9.der"});
    assert.equal((await vault.certificates.getInfo("test")).fileName, "document\u00B9.der");
});

test("an aborted core request clears a late Secret plaintext and retains the shared session", async () => {
    installEnvironment(createIndexedDB());
    const vault = makeCore({logger});
    await vault.initialize({password:"synthetic master passphrase"});
    await vault.secrets.set("token", "protected value");

    const decrypted = Promise.withResolvers(), resume = Promise.withResolvers();
    interceptCrypto({
        async decrypt(method, parameters, ...args) {
            const result = await method(parameters, ...args);
            if (!new TextDecoder().decode(parameters.additionalData).startsWith('xshell-vault:v2:["secret",4,"value",')) return result;
            decrypted.resolve(new Uint8Array(result));
            await resume.promise;
            return result;
        }
    });
    const controller = new AbortController();
    const epoch = vault.sessionEpoch();
    const pending = vault.secrets.get("token", {epoch, signal:controller.signal});
    const plaintext = await decrypted.promise;
    controller.abort();
    resume.resolve();
    await assert.rejects(pending, {name:"AbortError"});
    assert.ok(plaintext.every(byte => byte === 0));
    assert.equal(vault.sessionEpoch(), epoch);
    assert.equal(await vault.secrets.get("token"), "protected value");
});

test("Secret usage counts decoded null, preserves value updates, and rejects damaged metadata", async () => {
    const database = createIndexedDB();
    installEnvironment(database);
    const clock = installClock(Date.parse("2026-12-04T15:30:59.983Z"));
    const vault = makeCore({logger});
    const password = "synthetic master passphrase";
    await vault.initialize({password});
    await assert.rejects(vault.secrets.set("token", null, {lastUsedAt:null}), /unknown property/u);
    await vault.secrets.set("token", null);
    const [original] = database.records("secrets");
    assert.equal(original.lastUsedAt, null);
    assert.equal(await vault.secrets.get("missing"), undefined);
    assert.equal(database.putCount("secrets"), 0);

    // Usage failures are best effort; a later successful retrieval can still record this minute.
    database.failNextPut("secrets");
    assert.equal(await vault.secrets.get("token"), null);
    assert.deepEqual(database.records("secrets"), [original]);
    assert.equal(await vault.secrets.get("token"), null);
    const first = new Date().toISOString();
    assert.deepEqual(database.records("secrets"), [{...original, lastUsedAt:first}]);

    // Restart the core, then record a new use just across the calendar-minute boundary.
    vault.lock();
    installEnvironment(database);
    const restarted = createVault();
    await restarted.ready();
    await restarted.unlock({password});
    assert.equal(await restarted.secrets.get("token"), null);
    assert.equal(database.putCount("secrets"), 2, "one failed put, one persisted put, and no new attempt after restart");
    clock.advance(31);
    assert.equal(await restarted.secrets.get("token"), null);
    const lastUsedAt = new Date().toISOString();
    await restarted.secrets.set("token", "updated");
    const info = await restarted.secrets.getInfo("token");
    assert.equal(info.id, original.id);
    assert.equal(info.lastUsedAt, lastUsedAt);
    const [record] = database.records("secrets");

    // Neither broken ciphertext nor an invalid or missing stored timestamp can create a usage record.
    clock.advance(60_000);
    database.putRecord("secrets", {...record, ciphertext:record.label.ciphertext});
    await assert.rejects(restarted.secrets.get("token"), /cannot be decrypted/u);
    assert.equal(database.records("secrets")[0].lastUsedAt, lastUsedAt);
    for (const invalid of ["invalid", "2026-02-30T12:00:00.000Z", 0, undefined]) {
        database.putRecord("secrets", {...record, lastUsedAt:invalid});
        await assert.rejects(restarted.secrets.getInfo("token"), /damaged/u);
    }
    const {lastUsedAt: omitted, ...old} = record;
    database.putRecord("secrets", old);
    await assert.rejects(restarted.secrets.set("token", "no implicit migration"), /damaged/u);
    assert.deepEqual(database.records("secrets"), [old]);
});

test("Secret usage merges concurrent edits by UUID and cannot mark an entity recreated under the same name", async () => {
    const database = createIndexedDB();
    installEnvironment(database);
    const clock = installClock(Date.parse("2026-12-04T15:30:59.983Z"));
    const vault = makeCore({logger});
    await vault.initialize({password:"synthetic master passphrase"});
    await vault.secrets.set("token", "original");

    // Pause decryption after the original record has been read and authenticated.
    let entered, resume;
    interceptCrypto({
        async decrypt(decrypt, ...args) {
            const value = await decrypt(...args);
            if (entered && new TextDecoder().decode(args[0].additionalData).startsWith('xshell-vault:v2:["secret",4,"value",')) {
                entered.resolve();
                await resume.promise;
            }
            return value;
        }
    });
    for (const recreate of [false, true]) {
        entered = Promise.withResolvers();
        resume = Promise.withResolvers();
        const pending = vault.secrets.get("token");
        await entered.promise;
        if (recreate) await vault.secrets.remove("token");
        await vault.secrets.set("token", "replacement", {label:"New label"});
        const [current] = database.records("secrets");
        const usedAt = new Date().toISOString();
        resume.resolve();
        assert.equal(await pending, recreate ? "replacement" : "original");
        assert.deepEqual(database.records("secrets"), [recreate ? current : {...current, lastUsedAt:usedAt}]);
        clock.advance(60_000);
    }
});

test("Passkey mutations check the exact registration again at commit after deriving its token", async t => {
    const database = createIndexedDB();
    installEnvironment(database, createWebAuthn({registrationResult:true}));
    installClock(Date.parse("2026-12-04T15:30:59.983Z"));
    const vault = new Vault(), peer = new Vault();
    const password = "synthetic master passphrase", id = "shared-id";
    await vault.initialize({password});
    const first = await vault.passkeys.add({id, label:"Original", password});
    const expected = {expectedRegistration:first.registration, expectedRevision:first.revision};
    assert.match(first.registration, /^[0-9a-f]{64}$/u);
    await assert.rejects(vault.passkeys.remove(id, {expectedRegistration:first.registration}), TypeError);
    await assert.rejects(vault.passkeys.update(id, {description:"invalid"}, {expectedRevision:first.revision}), TypeError);
    await assert.rejects(vault.passkeys.remove(id, {...expected, get unexpected() { assert.fail("Executed a getter"); }}), TypeError);
    await assert.rejects(vault.passkeys.remove(id, {...expected, get expectedRevision() { assert.fail("Executed a getter"); }}), TypeError);

    // Let the update read the original enrollment and pause while deriving its token. Another tab can still write.
    const entered = Promise.withResolvers(), proceed = Promise.withResolvers();
    const digest = crypto.subtle.digest.bind(crypto.subtle);
    let pause = true;
    t.mock.method(crypto.subtle, "digest", async (...args) => {
        if (pause) {
            pause = false;
            entered.resolve();
            await proceed.promise;
        }
        return digest(...args);
    });
    const conflict = {code:"vault-passkey-conflict"};
    const updating = assert.rejects(vault.passkeys.update(id, {label:"Stale edit"}, expected), conflict);
    await entered.promise;
    let replacement;
    try {
        await peer.passkeys.remove(id);
        await assert.rejects(peer.passkeys.remove(id, expected), conflict);
        replacement = await peer.passkeys.add({id, label:"Replacement", password});
        assert.deepEqual([replacement.id, replacement.revision, replacement.createdAt], [first.id, first.revision, first.createdAt]);
        assert.notEqual(replacement.registration, first.registration);
    } finally { proceed.resolve(); }
    await updating;
    await assert.rejects(vault.passkeys.remove(id, expected), conflict);
    const current = {expectedRegistration:replacement.registration, expectedRevision:replacement.revision};
    await vault.passkeys.update(id, {label:"Current edit"}, current);
    assert.equal((await peer.passkeys.list())[0].registration, replacement.registration);
    await assert.rejects(peer.passkeys.remove(id, current), conflict);
    await peer.passkeys.remove(id, {...current, expectedRevision:replacement.revision + 1});
    assert.deepEqual(await vault.passkeys.list(), []);
});

test("Passkey unlock cannot activate a registration replaced during WebAuthn", async t => {
    const database = createIndexedDB();
    const authentication = installEnvironment(database, createWebAuthn({registrationResult:true}));
    installClock(Date.parse("2026-12-04T15:30:59.983Z"));
    const vault = makeCore({logger}), remote = makeCore({logger});
    const password = "synthetic master passphrase";
    await vault.initialize({password});
    const {id} = await vault.passkeys.add({id:"reused", label:"Original", password});
    await assert.rejects(vault.passkeys.update(id, {lastUsedAt:null}), /metadata/u);
    await remote.unlock({password});
    vault.lock();

    // Pause after WebAuthn selected the original credential, then replace the registration.
    const entered = Promise.withResolvers(), resume = Promise.withResolvers();
    const get = authentication.credentialsContainer.get;
    t.mock.method(authentication.credentialsContainer, "get", async options => {
        const assertion = await get(options);
        entered.resolve();
        await resume.promise;
        return assertion;
    });
    const pending = assert.rejects(vault.unlockWithPasskey({id}), {code:"vault-passkey-conflict"});
    await entered.promise;
    await remote.passkeys.remove(id);
    const replacement = await remote.passkeys.add({id, label:"Replacement", password});
    const current = database.records("passkeys");
    resume.resolve();
    await pending;
    assert.equal(vault.status, "locked");
    assert.equal(replacement.lastUsedAt, null);
    assert.deepEqual(await vault.passkeys.list(), [replacement]);
    assert.deepEqual(database.records("passkeys"), current);
});

test("Passkey unlock records usage through the worker and exposes it to other tabs", async () => {
    const database = createIndexedDB();
    installEnvironment(database, createWebAuthn({registrationResult:true}));
    const clock = installClock(Date.parse("2026-12-04T15:31:00.002Z"));
    const vault = new Vault(), observer = new Vault();
    const password = "synthetic master passphrase";
    await vault.initialize({password});
    const registration = await vault.passkeys.add({id:"laptop", label:"Laptop", password});
    await observer.ready();
    assert.deepEqual(await observer.passkeys.list(), [registration]);

    // Repeated unlocks in the same minute preserve the first use. A later minute is visible in both tabs.
    const expected = ["2026-12-04T15:31:00.002Z", "2026-12-04T15:31:00.002Z", "2026-12-04T15:32:00.002Z"];
    for (const [index, advance] of [0, 30_000, 30_000].entries()) {
        clock.advance(advance);
        await vault.lock();
        await vault.unlockWithPasskey({id:registration.id});
        assert.deepEqual(await observer.passkeys.list(), [{...registration, lastUsedAt:expected[index]}]);
    }
    assert.equal(database.putCount("passkeys"), 2);
});
