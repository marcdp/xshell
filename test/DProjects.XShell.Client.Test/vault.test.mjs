import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import { afterEach, test } from "node:test";

import contract from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/contracts/vault.json" with { type: "json" };
import commonSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/contract.schema.json" with { type: "json" };
import serviceSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/service.schema.json" with { type: "json" };
import JsonValidator from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/json-validator.js";
import Contracts from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/contracts.js";
import Vault from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/vault.js";
import Logger from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/logger.js";
import {createThrowingLogger} from "./fixtures/throwing-logger.mjs";

const logger = new Logger({});

const originalDescriptors = new Map();
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

function setGlobal(name, value) {
    if (!originalDescriptors.has(name)) originalDescriptors.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
}

afterEach(() => {
    for (const [name, descriptor] of originalDescriptors) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else delete globalThis[name];
    }
    originalDescriptors.clear();
});

function copy(value) {
    return value === undefined ? undefined : structuredClone(value);
}

function createIndexedDB(seed = {}) {
    const stores = new Map();
    const opens = [];
    let version = seed.version || 0;
    let writeActive = false;
    const writeQueue = [];
    for (const [name, definition] of Object.entries(seed.stores || {})) {
        stores.set(name, {
            keyPath: definition.keyPath || "id",
            records: new Map((definition.records || []).map(record => [record[definition.keyPath || "id"], copy(record)])),
            indexes: new Map((definition.indexes || []).map(index => [index.name, { keyPath:index.keyPath, unique:index.unique === true }])),
            failNextPut: false,
            failNextDelete: false,
            nextAdd: null
        });
    }

    function schemaStore(definition) {
        return {
            indexNames: { contains(name) { return definition.indexes.has(name); } },
            createIndex(name, keyPath, options = {}) {
                if (options.unique) {
                    const values = new Set();
                    for (const record of definition.records.values()) {
                        const value = record[keyPath];
                        if (value === undefined) continue;
                        if (values.has(value)) throw new DOMException("Index value already exists.", "ConstraintError");
                        values.add(value);
                    }
                }
                definition.indexes.set(name, {keyPath, unique:options.unique === true});
            }
        };
    }

    function createTransaction(scope, mode) {
        const names = Array.isArray(scope) ? scope : [scope];
        const definitions = new Map(names.map(name => [name, stores.get(name)]));
        for (const [name, definition] of definitions) if (!definition) throw new Error(`Missing object store ${name}.`);
        let before = null;
        let pending = 0;
        let completionQueued = false;
        let finished = false;
        let aborted = false;
        let active = mode !== "readwrite";
        let ownsWriteLock = false;
        const deferred = [];
        const releaseWriteLock = () => {
            if (!ownsWriteLock) return;
            ownsWriteLock = false;
            const next = writeQueue.shift();
            if (next) queueMicrotask(next);
            else writeActive = false;
        };
        const start = () => {
            if (finished || aborted) {
                const next = writeQueue.shift();
                if (next) queueMicrotask(next);
                else writeActive = false;
                return;
            }
            active = true;
            ownsWriteLock = true;
            before = new Map([...definitions.values()].map(definition =>
                [definition, new Map([...definition.records].map(([key, value]) => [key, copy(value)]))]));
            for (const operation of deferred.splice(0)) queueMicrotask(operation);
        };
        if (mode === "readwrite") {
            if (writeActive) writeQueue.push(start);
            else {
                writeActive = true;
                start();
            }
        }
        const transaction = {
            error: null,
            oncomplete: null,
            onabort: null,
            onerror: null,
            abort() {
                if (finished || aborted) throw new Error("Transaction is inactive.");
                aborted = true;
                transaction.error ||= new Error("Transaction aborted.");
                if (before) for (const [definition, records] of before) definition.records = records;
                queueMicrotask(() => {
                    if (finished) return;
                    finished = true;
                    releaseWriteLock();
                    transaction.onabort?.();
                });
            },
            objectStore(storeName) {
                const definition = definitions.get(storeName);
                if (!definition) throw new DOMException("Store is outside the transaction.", "NotFoundError");
                const operation = callback => {
                    if (finished || aborted) throw new Error("Transaction is inactive.");
                    pending++;
                    const request = { result: undefined, error: null, onsuccess: null, onerror: null };
                    const run = () => {
                        if (aborted) return;
                        try {
                            request.result = callback();
                            request.onsuccess?.();
                        } catch (error) {
                            request.error = error;
                            transaction.error = error;
                            request.onerror?.();
                            if (!aborted) transaction.abort();
                            return;
                        } finally {
                            pending--;
                        }
                        if (!completionQueued && pending === 0) {
                            completionQueued = true;
                            queueMicrotask(() => {
                                if (finished || aborted || pending !== 0) return;
                                finished = true;
                                releaseWriteLock();
                                transaction.oncomplete?.();
                            });
                        }
                    };
                    if (active) queueMicrotask(run);
                    else deferred.push(run);
                    return request;
                };
                const keyFor = value => value[definition.keyPath];
                const checkUniqueIndexes = (value, key) => {
                    for (const index of definition.indexes.values()) {
                        if (!index.unique || value[index.keyPath] === undefined) continue;
                        if ([...definition.records].some(([existingKey, record]) => existingKey !== key && record[index.keyPath] === value[index.keyPath])) {
                            throw new DOMException("Index value already exists.", "ConstraintError");
                        }
                    }
                };
                return {
                    ...schemaStore(definition),
                    get(key) { return operation(() => copy(definition.records.get(key))); },
                    getAll() { return operation(() => [...definition.records.values()].map(copy)); },
                    getAllKeys() { return operation(() => [...definition.records.keys()]); },
                    add(value) {
                        return operation(() => {
                            const key = keyFor(value);
                            if (definition.records.has(key)) throw new DOMException("Key already exists.", "ConstraintError");
                            checkUniqueIndexes(value, key);
                            definition.records.set(key, copy(value));
                            const nextAdd = definition.nextAdd;
                            definition.nextAdd = null;
                            nextAdd?.();
                            return key;
                        });
                    },
                    put(value) {
                        return operation(() => {
                            if (definition.failNextPut) {
                                definition.failNextPut = false;
                                throw new Error("Injected put failure.");
                            }
                            const key = keyFor(value);
                            checkUniqueIndexes(value, key);
                            definition.records.set(key, copy(value));
                            return key;
                        });
                    },
                    delete(key) {
                        return operation(() => {
                            if (definition.failNextDelete) {
                                definition.failNextDelete = false;
                                throw new Error("Injected private storage details.");
                            }
                            definition.records.delete(key);
                        });
                    },
                    index(name) {
                        const index = definition.indexes.get(name);
                        if (!index) throw new DOMException("Index not found.", "NotFoundError");
                        return {
                            get(value) {
                                return operation(() => copy([...definition.records.values()].find(record => record[index.keyPath] === value)));
                            },
                            getKey(value) {
                                return operation(() => [...definition.records].find(([, record]) => record[index.keyPath] === value)?.[0]);
                            }
                        };
                    }
                };
            }
        };
        return transaction;
    }

    const indexedDB = {
        open(name, requestedVersion) {
            opens.push({name, version:requestedVersion});
            const request = { result: null, transaction: null, error: null, onupgradeneeded: null, onsuccess: null, onerror: null, onblocked: null };
            queueMicrotask(() => {
                const database = {
                    onversionchange: null,
                    objectStoreNames: { contains(name) { return stores.has(name); } },
                    createObjectStore(name, { keyPath }) {
                        if (!stores.has(name)) stores.set(name, { keyPath, records: new Map(), indexes: new Map(), failNextPut: false, failNextDelete: false, nextAdd:null });
                        return schemaStore(stores.get(name));
                    },
                    transaction(name, mode) { return createTransaction(name, mode); },
                    close() {}
                };
                request.result = database;
                if (requestedVersion > version) {
                    version = requestedVersion;
                    request.transaction = { objectStore(name) { return schemaStore(stores.get(name)); } };
                    request.onupgradeneeded?.();
                    request.transaction = null;
                }
                request.onsuccess?.();
            });
            return request;
        }
    };

    return {
        indexedDB,
        opens,
        schema() {
            return Object.fromEntries([...stores].map(([name, {keyPath, indexes}]) => [name, {keyPath, indexes:Object.fromEntries(indexes)}]));
        },
        records(name) {
            const definition = stores.get(name);
            return definition ? [...definition.records.values()].map(copy) : [];
        },
        deleteRecord(name, key) {
            stores.get(name)?.records.delete(key);
        },
        putRecord(name, value) {
            const definition = stores.get(name);
            definition.records.set(value[definition.keyPath], copy(value));
        },
        failNextPut(name) {
            stores.get(name).failNextPut = true;
        },
        failNextDelete(name) {
            stores.get(name).failNextDelete = true;
        },
        onNextAdd(name, callback) {
            stores.get(name).nextAdd = callback;
        },
        hasIndex(name, index) {
            return stores.get(name)?.indexes.has(index) === true;
        }
    };
}

function createSessionStorage(seed = {}) {
    const values = new Map(Object.entries(seed));
    return {
        failSet: false,
        getItem(key) { return values.has(key) ? values.get(key) : null; },
        setItem(key, value) {
            if (this.failSet) throw new DOMException("Storage blocked.", "SecurityError");
            values.set(key, String(value));
        },
        removeItem(key) { values.delete(key); },
        value(key) { return values.get(key) ?? null; }
    };
}

function vaultConfig(rememberMinutes = 0, maxRememberMinutes = 0, pageUnlock = null, pageManager = null) {
    return { xshell: { services: { vault: { options: { pageUnlock, pageManager, rememberMinutes, maxRememberMinutes } } } } };
}

function createVault(config, dependencies = { config }) {
    return new Vault({logger, ...dependencies}, config?.xshell?.services?.vault?.options);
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
        get pendingTimers() { return timers.size; }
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

function installEnvironment(database, webauthn = createWebAuthn(), storage = createSessionStorage()) {
    setGlobal("indexedDB", database.indexedDB);
    setGlobal("isSecureContext", true);
    setGlobal("navigator", { credentials: webauthn.credentialsContainer });
    setGlobal("sessionStorage", storage);
    webauthn.sessionStorage = storage;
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
    const lifecycle = ["initialize", "lock", "ready", "restoreSession", "unlock", "unlockWithPasskey"];
    const properties = ["certificates", "keys", "options", "passkeys", "secrets", "sessionExpiresAt", "status"];
    const descriptors = Object.getOwnPropertyDescriptors(Vault.prototype);
    assert.deepEqual(Object.keys(contract.methods).sort(), lifecycle);
    assert.deepEqual(Object.keys(contract.properties).sort(), properties);
    assert.deepEqual(Object.keys(descriptors).filter(name => name !== "constructor" && typeof descriptors[name].value === "function").sort(), lifecycle);
    assert.deepEqual(Object.keys(descriptors).filter(name => descriptors[name].get).sort(), properties);
    assert.deepEqual(contract.types.options.schema.required, ["rememberMinutes", "maxRememberMinutes", "idleLockMinutes", "pageUnlock", "pageManager"]);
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
        secrets:["get", "getInfo", "has", "list", "remove", "rename", "set"],
        keys:["create", "getInfo", "has", "list", "remove", "rename", "sign", "update", "verify"],
        certificates:["export", "getInfo", "has", "import", "list", "remove", "rename", "update"],
        passkeys:["add", "list", "remove", "update"]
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
        assert.throws(() => { api.list = () => []; }, TypeError);
    }
    for (const name of [
        "setSecret", "hasSecret", "getSecret", "getSecretInfo", "listSecrets", "renameSecret", "deleteSecret",
        "createKey", "hasKey", "getKeyInfo", "listKeys", "updateKey", "renameKey", "deleteKey", "signKey", "verifyKey",
        "addPasskey", "listPasskeys", "updatePasskey", "removePasskey"
    ]) {
        assert.equal(name in vault, false, name);
    }
    assert.deepEqual(Object.keys(contract.events), ["vault:changed", "vault:status-changed"]);
    assert.deepEqual(contract.events["vault:changed"].detail.kind.schema.enum, ["secret", "passkey", "key", "certificate"]);
    assert.deepEqual(contract.events["vault:changed"].detail.action.schema.enum, ["saved", "removed"]);
});

