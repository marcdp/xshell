import {accountsError, TIMEOUT} from "./protocol.js";

export const ACCOUNT_STORE = "accounts";
export const OWNER_INDEX = "accountId";
export const RESOURCE_STORES = Object.freeze(["secrets", "keys", "certificates", "connections"]);
const NAME_INDEX = "name";
const DATABASE_VERSION = 1;
const layout = {
    [ACCOUNT_STORE]: [[NAME_INDEX, "name", true]],
    metadata: [],
    secrets: [[OWNER_INDEX, OWNER_INDEX, false], [NAME_INDEX, [OWNER_INDEX, NAME_INDEX], true]],
    keys: [[OWNER_INDEX, OWNER_INDEX, false], [NAME_INDEX, [OWNER_INDEX, NAME_INDEX], true]],
    certificates: [[OWNER_INDEX, OWNER_INDEX, false], [NAME_INDEX, [OWNER_INDEX, NAME_INDEX], true]],
    connections: [[OWNER_INDEX, OWNER_INDEX, false], [NAME_INDEX, [OWNER_INDEX, NAME_INDEX], true], ["realm", [OWNER_INDEX, "realm"], true]],
    passkeys: []
};
const stores = Object.keys(layout);

function schemaError() {
    // Preserve databases using another version or an unexpected layout.
    return accountsError("accounts-schema-incompatible", "The Accounts database has an incompatible version or layout.");
}

function checkLayout(database, transaction) {
    // Verify every store and index constraint, including owner-scoped uniqueness.
    if (database.version !== DATABASE_VERSION || database.objectStoreNames.length !== stores.length ||
        stores.some(name => !database.objectStoreNames.contains(name))) throw schemaError();
    for (const [name, indexes] of Object.entries(layout)) {
        const store = transaction.objectStore(name);
        if (store.keyPath !== "id" || store.autoIncrement || store.indexNames.length !== indexes.length) throw schemaError();
        for (const [indexName, keyPath, unique] of indexes) {
            if (!store.indexNames.contains(indexName)) throw schemaError();
            const index = store.index(indexName);
            if (JSON.stringify(index.keyPath) !== JSON.stringify(keyPath) || index.unique !== unique || index.multiEntry) throw schemaError();
        }
    }
}

function openDatabase(name, create, signal) {
    // Abort the native first-open upgrade in readonly mode. This also serializes safely against concurrent writers.
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
        const unavailable = () => accountsError("accounts-storage-unavailable", "Unable to open the Accounts database.");
        let request;
        try { request = create ? indexedDB.open(name, DATABASE_VERSION) : indexedDB.open(name); }
        catch { reject(unavailable()); return; }
        let expired = false, missing = false, upgraded = false, failure;
        const cancel = error => {
            if (upgraded) {
                failure = error;
                try { request.transaction?.abort(); } catch { /* The upgrade may have committed. */ }
            } else {
                expired = true;
                settle(reject, error);
            }
        };
        const aborted = () => cancel(signal.reason);
        const timer = setTimeout(() => cancel(unavailable()), TIMEOUT);
        const settle = (complete, value) => {
            clearTimeout(timer);
            signal.removeEventListener("abort", aborted);
            complete(value);
        };
        signal.addEventListener("abort", aborted, {once:true});
        request.onblocked = () => cancel(accountsError("accounts-storage-blocked", "The Accounts database is blocked by another connection."));
        request.onupgradeneeded = ({oldVersion}) => {
            missing = !create && oldVersion === 0;
            if (expired || signal.aborted || missing || oldVersion !== 0) {
                if (oldVersion !== 0) failure = schemaError();
                request.transaction.abort();
                return;
            }
            upgraded = true;
            try {
                for (const [name, indexes] of Object.entries(layout)) {
                    const store = request.result.createObjectStore(name, {keyPath:"id"});
                    for (const [index, path, unique] of indexes) store.createIndex(index, path, {unique});
                }
            } catch (error) {
                failure = error;
                request.transaction.abort();
            }
        };
        request.onerror = () => {
            if (missing && request.error?.name === "AbortError") settle(resolve, undefined);
            else settle(reject, failure ?? (request.error?.name === "VersionError" ? schemaError() : unavailable()));
        };
        request.onsuccess = () => {
            const database = request.result;
            if (expired || signal.aborted) {
                database.close();
                settle(reject, signal.reason ?? unavailable());
            } else settle(resolve, database);
        };
    });
}

