import {requireIdentityMaintenance, useStorage} from "../../utils/storage-maintenance.js";
import {identitySnapshot, MANUAL_PROVIDER} from "./metadata.js";
import {withIdentityLifecycle} from "../../utils/identity.js";

const STORE = "identities";
const VERSION = 3;
const OPEN_TIMEOUT = 8000;

export const IDENTITIES_CHANGED = "identities:changed";
export const identityChangeChannelName = name => "xshell:" + IDENTITIES_CHANGED + ":" + name;

function schemaError() {
    return Object.assign(new Error("Unsupported Identity database schema. Existing data was preserved. Use a fresh Profile or application mount to initialize Identity storage."), {code:"identity-schema-unsupported"});
}

function requireCurrent(record, expectedRevision) {
    // Both checks must use the record read in the transaction that will write it.
    if (!record) throw Object.assign(new Error("Identity not found."), {code:"identity-not-found"});
    if (expectedRevision !== undefined && expectedRevision !== record.revision) {
        throw Object.assign(new Error("The Identity changed. Refresh its metadata and retry."), {code:"identity-conflict"});
    }
}

function sameClaims(left, right) {
    return left.length === right.length && left.every((claim, index) =>
        claim.type === right[index].type && claim.value === right[index].value);
}

function storedIdentity(value, pending = false) {
    // Pending records reserve the UUID and name without admitting ordinary Identity operations.
    if (value === undefined) return;
    if (value === null || !Object.hasOwn(value, "pending")) return identitySnapshot(value);
    const {pending: marker, ...record} = value;
    const info = identitySnapshot(record);
    if (marker !== true) return identitySnapshot(value);
    return pending ? {...info, pending:true} : undefined;
}

// class
export default class IdentitiesRegistry {
    // fields
    #name;
    #signal;
    #invalidate;
    #prepared = false;

    // ctor
    constructor(name, signal, invalidate) {
        this.#name = name;
        this.#signal = signal;
        this.#invalidate = invalidate;
    }

    // methods
    async prepare(create = true) {
        if (this.#prepared) return;
        const open = async migrate => {
            if (this.#prepared) return;
            await useStorage(this.#name, async () => {
                const database = await this.#open(this.#signal, create, undefined, migrate);
                database.close();
                this.#prepared = true;
            }, {signal:AbortSignal.any([this.#signal, AbortSignal.timeout(5000)]), required:true});
        };
        try {
            try { await open(false); }
            catch (error) {
                if (error.code !== "identity-schema-migration-required") throw error;
                // Drain ownership-changing operations from older workers before allowing the v2 upgrade.
                await withIdentityLifecycle(this.#name, "exclusive", this.#signal, () => open(true));
            }
        } catch (error) {
            if (error.code !== "identity-registry-unavailable") throw error;
        }
    }

    insert(value, pending = false) {
        // Distinguish a UUID collision from a unique-index failure in the same write transaction.
        const record = identitySnapshot(value);
        return this.#run("readwrite", store => store.get(record.id), (current, store, guard) => {
            if (current !== undefined) throw Object.assign(new Error("Identity UUID collision. Retry creation."), {code:"identity-id-conflict"});
            guard(store.add(pending ? {...record, pending:true} : record), error => error.name === "ConstraintError"
                ? Object.assign(new Error(`Identity name "${record.name}" is already in use. Choose a different name.`), {code:"identity-name-conflict"})
                : undefined);
        });
    }

    get(id, signal, pending = false) { return this.#run("readonly", store => store.get(id), value => storedIdentity(value, pending), signal); }
    getByName(name, signal) { return this.#run("readonly", store => store.index("name").get(name), value => storedIdentity(value), signal); }
    list(signal) { return this.#run("readonly", store => store.getAll(), values => values.map(value => storedIdentity(value)).filter(Boolean), signal); }
    listExisting(signal) { return this.#run("readonly", store => store.getAll(), values => values.map(value => storedIdentity(value, true)), signal, undefined, false); }

    publish(id, provider, signal, checkCurrent) {
        // Publish only the staged record for this exact workflow.
        return this.#edit(id, undefined, (current, store, guard) => {
            if (!current.pending || current.provider !== provider) throw new Error("Identity provisioning is no longer active.");
            const {pending, ...info} = current;
            guard(store.put(info));
            return info;
        }, signal, checkCurrent, true);
    }

    recordUsage(id, usedAt, signal, checkCurrent) {
        // Do not write a delayed or malformed timestamp, and never reconstruct a deleted record.
        if (!Number.isSafeInteger(usedAt) || !Number.isFinite(new Date(usedAt).getTime())) return;
        const minute = Math.floor(usedAt / 60_000);
        return this.#run("readwrite", store => store.get(id), (value, store, guard) => {
            if (value === undefined) return;
            const current = storedIdentity(value);
            if (!current) return;
            if (usedAt < Date.parse(current.createdAt) ||
                (current.lastUsedAt !== null && minute <= Math.floor(Date.parse(current.lastUsedAt) / 60_000))) return;
            const lastUsedAt = new Date(usedAt).toISOString();
            guard(store.put(identitySnapshot({...current, lastUsedAt})));
        }, signal, checkCurrent, false);
    }

    update(id, fields, expectedRevision, provider, signal) {
        return this.#edit(id, expectedRevision, (current, store) => {
            // Write only a genuine change, applying the partial edit to the current record.
            if (current.provider !== provider) throw new Error("The Identity belongs to a different provider.");
            const changed = Object.entries(fields).some(([key, value]) => key === "claims" ? !sameClaims(value, current.claims) : value !== current[key]);
            if (!changed) return {info:current, changed:false};
            if (current.revision === Number.MAX_SAFE_INTEGER) throw new Error("Identity revision limit reached.");
            const modifiedAt = new Date(Math.max(Date.now(), Date.parse(current.modifiedAt) + 1)).toISOString();
            const info = identitySnapshot({...current, ...fields, modifiedAt, revision:current.revision + 1});
            store.put(info);
            return {info, changed:true};
        }, signal);
    }

    remove(id, expectedRevision, signal, checkCurrent, pending = false) {
        return this.#edit(id, expectedRevision, (current, store, guard) => {
            if (pending && !current.pending) throw new Error("Identity provisioning is no longer active.");
            guard(store.delete(id));
        }, signal, checkCurrent, pending);
    }

