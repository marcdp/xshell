// Cooperative IndexedDB admission within a browser storage partition.
// Keep physical database lock names unchanged so earlier Vault workers also block replacement.

import {identityGenerationName, identityLifecycleName} from "./identity.js";
import {indexedDBName} from "./storage-names.js";

const channelName = name => "xshell:storage-maintenance:" + name;
const preparationTimeout = 5000;
const identityMaintenance = new WeakMap();

export function requireIdentityMaintenance(admission, database) {
    // The opaque admission only covers the exact Identity database while its maintenance callback is active.
    const admitted = identityMaintenance.get(admission);
    if (!admitted || admitted !== database) throw new Error("Exclusive Identity database maintenance is required.");
}

export function maintainIdentityStorage(basePath, profileId, signal, operation, prepareFailed) {
    // Derive both barriers from one admitted scope before issuing a permit for the registry write.
    const barriers = profileStorageBarriers(basePath, profileId);
    return maintainStorage([], signal, async () => {
        const admission = {};
        identityMaintenance.set(admission, barriers.identities);
        try { return await operation(admission); }
        finally { identityMaintenance.delete(admission); }
    }, prepareFailed, barriers);
}

export function maintainProfileStorage(basePath, profileId, names, operation, prepareFailed) {
    // Keep generation barriers even when the catalog does not yet contain their databases.
    const accounts = indexedDBName("accounts", basePath, profileId);
    return maintainStorage([...names, accounts], undefined, operation, prepareFailed, profileStorageBarriers(basePath, profileId));
}

function profileStorageBarriers(basePath, profileId) {
    // Preserve the established Vault worker and Identity lifecycle protocols during Profile maintenance.
    return {vault:indexedDBName("vault", basePath, profileId), identities:indexedDBName("identities", basePath, profileId)};
}

export function storageMaintenanceAvailable() {
    const locks = globalThis.navigator?.locks;
    return typeof locks?.request === "function" && typeof locks?.query === "function" && typeof globalThis.BroadcastChannel === "function" &&
        typeof globalThis.AbortSignal?.any === "function" && typeof globalThis.AbortSignal?.timeout === "function";
}

export function useStorage(name, operation, {signal, required = false} = {}) {
    // Stateless consumers hold shared admission until their transaction settles.
    const locks = globalThis.navigator?.locks;
    if (typeof locks?.request === "function") return locks.request(name, {mode:"shared", signal}, operation);
    if (required) throw new Error("Storage coordination requires Web Locks in a supported browser and secure context.");
    return operation();
}

export function watchStorageMaintenance(name, stop) {
    // A broadcast is a hint. Check that maintenance is actually queued before closing a live owner.
    if (typeof globalThis.BroadcastChannel !== "function" || typeof globalThis.navigator?.locks?.query !== "function") return () => {};
    const channel = new BroadcastChannel(channelName(name));
    let checking = false, watching = true;
    channel.onmessage = async event => {
        if (event.data !== "prepare" || checking) return;
        checking = true;
        try {
            const {pending} = await navigator.locks.query();
            if (watching && pending.some(lock => lock.name === name && lock.mode === "exclusive")) stop();
        } catch { /* Without verification the owner keeps its lock and maintenance times out. */ }
        finally { checking = false; }
    };
    return () => { watching = false; channel.close(); };
}

export function deleteDatabase(name, onBlocked) {
    // A blocked request cannot be canceled. Keep awaiting its real outcome under the maintenance locks.
    return new Promise((resolve, reject) => {
        const request = globalThis.indexedDB.deleteDatabase(name);
        request.onblocked = onBlocked;
        request.onsuccess = resolve;
        request.onerror = () => reject(request.error ?? new Error("IndexedDB deletion failed."));
    });
}

export async function maintainStorage(names, signal, operation, prepareFailed, {vault, identities} = {}) {
    // Queue the Vault generation barrier before taking any lock the draining worker can need.
    const failure = new AbortController();
    const preparation = AbortSignal.any([AbortSignal.timeout(preparationTimeout), failure.signal, ...(signal ? [signal] : [])]);
    let ready = false;
    const priority = [...(vault ? [vault] : []),
        ...(identities ? [identityGenerationName(identities), identityLifecycleName(identities), identities] : [])];
    const queue = [...new Set([...priority, ...[...names].sort()])];
    async function acquire(index) {
        preparation.throwIfAborted();
        if (index === queue.length) { ready = true; return operation(); }
        const name = queue[index];
        const channel = new BroadcastChannel(channelName(name));
        let retry;
        try {
            const pending = navigator.locks.request(name, {mode: "exclusive", signal: preparation}, async () => {
                clearInterval(retry);
                channel.close();
                return acquire(index + 1);
            });
            // An owner may be starting up as the first notification is sent.
            const notify = () => {
                try { channel.postMessage("prepare"); } catch { failure.abort(); }
            };
            retry = setInterval(notify, 200);
            notify();
            return await pending;
        } finally {
            clearInterval(retry);
            channel.close();
        }
    }
    try { return await acquire(0); }
    catch (error) {
        if (ready || signal?.aborted) throw error;
        throw prepareFailed();
    } finally { failure.abort(); }
}
