// The host and the framework negotiate this interface before Profile admission.
export const bootstrapVersion = 10;

function showBootstrapError(error, safeMode, rolledBack, appBasePath) {
    const render = () => {
        // Offer safe mode from the current route or directly from the application mount.
        console.error("XShell bootstrap failed:", error);
        const container = document.createElement("main");
        const title = document.createElement("h1");
        const message = document.createElement("pre");
        title.textContent = "Application failed to start";
        message.textContent = error?.message || String(error);
        container.append(title, message);
        if (rolledBack) {
            const recovery = document.createElement("p");
            recovery.textContent = "The module change was rolled back, but the previous selection could not start.";
            container.append(recovery);
        }
        if (!safeMode) {
            const link = document.createElement("a");
            link.href = safeModeUrl(location.href, true);
            link.textContent = "Start in safe mode";
            container.append(link);
        }
        const home = new URL(safeModeUrl(location.href, true));
        home.pathname = appBasePath + "/";
        home.searchParams.delete("nav");
        home.hash = "";
        if (home.href !== location.href && home.href !== safeModeUrl(location.href, true)) {
            const link = document.createElement("a");
            link.href = home.href;
            link.textContent = "Start safe mode at application home";
            container.append(" ", link);
        }
        document.body.replaceChildren(container);
    };
    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", render, { once: true });
    } else {
        render();
    }
}

function showStartupNotice(safeMode, rolledBack) {
    // Keep recovery visible even in applications without the Preferences Page open.
    const notice = document.createElement("aside");
    notice.className = "xshell-startup-notice";
    notice.setAttribute("role", "status");
    if (safeMode) {
        const link = document.createElement("a");
        link.href = safeModeUrl(location.href, false);
        link.textContent = "Exit safe mode";
        link.addEventListener("click", () => { link.href = safeModeUrl(location.href, false); });
        notice.append("XShell is running in safe mode. ", link);
    } else if (rolledBack) {
        const dismiss = document.createElement("button");
        dismiss.textContent = "Dismiss";
        dismiss.addEventListener("click", () => notice.remove());
        notice.append("The module change failed. XShell restored the previous selection. ", dismiss);
    }
    const stylesheet = new CSSStyleSheet();
    stylesheet.replaceSync(`.xshell-startup-notice {
        position:fixed; z-index:2147483647; inset:auto 1rem 1rem auto; max-width:calc(100% - 2rem);
        padding:.5rem .75rem; border:1px solid; border-radius:.25rem; background:Canvas; color:CanvasText;
    }`);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, stylesheet];
    document.body.append(notice);
}


// repositories
const moduleIdPattern = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*(?![\s\S])/;
const stableVersionPattern = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?![\s\S])/;
const generationHashPattern = /^[0-9a-f]{64}(?![\s\S])/;
const bootstrapArchivePattern = /^bootstrap\.[a-z][a-z0-9]*(?:-[a-z0-9]+)*\.zip(?![\s\S])/;
function isValidRequirement(requirement) {
    // Validate the selector before consulting any catalog versions.
    if (requirement === "latest") return true;
    const version = requirement[0] === "^" || requirement[0] === "~" ? requirement.slice(1) : requirement;
    return stableVersionPattern.test(version);
}

function parseModuleReference(reference, context = "module reference") {
    // Require a complete reference with a canonical ID and supported selector.
    const match = typeof reference === "string" && /^module:([^:]+):([^:]*)(?![\s\S])/.exec(reference);
    if (!match || !moduleIdPattern.test(match[1])) throw new Error(`Invalid ${context}: ${JSON.stringify(reference)}`);
    if (!isValidRequirement(match[2])) throw new Error(`Invalid version requirement in ${context}: ${JSON.stringify(reference)}`);
    return { id: match[1], version: match[2] };
}

function validateDependencyEntries(entries, context) {
    // Require canonical references whose IDs match their dependency keys.
    for (const [id, reference] of entries) {
        const dependency = `dependency '${id}' of ${context}`;
        if (parseModuleReference(reference, dependency).id !== id) {
            throw new Error(`Invalid ${dependency}: ${JSON.stringify(reference)}. The reference must name the dependency module.`);
        }
    }
}

function compareVersions(a, b) {
    // Compare stable numeric parts without losing precision.
    const x = a.split(".").map(BigInt), y = b.split(".").map(BigInt);
    for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i] ? 1 : -1;
    return 0;
}

function matches(version, requirement) {
    // Apply the supported exact, latest, caret and tilde requirements.
    if (!stableVersionPattern.test(version)) return false;
    if (requirement === "latest") return true;
    if (stableVersionPattern.test(requirement)) return version === requirement;
    const operator = requirement[0], base = requirement.slice(1);
    const v = version.split(".").map(BigInt), b = base.split(".").map(BigInt);
    if (compareVersions(version, base) < 0) return false;
    if (operator === "~") return v[0] === b[0] && v[1] === b[1];
    return b[0] > 0n ? v[0] === b[0] : b[1] > 0n ? v[0] === 0n && v[1] === b[1] : v[0] === 0n && v[1] === 0n && v[2] === b[2];
}

function selectVersion(versions, requirement) {
    // Select the highest stable version matching the requested requirement.
    return Object.keys(versions).filter(version => matches(version, requirement)).sort((a, b) => compareVersions(b, a))[0];
}

// Keep catalog URL validation aligned with the self-contained host Bootstrap and worker.
const ambiguousPathEscape = /%(?![\da-f]{2})|%(?:0[\da-f]|1[\da-f]|25|2e|2f|5c|7f)/i;

