// IndexedDB storage for the fresh Vault layout.

const DB_VERSION = 1;
export const META_STORE = "metadata";
export const SECRET_STORE = "secrets";
export const KEY_STORE = "keys";
export const CERTIFICATE_STORE = "certificates";
export const PASSKEY_STORE = "passkeys";
export const CONNECTION_STORE = "connections";
export const NAME_INDEX = "name";
export const REALM_INDEX = "realm";

const NAMED_STORES = [SECRET_STORE, KEY_STORE, CERTIFICATE_STORE, CONNECTION_STORE];
const STORES = [META_STORE, ...NAMED_STORES, PASSKEY_STORE];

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
        // Create the six stores on first use; never migrate or replace existing data.
        return new Promise((resolve, reject) => {
            if (!globalThis.indexedDB) {
                reject(new Error("Vault requires IndexedDB and Web Crypto."));
                return;
            }
            const request = indexedDB.open(this.#name, DB_VERSION);
            let blocked = false;
            request.onupgradeneeded = () => {
                // A blocked request can still run later, after its worker startup attempt has failed.
                if (blocked) return abort(request.transaction);
                for (const name of STORES) {
                    const store = request.result.createObjectStore(name, {keyPath:"id"});
                    if (NAMED_STORES.includes(name)) store.createIndex(NAME_INDEX, "name", {unique:true});
                    if (name === CONNECTION_STORE) store.createIndex(REALM_INDEX, "realm", {unique:true});
                }
            };
            request.onerror = () => reject(request.error?.name === "VersionError"
                ? new Error("Vault database uses an incompatible storage version.") : request.error || new Error("Vault database could not be opened."));
            request.onblocked = () => {
                blocked = true;
                reject(new Error("Opening the Vault database is blocked by another tab."));
            };
            request.onsuccess = () => {
                const database = request.result;
                if (blocked) return database.close();
                if (!STORES.every(name => database.objectStoreNames.contains(name))) {
                    database.close();
                    reject(new Error("Vault database is missing a required store."));
                    return;
                }
                // Do not admit a manually altered layout that cannot enforce atomic Connection uniqueness.
                try {
                    const connections = database.transaction(CONNECTION_STORE, "readonly").objectStore(CONNECTION_STORE);
                    if (connections.keyPath !== "id" || ![NAME_INDEX, REALM_INDEX].every(name => {
                        const index = connections.index(name);
                        return index.keyPath === name && index.unique && !index.multiEntry;
                    })) throw new Error();
                } catch {
                    database.close();
                    reject(new Error("Vault database has incompatible Connection indexes."));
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
                transaction.onerror = () => { cleanup(); reject(failure || transaction.error || new Error("IndexedDB transaction failed.")); };
                // A scoped write can serialize with another store while operating on the first store only.
                const store = transaction.objectStore(Array.isArray(name) ? name[0] : name);
                const observe = (request, onSuccess) => {
                    request.onsuccess = () => {
                        if (checkCurrent && !this.#protected.has(transaction)) return;
                        try { onSuccess(request.result); }
                        catch (error) { fail(error); }
                    };
                    request.onerror = () => fail(request.error);
                };
                const commit = current => {
                    checkCurrent();
                    const request = write(store, current);
                    // Recheck the session and cancellation while the successful write request is still abortable.
                    if (request) observe(request, checkCurrent);
                };
                if (read) observe(read(store), write ? commit : value => { checkCurrent?.(); result = value; });
                else commit();
            } catch (error) {
                cleanup();
                fail(error);
                reject(error);
            }
        });
    }
}
