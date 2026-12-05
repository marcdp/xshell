import {jsonBytes, nameSegment, readJson} from "../utils/archive.js";
import {encodeRecords, decodeRecords, prepareRecord} from "../utils/serialization.js";
import {BackupError, checkpoint, invalid, limits, pause, requireBackup} from "../utils/limits.js";
import {identity, validName} from "../utils/resources.js";

const WAIT = 5000;
const identifier = /^[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]*$/u;

function getFactory() {
    try { return globalThis.indexedDB; }
    catch { return undefined; }
}

function folder(name) { return "default/indexeddb/" + nameSegment(name) + "/"; }
function storePath(name) { return "stores/" + nameSegment(name) + ".cbor"; }

function abort(tx) {
    try { tx?.abort(); } catch { /* The transaction may already have committed. */ }
}

function openDatabase(factory, name, signal, creation) {
    // An open cannot be canceled directly. Guard every late upgrade and close every late connection.
    checkpoint(signal);
    return new Promise((resolve, reject) => {
        const request = creation ? factory.open(name, creation.version) : factory.open(name);
        let abandoned = false, upgrading = false, failure, timer;
        const clean = () => { clearTimeout(timer); signal?.removeEventListener("abort", cancel); };
        const blocked = () => new BackupError("blocked", "IndexedDB is busy. Close other tabs and stop storage consumers, then retry.");
        const abandon = error => {
            if (abandoned) return;
            abandoned = true;
            clean();
            reject(error);
        };
        const cancel = () => {
            if (upgrading) abort(request.transaction);
            else abandon(new DOMException("Backup operation canceled.", "AbortError"));
        };
        timer = setTimeout(() => abandon(blocked()), WAIT);
        signal?.addEventListener("abort", cancel, {once: true});
        request.onblocked = () => abandon(blocked());
        request.onupgradeneeded = event => {
            if (abandoned || signal?.aborted || !creation || event.oldVersion !== 0) {
                failure = new BackupError("destination-changed", "The IndexedDB database changed or disappeared. Refresh the inventory and retry.");
                abort(request.transaction);
                return;
            }
            // Creating a missing database, its schema and its contents is one transaction.
            upgrading = true;
            clearTimeout(timer);
            try { creation.write(request.result, request.transaction); }
            catch { abort(request.transaction); }
        };
        request.onerror = () => {
            clean();
            if (abandoned) return;
            try { checkpoint(signal); } catch (error) { reject(error); return; }
            reject(failure || new BackupError("indexeddb-open", request.error?.name === "VersionError"
                ? "The destination database version changed; no database was replaced."
                : "IndexedDB could not open or commit the database. Check access and quota."));
        };
        request.onsuccess = () => {
            clean();
            const db = request.result;
            if (abandoned || (creation && !upgrading)) {
                db.close();
                if (!abandoned) reject(new BackupError("destination-changed", "The destination database already exists. Inspect the backup again."));
                return;
            }
            db.onversionchange = () => db.close();
            resolve(db);
        };
    });
}

function transaction(db, names, mode, signal, work) {
    // Wait for commit or confirmed rollback, including on cancellation and version changes.
    checkpoint(signal);
    return new Promise((resolve, reject) => {
        const tx = db.transaction(names, mode);
        let failure, errorName;
        const fail = error => { failure ??= error; abort(tx); };
        const cancel = () => fail(new DOMException("Backup operation canceled.", "AbortError"));
        const change = () => fail(new BackupError("destination-changed", "The database version changed during backup or restore. Retry after closing other tabs."));
        const clean = () => {
            clearTimeout(timer);
            signal?.removeEventListener("abort", cancel);
            db.removeEventListener("versionchange", change);
        };
        // A queued transaction blocked by another writer is abortable, unlike database deletion.
        const timer = setTimeout(() => fail(new BackupError("blocked",
            "The IndexedDB transaction did not finish in time. Stop other writers and retry.")), mode === "readwrite" ? 15_000 : 30_000);
        tx.oncomplete = () => { clean(); resolve(); };
        tx.onabort = () => {
            clean();
            reject(failure || new BackupError("indexeddb-transaction", errorName === "QuotaExceededError" || tx.error?.name === "QuotaExceededError"
                ? "IndexedDB quota was exceeded; the transaction did not commit."
                : "IndexedDB transaction failed and did not commit."));
        };
        tx.onerror = event => { errorName = event.target.error?.name; };
        signal?.addEventListener("abort", cancel, {once: true});
        db.addEventListener("versionchange", change);
        try { work(tx, fail); } catch (error) { fail(error); }
    });
}

