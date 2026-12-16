import {DEFAULT_PROFILE, validProfileId} from "./id.js";
import {lastActiveProfileKey, profileLifecycleName, tabProfileKey} from "../../utils/storage-names.js";
import ProfilesRegistry, {profileDefinition} from "./registry.js";

const tabError = "Unable to remember the profile for this tab. Allow this site to use Session Storage and try again.";

export function activeProfileId(services) {
    // Services without the Profiles registration use Default storage.
    return activeProfile(services)?.id ?? DEFAULT_PROFILE;
}

export function activeProfile(services) {
    // Return the admitted snapshot in one read for consumers that also need its private lifetime.
    if (services?.has?.("profiles")) return services.resolve("profiles").current;
}

export function requireUsableProfile(value) {
    if (!value || value.status) throw new Error("Profile does not exist or is being removed.");
    return value;
}

export function checkProfileCoordination(id) {
    if (id !== DEFAULT_PROFILE && typeof globalThis.navigator?.locks?.request !== "function") {
        throw new Error("Non-default profiles require Web Locks. Use a supported browser in a secure context.");
    }
}

export function withProfileLock(basePath, id, mode, operation) {
    // Never queue admission or a user action indefinitely behind storage cleanup or an active document.
    return navigator.locks.request(profileLifecycleName(basePath, id), {mode, ifAvailable:true}, lock => {
        if (!lock) throw new Error("Profile is in use by another XShell tab or removal is in progress. Close other tabs using it or wait for cleanup.");
        return operation();
    });
}

function readTabProfile(key) {
    try { return globalThis.sessionStorage.getItem(key); }
    catch (cause) { throw new Error(tabError, {cause}); }
}

function readLastActiveProfile(basePath) {
    // Inheritance is optional; do not hide failures from profile validation or admission.
    try { return globalThis.localStorage.getItem(lastActiveProfileKey(basePath)); }
    catch { return null; }
}

export function writeTabProfile(key, id) {
    // Refuse to continue if Session Storage cannot retain the requested selection.
    try {
        globalThis.sessionStorage.setItem(key, id);
        if (globalThis.sessionStorage.getItem(key) !== id) throw new Error("Session Storage did not retain the selection.");
    } catch (cause) { throw new Error(tabError, {cause}); }
}

function recordUse(registry, id) {
    // Recheck the record after acquiring admission; another tab may have retired it in the meantime.
    return registry.edit(id, (value, store) => {
        if (!value || value.status) return null;
        const now = new Date().toISOString();
        if (value.lastUsedAt !== null && Date.parse(value.lastUsedAt) >= Date.parse(now)) return profileDefinition(value);
        const record = {...value, lastUsedAt:now};
        store.put(record);
        return profileDefinition(record);
    });
}

async function admitProfile(registry, basePath, id) {
    // Default keeps its legacy storage behavior and cannot be removed.
    if (id === DEFAULT_PROFILE) return requireUsableProfile(await recordUse(registry, id));
    checkProfileCoordination(id);

    // Keep admission for the document's lifetime, including while it rests in the back-forward cache.
    const ready = Promise.withResolvers();
    void withProfileLock(basePath, id, "shared", async () => {
        const profile = await recordUse(registry, id);
        ready.resolve(profile);
        if (profile) await new Promise(() => {});
    }).catch(ready.reject);
    return ready.promise;
}

export async function initializeProfile(basePath) {
    // Registry errors are fatal; only missing, deleting or retired profiles allow fallback.
    const registry = new ProfilesRegistry(basePath);
    await registry.ensureDefault();
    const key = tabProfileKey(basePath);
    const tryAdmit = async id => {
        if (!validProfileId(id)) return null;
        if (id !== DEFAULT_PROFILE) {
            // Reject unavailable records before requesting a lock, including ones being cleaned up under an exclusive lock.
            const value = await registry.get(id);
            if (!value || value.status) return null;
        }
        return admitProfile(registry, basePath, id);
    };

    // A usable tab selection wins without reading the application-wide hint.
    const tab = readTabProfile(key);
    const profile = await tryAdmit(tab) ?? await tryAdmit(readLastActiveProfile(basePath)) ??
        await admitProfile(registry, basePath, DEFAULT_PROFILE);
    if (profile.id !== tab) writeTabProfile(key, profile.id);
    return Object.freeze({key, profile});
}