test("Detached entity methods stay bound to their Vault and follow its current session", async () => {
    // Store records in only one of two independent Vault instances.
    installEnvironment(createIndexedDB());
    const password = "synthetic master passphrase";
    let dialogCalls = 0;
    const vault = new Vault({logger, dialog:{async open() { dialogCalls++; return null; }}},
        {pageUnlock:"page:x:/pages/preferences/vault-unlock.js"});
    setGlobal("indexedDB", createIndexedDB().indexedDB);
    const other = new Vault({logger, config:{app:{basePath:"/other"}}});
    const {secrets, keys, passkeys} = vault;
    assert.notEqual(secrets, other.secrets);
    assert.notEqual(keys, other.keys);
    assert.notEqual(passkeys, other.passkeys);
    assert.equal(new Set([secrets, keys, passkeys]).size, 3);
    await vault.initialize({password});
    await other.initialize({password});
    const {set, get, has} = secrets;
    const {create, list: listKeys} = keys;
    const {add, list: listPasskeys} = passkeys;
    await set("token", "value");
    await create("signing");
    await add({id:"laptop", label:"Laptop", password});
    assert.equal(await get("token"), "value");
    assert.equal(await other.secrets.get("token"), undefined);
    assert.deepEqual((await listKeys()).map(key => key.name), ["signing"]);
    assert.deepEqual(await other.keys.list(), []);
    assert.deepEqual(await other.passkeys.list(), []);

    // Cached references enforce the locked policy and resume once their owner unlocks.
    vault.lock();
    assert.equal(await has("token"), true);
    assert.equal(await keys.has("signing"), true);
    assert.deepEqual((await listPasskeys()).map(passkey => passkey.id), ["laptop"]);
    await assert.rejects(get("token", {interactive:false}), /locked/u);
    await assert.rejects(listKeys(), /locked/u);
    assert.equal(dialogCalls, 0);
    assert.equal(other.status, "unlocked");
    await vault.unlock({password});
    assert.equal(await get("token", {interactive:false}), "value");
});

test("framework registration and Core defaults point to the Vault resources", () => {
    const resources = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/", import.meta.url);
    const readManifest = id => JSON.parse(readFileSync(new URL(id + "/manifest.jsonc", resources), "utf8").replace(/^\s*\/\/[^\r\n]*/gm, ""));
    const framework = readManifest("xshell").xshell.services;
    const core = readManifest("x").xshell.services;
    assert.equal(Object.hasOwn(framework, "secrets"), false);
    assert.equal(Object.hasOwn(core, "secrets"), false);
    assert.deepEqual(framework.vault, {
        contract:"vault", implementation:"/services/vault.js", lifetime:"singleton",
        options:{rememberMinutes:0, maxRememberMinutes:60, idleLockMinutes:15, pageUnlock:null, pageManager:null}
    });
    assert.deepEqual(core.vault.options, {pageUnlock:"/pages/preferences/vault-unlock.js", pageManager:"/pages/preferences/vault.js"});
});

test("Vault Service options schema accepts normalized Pages and rejects obsolete or invalid options", () => {
    const validator = new JsonValidator();
    for (const page of [null, "page:x:/pages/preferences/vault-unlock.js", "/_assets/x/pages/preferences/vault-unlock.js", "https://example.test/pages/unlock.js"]) {
        assert.equal(validator.validate({pageUnlock:page, pageManager:page}, Vault.optionsSchema).valid, true);
    }
    for (const options of [{page:"page:x:/pages/preferences/vault-unlock.js"}, {pageUnlock:"page:"}, {pageManager:" "}, {rememberMinutes:-1}, {maxRememberMinutes:43201}]) {
        assert.equal(validator.validate(options, Vault.optionsSchema).valid, false);
    }
});

test("Vault creates the current database schema and preserves JSON CRUD across password unlocks", async () => {
    const database = createIndexedDB();
    installEnvironment(database);
    const events = [];
    const vault = new Vault({ logger, bus: { emit(name, detail) { events.push({ name, detail }); } } });

    assert.equal(await vault.ready(), "uninitialized");
    const namedStore = {keyPath:"id", indexes:{name:{keyPath:"name", unique:true}}};
    const store = {keyPath:"id", indexes:{}};
    assert.deepEqual(database.opens, [{name:"xshell-vault", version:1}]);
    assert.deepEqual(database.schema(), {metadata:store, secrets:namedStore, passkeys:store, keys:namedStore, sessions:store, certificates:namedStore});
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
    assert.deepEqual(Object.keys(metadata).sort(), ["id", "password", "user", "vaultId", "version"]);

    await vault.secrets.set("text", "sensitive value");
    await vault.secrets.set("structured", { enabled: true, values: [1, "two", null] }, { label: "" });
    const listed = await vault.secrets.list();
    assert.deepEqual(listed.map(item => ({ name:item.name, label:item.label, description:item.description })), [
        { name: "structured", label:"", description: "" },
        { name: "text", label:"", description: "" }
    ]);
    const validator = new JsonValidator();
    assert.equal(validator.validate(listed, contract.types.secretsApi.methods.list.returns.schema).valid, true);
    assert.equal(validator.validate(await vault.secrets.getInfo("text"), contract.types.secretInfo.schema).valid, true);
    assert.ok(listed.every(item => UUID_PATTERN.test(item.id)));
    assert.equal(new Set(listed.map(item => item.id)).size, 2);
    assert.ok(listed.every(item => typeof item.createdAt === "string"));
    assert.ok(listed.every(item => item.modifiedAt === item.createdAt && item.revision === 1));
    assert.equal(await vault.secrets.get("text"), "sensitive value");
    assert.deepEqual(await vault.secrets.get("structured"), { enabled: true, values: [1, "two", null] });
    assert.equal(await vault.secrets.get("missing"), undefined);

    const storedSecrets = database.records("secrets");
    assert.equal(storedSecrets.length, 2);
    assert.ok(storedSecrets.every(record => record.version === 2 && record.iv.byteLength === 12 && record.description.iv.byteLength === 12));
    assert.ok(storedSecrets.every(record => !Object.hasOwn(record, "label")));
    assert.equal(storedSecrets.some(record => JSON.stringify(record).includes("sensitive value")), false);
    assert.notDeepEqual([...storedSecrets[0].iv], [...storedSecrets[1].iv]);

    vault.lock();
    await assert.rejects(vault.secrets.get("text"), /locked/u);
    const reopened = new Vault({ logger, bus: { emit(name, detail) { events.push({ name, detail }); } } });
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
    const vault = new Vault({logger: recordingLogger, bus:{emit(name) {
        if (name === "vault:changed") throw new Error("private vault identifier");
    }}});
    await vault.ready();
    await vault.initialize({password:"synthetic master passphrase"});
    await vault.secrets.set("private secret name", "private secret value");
    assert.equal(await vault.secrets.get("private secret name"), "private secret value");
    await vault.secrets.remove("private secret name");
    assert.equal(await vault.secrets.has("private secret name"), false);
    const key = await vault.keys.create("private key name");
    assert.deepEqual(await vault.keys.getInfo(key.name), key);
    await vault.keys.remove(key.name);
    assert.equal(await vault.keys.has(key.name), false);
    assert.deepEqual(warning.mock.calls.map(call => call.arguments), Array(4).fill(["Vault: change notification failed"]));
});

test("secrets.has checks exact Secret names without decrypting, unlocking, or authenticating", async () => {
    // Store one Secret, then verify boolean-only indexed lookup in every vault state.
    const database = createIndexedDB();
    installEnvironment(database);
    let dialogCalls = 0;
    const config = vaultConfig(0, 0, "page:x:/pages/preferences/vault-unlock.js");
    const vault = createVault(config, {config, dialog:{async open() { dialogCalls++; throw new Error("must not authenticate"); }}});

    assert.equal(await vault.secrets.has("stored"), false);
    assert.equal(vault.status, "uninitialized");
    await vault.initialize({password:"synthetic master passphrase"});
    await vault.secrets.set("stored", {token:"private-value"});
    assert.strictEqual(await vault.secrets.has("stored"), true);
    assert.strictEqual(await vault.secrets.has("missing"), false);

    vault.lock();
    assert.strictEqual(await vault.secrets.has("stored"), true);
    assert.strictEqual(await vault.secrets.has("missing"), false);
    assert.equal(vault.status, "locked");
    assert.equal(dialogCalls, 0);
    await assert.rejects(() => vault.secrets.has(" "), /Secret name must be a non-empty string/u);
    await assert.rejects(() => vault.secrets.has(null), /Secret name must be a non-empty string/u);
    assert.equal(dialogCalls, 0);
});

test("Vault namespaces independent databases by normalized application base path", async () => {
    // The configured hosting prefix selects storage without changing the schema or Service API.
    const cases = [
        ["", "xshell-vault"],
        ["/admin", "admin-xshell-vault"],
        ["/admin/", "admin-xshell-vault"],
        ["/company/admin/", "company-admin-xshell-vault"],
        ["/encoded%20path/", "encoded%2520path-xshell-vault"]
    ];
    for (const [basePath, name] of cases) {
        const database = createIndexedDB();
        installEnvironment(database);
        const vault = new Vault({logger, config:{app:{basePath}}});
        assert.equal(await vault.ready(), "uninitialized");
        assert.deepEqual(database.opens, [{name, version:1}]);
        assert.equal(database.hasIndex("secrets", "name"), true);
    }
    assert.notEqual(cases[1][1], cases[3][1]);
});

test("Vault rejects a damaged database without replacing records or creating stores", async () => {
    const metadata = {id:"vault", version:2};
    const database = createIndexedDB({version:1, stores:{metadata:{records:[metadata]}}});
    installEnvironment(database);
    const vault = new Vault({logger});

    await assert.rejects(vault.ready(), /Vault database is missing a required store/u);
    assert.deepEqual(database.records("metadata"), [metadata]);
    assert.deepEqual(Object.keys(database.schema()), ["metadata"]);
});

test("secrets.get transparently shares one configured authentication dialog and resumes each caller", async () => {
    const database = createIndexedDB();
    installEnvironment(database);
    const config = vaultConfig(0, 0, "page:x:/pages/preferences/vault-unlock.js", "page:x:/pages/preferences/vault.js");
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
    vault.lock();

    assert.deepEqual(await Promise.all([vault.secrets.get("first"), vault.secrets.get("second")]), ["one", "two"]);
    assert.deepEqual(calls, [{href:"page:x:/pages/preferences/vault-unlock.js", context:{}}]);
});

test("secrets.get distinguishes authentication cancellation, retries later, and honors non-interactive policy", async () => {
    const database = createIndexedDB();
    installEnvironment(database);
    const config = vaultConfig(0, 0, "page:x:/pages/preferences/vault-unlock.js");
    let opens = 0;
    const vault = createVault(config, {config, dialog:{async open() { opens++; return null; }}});
    await vault.ready();
    await vault.initialize({password:"synthetic master passphrase"});
    await vault.secrets.set("token", "value");
    vault.lock();

    const cancelled = await Promise.allSettled([vault.secrets.get("token"), vault.secrets.get("token")]);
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
    const config = vaultConfig(0, 0, "page:x:/pages/preferences/vault-unlock.js");
    let vault;
    let received;
    vault = createVault(config, {config, dialog:{async open(options) {
        received = options;
        await vault.initialize({password:"synthetic master passphrase"});
        return {unlocked:true};
    }}});
    assert.equal(await vault.secrets.get("missing"), undefined);
    assert.deepEqual(received.context, {});
    assert.equal(JSON.stringify(received).includes("synthetic master passphrase"), false);

    vault.lock();
    const failure = new Error("Authentication Page could not be loaded.");
    const failing = createVault(config, {config, dialog:{async open() { throw failure; }}});
    assert.equal(await failing.ready(), "locked");
    await assert.rejects(failing.secrets.get("missing"), error => error === failure);
});

test("secret metadata tracks timestamps, revisions, and encrypted descriptions", async () => {
    const database = createIndexedDB();
    installEnvironment(database);
    const vault = new Vault({logger});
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
        name:"api-token",
        label:"Production token",
        description:"Production API token",
        createdAt:"2026-11-17T10:00:00.000Z",
        modifiedAt:"2026-11-17T10:00:00.000Z",
        revision:1
    });
    assert.match(originalInfo.id, UUID_PATTERN);
    assert.equal(await vault.secrets.get("api-token"), "first", "secrets.get() continues to return only the decrypted value");
    assert.equal(JSON.stringify(originalRecord).includes("Production API token"), false);
    assert.equal(JSON.stringify(originalRecord).includes("Production token"), false);
    assert.deepEqual(Object.keys(originalRecord).sort(), ["authenticatedName", "ciphertext", "createdAt", "description", "id", "iv", "label", "modifiedAt", "name", "revision", "version"]);

    now = Date.parse("2026-11-17T10:05:00.000Z");
    await vault.secrets.set("api-token", "first");
    const preservedRecord = database.records("secrets")[0];
    assert.deepEqual(preservedRecord.description, originalRecord.description, "omitted descriptions are not re-encrypted");
    assert.deepEqual(await vault.secrets.getInfo("api-token"), {
        ...originalInfo,
        modifiedAt:"2026-11-17T10:05:00.000Z",
        revision:2
    });

    now = Date.parse("2026-11-17T10:10:00.000Z");
    await vault.secrets.set("api-token", "first", { description: "Rotated token" });
    assert.deepEqual(await vault.secrets.getInfo("api-token"), {
        ...originalInfo,
        description:"Rotated token",
        modifiedAt:"2026-11-17T10:10:00.000Z",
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
        name:"api-token",
        label:"",
        description:"",
        createdAt:"2026-11-17T10:20:00.000Z",
        modifiedAt:"2026-11-17T10:20:00.000Z",
        revision:1
    });
    assert.match(recreated.id, UUID_PATTERN);
    assert.notEqual(recreated.id, originalInfo.id);
});

