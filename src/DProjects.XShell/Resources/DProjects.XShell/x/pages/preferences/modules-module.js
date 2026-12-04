export default {
    contract: {
        description: "Inspect an installed module or a module available in a configured repository.",
        properties: {
            id: { type: "string", default: "", state: true, query: true, description: "Module ID." },
            version: { type: "string", default: "", state: true, query: true, description: "Exact repository version to inspect." },
            catalog: { type: "boolean", default: false, state: true, query: true, description: "Inspect the repository's selectable version." },
            repositoryPosition: { type: "integer", default: null, state: true, query: true, description: "Restrict inspection to this configured repository position." }
        }
    },

    meta: {
        title: "Module details",
        description: "Shows a module's metadata, dependencies, and file sizes.",
        classes: ["stack-size-narrow"]
    },

    template: `
        <p x-if="state.loading" role="status">Loading module details…</p>
        <x-notice x-if="state.error" type="error" x-attr:message="state.error"></x-notice>
        <div x-if="state.details">
            <x-datafields columns="2">
                <x-datafield label="Module ID">{{ state.id }}</x-datafield>
                <x-datafield label="Version">{{ state.details.version }}</x-datafield>
                <x-datafield label="Label">{{ state.details.label }}</x-datafield>
                <x-datafield label="Description" columns="2">{{ state.details.description }}&nbsp;</x-datafield>
                <x-datafield label="Tags" columns="2" class="no-padding no-border">
                    <x-chip x-for="tag in state.details.tags" x-attr:label="tag"></x-chip>
                    <span x-if="!state.details.tags.length">—</span>
                </x-datafield>
                <x-datafield label="Module Manifest" x-if="state.details.configUrl" columns="2" class="no-padding no-border">
                    <x-anchor x-attr:href="state.details.configUrl" target="_blank" class="plain">
                        Open manifest
                        <x-icon icon="x-open-in-new"></x-icon>
                    </x-anchor>
                </x-datafield>
                <x-datafield label="Repository index" columns="2" class="no-padding no-border">
                    <x-anchor x-if="state.details.repositoryUrl" x-attr:href="state.details.repositoryUrl" target="_blank" class="plain">
                        {{ state.details.repositoryLabel }}
                         <x-icon icon="x-open-in-new"></x-icon>
                    </x-anchor>
                    <span x-else x-text="state.details.repositoryLabel"></span>
                    <x-anchor x-if="state.details.repositoryPosition != null"
                        x-attr:href="'page:x:/pages/preferences/modules-repository.js?position=' + state.details.repositoryPosition"
                        open="stack">Repository details</x-anchor>
                </x-datafield>
                <x-datafield label="Package type">{{ state.details.packageType }}</x-datafield>
                <x-datafield label="File count">{{ state.details.fileCount }}</x-datafield>
                <x-datafield label="Uncompressed file size">
                    <x-file-size x-if="state.details.fileSize != null && state.details.fileSize > 0" x-prop:value="state.details.fileSize"></x-file-size>
                    <span x-if="state.details.fileSize == 0">0 bytes</span>
                    <span x-if="state.details.fileSize == null">Unavailable</span>
                </x-datafield>
                <x-datafield label="Download size (ZIP)" x-if="state.details.archiveUrl">
                    <x-file-size x-if="state.archiveSize != null && state.archiveSize > 0" x-prop:value="state.archiveSize"></x-file-size>
                    <span x-if="state.archiveSize == 0">0 bytes</span>
                    <span x-if="state.archiveSize == null" x-text="state.archiveSizeMessage"></span>
                </x-datafield>
                <x-datafield x-if="state.details.copyright" label="Copyright">{{ state.details.copyright }}</x-datafield>
                <x-datafield x-if="state.details.builtAt" label="Built at">{{ state.details.builtAt }}</x-datafield>
                <x-datafield x-if="state.details.hash" label="Package hash">{{ state.details.hash }}</x-datafield>
                <x-datafield x-if="state.details.requires.length" label="Required services" columns="2">
                    <x-chip x-for="service in state.details.requires" x-attr:label="service"></x-chip>
                </x-datafield>
            </x-datafields>
            <x-datafield x-attr:label="state.details.dependencyLabel" x-attr:class="state.details.dependencies.length ? 'no-padding' : ''">
                <x-listview x-if="state.details.dependencies.length" view="details">
                    <x-listview-head>
                        <x-listview-column label="Module"></x-listview-column>
                        <x-listview-column label="Reference"></x-listview-column>
                    </x-listview-head>
                    <x-listview-body>
                        <x-listview-item x-for="dependency in state.details.dependencies" x-attr:key="dependency.id" x-attr:label="dependency.id" icon="x-module">
                            <span x-text="dependency.reference"></span>
                        </x-listview-item>
                    </x-listview-body>
                </x-listview>
                <span x-else>None declared</span>
            </x-datafield>
        </div>
    `,

    state: {
        loading: true,
        error: "",
        details: null,
        archiveSize: null,
        archiveSizeMessage: "Checking size…"
    },

    controller({ state, page, config, modules }) {
        const request = new AbortController();
        return {
            load() {
                // Render a loading state while the repository or archive is queried.
                void this.readDetails();
            },

            async readDetails() {
                try {
                    // A repository position always requests an indexed descriptor, even if the ID is active.
                    const id = state.id;
                    if (!id) throw new Error("Missing module ID.");
                    const effectiveModules = config.modules ?? {};
                    const active = id === "xshell" ? config.xshell : Object.hasOwn(effectiveModules, id) ? effectiveModules[id] : null;
                    const repositoryPosition = state.repositoryPosition ?? undefined;
                    const useEffectiveDefinition = active && repositoryPosition === undefined && !state.catalog && !state.version;
                    const detail = useEffectiveDefinition ? this.activeDetails(active)
                        : await modules.getRepositoryModule(id, { version: state.version || undefined, repositoryPosition, signal: request.signal });
                    if (request.signal.aborted) return;
                    const { definition, repository, assetsUrl, configUrl, dependencies } = detail;
                    const inventory = Array.isArray(definition.files) ? definition.files : null;
                    const prefix = definition.assets?.path ? definition.assets.path + "/" : "/";

                    // Use the owning inventory's byte counts and display module-relative file paths.
                    const files = (inventory ?? []).filter(file => typeof file?.path === "string").map(file => ({
                        path: file.path.startsWith(prefix) ? file.path.slice(prefix.length) : file.path,
                        size: Number.isSafeInteger(file.size) && file.size >= 0 ? file.size : null
                    }));
                    const fileSize = inventory && files.length === inventory.length && files.every(file => file.size !== null)
                        ? files.reduce((total, file) => total + file.size, 0) : null;
                    const archiveUrl = assetsUrl && new URL(assetsUrl).pathname.toLowerCase().endsWith(".zip") ? assetsUrl : "";
                    const repositoryLabel = repository?.label && repository.label !== repository.id
                        ? `${repository.label} (${repository.id})` : repository?.id || "Unavailable";
                    state.details = {
                        version: definition.version, label: definition.label || (id === "xshell" ? "XShell" : id),
                        description: definition.description, tags: definition.tags ?? [], copyright: definition.copyright,
                        builtAt: definition.builtAt, hash: definition.hash, packageType: archiveUrl ? "ZIP archive" : assetsUrl ? "Directory" : "Unavailable",
                        requires: definition.requires ?? [], repositoryLabel, repositoryUrl: repository?.url,
                        repositoryPosition: detail.repositoryPosition ?? null, configUrl, archiveUrl,
                        files, fileCount: inventory === null ? "Unavailable" : String(files.length), fileSize,
                        dependencyLabel: useEffectiveDefinition ? "Effective definition dependencies" : "Repository index dependencies",
                        dependencies: Object.entries(dependencies ?? {}).map(([id, reference]) => ({ id, reference }))
                    };
                    page.label = state.details.label;
                    if (archiveUrl) void this.readArchiveSize(archiveUrl);
                } catch (error) {
                    if (!request.signal.aborted) state.error = error.message;
                } finally {
                    if (!request.signal.aborted) state.loading = false;
                }
            },

            activeDetails(definition) {
                // Keep the index link when its URL is known, but require a unique position for Repository Details.
                const matches = [...(config.app.repositories ?? []).entries()].filter(([, repository]) => repository.id === definition.repositoryId);
                const [position, match] = matches[0] ?? [];
                const repository = match && matches.every(([, entry]) => entry.url === match.url) ? match : { id: definition.repositoryId };
                return { definition, repository, repositoryPosition: matches.length === 1 ? position : null, configUrl: definition.configUrl,
                    assetsUrl: definition.assets?.url, dependencies: definition.dependencies };
            },

            async readArchiveSize(url) {
                // Request archive metadata without transferring the ZIP.
                try {
                    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(5000)]);
                    const response = await fetch(url, { method: "HEAD", signal });
                    const length = response.headers.get("content-length");
                    if (request.signal.aborted) return;
                    if (response.ok && /^\d+$/.test(length ?? "") && Number.isSafeInteger(Number(length))) state.archiveSize = Number(length);
                } catch {
                    // Some repositories do not expose archive size metadata to the browser.
                }
                if (!request.signal.aborted) state.archiveSizeMessage = "Unavailable";
            },

            unload() {
                // Discard descriptor and archive lookups when the stacked Page closes.
                request.abort();
            }
        };
    }
};
