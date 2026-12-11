// IndexedDB storage and version transitions for the Vault.

import {isSlug} from "../../utils/slugs.js";
import {CONNECTION_STORE, LEGACY_CLEANUP_ID, META_STORE, NAMED_STORES, NAME_INDEX, STORES, VAULT_ID, legacyVaultStores, vaultSchema} from "./storage-schema.js";
import {storageError} from "./protocol.js";
export {META_STORE, SECRET_STORE, KEY_STORE, CERTIFICATE_STORE, PASSKEY_STORE, CONNECTION_STORE, NAME_INDEX, REALM_INDEX, OWNER_INDEX} from "./storage-schema.js";

function abort(transaction) {
    try { transaction?.abort(); } catch { /* The transaction may already be inactive. */ }
}

function checkLayout(database, transaction, layouts) {
    // Match the exact stores and index constraints before allowing writes.
    if (database.objectStoreNames.length !== layouts.length) throw new Error("Unexpected Vault stores.");
    for (const {name, keyPath, autoIncrement, indexes} of layouts) {
        const store = transaction.objectStore(name);
        if (store.keyPath !== keyPath || store.autoIncrement !== autoIncrement || store.indexNames.length !== indexes.length) {
            throw new Error("Unexpected Vault store layout.");
        }
        for (const expected of indexes) {
            const index = store.index(expected.name);
            if (JSON.stringify(index.keyPath) !== JSON.stringify(expected.keyPath) ||
                index.unique !== expected.unique || index.multiEntry !== expected.multiEntry) throw new Error("Unexpected Vault index layout.");
        }
    }
}

// class
export default class VaultStorage {
    // fields
    #name;
    #database;
    #protected = new Set();

    // ctor
    constructor(name) {
        this.#name = name;
    }