test("concurrent secret updates serialize revision increments", async () => {
    const database = createIndexedDB();
    installEnvironment(database);
    const vault = new Vault({logger});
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

test("secret names, labels, and renaming preserve immutable encrypted identities", async () => {
    const database = createIndexedDB();
    installEnvironment(database);
    const vault = new Vault({logger});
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

    const beforeRename = database.records("secrets").find(record => record.id === created.id);
    now += 60_000;
    await vault.secrets.rename("token", "Token");
    const renamed = await vault.secrets.getInfo("Token");
    const afterRename = database.records("secrets").find(record => record.id === created.id);
    assert.equal(renamed.id, created.id);
    assert.equal(renamed.name, "Token");
    assert.equal(renamed.label, "");
    assert.equal(renamed.createdAt, created.createdAt);
    assert.equal(renamed.modifiedAt, "2026-11-17T11:04:00.000Z");
    assert.equal(renamed.revision, 5);
    assert.equal(await vault.secrets.get("Token"), "value");
    assert.equal(await vault.secrets.get("token"), undefined);
    assert.deepEqual(afterRename.iv, beforeRename.iv);
    assert.deepEqual(afterRename.ciphertext, beforeRename.ciphertext);
    assert.deepEqual(afterRename.description, beforeRename.description);

    const noOp = await vault.secrets.getInfo("Token");
    await vault.secrets.rename("Token", "Token");
    assert.deepEqual(await vault.secrets.getInfo("Token"), noOp);

    await vault.secrets.set("second", "two", {label:"Shared"});
    await vault.secrets.set("third", "three", {label:"Shared"});
    const secondId = (await vault.secrets.getInfo("second")).id;
    await vault.secrets.rename("second", "second-prod");
    assert.equal((await vault.secrets.getInfo("second-prod")).id, secondId);
    assert.equal((await vault.secrets.getInfo("second-prod")).label, "Shared");
    await assert.rejects(vault.secrets.rename("second-prod", "third"), /already exists/u);
    assert.equal((await vault.secrets.getInfo("second-prod")).id, secondId);
    assert.equal(await vault.secrets.get("third"), "three");

    await vault.secrets.set("case", "lower");
    await vault.secrets.set("Case", "upper");
    assert.equal(await vault.secrets.get("case"), "lower");
    assert.equal(await vault.secrets.get("Case"), "upper");
    await assert.rejects(vault.secrets.set("   ", "invalid"), /name must be a non-empty string/u);
    await assert.rejects(vault.secrets.get(""), /name must be a non-empty string/u);
    await assert.rejects(vault.secrets.rename("Case", "  "), /name must be a non-empty string/u);
    await assert.rejects(vault.secrets.set("managed", "value", {id:"caller-id"}), /unknown property/u);
});

test("concurrent creation uses one unique name and monotonic revisions", async () => {
    const database = createIndexedDB();
    installEnvironment(database);
    const vault = new Vault({logger});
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
    const vault = new Vault({logger, bus:{emit(name, detail) { events.push({name, detail}); }}});
    await vault.ready();
    await vault.initialize({ password: "synthetic master passphrase" });
    await vault.secrets.set("token", { value: "unchanged" });
    const encryptedSecret = database.records("secrets")[0];

    const laptop = await vault.passkeys.add({ id: "work-laptop", label: "Laptop", password: "synthetic master passphrase", description: "Work computer" });
    const phone = await vault.passkeys.add({ id: "phone-2", label: "Phone", password: "synthetic master passphrase" });
    assert.equal(laptop.id, "work-laptop");
    assert.equal(phone.id, "phone-2");
    assert.equal(webauthn.calls.create.length, 2);
    assert.equal(webauthn.calls.get.length, 2, "registration without PRF output must obtain an assertion");
    assert.deepEqual(await vault.passkeys.list(), [
        { id: laptop.id, label: "Laptop", description: "Work computer", createdAt: laptop.createdAt },
        { id: phone.id, label: "Phone", description: "", createdAt: phone.createdAt }
    ]);
    assert.deepEqual(database.records("secrets")[0], encryptedSecret);

    const [laptopRegistration, phoneRegistration] = database.records("passkeys");
    assert.deepEqual(Object.keys(laptopRegistration).sort(),
        ["createdAt", "credentialId", "description", "id", "label", "prfSalt", "version", "wrappedDek"]);
    const credentialIds = [...webauthn.credentials.keys()];
    assert.deepEqual([laptopRegistration.credentialId, phoneRegistration.credentialId], credentialIds);
    assert.deepEqual(webauthn.calls.create[0].publicKey.excludeCredentials, []);
    assert.deepEqual(webauthn.calls.create[1].publicKey.excludeCredentials.map(item => base64url(item.id)), [credentialIds[0]]);
    assert.deepEqual(webauthn.calls.get.map(({publicKey}) => publicKey.allowCredentials.map(item => base64url(item.id))),
        credentialIds.map(id => [id]));
    assert.equal(webauthn.calls.create[0].publicKey.authenticatorSelection.userVerification, "required");
    assert.deepEqual(webauthn.calls.create[0].publicKey.user, webauthn.calls.create[1].publicKey.user);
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
    await vault.passkeys.update(laptop.id, { label: "Workstation" });
    assert.deepEqual((await vault.passkeys.list()).find(item => item.id === laptop.id), { ...laptop, label:"Workstation" });
    await vault.passkeys.update(laptop.id, { description: "Primary workstation" });
    const updatedLaptop = database.records("passkeys").find(item => item.id === laptop.id);
    assert.deepEqual(updatedLaptop, { ...laptopRegistration, label:"Workstation", description:"Primary workstation" });
    assert.deepEqual((await vault.passkeys.list()).find(item => item.id === laptop.id),
        { ...laptop, label:"Workstation", description:"Primary workstation" });

    vault.lock();
    await vault.unlockWithPasskey({ id: laptop.id });
    const laptopRequest = webauthn.calls.get.at(-1).publicKey;
    assert.deepEqual(laptopRequest.allowCredentials.map(item => base64url(item.id)), [laptopRegistration.credentialId]);
    assert.deepEqual(laptopRequest.extensions.prf.eval.first, laptopRegistration.prfSalt);
    assert.deepEqual(await vault.secrets.get("token"), { value: "unchanged" });
    vault.lock();
    webauthn.selectedId = phoneRegistration.credentialId;
    await vault.unlockWithPasskey();
    assert.deepEqual(await vault.secrets.get("token"), { value: "unchanged" });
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
        {name:"vault:changed", detail:{kind:"passkey", action:"removed"}}
    ]);
    assert.deepEqual((await vault.passkeys.list()).map(item => item.id), [phone.id]);
    assert.deepEqual(database.records("secrets")[0], encryptedSecret);
    vault.lock();
    await assert.rejects(vault.unlockWithPasskey({ id: laptop.id }), /not registered/u);
    await vault.unlockWithPasskey({ id: phone.id });
    assert.deepEqual(await vault.secrets.get("token"), { value: "unchanged" });
    vault.lock();
    await vault.unlock({ password: "synthetic master passphrase" });
    assert.deepEqual(await vault.secrets.get("token"), { value: "unchanged" });
});

