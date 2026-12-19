// The deployment embeds JSON text so parsing preserves authored property names.
const applicationJson = /* xshell-application */ "{}";

// timings
const started = performance.now();
const timings = {
    startTimeMs: performance.timeOrigin + started,
    started,
    previous: started,
    checkpoints: [],
    record(phase) {
        // Record elapsed time since the previous checkpoint and startup
        const now = performance.now();
        this.checkpoints.push({
            phase,
            durationMs: +(now - this.previous).toFixed(2),
            totalMs: +(now - this.started).toFixed(2)
        });
        this.previous = now;
    }
};
timings.record("start");

// ui
function showSpinner() {
    document.addEventListener("DOMContentLoaded", () => {
        const stylesheet = new CSSStyleSheet();
        stylesheet.replaceSync(`
            body {padding:0; margin:0;}
            .spinner {
                display:block;width:100%;
                background:#cccccc;height:.4em;border-radius:.25em;position:absolute;top:50%;left:50%;
                transform:translate(-50%, -50%);width:12em;visibility:hidden;
                animation:spinnerShowDiv 0s forwards;animation-delay:200ms;
            }
            .spinner div {
                display:block;animation:spinnerProgressBar 2s ease-in-out;animation-delay:200ms;
                animation-fill-mode:both;animation-iteration-count:infinite;
                background:#006CE0;height:.4em;border-radius:.25em;position:absolute;
            }
            @keyframes spinnerProgressBar { 0% {left:0;width:0;} 50% {left:0;width:100%;} 100% {left:100%;width:0;} }
            @keyframes spinnerShowDiv { to {visibility:visible;} }
        `);

        document.adoptedStyleSheets = [...document.adoptedStyleSheets, stylesheet];

        const div = document.createElement("DIV");
        div.innerHTML = "<div></div>";
        div.className = "spinner";
        document.body.appendChild(div);
    });
}
function hideSpinner() {
    document.querySelector(".spinner")?.remove();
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

function* readHistory(name, entries, repositoryUrl, position) {
    // Reject duplicate directory identities and validate every advertised generation in this history.
    const identities = new Set();
    for (const entry of entries) {
        const generation = readGeneration(name, entry, repositoryUrl, position);
        if (identities.has(entry.version)) throw new Error("Duplicate generation identity: " + name + "@" + entry.version);
        identities.add(entry.version);
        yield generation;
    }
}

function selectGeneration(name, entries, requirement, repositoryUrl, position) {
    // Select the highest matching stable version, replacing ties in catalog order.
    let selected;
    for (const generation of readHistory(name, entries, repositoryUrl, position)) {
        const { version } = generation;
        if (matches(version, requirement) && (!selected || compareVersions(version, selected.version) >= 0)) selected = generation;
    }
    return selected;
}

// Keep catalog URL validation aligned with the self-contained framework Bootstrap and worker.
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

function prepareApplication(application, appBaseUrl) {
    // Validate startup input types before using any part of the index.
    const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);
    if (!isObject(application) || Object.keys(application).some(key => !["root", "environment", "repositories", "params", "xshell"].includes(key))) {
        throw new Error("Invalid application configuration. Expected root, environment and repositories, with optional params and xshell.");
    }
    const { root, environment, repositories, params = {}, xshell = {} } = application;
    parseModuleReference(root, `module reference at the application root of '${appBaseUrl}'`);
    if (typeof environment !== "string" || !environment.trim()) throw new Error("Application environment must be a non-empty string.");
    if (!Array.isArray(repositories) || !repositories.length) throw new Error("Application repositories must be a non-empty array of index URLs.");
    if (!isObject(params) || Object.values(params).some(value => typeof value !== "string")) {
        throw new Error("Application params must be an object with string values.");
    }

    // Keep the XShell contribution opaque and reject unsafe keys throughout its JSON structure.
    const forbidden = new Set(["__proto__", "prototype", "constructor"]);
    const safeValue = value => Array.isArray(value) ? value.every(safeValue) : !isObject(value) ||
        Object.entries(value).every(([key, member]) => !forbidden.has(key) && safeValue(member));
    if (!isObject(xshell) || !safeValue(xshell)) throw new Error("Application xshell must be an object with safe property names.");

    // Resolve every catalog URL against the application root, preserving order and duplicates.
    const repositoryUrls = repositories.map((reference, position) => {
        const url = resolveRepositoryIndex(reference, appBaseUrl);
        if (!url) {
            throw new Error(`Invalid application repositories[${position}]. Expected an HTTP(S) URL ending in /index.json without credentials, query or fragment.`);
        }
        return url.href;
    });
    return { root, environment, repositoryUrls, params, xshell };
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

function readGeneration(name, entry, repositoryUrl, repositoryPosition) {
    // Split at the final dot to keep prerelease and build metadata in the semantic version.
    const isRecord = value => value !== null && typeof value === "object" && !Array.isArray(value);
    if (!isRecord(entry) || typeof entry.version !== "string") throw new Error("Invalid repository generation version: " + name);
    const context = name + "@" + entry.version;
    const separator = entry.version.lastIndexOf(".");
    const version = entry.version.slice(0, separator), hash = entry.version.slice(separator + 1);
    const semanticVersion = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-(?:0|[1-9][0-9]*|[0-9A-Za-z-]*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9][0-9]*|[0-9A-Za-z-]*[A-Za-z-][0-9A-Za-z-]*))*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?![\s\S])/;
    if (separator < 0 || !semanticVersion.test(version) || (hash !== "dev" && !generationHashPattern.test(hash))) {
        const reason = /^[0-9a-f]{16}$/.test(hash) ? "Legacy 16-character generation hash" : "Invalid generation version";
        throw new Error(reason + ": " + context + ". Regenerate the repository into a new destination.");
    }
    const baseUrl = new URL(name + "/" + entry.version + "/", repositoryUrl).href;
    if (!isRecord(entry.dependencies)) throw new Error(`Invalid dependencies: ${context}`);
    if (!Array.isArray(entry.files) || Object.keys(entry).length !== 3) {
        throw new Error(`Invalid file inventory: ${context}. Expected version, dependencies and files.`);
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
    for (const [id, reference] of Object.entries(entry.dependencies)) {
        const dependency = `dependency '${id}' of ${context}`;
        if (parseModuleReference(reference, dependency).id !== id) {
            throw new Error(`Invalid ${dependency}: ${JSON.stringify(reference)}. The reference must name the dependency module.`);
        }
    }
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

async function loadRepositories(repositoryUrls) {
    // Read each distinct catalog once while retaining every configured position.
    const requests = new Map(), repositoriesByPosition = new Map();
    function fetchIndex(url) {
        if (!requests.has(url)) requests.set(url, (async () => {
            const response = await fetch(url);
            if (!response.ok) throw new Error(`HTTP ${response.status}: ${url}`);
            return response.json();
        })());
        return requests.get(url);
    }
    const isRecord = value => value !== null && typeof value === "object" && !Array.isArray(value);
    const results = await Promise.allSettled(repositoryUrls.map(async url => {
        const repositoryIndex = await fetchIndex(url);
        if (!isRecord(repositoryIndex) || repositoryIndex.type !== "repository") {
            throw new Error(`Repository index must declare root-level type 'repository': ${url}`);
        }
        if (!isRecord(repositoryIndex?.modules)) throw new Error(`Invalid repository index: ${url}`);

        // A malformed module entry should leave the other catalog entries usable.
        const modules = new Map();
        for (const [id, descriptor] of Object.entries(repositoryIndex.modules)) {
            if (!moduleIdPattern.test(id) || !Array.isArray(descriptor?.versions) || Object.keys(descriptor).length !== 1) {
                console.warn(`Skipping invalid module '${id}' in repository: ${url}`);
                continue;
            }
            modules.set(id, descriptor.versions);
        }
        if (!modules.size && Object.keys(repositoryIndex.modules).length) throw new Error(`Invalid repository index: ${url}`);
        return { url, repositoryIndex, modules };
    }));
    results.forEach((result, position) => {
        if (result.status === "fulfilled") repositoriesByPosition.set(position, result.value);
        else console.warn(`Repository unavailable: ${repositoryUrls[position]}`, result.reason);
    });

    const selectedReferences = new Map();
    function resolveVersion(reference) {
        // Use the first repository with a compatible stable generation.
        if (selectedReferences.has(reference)) return selectedReferences.get(reference);
        const { id: name, version: requirement } = parseModuleReference(reference);
        for (const [repositoryPosition, repository] of repositoriesByPosition) {
            const versions = repository.modules.get(name);
            if (!versions) continue;
            const module = selectGeneration(name, versions, requirement, repository.url, repositoryPosition);
            if (!module) continue;

            // Cache validated selections for use while extending the initial graph.
            selectedReferences.set(reference, module);
            return module;
        }
        throw new Error(`Cannot resolve module: ${reference}`);
    }
    if (!repositoriesByPosition.size) throw new Error("No XShell repositories available.");
    const repositories = repositoryUrls.map((url, position) => readRepositoryMetadata(url, repositoriesByPosition.get(position)?.repositoryIndex));
    return { repositories, resolveVersion };
}

// root dependency graph
function resolveRootGraph(rootReference, resolveVersion) {
    // Resolve each requirement in catalog order and pin one generation per ID.
    const selected = new Map(), order = [], visiting = [];
    function visit(reference) {
        // Check the generation even when a Module is already selected.
        const module = resolveVersion(reference);
        const id = module.name;
        const existing = selected.get(id);
        if (existing && !matchesGeneration(existing, module)) {
            throw new Error(`Conflicting module generations: ${id}`);
        }
        if (visiting.includes(id)) throw new Error(`Circular module dependency: ${[...visiting, id].join(" -> ")}`);
        if (existing) return existing;
        if (id === "xshell" && Object.keys(module.dependencies).length) {
            throw new Error("The XShell framework must precede its application modules.");
        }

        // Record the root closure in dependency-first composition order.
        selected.set(id, module);
        visiting.push(id);
        for (const dependency of Object.values(module.dependencies)) visit(dependency);
        visiting.pop();
        if (id !== "xshell") order.push(module);
        return module;
    }

    const root = visit(rootReference);
    const framework = selected.get("xshell");
    if (!framework || root === framework) throw new Error("The application root must select the XShell framework through its dependencies.");
    return [framework, ...order];
}

// published modules
async function loadPublishedModule(generation, path) {
    // Require repository advertisement before touching the physical script.
    const file = generation.files.get(path);
    if (!file) {
        throw new Error(`XShell framework does not advertise published Bootstrap '${path}': ${generation.baseUrl}`);
    }
    const physicalUrl = resolvePublishedUrl(generation.baseUrl, path);
    let url = physicalUrl;
    try {
        if (file.hash !== null) {
            // A private fragment gives this verification a fresh module-map key without changing the HTTP request.
            url = physicalUrl + "#" + crypto.randomUUID();
            // Populate this document's module map with the integrity-checked module before importing it.
            const link = document.createElement("link");
            if (!link.relList.supports("modulepreload")) throw new Error("This browser cannot preload JavaScript modules with integrity.");
            link.rel = "modulepreload";
            link.crossOrigin = "anonymous";
            link.integrity = toIntegrity(file.hash);
            link.href = url;
            try {
                await new Promise((resolve, reject) => {
                    link.onload = resolve;
                    link.onerror = () => reject(new Error("Integrity-aware module preload failed."));
                    document.head.append(link);
                });
            } finally {
                link.remove();
            }
        }
        return await import(url);
    } catch (cause) {
        throw new Error(`Cannot import the selected XShell Bootstrap: ${physicalUrl}`, { cause });
    }
}

// application entry
async function main() {
    // Start at the stable script's mount independently of the current navigation.
    showSpinner();
    timings.record("spinner shown");
    try {
        const appBaseUrl = new URL("./", import.meta.url).href;
        const { root, environment, repositoryUrls, params, xshell } = prepareApplication(JSON.parse(applicationJson), appBaseUrl);
        const { repositories, resolveVersion } = await loadRepositories(repositoryUrls);
        timings.record("repositories loaded");
        const rootOrder = resolveRootGraph(root, resolveVersion);
        const [framework] = rootOrder;
        timings.record("modules versions loaded");

        // A Production application must use immutable generations throughout the root graph.
        if (environment?.toLowerCase() !== "development") {
            const development = rootOrder.find(module => module.hash === "dev");
            if (development) throw new Error(`Development generation in Production: ${development.name}@${development.version}`);
        }
        const bootstrap = await loadPublishedModule(framework, "/bootstrap/index.js");
        if (bootstrap.bootstrapVersion !== 10 || typeof bootstrap.start !== "function") {
            throw new Error(`Incompatible XShell Bootstrap: ${framework.baseUrl}. Expected bootstrapVersion 10 and a start function.`);
        }
        timings.record("framework bootstrap imported");
        await bootstrap.start({ appBaseUrl, environment, params, applicationXShell: xshell, repositories, rootOrder, resolveVersion, timings });
    } catch (error) {
        // Report failures before the selected framework can provide its recovery UI.
        timings.record("Failed phase");
        console.error("bootstrap: error", error);
        const container = document.createElement("main");
        const title = document.createElement("h1");
        const message = document.createElement("pre");
        title.textContent = "Application failed to start";
        message.textContent = error.message || String(error);
        container.append(title, message);
        document.body.replaceChildren(container);
    } finally {
        hideSpinner();
    }
}

main();
