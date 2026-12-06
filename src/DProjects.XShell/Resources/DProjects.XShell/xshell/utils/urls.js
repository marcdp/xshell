import {checkProfileId, DEFAULT_PROFILE} from "./profile-id.js";

// consts
export const HASH_PREFIX = "#!";

// class
export function absolutizeUrl(url) {
    if (url.startsWith("/")) url = window.location.origin + url;
    return url;
}
export function resolveAppUrl(value, appBaseUrl) {
    // resolve the logical application namespace without allowing traversal above its root
    const logicalRoot = new URL("https://xshell-app.invalid/__xshell_app_root__/");
    const authored = value.substring(4).trim().replace(/^\/+/, "");
    const logicalUrl = new URL(authored, logicalRoot);
    if (logicalUrl.origin !== logicalRoot.origin || !logicalUrl.pathname.startsWith(logicalRoot.pathname)) {
        throw new Error(`Application URL '${value}' escapes the application root.`);
    }
    const relative = logicalUrl.pathname.substring(logicalRoot.pathname.length) + logicalUrl.search + logicalUrl.hash;
    return new URL(relative, appBaseUrl).href;
}
export function normalizeUrlPrefix(value) {
    // Normalize a URL or path to one encoded-path-preserving prefix with boundary slashes.
    const pathname = new URL(value || "/", "https://xshell-prefix.invalid/").pathname;
    const innerPath = pathname.replace(/^\/+|\/+$/g, "");
    return innerPath ? `/${innerPath}/` : "/";
}
export function matchesPathPrefix(path, prefix) {
    // Match a complete path segment, or the prefix itself.
    return Boolean(prefix) && (path === prefix || path.startsWith(prefix + "/"));
}
export function moduleResourcePath(path, modulePath) {
    // Strip the resolved module asset prefix and any URL suffix from an owned resource.
    const pathname = path?.split(/[?#]/, 1)[0];
    return pathname && pathname !== modulePath && matchesPathPrefix(pathname, modulePath) ? pathname.slice(modulePath.length) : undefined;
}
export function moduleOperationId(type, directory, {resourceDefinition, resourcePath, resource, resourceName}) {
    // Qualified operation rules can point at the operation directory while inventory rules point at the module root.
    const {moduleId, modulePath} = resourceDefinition;
    const path = moduleResourcePath(resourcePath, modulePath);
    const prefix = modulePath?.endsWith(`/${directory}`) ? "/" : `/${directory}/`;
    const locator = resource?.split(/[?#]/, 1)[0].slice(type.length + 1) ?? resourceName?.split(/[?#]/, 1)[0];
    const qualifiedPrefix = `${moduleId}:`;
    const name = path?.startsWith(prefix) ? path.slice(prefix.length).replace(/\.js$/, "")
        : locator?.startsWith(qualifiedPrefix) ? locator.slice(qualifiedPrefix.length) : locator;
    return name && !name.startsWith("/") ? qualifiedPrefix + name : undefined;
}
export const profileLogStorage = Symbol("profileLogStorage");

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
export function preferredProfileKey(basePath) {
    return indexedDBName("profile", basePath);
}
export function lastActiveProfileKey(basePath) {
    return indexedDBName("profile-last-active", basePath);
}
export function profileLifecycleName(basePath, id) {
    return `xshell:profile-lifecycle:${encodeURIComponent(normalizeUrlPrefix(basePath))}:${checkProfileId(id)}`;
}
export function customProfileLogName(basePath, id, name) {
    checkProfileId(id);
    if (id === DEFAULT_PROFILE) {
        // Raw names cannot alias generated storage at any mount, even in a different profile.
        if (name.startsWith(":logs:") || /^(?:\/[^:@]+:)?xshell-/u.test(name)) {
            throw new Error("Custom log database name uses a reserved XShell namespace. Omit databaseName for standard logs or choose another name.");
        }
        return name;
    }

    // Keep ordinary names readable; escape @, percent signs, and unsafe code units without losing the configured identity.
    const resource = name.replace(/[%@\u0000-\u001F\u007F\uD800-\uDFFF]/gu, char =>
        "%" + char.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0"));
    return `:logs:${indexedDBName("logs", basePath)}:${resource}@${id}`;
}
export function activeProfileId(services) {
    // Services without the Profiles registration use Default storage.
    return services?.has?.("profiles") ? services.resolve("profiles").current.id : DEFAULT_PROFILE;
}
export function combineUrls(a, b) {
    if (a.indexOf("?") != -1) a = a.substring(0, a.indexOf("?"));
    if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(b)) return b;
    if (b.startsWith("/")) {
        if (a.indexOf("://") != -1) {
            let i = a.indexOf("/", a.indexOf("://") + 3);
            if (i != -1) a = a.substring(0, i);
            return a + b;
        }
        return b;
    } else if (b.startsWith("./") || b==".") {
        if (a.endsWith("/")) {
            a = a.substring(0, a.length - 1);
        } else if (a.length > 0) {
            a = a.substring(0, a.lastIndexOf("/"));
        }
        return a + b.substring(1);
    } else if (b.startsWith("../")) {
        if (a.endsWith("/")) {
            a = a.substring(0, a.length - 1);
        } else if (a.length > 0) {
            a = a.substring(0, a.lastIndexOf("/"));
        }
        let result = a + "/" + b;
        if (result.startsWith("/")) {
            const normalizedUrl = new URL(result, window.location.origin);
            result = normalizedUrl.pathname;
        } else {
            result = (new URL(result)).toString();
        }
        return result;
    } else {
        if (a.endsWith("/")) { 
            //empty
        } else if (a.indexOf("/") != -1) {
            a = a.substring(0, a.lastIndexOf("/") + 1);
        }
        return a + b;
    }
};

