// The host and the framework negotiate this interface before Profile admission.
export const bootstrapVersion = 3;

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

function parseXShellOverrideValue(content) {
    try {
        return JSON.parse(content);
    } catch {
        return content;
    }
}

function fillXShellOverrides(config, elements) {
    // Apply host values to the composed configuration.
    const forbidden = new Set(["__proto__", "prototype", "constructor"]);
    for (const element of elements) {
        const path = element.name.substring("xshell:".length);

        if (path.startsWith("app.")) continue;

        const keys = path.split(".");
        if (keys.some(key => !key || forbidden.has(key))) {
            throw new Error(`Invalid configuration override: ${path}`);
        }

        let target = config.xshell;
        const tempProvider = keys[0] === "services" && keys[1] === "temp" && keys[2] === "options" && keys[3] === "providers";

        for (const [index, key] of keys.slice(0, -1).entries()) {
            if (!Object.hasOwn(target, key)) {
                const missingServiceOptions = index === 2 && key === "options" && keys[0] === "services";
                // Temp host publications can introduce a registration and its private options.
                const missingTempProvider = tempProvider && (index === 3 || index === 4 || (index === 5 && key === "options"));
                if (!missingServiceOptions && !missingTempProvider) throw new Error(`Unknown configuration path: ${path}`);
                target[key] = {};
            }

            target = target[key];

            if (!target || typeof target !== "object" || Array.isArray(target)) {
                throw new Error(`Invalid configuration path: ${path}`);
            }
        }

        target[keys.at(-1)] = parseXShellOverrideValue(element.content);
    }

    return config;
}