    // methods
    open(onVersionChange) {
        // Create the stores on first use and preserve incompatible existing databases.
        return new Promise((resolve, reject) => {
            let request;
            try { request = globalThis.indexedDB.open(this.#name, vaultSchema.version); }
            catch {
                reject(storageError("vault-storage-unavailable"));
                return;
            }
            let blocked = false;
            let incompatible = false;
            request.onupgradeneeded = event => {
                // A blocked request can still run later, after its worker startup attempt has failed.
                if (blocked) return abort(request.transaction);
                try {
                    const {result:database, transaction} = request;
                    if (event.oldVersion === 4) {
                        // Fence v4 workers before recording the cleanup for the first authenticated session.
                        checkLayout(database, transaction, legacyVaultStores);
                        for (const {name, indexes} of vaultSchema.stores.filter(layout => NAMED_STORES.includes(layout.name))) {
                            const store = transaction.objectStore(name);
                            store.deleteIndex("ownerScope");
                            store.deleteIndex(NAME_INDEX);
                            for (const index of indexes) store.createIndex(index.name, index.keyPath, index);
                        }
                        const metadata = transaction.objectStore(META_STORE);
                        const auth = metadata.getKey(VAULT_ID);
                        auth.onsuccess = () => {
                            if (auth.result !== undefined) metadata.add({id:LEGACY_CLEANUP_ID});
                        };
                    } else if (event.oldVersion === 0) {
                        for (const layout of vaultSchema.stores) {
                            const store = database.createObjectStore(layout.name, layout);
                            for (const index of layout.indexes) store.createIndex(index.name, index.keyPath, index);
                        }
                    } else throw new Error("Unsupported prior Vault storage version.");
                } catch {
                    incompatible = true;
                    abort(request.transaction);
                }
            };
            request.onerror = () => reject(incompatible || request.error?.name === "VersionError"
                ? storageError("vault-schema-incompatible", "Vault database uses an incompatible storage version.")
                : storageError("vault-storage-unavailable"));
            request.onblocked = () => {
                blocked = true;
                reject(storageError("vault-storage-blocked"));
            };
            request.onsuccess = () => {
                const database = request.result;
                if (blocked) return database.close();
                // Verify the exact store and index constraints before allowing any operation.
                let transaction;
                try {
                    transaction = database.transaction(STORES, "readonly");
                    checkLayout(database, transaction, vaultSchema.stores);
                } catch {
                    database.close();
                    reject(storageError("vault-schema-incompatible", "Vault database has an incompatible store or index layout."));
                    return;
                }
                // Scan index keys without reading encrypted payloads. Legacy names remain on disk.
                let incompatibleName = false;
                transaction.onabort = () => {
                    database.close();
                    reject(storageError(incompatibleName ? "vault-resource-name-incompatible" : "vault-storage-unavailable"));
                };
                for (const name of [...NAMED_STORES, CONNECTION_STORE]) {
                    const cursor = transaction.objectStore(name).index(NAME_INDEX).openKeyCursor();
                    cursor.onsuccess = () => {
                        const entry = cursor.result;
                        if (!entry) return;
                        if (isSlug(entry.key[1])) entry.continue();
                        else {
                            incompatibleName = true;
                            abort(transaction);
                        }
                    };
                }
                transaction.oncomplete = () => {
                    this.#database = database;
                    resolve();
                };
                database.onversionchange = () => {
                    try { onVersionChange(); }
                    finally { database.close(); }
                };
            };
        });
    }

    close() {
        this.#database?.close();
        this.#database = undefined;
    }

    read(name, read, checkCurrent, signal) {
        return this.#run(name, read, null, checkCurrent, signal);
    }

    write(name, read, write, checkCurrent, signal) {
        return this.#run(name, read, write, checkCurrent, signal);
    }

    abortProtected() {
        // Abort every protected transaction that is still active when the core locks.
        for (const transaction of this.#protected) abort(transaction);
        this.#protected.clear();
    }

    // methods private
    #run(name, read, write, checkCurrent, signal) {
        // Queue a single request or an atomic read/modify/write and settle at transaction completion.
        return new Promise((resolve, reject) => {
            let transaction, result, failure;
            const fail = error => {
                failure = error;
                abort(transaction);
            };
            const cancel = () => fail(signal.reason);
            const cleanup = () => {
                signal?.removeEventListener("abort", cancel);
                this.#protected.delete(transaction);
            };
            try {
                // Global locking can abort all protected transactions. A request signal aborts only its own transaction.
                signal?.throwIfAborted();
                checkCurrent?.();
                transaction = this.#database.transaction(name, write ? "readwrite" : "readonly");
                if (checkCurrent) this.#protected.add(transaction);
                signal?.addEventListener("abort", cancel, {once:true});
                // Completion confirms a commit even if a late abort attempt could no longer stop it.
                transaction.oncomplete = () => { cleanup(); resolve(result); };
                transaction.onabort = () => { cleanup(); reject(failure || transaction.error || new Error("IndexedDB transaction aborted.")); };
                transaction.onerror = () => {};
                // Read coordinated snapshots and queue dependent writes in the same active transaction.
                const store = transaction.objectStore(Array.isArray(name) ? name[0] : name);
                const observe = (request, onSuccess, onError = fail) => {
                    request.onsuccess = () => {
                        if (checkCurrent && !this.#protected.has(transaction)) return;
                        try { onSuccess(request.result); }
                        catch (error) { fail(error); }
                    };
                    request.onerror = () => onError(request.error);
                };
                const collect = (requests, accept, onError) => {
                    if (!Array.isArray(requests)) return observe(requests, accept, onError);
                    const values = [];
                    let remaining = requests.length;
                    if (!remaining) return accept(values);
                    requests.forEach((request, index) => observe(request, value => {
                        values[index] = value;
                        if (--remaining === 0) accept(values);
                    }, onError));
                };
                const commit = current => {
                    checkCurrent();
                    const requests = write(store, current, transaction);
                    // Recheck the session and cancellation while the successful write request is still abortable.
                    for (const request of [].concat(requests ?? [])) observe(request, checkCurrent);
                };
                if (!read) return commit();
                const accept = value => {
                    checkCurrent?.();
                    if (write) commit(value);
                    else result = value;
                };
                collect(read(store, transaction), accept);
            } catch (error) {
                // Once admitted, keep the caller's lifecycle lock until the transaction settles.
                if (transaction) fail(error);
                else reject(error);
            }
        });
    }
}