function readSchema(db, tx) {
    // Collect only public IndexedDB schema attributes, with consistent name ordering.
    return {name: db.name, version: db.version, stores: Array.from(db.objectStoreNames, name => {
        const store = tx.objectStore(name);
        return {name, keyPath: store.keyPath, autoIncrement: store.autoIncrement, indexes: Array.from(store.indexNames, name => {
            const index = store.index(name);
            return {name, keyPath: index.keyPath, unique: index.unique, multiEntry: index.multiEntry};
        })};
    })};
}

function shape(schema) {
    // Normalize property order, store order and index order for an exact comparison.
    const sort = (a, b) => a.name < b.name ? -1 : a.name === b.name ? 0 : 1;
    return JSON.stringify([schema.version, [...schema.stores].sort(sort).map(store => [
        store.name, store.keyPath, store.autoIncrement, [...store.indexes].sort(sort).map(index =>
            [index.name, index.keyPath, index.unique, index.multiEntry])
    ])]);
}

function validateSchema(schema, name) {
    // Check IDB key path syntax and configuration constraints before attempting any transaction.
    const path = value => typeof value === "string" && value.length <= limits.keyPath &&
        (value === "" || value.split(".").every(part => identifier.test(part)));
    const keyPath = value => Array.isArray(value) ? value.length > 0 && value.length <= 64 && value.every(path) : path(value);
    const layout = (items, max) => Array.isArray(items) && items.length <= max &&
        items.every(item => item && validName(item.name)) && new Set(items.map(item => item.name)).size === items.length;
    invalid(schema && schema.name === name && Number.isSafeInteger(schema.version) && schema.version >= 1 &&
        layout(schema.stores, limits.entries - 2), "Invalid or unsupported IndexedDB schema.");
    for (const store of schema.stores) {
        invalid((store.keyPath === null || keyPath(store.keyPath)) && typeof store.autoIncrement === "boolean" &&
            (!store.autoIncrement || (store.keyPath !== "" && !Array.isArray(store.keyPath))) && layout(store.indexes, limits.entries),
        "Invalid or unsupported IndexedDB object store schema.");
        for (const index of store.indexes) {
            invalid(keyPath(index.keyPath) && typeof index.unique === "boolean" && typeof index.multiEntry === "boolean" &&
                (!index.multiEntry || !Array.isArray(index.keyPath)), "Invalid or unsupported IndexedDB index schema.");
        }
    }
}

function extractKey(value, path, budget) {
    // Follow IndexedDB's key-path rules, including special structured-clone properties.
    if (Array.isArray(path)) return path.map(part => extractKey(value, part, budget));
    requireBackup((budget.keyPathWork = (budget.keyPathWork ?? 0) + path.length + 1) <= limits.expanded,
        "limit", "IndexedDB key paths require too much processing.");
    if (path === "") return value;
    for (const name of path.split(".")) {
        if (name === "length" && (typeof value === "string" || Array.isArray(value))) value = value.length;
        else if (value instanceof Blob && (name === "size" || name === "type" ||
            (globalThis.File && value instanceof File && (name === "name" || name === "lastModified")))) value = value[name];
        else if (value !== null && typeof value === "object" && Object.hasOwn(value, name)) value = value[name];
        else return undefined;
    }
    return value;
}

function keyValidator(factory, budget) {
    // Bound expanded compound keys and repeated comparisons over shared strings or buffers.
    budget.keyChecks ??= 0;
    budget.keyBytes ??= 0;
    return value => {
        const ancestors = new Set();
        let items = 0;
        function bound(item, depth) {
            requireBackup(++items <= 4096 && ++budget.keyChecks <= limits.atoms && depth <= 32, "limit", "IndexedDB keys are too complex.");
            if (!Array.isArray(item)) {
                budget.keyBytes += typeof item === "string" ? 2 * item.length :
                    item instanceof ArrayBuffer || ArrayBuffer.isView(item) ? item.byteLength : 0;
                requireBackup(budget.keyBytes <= limits.expanded * 4, "limit", "IndexedDB keys exceed the backup size limit.");
                return true;
            }
            if (ancestors.has(item)) return false;
            requireBackup(item.length <= 4096, "limit", "IndexedDB compound key is too large.");
            ancestors.add(item);
            for (let i = 0; i < item.length; i++) if (!Object.hasOwn(item, i) || !bound(item[i], depth + 1)) return false;
            ancestors.delete(item);
            return true;
        }
        if (!bound(value, 0) || value === undefined) return false;
        try { factory.cmp(value, value); return true; } catch { return false; }
    };
}

