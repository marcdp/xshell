import {watchStorageMaintenance} from "./storage-maintenance.js";

const encoder = new TextEncoder();
const maxRecords = 3000;
const openTimeout = 8000;
const maxValues = 20000;
const maxText = 1048576;
const bigIntLimit = 10n ** 4096n;

function* objectValues(value) {
    // Enumerate only present own properties, including those of sparse arrays.
    for (const key in value) if (Object.hasOwn(value, key)) {
        yield key;
        yield value[key];
    }
}

function* mapValues(map) {
    // Visit Map keys and values without charging the iterator's entry wrappers.
    for (const [key, value] of map) {
        yield key;
        yield value;
    }
}

export function estimateLogicalSize(value, {signal} = {}) {
    // Walk one structured-clone graph iteratively and charge shared objects and backing buffers once.
    let bytes = 0, complete = true, remaining = maxValues, textRemaining = maxText;
    const seen = new WeakSet(), stack = [[value][Symbol.iterator]()];
    const countText = text => {
        if (text.length > textRemaining) { complete = false; return; }
        textRemaining -= text.length;
        bytes += encoder.encode(text).byteLength;
    };
    while (stack.length) {
        signal?.throwIfAborted();
        const next = stack.at(-1).next();
        if (next.done) { stack.pop(); continue; }
        if (remaining-- === 0) return {bytes, complete:false};
        const item = next.value;

        // Use fixed-size scalars and UTF-8 for text and decimal BigInt representations.
        if (item == null) { bytes += 4; continue; }
        if (typeof item === "string") { countText(item); continue; }
        if (typeof item === "number") { bytes += 8; continue; }
        if (typeof item === "boolean") { bytes++; continue; }
        if (typeof item === "bigint") {
            if (item <= -bigIntLimit || item >= bigIntLimit) complete = false;
            else countText(String(item));
            continue;
        }
        if (typeof item !== "object") { complete = false; continue; }
        if (seen.has(item)) continue;
        seen.add(item);

        // Use clone metadata for binary values and stream containers without copying their entries.
        if (item instanceof Blob) bytes += item.size;
        else if (item instanceof ArrayBuffer) bytes += item.byteLength;
        else if (ArrayBuffer.isView(item)) stack.push([item.buffer][Symbol.iterator]());
        else if (item instanceof Date) bytes += 8;
        else if (item instanceof RegExp) { countText(item.source); countText(item.flags); }
        else if (item instanceof Map) stack.push(mapValues(item));
        else if (item instanceof Set) stack.push(item.values());
        else if (Array.isArray(item) || [Object.prototype, null].includes(Object.getPrototypeOf(item))) stack.push(objectValues(item));
        else complete = false;
    }
    return {bytes, complete};
}

export async function listIndexedDBDatabases() {
    // Enumeration is required before attempting any open.
    const factory = globalThis.indexedDB;
    if (typeof factory?.databases !== "function") throw new Error("IndexedDB database enumeration is unavailable.");
    return factory.databases();
}

function openExistingDatabase(name, signal) {
    // The native open cannot be canceled. Abort every upgrade and close any late connection.
    return new Promise((resolve, reject) => {
        signal.throwIfAborted();
        const request = indexedDB.open(name);
        let settled = false;
        const finish = (error, database) => {
            if (settled) { database?.close(); return; }
            settled = true;
            signal.removeEventListener("abort", cancel);
            clearTimeout(timeout);
            if (error) reject(error);
            else resolve(database);
        };
        const cancel = () => finish(signal.reason);
        const timeout = setTimeout(() => finish(new Error("IndexedDB open timed out.")), openTimeout);
        signal.addEventListener("abort", cancel, {once:true});
        request.onblocked = () => finish(new Error("IndexedDB open was blocked."));
        request.onerror = () => finish(request.error ?? new Error("Could not open IndexedDB."));
        request.onupgradeneeded = ({oldVersion}) => {
            request.transaction.abort();
            finish(oldVersion === 0 ? null : new Error("Inspection cannot upgrade IndexedDB."), null);
        };
        request.onsuccess = () => finish(null, request.result);
    });
}

