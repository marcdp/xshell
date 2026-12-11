function copy(value) { return structuredClone(value); }

export async function rewrapTestPassword(metadata, password, iterations) {
    // Build a compatible fixture independently of Vault's KDF policy; this also runs in browser tests.
    const {kdf, wrappedDek} = metadata.password;
    const encoder = new TextEncoder();
    const encoded = encoder.encode(password);
    let material;
    try { material = await crypto.subtle.importKey("raw", encoded, "PBKDF2", false, ["deriveKey"]); }
    finally { encoded.fill(0); }
    const derive = ({iterations, salt}, usage) => crypto.subtle.deriveKey({name:"PBKDF2", hash:"SHA-256", salt, iterations},
        material, {name:"AES-GCM", length:256}, false, [usage]);
    const cipher = iv => ({name:"AES-GCM", iv, additionalData:encoder.encode("xshell-vault:v2:wrapped-dek:password:" + metadata.vaultId)});
    const raw = new Uint8Array(await crypto.subtle.decrypt(cipher(wrappedDek.iv), await derive(kdf, "decrypt"), wrappedDek.ciphertext));
    try {
        const replacement = {...kdf, iterations, salt:crypto.getRandomValues(new Uint8Array(16))};
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const ciphertext = await crypto.subtle.encrypt(cipher(iv), await derive(replacement, "encrypt"), raw);
        return {...metadata, password:{kdf:replacement, wrappedDek:{iv, ciphertext}}};
    } finally { raw.fill(0); }
}

function indexValue(record, keyPath) {
    return Array.isArray(keyPath) ? keyPath.map(field => record[field]) : record[keyPath];
}

function sameKey(left, right) {
    return Array.isArray(left) ? Array.isArray(right) && left.length === right.length && left.every((value, i) => value === right[i]) : left === right;
}