function resolveRepositoryIndex(reference, baseUrl) {
    // Check the authored spelling before URL normalization can remove ambiguous escapes.
    if (typeof reference !== "string" || reference !== reference.trim() || /[\\?#\x00-\x1f\x7f-\x9f]/.test(reference) ||
        ambiguousPathEscape.test(reference) || (reference !== "index.json" && !reference.endsWith("/index.json"))) return null;
    const authority = /^(?:[a-z][a-z0-9+.-]*:|(?=\/\/))(?:\/\/([^/]*))?/i.exec(reference);
    if (authority && (!authority[1] || /[@%\s]/.test(authority[1]))) return null;

    // Apply the same rules to the resolved catalog path, including any inherited mount segments.
    const catalog = URL.parse(reference, baseUrl);
    return catalog && ["http:", "https:"].includes(catalog.protocol) && !catalog.username && !catalog.password &&
        !/[?#]/.test(catalog.href) && catalog.pathname.endsWith("/index.json") && !ambiguousPathEscape.test(catalog.pathname) ? catalog : null;
}

function resolvePublishedUrl(baseUrl, path) {
    // Encode decoded path segments once and keep the result within the generation.
    const segments = path.slice(1).split("/");
    const first = segments[0].toLowerCase();
    if (!path.startsWith("/") || !path.isWellFormed() || /%[0-9a-f]{2}/i.test(path) ||
        (first === "module.zip" && path !== "/module.zip") || (first === "index.json" && path !== "/index.json") ||
        ["index.jsonc", "manifest.json", "manifest.jsonc"].includes(first) ||
        (bootstrapArchivePattern.test(first) && path !== "/" + first) ||
        segments.some(segment => !segment || /[\\:*?"<>|#\[\]{}\x00-\x1f\x7f]|[. ]$/u.test(segment) ||
            /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:[ .]|$)/i.test(segment))) {
        throw new Error(`Invalid published artifact path: ${path}`);
    }
    const url = new URL(segments.map(encodeURIComponent).join("/"), baseUrl).href;
    if (!url.startsWith(baseUrl)) throw new Error(`Published artifact escapes its generation: ${path}`);
    return url;
}

function readGeneration(name, version, entry, repositoryUrl, repositoryPosition) {
    // Interpret the physical directory and require exactly the catalog entry properties.
    const context = `${name}@${version}`;
    const isRecord = value => value !== null && typeof value === "object" && !Array.isArray(value);
    if (!isRecord(entry)) throw new Error(`Invalid repository version entry: ${context}`);
    if (["url", "hash", "integrity", "published"].some(key => Object.hasOwn(entry, key))) {
        throw new Error(`Incompatible legacy repository index for ${context}. Regenerate the repository into a new destination or migrate its catalog.`);
    }
    const url = typeof entry.baseUrl === "string" && entry.baseUrl.endsWith("/") && !/[\\?#\s]/.test(entry.baseUrl) ?
        URL.parse(entry.baseUrl, repositoryUrl) : null;
    if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
        throw new Error(`Invalid generation baseUrl: ${context}`);
    }
    const baseUrl = url.href;
    let directory;
    try { directory = decodeURIComponent(url.pathname.split("/").at(-2)); }
    catch { throw new Error(`Invalid generation directory: ${context}`); }
    const prefix = version + ".";
    const hash = directory.startsWith(prefix) ? directory.slice(prefix.length) : "";
    if (hash !== "dev" && !generationHashPattern.test(hash)) {
        const generation = /^[0-9a-f]{16}$/.test(hash) ? "Legacy 16-character generation hash" : "Invalid generation directory";
        throw new Error(`${generation}: ${context}. Regenerate the repository from its source versions into a new destination.`);
    }
    if (!isRecord(entry.dependencies)) throw new Error(`Invalid dependencies: ${context}`);
    if (!Array.isArray(entry.files) || Object.keys(entry).length !== 3) {
        throw new Error(`Invalid file inventory: ${context}. Expected baseUrl, dependencies and files.`);
    }

    // Validate the entire physical inventory and reject duplicate and colliding paths.
    const paths = new Map(), files = new Map();
    for (const file of entry.files) {
        if (!isRecord(file) || !["path", "size", "hash"].every(key => Object.hasOwn(file, key)) ||
            Object.keys(file).length !== 3 || typeof file.path !== "string") {
            throw new Error(`Invalid file inventory entry: ${context}. Expected path, size and hash.`);
        }
        const { path, size, hash: fileHash } = file;
        if (path.startsWith("/") && ["manifest.json", "manifest.jsonc"].includes(path.slice(1).split("/")[0].toLowerCase())) {
            throw new Error(`Incompatible legacy repository index: ${context}. Regenerate the repository from migrated module indexes.`);
        }
        resolvePublishedUrl(baseUrl, path);
        if (hash === "dev" && bootstrapArchivePattern.test(path.slice(1))) {
            throw new Error(`Development cannot advertise a generated Bootstrap archive: ${context}`);
        }
        if (hash === "dev" ? size !== null || fileHash !== null : !Number.isSafeInteger(size) || size < 0 ||
            typeof fileHash !== "string" || !generationHashPattern.test(fileHash)) {
            throw new Error(`Invalid published file size or SHA-256 hash for '${path}': ${context}`);
        }
        for (let end = path.indexOf("/", 1);; end = path.indexOf("/", end + 1)) {
            const prefix = end < 0 ? path : path.slice(0, end);
            const key = prefix.toLowerCase(), existing = paths.get(key);
            if (existing && (existing.path !== prefix || existing.file || end < 0)) {
                throw new Error(`Conflicting published artifact path: ${path}`);
            }
            paths.set(key, { path: prefix, file: end < 0 });
            if (end < 0) break;
        }
        files.set(path, { size, hash: fileHash });
    }
    if (!files.has("/index.json")) throw new Error(`The file inventory must list /index.json: ${context}`);
    if (hash === "dev" ? files.has("/module.zip") : !files.has("/module.zip")) {
        throw new Error(`Invalid ZIP publication: ${context}. Only Production generations list /module.zip.`);
    }
    // Validate dependency declarations on this generation before returning the selection.
    validateDependencyEntries(Object.entries(entry.dependencies), context);
    return { name, version, hash, baseUrl, repositoryPosition, dependencies: entry.dependencies, files };
}

function matchesGeneration(a, b) {
    // Compare the file metadata by path independently of catalog ordering.
    return a.version === b.version && a.baseUrl === b.baseUrl && a.hash === b.hash && a.files.size === b.files.size &&
        [...a.files].every(([path, file]) => {
            const other = b.files.get(path);
            return other && file.hash === other.hash && file.size === other.size;
        });
}

function toIntegrity(hash) {
    // Convert the digest bytes to SRI without hashing their hexadecimal representation.
    return "sha256-" + btoa(String.fromCharCode(...hash.match(/../g).map(byte => parseInt(byte, 16))));
}

function isRepositoryWorkerSource(source, artifact, repositoryUrl) {
    // Keep the executable at its conventional path under the catalog and reject ambiguous path encodings.
    const catalog = resolveRepositoryIndex(repositoryUrl);
    return catalog !== null && !ambiguousPathEscape.test(source.pathname) && new URL(artifact, catalog).href === source.href;
}

function serviceWorkerRegistrationUrl(appBaseUrl, source, digest) {
    // Carry the physical artifact identity in the installed registration URL.
    const registration = new URL("sw.js", appBaseUrl);
    registration.searchParams.set("src", source);
    if (digest !== null) registration.searchParams.set("hash", digest);
    return registration;
}

function matchesServiceWorkerScript(scriptURL, expected, repositories) {
    // An exact canonical match also covers mutable Development workers.
    if (scriptURL === expected.href) return true;
    const digest = expected.searchParams.get("hash");
    if (!scriptURL || digest === null) return false;

    // For immutable workers, require the same delegator, canonical parameters and an authorized Production artifact.
    const src = URL.parse(scriptURL)?.searchParams.get("src");
    const source = src && URL.parse(src);
    if (!source || source.href !== src || source.protocol !== "https:" ||
        serviceWorkerRegistrationUrl(expected, src, digest).href !== scriptURL) return false;
    const match = /\/(xshell\/([^/]+)\/bootstrap\/sw\.js)$/.exec(source.pathname);
    if (!match) return false;
    const [, artifact, generation] = match;
    const separator = generation.lastIndexOf(".");
    return separator > 0 && stableVersionPattern.test(generation.slice(0, separator)) &&
        generationHashPattern.test(generation.slice(separator + 1)) &&
        repositories.some(repository => isRepositoryWorkerSource(source, artifact, repository.url));
}

async function prepareServiceWorker(framework, repositoryUrl, appBaseUrl) {
    // Pin the executable to the selected catalog's conventional framework location.
    const path = "/bootstrap/sw.js", development = framework.hash === "dev";
    const file = framework.files.get(path);
    if (!file) throw new Error(`XShell framework does not advertise the published Service Worker '${path}': ${framework.baseUrl}`);
    const source = new URL(resolvePublishedUrl(framework.baseUrl, path));
    const local = /^(?:localhost|.+\.localhost|127(?:\.\d{1,3}){3}|\[::1\])$/i.test(source.hostname);
    if (!isRepositoryWorkerSource(source, `xshell/${framework.version}.${framework.hash}${path}`, repositoryUrl) ||
        !(source.protocol === "https:" || development && local && source.protocol === "http:")) {
        throw new Error(`XShell Service Worker must be published under its selected executable repository (HTTPS required for Production): ${source.href}`);
    }
    if (development ? file.hash !== null || file.size !== null :
        typeof file.hash !== "string" || !generationHashPattern.test(file.hash) || !Number.isSafeInteger(file.size) || file.size < 0) {
        throw new Error(`Invalid XShell Service Worker inventory metadata: ${source.href}`);
    }

    // Verify readability and size before registration. The classic worker import is a separate browser request.
    const options = { redirect: "error", cache: "no-cache" };
    if (!development) options.integrity = toIntegrity(file.hash);
    try {
        const response = await fetch(source.href, options);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const bytes = await response.arrayBuffer();
        if (!development && bytes.byteLength !== file.size) throw new Error("Size does not match the repository inventory.");
    } catch (error) {
        throw new Error(`Cannot verify published XShell Service Worker: ${source.href} (${error.message})`, { cause: error });
    }

    return serviceWorkerRegistrationUrl(appBaseUrl, source.href, file.hash);
}

function readRepositoryMetadata(url, repositoryIndex) {
    // Keep descriptive metadata separate from catalog links and tolerate malformed optional fields.
    const id = typeof repositoryIndex?.id === "string" && repositoryIndex.id.trim() ? repositoryIndex.id : url;
    const repository = { id, url };
    for (const key of ["label", "description", "author", "website", "icon"]) {
        if (typeof repositoryIndex?.[key] === "string") repository[key] = repositoryIndex[key];
    }
    const tags = repositoryIndex?.tags, tagPattern = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
    repository.tags = Array.isArray(tags) && tags.every(tag => typeof tag === "string" && tagPattern.test(tag)) &&
        new Set(tags).size === tags.length ? [...tags] : [];
    return repository;
}

function readRepositorySize(catalog, position) {
    // Sum every advertised generation's physical files only when the catalog has a complete inventory.
    if (!catalog || catalog.modules.size !== Object.keys(catalog.repositoryIndex.modules).length) return null;
    let total = 0;
    try {
        for (const [id, versions] of catalog.modules) {
            for (const [version, entry] of Object.entries(versions)) {
                const generation = readGeneration(id, version, entry, catalog.url, position);
                if (generation.hash === "dev") return null;
                for (const file of generation.files.values()) total += file.size;
            }
        }
    } catch {
        // A malformed generation makes the repository total unknown.
        return null;
    }
    return Number.isSafeInteger(total) ? total : null;
}

async function loadRepositories(repositoryUrls, baseUrl, { repositoryPosition, signal } = {}) {
    // Read each distinct catalog once while retaining every configured position.
    const requests = new Map(), repositoriesByPosition = new Map();
    function fetchIndex(url) {
        if (!requests.has(url)) requests.set(url, (async () => {
            const response = await fetch(url, { signal });
            if (!response.ok) throw new Error(`HTTP ${response.status}: ${url}`);
            return response.json();
        })());
        return requests.get(url);
    }
    const isRecord = value => value !== null && typeof value === "object" && !Array.isArray(value);
    const positions = repositoryPosition === undefined ? [...repositoryUrls.keys()] : [repositoryPosition];
    const results = await Promise.allSettled(positions.map(async position => {
        const catalog = resolveRepositoryIndex(repositoryUrls[position], baseUrl);
        if (!catalog) throw new Error(`Invalid repository URL at position ${position}.`);
        const url = catalog.href;
        const repositoryIndex = await fetchIndex(url);
        if (!isRecord(repositoryIndex) || repositoryIndex.type !== "repository") {
            throw new Error(`Repository index must declare root-level type 'repository': ${url}`);
        }
        if (!isRecord(repositoryIndex?.modules)) throw new Error(`Invalid repository index: ${url}`);

        // A malformed module entry should leave the other catalog entries usable.
        const modules = new Map();
        for (const [id, descriptor] of Object.entries(repositoryIndex.modules)) {
            if (!moduleIdPattern.test(id) || !isRecord(descriptor?.versions) || Object.keys(descriptor).length !== 1) {
                console.warn(`Skipping invalid module '${id}' in repository: ${url}`);
                continue;
            }
            modules.set(id, descriptor.versions);
        }
        if (!modules.size && Object.keys(repositoryIndex.modules).length) throw new Error(`Invalid repository index: ${url}`);
        return { url, repositoryIndex, modules };
    }));
    signal?.throwIfAborted();
    results.forEach((result, index) => {
        const position = positions[index];
        if (result.status === "fulfilled") repositoriesByPosition.set(position, result.value);
        else console.warn(`Repository unavailable: ${repositoryUrls[position]}`, result.reason);
    });

    function resolveVersion(reference) {
        // Use the first repository with a compatible stable generation.
        const { id: name, version: requirement } = parseModuleReference(reference);
        for (const [repositoryPosition, repository] of repositoriesByPosition) {
            const versions = repository.modules.get(name);
            if (!versions) continue;
            const version = selectVersion(versions, requirement);
            if (!version) continue;

            return readGeneration(name, version, versions[version], repository.url, repositoryPosition);
        }
        throw new Error(`Cannot resolve module: ${reference}`);
    }
    return { repositoriesByPosition, resolveVersion, failedRepositories: results.length - repositoriesByPosition.size };
}

// Profile admission mirrors the runtime Profiles registry and its startup and storage helpers.
// Keep the IndexedDB schema, record validation, keys and Web Locks compatible with existing Profiles.
function normalizeUrlPrefix(value) {
    // Normalize a URL or path to one encoded-path-preserving prefix with boundary slashes.
    const pathname = new URL(value || "/", "https://xshell-prefix.invalid/").pathname;
    const innerPath = pathname.replace(/^\/+|\/+$/g, "");
    return innerPath ? `/${innerPath}/` : "/";
}

const DEFAULT_PROFILE = "default";
const PROFILE_ID_MAX_LENGTH = 48;

function validProfileId(id) {
    // Validate the exact supplied identity; never lowercase, trim, or rewrite it.
    return typeof id === "string" && id.length <= PROFILE_ID_MAX_LENGTH && /^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(id) && id === id.trim();
}

function checkProfileId(id) {
    if (!validProfileId(id)) throw new TypeError("Profile ID must be 1–48 lowercase ASCII letters or digits, with optional single separating hyphens.");
    return id;
}

const profileColor = /^#[0-9a-f]{6}$/i;
const incarnationPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

function validProfileColor(value) {
    // Accept exactly six RGB digits, including no trailing line break.
    return typeof value === "string" && value.length === 7 && profileColor.test(value);
}

function indexedDBName(service, prefix, profileId = DEFAULT_PROFILE) {
    // Keep service identifiers out of the application path and profile suffix syntax.
    checkProfileId(profileId);
    if (typeof service !== "string" || !service.trim() || /[:@/]/u.test(service)) {
        throw new TypeError("Database service must be a nonblank string without '/', ':', or '@'.");
    }

    return storageName(service, prefix, profileId, /[%:@]/gu);
}
function storageName(service, prefix, profileId, reserved) {
    // Escape the normalized pathname in one pass so literal separators cannot alias existing URL escapes.
    const path = normalizeUrlPrefix(prefix).slice(0, -1).replace(reserved, char =>
        "%" + char.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0"));
    const name = `${path ? path + ":" : ""}xshell-${service}`;
    return profileId === DEFAULT_PROFILE ? name : `${name}@${profileId}`;
}
function tabProfileKey(basePath) {
    return indexedDBName("profile", basePath);
}
function lastActiveProfileKey(basePath) {
    return indexedDBName("profile-last-active", basePath);
}
function profileLifecycleName(basePath, id) {
    return `xshell:profile-lifecycle:${encodeURIComponent(normalizeUrlPrefix(basePath))}:${checkProfileId(id)}`;
}

const STORE = "profiles";
const VERSION = 3;
const OPEN_TIMEOUT = 8000;
const DEFAULT = Object.freeze({id:DEFAULT_PROFILE, label:"Default", description:""});
const registryError = "Unable to access the Profiles registry. Check that this site can use IndexedDB, close older XShell tabs, and reload.";

function newProfileRecord({icon, color, ...fields}) {
    // Record creation together.
    const now = new Date().toISOString();
    return {...fields, ...(icon === undefined ? {} : {icon}), ...(color === undefined ? {} : {color}),
        createdAt:now, modifiedAt:now, lastUsedAt:null};
}

function profileDefinition({id, label, description, icon, color, createdAt, modifiedAt, lastUsedAt}) {
    // Project display metadata without exposing registry bookkeeping or adding presentation fallbacks.
    return Object.freeze({id, label, description, ...(icon === undefined ? {} : {icon}), ...(color === undefined ? {} : {color}),
        createdAt, modifiedAt, lastUsedAt});
}

function validTimestamp(value) {
    return value === null || (typeof value === "string" && Number.isFinite(Date.parse(value)));
}

function validateProfileRecord(value) {
    // A damaged record is not equivalent to a missing profile. Never open a different environment on that assumption.
    if (value === undefined) return value;
    // Expose the former built-in color as absent. Ordinary writes persist the normalized record.
    if (value?.id === DEFAULT_PROFILE && value.color === "var(--x-color-primary)") {
        const {color, ...record} = value;
        value = record;
    }
    const retired = value?.status === "retired";
    if (!validProfileId(value?.id) || (value.status !== undefined && (value.id === DEFAULT_PROFILE || !["deleting", "retired"].includes(value.status))) ||
        (!retired && (typeof value.label !== "string" || !value.label.trim() || typeof value.description !== "string" ||
            (Object.hasOwn(value, "icon") && (typeof value.icon !== "string" || !value.icon.trim())) ||
            (Object.hasOwn(value, "color") && (!validProfileColor(value.color) || value.color !== value.color.toLowerCase())) ||
            !validTimestamp(value.createdAt) || !validTimestamp(value.modifiedAt) || !validTimestamp(value.lastUsedAt))) ||
        (value.incarnation !== undefined && (value.id === DEFAULT_PROFILE || retired || typeof value.incarnation !== "string" ||
            value.incarnation.length !== 36 || !incarnationPattern.test(value.incarnation))) ||
        (value.logNames !== undefined && (value.id === DEFAULT_PROFILE || !Array.isArray(value.logNames) ||
            value.logNames.some(name => typeof name !== "string" || !name.trim())))) {
        throw new Error("The Profiles registry contains an invalid record. Restore access to a valid registry before continuing.");
    }
    return value;
}

// class
class ProfilesRegistry {
    // fields
    #name;

    // ctor
    constructor(basePath) {
        this.#name = indexedDBName("profiles", basePath);
    }

    // methods
    ensureDefault() {
        // A read/write transaction serializes concurrent initialization without overwriting existing metadata.
        return this.edit(DEFAULT_PROFILE, (value, store) => {
            if (!value) store.add(newProfileRecord(DEFAULT));
        });
    }

    get(id) {
        // Read a candidate record before acquiring admission.
        return this.#run("readonly", id, validateProfileRecord);
    }
    edit(id, operation) {
        // Validate existing data before updating the selected record.
        return this.#run("readwrite", id, (value, store) => operation(validateProfileRecord(value), store));
    }

    // methods private
    #open() {
        // A request queued behind another context may never get its own blocked event.
        return new Promise((resolve, reject) => {
            let stale = false;
            const fail = cause => {
                stale = true;
                clearTimeout(timer);
                reject(new Error(registryError, {cause}));
            };
            const timer = setTimeout(fail, OPEN_TIMEOUT);
            try {
                const request = globalThis.indexedDB.open(this.#name, VERSION);
                request.onupgradeneeded = event => {
                    // A timed-out startup must leave the registry unchanged.
                    if (stale) return request.transaction.abort();
                    if (event.oldVersion === 0) request.result.createObjectStore(STORE, {keyPath:"id"});
                    else if (event.oldVersion === 1) this.#upgrade(request.transaction.objectStore(STORE));
                };
                request.onerror = () => fail(request.error);
                request.onblocked = () => fail();
                request.onsuccess = () => {
                    // Closing a late connection prevents a previously reported failure from blocking recovery.
                    clearTimeout(timer);
                    const database = request.result;
                    if (stale) return void database.close();
                    database.onversionchange = () => database.close();
                    resolve(database);
                };
            } catch (cause) { fail(cause); }
        });
    }

    #upgrade(store) {
        // Version 1 did not record dates. Preserve metadata, cleanup status, and custom log ownership.
        const request = store.openCursor();
        request.onsuccess = () => {
            const cursor = request.result;
            if (!cursor) return;
            const value = cursor.value;
            if (value?.status !== "retired") {
                cursor.update({...value, createdAt:null, modifiedAt:null, lastUsedAt:null});
            }
            cursor.continue();
        };
    }

    async #run(mode, id, operation) {
        // Use short-lived connections and resolve only after the transaction commits.
        const database = await this.#open();
        try {
            return await new Promise((resolve, reject) => {
                let transaction, result, failure;
                try {
                    transaction = database.transaction(STORE, mode);
                    const store = transaction.objectStore(STORE);
                    if (store.keyPath !== "id" || store.autoIncrement) throw new Error("Invalid Profiles store schema.");
                    transaction.oncomplete = () => resolve(result);
                    transaction.onabort = () => reject(failure ?? new Error(registryError, {cause:transaction.error}));
                    const request = store.get(id);
                    request.onsuccess = () => {
                        try { result = operation(request.result, store); }
                        catch (error) {
                            failure = error;
                            transaction.abort();
                        }
                    };
                } catch (cause) {
                    transaction?.abort();
                    reject(new Error(registryError, {cause}));
                }
            });
        } finally { database.close(); }
    }
}

const tabError = "Unable to remember the profile for this tab. Allow this site to use Session Storage and try again.";

function requireUsableProfile(value) {
    if (!value || value.status) throw new Error("Profile does not exist or is being removed.");
    return value;
}

function checkProfileCoordination(id) {
    if (id !== DEFAULT_PROFILE && typeof globalThis.navigator?.locks?.request !== "function") {
        throw new Error("Non-default profiles require Web Locks. Use a supported browser in a secure context.");
    }
}

function withProfileLock(basePath, id, mode, operation) {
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

async function initializeProfile(basePath) {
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

// Module selection keys and compare-and-write locking mirror xshell/utils/module.js.
function mountPrefix(basePath) {
    return `xshell:installed-modules:${encodeURIComponent(normalizeUrlPrefix(basePath).slice(0, -1))}:`;
}

function moduleSelectionKey(basePath, rootId, profileId = DEFAULT_PROFILE) {
    // The original key is reserved for Default, preserving its committed and pending selections in place.
    checkProfileId(profileId);
    if (typeof rootId !== "string" || !moduleIdPattern.test(rootId)) throw new TypeError("Invalid root module ID.");
    return mountPrefix(basePath) + rootId + (profileId === DEFAULT_PROFILE ? "" : `@${profileId}`);
}

function withModuleSelectionLock(key, operation) {
    // Serialize the compare-and-write across tabs. Read-only startup needs no lock.
    const locks = globalThis.navigator?.locks;
    if (typeof locks?.request !== "function") throw new Error("Changing installed modules requires Web Locks in a supported browser and secure context.");
    return locks.request(key, operation);
}

// module selection
function checkInstallableModuleId(id, rootId) {
    // The host and the root dependency graph select the root and framework.
    if (typeof id !== "string" || !moduleIdPattern.test(id)) throw new Error("Invalid module ID.");
    if (id === rootId || id === "xshell") throw new Error(`Cannot select module '${id}' for installation.`);
}

function parseInstalledModule(reference, rootId) {
    // Persist only exact references to modules the user can select.
    const module = parseModuleReference(reference);
    if (!stableVersionPattern.test(module.version)) throw new Error("Installation requires an exact stable module version.");
    checkInstallableModuleId(module.id, rootId);
    return module;
}

function validateSelection(references, rootId) {
    // Accept only exact references with one entry per Module ID.
    if (!Array.isArray(references)) throw new Error("Invalid installed module selection.");
    const ids = new Set();
    return references.map(reference => {
        const { id } = parseInstalledModule(reference, rootId);
        if (ids.has(id)) throw new Error(`Module '${id}' is already selected for installation.`);
        ids.add(id);
        return reference;
    });
}

function readModuleSelection(basePath, rootId, profileId) {
    // Read through the global accessor, which can itself throw when storage is disabled.
    const key = moduleSelectionKey(basePath, rootId, profileId);
    const snapshot = { key, rootId, raw: null, modules: [] };
    try {
        snapshot.raw = globalThis.localStorage.getItem(key);
    } catch (error) {
        return { ...snapshot, unavailable: error };
    }

    // Ignore malformed stored data while retaining a valid committed selection when only pending data is invalid.
    try {
        const stored = JSON.parse(snapshot.raw);
        if (!stored) return snapshot;
        snapshot.modules = validateSelection(stored.modules, rootId);
        if (Number.isSafeInteger(stored.revision) && stored.revision > 0) snapshot.revision = stored.revision;
        if (stored.rolledBack === true) snapshot.rolledBack = true;
        if (Object.hasOwn(stored, "pending")) snapshot.pending = validateSelection(stored.pending, rootId);
    } catch {
        // A later explicit change can replace the malformed record.
    }
    return snapshot;
}

async function writeModuleSelection(snapshot, { modules = snapshot.modules, pending, rolledBack } = {}) {
    // Reject stale writes from another document before changing the single stored record.
    if (snapshot.unavailable) throw new Error("Installed module storage is unavailable.", { cause: snapshot.unavailable });
    const revision = (snapshot.revision ?? 0) + 1;
    if (!Number.isSafeInteger(revision)) throw new Error("The installed module selection revision cannot be incremented.");
    const value = { modules: validateSelection(modules, snapshot.rootId), revision };
    if (pending !== undefined) value.pending = validateSelection(pending, snapshot.rootId);
    if (rolledBack) value.rolledBack = true;
    return withModuleSelectionLock(snapshot.key, () => {
        try {
            const storage = globalThis.localStorage;
            if (storage.getItem(snapshot.key) !== snapshot.raw) return false;
            storage.setItem(snapshot.key, JSON.stringify(value));
            return true;
        } catch (error) {
            throw new Error("Could not save the installed module selection.", { cause: error });
        }
    });
}

function safeModeUrl(href, enabled) {
    // Preserve the application route, other parameters and the navigation fragment.
    const url = new URL(href);
    if (enabled) url.searchParams.set("xshell.safe", "true");
    else url.searchParams.delete("xshell.safe");
    return url.href;
}

function createModuleSelection({ app, modules = {} }, profileId, activeAssets = new Map()) {
    // Supply the Modules Service with the Bootstrap's storage and version selection operations.
    const { id: rootId, basePath, baseUrl, safeMode, requiredModules, repositories } = app;
    const repositoryUrls = repositories?.map(repository => repository.url) ?? [];
    const activeVersions = new Map(Object.entries(modules).map(([id, definition]) => [id, definition.version]));

    function readSelection() {
        const snapshot = readModuleSelection(basePath, rootId, profileId);
        if (snapshot.unavailable) throw new Error("Installed module storage is unavailable.", { cause: snapshot.unavailable });
        return snapshot;
    }

    async function stageSelection(snapshot, pending) {
        if (!await writeModuleSelection(snapshot, { pending })) throw new Error("The installed module selection changed. Try again.");
    }

    async function resolveRepositoryVersion(reference, signal) {
        // Open a fresh repository lookup for each request.
        const { repositoriesByPosition, resolveVersion } = await loadRepositories(repositoryUrls, baseUrl, { signal });
        if (!repositoriesByPosition.size) throw new Error("No XShell repositories available.");
        return resolveVersion(reference);
    }

    async function inspectRepository(position, signal) {
        // Inspect only a configured index, without changing its identity or precedence.
        if (!Number.isSafeInteger(position) || position < 0 || !Object.hasOwn(repositoryUrls, position)) {
            throw new Error("Invalid repository position.");
        }
        signal?.throwIfAborted();
        const { repositoriesByPosition, resolveVersion } = await loadRepositories(repositoryUrls, baseUrl, { repositoryPosition: position, signal });
        const catalog = repositoriesByPosition.get(position);
        if (!catalog) throw new Error(`Repository index is unavailable or invalid: ${repositoryUrls[position]}`);
        const repository = { ...readRepositoryMetadata(catalog.url, catalog.repositoryIndex), id: repositories[position].id };
        return { repository, modules: catalog.modules, resolveVersion };
    }

    return Object.freeze({
        getActiveModuleAssets(id) {
            // Return the pinned physical metadata without resolving or fetching a catalog.
            return activeAssets.get(id) ?? null;
        },

        async getInstalledModules() {
            // Read pending selections so safe mode can inspect the next startup.
            const snapshot = readSelection();
            return Object.freeze(snapshot.pending ?? snapshot.modules);
        },

        async getAvailableModules({ includeSizes, signal } = {}) {
            // Return one entry per available module from the first catalog advertising it.
            const { repositoriesByPosition, failedRepositories } = await loadRepositories(repositoryUrls, baseUrl, { signal });
            const available = new Map(), directories = [];
            for (const [position, { url, modules: catalogModules }] of repositoriesByPosition) {
                for (const [id, versions] of catalogModules) {
                    if (id === "xshell" || id === rootId || activeVersions.has(id) || available.has(id)) continue;
                    const entry = { id, url, repository: repositories[position].id };
                    available.set(id, entry);
                    if (!includeSizes) continue;

                    // The catalog already has the ZIP size. Directory sizes need the owning resource inventory.
                    entry.size = null;
                    const version = selectVersion(versions, "latest");
                    if (!version) continue;
                    try {
                        const generation = readGeneration(id, version, versions[version], url, position);
                        if (generation.hash === "dev") directories.push({ entry, generation });
                        else entry.size = generation.files.get("/module.zip").size;
                    } catch {
                        // Keep a broken listing visible with an unknown size.
                    }
                }
            }

            // Limit parallel index reads because development servers generate their inventories on demand.
            const batchSize = 4;
            for (let start = 0; start < directories.length; start += batchSize) {
                await Promise.all(directories.slice(start, start + batchSize).map(async ({ entry, generation }) => {
                    try {
                        const { definition } = await loadModuleIndex(generation, signal);
                        const size = definition.files.reduce((total, file) => total + file.size, 0);
                        if (Number.isSafeInteger(size)) entry.size = size;
                    } catch {
                        // An unavailable inventory only affects its own listing.
                        signal?.throwIfAborted();
                    }
                }));
            }
            signal?.throwIfAborted();
            const repositorySizes = includeSizes ? repositoryUrls.map((_, position) => readRepositorySize(repositoriesByPosition.get(position), position)) : undefined;
            return { modules: [...available.values()].sort((a, b) => a.id.localeCompare(b.id)),
                loadedRepositories: repositoriesByPosition.size, failedRepositories, ...(repositorySizes ? { repositorySizes } : {}) };
        },

        async getRepository(position, { signal } = {}) {
            // Report the latest stable version and its module index URL from the catalog.
            const { repository, modules } = await inspectRepository(position, signal);
            const entries = Array.from(modules, ([id, versions]) => {
                const version = selectVersion(versions, "latest") ?? null;
                let indexUrl = null;
                if (version) {
                    try { indexUrl = readGeneration(id, version, versions[version], repository.url, position).baseUrl + "index.json"; }
                    catch { /* Leave a broken entry visible without offering its module index URL. */ }
                }
                return { id, version, url: repository.url, indexUrl };
            });
            return { ...repository, position, modules: entries };
        },

        async getRepositoryModule(id, { version, repositoryPosition, signal } = {}) {
            // Read only the selected descriptor for an available or inactive module.
            if (typeof id !== "string" || !moduleIdPattern.test(id)) throw new Error("Invalid module ID.");
            if (version !== undefined && (typeof version !== "string" || !stableVersionPattern.test(version))) {
                throw new Error("Module details require an exact stable version.");
            }
            // Scope inspection when requested; leave the normal precedence lookup unchanged.
            const reference = `module:${id}:${version ?? "latest"}`;
            let module, repository;
            if (repositoryPosition === undefined) {
                module = await resolveRepositoryVersion(reference, signal);
                repository = repositories[module.repositoryPosition];
            } else {
                const inspection = await inspectRepository(repositoryPosition, signal);
                if (!inspection.modules.has(id)) throw new Error(`Module '${id}' is not advertised by this repository.`);
                module = await inspection.resolveVersion(reference);
                repository = inspection.repository;
            }
            const { definition, indexUrl } = await loadModuleIndex(module, signal);
            signal?.throwIfAborted();
            const { url, size } = getPhysicalAssets(module);
            return { definition, dependencies: module.dependencies, repository, repositoryPosition: module.repositoryPosition,
                assetsUrl: url, configUrl: indexUrl, ...(size === undefined ? {} : { assetsSize: size }) };
        },

        async resolveInstallation(id, { signal } = {}) {
            // Resolve the requested module from the catalogs before showing the installation confirmation.
            if (safeMode) throw new Error("Exit safe mode to install a module.");
            checkInstallableModuleId(id, rootId);
            const { version, repositoryPosition, baseUrl, hash, files } = await resolveRepositoryVersion(`module:${id}:latest`, signal);
            return { id, reference: `module:${id}:${version}`, version, repository: repositories[repositoryPosition], configUrl: baseUrl + "index.json", hash,
                ...(hash === "dev" ? {} : { indexHash: files.get("/index.json").hash }) };
        },

        async install(reference, candidate) {
            // Check the exact generation against the configured repositories before staging it.
            if (safeMode) throw new Error("Exit safe mode to install a module.");
            const { id, version } = parseInstalledModule(reference, rootId);
            if (requiredModules?.includes(id) && activeVersions.get(id) !== version) {
                throw new Error(`Module '${id}' is required at version ${activeVersions.get(id)}.`);
            }
            // Recheck the confirmed source using the same precedence as the next bootstrap.
            const changed = "The installation candidate changed or is unavailable. Confirm installation again.";
            const { repositoryPosition, baseUrl, hash, files } = await resolveRepositoryVersion(reference).catch(error => {
                if (candidate) throw new Error(changed, { cause: error });
                throw error;
            });
            const repository = repositories[repositoryPosition];
            const indexHash = files.get("/index.json").hash ?? undefined;
            if (candidate && (candidate.id !== id || candidate.version !== version || candidate.reference !== reference ||
                candidate.configUrl !== baseUrl + "index.json" || candidate.hash !== hash || candidate.indexHash !== indexHash ||
                candidate.repository?.url !== repository.url || candidate.repository?.id !== repository.id)) throw new Error(changed);

            // Read the latest selection after the asynchronous lookup.
            const snapshot = readSelection();
            if (snapshot.pending) throw new Error("A module change is awaiting initialization. Reload the application to apply it.");
            await stageSelection(snapshot, [...snapshot.modules, reference]);
        },

        async uninstall(id) {
            // Remove an explicit entry and let the next bootstrap resolve the remaining dependencies.
            checkInstallableModuleId(id, rootId);
            const snapshot = readSelection();
            if (snapshot.pending && !safeMode) throw new Error("A module change is awaiting initialization. Reload the application to apply it.");
            const selected = snapshot.pending ?? snapshot.modules;
            const pending = selected.filter(reference => parseInstalledModule(reference, rootId).id !== id);
            if (pending.length === selected.length) throw new Error(`Module '${id}' is not explicitly selected for installation.`);
            await stageSelection(snapshot, pending);
        }
    });
}

// module indexes
function validateModuleIndexDependencies(index, expected, context) {
    // Treat omission as empty for comparison while retaining the downloaded definition.
    const declared = Object.hasOwn(index, "dependencies") ? index.dependencies : {};
    if (declared === null || typeof declared !== "object" || Array.isArray(declared)) {
        throw new Error(`Invalid dependencies in module index for ${context}. Expected an object.`);
    }
    const declaredEntries = Object.entries(declared);
    validateDependencyEntries(declaredEntries, `module index for ${context}`);

    // Compare the exact references before checking order so diagnostics identify the disagreement.
    function mismatch(detail) {
        return new Error(`Module index for ${context} declares dependencies that differ from the selected repository generation: ${detail}. ` +
            "Reload if Development sources changed during startup, or republish the inconsistent repository.");
    }
    const expectedIds = Object.keys(expected);
    for (const id of expectedIds) {
        if (!Object.hasOwn(declared, id)) throw mismatch(`missing dependency '${id}'`);
        if (declared[id] !== expected[id]) {
            throw mismatch(`dependency '${id}' requires '${declared[id]}', but the catalog declares '${expected[id]}'`);
        }
    }
    for (const [id] of declaredEntries) {
        if (!Object.hasOwn(expected, id)) throw mismatch(`additional dependency '${id}'`);
    }
    const declaredIds = declaredEntries.map(([id]) => id);
    if (declaredIds.some((id, position) => id !== expectedIds[position])) {
        throw mismatch(`dependency order is [${declaredIds.join(", ")}], but the catalog declares [${expectedIds.join(", ")}]`);
    }
}

async function loadModuleIndex(module, signal) {
    // Let Fetch verify the exact production response bytes using the selected catalog digest.
    const indexUrl = module.baseUrl + "index.json";
    const context = `${module.name}@${module.version} (${indexUrl})`;
    signal?.throwIfAborted();
    const file = module.files?.get("/index.json");
    if (!file || (module.hash === "dev" ? file.hash !== null : typeof file.hash !== "string" || !generationHashPattern.test(file.hash))) {
        throw new Error(`Invalid or missing SHA-256 hash for published module index: ${context}`);
    }
    const options = { signal };
    if (file.hash !== null) options.integrity = toIntegrity(file.hash);
    let response;
    try {
        response = await fetch(indexUrl, options);
    } catch (error) {
        if (signal?.aborted || error?.name === "AbortError") throw error;
        throw new Error(`Cannot fetch module index: ${context}`, { cause: error });
    }
    if (!response.ok) throw new Error(`Cannot load module index: ${context} (HTTP ${response.status})`);

    // Validate the selected descriptor and resolve its physical assets address.
    const bytes = await response.arrayBuffer();
    if (file.size !== null && bytes.byteLength !== file.size) {
        throw new Error(`Module index size does not match the repository index: ${indexUrl}`);
    }
    const index = JSON.parse(new TextDecoder().decode(bytes));
    const isRecord = value => value !== null && typeof value === "object" && !Array.isArray(value);
    if (!isRecord(index) || index.type !== "module") {
        throw new Error(`Module index must declare root-level type 'module'. Regenerate published packages from the migrated sources: ${indexUrl}`);
    }
    if (Object.hasOwn(index, "modules") || Object.hasOwn(index, "app")) {
        throw new Error(`Invalid module index; use a root-level definition without modules or app: ${indexUrl}`);
    }
    if (index.id !== module.name || index.version !== module.version || !stableVersionPattern.test(index.version)) {
        throw new Error(`Module index identity or version does not match the repository selection: ${indexUrl}`);
    }
    if (module.hash !== "dev" && index.hash !== module.hash) throw new Error(`Module index hash does not match the repository index: ${indexUrl}`);
    validateModuleIndexDependencies(index, module.dependencies, context);
    if (Object.hasOwn(index, "repositoryId") || Object.hasOwn(index, "configUrl")) {
        throw new Error(`Module index cannot define repository-derived configuration: ${indexUrl}`);
    }
    const { definition, shared } = splitModuleIndex(index, indexUrl);

    // Validate the canonical inventory before using or exposing the owning definition.
    if (!Array.isArray(definition.files)) throw new Error(`Module index requires a canonical file inventory: ${indexUrl}`);
    const inventory = new Map();
    for (const file of definition.files) {
        if (!isRecord(file) || typeof file.path !== "string" || !file.path.startsWith("/") || inventory.has(file.path) ||
            !Number.isSafeInteger(file.size) || file.size < 0 || typeof file.hash !== "string" || !generationHashPattern.test(file.hash)) {
            throw new Error(`Invalid canonical inventory metadata: ${indexUrl}`);
        }
        inventory.set(file.path, file);
    }

    // Check the physical artifact declarations against the canonical inventory.
    const development = module.hash === "dev";
    const { published, bootstraps } = readPackageDeclaration(index, indexUrl);
    const generated = new Set(development ? [] : bootstraps);
    const paths = [...published, ...generated];
    if (paths.some(path => !module.files.has(path)) || module.files.size !== paths.length + (development ? 1 : 2)) {
        throw new Error(`Published artifacts do not match the module index declaration: ${indexUrl}`);
    }
    for (const path of inventory.keys()) {
        if (bootstrapArchivePattern.test(path.split("/")[1].toLowerCase()) && !generated.has(path)) {
            throw new Error(`Unexpected Bootstrap archive in the canonical inventory: ${indexUrl}`);
        }
    }
    if (!development) {
        for (const path of paths) {
            const canonical = inventory.get(path);
            const physical = module.files.get(path);
            if (canonical?.hash !== physical.hash || canonical?.size !== physical.size) {
                throw new Error(`Published artifact '${path}' does not match canonical inventory metadata: ${indexUrl}`);
            }
        }
    }
    return { indexUrl, definition, shared };
}

function readPackageDeclaration(index, indexUrl) {
    // Validate the owning declaration without using deployment configuration as runtime settings.
    const declaration = Object.hasOwn(index, "package") ? index.package : {};
    if (!isConfigurationObject(declaration) || Object.keys(declaration).some(key => !["publish", "bootstraps"].includes(key))) {
        throw new Error(`Invalid package declaration: ${indexUrl}`);
    }
    const published = Object.hasOwn(declaration, "publish") ? declaration.publish : [];
    if (!Array.isArray(published) || published.some(path => typeof path !== "string" || !path.startsWith("/") ||
        ["/index.json", "/module.zip"].includes(path) || bootstrapArchivePattern.test(path.split("/")[1].toLowerCase())) ||
        new Set(published).size !== published.length) {
        throw new Error(`Published artifacts do not match the module index declaration: ${indexUrl}`);
    }
    const hasBootstraps = Object.hasOwn(declaration, "bootstraps");
    const bootstraps = hasBootstraps ? declaration.bootstraps : {};
    if (hasBootstraps && index.id === "xshell") throw new Error(`The framework cannot declare named application Bootstraps: ${indexUrl}`);
    if (!isConfigurationObject(bootstraps)) throw new Error(`Invalid named Bootstrap configurations: ${indexUrl}`);

    // Check deployment types and derive the expected catalog paths from canonical names.
    const isSafe = value => Array.isArray(value) ? value.every(isSafe) : !isConfigurationObject(value) ||
        Object.entries(value).every(([key, member]) => !["__proto__", "constructor", "prototype"].includes(key) && isSafe(member));
    const stringFields = ["environment", "basePath", "description", "contentSecurityPolicy"];
    const objectFields = ["params", "xshell", "manifest"];
    const supportedFields = [...stringFields, ...objectFields, "repositories"];
    const validMount = path => {
        if (!/^(?:\/|(?:\/(?:[a-zA-Z0-9._~!$&'()+,;=:@-]|%[a-fA-F0-9]{2})+)*)(?![\s\S])/.test(path) ||
            ambiguousPathEscape.test(path)) return false;
        try {
            return path.split("/").map(decodeURIComponent).every(part => part !== "." && part !== ".." && !/[\\/?#%\x00-\x1f\x7f-\x9f]/.test(part));
        } catch { return false; }
    };
    return { published, bootstraps: Object.entries(bootstraps).map(([name, config]) => {
        if (!moduleIdPattern.test(name) || ["constructor", "prototype"].includes(name) || !isConfigurationObject(config) || !isSafe(config) ||
            Object.keys(config).some(key => !supportedFields.includes(key)) ||
            stringFields.some(key => Object.hasOwn(config, key) && typeof config[key] !== "string") ||
            objectFields.some(key => Object.hasOwn(config, key) && !isConfigurationObject(config[key])) ||
            !Array.isArray(config.repositories) || !config.repositories.length ||
            Object.values(config.params ?? {}).some(value => typeof value !== "string") ||
            (Object.hasOwn(config, "environment") && !config.environment.trim()) ||
            (Object.hasOwn(config, "basePath") && !validMount(config.basePath))) {
            throw new Error(`Invalid Bootstrap configuration '${name}': ${indexUrl}`);
        }
        // Resolve repositories below the declared mount while keeping the authored strings in the index.
        const mount = config.basePath ?? "";
        const baseUrl = new URL(mount.replace(/\/$/, "") + "/", "https://localhost/");
        if (!config.repositories.every(reference => resolveRepositoryIndex(reference, baseUrl))) {
            throw new Error(`Invalid Bootstrap configuration '${name}': ${indexUrl}`);
        }
        return `/bootstrap.${name}.zip`;
    }) };
}

function getPhysicalAssets({ baseUrl, files }) {
    // Read the destination and integrity from the selected generation's validated inventory.
    const zip = files.get("/module.zip");
    return zip ? { url: baseUrl + "module.zip", hash: zip.hash, size: zip.size } : { url: baseUrl };
}

function splitModuleIndex(index, indexUrl) {
    // Separate owning metadata from the framework's base settings or an ordinary module's contribution.
    const { type, id, xshell, package: publication, ...definition } = index;
    const obsolete = ["assetsUrl", "assetsPath", "assetsBasePath"].find(key => Object.hasOwn(definition, key));
    if (obsolete) throw new Error(`Module index uses obsolete ${obsolete}: ${indexUrl}`);
    const generated = ["assets", "serviceWorker"].find(key => Object.hasOwn(definition, key));
    if (generated) throw new Error(`Module index must not define ${generated}: ${indexUrl}`);
    const frameworkFields = ["resolver", "services", "ui"];
    if (id === "xshell") {
        if (Object.hasOwn(index, "xshell")) {
            throw new Error(`Framework index cannot contain an inner xshell property. Move the framework configuration to the root and repack: ${indexUrl}`);
        }
        const shared = {};
        for (const key of Object.keys(definition)) {
            if (!frameworkFields.includes(key)) continue;
            shared[key] = definition[key];
            delete definition[key];
        }
        return { definition, shared };
    }

    // Ordinary module settings must enter shared configuration through the xshell object.
    const misplaced = frameworkFields.find(key => Object.hasOwn(definition, key));
    if (misplaced) throw new Error(`Module index cannot define root-level ${misplaced}. Use the xshell contribution object: ${indexUrl}`);
    if (Object.hasOwn(index, "xshell") && !isConfigurationObject(xshell)) throw new Error(`Invalid xshell contribution: ${indexUrl}`);
    const shared = xshell ?? {};
    if (frameworkOwnedFields.some(key => Object.hasOwn(shared, key))) {
        throw new Error(`Module index xshell contribution cannot define framework-owned metadata: ${indexUrl}`);
    }
    return { definition, shared };
}

// module graph
function extendModuleGraph(rootOrder, installed, resolveVersion) {
    // The host's selections stay authoritative throughout optional dependency discovery.
    const root = rootOrder.at(-1);
    const selected = new Map(rootOrder.map(module => [module.name, module]));
    const order = rootOrder.slice(0, -1);
    const requiredModules = order.slice(1).map(module => module.name);
    const visiting = [];
    function visit(reference, dependencyId) {
        // Resolve each requirement with the original catalog precedence before comparing identities.
        const { id: name } = parseModuleReference(reference);
        if (dependencyId !== undefined && dependencyId !== name) {
            throw new Error(`Invalid dependency '${dependencyId}' of module '${visiting.at(-1)}'.`);
        }
        const candidate = resolveVersion(reference);
        const existing = selected.get(name);
        if (existing && !matchesGeneration(existing, candidate)) {
            throw new Error(`Conflicting module generations: ${name}`);
        }
        if (name === root.name) throw new Error(`User-installed modules cannot depend on the application root '${name}'.`);
        if (visiting.includes(name)) throw new Error(`Circular module dependency: ${[...visiting, name].join(" -> ")}`);
        if (existing) return;

        // Add new modules in dependency-first order while keeping the root contribution last.
        selected.set(name, candidate);
        visiting.push(name);
        for (const [id, dependency] of Object.entries(candidate.dependencies)) visit(dependency, id);
        visiting.pop();
        order.push(candidate);
    }
    for (const reference of installed) visit(reference);
    order.push(root);
    return { order, requiredModules };
}

// configuration merge
const frameworkOwnedFields = ["type", "id", "version", "label", "description", "copyright", "icon", "tags", "dependencies", "requires", "defaults",
    "params", "package", "files", "hash", "builtAt", "configUrl", "repositoryId", "modules", "app", "assets", "serviceWorker",
    "assetsUrl", "assetsPath", "assetsBasePath"];
const isConfigurationObject = value => value !== null && typeof value === "object" && !Array.isArray(value);

function mergeConfiguration(target, source) {
    // Recursively compose structured contributions, retaining the existing array and value precedence.
    const mergeArray = (target, source) => {
        // Index existing contributions at their first occurrence.
        const result = [...target];
        const indexes = new Map();
        const getId = item => isConfigurationObject(item) && typeof item.id === "string" && item.id ? item.id : null;
        for (let i = 0; i < result.length; i++) {
            const id = getId(result[i]);
            if (id !== null && !indexes.has(id)) indexes.set(id, i);
        }

        // Merge matching objects in place and append new entries in order.
        for (const item of source) {
            const id = getId(item);
            if (id !== null && indexes.has(id)) {
                const index = indexes.get(id);
                result[index] = merge(result[index], item);
            } else {
                if (id !== null) indexes.set(id, result.length);
                result.push(mergeValue(undefined, item));
            }
        }
        return result;
    };
    const mergeValue = (target, source) => {
        if (Array.isArray(source)) return mergeArray(Array.isArray(target) ? target : [], source);
        if (isConfigurationObject(source)) return merge(isConfigurationObject(target) ? target : {}, source);
        return source;
    };
    const merge = (target, source) => {
        // Treat dictionary entries as own data properties, including keys inherited from Object.prototype.
        for (const [key, value] of Object.entries(source)) {
            if (!Object.hasOwn(target, key)) Object.defineProperty(target, key, {value: undefined, enumerable: true, writable: true, configurable: true});
            target[key] = mergeValue(target[key], value);
        }
        return target;
    };
    return merge(target, source);
}

function validateApplicationContribution(xshell, identityProviders) {
    // Protect the selected framework and the objects that hold generated infrastructure.
    const owned = [...frameworkOwnedFields, "xshell"];
    const protect = (record, path, keys) => {
        if (!isConfigurationObject(record)) throw new Error(`Application xshell.${path} must be an object.`);
        for (const key of keys) {
            if (Object.hasOwn(record, key)) throw new Error(`Application xshell.${path}.${key} is framework-owned configuration.`);
        }
    };
    for (const key of owned) {
        if (Object.hasOwn(xshell, key)) throw new Error(`Application xshell.${key} is framework-owned configuration.`);
    }
    if (Object.hasOwn(xshell, "resolver")) {
        protect(xshell.resolver, "resolver", []);
        if (Object.hasOwn(xshell.resolver, "esm")) protect(xshell.resolver.esm, "resolver.esm", ["xshell"]);
    }

    // Existing Identity Provider registrations may receive options while retaining their owners.
    if (!identityProviders.size) return;
    let providers = xshell;
    for (const key of ["services", "identities", "options", "providers"]) {
        if (!Object.hasOwn(providers, key)) return;
        providers = providers[key];
        if (!isConfigurationObject(providers)) throw new Error("Application xshell cannot replace objects that contain owned Identity Provider registrations.");
    }
    for (const [id, provider] of Object.entries(providers)) {
        if (identityProviders.has(id) && (!isConfigurationObject(provider) || Object.keys(provider).some(key => key !== "options"))) {
            throw new Error(`Application xshell cannot replace owned Identity Provider registration '${id}'.`);
        }
    }
}

function composeConfiguration(order, applicationXShell = {}) {
    // Combine the framework base and shared contributions while keeping each definition owned by its own index.
    const [framework] = order;
    // Identity Provider identifiers own records. A second declaration would silently change that ownership.
    const identityProviders = new Set();
    const config = { xshell: {}, modules: {} };
    for (const module of order) {
        const providers = module.shared.services?.identities?.options?.providers;
        if (providers !== undefined && !isConfigurationObject(providers)) throw new Error("Identity Provider registrations must be an object.");
        for (const id of Object.keys(providers ?? {})) {
            if (identityProviders.has(id)) throw new Error(`Duplicate Identity Provider registration '${id}'.`);
            identityProviders.add(id);
        }
        mergeConfiguration(config.xshell, module.shared);
        if (module !== framework) Object.defineProperty(config.modules, module.name, {
            value: module.definition, enumerable: true, writable: true, configurable: true
        });
    }

    // Apply the final authored layer verbatim, then project framework-owned metadata and its selected runtime entry.
    validateApplicationContribution(applicationXShell, identityProviders);
    mergeConfiguration(config.xshell, applicationXShell);

    const frameworkEntry = framework.shared.resolver?.esm?.xshell;
    if (typeof frameworkEntry?.src !== "string" || !frameworkEntry.src) throw new Error("Selected XShell framework does not define resolver.esm.xshell.src");
    config.xshell.resolver.esm.xshell = structuredClone(frameworkEntry);
    for (const key of ["label", "description", "tags", "icon", "version", "hash", "builtAt", "files", "configUrl"]) {
        if (Object.hasOwn(framework.definition, key)) config.xshell[key] = framework.definition[key];
    }
    config.xshell.assets = framework.definition.assets;
    return config;
}

function fillModuleDefaults(config) {
    // Complete each Module's owned defaults, leaving explicitly invalid values for schema validation.
    const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);
    for (const module of Object.values(config.modules)) {
        if (!Object.hasOwn(module, "defaults")) module.defaults = {};
        if (!isObject(module.defaults)) continue;
        for (const group of ["component", "page"]) {
            if (!Object.hasOwn(module.defaults, group)) module.defaults[group] = {};
            const defaults = module.defaults[group];
            if (!isObject(defaults)) continue;
            if (!Object.hasOwn(defaults, "renderEngine")) defaults.renderEngine = "x";
            if (!Object.hasOwn(defaults, "stateEngine")) defaults.stateEngine = "proxy";
        }
    }
    return config;
}

// application startup
export async function start({ appBaseUrl, environment, params, applicationXShell, repositories, rootOrder, resolveVersion, timings }) {
    // Admit the tab to its Profile before reading its optional module selection.
    const safeMode = new URL(location.href).searchParams.get("xshell.safe") === "true";
    const appBasePath = new URL(appBaseUrl).pathname.replace(/\/+$/, "");
    const app = rootOrder.at(-1);
    let selection;
    try {
        const profileStartup = await initializeProfile(appBasePath);
        const profileId = profileStartup.profile.id;
        timings.record("profile admitted");
        const installedModules = safeMode ? [] : (selection = readModuleSelection(appBasePath, app.name, profileId)).pending ?? selection.modules;
        const { order: generations, requiredModules } = extendModuleGraph(rootOrder, installedModules, resolveVersion);

        // Read and verify every selected descriptor after admitting the Profile and extending the graph.
        console.log("bootstrap: loading module indexes ...");
        const order = await Promise.all(generations.map(async generation => ({ ...generation, ...await loadModuleIndex(generation) })));
        timings.record("module indexes downloaded");

        // Normalize module index URLs before merging
        const assetsBasePath = "/_assets";
        function normalizeUrl(value, module, declaringPath = "/index.json", restoreBracesInUrl = true) {
            // Return literal text before interpreting any URL syntax.
            if (typeof value !== "string") return value;
            if (value.startsWith("literal:")) return value.slice(8);

            // Resolve application, physical module index, and virtual module URLs.
            const restoreBraces = url => restoreBracesInUrl ? url.replace(/%7B/gi, "{").replace(/%7D/gi, "}") : url;
            if (value.startsWith("app:")) {
                const root = new URL(appBaseUrl);
                const url = new URL(value.slice(4).trim().replace(/^\/+/, ""), root);
                if (url.origin !== root.origin || !url.pathname.startsWith(root.pathname)) throw new Error(`Application URL escapes app root: ${value}`);
                return restoreBraces(url.href);
            }
            if (value.startsWith("url:")) return restoreBraces(new URL(value.slice(4).trim(), module.indexUrl).href);
            if (/^[a-z][a-z0-9+.-]*:/i.test(value)) return value;
            if (!value.startsWith("/") && !value.startsWith("./") && !value.startsWith("../")) return value;
            const root = new URL(`.${module.assetsPath}/`, appBaseUrl);
            const url = value.startsWith("/") ? new URL(value.slice(1), root) : new URL(value, new URL(declaringPath.replace(/^\/+/, ""), root));
            if (url.origin !== root.origin || !url.pathname.startsWith(root.pathname)) throw new Error(`Module URL escapes asset root: ${value}`);
            return restoreBraces(url.pathname.slice(new URL(appBaseUrl).pathname.length - 1) + url.search + url.hash);
        }
        function normalizeConfiguration(value, module, declaringPath = "/index.json", configurationPath = []) {
            if (Array.isArray(value)) return value.map((item, index) => normalizeConfiguration(item, module, declaringPath, [...configurationPath, index]));
            if (value && typeof value === "object") {
                return Object.fromEntries(Object.entries(value).map(([key, item]) => {
                    // Preserve structural metadata and literal resource annotations owned by the index.
                    const structural = configurationPath.length === 0 &&
                        ["hash", "builtAt", "version", "dependencies", "defaults"].includes(key);
                    const frameworkText = configurationPath.length === 0 && module.name === "xshell" &&
                        ["label", "description", "tags"].includes(key);
                    const inventoryResource = key === "resource" && configurationPath.length === 2 &&
                        configurationPath[0] === "files" && Number.isInteger(configurationPath[1]);
                    return [key, structural || frameworkText || inventoryResource ? item : normalizeConfiguration(item, module, declaringPath, [...configurationPath, key])];
                }));
            }
            // Carry literal resolver template braces through URL serialization while preserving authored escapes.
            if (configurationPath.length === 5 && configurationPath[0] === "xshell" && configurationPath[1] === "resolver" && configurationPath[4] === "src") {
                if (typeof value !== "string" || value.startsWith("literal:") || !/[{}]/.test(value))
                    return normalizeUrl(value, module, declaringPath, false);
                const context = (value + appBaseUrl + module.assetsPath + module.indexUrl).toLowerCase();
                let marker = "__xshell_brace_";
                while (context.includes(marker)) marker += "_";
                const template = value.replace(/[{}]/g, brace => marker + (brace === "{" ? "open" : "close"));
                return normalizeUrl(template, module, declaringPath, false).replaceAll(marker + "open", "{").replaceAll(marker + "close", "}");
            }
            return normalizeUrl(value, module, declaringPath);
        }
        for (const module of order) {
            const generation = `${module.version}.${module.hash}`;
            if (environment?.toLowerCase() !== "development" && module.hash === "dev") throw new Error(`Development generation in Production: ${module.name}@${module.version}`);
            module.assetsPath = `${assetsBasePath}/${module.name}/${generation}`;
            // Use the same logical configuration paths for framework settings and ordinary contributions.
            module.shared = normalizeConfiguration(module.shared, module, "/index.json", ["xshell"]);
            const definition = module.definition = normalizeConfiguration(module.definition, module);
            definition.assets = module.name === "xshell" ? { basePath: assetsBasePath, path: module.assetsPath } : { path: module.assetsPath };
            if (module.hash !== "dev") definition.hash = module.hash;
            definition.configUrl = module.indexUrl;
        }
        timings.record("modules normalized");

        console.log("bootstrap: composing module indexes ...");
        let config = composeConfiguration(order, applicationXShell);
        const effectiveRoot = config.modules[app.name];
        if (!effectiveRoot) throw new Error(`Root module '${app.name}' not found.`);
        effectiveRoot.params = params;

        config.app = {
            id: app.name,
            label: effectiveRoot.label ?? "",
            version: effectiveRoot.version,
            copyright: effectiveRoot.copyright ?? "",
            icon: effectiveRoot.icon ?? "",
            basePath: appBasePath,
            baseUrl: appBaseUrl,
            params,
            repositories,
            installedModules,
            requiredModules,
            safeMode,
            environment: environment
        };
        timings.record("app config filled");


        // Fill config
        function fillXShellResolverRules(config) {
            const resolver = config.xshell.resolver;
            function fillResolverDefaults(type, key, defaults) {
                // Add conventional rules as own properties and complete existing rules without replacing authored values.
                const table = resolver[type];
                if (!isConfigurationObject(table)) throw new Error(`Resolver table '${type}' must be an object.`);
                if (!Object.hasOwn(table, key)) {
                    Object.defineProperty(table, key, { value: { ...defaults }, enumerable: true, writable: true, configurable: true });
                    return;
                }
                const entry = table[key];
                if (!isConfigurationObject(entry)) throw new Error(`Resolver rule '${type}:${key}' must be an object.`);

                // Infer ownership only when the conventional locator and any explicit ownership metadata agree.
                const useDefaultOwner = ["src", "moduleId", "modulePath"].every(field =>
                    !Object.hasOwn(entry, field) || entry[field] === defaults[field]);
                for (const [field, value] of Object.entries(defaults)) {
                    if (Object.hasOwn(entry, field) || (!useDefaultOwner && (field === "moduleId" || field === "modulePath"))) continue;
                    Object.defineProperty(entry, field, { value, enumerable: true, writable: true, configurable: true });
                }
            }

            // Inventory-backed exact declarations retain their exclusive ownership and collision checks.
            const contractDeclarations = new Map();
            resolver.contract ??= {};
            const addContractDeclarations = (ownerType, ownerId, assetsPath, files) => {
                const contractsPath = assetsPath + "/contracts";
                for (const file of files ?? []) {
                    if (!file.path.startsWith(contractsPath + "/") || !file.path.endsWith(".json")) continue;
                    const id = file.path.substring(contractsPath.length + 1).replace(/\.json$/, "");
                    const first = contractDeclarations.get(id);
                    if (first) throw new Error(`Duplicate contract '${id}' declared by ${first.ownerType} '${first.ownerId}' in '${first.path}' ` + `and ${ownerType} '${ownerId}' in '${file.path}'.`);
                    if (Object.hasOwn(resolver.contract, id)) throw new Error(`Duplicate contract '${id}' conflicts with an existing resolver entry while processing ` + `${ownerType} '${ownerId}' file '${file.path}'.`);
                    contractDeclarations.set(id, { ownerType, ownerId, path: file.path });
                    resolver.contract[id] = {
                        src: `${contractsPath}/${id}.json`,
                        loader: "object-json",
                        cache: true,
                        moduleId: ownerId,
                        modulePath: assetsPath
                    };
                }
            };
            resolver.schema ??= {};
            const schemaDeclarations = new Map();
            const addSchemaDeclarations = (ownerType, ownerId, assetsPath, files) => {
                const schemasPath = assetsPath + "/schemas";
                for (const file of files ?? []) {
                    if (!file.path.startsWith(schemasPath + "/") || !file.path.endsWith(".schema.json")) continue;
                    const id = file.path.substring(schemasPath.length + 1).replace(/\.schema\.json$/, "");
                    const first = schemaDeclarations.get(id);
                    if (first) throw new Error(`Duplicate schema '${id}' declared by ${first.ownerType} '${first.ownerId}' in '${first.path}' ` + `and ${ownerType} '${ownerId}' in '${file.path}'.`);
                    if (Object.hasOwn(resolver.schema, id)) throw new Error(`Duplicate schema '${id}' conflicts with an existing resolver entry while processing ` + `${ownerType} '${ownerId}' file '${file.path}'.`);
                    schemaDeclarations.set(id, { ownerType, ownerId, path: file.path });
                    resolver.schema[id] = {
                        src: `${schemasPath}/${id}.schema.json`,
                        loader: "schema-json",
                        cache: true,
                        moduleId: ownerId,
                        modulePath: assetsPath
                    };
                }
            };
            // Register Commands and Queries independently, using the same inventory and conflict rules.
            const operations = [["command", "commands", new Map()], ["query", "queries", new Map()]];
            for (const [type] of operations) resolver[type] ??= {};
            const addOperationDeclarations = (ownerType, ownerId, assetsPath, files) => {
                for (const [type, directory, declarations] of operations) {
                    const directoryPath = `${assetsPath}/${directory}/`;
                    if (ownerType === "module") {
                        fillResolverDefaults(type, `${ownerId}:{name}`, {
                            src: `${directoryPath}{name}.js`, loader: `${type}-js`, cache: true,
                            moduleId: ownerId, modulePath: directoryPath.slice(0, -1)
                        });
                    }
                    for (const file of files ?? []) {
                        if (!file.path.startsWith(directoryPath) || !file.path.endsWith(".js")) continue;
                        const id = file.path.slice(directoryPath.length, -".js".length);
                        const first = declarations.get(id);
                        if (first) throw new Error(`Duplicate ${type} '${id}' declared by ${first.ownerType} '${first.ownerId}' in '${first.path}' ` +
                            `and ${ownerType} '${ownerId}' in '${file.path}'.`);
                        if (Object.hasOwn(resolver[type], id)) throw new Error(`Duplicate ${type} '${id}' conflicts with an existing resolver entry while processing ` +
                            `${ownerType} '${ownerId}' file '${file.path}'.`);
                        declarations.set(id, { ownerType, ownerId, path: file.path });
                        Object.defineProperty(resolver[type], id, {
                            value: { src: file.path, loader: `${type}-js`, cache: true, moduleId: ownerId, modulePath: assetsPath },
                            enumerable: true, configurable: true, writable: true
                        });
                    }
                }
            };

            if (config.xshell.assets?.path) {
                const frameworkAssetsPath = config.xshell.assets.path;
                resolver.esm ??= {};
                fillResolverDefaults("esm", `${frameworkAssetsPath}/{path}.js`, {
                    src: `${frameworkAssetsPath}/{path}.js`,
                    loader: "esm-js",
                    cache: true,
                    moduleId: "xshell",
                    modulePath: frameworkAssetsPath
                });
                addContractDeclarations("XShell", "xshell", frameworkAssetsPath, config.xshell.files);
                addSchemaDeclarations("XShell", "xshell", frameworkAssetsPath, config.xshell.files);
                addOperationDeclarations("XShell", "xshell", frameworkAssetsPath, config.xshell.files);
            }

            for (const [moduleId, module] of Object.entries(config.modules)) {
                const moduleAssetsPath = module.assets.path;
                // icon
                resolver.icon ??= {};
                fillResolverDefaults("icon", moduleId, {
                    src: `${moduleAssetsPath}/icons/${moduleId}.svg`,
                    loader: "icon-svg",
                    cache: true,
                    moduleId,
                    modulePath: moduleAssetsPath
                });
                fillResolverDefaults("icon", `${moduleId}-{name}`, {
                    src: `${moduleAssetsPath}/icons/${moduleId}-{name}.svg`,
                    loader: "icon-svg",
                    cache: true,
                    moduleId,
                    modulePath: moduleAssetsPath
                });
                fillResolverDefaults("icon", `${moduleId}:${moduleId}-{name}`, {
                    src: `${moduleAssetsPath}/icons/${moduleId}-{name}.svg`,
                    loader: "icon-svg",
                    cache: true,
                    moduleId,
                    modulePath: moduleAssetsPath
                });

                // layout
                resolver.layout ??= {};
                fillResolverDefaults("layout", `${moduleId}-layout-{name}`, {
                    src: `${moduleAssetsPath}/layouts/${moduleId}-layout-{name}.js`,
                    loader: "component-js",
                    cache: true,
                    moduleId,
                    modulePath: moduleAssetsPath
                });
                fillResolverDefaults("layout", `${moduleId}:${moduleId}-layout-{name}`, {
                    src: `${moduleAssetsPath}/layouts/${moduleId}-layout-{name}.js`,
                    loader: "component-js",
                    cache: true,
                    moduleId,
                    modulePath: moduleAssetsPath
                });

                // component
                resolver.component ??= {};
                fillResolverDefaults("component", `${moduleId}-{name}`, {
                    src: `${moduleAssetsPath}/components/${moduleId}-{name}.js`,
                    loader: "component-js",
                    cache: true,
                    moduleId,
                    modulePath: moduleAssetsPath
                });
                fillResolverDefaults("component", `${moduleId}`, {
                    src: `${moduleAssetsPath}/components/${moduleId}.js`,
                    loader: "component-js",
                    cache: true,
                    moduleId,
                    modulePath: moduleAssetsPath
                });
                fillResolverDefaults("component", `${moduleId}:${moduleId}-{name}`, {
                    src: `${moduleAssetsPath}/components/${moduleId}-{name}.js`,
                    loader: "component-js",
                    cache: true,
                    moduleId,
                    modulePath: moduleAssetsPath
                });

                // page
                resolver.page ??= {};
                fillResolverDefaults("page", `${moduleAssetsPath}/{path}.js`, {
                    src: `${moduleAssetsPath}/{path}.js`,
                    loader: "page-js",
                    cache: true,
                    cacheMode: "path",
                    moduleId,
                    modulePath: moduleAssetsPath
                });
                fillResolverDefaults("page", `${moduleId}:/{path}.js`, {
                    src: `${moduleAssetsPath}/{path}.js`,
                    loader: "page-js",
                    cache: true,
                    cacheMode: "path",
                    moduleId,
                    modulePath: moduleAssetsPath
                });
                fillResolverDefaults("page", `${moduleAssetsPath}/{path}.html`, {
                    src: `${moduleAssetsPath}/{path}.js`,
                    loader: "page-js",
                    cache: true,
                    cacheMode: "path",
                    moduleId,
                    modulePath: moduleAssetsPath
                });
                fillResolverDefaults("page", `${moduleId}:/{path}.html`, {
                    src: `${moduleAssetsPath}/{path}.js`,
                    loader: "page-js",
                    cache: true,
                    cacheMode: "path",
                    moduleId,
                    modulePath: moduleAssetsPath
                });
                fillResolverDefaults("page", `${moduleAssetsPath}/{path}.md`, {
                    src: `${moduleAssetsPath}/{path}.md`,
                    loader: "page-md",
                    cache: true,
                    cacheMode: "path",
                    moduleId,
                    modulePath: moduleAssetsPath
                });
                fillResolverDefaults("page", `${moduleId}:/{path}.md`, {
                    src: `${moduleAssetsPath}/{path}.md`,
                    loader: "page-md",
                    cache: true,
                    cacheMode: "path",
                    moduleId,
                    modulePath: moduleAssetsPath
                });

                // ES module
                resolver.esm ??= {};
                fillResolverDefaults("esm", `${moduleId}-{name}`, {
                    src: `${moduleAssetsPath}/${moduleId}-{name}.js`,
                    loader: "esm-js",
                    cache: true,
                    moduleId,
                    modulePath: moduleAssetsPath
                });
                fillResolverDefaults("esm", `${moduleId}:${moduleId}-{name}`, {
                    src: `${moduleAssetsPath}/${moduleId}-{name}.js`,
                    loader: "esm-js",
                    cache: true,
                    moduleId,
                    modulePath: moduleAssetsPath
                });
                fillResolverDefaults("esm", `${moduleAssetsPath}/{path}.js`, {
                    src: `${moduleAssetsPath}/{path}.js`,
                    loader: "esm-js",
                    cache: true,
                    moduleId,
                    modulePath: moduleAssetsPath
                });
                fillResolverDefaults("esm", `${moduleId}:/{path}.js`, {
                    src: `${moduleAssetsPath}/{path}.js`,
                    loader: "esm-js",
                    cache: true,
                    moduleId,
                    modulePath: moduleAssetsPath
                });

                // style
                resolver.style ??= {};
                fillResolverDefaults("style", `${moduleAssetsPath}/{path}.css`, {
                    src: `${moduleAssetsPath}/{path}.css`,
                    loader: "style-css",
                    cache: true,
                    moduleId,
                    modulePath: moduleAssetsPath
                });
                fillResolverDefaults("style", `${moduleId}:/{path}.css`, {
                    src: `${moduleAssetsPath}/{path}.css`,
                    loader: "style-css",
                    cache: true,
                    moduleId,
                    modulePath: moduleAssetsPath
                });

                // string
                resolver.string ??= {};
                fillResolverDefaults("string", `${moduleAssetsPath}/{path}`, {
                    src: `${moduleAssetsPath}/{path}`,
                    loader: "string-any",
                    cache: false,
                    moduleId,
                    modulePath: moduleAssetsPath
                });
                fillResolverDefaults("string", `${moduleId}:/{path}`, {
                    src: `${moduleAssetsPath}/{path}`,
                    loader: "string-any",
                    cache: false,
                    moduleId,
                    modulePath: moduleAssetsPath
                });

                // object
                resolver.object ??= {};
                fillResolverDefaults("object", `${moduleAssetsPath}/{path}`, {
                    src: `${moduleAssetsPath}/{path}`,
                    loader: "object-json",
                    cache: false,
                    moduleId,
                    modulePath: moduleAssetsPath
                });
                fillResolverDefaults("object", `${moduleId}:/{path}`, {
                    src: `${moduleAssetsPath}/{path}`,
                    loader: "object-json",
                    cache: false,
                    moduleId,
                    modulePath: moduleAssetsPath
                });

                // bytes
                resolver.bytes ??= {};
                fillResolverDefaults("bytes", `${moduleAssetsPath}/{path}`, {
                    src: `${moduleAssetsPath}/{path}`,
                    loader: "bytes-any",
                    cache: false,
                    moduleId,
                    modulePath: moduleAssetsPath
                });
                fillResolverDefaults("bytes", `${moduleId}:/{path}`, {
                    src: `${moduleAssetsPath}/{path}`,
                    loader: "bytes-any",
                    cache: false,
                    moduleId,
                    modulePath: moduleAssetsPath
                });

                // datasets
                resolver.dataset ??= {};
                fillResolverDefaults("dataset", `${moduleAssetsPath}/{path}`, {
                    src: `${moduleAssetsPath}/{path}`,
                    loader: "dataset-url",
                    cache: false,
                    moduleId,
                    modulePath: moduleAssetsPath
                });
                fillResolverDefaults("dataset", `${moduleId}:{name}`, {
                    src: `${moduleAssetsPath}/datasets/{name}.json`,
                    loader: "dataset-url",
                    cache: false,
                    moduleId,
                    modulePath: moduleAssetsPath
                });
                fillResolverDefaults("dataset", `${moduleId}:/{path}`, {
                    src: `${moduleAssetsPath}/{path}`,
                    loader: "dataset-url",
                    cache: false,
                    moduleId,
                    modulePath: moduleAssetsPath
                });

                // schemas
                resolver.schema ??= {};
                fillResolverDefaults("schema", `${moduleId}:{name}`, {
                    src: `${moduleAssetsPath}/schemas/{name}.schema.json`,
                    loader: "schema-json",
                    cache: true,
                    moduleId,
                    modulePath: moduleAssetsPath
                });
                fillResolverDefaults("schema", `${moduleId}:/{path}`, {
                    src: `${moduleAssetsPath}/{path}`,
                    loader: "schema-json",
                    cache: true,
                    moduleId,
                    modulePath: moduleAssetsPath
                });
                addSchemaDeclarations("module", moduleId, moduleAssetsPath, module.files);

                // contracts
                const moduleAssetsPathContracts = moduleAssetsPath + "/contracts";
                fillResolverDefaults("contract", `${moduleId}:{name}`, {
                    src: `${moduleAssetsPathContracts}/{name}.json`,
                    loader: "object-json",
                    cache: true,
                    moduleId,
                    modulePath: moduleAssetsPathContracts
                });
                addContractDeclarations("module", moduleId, moduleAssetsPath, module.files);

                addOperationDeclarations("module", moduleId, moduleAssetsPath, module.files);
            }

            return config;
        }
        config = fillModuleDefaults(config);
        config = fillXShellResolverRules(config);

        // Keep the repository selected by resolution even when it points to an externally hosted module index.
        for (const module of order) {
            const definition = module.name === "xshell" ? config.xshell : config.modules[module.name];
            definition.repositoryId = repositories[module.repositoryPosition].id;
        }
        timings.record("app config filled with missing values");

        // Retain only the physical metadata the Modules service needs to inspect active generations.
        const activeAssets = new Map(generations.map(generation => [generation.name, Object.freeze(getPhysicalAssets(generation))]));

        // Install service worker
        async function installServiceWorker() {
            console.log("bootstrap: service worker: installing ...");
            // Use the physical destinations from the selected generation records in composition order.
            const mappings = order.map(({ name, assetsPath }) => {
                const { url, hash } = activeAssets.get(name);
                return { src: new URL(assetsPath.substring(1), appBaseUrl).href, dst: url, ...(hash === undefined ? {} : { hash }) };
            });
            // Reuse a matching controller and leave in-flight replacements to the browser.
            const [framework] = rootOrder;
            const expected = await prepareServiceWorker(framework, repositories[framework.repositoryPosition].url, appBaseUrl);
            const workers = navigator.serviceWorker;
            const compatible = worker => matchesServiceWorkerScript(worker?.scriptURL, expected, repositories);
            const updateRequired = (message = "An XShell Service Worker update is required. Close all tabs for this application, then reopen it.", cause) => {
                // Keep a pending Profile selection intact while the browser waits for other clients.
                const error = new Error(message, { cause });
                error.name = "ServiceWorkerUpdateRequiredError";
                return error;
            };
            let registration = await navigator.locks.request(`xshell-service-worker:${appBaseUrl}`, async () => {
                const current = await workers.getRegistration(appBaseUrl);
                const scoped = current?.scope === appBaseUrl ? current : null;
                const active = scoped?.active;
                const pending = scoped?.installing ?? scoped?.waiting;

                // Recheck mutable imports on normal startup while the matching active worker stays available.
                if (compatible(active)) {
                    if (framework.hash === "dev" && !pending && active.state === "activated") {
                        try {
                            await scoped.update();
                        } catch (error) {
                            console.warn("bootstrap: XShell Development Service Worker update check failed. Continuing with the active worker.", error);
                        }
                    }
                    return scoped;
                }
                if (pending || active?.state === "activating") {
                    if (!compatible(pending)) throw updateRequired();
                    return scoped;
                }
                try {
                    return await workers.register(expected.href, { scope: appBaseUrl, type: "classic", updateViaCache: "none" });
                } catch (error) {
                    throw updateRequired(`Cannot install the selected XShell Service Worker: ${error.message}`, error);
                }
            });

            // Bound first installation separately from the durable mapping acknowledgment.
            if (!workers.controller) {
                registration = await new Promise((resolve, reject) => {
                    const timeout = setTimeout(() => reject(updateRequired("The XShell Service Worker did not activate in time.")), 15000);
                    workers.ready.then(ready => { clearTimeout(timeout); resolve(ready); });
                });
            }
            if (registration.scope !== appBaseUrl || !compatible(registration.active)) throw updateRequired();
            const workerReloadKey = "xshellServiceWorkerReload";
            const worker = workers.controller;
            if (!worker) {
                // Allow one intermediate reload per mount while waiting for the worker to take control.
                if (history.state?.[workerReloadKey] === appBasePath) throw updateRequired("The Service Worker did not control the application after reload.");
                history.replaceState({ ...history.state, [workerReloadKey]: appBasePath }, "");
                console.log("bootstrap: page is not controlled ... forcing reload");
                location.reload();
                return false;
            }
            if (worker !== registration.active) throw updateRequired();
            if (history.state?.[workerReloadKey] === appBasePath) {
                const { [workerReloadKey]: ignored, ...state } = history.state;
                history.replaceState(state, "");
            }
            // register mappings with the service worker
            console.log("bootstrap: service worker: registering mappings ...");
            await new Promise((resolve, reject) => {
                const channel = new MessageChannel();
                channel.port1.onmessage = event => {
                    clearTimeout(timeoutId);
                    channel.port1.close();
                    // Require the worker to acknowledge the durable write using the expected protocol.
                    if (event.data?.mappingVersion !== 2) {
                        reject(updateRequired("The active Service Worker uses an incompatible mapping protocol. Reload the application after the worker updates."));
                    } else if (event.data.type === "registered") {
                        resolve();
                    } else if (event.data.type === "error") {
                        reject(new Error(event.data.message || "Service Worker mapping registration failed."));
                    } else {
                        reject(new Error(`Unexpected Service Worker mapping registration response: '${event.data?.type}'.`));
                    }
                };
                const timeoutId = setTimeout(() => {
                    reject(updateRequired("Service Worker did not reply in time"));
                    channel.port1.close();
                }, 5000);
                worker.postMessage({ type: "registerMappings", mappingVersion: 2, payload: { rules: mappings } }, [channel.port2]);
            });
            console.log("bootstrap: service worker: ready");
            return true;
        }
        if (!await installServiceWorker()) return;
        timings.record("service worker installed");


        // import and start xshell
        function getXShellUrl(config) {
            const src = config.xshell?.resolver?.esm?.xshell?.src;
            if (typeof src !== "string" || !src.trim()) throw new Error("Missing XShell entry point: resolver.esm.xshell.src");
            return new URL(src.startsWith("/") ? src.substring(1) : src, appBaseUrl).href;
        }
        function deepFreeze(obj){
            if(obj===null||typeof obj!=="object") return obj;Object.freeze(obj);
            for(const value of Object.values(obj)) deepFreeze(value);
            return obj;
        }
        const xshellUrl = getXShellUrl(config);
        console.log("bootstrap: xshell: import from ... ", xshellUrl);
        const xshellModule = await import(xshellUrl);
        timings.record("xshell instance imported");

        // instantiate XShell class
        if (xshellModule.profileStartupVersion !== 1) {
            throw new Error("The selected XShell framework does not support this Bootstrap's Profile startup contract.");
        }
        const XShell = xshellModule.default;
        const xshell = new XShell();
        console.log("bootstrap: xshell: init", config);
        await xshell.init(deepFreeze(config), timings, { profileStartup, moduleSelection: createModuleSelection(config, profileId, activeAssets) });
        timings.record("xshell initialized");

        // Commit only after initialization, leaving a newer selection from another document alone.
        if (selection?.pending || selection?.rolledBack) {
            try {
                await writeModuleSelection(selection, { modules: installedModules });
            } catch (error) {
                console.warn("Could not finalize the installed module selection.", error);
            }
        }
        if (safeMode || selection?.rolledBack) showStartupNotice(safeMode, selection?.rolledBack);

    } catch (error) {
        // Drop a failed candidate before reloading. A failed restored selection goes straight to the error page.
        timings.record("Failed phase");
        console.error("bootstrap: error", error);
        if (selection?.pending && error?.name !== "ServiceWorkerUpdateRequiredError") {
            try {
                if (await writeModuleSelection(selection, { rolledBack: true })) {
                    location.reload();
                    return;
                }
            } catch (storageError) {
                error = new Error(`${error.message}\nThe previous module selection could not be restored. ${storageError.message}`, { cause: error });
            }
        }
        showBootstrapError(error, safeMode, selection?.rolledBack, appBasePath);
    }
}
