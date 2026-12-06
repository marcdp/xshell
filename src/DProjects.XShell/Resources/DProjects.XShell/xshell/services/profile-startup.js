import {checkProfileId, DEFAULT_PROFILE, validProfileId} from "../utils/profile-id.js";
import {lastActiveProfileKey, preferredProfileKey, profileLifecycleName} from "../utils/urls.js";
import ProfilesRegistry, {profileDefinition} from "./profiles-registry.js";

const tabError = "Unable to remember the profile for this tab. Allow this site to use Session Storage and try again.";
const selectionError = "Unable to access the preferred profile. Allow this site to use Local Storage and try again.";

export function readPreferredProfile(key) {
    try { return globalThis.localStorage.getItem(key); }
    catch (cause) { throw new Error(selectionError, {cause}); }
}

export function withProfileSelection(key, operation) {
    const locks = globalThis.navigator?.locks;
    return typeof locks?.request === "function" ? locks.request(`xshell:profile-selection:${key}`, operation) : operation();
}

export async function repairPreferredProfile(key, previous) {
    // Do not erase a newer preference made by another participating tab.
    try {
        await withProfileSelection(key, () => {
            if (readPreferredProfile(key) === previous) globalThis.localStorage.removeItem(key);
        });
    } catch { /* An unavailable profile cannot be admitted even if repair is unavailable. */ }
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

function writeTabProfile(key, id) {
    // Restore absence as absence, and verify that the browser remembered the requested value.
    try {
        if (id === null) globalThis.sessionStorage.removeItem(key);
        else globalThis.sessionStorage.setItem(key, id);
        if (readTabProfile(key) !== id) throw new Error(tabError);
    } catch (cause) { throw new Error(tabError, {cause}); }
}

export function persistProfileSelection(key, id) {
    // The caller holds the preference lock. Save the tab first and undo it if the preference cannot be saved.
    const previousTab = readTabProfile(key);
    const previousPreferred = readPreferredProfile(key);
    let preferredWritten = false;
    try {
        writeTabProfile(key, id);
        try {
            globalThis.localStorage.setItem(key, id);
            preferredWritten = true;
            if (readPreferredProfile(key) !== id) throw new Error(selectionError);
        } catch (cause) { throw new Error(selectionError, {cause}); }
    } catch (error) {
        const failed = [];
        try {
            if (readTabProfile(key) !== previousTab) writeTabProfile(key, previousTab);
        } catch { failed.push("Session Storage"); }
        if (preferredWritten) try {
            // Do not write back if persistence was a no-op or a nonparticipating client replaced it.
            if (readPreferredProfile(key) === id && previousPreferred !== id) {
                if (previousPreferred === null) globalThis.localStorage.removeItem(key);
                else globalThis.localStorage.setItem(key, previousPreferred);
                if (readPreferredProfile(key) !== previousPreferred) throw new Error(selectionError);
            }
        } catch { failed.push("Local Storage"); }
        if (failed.length) {
            throw new Error(`The profile was not switched. Restore '${key}' in this site's ${failed.join(" and ")} before reloading this tab.`, {cause:error});
        }
        throw error;
    }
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

export async function initializeProfile(basePath, checkCompatibility = () => {}) {
    // Registry errors are fatal; only missing, deleting or retired profiles allow fallback.
    const registry = new ProfilesRegistry(basePath);
    await registry.ensureDefault();
    const key = preferredProfileKey(basePath);
    const tryAdmit = async id => {
        if (!validProfileId(id)) return null;
        const value = await registry.get(checkProfileId(id));
        if (!value || value.status) return null;
        checkCompatibility(id);
        return admitProfile(registry, basePath, id);
    };

    // A usable tab selection wins over both application-wide choices without reading them.
    const tab = readTabProfile(key);
    let profile = await tryAdmit(tab);
    if (!profile) {
        if (tab !== null) writeTabProfile(key, null);
        profile = await tryAdmit(readLastActiveProfile(basePath));
        if (!profile) {
            const preferred = readPreferredProfile(key);
            profile = await tryAdmit(preferred);
            if (!profile) {
                if (preferred !== null) await repairPreferredProfile(key, preferred);
                profile = await admitProfile(registry, basePath, DEFAULT_PROFILE);
            }
        }
        writeTabProfile(key, profile.id);
    }
    return Object.freeze({key, profile});
}