    replaceUnderMaintenance(records, admission) {
        // The replacement coordinator already holds exclusive database admission. Never acquire it again.
        requireIdentityMaintenance(admission, this.#name);
        const populate = store => { for (const record of records) store.add(record); };
        return this.#run("readwrite", store => store.clear(), (_, store) => populate(store), undefined, undefined, true, populate);
    }

    // methods private
    #edit(id, expectedRevision, operation, signal, checkCurrent, pending = false) {
        return this.#run("readwrite", store => store.get(id), (value, store, guard) => {
            const current = storedIdentity(value, pending);
            requireCurrent(current, expectedRevision);
            return operation(current, store, guard);
        }, signal, checkCurrent);
    }

    #open(signal, create, initialize, migrate = false) {
        // Historical contexts cannot open v3. A timed-out open can never perform a late upgrade.
        return new Promise((resolve, reject) => {
            let stale = false, upgrading = false, missing = false, incompatible = false, needsMigration = false, request, upgradeError;
            const cancel = () => {
                // Once the upgrade has begun, its abort or completion must settle before releasing admission.
                if (upgrading) {
                    try { request.transaction?.abort(); } catch { /* The upgrade may have committed. */ }
                } else fail(signal.reason);
            };
            const cleanup = () => {
                clearTimeout(timer);
                signal.removeEventListener("abort", cancel);
            };
            const fail = error => {
                stale = true;
                cleanup();
                reject(error);
            };
            const timer = setTimeout(() => fail(new Error("Timed out opening the Identity database.")), OPEN_TIMEOUT);
            try { request = globalThis.indexedDB.open(this.#name, VERSION); }
            catch (cause) { return fail(new Error("Unable to open the Identity database.", {cause})); }
            signal.addEventListener("abort", cancel, {once:true});
            request.onblocked = () => fail(new Error("The Identity database is blocked by another connection."));
            request.onerror = () => fail(missing ? Object.assign(new Error("The authoritative Identity registry is unavailable."),
                {code:"identity-registry-unavailable"}) : needsMigration ? Object.assign(new Error("Identity database migration is required."),
                {code:"identity-schema-migration-required"}) : incompatible || request.error?.name === "VersionError" ? schemaError() :
                upgradeError ?? new Error("Unable to open the Identity database.", {cause:request.error}));
            request.onupgradeneeded = ({oldVersion}) => {
                clearTimeout(timer);
                missing = !create && oldVersion === 0;
                needsMigration = oldVersion === 2 && !migrate;
                incompatible = oldVersion !== 0 && !(oldVersion === 2 && migrate);
                if (stale || signal.aborted || incompatible || missing) request.transaction.abort();
                else {
                    upgrading = true;
                    // A fresh replacement initializes the schema and inventory in the same versionchange transaction.
                    try {
                        if (oldVersion === 0) {
                            const store = request.result.createObjectStore(STORE, {keyPath:"id"});
                            store.createIndex("name", "name", {unique:true});
                            initialize?.(store);
                        } else {
                            const db = request.result;
                            if (db.objectStoreNames.length !== 1 || !db.objectStoreNames.contains(STORE)) throw schemaError();
                            const store = request.transaction.objectStore(STORE);
                            this.#checkStore(store);
                            const scan = store.openCursor();
                            scan.onsuccess = () => {
                                const cursor = scan.result;
                                if (!cursor) return;
                                try {
                                    if (Object.hasOwn(cursor.value, "provider")) throw schemaError();
                                    cursor.update(identitySnapshot({...cursor.value, provider:MANUAL_PROVIDER}));
                                    cursor.continue();
                                } catch (error) { upgradeError = error; request.transaction.abort(); }
                            };
                        }
                    }
                    catch (error) { upgradeError = error; request.transaction.abort(); }
                }
            };
            request.onsuccess = () => {
                cleanup();
                const database = request.result;
                if (stale) return database.close();
                database.onversionchange = () => {
                    database.close();
                    this.#invalidate();
                };
                resolve(database);
            };
        });
    }

    #checkStore(store) {
        if (store.keyPath !== "id" || store.autoIncrement || store.indexNames.length !== 1 ||
            store.indexNames[0] !== "name") throw schemaError();
        const index = store.index("name");
        if (index.keyPath !== "name" || index.unique !== true || index.multiEntry !== false) throw schemaError();
    }

    async #run(mode, request, project = () => undefined, requestSignal, checkCurrent, create = true, initializeReplacement) {
        // A queued request can time out or be canceled. Once granted, hold admission through complete or abort and connection closure.
        const signal = requestSignal ? AbortSignal.any([this.#signal, requestSignal]) : this.#signal;
        const check = () => { signal.throwIfAborted(); checkCurrent?.(); };
        signal.throwIfAborted();
        if (typeof globalThis.indexedDB?.open !== "function") throw new Error("IndexedDB is unavailable for Identities.");
        const execute = async () => {
            let initialized = false;
            check();
            const database = await this.#open(signal, create, store => {
                if (initializeReplacement) {
                    initializeReplacement(store);
                    initialized = true;
                }
            }, Boolean(initializeReplacement));
            try {
                if (initialized) return;
                check();
                if (database.version !== VERSION || database.objectStoreNames.length !== 1 ||
                    !database.objectStoreNames.contains(STORE)) throw schemaError();
                return await new Promise((resolve, reject) => {
                    const transaction = database.transaction(STORE, mode);
                    let result, failure;
                    const cleanup = () => signal.removeEventListener("abort", cancel);
                    const abort = error => {
                        failure ??= error;
                        try { transaction.abort(); } catch { /* The transaction may have committed. */ }
                    };
                    const cancel = () => abort(signal.reason);
                    transaction.oncomplete = () => { cleanup(); resolve(result); };
                    transaction.onabort = () => {
                        cleanup();
                        reject(failure ?? new Error("The Identity database transaction failed.", {cause:transaction.error}));
                    };
                    signal.addEventListener("abort", cancel, {once:true});
                    const guard = (write, mapError) => {
                        // Check again while a successful write can still be aborted.
                        write.onsuccess = () => {
                            try { check(); } catch (error) { abort(error); }
                        };
                        if (mapError) write.onerror = () => { failure ??= mapError(write.error); };
                    };
                    try {
                        const store = transaction.objectStore(STORE);
                        this.#checkStore(store);
                        const pending = request(store);
                        pending.onsuccess = () => {
                            try { check(); result = project(pending.result, store, guard); }
                            catch (error) { abort(error); }
                        };
                    } catch (error) { abort(error); }
                });
            } finally { database.close(); }
        };
        if (initializeReplacement) return execute();
        const deadline = AbortSignal.timeout(5000);
        try {
            return await useStorage(this.#name, execute, {signal:AbortSignal.any([signal, deadline]), required:true});
        } catch (error) {
            if (error === deadline.reason) throw new Error("Timed out waiting for Identity database admission.");
            throw error;
        }
    }
}
