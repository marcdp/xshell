import {checkProfileId, DEFAULT_PROFILE} from "./profile-id.js";
import {normalizeUrlPrefix} from "./urls.js";

const moduleIdPattern = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;

function mountPrefix(basePath) {
    return `xshell:installed-modules:${encodeURIComponent(normalizeUrlPrefix(basePath).slice(0, -1))}:`;
}

export function moduleSelectionKey(basePath, rootId, profileId = DEFAULT_PROFILE) {
    // The original key is reserved for Default, preserving its committed and pending selections in place.
    checkProfileId(profileId);
    if (typeof rootId !== "string" || !moduleIdPattern.test(rootId)) throw new TypeError("Invalid root module ID.");
    return mountPrefix(basePath) + rootId + (profileId === DEFAULT_PROFILE ? "" : `@${profileId}`);
}

export function withModuleSelectionLock(key, operation) {
    // Serialize the compare-and-write across tabs. Read-only startup needs no lock.
    const locks = globalThis.navigator?.locks;
    if (typeof locks?.request !== "function") throw new Error("Changing installed modules requires Web Locks in a supported browser and secure context.");
    return locks.request(key, operation);
}

export function removeProfileModuleSelections(basePath, profileId) {
    // Called under exclusive profile admission after marking the profile deleting.
    checkProfileId(profileId);
    if (profileId === DEFAULT_PROFILE) throw new Error("Default module selections cannot be removed with a profile.");
    const storage = globalThis.localStorage;
    const prefix = mountPrefix(basePath);
    const keys = [];
    for (const key of Object.keys(storage)) {
        if (!key.startsWith(prefix)) continue;
        const [rootId] = key.slice(prefix.length).split("@", 1);
        if (moduleIdPattern.test(rootId) && key === moduleSelectionKey(basePath, rootId, profileId)) keys.push(key);
    }
    for (const key of keys) storage.removeItem(key);
}
