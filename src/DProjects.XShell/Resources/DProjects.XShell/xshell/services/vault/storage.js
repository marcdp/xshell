// IndexedDB storage for the fresh Vault layout.

import {CONNECTION_STORE, IDENTITY_STORE, OWNER_INDEX, STORES, vaultSchema} from "./storage-schema.js";
export {META_STORE, SECRET_STORE, KEY_STORE, CERTIFICATE_STORE, PASSKEY_STORE, IDENTITY_STORE, CONNECTION_STORE, NAME_INDEX, REALM_INDEX, OWNER_INDEX} from "./storage-schema.js";

// class
class ConnectionCountError extends Error {}

function abort(transaction) {
    try { transaction?.abort(); } catch { /* The transaction may already be inactive. */ }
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
            if (!globalThis.indexedDB) {
                reject(new Error("Vault requires IndexedDB and Web Crypto."));
                return;
            }
            const request = indexedDB.open(this.#name, vaultSchema.version);
            let blocked = false;
            let incompatible = false;
            request.onupgradeneeded = event => {
                // A blocked request can still run later, after its worker startup attempt has failed.
                if (blocked) return abort(request.transaction);
                if (event.oldVersion !== 0) {
                    incompatible = true;
                    return abort(request.transaction);
                }
                for (const layout of vaultSchema.stores) {
                    const store = request.result.createObjectStore(layout.name, layout);
                    for (const index of layout.indexes) store.createIndex(index.name, index.keyPath, index);
                }
            };
            request.onerror = () => reject(incompatible || request.error?.name === "VersionError"
                ? new Error("Vault database uses an incompatible storage version.") : request.error || new Error("Vault database could not be opened."));
            request.onblocked = () => {
                blocked = true;
                reject(new Error("Opening the Vault database is blocked by another tab."));
            };
            request.onsuccess = () => {
                const database = request.result;
                if (blocked) return database.close();
                // Verify the exact store and index constraints before allowing any operation.
                try {
                    if (database.objectStoreNames.length !== STORES.length) throw new Error();
                    const transaction = database.transaction(STORES, "readonly");
                    for (const layout of vaultSchema.stores) {
                        const store = transaction.objectStore(layout.name);
                        if (store.keyPath !== layout.keyPath || store.autoIncrement !== layout.autoIncrement ||
                            store.indexNames.length !== layout.indexes.length) throw new Error();
                        for (const expected of layout.indexes) {
                            const index = store.index(expected.name);
                            if (JSON.stringify(index.keyPath) !== JSON.stringify(expected.keyPath) ||
                                index.unique !== expected.unique || index.multiEntry !== expected.multiEntry) throw new Error();
                        }
                    }
                } catch {
                    database.close();
                    reject(new Error("Vault database has an incompatible store or index layout."));
                    return;
                }
                this.#database = database;
                database.onversionchange = () => {
                    try { onVersionChange(); }
                    finally { database.close(); }
                };
                resolve();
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

    async readIdentityMetadata(id, checkCurrent, signal) {
        // Count only the owners in this snapshot without reading Connection records.
        const read = store => id === undefined ? store.getAll() : store.get(id);
        const asList = result => id === undefined ? result : result ? [result] : [];
        const readCounts = (result, transaction) => {
            const records = asList(result);
            if (!records.length) return [];
            const index = transaction.objectStore(CONNECTION_STORE).index(OWNER_INDEX);
            return records.map(record => index.count(record.id));
        };
        try {
            const [result, counts] = await this.#run([IDENTITY_STORE, CONNECTION_STORE], read, null, checkCurrent, signal, readCounts);
            return asList(result).map((record, i) => [record, counts[i]]);
        } catch (error) {
            // Retry only when the count failed, under the original request and session.
            if (!(error instanceof ConnectionCountError)) throw error;
            signal?.throwIfAborted();
            checkCurrent();
            const result = await this.read(IDENTITY_STORE, read, checkCurrent, signal);
            return asList(result).map(record => [record, null]);
        }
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
    #run(name, read, write, checkCurrent, signal, readCounts) {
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
                    else if (!readCounts) result = value;
                    else {
                        // Queue the dependent index requests while the readonly transaction is active.
                        const countFailed = cause => fail(new ConnectionCountError("Connection count is unavailable.", {cause}));
                        let counts;
                        try { counts = readCounts(value, transaction); }
                        catch (error) { return countFailed(error); }
                        collect(counts, values => {
                            checkCurrent();
                            result = [value, values];
                        }, countFailed);
                    }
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
