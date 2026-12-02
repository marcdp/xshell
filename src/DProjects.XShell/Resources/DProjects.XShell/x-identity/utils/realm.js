function parseTarget(value, allowInsecureLocalhost, isRealm) {
    // Require a hierarchical absolute URL before letting URL normalize its origin and path.
    if (typeof value !== "string" || !/^https?:\/\/[^/?#\\\s]+/i.test(value) || /[\x00-\x20\x7f]/.test(value)) {
        throw new TypeError("Identity URLs must be absolute HTTP(S) URLs without unencoded whitespace.");
    }
    const [path] = value.split(/[?#]/, 1);
    if (path.includes("\\") || path.split("/")[2].includes("@") || value.includes("#") || (isRealm && value.includes("?"))) {
        throw new TypeError("Identity URLs cannot contain credentials, fragments, ambiguous paths or a query in a realm.");
    }
    const url = new URL(value);
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (url.protocol !== "https:" && !(allowInsecureLocalhost && url.protocol === "http:" && loopback)) {
        throw new TypeError("Identity URLs require HTTPS unless loopback HTTP is explicitly enabled.");
    }

    // Refuse ambiguous routes that an intermediary or origin might decode into different path boundaries.
    const pathStart = path.indexOf("/", path.indexOf("://") + 3);
    const rawPath = pathStart === -1 ? "" : path.slice(pathStart);
    if (/;|\/{2,}|%(?![\da-f]{2})|%(?:[01][\da-f]|23|25|2f|3b|3f|5c|7f)/i.test(rawPath)) {
        throw new TypeError("Identity URL has an ambiguous or unsupported path.");
    }
    try { decodeURI(rawPath); }
    catch { throw new TypeError("Identity URL has an ambiguous or unsupported path encoding."); }
    return url;
}

export function normalizeRealm(realm, allowInsecureLocalhost) {
    // Canonicalize a non-root realm with one trailing slash for persistence and duplicate checks.
    const url = parseTarget(realm, allowInsecureLocalhost, true);
    return url.origin + url.pathname.replace(/\/$/, "") + "/";
}

export function requestTarget(url, allowInsecureLocalhost) {
    return parseTarget(url, allowInsecureLocalhost, false);
}

export function matchesRealm(target, realm) {
    // Retain path case and encoded segments while requiring an exact origin and a whole path segment.
    const {origin, pathname} = new URL(realm);
    return target.origin === origin && (target.pathname === pathname.slice(0, -1) || target.pathname.startsWith(pathname));
}
