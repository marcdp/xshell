import {checkProfileId, DEFAULT_PROFILE} from "../services/profiles/id.js";
import {normalizeUrlPrefix} from "./urls.js";

export function indexedDBName(service, prefix, profileId = DEFAULT_PROFILE) {
    // Keep service identifiers out of the application path and profile suffix syntax.
    checkProfileId(profileId);
    if (typeof service !== "string" || !service.trim() || /[:@/]/u.test(service)) {
        throw new TypeError("Database service must be a nonblank string without '/', ':', or '@'.");
    }

    return storageName(service, prefix, profileId, /[%:@]/gu);
}
export function opfsDirectoryName(basePath, profileId = DEFAULT_PROFILE) {
    // Keep the entire normalized mount in one filesystem segment.
    return storageName("opfs", basePath, checkProfileId(profileId), /[%:@/\\<>|"*?\x00-\x1F\x7F]/gu);
}
function storageName(service, prefix, profileId, reserved) {
    // Escape the normalized pathname in one pass so literal separators cannot alias existing URL escapes.
    const path = normalizeUrlPrefix(prefix).slice(0, -1).replace(reserved, char =>
        "%" + char.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0"));
    const name = `${path ? path + ":" : ""}xshell-${service}`;
    return profileId === DEFAULT_PROFILE ? name : `${name}@${profileId}`;
}
export function tabProfileKey(basePath) {
    return indexedDBName("profile", basePath);
}
export function lastActiveProfileKey(basePath) {
    return indexedDBName("profile-last-active", basePath);
}
export function profileLifecycleName(basePath, id) {
    return `xshell:profile-lifecycle:${encodeURIComponent(normalizeUrlPrefix(basePath))}:${checkProfileId(id)}`;
}
export function historicalProfileLogName(basePath, id, name) {
    if (checkProfileId(id) === DEFAULT_PROFILE) throw new Error("Historical Default custom logs are not profile-owned.");
    // Reconstruct a store recorded before custom log configuration was removed.
    const resource = name.replace(/[%@\u0000-\u001F\u007F\uD800-\uDFFF]/gu, char =>
        "%" + char.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0"));
    return `:logs:${indexedDBName("logs", basePath)}:${resource}@${id}`;
}
