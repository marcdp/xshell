import {moduleSelectionKey, withModuleSelectionLock} from "./_bootstrap/xshell/utils/module.js";

// App entry point
const meta = name => document.querySelector(`meta[name="${name}"]`)?.content;
const configuredRepositoryUrls = [...document.querySelectorAll('meta[name="xshell:app.repository"]')].map(element => element.content);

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
function showBootstrapError(error, safeMode, rolledBack, appBasePath) {
    const render = () => {
        // Offer safe mode from the current route or directly from the application mount.
        hideSpinner();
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

function fillXShellOverrides(config) {
    const elements = document.querySelectorAll('meta[name^="xshell:"]');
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
const generationHashPattern = /^[0-9a-f]{64}$/;
// The final Base64 data character has two zero padding bits for a 32-byte digest.
const artifactIntegrityPattern = /^sha256-[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/;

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

function normalizeManifestUrl(value, repositoryUrl) {
    // Resolve the advertised manifest path against its catalog and validate the resulting URL.
    const url = typeof value === "string" && value.trim() ? URL.parse(value, repositoryUrl) : null;
    if (!url || !["http:", "https:"].includes(url.protocol) || !url.pathname.endsWith("/manifest.json") || url.search || url.hash) return null;
    return url.href;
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

            // Resolve and validate the selected entry before downloading its manifest.
            const entry = versions[version];
            if (typeof entry?.url !== "string" || !entry.url.trim()) throw new Error(`Missing manifest URL: ${name}@${version}`);
            const manifestUrl = normalizeManifestUrl(entry.url, repository.url);
            if (!manifestUrl) throw new Error(`Invalid manifest URL: ${entry.url}`);
            if (typeof entry.hash !== "string" || !entry.hash.trim()) throw new Error(`Missing package hash: ${name}@${version}`);
            if (entry.hash !== "dev" && !generationHashPattern.test(entry.hash)) {
                if (/^[0-9a-f]{16}$/.test(entry.hash)) {
                    throw new Error(`Legacy 16-character generation hash: ${name}@${version}. Regenerate the repository from its source versions into a new destination.`);
                }
                throw new Error(`Invalid package hash: ${name}@${version}. Expected 64 lowercase hexadecimal characters.`);
            }
            if (!isRecord(entry.dependencies)) throw new Error(`Invalid dependencies: ${name}@${version}`);
            validateArtifactIntegrity(entry, entry.hash, manifestUrl);
            return { name, hash: entry.hash, ...(entry.hash === "dev" ? {} : { integrity: entry.integrity }), version, repositoryPosition,
                dependencies: entry.dependencies, manifestUrl };
        }
        throw new Error(`Cannot resolve module: ${reference}`);
    }
    return { repositoriesByPosition, resolveVersion, failedRepositories: results.length - repositoriesByPosition.size };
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
    // Supply the Modules Service with the host's storage and version selection operations.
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
                const manifestUrl = version ? normalizeManifestUrl(versions[version]?.url, repository.url) : null;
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
            const { version, repositoryPosition, manifestUrl, hash, integrity } = await resolveRepositoryVersion(`module:${id}:latest`, signal);
            return { id, reference: `module:${id}:${version}`, version, repository: repositories[repositoryPosition], configUrl: manifestUrl, hash,
                ...(hash === "dev" ? {} : { integrity }) };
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
            const { repositoryPosition, manifestUrl, hash, integrity } = await resolveRepositoryVersion(reference).catch(error => {
                if (candidate) throw new Error(changed, { cause: error });
                throw error;
            });
            const repository = repositories[repositoryPosition];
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
    validateArtifactIntegrity(module, module.hash, context);
    const options = { signal };
    if (module.hash !== "dev") options.integrity = module.integrity;
    let response;
    try {
        response = await fetch(module.manifestUrl, options);
    } catch (error) {
        if (signal?.aborted || error?.name === "AbortError") throw error;
        throw new Error(`Cannot fetch manifest: ${context}`, { cause: error });
    }
    if (!response.ok) throw new Error(`Cannot load manifest: ${context} (HTTP ${response.status})`);

    // Validate the selected descriptor and resolve its physical assets address.
    const manifest = await response.json();
    const definition = module.name === "xshell" ? manifest.xshell : manifest.modules?.[module.name];
    if (!definition || definition.version !== module.version) throw new Error(`Invalid manifest: ${module.manifestUrl}`);
    if (module.hash !== "dev" && definition.hash !== module.hash) throw new Error(`Manifest hash does not match the repository index: ${module.manifestUrl}`);
    const value = definition.assets?.url ?? "url:./";
    if (typeof value !== "string" || !value.startsWith("url:")) throw new Error(`Invalid assets.url: ${module.name}`);
    const assetsUrl = new URL(value.slice(4).trim(), module.manifestUrl);
    if (!["http:", "https:"].includes(assetsUrl.protocol) || assetsUrl.search || assetsUrl.hash) throw new Error(`Invalid assets URL: ${value}`);
    validateArtifactIntegrity(definition.assets ?? {}, module.hash, assetsUrl.href);
    module.manifest = manifest;
    module.assetsUrl = assetsUrl.href;
    return definition;
}

// module graph
async function resolveModuleGraph(rootReference, installedReferences, resolveVersion) {
    // Cache requests by reference and register exactly one generation for each module ID.
    const selectedModules = new Map(), moduleRequests = new Map();
    async function resolveModule(reference) {
        const module = await resolveVersion(reference);
        const existing = selectedModules.get(module.name);
        if (existing) {
            if (existing.version !== module.version || existing.manifestUrl !== module.manifestUrl ||
                existing.hash !== module.hash || existing.integrity !== module.integrity) {
                throw new Error(`Conflicting module generations: ${module.name}`);
            }
            return existing;
        }

        // Schedule the dependencies of each new generation once.
        selectedModules.set(module.name, module);
        for (const [id, dependency] of Object.entries(module.dependencies)) {
            if (parseModuleReference(dependency).id !== id) throw new Error(`Invalid dependency '${id}' of module '${module.name}'.`);
            schedule(dependency);
        }
        return module;
    }

    function schedule(reference) {
        if (!moduleRequests.has(reference)) {
            const task = resolveModule(reference);
            // Observe early rejections until the discovery loop collects the request.
            task.catch(() => {});
            moduleRequests.set(reference, task);
        }
        return moduleRequests.get(reference);
    }

    // Drain discovery in batches as newly selected modules add requests.
    const root = await schedule(rootReference);
    const installedEntries = installedReferences.map(schedule);
    const completed = new Set();
    while (completed.size < moduleRequests.size) {
        const batch = [...moduleRequests].filter(([reference]) => !completed.has(reference));
        await Promise.all(batch.map(([, task]) => task));
        batch.forEach(([reference]) => completed.add(reference));
    }
    return { root, selectedModules, installed: await Promise.all(installedEntries) };
}

function orderModuleGraph({ root, selectedModules, installed }) {
    // Build dependency-first order from declarations and explicit selection order.
    const framework = selectedModules.get("xshell");
    if (!framework) throw new Error("XShell framework module not resolved.");
    if (Object.keys(framework.dependencies ?? {}).length) throw new Error("The XShell framework must precede its application modules.");
    const order = [framework], visited = new Set(["xshell"]), visiting = [];
    let rootRequiresFramework = false;
    function visit(module, fromInstallation = false) {
        if (fromInstallation && module === root) {
            throw new Error(`User-installed modules cannot depend on the application root '${root.name}'.`);
        }
        if (!fromInstallation && module === framework) rootRequiresFramework = true;
        if (visited.has(module.name)) return;
        if (visiting.includes(module.name)) throw new Error(`Circular module dependency: ${[...visiting, module.name].join(" -> ")}`);
        visiting.push(module.name);
        for (const name of Object.keys(module.dependencies ?? {})) {
            const dependency = selectedModules.get(name);
            if (!dependency) throw new Error(`Unresolved dependency '${name}' of module '${module.name}'.`);
            visit(dependency, fromInstallation);
        }
        visiting.pop();
        visited.add(module.name);
        order.push(module);
    }

    // Record the root closure, then defer the root contribution until the end.
    visit(root);
    order.pop();
    const requiredModules = order.slice(1).map(module => module.name);
    if (installed.length && !rootRequiresFramework) throw new Error("The application root must select the XShell framework through its dependencies.");
    for (const module of installed) visit(module, true);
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

// main
async function main() {
    const appBasePath = (meta("xshell:app.basePath") ?? "").replace(/\/+$/, "");
    const safeMode = new URL(location.href).searchParams.get("xshell.safe") === "true";
    let selection;

    // action
    try {

        // checkpoint
        console.log("bootstrap: init ...");

        // Show spinner
        showSpinner();
        timings.record("spinner shown");


        // Establish profile admission before reading optional selections or discovering dependencies.
        const rootReference = meta("xshell:app.module");
        const { id: rootId } = parseModuleReference(rootReference);
        const { initializeProfile } = await import("./_bootstrap/xshell/services/profiles/startup.js");
        const profileStartup = await initializeProfile(appBasePath);
        const profileId = profileStartup.profile.id;
        timings.record("profile admitted");
        const installedModules = safeMode ? [] : (selection = readModuleSelection(appBasePath, rootId, profileId)).pending ?? selection.modules;

        // Resolve every entry point with the same repositories and discovery cache.
        console.log("bootstrap: loading repository indexes ...");
        const { repositoriesByPosition, resolveVersion } = await loadRepositories(configuredRepositoryUrls, document.baseURI);
        timings.record("repositories loaded");
        if (!repositoriesByPosition.size) throw new Error("No XShell repositories available.");
        const graph = await resolveModuleGraph(rootReference, installedModules, resolveVersion);
        const { root: app } = graph;
        timings.record("modules versions loaded");
        const { order, requiredModules } = orderModuleGraph(graph);

        // Download manifests and resolve physical asset URLs after validating the dependency graph.
        console.log("bootstrap: loading module manifests ...");
        await Promise.all(order.map(module => loadModuleManifest(module)));
        timings.record("modules manifests downloaded");

        // Normalize manifest URLs before merging
        const appBaseUrl = new URL(`${appBasePath}/`, document.location.origin).href;
        const assetsBasePath = "/_assets";
        const environment = meta("xshell:app.environment");
        function normalizeUrl(value, module, declaringPath = "/manifest.json", restoreBracesInUrl = true) {
            if (typeof value !== "string") return value;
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
                return Object.fromEntries(Object.entries(value).map(([key, item]) => {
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
                    // Search prefixes are literal text even when an alias looks like a URL.
                    const searchPrefixes = key === "prefixes" && manifestPath.length === 6 && manifestPath[0] === "xshell" &&
                        manifestPath[1] === "services" && manifestPath[2] === "search" && manifestPath[3] === "options" && manifestPath[4] === "providers";
                    // Provider labels and descriptions are literal display text.
                    const providerText = (key === "label" || key === "description") && manifestPath.length === 6 && manifestPath[0] === "xshell" &&
                        manifestPath[1] === "services" && ["filesystems", "identities"].includes(manifestPath[2]) &&
                        manifestPath[3] === "options" && manifestPath[4] === "providers";
                    // This built-in Temp provider reference belongs to the selected framework.
                    const builtinTemp = key === "implementation" && item === "/providers/temp-http.js" && manifestPath.length === 6 &&
                        manifestPath[0] === "xshell" && manifestPath[1] === "services" && manifestPath[2] === "temp" &&
                        manifestPath[3] === "options" && manifestPath[4] === "providers";
                    // The global navigation prefix belongs to the application URL, independent of the declaring module.
                    const globalPrefix = key === "globalPrefix" && manifestPath.length === 4 && manifestPath[0] === "xshell" &&
                        manifestPath[1] === "services" && manifestPath[2] === "navigation" && manifestPath[3] === "options";
                    // Inventory menu prefixes are Area-relative paths. The source resource still normalizes against the module.
                    const inventoryPrefix = key === "path" && manifestPath.length === 8 && manifestPath[0] === "xshell" &&
                        manifestPath[1] === "services" && manifestPath[2] === "menus" && manifestPath[3] === "options" &&
                        manifestPath[4] === "definitions" && manifestPath[6] === "sources" && Number.isInteger(manifestPath[7]);
                    // Logger selection is a literal dictionary key even when it looks like a URL.
                    const loggerProvider = key === "provider" && manifestPath.length === 4 && manifestPath[0] === "xshell" &&
                        manifestPath[1] === "services" && manifestPath[2] === "logger" && manifestPath[3] === "options";
                    return [key, frameworkText || moduleDefaults || inventoryResource || searchPrefixes || providerText || builtinTemp || globalPrefix || inventoryPrefix || loggerProvider
                        ? item : normalizeManifest(item, module, declaringPath, [...manifestPath, key])];
                }));
            }
            // Carry literal resolver template braces through URL serialization while preserving authored escapes.
            if (manifestPath.length === 5 && manifestPath[0] === "xshell" && manifestPath[1] === "resolver" && manifestPath[4] === "src") {
                if (typeof value !== "string" || !/[{}]/.test(value)) return normalizeUrl(value, module, declaringPath, false);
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
        effectiveRoot.params = Object.fromEntries(new URLSearchParams(meta("xshell:app.params") ?? ""));

        // Retain bootstrap metadata for each configured position, even when its catalog is unavailable.
        const repositories = configuredRepositoryUrls.map((repositoryUrl, position) => {
            const url = normalizeRepositoryUrl(repositoryUrl, document.baseURI);
            return readRepositoryMetadata(url, repositoriesByPosition.get(position)?.repositoryIndex);
        });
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
        config = fillXShellOverrides(config);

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
            throw new Error("The selected XShell framework does not support this host's profile startup. Publish or select a compatible XShell framework.");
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
    } finally {
        // hide spinner in finally block to ensure it is hidden even if an error occurs
        hideSpinner();
    }
}

// main
main();
