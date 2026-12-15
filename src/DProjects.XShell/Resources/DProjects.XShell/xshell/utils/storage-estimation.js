import {watchStorageMaintenance} from "./storage-maintenance.js";
import {indexedDBName, opfsDirectoryName} from "./storage-names.js";
import {listIndexedDBDatabases, listProfileDatabases} from "./storage-discovery.js";

export {listIndexedDBDatabases} from "./storage-discovery.js";

function utf8Size(text) {
    // Count UTF-8 bytes without allocating an encoded copy of a potentially large string.
    let bytes = 0;
    for (let index = 0; index < text.length; index++) {
        const code = text.codePointAt(index);
        if (code <= 0x7F) bytes++;
        else if (code <= 0x7FF) bytes += 2;
        else if (code <= 0xFFFF) bytes += 3;
        else { bytes += 4; index++; }
    }
    return bytes;
}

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
    let bytes = 0, complete = true;
    const seen = new WeakSet(), stack = [[value][Symbol.iterator]()];
    while (stack.length) {
        signal?.throwIfAborted();
        const next = stack.at(-1).next();
        if (next.done) { stack.pop(); continue; }
        const item = next.value;

        // Use fixed-size scalars and UTF-8 for text and decimal BigInt representations.
        if (item == null) { bytes += 4; continue; }
        if (typeof item === "string") { bytes += utf8Size(item); continue; }
        if (typeof item === "number") { bytes += 8; continue; }
        if (typeof item === "boolean") { bytes++; continue; }
        if (typeof item === "bigint") { bytes += String(item).length; continue; }
        if (typeof item !== "object") { complete = false; continue; }
        if (seen.has(item)) continue;
        seen.add(item);

        // Use clone metadata for binary values and stream containers without copying their entries.
        if (item instanceof Blob) bytes += item.size;
        else if (item instanceof ArrayBuffer) bytes += item.byteLength;
        else if (ArrayBuffer.isView(item)) stack.push([item.buffer][Symbol.iterator]());
        else if (item instanceof Date) bytes += 8;
        else if (item instanceof RegExp) bytes += utf8Size(item.source) + item.flags.length;
        else if (item instanceof Map) stack.push(mapValues(item));
        else if (item instanceof Set) stack.push(item.values());
        else if (Array.isArray(item) || [Object.prototype, null].includes(Object.getPrototypeOf(item))) stack.push(objectValues(item));
        else complete = false;
    }
    return {bytes, complete};
}

function openExistingDatabase(name, signal) {
    // Let pending opens finish, even if temporarily blocked. Abort every upgrade and close any connection that arrives after cancellation.
    return new Promise((resolve, reject) => {
        signal.throwIfAborted();
        const request = indexedDB.open(name);
        let settled = false;
        const finish = (error, database) => {
            if (settled) { database?.close(); return; }
            settled = true;
            signal.removeEventListener("abort", cancel);
            if (error) reject(error);
            else resolve(database);
        };
        const cancel = () => finish(signal.reason);
        signal.addEventListener("abort", cancel, {once:true});
        request.onerror = () => finish(request.error ?? new Error("Could not open IndexedDB."));
        request.onupgradeneeded = ({oldVersion}) => {
            request.transaction.abort();
            finish(oldVersion === 0 ? null : new Error("Inspection cannot upgrade IndexedDB."), null);
        };
        request.onsuccess = () => finish(null, request.result);
    });
}

