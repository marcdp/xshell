import {checkProfileId} from "../services/profiles/id.js";
import {profileDatabaseOwner} from "./storage-names.js";

export async function listIndexedDBDatabases({signal} = {}) {
    // Read the native catalog without opening storage. Ignore a late result after cancellation.
    signal?.throwIfAborted();
    const factory = globalThis.indexedDB;
    if (typeof factory?.databases !== "function") throw new Error("IndexedDB database enumeration is unavailable.");
    if (!signal) return factory.databases();
    const canceled = Promise.withResolvers();
    const abort = () => canceled.reject(signal.reason);
    signal.addEventListener("abort", abort, {once:true});
    try { return await Promise.race([canceled.promise, (async () => factory.databases())()]); }
    finally { signal.removeEventListener("abort", abort); }
}

export async function listProfileDatabases(basePath, profileId, {signal} = {}) {
    // Every catalog entry must have a name before the inventory can prove ownership or absence.
    checkProfileId(profileId);
    const databases = await listIndexedDBDatabases({signal});
    const names = new Set();
    for (const database of databases) {
        signal?.throwIfAborted();
        const name = database?.name;
        if (typeof name !== "string") throw new Error("IndexedDB database enumeration did not report every name.");
        if (profileDatabaseOwner(name, basePath) === profileId) names.add(name);
    }
    signal?.throwIfAborted();
    return [...names].sort();
}