export function createIndexedDB(seed = {}) {
    const stores = new Map();
    const opens = [];
    const puts = new Map();
    let version = seed.version || 0;
    let readObserver, beforeAbort;
    let writeActive = false;
    const writeQueue = [];
    for (const [name, definition] of Object.entries(seed.stores || {})) {
        stores.set(name, {
            keyPath: definition.keyPath || "id",
            records: new Map((definition.records || []).map(record => [record[definition.keyPath || "id"], copy(record)])),
            indexes: new Map((definition.indexes || []).map(index => [index.name, { keyPath:index.keyPath, unique:index.unique === true, ...(index.multiEntry && {multiEntry:true}) }])),
            failNextPut: false,
            failNextDelete: false,
            nextAdd: null, beforeCommit: null, nextCommit: null
        });
    }

    function schemaStore(definition) {
        return {
            keyPath:definition.keyPath,
            autoIncrement:false,
            indexNames: [...definition.indexes.keys()],
            deleteIndex(name) { definition.indexes.delete(name); },
            createIndex(name, keyPath, options = {}) {
                if (options.unique) {
                    const values = new Set();
                    for (const record of definition.records.values()) {
                        const value = indexValue(record, keyPath);
                        if (value === undefined || (Array.isArray(value) && value.some(item => item == null))) continue;
                        const key = JSON.stringify(value);
                        if (values.has(key)) throw new DOMException("Index value already exists.", "ConstraintError");
                        values.add(key);
                    }
                }
                definition.indexes.set(name, {keyPath, unique:options.unique === true, ...(options.multiEntry && {multiEntry:true})});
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
        const written = new Set();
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
            finishUpgrade() {
                queueMicrotask(() => {
                    if (!finished && !aborted && pending === 0 && !completionQueued) {
                        finished = true;
                        transaction.oncomplete?.();
                    }
                });
            },
            abort() {
                if (finished || aborted) throw new Error("Transaction is inactive.");
                aborted = true;
                transaction.error ||= new Error("Transaction aborted.");
                if (before) for (const [definition, records] of before) definition.records = records;
                const finish = () => {
                    if (finished) return;
                    finished = true;
                    releaseWriteLock();
                    transaction.onabort?.();
                };
                const pause = beforeAbort;
                beforeAbort = undefined;
                queueMicrotask(() => pause ? pause(finish) : finish());
            },
            objectStore(storeName) {
                const definition = definitions.get(storeName);
                if (!definition) throw new DOMException("Store is outside the transaction.", "NotFoundError");
                const operation = (callback, read, request = {result:undefined, error:null, onsuccess:null, onerror:null}) => {
                    if (finished || aborted) throw new Error("Transaction is inactive.");
                    pending++;
                    const run = () => {
                        if (aborted) return;
                        try {
                            if (read) readObserver?.({scope:names, mode, store:storeName, ...read});
                            if (aborted) return;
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
                            const complete = () => {
                                if (finished || aborted || pending !== 0) return;
                                finished = true;
                                releaseWriteLock();
                                // Run test hooks after the write can no longer be aborted.
                                for (const definition of written) {
                                    const committed = definition.nextCommit;
                                    definition.nextCommit = null;
                                    committed?.();
                                }
                                transaction.oncomplete?.();
                            };
                            queueMicrotask(() => {
                                if (finished || aborted || pending !== 0) return;
                                // A write can be paused after request success while its transaction remains abortable.
                                const gated = [...written].find(definition => definition.beforeCommit);
                                if (!gated) return complete();
                                const pause = gated.beforeCommit;
                                gated.beforeCommit = null;
                                pause(complete);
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
                        const candidate = indexValue(value, index.keyPath);
                        if (!index.unique || candidate === undefined || (Array.isArray(candidate) && candidate.some(item => item == null))) continue;
                        if ([...definition.records].some(([existingKey, record]) => existingKey !== key && sameKey(indexValue(record, index.keyPath), candidate))) {
                            throw new DOMException("Index value already exists.", "ConstraintError");
                        }
                    }
                };
                return {
                    ...schemaStore(definition),
                    get(key) { return operation(() => copy(definition.records.get(key)), {method:"get", key}); },
                    getKey(key) { return operation(() => definition.records.has(key) ? key : undefined, {method:"getKey", key}); },
                    getAll() { return operation(() => [...definition.records.values()].map(copy), {method:"getAll"}); },
                    getAllKeys() { return operation(() => [...definition.records.keys()], {method:"getAllKeys"}); },
                    add(value) {
                        return operation(() => {
                            const key = keyFor(value);
                            if (definition.records.has(key)) throw new DOMException("Key already exists.", "ConstraintError");
                            checkUniqueIndexes(value, key);
                            definition.records.set(key, copy(value));
                            written.add(definition);
                            const nextAdd = definition.nextAdd;
                            definition.nextAdd = null;
                            nextAdd?.();
                            return key;
                        });
                    },
                    put(value) {
                        puts.set(definition, (puts.get(definition) ?? 0) + 1);
                        return operation(() => {
                            if (definition.failNextPut) {
                                definition.failNextPut = false;
                                throw new Error("Injected put failure.");
                            }
                            const key = keyFor(value);
                            checkUniqueIndexes(value, key);
                            definition.records.set(key, copy(value));
                            written.add(definition);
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
                            written.add(definition);
                        });
                    },
                    index(name) {
                        const index = definition.indexes.get(name);
                        if (!index) throw new DOMException("Index not found.", "NotFoundError");
                        return {
                            keyPath:index.keyPath, unique:index.unique, multiEntry:index.multiEntry === true,
                            openKeyCursor() {
                                // Continue using the same request, without copying stored values.
                                const keys = [...definition.records.values()].map(record => indexValue(record, index.keyPath))
                                    .filter(key => key !== undefined && !(Array.isArray(key) && key.some(item => item == null)));
                                const next = () => keys.length ? {key:keys.shift(), continue:() => operation(next, undefined, request)} : null;
                                const request = operation(next);
                                return request;
                            },
                            get(value) {
                                return operation(() => copy([...definition.records.values()].find(record => sameKey(indexValue(record, index.keyPath), value))),
                                    {method:"get", index:name, key:value});
                            },
                            getAll(value) {
                                return operation(() => [...definition.records.values()].filter(record => sameKey(indexValue(record, index.keyPath), value)).map(copy),
                                    {method:"getAll", index:name, key:value});
                            },
                            getKey(value) {
                                return operation(() => [...definition.records].find(([, record]) => sameKey(indexValue(record, index.keyPath), value))?.[0],
                                    {method:"getKey", index:name, key:value});
                            },
                            count(value) {
                                // Count matching index entries without cloning stored values.
                                return operation(() => {
                                    let count = 0;
                                    for (const record of definition.records.values()) {
                                        if (sameKey(indexValue(record, index.keyPath), value)) count++;
                                    }
                                    return count;
                                }, {method:"count", index:name, key:value});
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
                    get version() { return version; },
                    objectStoreNames: { length:stores.size, contains(name) { return stores.has(name); } },
                    createObjectStore(name, { keyPath }) {
                        if (!stores.has(name)) stores.set(name, { keyPath, records: new Map(), indexes: new Map(), failNextPut: false, failNextDelete: false, nextAdd:null, beforeCommit:null, nextCommit:null });
                        database.objectStoreNames.length = stores.size;
                        return schemaStore(stores.get(name));
                    },
                    transaction(name, mode) { return createTransaction(name, mode); },
                    close() {}
                };
                request.result = database;
                if (requestedVersion < version) {
                    request.error = new DOMException("Version too low.", "VersionError");
                    return request.onerror?.();
                }
                if (requestedVersion > version) {
                    const oldVersion = version;
                    version = requestedVersion;
                    const snapshot = new Map([...stores].map(([key, value]) => [key, {...value, records:new Map(value.records), indexes:new Map(value.indexes)}]));
                    const transaction = request.transaction = createTransaction([...stores.keys()], "versionchange");
                    transaction.oncomplete = () => { request.transaction = null; request.onsuccess?.(); };
                    transaction.onabort = () => {
                        version = oldVersion;
                        stores.clear();
                        for (const [key, value] of snapshot) stores.set(key, value);
                        request.transaction = null;
                        request.error = new DOMException("Upgrade aborted.", "AbortError");
                        request.onerror?.();
                    };
                    request.onupgradeneeded?.({oldVersion});
                    transaction.finishUpgrade();
                    return;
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
        putCount(name) {
            return puts.get(stores.get(name)) ?? 0;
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
        beforeNextCommit(name, callback) {
            stores.get(name).beforeCommit = callback;
        },
        onNextCommit(name, callback) {
            stores.get(name).nextCommit = callback;
        },
        observeReads(callback) { readObserver = callback; },
        beforeNextAbort(callback) { beforeAbort = callback; },
        hasIndex(name, index) {
            return stores.get(name)?.indexes.has(index) === true;
        }
    };
}


import {readFileSync} from "node:fs";
import {registerHooks} from "node:module";
import {VaultWorkerHost} from "../../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/vault/worker.js";

const origin = "https://vault.test";
const resources = new URL("../../../src/DProjects.XShell/Resources/DProjects.XShell/", import.meta.url);
const hooks = registerHooks({load(url, context, next) {
    // Load the unmodified Service module with a realistic same-origin, versioned asset URL.
    if (!url.startsWith(origin + "/_assets/xshell/generation/")) return next(url, context);
    const path = url.slice((origin + "/_assets/xshell/generation/").length);
    return {shortCircuit:true, format:"module", source:readFileSync(new URL("xshell/" + path, resources), "utf8")};
}, resolve(specifier, context, next) {
    if (specifier.startsWith(origin + "/")) return {url:specifier, shortCircuit:true};
    if (context.parentURL?.startsWith(origin + "/")) return {url:new URL(specifier, context.parentURL).href, shortCircuit:true};
    return next(specifier, context);
}});
export const {default: Vault, accessIdentityResource} = await import(origin + "/_assets/xshell/generation/services/vault/vault.js");
export const {default: Identities} = await import(origin + "/_assets/xshell/generation/services/identities/identities.js");
hooks.deregister();

export function withIdentityDatabase(vault, identities = createIndexedDB()) {
    // Keep independently versioned databases separate in tests using the Default Profile.
    return {identities, indexedDB:{open(name, ...args) {
        return (name === "xshell-identities" ? identities : vault).indexedDB.open(name, ...args);
    }}};
}

export function scopedConnections(vault, identityId) {
    // Reuse a single explicit fixture owner in the provider and transport scenarios.
    const options = fields => fields === undefined ? {identityId} : fields === null ? fields : Object.defineProperties({identityId}, Object.getOwnPropertyDescriptors(fields));
    const {connections} = vault;
    return {
        create:(name, fields) => connections.create(name, options(fields)),
        has:name => connections.has(name, {identityId}),
        getInfo:name => connections.getInfo(name, {identityId}),
        list:() => connections.list({identityId}),
        update:(name, fields, expected) => connections.update(name, fields, options(expected)),
        remove:(name, expected) => connections.remove(name, options(expected)),
        test:(fields, init) => connections.test(options(fields), init)
    };
}

export function controlledPorts(onMessage) {
    // Structured clone immediately and deliver messages in FIFO order, as native MessagePorts do.
    const make = () => Object.assign(new EventTarget(), {onmessage:null, onmessageerror:null, closed:false, start() {}});
    const left = make(), right = make();
    for (const [source, target] of [[left, right], [right, left]]) {
        source.postMessage = (data, transfers) => {
            if (source.closed) return;
            const cloned = structuredClone(data, {transfer:transfers || []});
            queueMicrotask(() => {
                if (target.closed) return;
                onMessage?.(source, cloned);
                target.onmessage?.({data:cloned});
            });
        };
        source.close = () => {
            if (source.closed) return;
            source.closed = true;
            queueMicrotask(() => { if (!target.closed) target.dispatchEvent(new Event("close")); });
        };
    }
    return {left, right};
}

export function createWorkerEnvironment(setGlobal, onMessage) {
    // Use the real host, session, storage and crypto with controllable transport.
    const hosts = new Map(), connections = [];
    setGlobal("location", {origin});
    setGlobal("SharedWorker", class SharedWorker extends EventTarget {
        constructor(url, options) {
            super();
            let host = hosts.get(options.name);
            if (!host) {
                host = new VaultWorkerHost(url.href, options.name, (_, start) => start());
                hosts.set(options.name, host);
            }
            const {left, right} = controlledPorts(onMessage);
            connections.push({left, right, worker:this, url, options});
            this.port = left;
            host.connect(right);
        }
    });
    return {connections, close() { for (const {left, right} of connections) { left.close(); right.close(); } }};
}