// repositories
const moduleIdPattern = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const stableVersionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const generationHashPattern = /^[0-9a-f]{64}(?![\s\S])/;
// The final Base64 data character has two zero padding bits for a 32-byte digest.
const artifactIntegrityPattern = /^sha256-[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=(?![\s\S])/;

function validateArtifactIntegrity(descriptor, hash, context) {
    // Validate the canonical encoding required for each published artifact digest.
    if (hash === "dev") {
        if (Object.hasOwn(descriptor, "integrity")) throw new Error(`Development artifacts must omit integrity: ${context}`);
    } else if (typeof descriptor.integrity !== "string" || !artifactIntegrityPattern.test(descriptor.integrity)) {
        throw new Error(`Invalid or missing SHA-256 integrity: ${context}`);
    }
}

function parseModuleReference(reference) {
    // Parse the reference shape shared by repository resolution and module selection.
    const match = typeof reference === "string" && /^module:([^:]+):(.+)$/.exec(reference);
    if (!match || !moduleIdPattern.test(match[1])) throw new Error(`Invalid module reference: ${reference}`);
    return { id: match[1], version: match[2] };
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
    if (!["^", "~"].includes(operator) || !stableVersionPattern.test(base)) throw new Error(`Invalid version requirement: ${requirement}`);
    const v = version.split(".").map(BigInt), b = base.split(".").map(BigInt);
    if (compareVersions(version, base) < 0) return false;
    if (operator === "~") return v[0] === b[0] && v[1] === b[1];
    return b[0] > 0n ? v[0] === b[0] : b[1] > 0n ? v[0] === 0n && v[1] === b[1] : v[0] === 0n && v[1] === 0n && v[2] === b[2];
}

function selectVersion(versions, requirement) {
    // Select the highest stable version matching the requested requirement.
    return Object.keys(versions).filter(version => matches(version, requirement)).sort((a, b) => compareVersions(b, a))[0];
}

function normalizeRepositoryUrl(repositoryUrl, baseUrl) {
    // Resolve the host-configured catalog URL against the document base.
    if (!repositoryUrl.endsWith("index.json")) throw new Error(`Invalid repository URL: ${repositoryUrl}`);
    return new URL(repositoryUrl, baseUrl).href;
}

function resolvePublishedUrl(baseUrl, path) {
    // Encode decoded path segments once and keep the result within the generation.
    const segments = path.slice(1).split("/");
    const first = segments[0].toLowerCase();
    if (!path.startsWith("/") || !path.isWellFormed() || /%[0-9a-f]{2}/i.test(path) ||
        (first === "module.zip" && path !== "/module.zip") || (first === "manifest.json" && path !== "/manifest.json") ||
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
        resolvePublishedUrl(baseUrl, path);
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
        files.set(path, file);
    }
    if (!files.has("/manifest.json")) throw new Error(`The file inventory must list /manifest.json: ${context}`);
    if (hash === "dev" ? files.has("/module.zip") : !files.has("/module.zip")) {
        throw new Error(`Invalid ZIP publication: ${context}. Only Production generations list /module.zip.`);
    }
    return { name, version, hash, baseUrl, repositoryPosition, dependencies: entry.dependencies, files,
        manifestUrl: resolvePublishedUrl(baseUrl, "/manifest.json") };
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
        const url = normalizeRepositoryUrl(repositoryUrls[position], baseUrl);
        const repositoryIndex = await fetchIndex(url);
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
const VERSION = 2;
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
                    else this.#upgrade(request.transaction.objectStore(STORE));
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

function createModuleSelection({ app, modules }, profileId) {
    // Supply the Modules Service with the Bootstrap's storage and version selection operations.
    const { id: rootId, basePath, baseUrl, safeMode, requiredModules, repositories } = app;
    const repositoryUrls = repositories?.map(repository => repository.url) ?? [];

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
        async getInstalledModules() {
            // Read pending selections so safe mode can inspect the next startup.
            const snapshot = readSelection();
            return Object.freeze(snapshot.pending ?? snapshot.modules);
        },

        async getAvailableModules({ signal } = {}) {
            // Return one entry per available module from the first catalog advertising it.
            const { repositoriesByPosition, failedRepositories } = await loadRepositories(repositoryUrls, baseUrl, { signal });
            const available = new Map();
            for (const [position, { url, modules: catalogModules }] of repositoriesByPosition) {
                for (const id of catalogModules.keys()) {
                    if (id === "xshell" || id === rootId || Object.hasOwn(modules, id) || available.has(id)) continue;
                    available.set(id, { id, url, repository: repositories[position].id });
                }
            }
            return { modules: [...available.values()].sort((a, b) => a.id.localeCompare(b.id)),
                loadedRepositories: repositoriesByPosition.size, failedRepositories };
        },

        async getRepository(position, { signal } = {}) {
            // Report the latest stable version and its manifest URL from the index.
            const { repository, modules } = await inspectRepository(position, signal);
            const entries = Array.from(modules, ([id, versions]) => {
                const version = selectVersion(versions, "latest") ?? null;
                let manifestUrl = null;
                if (version) {
                    try { manifestUrl = readGeneration(id, version, versions[version], repository.url, position).manifestUrl; }
                    catch { /* Leave a broken entry visible without offering its manifest URL. */ }
                }
                return { id, version, url: repository.url, manifestUrl };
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
            const definition = await loadModuleManifest(module, signal);
            signal?.throwIfAborted();
            return { definition, dependencies: module.dependencies, repository, repositoryPosition: module.repositoryPosition,
                assetsUrl: module.assetsUrl, configUrl: module.manifestUrl };
        },

        async resolveInstallation(id, { signal } = {}) {
            // Resolve the requested module from the catalogs before showing the installation confirmation.
            if (safeMode) throw new Error("Exit safe mode to install a module.");
            checkInstallableModuleId(id, rootId);
            const { version, repositoryPosition, manifestUrl, hash, files } = await resolveRepositoryVersion(`module:${id}:latest`, signal);
            return { id, reference: `module:${id}:${version}`, version, repository: repositories[repositoryPosition], configUrl: manifestUrl, hash,
                ...(hash === "dev" ? {} : { integrity: toIntegrity(files.get("/manifest.json").hash) }) };
        },

        async install(reference, candidate) {
            // Check the exact generation against the configured repositories before staging it.
            if (safeMode) throw new Error("Exit safe mode to install a module.");
            const { id, version } = parseInstalledModule(reference, rootId);
            if (requiredModules?.includes(id) && modules[id].version !== version) {
                throw new Error(`Module '${id}' is required at version ${modules[id].version}.`);
            }
            // Recheck the confirmed source using the same precedence as the next bootstrap.
            const changed = "The installation candidate changed or is unavailable. Confirm installation again.";
            const { repositoryPosition, manifestUrl, hash, files } = await resolveRepositoryVersion(reference).catch(error => {
                if (candidate) throw new Error(changed, { cause: error });
                throw error;
            });
            const repository = repositories[repositoryPosition];
            const integrity = hash === "dev" ? undefined : toIntegrity(files.get("/manifest.json").hash);
            if (candidate && (candidate.id !== id || candidate.version !== version || candidate.reference !== reference ||
                candidate.configUrl !== manifestUrl || candidate.hash !== hash || candidate.integrity !== integrity ||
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

// module manifests
async function loadModuleManifest(module, signal) {
    // Let Fetch verify the exact production response bytes using the selected catalog digest.
    const context = `${module.name}@${module.version} (${module.manifestUrl})`;
    signal?.throwIfAborted();
    const file = module.files?.get("/manifest.json");
    if (!file || (module.hash === "dev" ? file.hash !== null : typeof file.hash !== "string" || !generationHashPattern.test(file.hash))) {
        throw new Error(`Invalid or missing SHA-256 hash for published manifest: ${context}`);
    }
    const options = { signal };
    if (file.hash !== null) options.integrity = toIntegrity(file.hash);
    let response;
    try {
        response = await fetch(module.manifestUrl, options);
    } catch (error) {
        if (signal?.aborted || error?.name === "AbortError") throw error;
        throw new Error(`Cannot fetch manifest: ${context}`, { cause: error });
    }
    if (!response.ok) throw new Error(`Cannot load manifest: ${context} (HTTP ${response.status})`);

    // Validate the selected descriptor and resolve its physical assets address.
    const bytes = await response.arrayBuffer();
    if (file.size !== null && bytes.byteLength !== file.size) {
        throw new Error(`Manifest size does not match the repository index: ${module.manifestUrl}`);
    }
    const manifest = JSON.parse(new TextDecoder().decode(bytes));
    const definition = module.name === "xshell" ? manifest.xshell : manifest.modules?.[module.name];
    if (!definition || definition.version !== module.version) throw new Error(`Invalid manifest: ${module.manifestUrl}`);
    if (module.hash !== "dev" && definition.hash !== module.hash) throw new Error(`Manifest hash does not match the repository index: ${module.manifestUrl}`);
    // Check publication metadata before using the manifest's asset container.
    const declaration = definition.package;
    if (Object.hasOwn(definition, "package") && (!declaration || typeof declaration !== "object" ||
        Array.isArray(declaration) || Object.keys(declaration).some(key => key !== "publish"))) {
        throw new Error(`Invalid package declaration: ${module.manifestUrl}`);
    }
    const paths = declaration && Object.hasOwn(declaration, "publish") ? declaration.publish : [];
    if (!Array.isArray(paths) || paths.some(path => typeof path !== "string" || ["/manifest.json", "/module.zip"].includes(path) || !module.files.has(path)) ||
        new Set(paths).size !== paths.length || module.files.size !== paths.length + (module.hash === "dev" ? 1 : 2)) {
        throw new Error(`Published artifacts do not match the manifest declaration: ${module.manifestUrl}`);
    }
    if (module.hash !== "dev" && paths.length) {
        const inventory = Array.isArray(definition.files) ? definition.files : [];
        for (const path of paths) {
            const canonical = inventory.filter(file => file?.path === path);
            const physical = module.files.get(path);
            if (canonical.length !== 1 || canonical[0].hash !== physical.hash || canonical[0].size !== physical.size) {
                throw new Error(`Published artifact '${path}' does not match canonical inventory metadata: ${module.manifestUrl}`);
            }
        }
    }
    const value = definition.assets?.url ?? "url:./";
    if (typeof value !== "string" || !value.startsWith("url:")) throw new Error(`Invalid assets.url: ${module.name}`);
    const assetsUrl = new URL(value.slice(4).trim(), module.manifestUrl);
    if (!["http:", "https:"].includes(assetsUrl.protocol) || assetsUrl.search || assetsUrl.hash) throw new Error(`Invalid assets URL: ${value}`);
    validateArtifactIntegrity(definition.assets ?? {}, module.hash, assetsUrl.href);
    if (module.hash !== "dev" && definition.assets.integrity !== toIntegrity(module.files.get("/module.zip").hash)) {
        throw new Error(`Manifest ZIP integrity does not match the repository index: ${module.manifestUrl}`);
    }
    module.manifest = manifest;
    module.assetsUrl = assetsUrl.href;
    return definition;
}

// module graph
function extendModuleGraph({ root, order: rootOrder }, installed, resolveVersion) {
    // The host's selections stay authoritative throughout optional dependency discovery.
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
function validateInstalledContributions(order, root, requiredModules) {
    // Protect the host-selected identities from additional manifest contributions.
    const required = new Set(requiredModules);
    for (const module of order.slice(1, -1)) {
        if (required.has(module.name)) continue;
        if (Object.hasOwn(module.manifest.modules ?? {}, root.name) ||
            Object.hasOwn(module.manifest.modules ?? {}, "xshell") ||
            ["version", "hash", "builtAt", "files"].some(key => Object.hasOwn(module.manifest.xshell ?? {}, key))) {
            throw new Error(`Module '${module.name}' cannot contribute the application root or XShell generation metadata.`);
        }
    }
}

function mergeManifests(order) {
    // Merge normalized manifests in dependency order, preserving generation metadata.
    const [framework] = order;
    const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);
    const mergeArray = (target, source) => {
        // Index existing contributions at their first occurrence.
        const result = [...target];
        const indexes = new Map();
        const getId = item => isObject(item) && typeof item.id === "string" && item.id ? item.id : null;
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
        if (isObject(source)) return merge(isObject(target) ? target : {}, source);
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
    // Identity Provider identifiers own records. A second declaration would silently change that ownership.
    const identityProviders = new Set();
    const config = order.reduce((result, module) => {
        const providers = module.manifest.xshell?.services?.identities?.options?.providers;
        if (providers !== undefined && !isObject(providers)) throw new Error("Identity Provider registrations must be an object.");
        for (const id of Object.keys(providers ?? {})) {
            if (identityProviders.has(id)) throw new Error(`Duplicate Identity Provider registration '${id}'.`);
            identityProviders.add(id);
        }
        return merge(result, module.manifest);
    }, {});

    // Restore fields owned by the selected framework, including absent optional metadata.
    const frameworkDefinition = framework.manifest.xshell;
    const frameworkEntry = frameworkDefinition?.resolver?.esm?.xshell;
    if (typeof frameworkEntry?.src !== "string" || !frameworkEntry.src) throw new Error("Selected XShell framework does not define resolver.esm.xshell.src");
    config.xshell.resolver.esm.xshell = structuredClone(frameworkEntry);
    for (const key of ["label", "description", "tags", "icon"]) {
        if (Object.hasOwn(frameworkDefinition, key)) config.xshell[key] = structuredClone(frameworkDefinition[key]);
        else delete config.xshell[key];
    }

    config.xshell.assets ??= {};
    config.xshell.assets.url = framework.assetsUrl;
    config.xshell.assets.path = framework.assetsPath;
    if (framework.hash !== "dev") config.xshell.hash = framework.hash;
    if (frameworkDefinition.assets?.integrity === undefined) delete config.xshell.assets.integrity;
    else config.xshell.assets.integrity = frameworkDefinition.assets.integrity;
    config.xshell.configUrl = framework.manifestUrl;
    // Restore generation-owned Module metadata, including optional defaults.
    for (const module of order) {
        if (module.name === "xshell") continue;
        const definition = config.modules?.[module.name];
        if (!definition) throw new Error(`Missing module definition: ${module.name}`);
        const ownedDefinition = module.manifest.modules[module.name];
        if (Object.hasOwn(ownedDefinition, "defaults")) definition.defaults = structuredClone(ownedDefinition.defaults);
        else delete definition.defaults;
        definition.assets ??= {};
        definition.assets.url = module.assetsUrl;
        definition.assets.path = module.assetsPath;
        if (module.hash !== "dev") definition.hash = module.hash;
        if (ownedDefinition.assets?.integrity === undefined) delete definition.assets.integrity;
        else definition.assets.integrity = ownedDefinition.assets.integrity;
        definition.configUrl = module.manifestUrl;
    }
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
export async function start({ appBasePath, appBaseUrl, environment, params, overrides, repositories, graph, resolveVersion, timings }) {
    // Admit the tab to its Profile before reading its optional module selection.
    const safeMode = new URL(location.href).searchParams.get("xshell.safe") === "true";
    const { root: app } = graph;
    let selection;
    try {
        const profileStartup = await initializeProfile(appBasePath);
        const profileId = profileStartup.profile.id;
        timings.record("profile admitted");
        const installedModules = safeMode ? [] : (selection = readModuleSelection(appBasePath, app.name, profileId)).pending ?? selection.modules;
        const { order, requiredModules } = extendModuleGraph(graph, installedModules, resolveVersion);

        // Read and verify every selected descriptor after admitting the Profile and extending the graph.
        console.log("bootstrap: loading module manifests ...");
        await Promise.all(order.map(module => loadModuleManifest(module)));
        timings.record("modules manifests downloaded");

        // Normalize manifest URLs before merging
        const assetsBasePath = "/_assets";
        function normalizeUrl(value, module, declaringPath = "/manifest.json", restoreBracesInUrl = true) {
            // Return literal text before interpreting any URL syntax.
            if (typeof value !== "string") return value;
            if (value.startsWith("literal:")) return value.slice(8);

            // Resolve application, physical manifest, and virtual module URLs.
            const restoreBraces = url => restoreBracesInUrl ? url.replace(/%7B/gi, "{").replace(/%7D/gi, "}") : url;
            if (value.startsWith("app:")) {
                const root = new URL(appBaseUrl);
                const url = new URL(value.slice(4).trim().replace(/^\/+/, ""), root);
                if (url.origin !== root.origin || !url.pathname.startsWith(root.pathname)) throw new Error(`Application URL escapes app root: ${value}`);
                return restoreBraces(url.href);
            }
            if (value.startsWith("url:")) return restoreBraces(new URL(value.slice(4).trim(), module.manifestUrl).href);
            if (/^[a-z][a-z0-9+.-]*:/i.test(value)) return value;
            if (!value.startsWith("/") && !value.startsWith("./") && !value.startsWith("../")) return value;
            const root = new URL(`.${module.assetsPath}/`, appBaseUrl);
            const url = value.startsWith("/") ? new URL(value.slice(1), root) : new URL(value, new URL(declaringPath.replace(/^\/+/, ""), root));
            if (url.origin !== root.origin || !url.pathname.startsWith(root.pathname)) throw new Error(`Module URL escapes asset root: ${value}`);
            return restoreBraces(url.pathname.slice(new URL(appBaseUrl).pathname.length - 1) + url.search + url.hash);
        }
        function normalizeManifest(value, module, declaringPath = "/manifest.json", manifestPath = []) {
            if (Array.isArray(value)) return value.map((item, index) => normalizeManifest(item, module, declaringPath, [...manifestPath, index]));
            if (value && typeof value === "object") {
                // Omit packaging metadata from the configuration copy before traversing its values.
                const descriptor = manifestPath.length === 0 || manifestPath.length === 1 && manifestPath[0] === "xshell" ||
                    manifestPath.length === 2 && manifestPath[0] === "modules" && typeof manifestPath[1] === "string";
                const entries = Object.entries(value).filter(([key]) => key !== "package" || !descriptor);
                return Object.fromEntries(entries.map(([key, item]) => {
                    // Framework display text and tags are literal values.
                    const frameworkText = manifestPath.length === 1 && manifestPath[0] === "xshell" &&
                        (key === "label" || key === "description" || key === "tags");
                    // Module defaults contain literal engine names and are validated after composition.
                    const moduleDefaults = key === "defaults" && manifestPath.length === 2 && manifestPath[0] === "modules";
                    // Generated resource metadata is literal only at framework and module file-inventory locations.
                    const inventoryResource = key === "resource" && (
                        manifestPath.length === 3 && manifestPath[0] === "xshell" && manifestPath[1] === "files" && Number.isInteger(manifestPath[2]) ||
                        manifestPath.length === 4 && manifestPath[0] === "modules" && typeof manifestPath[1] === "string" &&
                            manifestPath[2] === "files" && Number.isInteger(manifestPath[3]));
                    return [key, frameworkText || moduleDefaults || inventoryResource ? item : normalizeManifest(item, module, declaringPath, [...manifestPath, key])];
                }));
            }
            // Carry literal resolver template braces through URL serialization while preserving authored escapes.
            if (manifestPath.length === 5 && manifestPath[0] === "xshell" && manifestPath[1] === "resolver" && manifestPath[4] === "src") {
                if (typeof value !== "string" || value.startsWith("literal:") || !/[{}]/.test(value))
                    return normalizeUrl(value, module, declaringPath, false);
                const context = (value + appBaseUrl + module.assetsPath + module.manifestUrl).toLowerCase();
                let marker = "__xshell_brace_";
                while (context.includes(marker)) marker += "_";
                const template = value.replace(/[{}]/g, brace => marker + (brace === "{" ? "open" : "close"));
                return normalizeUrl(template, module, declaringPath, false).replaceAll(marker + "open", "{").replaceAll(marker + "close", "}");
            }
            return normalizeUrl(value, module, declaringPath);
        }
        for (const module of order) {
            const definition = module.name === "xshell" ? module.manifest.xshell : module.manifest.modules[module.name];
            if (Object.hasOwn(definition.assets ?? {}, "path")) throw new Error(`Module '${module.name}' must not define generated assets.path.`);
            const generation = environment?.toLowerCase() === "development" ? `${module.version}.dev` : `${module.version}.${module.hash}`;
            if (environment?.toLowerCase() !== "development" && module.hash === "dev") throw new Error(`Development generation in Production: ${module.name}@${module.version}`);
            module.assetsPath = `${assetsBasePath}/${module.name}/${generation}`;
            module.manifest = normalizeManifest(module.manifest, module);
            const normalizedDefinition = module.name === "xshell" ? module.manifest.xshell : module.manifest.modules[module.name];
            normalizedDefinition.assets ??= {};
            normalizedDefinition.assets.url = module.assetsUrl;
            normalizedDefinition.assets.path = module.assetsPath;
        }
        timings.record("modules normalized");


        console.log("bootstrap: merging module manifests ...");
        validateInstalledContributions(order, app, requiredModules);
        let config = mergeManifests(order);
        const effectiveRoot = config.modules[app.name];
        if (!effectiveRoot) throw new Error(`Root module '${app.name}' not found.`);
        effectiveRoot.params = Object.fromEntries(new URLSearchParams(params));

        config.app = {
            id: app.name,
            label: effectiveRoot.label ?? "",
            version: effectiveRoot.version,
            copyright: effectiveRoot.copyright ?? "",
            icon: effectiveRoot.icon ?? "",
            basePath: appBasePath,
            baseUrl: appBaseUrl,
            params: effectiveRoot.params,
            repositories,
            installedModules,
            requiredModules,
            safeMode,
            environment: environment
        };
        timings.record("app config filled");


        // Fill config
        function fillXShell(config) {
            config.xshell.assets.basePath = assetsBasePath;
            return config;
        }
        function fillXShellResolverRules(config) {
            const resolver = config.xshell.resolver;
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
                        resolver[type][`${ownerId}:{name}`] ??= {
                            src: `${directoryPath}{name}.js`, loader: `${type}-js`, cache: true,
                            moduleId: ownerId, modulePath: directoryPath.slice(0, -1)
                        };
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
                resolver.esm[`${frameworkAssetsPath}/{path}.js`] ??= {
                    src: `${frameworkAssetsPath}/{path}.js`,
                    loader: "esm-js",
                    cache: true,
                    moduleId: "xshell",
                    modulePath: frameworkAssetsPath
                };
                addContractDeclarations("XShell", "xshell", frameworkAssetsPath, config.xshell.files);
                addSchemaDeclarations("XShell", "xshell", frameworkAssetsPath, config.xshell.files);
                addOperationDeclarations("XShell", "xshell", frameworkAssetsPath, config.xshell.files);
            }

            for (const [moduleId, module] of Object.entries(config.modules)) {
                const moduleAssetsPath = module.assets.path;
                // icon
                resolver.icon ??= {};
                resolver.icon[moduleId] ??= {
                    src: `${moduleAssetsPath}/icons/${moduleId}.svg`,
                    loader: "icon-svg",
                    cache: true,
                    moduleId,
                    modulePath: moduleAssetsPath
                };
                resolver.icon[`${moduleId}-{name}`] ??= {
                    src: `${moduleAssetsPath}/icons/${moduleId}-{name}.svg`,
                    loader: "icon-svg",
                    cache: true,
                    moduleId,
                    modulePath: moduleAssetsPath
                };
                resolver.icon[`${moduleId}:${moduleId}-{name}`] ??= {
                    src: `${moduleAssetsPath}/icons/${moduleId}-{name}.svg`,
                    loader: "icon-svg",
                    cache: true,
                    moduleId,
                    modulePath: moduleAssetsPath
                };

                // layout
                resolver.layout ??= {};
                resolver.layout[`${moduleId}-layout-{name}`] ??= {
                    src: `${moduleAssetsPath}/layouts/${moduleId}-layout-{name}.js`,
                    loader: "component-js",
                    cache: true,
                    moduleId,
                    modulePath: moduleAssetsPath
                };
                resolver.layout[`${moduleId}:${moduleId}-layout-{name}`] ??= {
                    src: `${moduleAssetsPath}/layouts/${moduleId}-layout-{name}.js`,
                    loader: "component-js",
                    cache: true,
                    moduleId,
                    modulePath: moduleAssetsPath
                };

                // component
                resolver.component ??= {};
                resolver.component[`${moduleId}-{name}`] ??= {
                    src: `${moduleAssetsPath}/components/${moduleId}-{name}.js`,
                    loader: "component-js",
                    cache: true,
                    moduleId,
                    modulePath: moduleAssetsPath
                };
                resolver.component[`${moduleId}`] ??= {
                    src: `${moduleAssetsPath}/components/${moduleId}.js`,
                    loader: "component-js",
                    cache: true,
                    moduleId,
                    modulePath: moduleAssetsPath
                };
                resolver.component[`${moduleId}:${moduleId}-{name}`] ??= {
                    src: `${moduleAssetsPath}/components/${moduleId}-{name}.js`,
                    loader: "component-js",
                    cache: true,
                    moduleId,
                    modulePath: moduleAssetsPath
                };

                // page
                resolver.page ??= {};
                resolver.page[`${moduleAssetsPath}/{path}.js`] ??= {
                    src: `${moduleAssetsPath}/{path}.js`,
                    loader: "page-js",
                    cache: true,
                    cacheMode: "path",
                    moduleId,
                    modulePath: moduleAssetsPath
                };
                resolver.page[`${moduleId}:/{path}.js`] ??= {
                    src: `${moduleAssetsPath}/{path}.js`,
                    loader: "page-js",
                    cache: true,
                    cacheMode: "path",
                    moduleId,
                    modulePath: moduleAssetsPath
                };
                resolver.page[`${moduleAssetsPath}/{path}.html`] ??= {
                    src: `${moduleAssetsPath}/{path}.js`,
                    loader: "page-js",
                    cache: true,
                    cacheMode: "path",
                    moduleId,
                    modulePath: moduleAssetsPath
                };
                resolver.page[`${moduleId}:/{path}.html`] ??= {
                    src: `${moduleAssetsPath}/{path}.js`,
                    loader: "page-js",
                    cache: true,
                    cacheMode: "path",
                    moduleId,
                    modulePath: moduleAssetsPath
                };
                resolver.page[`${moduleAssetsPath}/{path}.md`] ??= {
                    src: `${moduleAssetsPath}/{path}.md`,
                    loader: "page-md",
                    cache: true,
                    cacheMode: "path",
                    moduleId,
                    modulePath: moduleAssetsPath
                };
                resolver.page[`${moduleId}:/{path}.md`] ??= {
                    src: `${moduleAssetsPath}/{path}.md`,
                    loader: "page-md",
                    cache: true,
                    cacheMode: "path",
                    moduleId,
                    modulePath: moduleAssetsPath
                };

                // ES module
                resolver.esm ??= {};
                resolver.esm[`${moduleId}-{name}`] ??= {
                    src: `${moduleAssetsPath}/${moduleId}-{name}.js`,
                    loader: "esm-js",
                    cache: true,
                    moduleId,
                    modulePath: moduleAssetsPath
                };
                resolver.esm[`${moduleId}:${moduleId}-{name}`] ??= {
                    src: `${moduleAssetsPath}/${moduleId}-{name}.js`,
                    loader: "esm-js",
                    cache: true,
                    moduleId,
                    modulePath: moduleAssetsPath
                };
                resolver.esm[`${moduleAssetsPath}/{path}.js`] ??= {
                    src: `${moduleAssetsPath}/{path}.js`,
                    loader: "esm-js",
                    cache: true,
                    moduleId,
                    modulePath: moduleAssetsPath
                };
                resolver.esm[`${moduleId}:/{path}.js`] ??= {
                    src: `${moduleAssetsPath}/{path}.js`,
                    loader: "esm-js",
                    cache: true,
                    moduleId,
                    modulePath: moduleAssetsPath
                };

                // style
                resolver.style ??= {};
                resolver.style[`${moduleAssetsPath}/{path}.css`] ??= {
                    src: `${moduleAssetsPath}/{path}.css`,
                    loader: "style-css",
                    cache: true,
                    moduleId,
                    modulePath: moduleAssetsPath
                };
                resolver.style[`${moduleId}:/{path}.css`] ??= {
                    src: `${moduleAssetsPath}/{path}.css`,
                    loader: "style-css",
                    cache: true,
                    moduleId,
                    modulePath: moduleAssetsPath
                };

                // string
                resolver.string ??= {};
                resolver.string[`${moduleAssetsPath}/{path}`] ??= {
                    src: `${moduleAssetsPath}/{path}`,
                    loader: "string-any",
                    cache: false,
                    moduleId,
                    modulePath: moduleAssetsPath
                };
                resolver.string[`${moduleId}:/{path}`] ??= {
                    src: `${moduleAssetsPath}/{path}`,
                    loader: "string-any",
                    cache: false,
                    moduleId,
                    modulePath: moduleAssetsPath
                };

                // object
                resolver.object ??= {};
                resolver.object[`${moduleAssetsPath}/{path}`] ??= {
                    src: `${moduleAssetsPath}/{path}`,
                    loader: "object-json",
                    cache: false,
                    moduleId,
                    modulePath: moduleAssetsPath
                };
                resolver.object[`${moduleId}:/{path}`] ??= {
                    src: `${moduleAssetsPath}/{path}`,
                    loader: "object-json",
                    cache: false,
                    moduleId,
                    modulePath: moduleAssetsPath
                };

                // bytes
                resolver.bytes ??= {};
                resolver.bytes[`${moduleAssetsPath}/{path}`] ??= {
                    src: `${moduleAssetsPath}/{path}`,
                    loader: "bytes-any",
                    cache: false,
                    moduleId,
                    modulePath: moduleAssetsPath
                };
                resolver.bytes[`${moduleId}:/{path}`] ??= {
                    src: `${moduleAssetsPath}/{path}`,
                    loader: "bytes-any",
                    cache: false,
                    moduleId,
                    modulePath: moduleAssetsPath
                };

                // datasets
                resolver.dataset ??= {};
                resolver.dataset[`${moduleAssetsPath}/{path}`] ??= {
                    src: `${moduleAssetsPath}/{path}`,
                    loader: "dataset-url",
                    cache: false,
                    moduleId,
                    modulePath: moduleAssetsPath
                };
                resolver.dataset[`${moduleId}:{name}`] ??= {
                    src: `${moduleAssetsPath}/datasets/{name}.json`,
                    loader: "dataset-url",
                    cache: false,
                    moduleId,
                    modulePath: moduleAssetsPath
                };
                resolver.dataset[`${moduleId}:/{path}`] ??= {
                    src: `${moduleAssetsPath}/{path}`,
                    loader: "dataset-url",
                    cache: false,
                    moduleId,
                    modulePath: moduleAssetsPath
                };

                // schemas
                resolver.schema ??= {};
                resolver.schema[`${moduleId}:{name}`] ??= {
                    src: `${moduleAssetsPath}/schemas/{name}.schema.json`,
                    loader: "schema-json",
                    cache: true,
                    moduleId,
                    modulePath: moduleAssetsPath
                };
                resolver.schema[`${moduleId}:/{path}`] ??= {
                    src: `${moduleAssetsPath}/{path}`,
                    loader: "schema-json",
                    cache: true,
                    moduleId,
                    modulePath: moduleAssetsPath
                };
                addSchemaDeclarations("module", moduleId, moduleAssetsPath, module.files);

                // contracts
                const moduleAssetsPathContracts = moduleAssetsPath + "/contracts";
                resolver.contract[`${moduleId}:{name}`] ??= {
                    src: `${moduleAssetsPathContracts}/{name}.json`,
                    loader: "object-json",
                    cache: true,
                    moduleId,
                    modulePath: moduleAssetsPathContracts
                };
                addContractDeclarations("module", moduleId, moduleAssetsPath, module.files);

                addOperationDeclarations("module", moduleId, moduleAssetsPath, module.files);
            }

            return config;
        }
        config = fillXShell(config);
        config = fillModuleDefaults(config);
        config = fillXShellResolverRules(config);
        const { url, path, integrity } = config.xshell.assets;
        config = fillXShellOverrides(config, overrides);

        // Keep host overrides from replacing the verified framework's physical container or its digest.
        if (integrity === undefined) delete config.xshell.assets.integrity;
        else Object.assign(config.xshell.assets, { url, path, integrity });

        // Keep the repository selected by resolution even when it points to an externally hosted manifest.
        for (const module of order) {
            const definition = module.name === "xshell" ? config.xshell : config.modules[module.name];
            definition.repositoryId = repositories[module.repositoryPosition].id;
        }
        timings.record("app config filled with missing values");

        // Install service worker
        async function installServiceWorker(config) {
            console.log("bootstrap: service worker: installing ...");
            // generate the mappings requested by this effective application generation after all asset locations are finalized
            config.xshell.serviceWorker ??= {};
            config.xshell.serviceWorker.mappings = [["xshell", config.xshell], ...Object.entries(config.modules)].map(([moduleId, module]) => ({
                src: new URL(module.assets.path.substring(1), appBaseUrl).href,
                dst: module.assets.url,
                ...(module.assets.integrity === undefined ? {} : { integrity: module.assets.integrity }),
                version: module.version,
                name: moduleId,
                exceptions: [module.configUrl]
            }));
            // register service worker with the generated mappings
            await navigator.serviceWorker.register(appBasePath + "/sw.js", {
                scope: appBasePath + "/"
            });
            console.log("bootstrap: service worker: rules: ", config.xshell.serviceWorker.mappings);
            // wait for ready
            console.log("bootstrap: service worker: waiting for ready ...");
            await navigator.serviceWorker.ready;
            const workerReloadKey = "xshellServiceWorkerReload";
            const worker = navigator.serviceWorker.controller;
            if (!worker) {
                // Allow one intermediate reload per mount while waiting for the worker to take control.
                if (history.state?.[workerReloadKey] === appBasePath) throw new Error("The Service Worker did not control the application after reload.");
                history.replaceState({ ...history.state, [workerReloadKey]: appBasePath }, "");
                console.log("bootstrap: page is not controlled ... forcing reload");
                location.reload();
                return false;
            }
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
                    if (event.data?.type === "registered") {
                        // A previous worker may still control this tab during a rolling update.
                        if (event.data.zipIntegrity !== true) {
                            reject(new Error("The active Service Worker does not verify ZIP integrity. Reload the application after the worker updates."));
                        } else resolve();
                    } else if (event.data?.type === "error") {
                        debugger;
                        reject(new Error(event.data.message || "Service Worker mapping registration failed."));
                    } else {
                        reject(new Error(`Unexpected Service Worker mapping registration response: '${event.data?.type}'.`));
                    }
                };
                const timeoutId = setTimeout(() => {
                    reject(new Error("Service Worker did not reply in time"));
                    channel.port1.close();
                }, 5000);
                worker.postMessage({ type: "registerMappings", payload: { rules: config.xshell.serviceWorker.mappings } }, [channel.port2]);
            });
            console.log("bootstrap: service worker: ready");
            return true;
        }
        if (!await installServiceWorker(config)) return;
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
        await xshell.init(deepFreeze(config), timings, { profileStartup, moduleSelection: createModuleSelection(config, profileId) });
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
        if (selection?.pending) {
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