function scanBatch(database, storeName, after, limit, signal) {
    // Keep each readonly transaction short and resume using the last primary key.
    signal.throwIfAborted();
    const range = after === undefined ? undefined : IDBKeyRange.lowerBound(after, true);
    const transaction = database.transaction(storeName, "readonly");
    const request = transaction.objectStore(storeName).openCursor(range);
    const started = performance.now();
    return new Promise((resolve, reject) => {
        let bytes = 0, records = 0, complete = true, next, limited = false, failure;
        const cancel = () => {
            try { transaction.abort(); } catch { /* The transaction may have just finished. */ }
        };
        signal.addEventListener("abort", cancel, {once:true});
        transaction.oncomplete = () => {
            signal.removeEventListener("abort", cancel);
            resolve({bytes, records, complete, next, limited});
        };
        transaction.onabort = () => {
            signal.removeEventListener("abort", cancel);
            reject(signal.aborted ? signal.reason : failure ?? transaction.error);
        };
        request.onsuccess = () => {
            try {
                const cursor = request.result;
                if (!cursor) return;
                if (records === limit) { limited = true; return; }
                const key = cursor.primaryKey;
                const keySize = estimateLogicalSize(key, {signal}), valueSize = estimateLogicalSize(cursor.value, {signal});
                bytes += keySize.bytes + valueSize.bytes;
                complete &&= keySize.complete && valueSize.complete;
                records++;
                if (records >= 128 || performance.now() - started >= 8) next = key;
                else cursor.continue();
            } catch (error) {
                failure = error;
                cancel();
            }
        };
    });
}

export async function inspectIndexedDB(name, {signal} = {}) {
    // Vault holds its database lock for the worker generation. Readers yield through maintenance hints and native version changes.
    const stop = new AbortController();
    const scanSignal = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
    let bytes = 0, records = 0, stores = 0, complete = true, limited = false;
    let database, unwatch;
    const close = () => database?.close();
    try {
        signal?.throwIfAborted();
        scanSignal.addEventListener("abort", close, {once:true});
        unwatch = watchStorageMaintenance(name, () => stop.abort());
        database = await openExistingDatabase(name, scanSignal);
        scanSignal.throwIfAborted();
        if (!database) return {bytes:0, complete:true, records:0, stores:0, limited:false};
        database.onversionchange = () => stop.abort();
        const names = [...database.objectStoreNames];
        stores = names.length;
        for (const store of names) {
            let after;
            do {
                const batch = await scanBatch(database, store, after, maxRecords - records, scanSignal);
                scanSignal.throwIfAborted();
                bytes += batch.bytes;
                records += batch.records;
                complete &&= batch.complete;
                limited = batch.limited;
                after = batch.next;
                // Yield between transactions so writes and input can run without invalidating a cursor.
                if (after !== undefined) await new Promise(resolve => setTimeout(resolve, 0));
            } while (after !== undefined);
            if (limited) { complete = false; break; }
        }
    } catch {
        complete = false;
    } finally {
        scanSignal.removeEventListener("abort", close);
        close();
        unwatch?.();
    }
    signal?.throwIfAborted();
    return {bytes:complete || bytes > 0 ? bytes : null, complete, records, stores, limited};
}

export async function estimateIndexedDBSize(databaseNames, {signal} = {}) {
    // Intersect exact owned names with the catalog and summarize one database at a time.
    signal?.throwIfAborted();
    let databases;
    try { databases = await listIndexedDBDatabases(); }
    catch {
        signal?.throwIfAborted();
        return {bytes:null, complete:false};
    }
    signal?.throwIfAborted();
    const existing = new Set(databases.map(database => database.name));
    let bytes = 0, complete = true;
    for (const name of new Set(databaseNames)) {
        if (!existing.has(name)) continue;
        const estimate = await inspectIndexedDB(name, {signal});
        complete &&= estimate.complete;
        bytes += estimate.bytes ?? 0;
    }
    // Reserve a zero result for a complete measurement.
    return {bytes:complete || bytes > 0 ? bytes : null, complete};
}
