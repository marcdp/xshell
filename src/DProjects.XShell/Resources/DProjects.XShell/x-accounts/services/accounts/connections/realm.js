// HTTP and HTTPS Connection realm normalization and matching.
function parseTarget(value, realm) {
    // Check the original spelling before URL can normalize ambiguous delimiters.
    if (typeof value !== "string" || !/^https?:\/\/[^/?#\\\s]+/i.test(value) || /[\x00-\x20\x7f]/.test(value)) {
        throw new TypeError("Connections require an absolute HTTP or HTTPS URL without unencoded whitespace.");
    }
    const [path] = value.split(/[?#]/, 1);
    if (path.includes("\\") || path.split("/")[2].includes("@") || value.includes("#") || (realm && value.includes("?"))) {
        throw new TypeError("Connection URLs cannot contain credentials, fragments, ambiguous paths or a query in a realm.");
    }
    const pathStart = path.indexOf("/", path.indexOf("://") + 3);
    const rawPath = pathStart === -1 ? "" : path.slice(pathStart);
    if (/;|\/{2,}|%(?![\da-f]{2})|%(?:[01][\da-f]|23|25|2f|3b|3f|5c|7f)/i.test(rawPath)) {
        throw new TypeError("Connection URL has an ambiguous or unsupported path.");
    }
    // Disallow escaped unreserved characters that a server could route as a different literal path.
    if ([...rawPath.matchAll(/%([\da-f]{2})/gi)].some(([, hex]) => /[\w.~\-]/u.test(String.fromCharCode(parseInt(hex, 16))))) {
        throw new TypeError("Connection URL has an ambiguous or unsupported path.");
    }
    try {
        decodeURI(rawPath);
        const url = new URL(value);
        // Do not turn alternate IPv4 spellings or escaped hostnames into an HTTP loopback exception.
        if (url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname) &&
            !/^(?:localhost|127\.0\.0\.1)(?::\d+)?$/i.test(path.split("/")[2])) {
            throw new TypeError("Invalid HTTP loopback host.");
        }
        url.pathname = url.pathname.replace(/%[\da-f]{2}/gi, escape => escape.toUpperCase());
        return url;
    }
    catch { throw new TypeError("Connection URL has an invalid origin or path encoding."); }
}

export function normalizeRealm(realm) {
    // Keep a canonical origin and path for matching and storage.
    const url = parseTarget(realm, true);
    return url.origin + url.pathname.replace(/\/$/, "") + "/";
}

export default normalizeRealm;

export function checkRealmTransport(realm, allowHttpLocalhost) {
    // When the transport policy allows loopback HTTP, only localhost and 127.0.0.1 qualify.
    const {protocol, hostname} = new URL(realm);
    if (protocol !== "https:" && !(protocol === "http:" && allowHttpLocalhost && (hostname === "localhost" || hostname === "127.0.0.1"))) {
        throw new TypeError("This Connection provider requires an HTTPS realm.");
    }
}

export function requestTarget(url) { return parseTarget(url, false); }

export function matchesRealm(target, realm) {
    // Match the exact origin (including scheme) and case-sensitive whole path segments.
    const {origin, pathname} = new URL(realm);
    return target.origin === origin && (target.pathname === pathname.slice(0, -1) || target.pathname.startsWith(pathname));
}