function scanBatch(database, storeName, after, signal, onRecord) {
    // Keep each readonly transaction short and resume using the last primary key.
    signal.throwIfAborted();
    const range = after === undefined ? undefined : IDBKeyRange.lowerBound(after, true);
    const transaction = database.transaction(storeName, "readonly");
    const store = transaction.objectStore(storeName);
    const request = store.openCursor(range);
    const started = performance.now();
    return new Promise((resolve, reject) => {
        let bytes = 0, records = 0, complete = true, next, failure;
        const cancel = () => {
            try { transaction.abort(); } catch { /* The transaction may have just finished. */ }
        };
        signal.addEventListener("abort", cancel, {once:true});
        transaction.oncomplete = () => {
            signal.removeEventListener("abort", cancel);
            resolve({bytes, records, complete, next});
        };
        transaction.onabort = () => {
            signal.removeEventListener("abort", cancel);
            reject(signal.aborted ? signal.reason : failure ?? transaction.error);
        };
        request.onsuccess = () => {
            try {
                const cursor = request.result;
                if (!cursor) return;
                const key = cursor.primaryKey, value = cursor.value;
                const keySize = estimateLogicalSize(key, {signal}), valueSize = estimateLogicalSize(value, {signal});
                onRecord?.(store, key, value);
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

export async function inspectIndexedDB(name, {signal, onRecord, coordinated = false} = {}) {
    // A known Identity database can share its transaction barrier with diagnostics, without joining a runtime generation.
    if (!coordinated) return scanIndexedDB(name, signal, onRecord);
    const unavailable = {bytes:null, complete:false, records:0, stores:0};
    signal?.throwIfAborted();
    try {
        return await navigator.locks.request(name, {mode:"shared", ifAvailable:true}, lock =>
            lock ? scanIndexedDB(name, signal, onRecord, true) : unavailable);
    } catch {
        signal?.throwIfAborted();
        return unavailable;
    }
}

export function inspectProfileIndexedDB(name, basePath, profileId, {signal} = {}) {
    // Profile readers share the existing Identity transaction barrier when inspecting its database.
    return inspectIndexedDB(name, {signal, coordinated:name === indexedDBName("identities", basePath, profileId)});
}

async function scanIndexedDB(name, signal, onRecord, boundedOpen = false) {
    // Vault holds its database lock for the worker generation. Readers yield through maintenance hints and native version changes.
    const stop = new AbortController();
    const scanSignal = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
    let bytes = 0, records = 0, stores = 0, complete = true;
    let database, unwatch;
    const close = () => database?.close();
    try {
        signal?.throwIfAborted();
        scanSignal.addEventListener("abort", close, {once:true});
        unwatch = watchStorageMaintenance(name, () => stop.abort());
        // A native open queued behind uncoordinated work must not hold diagnostics admission indefinitely.
        const opening = boundedOpen ? AbortSignal.any([scanSignal, AbortSignal.timeout(1500)]) : scanSignal;
        database = await openExistingDatabase(name, opening);
        scanSignal.throwIfAborted();
        if (!database) return {bytes:0, complete:true, records:0, stores:0};
        database.onversionchange = () => stop.abort();
        const names = [...database.objectStoreNames];
        stores = names.length;
        for (const store of names) {
            let after;
            do {
                const batch = await scanBatch(database, store, after, scanSignal, onRecord);
                scanSignal.throwIfAborted();
                bytes += batch.bytes;
                records += batch.records;
                complete &&= batch.complete;
                after = batch.next;
                // Yield between transactions so writes and input can run without invalidating a cursor.
                if (after !== undefined) await new Promise(resolve => setTimeout(resolve, 0));
            } while (after !== undefined);
        }
    } catch {
        complete = false;
    } finally {
        scanSignal.removeEventListener("abort", close);
        close();
        unwatch?.();
    }
    signal?.throwIfAborted();
    return {bytes:complete || bytes > 0 ? bytes : null, complete, records, stores};
}

export function estimateIndexedDBSize(databaseNames, {signal, identityDatabase} = {}) {
    // Intersect the requested names with the catalog before inspecting any database.
    return estimateDatabases(async () => {
        const existing = new Set((await listIndexedDBDatabases({signal})).map(database => database.name));
        return [...new Set(databaseNames)].filter(name => existing.has(name));
    }, name => inspectIndexedDB(name, {signal, coordinated:name === identityDatabase}), signal);
}

export function estimateProfileIndexedDBSize(basePath, profileId, {signal} = {}) {
    // Use the same ownership inventory as Profile removal.
    return estimateDatabases(() => listProfileDatabases(basePath, profileId, {signal}),
        name => inspectProfileIndexedDB(name, basePath, profileId, {signal}), signal);
}

async function estimateDatabases(discover, inspect, signal) {
    // Summarize one database at a time and preserve incomplete measurements.
    signal?.throwIfAborted();
    let databases;
    try { databases = await discover(); }
    catch {
        signal?.throwIfAborted();
        return {bytes:null, complete:false};
    }
    signal?.throwIfAborted();
    let bytes = 0, complete = true;
    for (const name of databases) {
        const estimate = await inspect(name);
        complete &&= estimate.complete;
        bytes += estimate.bytes ?? 0;
    }
    // Reserve a zero result for a complete measurement.
    return {bytes:complete || bytes > 0 ? bytes : null, complete};
}

export async function inspectOpfsEntry(entry, {signal} = {}) {
    // Measure one root entry, counting descendants and retaining readable siblings after an error.
    let bytes = 0, files = 0, directories = 0, complete = true, measured = false;
    const visit = async handle => {
        signal?.throwIfAborted();
        try {
            if (handle.kind === "directory") {
                for await (const [, child] of handle.entries()) {
                    if (child.kind === "directory") directories++;
                    await visit(child);
                    signal?.throwIfAborted();
                }
            } else {
                files++;
                bytes += (await handle.getFile()).size;
                measured = true;
            }
        } catch {
            signal?.throwIfAborted();
            complete = false;
        }
    };
    await visit(entry);
    signal?.throwIfAborted();
    return {bytes:complete || measured ? bytes : null, complete, files, directories};
}

export async function estimateOpfsSize(basePath, profileId, {signal} = {}) {
    // Find only the owned directory and never create it during inspection.
    const name = opfsDirectoryName(basePath, profileId);
    signal?.throwIfAborted();
    let origin, directory;
    try { origin = await globalThis.navigator.storage.getDirectory(); }
    catch {
        signal?.throwIfAborted();
        return {bytes:null, complete:false};
    }
    signal?.throwIfAborted();
    try {
        directory = await origin.getDirectoryHandle(name);
    } catch (error) {
        signal?.throwIfAborted();
        return error?.name === "NotFoundError" ? {bytes:0, complete:true} : {bytes:null, complete:false};
    }
    const {bytes, complete} = await inspectOpfsEntry(directory, {signal});
    return {bytes, complete};
}