function transact(transaction, signal, operation) {
    // Dispatch dependent requests inside IndexedDB callbacks and wait for commit or confirmed rollback.
    return new Promise((resolve, reject) => {
        let result, failure;
        const abort = error => {
            failure ??= error;
            try { transaction.abort(); } catch { /* The transaction may have settled. */ }
        };
        const cancel = () => abort(signal.reason);
        transaction.oncomplete = () => { signal.removeEventListener("abort", cancel); resolve(result); };
        transaction.onabort = () => { signal.removeEventListener("abort", cancel); reject(failure ?? transaction.error); };
        signal.addEventListener("abort", cancel, {once:true});
        const observe = (request, accept, mapError) => {
            request.onsuccess = () => {
                try { signal.throwIfAborted(); accept?.(request.result); }
                catch (error) { abort(error); }
            };
            if (mapError) request.onerror = () => { failure ??= mapError(request.error); };
        };
        try {
            signal.throwIfAborted();
            operation(transaction, observe, value => { result = value; });
        } catch (error) { abort(error); }
    });
}

// class
export default class AccountsStorage {
    // fields
    #name;
    #generation;
    #database;
    #opening;

    // ctor
    constructor(name, generation) {
        this.#name = name;
        this.#generation = generation;
        generation.signal.addEventListener("abort", () => this.#database?.close(), {once:true});
    }

    // methods
    async read(operation, signal) {
        // Readonly consumers never initialize storage and do not cache absence.
        return this.inspect(ACCOUNT_STORE, operation, signal);
    }

    inspect(storeNames, operation, signal) {
        // Read a transaction snapshot of the requested stores without creating storage.
        return this.#generation.useStorage(async admitted => {
            const database = await this.#open(false);
            admitted.throwIfAborted();
            if (database) return transact(database.transaction(storeNames), admitted, operation);
        }, signal);
    }

    write(storeNames, operation, signal) {
        // Only the admitted SharedWorker calls the write path.
        return this.#generation.useStorage(async admitted => {
            const database = await this.#open(true);
            admitted.throwIfAborted();
            return transact(database.transaction(storeNames, "readwrite"), admitted, operation);
        }, signal);
    }

    // methods private
    async #open(create) {
        // Keep the connection open so version changes retire the generation even between operations.
        if (this.#database) return this.#database;
        if (!this.#opening) this.#opening = this.#connect(create).finally(() => { this.#opening = undefined; });
        const database = await this.#opening;
        if (!database && create) return this.#open(true);
        return database;
    }

    async #connect(create) {
        // Attach invalidation before checking the layout and publishing the connection.
        const {signal, invalidate} = this.#generation;
        const database = await openDatabase(this.#name, create, signal);
        if (!database) return;
        try {
            signal.throwIfAborted();
            database.onversionchange = database.onclose = invalidate;
            if (stores.some(name => !database.objectStoreNames.contains(name))) throw schemaError();
            const check = database.transaction(stores);
            await transact(check, signal, transaction => checkLayout(database, transaction));
            signal.throwIfAborted();
            this.#database = database;
            return database;
        } catch (error) {
            database.close();
            throw error;
        }
    }
}

export async function clearVaultStorage(name, signal) {
    // The reset coordinator holds exclusive writer admission before opening this exceptional transaction.
    const database = await openDatabase(name, false, signal);
    if (!database) return;
    database.onversionchange = () => database.close();
    try {
        if (stores.some(store => !database.objectStoreNames.contains(store))) throw schemaError();
        await transact(database.transaction(stores), signal, transaction => checkLayout(database, transaction));
        const confidential = ["metadata", "passkeys", ...RESOURCE_STORES];
        await transact(database.transaction([ACCOUNT_STORE, ...confidential], "readwrite"), signal, (transaction, observe) => {
            for (const store of confidential) transaction.objectStore(store).clear();
            // Writer retirement has ended all workflows. Their hidden reservations can be removed with the resources.
            const accounts = transaction.objectStore(ACCOUNT_STORE);
            observe(accounts.getAll(), records => {
                for (const record of records) if (record?.pending === true) observe(accounts.delete(record.id));
            });
        });
    } finally { database.close(); }
}
