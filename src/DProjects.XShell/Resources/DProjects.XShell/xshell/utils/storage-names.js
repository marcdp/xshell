import {checkProfileId, DEFAULT_PROFILE, validProfileId} from "../services/profiles/id.js";
import {normalizeUrlPrefix} from "./urls.js";

const databasePathReserved = /[%:@]/gu;
// Worker scope segments are URI-encoded, including hyphens, and joined with literal hyphens.
const rootWorkerDatabase = /^xshell-(?:(?:[\w.!~*'()]|%[0-9A-F]{2})+-)*xshell-sw(?![\s\S])/u;

export function indexedDBName(service, prefix, profileId = DEFAULT_PROFILE) {
    // Keep service identifiers out of the application path and profile suffix syntax.
    checkProfileId(profileId);
    if (!validDatabaseService(service)) {
        throw new TypeError("Database service must be a nonblank string without '/', ':', or '@'.");
    }

    return storageName(service, prefix, profileId, databasePathReserved);
}
export function profileDatabaseOwner(name, basePath) {
    // Parse only this mount's exact namespace. An explicit Default suffix is never canonical.
    if (typeof name !== "string") return null;
    const prefix = storagePrefix(basePath, databasePathReserved);
    if (name.startsWith(prefix)) {
        const [service, profileId, extra] = name.slice(prefix.length).split("@");
        if (!validDatabaseService(service) || extra !== undefined) return null;
        if (profileId !== undefined) return profileId !== DEFAULT_PROFILE && validProfileId(profileId) ? profileId : null;

        // The application registry and Service Worker state are shared infrastructure.
        if (service === "profiles" || (prefix === "xshell-" && (service === "sw" || rootWorkerDatabase.test(name)))) return null;
        return DEFAULT_PROFILE;
    }

    // Historical custom logs encode a separate application namespace and always name a non-default Profile.
    const historicalPrefix = historicalLogPrefix(prefix);
    if (!name.startsWith(historicalPrefix)) return null;
    const [resource, profileId, extra] = name.slice(historicalPrefix.length).split("@");
    if (extra !== undefined || profileId === DEFAULT_PROFILE || !validProfileId(profileId)) return null;
    const decoded = resource.replace(/%(D[89A-F][0-9A-F]{2}|[0-9A-F]{2})/gu, (_, code) => String.fromCharCode(parseInt(code, 16)));
    return decoded.trim() && escapeHistoricalLogResource(decoded) === resource ? profileId : null;
}
export function opfsDirectoryName(basePath, profileId = DEFAULT_PROFILE) {
    // Keep the entire normalized mount in one filesystem segment.
    return storageName("opfs", basePath, checkProfileId(profileId), /[%:@/\\<>|"*?\x00-\x1F\x7F]/gu);
}
function storageName(service, prefix, profileId, reserved) {
    const name = storagePrefix(prefix, reserved) + service;
    return profileId === DEFAULT_PROFILE ? name : `${name}@${profileId}`;
}
function storagePrefix(prefix, reserved) {
    // Escape the normalized pathname in one pass so literal separators cannot alias existing URL escapes.
    const path = normalizeUrlPrefix(prefix).slice(0, -1).replace(reserved, char =>
        "%" + char.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0"));
    return `${path ? path + ":" : ""}xshell-`;
}
function validDatabaseService(service) {
    return typeof service === "string" && Boolean(service.trim()) && !/[:@/]/u.test(service);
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
    return `${historicalLogPrefix(storagePrefix(basePath, databasePathReserved))}${escapeHistoricalLogResource(name)}@${id}`;
}
function historicalLogPrefix(prefix) {
    return `:logs:${prefix}logs:`;
}
function escapeHistoricalLogResource(name) {
    return name.replace(/[%@\u0000-\u001F\u007F\uD800-\uDFFF]/gu, char =>
        "%" + char.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0"));
}