function visitIndexKeys(index, value, validKey, budget, add) {
    const candidate = extractKey(value, index.keyPath, budget);
    if (index.multiEntry && Array.isArray(candidate)) {
        requireBackup((budget.indexSlots = (budget.indexSlots ?? 0) + candidate.length) <= limits.arraySlots,
            "limit", "IndexedDB multi-entry indexes are too large.");
        for (const item of candidate) if (validKey(item)) add?.(item);
    } else if (validKey(candidate)) add?.(candidate);
}

async function validateKeys(factory, store, records, budget, signal) {
    // Validate native keys, inline-key equality and uniqueness before any destination changes.
    if (!factory) return;
    const cmp = (a, b) => factory.cmp(a, b), validKey = keyValidator(factory, budget);
    // Cursor order provides a cheap check for duplicate primary keys.
    const indexes = store.indexes.map(index => ({index, keys: index.unique ? [] : null}));
    for (let i = 0; i < records.length; i++) {
        checkpoint(signal);
        if (i && i % 256 === 0) await pause();
        const {key, value} = records[i];
        invalid(validKey(key) && (!i || cmp(records[i - 1].key, key) < 0), "Invalid, duplicate or unordered IndexedDB primary key.");
        if (store.keyPath !== null) {
            const inline = extractKey(value, store.keyPath, budget);
            invalid(validKey(inline) && cmp(inline, key) === 0, "Inline IndexedDB key does not match the record key.");
        }
        for (const {index, keys} of indexes) visitIndexKeys(index, value, validKey, budget, keys ? key => keys.push([key, i]) : undefined);
    }
    for (const {keys} of indexes) {
        if (!keys) continue;
        keys.sort((a, b) => cmp(a[0], b[0]));
        for (let i = 1; i < keys.length; i++) invalid(keys[i - 1][1] === keys[i][1] || cmp(keys[i - 1][0], keys[i][0]) !== 0,
            "Records violate an IndexedDB unique index.");
    }
}

function writeRecords(store, definition, records) {
    // add(), not put(), makes a duplicate an atomic transaction failure.
    for (const {key, value} of records) {
        if (definition.keyPath === null) store.add(value, key);
        else store.add(value);
    }
}

async function currentSchema(db, signal) {
    const names = Array.from(db.objectStoreNames);
    if (!names.length) return readSchema(db);
    let schema;
    await transaction(db, names, "readonly", signal, tx => { schema = readSchema(db, tx); });
    return schema;
}