test("passkey enrollment validates application IDs and passwords before prompting", async () => {
    const database = createIndexedDB();
    const webauthn = installEnvironment(database, createWebAuthn({ registrationResult: true }));
    const vault = new Vault({logger});
    const options = {id:"security-key-2", label:"Security key", password:"synthetic master passphrase"};
    await vault.initialize({ password: options.password });

    for (const id of [undefined, "", " ", "Upper-case", "under_score", "two words", "café", "-leading", "trailing-", "two--hyphens", "line\n", 23]) {
        await assert.rejects(vault.passkeys.add({ ...options, id }), /non-empty slug/u);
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
        const vault = new Vault({logger});
        const otherTab = new Vault({logger});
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
    const vault = new Vault({logger});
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
    const vault = new Vault({logger});
    await vault.ready();
    await vault.initialize({ password: "synthetic master passphrase" });
    await vault.secrets.set("token", "value");
    const registration = await vault.passkeys.add({ id: "laptop", label: "Laptop", password: "synthetic master passphrase" });
    const [{credentialId}] = database.records("passkeys");
    vault.lock();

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
    const vault = new Vault({logger});
    await vault.ready();
    await vault.initialize({ password: "synthetic master passphrase" });
    vault.lock();

    const unlocking = vault.unlock({ password: "synthetic master passphrase" });
    vault.lock();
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
    vault.lock();
    releaseEncryption();
    await assert.rejects(writing, /locked during the operation/u);
    assert.equal(database.records("secrets").some(record => record.id === "late"), false);
});

test("locking during an in-flight secrets.get never returns the decrypted value", async () => {
    const database = createIndexedDB();
    installEnvironment(database);
    const vault = new Vault({logger});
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
    vault.lock();
    releaseDecryption();
    await assert.rejects(reading, /locked during the operation/u);
});

test("locking during passkey registration does not persist a registration", async () => {
    const database = createIndexedDB();
    let releaseCreation;
    let creationStarted;
    const started = new Promise(resolve => { creationStarted = resolve; });
    const gate = new Promise(resolve => { releaseCreation = resolve; });
    const webauthn = createWebAuthn({ registrationResult: true });
    const nativeCreate = webauthn.credentialsContainer.create;
    webauthn.credentialsContainer.create = async options => {
        creationStarted();
        await gate;
        return nativeCreate(options);
    };
    installEnvironment(database, webauthn);
    const vault = new Vault({logger});
    await vault.ready();
    await vault.initialize({ password: "synthetic master passphrase" });

    const enrollment = vault.passkeys.add({ id: "interrupted", label: "Interrupted", password: "synthetic master passphrase" });
    await started;
    vault.lock();
    releaseCreation();
    await assert.rejects(enrollment, /locked during the operation/u);
    assert.deepEqual(database.records("passkeys"), []);
    assert.equal(vault.status, "locked");
});

test("remembered-session policy defaults to memory-only and validates durations", async () => {
    const database = createIndexedDB();
    const { sessionStorage } = installEnvironment(database);
    const vault = new Vault({logger});
    await vault.ready();
    await vault.initialize({ password: "synthetic master passphrase" });
    vault.lock();
    await vault.unlock({ password: "synthetic master passphrase" });
    assert.equal(vault.sessionExpiresAt, null);
    assert.equal(sessionStorage.value("xshell-vault:session:v1"), null);
    assert.deepEqual(database.records("sessions"), []);

    assert.throws(() => createVault(vaultConfig(15, 0)), /cannot exceed/u);
    assert.throws(() => createVault(vaultConfig(-1, 60)), /integer from 0/u);
    assert.throws(() => createVault(vaultConfig(0, 1.5)), /integer from 0/u);
    assert.throws(() => createVault(vaultConfig(0, 43201)), /integer from 0/u);
    assert.throws(() => createVault(vaultConfig(0, 0, "page:")), /Page resource reference/u);
    assert.throws(() => createVault(vaultConfig(0, 0, " ")), /Page resource reference/u);
    assert.throws(() => createVault(vaultConfig(0, 0, null, "page:")), /Page resource reference/u);
    assert.throws(() => new Vault({logger}, {page:null}), /unknown option/u);

    const configuredOptions = {rememberMinutes:15, maxRememberMinutes:60, idleLockMinutes:10, pageUnlock:"/_assets/x/pages/preferences/vault-unlock.js", pageManager:"page:x:/pages/preferences/vault.js"};
    const configured = new Vault({logger}, configuredOptions);
    assert.deepEqual(configured.options, configuredOptions);
    assert.equal(Object.isFrozen(configured.options), true);
    configuredOptions.rememberMinutes = 30;
    assert.equal(configured.options.rememberMinutes, 15);
    assert.throws(() => { configured.options.pageManager = null; }, TypeError);
    assert.deepEqual(new Vault({logger}).options, {rememberMinutes:0, maxRememberMinutes:0, idleLockMinutes:15, pageUnlock:null, pageManager:null});

    const configurable = createVault(vaultConfig(15, 60));
    await configurable.ready();
    await assert.rejects(configurable.unlock({ password: "synthetic master passphrase", rememberMinutes: -1 }), /nonnegative integer/u);
    await assert.rejects(configurable.unlock({ password: "synthetic master passphrase", rememberMinutes: 1.5 }), /nonnegative integer/u);
    await assert.rejects(configurable.unlock({ password: "synthetic master passphrase", rememberMinutes: "15" }), /nonnegative integer/u);
    await assert.rejects(configurable.unlock({ password: "synthetic master passphrase", rememberMinutes: 61 }), /cannot exceed 60/u);
});

test("password unlock persists a non-extractable session key and restores without authentication", async () => {
    const database = createIndexedDB();
    const environment = installEnvironment(database);
    const config = vaultConfig(15, 60);
    const vault = createVault(config);
    await vault.ready();
    await vault.initialize({ password: "synthetic master passphrase" });
    await vault.secrets.set("token", "remembered");
    vault.lock();
    const waiting = createVault(config);
    assert.equal(await waiting.ready(), "locked");
    await vault.unlock({ password: "synthetic master passphrase" });

    assert.match(vault.sessionExpiresAt, /Z$/u);
    const session = JSON.parse(environment.sessionStorage.value("xshell-vault:session:v1"));
    const [stored] = database.records("sessions");
    assert.equal(stored.id, session.sessionId);
    for (const field of ["createdAt", "expiresAt", "vaultId"]) assert.equal(stored[field], session[field]);
    assert.ok(Number.isSafeInteger(session.lastActivityAt));
    assert.ok(session.lastActivityAt >= Date.parse(session.createdAt) && session.lastActivityAt <= Date.now());
    assert.equal(stored.key.type, "secret");
    assert.equal(stored.key.algorithm.length, 256);
    assert.deepEqual(Object.keys(stored).sort(), ["createdAt", "expiresAt", "id", "key", "vaultId"]);
    assert.equal(stored.key.extractable, false);
    assert.equal(stored.key.algorithm.name, "AES-GCM");
    assert.deepEqual(stored.key.usages.sort(), ["decrypt", "encrypt"]);
    assert.equal(Object.hasOwn(session, "password"), false);
    assert.deepEqual(Object.keys(session).sort(), ["createdAt", "expiresAt", "lastActivityAt", "sessionId", "vaultId", "version", "wrappedDek"]);
    assert.deepEqual(await waiting.restoreSession(), {
        restored: true,
        status: "unlocked",
        sessionExpiresAt: vault.sessionExpiresAt
    });

    const nativeCrypto = globalThis.crypto;
    const subtle = new Proxy(nativeCrypto.subtle, {
        get(target, property) {
            if (property === "deriveKey") return async () => { throw new Error("PBKDF2 or HKDF must not run during restoration."); };
            const value = Reflect.get(target, property, target);
            return typeof value === "function" ? value.bind(target) : value;
        }
    });
    setGlobal("crypto", { subtle, randomUUID() { return nativeCrypto.randomUUID(); }, getRandomValues(value) { return nativeCrypto.getRandomValues(value); } });
    setGlobal("navigator", { credentials: { async get() { throw new Error("WebAuthn must not run during restoration."); } } });
    const restored = createVault(config, {config, dialog:{async open() { throw new Error("restored access must not open a dialog"); }}});
    assert.equal(await restored.ready(), "unlocked");
    assert.equal(await restored.secrets.get("token"), "remembered");
    assert.deepEqual(await restored.restoreSession(), {
        restored: false,
        status: "unlocked",
        sessionExpiresAt: restored.sessionExpiresAt,
        reason: "already-unlocked"
    });
});

test("passkey unlock can create a remembered session", async () => {
    const database = createIndexedDB();
    const webauthn = installEnvironment(database, createWebAuthn());
    const config = vaultConfig(0, 60);
    const vault = createVault(config);
    await vault.ready();
    await vault.initialize({ password: "synthetic master passphrase" });
    const registration = await vault.passkeys.add({ id: "laptop", label: "Laptop", password: "synthetic master passphrase" });
    vault.lock();
    await vault.unlockWithPasskey({ id: registration.id, rememberMinutes: 60 });
    assert.match(vault.sessionExpiresAt, /Z$/u);
    assert.equal(webauthn.calls.get.length, 2);
    const restored = createVault(config);
    assert.equal(await restored.ready(), "unlocked");
    assert.equal(webauthn.calls.get.length, 2, "restoration must not invoke WebAuthn");
});

test("remembered sessions retain an absolute expiration across reloads and expire while active", async () => {
    const clock = installClock(Date.parse("2026-01-01T00:00:00.000Z"));
    const database = createIndexedDB();
    const environment = installEnvironment(database);
    const config = vaultConfig(0, 60);
    const vault = createVault(config);
    await vault.ready();
    await vault.initialize({ password: "synthetic master passphrase" });
    await vault.secrets.set("token", "value");
    vault.lock();
    await vault.unlock({ password: "synthetic master passphrase", rememberMinutes: 15 });
    const expiration = vault.sessionExpiresAt;

    clock.advance(14 * 60_000);
    const restored = createVault(config);
    assert.equal(await restored.ready(), "unlocked");
    assert.equal(restored.sessionExpiresAt, expiration);
    assert.equal(await restored.secrets.get("token"), "value");

    clock.advance(60_000);
    assert.equal(vault.status, "locked");
    assert.equal(restored.status, "locked");
    assert.equal(environment.sessionStorage.value("xshell-vault:session:v1"), null);
    await assert.rejects(restored.secrets.get("token"), /locked/u);
    const afterExpiration = createVault(config);
    assert.equal(await afterExpiration.ready(), "locked");
});

test("explicit lock revokes remembered access and a memory-only unlock removes stale session material", async () => {
    const database = createIndexedDB();
    const environment = installEnvironment(database);
    const config = vaultConfig(0, 60);
    const vault = createVault(config);
    await vault.ready();
    await vault.initialize({ password: "synthetic master passphrase" });
    vault.lock();
    await vault.unlock({ password: "synthetic master passphrase", rememberMinutes: 15 });
    assert.notEqual(environment.sessionStorage.value("xshell-vault:session:v1"), null);
    vault.lock();
    vault.lock();
    assert.equal(environment.sessionStorage.value("xshell-vault:session:v1"), null);
    assert.equal(vault.sessionExpiresAt, null);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(database.records("sessions"), []);
    assert.equal(await createVault(config).ready(), "locked");

    await vault.unlock({ password: "synthetic master passphrase", rememberMinutes: 15 });
    await vault.unlock({ password: "synthetic master passphrase", rememberMinutes: 0 });
    assert.equal(vault.status, "unlocked");
    assert.equal(vault.sessionExpiresAt, null);
    assert.equal(environment.sessionStorage.value("xshell-vault:session:v1"), null);
    assert.equal(await createVault(config).ready(), "locked");
});

test("remembering fails closed when session storage is unavailable or persistence is interrupted", async () => {
    const database = createIndexedDB();
    const environment = installEnvironment(database);
    const config = vaultConfig(0, 60);
    const vault = createVault(config);
    await vault.ready();
    await vault.initialize({ password: "synthetic master passphrase" });
    vault.lock();

    setGlobal("sessionStorage", undefined);
    await assert.rejects(vault.unlock({ password: "synthetic master passphrase", rememberMinutes: 15 }), /require sessionStorage/u);
    assert.equal(vault.status, "locked");
    assert.deepEqual(database.records("sessions"), []);

    setGlobal("sessionStorage", environment.sessionStorage);
    environment.sessionStorage.failSet = true;
    await assert.rejects(vault.unlock({ password: "synthetic master passphrase", rememberMinutes: 15 }), /could not be persisted/u);
    assert.equal(vault.status, "locked");
    assert.deepEqual(database.records("sessions"), []);
});

test("damaged remembered material, tampered metadata, and vault mismatches are discarded", async () => {
    async function remembered() {
        const database = createIndexedDB();
        const environment = installEnvironment(database);
        const config = vaultConfig(0, 60);
        const vault = createVault(config);
        await vault.ready();
        await vault.initialize({ password: "synthetic master passphrase" });
        vault.lock();
        await vault.unlock({ password: "synthetic master passphrase", rememberMinutes: 60 });
        return { database, environment, config };
    }

    {
        const { database, environment, config } = await remembered();
        const record = JSON.parse(environment.sessionStorage.value("xshell-vault:session:v1"));
        database.deleteRecord("sessions", record.sessionId);
        assert.equal(await createVault(config).ready(), "locked");
        assert.equal(environment.sessionStorage.value("xshell-vault:session:v1"), null);
    }
    {
        const { environment, config } = await remembered();
        const record = JSON.parse(environment.sessionStorage.value("xshell-vault:session:v1"));
        record.wrappedDek.ciphertext = record.wrappedDek.ciphertext.slice(0, -2) + "aa";
        environment.sessionStorage.setItem("xshell-vault:session:v1", JSON.stringify(record));
        assert.equal(await createVault(config).ready(), "locked");
    }
    {
        const { environment, config } = await remembered();
        const record = JSON.parse(environment.sessionStorage.value("xshell-vault:session:v1"));
        record.expiresAt = new Date(Date.parse(record.expiresAt) - 60_000).toISOString();
        environment.sessionStorage.setItem("xshell-vault:session:v1", JSON.stringify(record));
        assert.equal(await createVault(config).ready(), "locked");
    }
    {
        const { environment, config } = await remembered();
        const record = JSON.parse(environment.sessionStorage.value("xshell-vault:session:v1"));
        record.vaultId = "different-vault";
        environment.sessionStorage.setItem("xshell-vault:session:v1", JSON.stringify(record));
        assert.equal(await createVault(config).ready(), "locked");
    }
});

test("restoration enforces a more restrictive application policy", async () => {
    const database = createIndexedDB();
    const environment = installEnvironment(database);
    const vault = createVault(vaultConfig(0, 60));
    await vault.ready();
    await vault.initialize({ password: "synthetic master passphrase" });
    vault.lock();
    await vault.unlock({ password: "synthetic master passphrase", rememberMinutes: 60 });
    assert.equal(await createVault(vaultConfig(0, 15)).ready(), "locked");
    assert.equal(environment.sessionStorage.value("xshell-vault:session:v1"), null);
    await vault.unlock({ password: "synthetic master passphrase", rememberMinutes: 60 });
    assert.equal(await createVault(vaultConfig(0, 0)).ready(), "locked");
    assert.equal(environment.sessionStorage.value("xshell-vault:session:v1"), null);
});

test("locking during asynchronous restoration cannot reactivate the vault", async () => {
    const database = createIndexedDB();
    installEnvironment(database);
    const config = vaultConfig(0, 60);
    const vault = createVault(config);
    await vault.ready();
    await vault.initialize({ password: "synthetic master passphrase" });
    vault.lock();
    await vault.unlock({ password: "synthetic master passphrase", rememberMinutes: 60 });

    const nativeCrypto = globalThis.crypto;
    let releaseDecryption;
    let decryptionStarted;
    const started = new Promise(resolve => { decryptionStarted = resolve; });
    const gate = new Promise(resolve => { releaseDecryption = resolve; });
    const subtle = new Proxy(nativeCrypto.subtle, {
        get(target, property) {
            if (property === "decrypt") return async (...args) => { decryptionStarted(); await gate; return target.decrypt(...args); };
            const value = Reflect.get(target, property, target);
            return typeof value === "function" ? value.bind(target) : value;
        }
    });
    setGlobal("crypto", { subtle, randomUUID() { return nativeCrypto.randomUUID(); }, getRandomValues(value) { return nativeCrypto.getRandomValues(value); } });
    const restoring = createVault(config);
    const ready = restoring.ready();
    await started;
    restoring.lock();
    releaseDecryption();
    assert.equal(await ready, "locked");
    assert.equal(restoring.status, "locked");
});

test("an explicit unlock supersedes a concurrent restoration attempt", async () => {
    const database = createIndexedDB();
    installEnvironment(database);
    const config = vaultConfig(0, 60);
    const source = createVault(config);
    await source.ready();
    await source.initialize({ password: "synthetic master passphrase" });
    source.lock();

    const target = createVault(config);
    assert.equal(await target.ready(), "locked");
    await source.unlock({ password: "synthetic master passphrase", rememberMinutes: 60 });

    const nativeCrypto = globalThis.crypto;
    let releaseDecryption;
    let decryptionStarted;
    let gated = false;
    const started = new Promise(resolve => { decryptionStarted = resolve; });
    const gate = new Promise(resolve => { releaseDecryption = resolve; });
    const subtle = new Proxy(nativeCrypto.subtle, {
        get(target, property) {
            if (property === "decrypt") return async (...args) => {
                if (!gated) { gated = true; decryptionStarted(); await gate; }
                return target.decrypt(...args);
            };
            const value = Reflect.get(target, property, target);
            return typeof value === "function" ? value.bind(target) : value;
        }
    });
    setGlobal("crypto", { subtle, randomUUID() { return nativeCrypto.randomUUID(); }, getRandomValues(value) { return nativeCrypto.getRandomValues(value); } });
    const restoring = target.restoreSession();
    await started;
    const unlocking = target.unlock({ password: "synthetic master passphrase", rememberMinutes: 0 });
    await unlocking;
    releaseDecryption();
    assert.equal((await restoring).reason, "interrupted");
    assert.equal(target.status, "unlocked");
    assert.equal(target.sessionExpiresAt, null);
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

test("Keys use the vault DEK to store valid native signing pairs and authenticated metadata", async () => {
    const database = createIndexedDB();
    installEnvironment(database);
    const vault = new Vault({logger});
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
            if (decoder.decode(algorithm.additionalData).startsWith("xshell-vault:v2:key-private:")) privateBuffer = data;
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
        assert.deepEqual(Object.keys(metadata).sort(), contract.types.keyInfo.schema.required.filter(field => field !== "algorithm").sort());
        const record = database.records("keys").find(record => record.name === name);
        for (const field of ["algorithm", "namedCurve", "modulusLength", "hash"]) {
            for (const value of [info, record]) {
                assert.equal(Object.hasOwn(value, field), Object.hasOwn(effective, field), name + " " + field);
                assert.equal(value[field], effective[field], name + " " + field);
            }
        }
        assert.equal(validator.validate(info, contract.types.keyInfo.schema).valid, true, name);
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

        const identity = [info.id, algorithm, namedCurve ?? modulusLength, hash, info.publicKey, info.fingerprint]
            .filter(part => part !== undefined).join(":");
        const pkcs8 = new Uint8Array(await decryptField(record.privateKey, "key-private:" + identity));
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
        assert.equal(decoder.decode(await decryptField(record.label, "key-label:" + identity)), info.label);
        assert.equal(decoder.decode(await decryptField(record.description, "key-description:" + identity)), info.description);
        for (const field of [info.label, info.description]) assert.equal(JSON.stringify(record).includes(field), false);
        await assert.rejects(decryptField(record.privateKey, "key-description:" + identity));
        await assert.rejects(decryptField(record.privateKey, "key-private:" + identity.replace(record.id, crypto.randomUUID())));
        await assert.rejects(decryptField(record.privateKey, "key-private:" + identity.replace(info.publicKey, "other-public-key")));
        infos.push(info);
    }

    // Reopen the mixed collection and verify the version, ordering, and list contract.
    assert.equal(database.hasIndex("keys", "name"), true);
    assert.deepEqual(database.opens, [{name:"xshell-vault", version:1}]);
    vault.lock();
    await vault.unlock({password});
    const listed = await vault.keys.list();
    assert.deepEqual(listed, infos.sort((left, right) => left.name.localeCompare(right.name)));
    assert.equal(validator.validate(listed, contract.types.keysApi.methods.list.returns.schema).valid, true);
    assert.deepEqual(contract.types.keysApi.methods.list.returns.schema.items, contract.types.keyInfo.schema);
});

test("Key signing and verification snapshot exact input ranges and are read-only", async () => {
    const clock = installClock(Date.parse("2026-01-01T00:00:00Z"));
    const database = createIndexedDB();
    installEnvironment(database);
    const changes = [];
    const vault = new Vault({logger, bus:{emit(event, detail) {
        if (event === "vault:changed") changes.push(detail);
    }}});
    await vault.initialize({password:"synthetic master passphrase"});
    await vault.keys.create("Signing", {algorithm:"Ed25519"});
    await vault.keys.create("signing", {algorithm:"Ed25519"});
    const records = database.records("keys");
    const events = changes.slice();
    clock.advance(14 * 60_000);

    // Mutate the caller's typed-array view immediately after signing begins.
    const bytes = Uint8Array.of(9, 8, 1, 2, 3, 4, 7, 6);
    const view = new Uint16Array(bytes.buffer, 2, 2);
    const message = bytes.buffer.slice(2, 6);
    const signing = vault.keys.sign("Signing", view);
    bytes.fill(0);
    const signature = await signing;
    const repeated = await vault.keys.sign("Signing", message);
    assert.notEqual(signature, repeated);
    assert.deepEqual(signature, repeated);

    // Verify offset DataView and typed-array inputs before mutating both backing buffers.
    bytes.set(new Uint8Array(message), 3);
    const paddedSignature = new Uint8Array(signature.byteLength + 5).fill(0xff);
    paddedSignature.set(new Uint8Array(signature), 3);
    const verifying = vault.keys.verify("Signing", new DataView(bytes.buffer, 3, 4), paddedSignature.subarray(3, -2));
    bytes.fill(0);
    paddedSignature.fill(0);
    assert.equal(await verifying, true);
    assert.equal(await vault.keys.verify("Signing", bytes, signature), false);
    assert.equal(await vault.keys.verify("signing", message, signature), false);
    const altered = new Uint8Array(signature.slice(0));
    altered[0] ^= 1;
    assert.equal(await vault.keys.verify("Signing", message, new DataView(altered.buffer)), false);
    const empty = new ArrayBuffer(0);
    assert.equal(await vault.keys.verify("Signing", empty, await vault.keys.sign("Signing", new DataView(bytes.buffer, 4, 0))), true);

    // Records and notifications stay unchanged, and the original inactivity deadline still applies.
    assert.deepEqual(database.records("keys"), records);
    assert.deepEqual(changes, events);
    clock.advance(60_000, {runTimers:false});
    await assert.rejects(vault.keys.sign("Signing", message), /locked/u);
    assert.equal(vault.status, "locked");
});

test("Key signing and verification reject invalid arguments, missing Keys, and locked access without prompting", async () => {
    installEnvironment(createIndexedDB());
    const config = vaultConfig(0, 0, "page:x:/preferences/vault-unlock.js");
    let prompts = 0;
    const vault = createVault(config, {config, dialog:{open() { prompts++; }}});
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
    await assert.rejects(vault.keys.sign("Named", data), /not found/u);
    await assert.rejects(vault.keys.verify("Named", data, signature), /not found/u);
    vault.lock();
    await assert.rejects(vault.keys.sign("named", data), /locked/u);
    await assert.rejects(vault.keys.verify("named", data, signature), /locked/u);
    assert.equal(prompts, 0);
});

test("Key signing and verification reject unauthenticated identity and verification uses only public material", async () => {
    const database = createIndexedDB();
    installEnvironment(database);
    const vault = new Vault({logger});
    await vault.initialize({password:"synthetic master passphrase"});
    await vault.keys.create("selected", {algorithm:"RSA-PSS", modulusLength:2048, hash:"SHA-384"});
    await vault.keys.create("other");
    const [original, other] = database.records("keys");
    const data = Uint8Array.of(1, 2);
    const signature = await vault.keys.sign("selected", data);

    // Change the underlying name or public identity without re-authenticating it.
    for (const fields of [{name:"Selected"}, {authenticatedName:other.authenticatedName}, {hash:"SHA-512"},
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
            purposes.push(new TextDecoder().decode(algorithm.additionalData).split(":")[2]);
            return decrypt(algorithm, ...args);
        },
        importKey(importKey, format, bytes, algorithm, extractable, usages) {
            imports.push([format, extractable, usages]);
            return importKey(format, bytes, algorithm, extractable, usages);
        }
    });
    assert.equal(await vault.keys.verify("selected", data, signature), true);
    assert.deepEqual(purposes, ["key-name"]);
    assert.deepEqual(imports, [["spki", false, ["verify"]]]);
});

test("Key signing imports a fresh non-extractable signing handle and clears PKCS#8 on success and failure", async () => {
    installEnvironment(createIndexedDB());
    const vault = new Vault({logger});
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
    const vault = createVault(vaultConfig(0, 60));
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
            await vault.unlock({password, rememberMinutes:15});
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
            const pending = vault.keys[operation]("selected", data, signature);
            await completed.promise;
            if (interruption === "lock") {
                vault.lock();
                await vault.unlock({password, rememberMinutes:15});
            } else {
                clock.advance(15 * 60_000, {runTimers:false});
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
    const vault = new Vault({logger});
    await vault.initialize({password:"synthetic master passphrase"});
    const data = Uint8Array.of(1, 2);
    const native = crypto;
    const edits = [
        ["remove", name => vault.keys.remove(name)],
        ["rename", name => vault.keys.rename(name, name + "-renamed")],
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
            const pending = vault.keys[operation](name, data, signature);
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
    const vault = new Vault({logger});
    const password = "synthetic master passphrase";
    await vault.initialize({password});
    const dek = await unwrapTestDek(database, password);

    // Construct a record independently of keys.create() using the documented P-256 identity.
    const {publicKey, privateKey} = await crypto.subtle.generateKey({name:"ECDSA", namedCurve:"P-256"}, true, ["sign", "verify"]);
    const spki = await crypto.subtle.exportKey("spki", publicKey);
    const timestamp = new Date().toISOString();
    const record = {
        id:crypto.randomUUID(), name:"previous", version:2, algorithm:"ECDSA", namedCurve:"P-256",
        publicKey:Buffer.from(spki).toString("base64"), fingerprint:Buffer.from(await crypto.subtle.digest("SHA-256", spki)).toString("hex"),
        createdAt:timestamp, modifiedAt:timestamp, revision:1
    };
    const encryptField = async (field, bytes) => {
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const purpose = ["key-" + field, record.id, record.algorithm, record.namedCurve, record.publicKey, record.fingerprint].join(":");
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
    await vault.keys.rename("previous", "renamed");
    const renamed = await vault.keys.getInfo("renamed");
    assert.deepEqual(renamed, {...previous, name:"renamed", description:"New description", modifiedAt:renamed.modifiedAt, revision:3});
    assert.deepEqual(database.records("keys")[0].privateKey, record.privateKey);
    await vault.keys.remove("renamed");
    assert.equal(await vault.keys.has("renamed"), false);
});

test("Changing a persisted algorithm identity cannot re-authenticate it through a metadata edit", async () => {
    const database = createIndexedDB();
    installEnvironment(database);
    const events = [];
    const vault = new Vault({logger, bus:{emit(event, detail) {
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
        await assert.rejects(vault.keys.rename("signing", "renamed"), /cannot be decrypted|are damaged/u);
        assert.deepEqual(database.records("keys"), [tampered]);
    }

    // Detect a valid-looking replacement of the identity after the authentication read.
    database.putRecord("keys", original);
    const changed = {...original, hash:"SHA-512"};
    interceptCrypto({
        encrypt(encrypt, algorithm, key, data) {
            if (new TextDecoder().decode(algorithm.additionalData).startsWith("xshell-vault:v2:key-label:")) database.putRecord("keys", changed);
            return encrypt(algorithm, key, data);
        }
    });
    await assert.rejects(vault.keys.update("signing", {label:"New label"}), /changed during/u);
    assert.deepEqual(database.records("keys"), [changed]);
    assert.deepEqual(events, [{kind:"key", action:"saved"}]);
});

test("Keys have case-sensitive names and edit metadata without touching private key material", async () => {
    const clock = installClock(Date.parse("2026-01-01T00:00:00Z"));
    const database = createIndexedDB();
    installEnvironment(database);
    const changes = [];
    const vault = new Vault({logger, bus:{emit(event, detail) {
        if (event === "vault:changed" && detail.kind === "key") changes.push(detail);
    }}});
    await vault.initialize({password:"synthetic master passphrase"});
    await vault.secrets.set("signing", "a Secret with the same name");
    const original = await vault.keys.create("signing", {label:"Label", description:"Description", algorithm:"ECDSA", namedCurve:"P-256"});
    const [stored] = database.records("keys");
    const variant = await vault.keys.create("Signing");
    assert.equal(variant.label, "");
    assert.equal(variant.description, "");
    assert.notEqual(variant.id, original.id);
    assert.deepEqual((await vault.keys.list()).map(key => key.name), ["signing", "Signing"].sort((left, right) => left.localeCompare(right)));
    assert.equal(await vault.secrets.get("signing"), "a Secret with the same name");
    await assert.rejects(vault.keys.create("signing"), /already exists/u);
    assert.equal(await vault.keys.has("SIGNING"), false);

    // Remove private material from the fixture record to prove metadata never needs to decrypt it.
    database.putRecord("keys", {...stored, privateKey:{...stored.privateKey, ciphertext:new ArrayBuffer(16)}});
    const corrupted = database.records("keys").find(record => record.id === original.id).privateKey;
    assert.deepEqual(await vault.keys.getInfo("signing"), original);
    clock.advance(1000);
    await vault.keys.update("signing", {label:"", description:"Updated"});
    const updated = await vault.keys.getInfo("signing");
    assert.deepEqual(updated, {...original, label:"", description:"Updated", modifiedAt:new Date().toISOString(), revision:2});
    await vault.keys.update("signing", {});
    await vault.keys.rename("signing", "signing");
    await assert.rejects(vault.keys.rename("signing", "Signing"), /already exists/u);
    assert.deepEqual(await vault.keys.getInfo("signing"), updated);

    clock.advance(1000);
    await vault.keys.rename("signing", "production");
    assert.deepEqual(await vault.keys.getInfo("production"), {...updated, name:"production", modifiedAt:new Date().toISOString(), revision:3});
    assert.equal(await vault.keys.getInfo("signing"), undefined);
    assert.deepEqual(database.records("keys").find(record => record.id === original.id).privateKey, corrupted);
    assert.equal(await vault.keys.has("signing"), false);

    await vault.keys.remove("production");
    await vault.keys.remove("production");
    assert.equal(await vault.keys.has("production"), false);
    assert.equal(database.records("keys").some(record => record.id === original.id), false);
    assert.deepEqual(changes, ["saved", "saved", "saved", "saved", "removed"].map(action => ({kind:"key", action})));
});

test("Keys persist across password, passkey, and remembered-session authentication", async () => {
    const database = createIndexedDB();
    installEnvironment(database);
    const config = vaultConfig(0, 60, "page:x:/pages/preferences/vault-unlock.js");
    const dependencies = {config, dialog:{open() { assert.fail("Key operations must never prompt for authentication."); }}};
    const vault = createVault(config, dependencies);
    assert.equal(await vault.keys.has("persisted"), false);
    await assert.rejects(vault.keys.create("persisted"), /locked/u);
    await vault.initialize({password:"synthetic master passphrase"});
    const original = await vault.keys.create("persisted");
    await vault.passkeys.add({id:"work-laptop", password:"synthetic master passphrase", label:"Work laptop"});
    vault.lock();

    assert.equal(await vault.keys.has("persisted"), true);
    await assert.rejects(vault.keys.getInfo("persisted"), /locked/u);
    await assert.rejects(vault.keys.list(), /locked/u);
    await assert.rejects(vault.keys.update("persisted", {label:"Updated"}), /locked/u);
    await assert.rejects(vault.keys.rename("persisted", "renamed"), /locked/u);
    await assert.rejects(vault.keys.remove("persisted"), /locked/u);

    const reopened = createVault(config, dependencies);
    await reopened.unlock({password:"synthetic master passphrase"});
    assert.deepEqual(await reopened.keys.list(), [original]);
    reopened.lock();
    await reopened.unlockWithPasskey({id:"work-laptop", rememberMinutes:15});
    assert.deepEqual(await reopened.keys.getInfo("persisted"), original);
    const restored = createVault(config, dependencies);
    assert.equal(await restored.ready(), "unlocked");
    assert.deepEqual(await restored.keys.getInfo("persisted"), original);
    restored.lock();
    reopened.lock();
});

test("Keys reject invalid options, immutable properties, and invalid names", async () => {
    const database = createIndexedDB();
    installEnvironment(database);
    const vault = new Vault({logger});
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
        assert.equal(validator.validate(options, contract.types.keyCreation.schema).valid, false, JSON.stringify(options));
    }
    for (const options of [new Date(), {algorithm:undefined}, {namedCurve:undefined}, {label:undefined},
        {algorithm:"RSA-PSS", modulusLength:undefined}, {algorithm:"RSA-PSS", hash:undefined}]) {
        await assert.rejects(vault.keys.create("valid", options), TypeError);
    }
    for (const name of ["", "  ", 42, null, undefined]) {
        await assert.rejects(vault.keys.create(name), TypeError);
        await assert.rejects(vault.keys.has(name), TypeError);
        await assert.rejects(vault.keys.rename("valid", name), TypeError);
    }
    assert.deepEqual(database.records("keys"), []);
    const original = await vault.keys.create("valid");
    for (const options of [undefined, null, [], {label:null}, {description:42}, {algorithm:"ECDSA"}, {name:"other"}, {id:original.id},
        {namedCurve:"P-384"}, {modulusLength:3072}, {hash:"SHA-256"}]) {
        await assert.rejects(vault.keys.update("valid", options), TypeError);
    }
    await assert.rejects(vault.keys.update("missing", {label:"x"}), /not found/u);
    await assert.rejects(vault.keys.rename("missing", "missing"), /not found/u);
    assert.deepEqual(await vault.keys.getInfo("valid"), original);
});

test("Key contracts require effective parameters, and unsupported browser generation is isolated", async () => {
    const database = createIndexedDB();
    installEnvironment(database);
    const events = [];
    const vault = new Vault({logger, bus:{emit(event, detail) {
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
            assert.equal(validator.validate(options, contract.types.keyCreation.schema).valid, true);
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
    for (const info of [ecdsa, ed25519, rsa]) assert.equal(validator.validate(info, contract.types.keyInfo.schema).valid, true);
    for (const info of [base, {...ecdsa, hash:"SHA-256"}, {...ed25519, namedCurve}, {...ed25519, hash:"SHA-256"},
        {...base, algorithm:"RSA-PSS", hash:"SHA-384"}, {...base, algorithm:"RSASSA-PKCS1-v1_5", modulusLength:3072}, {...rsa, namedCurve}]) {
        assert.equal(validator.validate(info, contract.types.keyInfo.schema).valid, false, JSON.stringify(info));
        assert.equal(validator.validate([info], contract.types.keysApi.methods.list.returns.schema).valid, false);
    }
    assert.deepEqual(events, [{kind:"key", action:"saved"}]);
});

test("Concurrent Key creation and updates enforce uniqueness and preserve committed fields", async () => {
    const database = createIndexedDB();
    installEnvironment(database);
    const vault = new Vault({logger});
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
    await vault.keys.create("other");
    const renames = await Promise.allSettled([vault.keys.rename("name", "target"), vault.keys.rename("other", "target")]);
    assert.deepEqual(renames.map(result => result.status).sort(), ["fulfilled", "rejected"]);
    assert.equal((await vault.keys.list()).length, 2);

    const target = await vault.keys.getInfo("target");
    const results = await Promise.allSettled([vault.keys.update("target", {label:"C"}), vault.keys.remove("target")]);
    assert.equal(results[1].status, "fulfilled");
    assert.equal(await vault.keys.has("target"), false);
    assert.equal(database.records("keys").some(record => record.id === target.id), false);
});

test("Key storage failures and aborted writes leave no partial records or mutation events", async () => {
    const database = createIndexedDB();
    installEnvironment(database);
    const events = [];
    const vault = new Vault({logger, bus:{emit(event, detail) {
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
    database.failNextPut("keys");
    await assert.rejects(vault.keys.rename("original", "failed"), /Injected put failure/u);
    assert.deepEqual(await vault.keys.getInfo("original"), original);
    assert.deepEqual(events, [{kind:"key", action:"saved"}]);

    database.onNextAdd("keys", () => vault.lock());
    await assert.rejects(vault.keys.create("aborted"), /aborted/u);
    assert.equal(await vault.keys.has("aborted"), false);
    assert.deepEqual(events, [{kind:"key", action:"saved"}]);
});

test("Key operations reject late generation and metadata from a locked or expired session", async () => {
    const clock = installClock(Date.parse("2026-01-01T00:00:00Z"));
    const database = createIndexedDB();
    installEnvironment(database);
    const vault = createVault(vaultConfig(0, 60));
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
    vault.lock();
    await vault.unlock({password:"synthetic master passphrase", rememberMinutes:15});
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
    clock.advance(15 * 60_000, {runTimers:false});
    resumeReading.resolve();
    await assert.rejects(read, /locked/u);
    assert.equal(vault.status, "locked");
    assert.equal(await vault.keys.has("stored"), true);

    // Expiration during a different algorithm's generation also prevents persistence.
    await vault.unlock({password:"synthetic master passphrase", rememberMinutes:15});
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
    clock.advance(15 * 60_000, {runTimers:false});
    resumeEd.resolve();
    await assert.rejects(edCreation, /locked/u);
    assert.equal(await vault.keys.has("expired-ed"), false);
    assert.equal(exported, 0);
});

const pemOptions = {type:"public", format:"pem", fileName:"original.pem"};
const opaqueFile = Uint8Array.of(0xff, 0x00, 0x42, 0x13);
const certificatePurpose = (record, field) =>
    ["certificate-" + field, record.id, record.type, record.format, record.size, record.fingerprint].join(":");

test("Certificates accept opaque PEM, DER, and password-free PKCS#12 imports and preserve the original bytes", async () => {
    const database = createIndexedDB();
    installEnvironment(database);
    const vault = new Vault({logger});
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

    // The synthetic bytes need not be a valid certificate in any of the selected formats.
    for (const info of [pem, der, personal]) {
        assert.match(info.id, UUID_PATTERN);
        assert.equal(info.size, opaqueFile.length);
        assert.equal(info.fingerprint, fingerprint);
        assert.equal(info.createdAt, info.modifiedAt);
        assert.equal(info.revision, 1);
        assert.equal(Object.keys(info).length, 12);
        assert.deepEqual(await api.getInfo(info.name), info);
        const first = await api.export(info.name);
        assert.deepEqual(Object.keys(first), ["fileName", "data"]);
        assert.equal(first.fileName, info.fileName);
        assert.ok(first.data instanceof ArrayBuffer);
        assert.deepEqual(new Uint8Array(first.data), opaqueFile);
        new Uint8Array(first.data).fill(0);
        const second = await api.export(info.name);
        assert.notEqual(second.data, first.data);
        assert.deepEqual(new Uint8Array(second.data), opaqueFile);
    }
    assert.equal(personal.label, "");
    assert.equal(personal.description, "");
    assert.equal(pem.label, "CA");
    assert.equal(await api.export("missing"), undefined);
    assert.equal(await api.getInfo("missing"), undefined);

    // Check independent ciphertexts and the exact authenticated contexts.
    const record = database.records("certificates").find(item => item.id === pem.id);
    const dek = await unwrapTestDek(database, "synthetic master passphrase");
    const fields = {data:opaqueFile, fileName:pem.fileName, label:pem.label, description:pem.description};
    const ivs = new Set();
    for (const [field, expected] of Object.entries(fields)) {
        const {iv, ciphertext} = record[field];
        ivs.add(Buffer.from(iv).toString("hex"));
        assert.equal(iv.byteLength, 12);
        const plaintext = await crypto.subtle.decrypt(vaultCipher(record[field], certificatePurpose(record, field.toLowerCase())), dek, ciphertext);
        assert.deepEqual(new Uint8Array(plaintext), typeof expected === "string" ? new TextEncoder().encode(expected) : expected);
    }
    assert.equal(ivs.size, 4);
    const validator = new JsonValidator();
    const listed = await api.list();
    assert.deepEqual(listed, [der, pem, personal]);
    assert.deepEqual(contract.types.certificatesApi.methods.list.returns.schema.items, contract.types.certificateInfo.schema);
    assert.ok(validator.validate(listed, contract.types.certificatesApi.methods.list.returns.schema).valid);
    assert.equal(validator.validate([{...personal, format:"pem"}], contract.types.certificatesApi.methods.list.returns.schema).valid, false);
    assert.equal(validator.validate({...pemOptions, format:"pkcs12"}, contract.types.certificateImport.schema).valid, false);
});

test("Certificate options validate before writing and only has works while locked", async () => {
    const database = createIndexedDB();
    installEnvironment(database);
    const vault = new Vault({logger, dialog:{open() { assert.fail("Certificates must never prompt."); }}});
    await vault.initialize({password:"synthetic master passphrase"});
    const {import:importFile, has, getInfo, list, update, rename, remove, export:exportFile} = vault.certificates;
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

    vault.lock();
    assert.equal(await has("stored"), true);
    assert.equal(await has("Stored"), false);
    for (const operation of [
        () => importFile("late", opaqueFile, pemOptions), () => getInfo("stored"), list,
        () => update("stored", {}), () => rename("stored", "stored"), () => remove("missing"), () => exportFile("stored")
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
    const vault = new Vault({logger, bus:{emit(event, detail) {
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
    await api.import("Name", opaqueFile, pemOptions);
    await assert.rejects(api.rename("name", "Name"), /already exists/u);
    await api.rename("name", "name");
    await api.update("name", {});
    await api.remove("missing");

    // Metadata operations leave file ciphertext unopened, even if it is corrupt.
    const damaged = {...initialRecord, data:null};
    database.putRecord("certificates", damaged);
    assert.deepEqual(await api.getInfo("name"), winner.value);
    await Promise.all([api.update("name", {label:"A"}), api.update("name", {description:"B"})]);
    await api.rename("name", "target");
    const revised = await api.getInfo("target");
    assert.deepEqual(revised, {...winner.value, name:"target", label:"A", description:"B", revision:4, modifiedAt:revised.modifiedAt});
    const persisted = database.records("certificates").find(record => record.id === winner.value.id);
    assert.equal(persisted.data, null);
    assert.deepEqual(persisted.fileName, initialRecord.fileName);
    assert.equal((await api.list()).length, 2);
    await api.remove("target");
    assert.equal(await api.has("target"), false);
    assert.equal(await vault.secrets.get("name"), "secret");
    assert.equal(await vault.keys.has("name"), true);
    assert.equal((await vault.passkeys.list())[0].id, "name");
    assert.deepEqual(events, ["saved", "saved", "saved", "saved", "saved", "removed"].map(action => ({kind:"certificate", action})));
});

test("Certificate identity, metadata, ciphertext, size, and file fingerprint are authenticated", async () => {
    const database = createIndexedDB();
    installEnvironment(database);
    const vault = new Vault({logger});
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
        await assert.rejects(api.rename("stored", "changed"), /damaged/u);
        await assert.rejects(api.export("stored"), /damaged/u);
        assert.deepEqual(database.records("certificates"), [tampered]);
    }
    const ciphertext = original.data.ciphertext.slice(0);
    new Uint8Array(ciphertext)[0] ^= 1;
    database.putRecord("certificates", {...original, data:{...original.data, ciphertext}});
    await assert.rejects(api.export("stored"));
    database.putRecord("certificates", {...original, data:{...original.data, ciphertext:ciphertext.slice(1)}});
    await assert.rejects(api.export("stored"), /size/u);

    // Even valid ciphertext for different bytes cannot pass the original file fingerprint check.
    const dek = await unwrapTestDek(database, "synthetic master passphrase");
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const wrongBytes = new Uint8Array(opaqueFile.length);
    const encrypted = await crypto.subtle.encrypt(vaultCipher({iv}, certificatePurpose(original, "data")), dek, wrongBytes);
    database.putRecord("certificates", {...original, data:{iv, ciphertext:encrypted}});
    await assert.rejects(api.export("stored"), /file fingerprint/u);
});

test("Certificate write failures and aborted transactions preserve existing records", async () => {
    const clock = installClock(Date.parse("2026-01-01T00:00:00Z"));
    const database = createIndexedDB();
    installEnvironment(database);
    const events = [];
    const vault = new Vault({logger, bus:{emit(event, detail) {
        if (event === "vault:changed") events.push(detail);
    }}}, {maxRememberMinutes:60});
    await vault.initialize({password:"synthetic master passphrase"});
    const api = vault.certificates;
    database.onNextAdd("certificates", () => { throw new Error("Injected add failure."); });
    await assert.rejects(api.import("failed", opaqueFile, pemOptions), /Injected add failure/u);
    assert.deepEqual(database.records("certificates"), []);
    const original = await api.import("stored", opaqueFile, pemOptions);
    database.failNextPut("certificates");
    await assert.rejects(api.update("stored", {description:"failed"}), /Injected put failure/u);
    database.failNextPut("certificates");
    await assert.rejects(api.rename("stored", "failed"), /Injected put failure/u);
    assert.deepEqual(await api.getInfo("stored"), original);
    database.onNextAdd("certificates", () => vault.lock());
    await assert.rejects(api.import("aborted", opaqueFile, pemOptions), /aborted|locked/u);
    assert.equal(await api.has("aborted"), false);
    await vault.unlock({password:"synthetic master passphrase", rememberMinutes:15});
    database.onNextAdd("certificates", () => clock.advance(15 * 60_000, {runTimers:false}));
    await assert.rejects(api.import("expired-on-write", opaqueFile, pemOptions), /locked/u);
    assert.equal(await api.has("expired-on-write"), false);
    assert.deepEqual(events, [{kind:"certificate", action:"saved"}]);
});

for (const interruption of ["lock", "expiration"]) {
    test("Certificate import and export discard late data after " + interruption, async () => {
        const clock = installClock(Date.parse("2026-01-01T00:00:00Z"));
        const database = createIndexedDB();
        installEnvironment(database);
        const vault = createVault(vaultConfig(0, 60));
        const password = "synthetic master passphrase";
        await vault.initialize({password});
        const api = vault.certificates;
        await api.import("stored", opaqueFile, pemOptions);
        const interrupt = () => {
            if (interruption === "lock") vault.lock();
            else clock.advance(15 * 60_000, {runTimers:false});
        };
        await vault.unlock({password, rememberMinutes:15});
        const encrypting = Promise.withResolvers();
        const resumeEncryption = Promise.withResolvers();
        interceptCrypto({
            async encrypt(encrypt, algorithm, key, data) {
                if (new TextDecoder().decode(algorithm.additionalData).startsWith("xshell-vault:v2:certificate-data:")) {
                    encrypting.resolve(data);
                    await resumeEncryption.promise;
                }
                return encrypt(algorithm, key, data);
            }
        });
        const importing = api.import("late", opaqueFile, pemOptions);
        const ownedImportBytes = await encrypting.promise;
        interrupt();
        if (interruption === "lock") await vault.unlock({password, rememberMinutes:15});
        resumeEncryption.resolve();
        await assert.rejects(importing, /locked/u);
        assert.deepEqual(ownedImportBytes, new Uint8Array(opaqueFile.length));
        assert.deepEqual(opaqueFile, Uint8Array.of(0xff, 0x00, 0x42, 0x13));
        assert.equal(await api.has("late"), false);

        await vault.unlock({password, rememberMinutes:15});
        const decrypting = Promise.withResolvers();
        const resumeDecryption = Promise.withResolvers();
        interceptCrypto({
            async decrypt(decrypt, algorithm, ...args) {
                const plaintext = await decrypt(algorithm, ...args);
                if (new TextDecoder().decode(algorithm.additionalData).startsWith("xshell-vault:v2:certificate-data:")) {
                    decrypting.resolve(plaintext);
                    await resumeDecryption.promise;
                }
                return plaintext;
            }
        });
        const exporting = api.export("stored");
        const ownedExportBytes = await decrypting.promise;
        interrupt();
        if (interruption === "lock") await vault.unlock({password, rememberMinutes:15});
        resumeDecryption.resolve();
        await assert.rejects(exporting, /locked/u);
        assert.deepEqual(new Uint8Array(ownedExportBytes), new Uint8Array(opaqueFile.length));
        assert.equal(await api.has("stored"), true);
    });
}

test("initialization enforces the Unicode password policy before deriving a key", async () => {
    const database = createIndexedDB();
    installEnvironment(database);
    const vault = new Vault({logger});
    const validator = new JsonValidator();
    const schema = contract.types.credentials.schema;
    let derivations = 0;
    interceptCrypto({
        deriveKey(method, ...args) { derivations++; return method(...args); }
    });

    for (const password of ["short pass", "🔑".repeat(14)]) {
        assert.equal(validator.validate({password}, schema).valid, false);
        await assert.rejects(vault.initialize({password}), /at least 15 Unicode code points/u);
    }
    assert.equal(derivations, 0);
    assert.deepEqual(database.records("metadata"), []);

    const password = "  " + "🔑".repeat(14) + " cafe\u0301 " + "synthetic words ".repeat(20) + " ";
    assert.equal(validator.validate({password:"🔑".repeat(15)}, schema).valid, true);
    assert.equal(validator.validate({password}, schema).valid, true);
    await vault.initialize({password});
    vault.lock();
    await assert.rejects(vault.unlock({password:password.trim()}), /Invalid master password/u);
    await assert.rejects(vault.unlock({password:password.normalize()}), /Invalid master password/u);
    await vault.unlock({password});
    assert.equal(vault.status, "unlocked");
    assert.equal(validator.validate({password:"x"}, contract.types.unlockCredentials.schema).valid, true);
    assert.equal(validator.validate({password:"x", id:"test", label:"Test"}, contract.types.passkeyEnrollment.schema).valid, true);

    // Check an exact 15-code-point password through the Service too.
    installEnvironment(createIndexedDB());
    const minimum = new Vault({logger});
    await minimum.initialize({password:"🔑".repeat(15)});
    assert.equal(minimum.status, "unlocked");
});

test("Vault rejects every unsupported persisted KDF policy before Web Crypto derivation", async () => {
    const database = createIndexedDB();
    installEnvironment(database);
    const vault = new Vault({logger});
    const password = "synthetic master passphrase";
    await vault.initialize({password});
    vault.lock();
    const [valid] = database.records("metadata");
    let derivations = 0;
    interceptCrypto({
        deriveKey(method, ...args) { derivations++; return method(...args); }
    });

    for (const [algorithm, iterations] of [
        ["PBKDF2-SHA-256", 599_999], ["PBKDF2-SHA-256", 600_001], ["PBKDF2-SHA-256", Number.MAX_SAFE_INTEGER],
        ["PBKDF2-SHA-256", 600_000.1], ["PBKDF2-SHA-256", undefined], ["PBKDF2-SHA-512", 600_000]
    ]) {
        const metadata = copy(valid);
        Object.assign(metadata.password.kdf, {algorithm, iterations});
        if (iterations === undefined) delete metadata.password.kdf.iterations;
        database.putRecord("metadata", metadata);
        await assert.rejects(vault.unlock({password}), /metadata is damaged/u);
        assert.equal(vault.status, "locked");
    }
    assert.equal(derivations, 0);
    database.putRecord("metadata", valid);
    await vault.unlock({password});
    assert.equal(derivations, 1);
});

const sessionStorageKey = "xshell-vault:session:v1";
const minute = 60_000;

function installActivityDocument() {
    // Model the event listener boundary. Chromium separately supplies real trusted input.
    const listeners = new Map();
    const document = {
        addEventListener(type, handler) {
            assert.equal(listeners.has(type), false);
            listeners.set(type, handler);
        },
        removeEventListener(type, handler) {
            assert.equal(listeners.get(type), handler);
            listeners.delete(type);
        },
        interact(type, isTrusted) { listeners.get(type)?.({isTrusted}); }
    };
    setGlobal("document", document);
    setGlobal("PointerEvent", class PointerEvent {});
    return {document, listeners};
}

test("memory-only inactivity uses only trusted input, locks automatically, and can be disabled", async () => {
    const clock = installClock(Date.parse("2026-01-01T00:00:00Z"));
    const {document, listeners} = installActivityDocument();
    const {sessionStorage} = installEnvironment(createIndexedDB());
    const events = [];
    const vault = new Vault({logger, bus:{emit(type, detail) { events.push({type, detail}); }}}, {idleLockMinutes:2});
    const password = "synthetic master passphrase";
    await vault.initialize({password});
    await vault.secrets.set("token", "value");
    assert.deepEqual([...listeners.keys()], ["keydown", "pointerdown"]);
    assert.equal(clock.pendingTimers, 1);
    assert.equal(vault.sessionExpiresAt, null);
    assert.equal(sessionStorage.value(sessionStorageKey), null);

    clock.advance(minute);
    document.interact("pointerdown", true);
    clock.advance(minute);
    document.interact("keydown", false);
    document.interact("pointermove", true);
    assert.equal(await vault.secrets.get("token"), "value");
    clock.advance(minute);
    assert.equal(vault.status, "locked");
    assert.equal(listeners.size, 0);
    assert.equal(clock.pendingTimers, 0);
    assert.deepEqual(events.at(-1), {type:"vault:status-changed", detail:{status:"locked", sessionExpiresAt:null}});

    for (const idleLockMinutes of [-1, 1.5, 1441, null]) {
        assert.throws(() => new Vault({logger}, {idleLockMinutes}), /idleLockMinutes/u);
        assert.equal(new JsonValidator().validate({idleLockMinutes}, Vault.optionsSchema).valid, false);
    }
    const disabled = new Vault({logger}, {idleLockMinutes:0, maxRememberMinutes:60});
    await disabled.unlock({password});
    clock.advance(15 * minute);
    assert.equal(await disabled.secrets.get("token"), "value");
    assert.equal(listeners.size, 0);
    assert.equal(clock.pendingTimers, 0);
    await disabled.unlock({password, rememberMinutes:1});
    clock.advance(minute);
    assert.equal(disabled.status, "locked");
});

test("remembered inactivity survives reload, wins before absolute expiry, and cannot extend it", async () => {
    const clock = installClock(Date.parse("2026-01-01T00:00:00Z"));
    const database = createIndexedDB();
    const {sessionStorage} = installEnvironment(database);
    const firstDocument = installActivityDocument().document;
    const options = {maxRememberMinutes:60, idleLockMinutes:5};
    const password = "synthetic master passphrase";
    const first = new Vault({logger}, options);
    await first.initialize({password});
    await first.unlock({password, rememberMinutes:60});
    clock.advance(4 * minute);
    firstDocument.interact("keydown", true);
    const absolute = first.sessionExpiresAt;
    assert.equal(JSON.parse(sessionStorage.value(sessionStorageKey)).lastActivityAt, clock.now);
    clock.advance(minute);

    // Model the new document with the same tab storage after navigation.
    const reload = installActivityDocument();
    const restored = new Vault({logger}, options);
    assert.equal(await restored.ready(), "unlocked");
    assert.equal(restored.sessionExpiresAt, absolute);
    clock.advance(4 * minute);
    assert.equal(restored.status, "locked");
    assert.equal(reload.listeners.size, 0);
    assert.equal(sessionStorage.value(sessionStorageKey), null);
    assert.equal(await new Vault({logger}, options).ready(), "locked");
    assert.deepEqual(database.records("sessions"), []);

    const next = new Vault({logger}, options);
    await next.unlock({password, rememberMinutes:6});
    const expiration = next.sessionExpiresAt;
    clock.advance(4 * minute);
    reload.document.interact("keydown", true);
    assert.equal(next.sessionExpiresAt, expiration);
    clock.advance(2 * minute);
    assert.equal(next.status, "locked");
});

test("suspended timers cannot permit data disclosure or restore expired inactivity", async () => {
    const clock = installClock(Date.parse("2026-01-01T00:00:00Z"));
    const database = createIndexedDB();
    const {sessionStorage} = installEnvironment(database);
    const password = "synthetic master passphrase";
    const options = {idleLockMinutes:1, maxRememberMinutes:60};
    const vault = new Vault({logger}, options);
    await vault.initialize({password});
    await vault.secrets.set("token", "value");
    const started = Promise.withResolvers();
    const gate = Promise.withResolvers();
    interceptCrypto({
        async decrypt(method, params, ...args) {
            if (new TextDecoder().decode(params.additionalData).startsWith("xshell-vault:v2:secret:")) {
                started.resolve();
                await gate.promise;
            }
            return method(params, ...args);
        }
    });
    const read = vault.secrets.get("token");
    await started.promise;
    clock.advance(minute, {runTimers:false});
    gate.resolve();
    await assert.rejects(read, /locked during/u);
    assert.equal(vault.status, "locked");
    assert.equal(clock.pendingTimers, 0);

    await vault.unlock({password, rememberMinutes:60});
    clock.advance(minute, {runTimers:false});
    await assert.rejects(vault.keys.list(), /locked/u);
    await vault.unlock({password, rememberMinutes:60});
    clock.advance(minute, {runTimers:false});
    assert.equal(await new Vault({logger}, options).ready(), "locked");
    assert.equal(sessionStorage.value(sessionStorageKey), null);
});

test("remembered restoration rejects invalid activity metadata and rechecks deadlines after decryption", async () => {
    const clock = installClock(Date.parse("2026-01-01T00:00:00Z"));
    const database = createIndexedDB();
    const {sessionStorage} = installEnvironment(database);
    const password = "synthetic master passphrase";
    const options = {idleLockMinutes:1, maxRememberMinutes:60};
    const vault = new Vault({logger}, options);
    await vault.initialize({password});
    for (const value of [undefined, "invalid", clock.now + 1, clock.now - 1]) {
        await vault.unlock({password, rememberMinutes:60});
        const record = JSON.parse(sessionStorage.value(sessionStorageKey));
        record.lastActivityAt = value;
        sessionStorage.setItem(sessionStorageKey, JSON.stringify(record));
        assert.equal(await new Vault({logger}, options).ready(), "locked");
        assert.equal(sessionStorage.value(sessionStorageKey), null);
    }

    await vault.unlock({password, rememberMinutes:60});
    const started = Promise.withResolvers();
    const gate = Promise.withResolvers();
    interceptCrypto({
        async decrypt(method, ...args) {
            started.resolve();
            await gate.promise;
            return method(...args);
        }
    });
    const restoring = new Vault({logger}, options).ready();
    await started.promise;
    clock.advance(minute, {runTimers:false});
    gate.resolve();
    assert.equal(await restoring, "locked");
    assert.equal(sessionStorage.value(sessionStorageKey), null);
});

test("remembered activity fails closed when storage fails or belongs to a different session", async () => {
    const clock = installClock(Date.parse("2026-01-01T00:00:00Z"));
    const database = createIndexedDB();
    const {sessionStorage} = installEnvironment(database);
    const {document, listeners} = installActivityDocument();
    const warnings = [];
    const diagnostics = {warn(message) { warnings.push(message); throw new Error("Logger unavailable"); }};
    const password = "synthetic master passphrase";
    const vault = new Vault({logger:diagnostics}, {maxRememberMinutes:60});
    await vault.initialize({password});
    await vault.unlock({password, rememberMinutes:60});
    clock.advance(minute);
    sessionStorage.failSet = true;
    document.interact("pointerdown", true);
    assert.equal(vault.status, "locked");
    assert.equal(listeners.size, 0);
    assert.equal(sessionStorage.value(sessionStorageKey), null);
    sessionStorage.failSet = false;

    await vault.unlock({password, rememberMinutes:60});
    const other = JSON.stringify({...JSON.parse(sessionStorage.value(sessionStorageKey)), sessionId:base64url(crypto.getRandomValues(new Uint8Array(16)))});
    sessionStorage.setItem(sessionStorageKey, other);
    clock.advance(minute);
    document.interact("keydown", true);
    assert.equal(vault.status, "locked");
    assert.equal(sessionStorage.value(sessionStorageKey), other);
    assert.deepEqual(warnings, Array(2).fill("Vault: remembered session activity persistence failed"));
});

test("inactivity after passkey unlock aborts tracked writes and revokes remembered access", async () => {
    const clock = installClock(Date.parse("2026-01-01T00:00:00Z"));
    const database = createIndexedDB();
    const {sessionStorage} = installEnvironment(database);
    const {listeners} = installActivityDocument();
    const password = "synthetic master passphrase";
    const vault = new Vault({logger}, {idleLockMinutes:1, maxRememberMinutes:60});
    await vault.initialize({password});
    await vault.passkeys.add({id:"test", label:"Test", password});
    vault.lock();
    await vault.unlockWithPasskey({id:"test", rememberMinutes:60});
    assert.equal(listeners.size, 2);

    database.onNextAdd("secrets", () => clock.advance(minute));
    await assert.rejects(vault.secrets.set("token", "value"), /aborted|locked/u);
    assert.equal(vault.status, "locked");
    assert.equal(listeners.size, 0);
    assert.equal(clock.pendingTimers, 0);
    assert.equal(sessionStorage.value(sessionStorageKey), null);
    assert.deepEqual(database.records("secrets"), []);
    assert.deepEqual(database.records("sessions"), []);
});

test("startup prunes malformed and expired session keys while preserving other tabs", async () => {
    const clock = installClock(Date.parse("2026-01-01T00:00:00Z"));
    const database = createIndexedDB();
    const firstTab = installEnvironment(database).sessionStorage;
    const password = "synthetic master passphrase";
    const options = {maxRememberMinutes:60, idleLockMinutes:0};
    const first = new Vault({logger}, options);
    await first.initialize({password});
    await first.unlock({password, rememberMinutes:60});
    const [valid] = database.records("sessions");
    const id = () => base64url(crypto.getRandomValues(new Uint8Array(16)));
    const wrongSize = await crypto.subtle.generateKey({name:"AES-GCM", length:128}, false, ["encrypt", "decrypt"]);
    const extractable = await crypto.subtle.generateKey({name:"AES-GCM", length:256}, true, ["encrypt", "decrypt"]);
    const wrongUsage = await crypto.subtle.generateKey({name:"AES-GCM", length:256}, false, ["decrypt"]);
    const wrongAlgorithm = await crypto.subtle.generateKey({name:"AES-CBC", length:256}, false, ["encrypt", "decrypt"]);
    clock.advance(minute, {runTimers:false});
    for (const fields of [
        {expiresAt:new Date(clock.now).toISOString()}, {id:"malformed"}, {vaultId:"other"}, {createdAt:"bad"},
        {expiresAt:valid.createdAt}, {key:wrongSize}, {key:extractable}, {key:wrongUsage}, {key:wrongAlgorithm},
        {key:{type:"secret", algorithm:{name:"AES-GCM", length:256}, extractable:false, usages:["encrypt", "decrypt"]}}
    ]) {
        database.putRecord("sessions", {...valid, id:id(), ...fields});
    }

    // Startup and lock in a tab with independent sessionStorage leave the first tab's key intact.
    setGlobal("sessionStorage", createSessionStorage());
    const second = new Vault({logger}, options);
    assert.equal(await second.ready(), "locked");
    second.lock();
    assert.deepEqual(database.records("sessions").map(record => record.id), [valid.id]);
    setGlobal("sessionStorage", firstTab);
    assert.equal(await new Vault({logger}, options).ready(), "unlocked");

    // A valid key with different timestamps cannot replace the authenticated tab lifetime.
    database.putRecord("sessions", {...valid, expiresAt:new Date(Date.parse(valid.expiresAt) - minute).toISOString()});
    assert.equal(await new Vault({logger}, options).ready(), "locked");
    assert.equal(firstTab.value(sessionStorageKey), null);

    // Matching copies of modified lifetime fields still fail wrapping authentication.
    await first.unlock({password, rememberMinutes:60});
    const metadata = JSON.parse(firstTab.value(sessionStorageKey));
    metadata.expiresAt = new Date(Date.parse(metadata.expiresAt) - minute).toISOString();
    firstTab.setItem(sessionStorageKey, JSON.stringify(metadata));
    const [modified] = database.records("sessions");
    database.putRecord("sessions", {...modified, expiresAt:metadata.expiresAt});
    assert.equal(await new Vault({logger}, options).ready(), "locked");

    // Startup without vault metadata removes orphan wrapping records only.
    database.putRecord("sessions", valid);
    database.deleteRecord("metadata", "vault");
    assert.equal(await new Vault({logger}, options).ready(), "uninitialized");
    assert.deepEqual(database.records("sessions"), []);
    assert.equal(Object.keys(database.schema()).length, 6);
});

test("session cleanup and revocation failures report only sanitized diagnostics", async () => {
    const database = createIndexedDB();
    const {sessionStorage} = installEnvironment(database);
    const warnings = [];
    const diagnostics = {warn(message) { warnings.push(message); throw new Error("Logger unavailable"); }};
    const password = "synthetic master passphrase";
    const options = {maxRememberMinutes:60};
    const vault = new Vault({logger:diagnostics}, options);
    await vault.initialize({password});
    await vault.unlock({password, rememberMinutes:60});
    const [valid] = database.records("sessions");

    database.putRecord("sessions", {...valid, id:"invalid"});
    database.failNextDelete("sessions");
    assert.equal(await new Vault({logger:diagnostics}, options).ready(), "unlocked");
    assert.equal(database.records("sessions").length, 2);
    assert.deepEqual(warnings, ["Vault: remembered session cleanup failed"]);

    database.failNextDelete("sessions");
    vault.lock();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(vault.status, "locked");
    assert.equal(sessionStorage.value(sessionStorageKey), null);
    assert.equal(database.records("sessions").some(record => record.id === valid.id), true);
    assert.deepEqual(warnings, ["Vault: remembered session cleanup failed", "Vault: remembered session key deletion failed"]);
});

test("Secrets, Keys, and Certificates authenticate exact names for every protected operation", async () => {
    const database = createIndexedDB();
    installEnvironment(database);
    const vault = new Vault({logger});
    const password = "synthetic master passphrase";
    await vault.initialize({password});
    const oldName = "  \\ 🔐 Original 🗝️ ";
    const newName = "\uFEFF renamed\ud800 ";
    const collections = [
        {store:"secrets", add:name => vault.secrets.set(name, "value"), change:name => vault.secrets.set(name, "new value"), read:name => vault.secrets.get(name)},
        {store:"keys", add:name => vault.keys.create(name), change:name => vault.keys.update(name, {label:"new"}), read:name => vault.keys.getInfo(name)},
        {store:"certificates", add:name => vault.certificates.import(name, Uint8Array.of(1, 2, 3), {type:"public", format:"der", fileName:"test.der"}),
            change:name => vault.certificates.update(name, {label:"new"}), read:name => vault.certificates.export(name)}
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
        const renamed = oldName.toUpperCase();
        database.putRecord(store, {...original, name:renamed});
        assert.equal(await api.has(renamed), true);
        for (const operation of [
            () => read(renamed), () => api.getInfo(renamed), () => api.list(), () => change(renamed),
            () => api.rename(renamed, renamed), () => api.rename(renamed, newName), () => api.remove(renamed)
        ]) await assert.rejects(operation, /authenticated name/u);
        assert.equal(database.records(store).find(record => record.id === original.id).name, renamed);

        for (const authenticatedName of [undefined, {iv:new Uint8Array(12), ciphertext:"invalid"},
            other.authenticatedName, records[(index + 1) % records.length].authenticatedName]) {
            database.putRecord(store, {...original, authenticatedName});
            await assert.rejects(api.getInfo(oldName), /authenticated name/u);
            await assert.rejects(change(oldName), /authenticated name/u);
        }
        database.putRecord(store, original);

        await assert.rejects(api.rename(oldName, "duplicate"), /already exists/u);
        assert.deepEqual(database.records(store).find(record => record.id === original.id), original);
        await api.rename(oldName, newName);
        const current = database.records(store).find(record => record.id === original.id);
        assert.equal((await api.getInfo(newName)).id, original.id);
        assert.equal(await api.has(oldName), false);
        assert.notDeepEqual(current.authenticatedName.iv, original.authenticatedName.iv);
        assert.deepEqual(current, {...original, name:newName, revision:original.revision + 1,
            modifiedAt:current.modifiedAt, authenticatedName:current.authenticatedName});
    }

    vault.lock();
    for (const {store} of collections) assert.equal(await vault[store].has(newName), true);
    await vault.unlock({password});
    const purposes = [];
    interceptCrypto({
        decrypt(method, params, ...args) {
            purposes.push(new TextDecoder().decode(params.additionalData));
            return method(params, ...args);
        }
    });
    for (const {store} of collections) await vault[store].remove(newName);
    assert.deepEqual(purposes.map(purpose => purpose.split(":")[2]), ["secret-name", "key-name", "certificate-name"]);
});

test("named mutations reject stale authenticated-name ciphertext and replacement identities", async () => {
    const database = createIndexedDB();
    installEnvironment(database);
    const vault = new Vault({logger});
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
        await add("replacement");
        const original = database.records(store).find(record => record.name === "selected");
        const replacement = database.records(store).find(record => record.name === "replacement");
        let suspend;
        setGlobal("crypto", native);
        interceptCrypto({
            async decrypt(method, params, ...args) {
                const pending = suspend;
                if (pending && new TextDecoder().decode(params.additionalData).includes("-name:")) {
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

        // Renaming away and back retains UUID and name but changes the authentication ciphertext.
        const updating = await pause(update);
        await api.rename("selected", "away");
        await api.rename("away", "selected");
        updating.finish();
        await assert.rejects(updating.result, /changed during/u);
        assert.equal((await api.getInfo("selected")).revision, original.revision + 2);

        // A replacement under the old index must never be the target of an in-flight deletion.
        const removing = await pause(() => api.remove("selected"));
        await api.remove("selected");
        await api.rename("replacement", "selected");
        removing.finish();
        await assert.rejects(removing.result, /changed during/u);
        assert.equal((await api.getInfo("selected")).id, replacement.id);
        setGlobal("crypto", native);
    }
});
