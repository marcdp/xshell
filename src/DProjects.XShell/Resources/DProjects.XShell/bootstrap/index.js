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

async function loadRepositories(repositoryUrls, baseUrl) {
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
    const results = await Promise.allSettled(repositoryUrls.map(async repositoryUrl => {
        const url = normalizeRepositoryUrl(repositoryUrl, baseUrl);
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
            const module = { name, hash: entry.hash, ...(entry.hash === "dev" ? {} : { integrity: entry.integrity }), version, repositoryPosition,
                dependencies: entry.dependencies, manifestUrl };
            selectedReferences.set(reference, module);
            return module;
        }
        throw new Error(`Cannot resolve module: ${reference}`);
    }
    if (!repositoriesByPosition.size) throw new Error("No XShell repositories available.");
    const repositories = repositoryUrls.map((repositoryUrl, position) => {
        const url = normalizeRepositoryUrl(repositoryUrl, baseUrl);
        return readRepositoryMetadata(url, repositoriesByPosition.get(position)?.repositoryIndex);
    });
    return { repositories, resolveVersion };
}

// root dependency graph
function resolveRootGraph(rootReference, resolveVersion) {
    // Resolve each requirement in catalog order and pin one generation per ID.
    const selected = new Map(), order = [], visiting = [];
    function visit(reference, dependencyId) {
        // Check the dependency ID and generation even when a Module is already selected.
        const { id } = parseModuleReference(reference);
        if (dependencyId !== undefined && dependencyId !== id) {
            throw new Error(`Invalid dependency '${dependencyId}' of module '${visiting.at(-1)}'.`);
        }
        const module = resolveVersion(reference);
        const existing = selected.get(id);
        if (existing && (existing.version !== module.version || existing.manifestUrl !== module.manifestUrl ||
            existing.hash !== module.hash || existing.integrity !== module.integrity)) {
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
        for (const [name, dependency] of Object.entries(module.dependencies)) visit(dependency, name);
        visiting.pop();
        if (id !== "xshell") order.push(module);
        return module;
    }

    const root = visit(rootReference);
    const framework = selected.get("xshell");
    if (!framework || root === framework) throw new Error("The application root must select the XShell framework through its dependencies.");
    return { root, framework, order: [framework, ...order] };
}

// module manifests
async function loadFrameworkManifest(module) {
    // Let Fetch verify the exact production response bytes using the selected catalog digest.
    const context = `${module.name}@${module.version} (${module.manifestUrl})`;
    validateArtifactIntegrity(module, module.hash, context);
    const options = {};
    if (module.hash !== "dev") options.integrity = module.integrity;
    let response;
    try {
        response = await fetch(module.manifestUrl, options);
    } catch (error) {
        throw new Error(`Cannot fetch manifest: ${context}`, { cause: error });
    }
    if (!response.ok) throw new Error(`Cannot load manifest: ${context} (HTTP ${response.status})`);

    // Validate the selected descriptor and resolve its physical assets address.
    const manifest = await response.json();
    const definition = manifest.xshell;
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

// application entry
async function main() {
    // Read host inputs and use the document base for relative repository URLs.
    showSpinner();
    timings.record("spinner shown");
    try {
        const appBasePath = (meta("xshell:app.basePath") ?? "").replace(/\/+$/, "");
        const appBaseUrl = new URL(`${appBasePath}/`, document.location.origin).href;
        const environment = meta("xshell:app.environment");
        const params = meta("xshell:app.params") ?? "";
        const overrides = [...document.querySelectorAll('meta[name^="xshell:"]')].map(({ name, content }) => ({ name, content }));
        const { repositories, resolveVersion } = await loadRepositories(configuredRepositoryUrls, document.baseURI);
        timings.record("repositories loaded");
        const graph = resolveRootGraph(meta("xshell:app.module"), resolveVersion);
        timings.record("modules versions loaded");

        // Verify the selected framework descriptor before using its publication metadata.
        const { framework } = graph;
        if (environment?.toLowerCase() !== "development" && framework.hash === "dev") {
            throw new Error(`Development generation in Production: xshell@${framework.version}`);
        }
        const definition = await loadFrameworkManifest(framework);
        const publish = definition.package?.publish;
        if (!Array.isArray(publish) || !publish.includes("/bootstrap/index.js")) {
            throw new Error(`XShell framework does not declare package.publish for /bootstrap/index.js: ${framework.manifestUrl}`);
        }
        const bootstrapUrl = new URL("bootstrap/index.js", framework.manifestUrl).href;
        let bootstrap;
        try {
            bootstrap = await import(bootstrapUrl);
        } catch (cause) {
            throw new Error(`Cannot import the selected XShell Bootstrap: ${bootstrapUrl}`, { cause });
        }
        if (bootstrap.bootstrapVersion !== 1 || typeof bootstrap.start !== "function") {
            throw new Error(`Incompatible XShell Bootstrap: ${bootstrapUrl}. Expected bootstrapVersion 1 and a start function.`);
        }
        timings.record("framework bootstrap imported");
        await bootstrap.start({ appBasePath, appBaseUrl, environment, params, overrides, repositories, graph, resolveVersion, timings });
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