export default {
    technology: "indexeddb",
    serialization: 1,

    async list(names) {
        // Enumeration alone cannot create a database or notify existing connections.
        const factory = getFactory();
        if (!factory) return {status: "unavailable", reason: "IndexedDB is unavailable.", resources: []};
        if (typeof factory.databases !== "function") return {status: "unsupported", reason: "This browser cannot enumerate IndexedDB databases.", resources: []};
        try {
            const databases = await factory.databases();
            return {status: "supported", resources: databases.filter(({name}) => names.has(name)).map(({name, version}) => validName(name)
                ? {...identity("indexeddb", name), version}
                : {id: null, technology: "indexeddb", container: null, name: name ?? "", version,
                    reason: "This database name cannot be represented within the backup limits."})};
        } catch { return {status: "unavailable", reason: "IndexedDB database enumeration was denied.", resources: []}; }
    },

    async export(selected, budget, signal) {
        // Keep one readonly transaction across all stores; defer asynchronous Blob reads until it completes.
        const factory = getFactory();
        requireBackup(factory, "storage-unavailable", "IndexedDB is unavailable.");
        const db = await openDatabase(factory, selected.name, signal);
        const names = Array.from(db.objectStoreNames), prepared = new Map();
        const validKey = keyValidator(factory, budget);
        let schema;
        try {
            requireBackup(db.version === selected.version, "destination-changed", "The database version changed. Refresh the inventory and retry.");
            if (!names.length) schema = readSchema(db);
            else await transaction(db, names, "readonly", signal, (tx, fail) => {
                schema = readSchema(db, tx);
                validateSchema(schema, selected.name);
                for (const definition of schema.stores) {
                    const records = [];
                    prepared.set(definition.name, records);
                    const request = tx.objectStore(definition.name).openCursor();
                    request.onsuccess = () => {
                        try {
                            checkpoint(signal);
                            const cursor = request.result;
                            if (!cursor) return;
                            const key = cursor.primaryKey, value = cursor.value;
                            // Enforce the import bounds before emitting a backup of this database.
                            invalid(validKey(key));
                            if (definition.keyPath !== null) invalid(validKey(extractKey(value, definition.keyPath, budget)));
                            for (const index of definition.indexes) visitIndexKeys(index, value, validKey, budget);
                            records.push(prepareRecord(key, value, budget));
                            cursor.continue();
                        } catch (error) { fail(error); }
                    };
                }
            });
        } finally { db.close(); }
        validateSchema(schema, selected.name);

        // Entry names are derived, never copied from database or store names.
        const prefix = folder(selected.name), entries = new Map();
        let records = 0;
        for (const definition of schema.stores) {
            checkpoint(signal);
            const items = prepared.get(definition.name);
            definition.records = items.length;
            records += items.length;
            entries.set(prefix + storePath(definition.name), await encodeRecords(items, signal));
            prepared.delete(definition.name);
        }
        const metadata = jsonBytes(schema);
        requireBackup((budget.bytes += metadata.length) <= limits.expanded, "limit", "Backup exceeds the uncompressed size limit.");
        entries.set(prefix + "schema.json", metadata);
        return {records, entries};
    },

    async validate(resource, entries, budget, signal) {
        const prefix = folder(resource.name), schema = readJson(entries.get(prefix + "schema.json")), contents = new Map();
        validateSchema(schema, resource.name);
        invalid(entries.size === schema.stores.length + 1, "Invalid IndexedDB archive references.");
        const factory = getFactory();
        let count = 0;
        for (const definition of schema.stores) {
            const payload = entries.get(prefix + storePath(definition.name));
            invalid(payload, "Missing IndexedDB object store payload.");
            const records = await decodeRecords(payload, definition.records, budget, signal);
            count += records.length;
            await validateKeys(factory, definition, records, budget, signal);
            contents.set(definition.name, records);
        }
        invalid(count === resource.records, "IndexedDB record count does not match the manifest.");
        return {schema, contents};
    },

    async preflight(resource, {schema}, signal) {
        // Refuse to delete incompatible destinations: deleteDatabase cannot be canceled once queued.
        checkpoint(signal);
        const factory = getFactory();
        if (typeof factory?.databases !== "function") return {reason: "IndexedDB enumeration is unavailable; destination compatibility cannot be checked."};
        const entries = await factory.databases();
        checkpoint(signal);
        if (!entries.some(entry => entry.name === resource.name)) return {mode: "create"};
        const db = await openDatabase(factory, resource.name, signal);
        try {
            if (shape(await currentSchema(db, signal)) !== shape(schema)) return {reason:
                "The existing IndexedDB version or schema differs. Nothing was deleted; restore in a clean browser profile."};
            return {mode: "replace"};
        } finally { db.close(); }
    },

    async restore(resource, {schema, contents}, destination, signal) {
        const factory = getFactory();
        requireBackup(factory, "storage-unavailable", "IndexedDB is unavailable.");
        if (destination.mode === "create") {
            // Abort if the database appeared (or the open became blocked) before our upgrade.
            const db = await openDatabase(factory, resource.name, signal, {version: schema.version, write(db) {
                for (const definition of schema.stores) {
                    const store = db.createObjectStore(definition.name, {keyPath: definition.keyPath, autoIncrement: definition.autoIncrement});
                    for (const index of definition.indexes) store.createIndex(index.name, index.keyPath, {unique: index.unique, multiEntry: index.multiEntry});
                    writeRecords(store, definition, contents.get(definition.name));
                }
            }});
            db.close();
            return {status: "completed", modified: true};
        }

        // Recheck the schema inside the same transaction that clears and repopulates every store.
        const db = await openDatabase(factory, resource.name, signal);
        const names = Array.from(db.objectStoreNames);
        try {
            const check = actual => requireBackup(shape(actual) === shape(schema), "destination-changed",
                "The destination schema changed; no data was replaced.");
            if (!names.length) check(readSchema(db));
            else await transaction(db, names, "readwrite", signal, tx => {
                check(readSchema(db, tx));
                for (const definition of schema.stores) {
                    const store = tx.objectStore(definition.name);
                    store.clear();
                    writeRecords(store, definition, contents.get(definition.name));
                }
            });
            return {status: "completed", modified: names.length > 0};
        } finally { db.close(); }
    }
};
