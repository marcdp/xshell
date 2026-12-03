export default {
    contract: {
        description: "View configured repositories, the XShell framework, installed modules and available modules.",
        events: {},
        properties: {},
        methods: {}
    },

    meta: {
        title: "Modules",
        description: "View configured repositories, the XShell framework, installed modules and available modules.",
        icon: "x-module"
    },

    template: `
        <x-datafields>
            <x-datafield label="Repositories" class="no-padding">
                <x-listview view="details">
                    <x-listview-head>
                        <x-listview-column label="Repository" width="12em"></x-listview-column>
                        <x-listview-column label="Details" ></x-listview-column>
                        <x-listview-column label="" width="2em"></x-listview-column>
                    </x-listview-head>
                    <x-listview-body>
                        <x-listview-item
                            x-for="repository in state.repositories"
                            x-attr:key="repository.id"
                            x-attr:label="repository.id"
                        >
                            <span>
                                <div x-text="repository.label"></div>
                                <div x-text="repository.description"></div>
                                <div x-if="repository.tags.length > 0">
                                    <x-chip x-for="tag in repository.tags" x-attr:label="tag"></x-chip>
                                </div>
                            </span>
                            <x-anchor class="plain" x-attr:href="repository.url" target="_blank" style="text-align:right"><x-icon icon="x-open-in-new"></x-icon></x-anchor>
                        </x-listview-item>
                    </x-listview-body>
                </x-listview>

            </x-datafield>

            <x-datafield label="Installed modules" class="no-padding">
                <x-listview x-if="state.modules.length > 0" view="details">
                    <x-listview-head>
                        <x-listview-column label="Module" width="12em"></x-listview-column>
                        <x-listview-column label="Version" width="4em"></x-listview-column>
                        <x-listview-column label="Label"></x-listview-column>
                        <x-listview-column label="Repository"></x-listview-column>
                        <x-listview-column label="" width="2em"></x-listview-column>
                    </x-listview-head>
                    <x-listview-body>
                        <x-listview-item
                            x-for="module in state.modules"
                            x-attr:key="module.id"
                            x-attr:label="module.id"
                            x-attr:icon="module.icon">
                            <span x-text="module.version"></span>
                            <span x-text="module.label"></span>
                            <span x-text="module.repository"></span>
                            <x-anchor class="plain" x-attr:href="module.configUrl" target="_blank" style="text-align:right"><x-icon icon="x-open-in-new"></x-icon></x-anchor>
                        </x-listview-item>
                    </x-listview-body>
                </x-listview>
            </x-datafield>

            <x-datafield label="Available modules" class="no-padding" x-attr:message="state.availableModulesMessage">
                <x-listview x-if="state.availableModules.length > 0" view="details">
                    <x-listview-head>
                        <x-listview-column label="Module" width="12em"></x-listview-column>
                        <x-listview-column label="Repository"></x-listview-column>
                        <x-listview-column label="Link" width="3em"></x-listview-column>
                    </x-listview-head>
                    <x-listview-body>
                        <x-listview-item x-for="module in state.availableModules" x-attr:key="module.id" x-attr:label="module.id" icon="x-module">
                            <span x-text="module.repository"></span>
                            <x-anchor class="plain" x-attr:href="module.url" target="_blank" tooltip="Open module index in a new tab" style="text-align:right">
                                <x-icon icon="x-open-in-new"></x-icon>
                            </x-anchor>
                        </x-listview-item>
                    </x-listview-body>
                </x-listview>
            </x-datafield>
        </x-datafields>
    `,

    state: {
        repositories: [],
        modules: [],
        availableModules: [],
        availableModulesMessage: "Loading available modules…"
    },

    controller({ state, config, modules }) {
        const discovery = new AbortController();

        return {
            load() {
                // Load configured repositories in their precedence order.
                const repositories = config.app.repositories || [];
                state.repositories = repositories.map(({ id, url, label, description, tags }, position) => ({
                    id, position, url, label: label || url, description: description ?? "", tags: tags ?? []
                }));

                // Include the framework alongside installed application modules.
                const framework = { ...config.xshell, id: "xshell", label: config.xshell.label || "XShell" };

                // Project installed metadata with the repository selected by bootstrap.
                const installed = modules.registry;
                state.modules = [framework, ...installed].map(module => ({
                    id: module.id,
                    version: module.version,
                    label: module.label,
                    repository: (module.id === "xshell" ? framework : config.modules?.[module.id])?.repositoryId ?? "",
                    icon: module.icon || "x-module",
                    configUrl: module.configUrl
                })).sort((a, b) => a.id.localeCompare(b.id));

                // Render the configured and installed lists while repository discovery runs.
                void this.discoverAvailableModules(repositories, new Set(["xshell", ...installed.map(module => module.id)]));
            },

            async discoverAvailableModules(repositories, seen) {
                // Fetch in parallel and merge in configured order regardless of response order.
                const results = await Promise.allSettled(repositories.map(repository => this.readRepositoryModules(repository)));
                if (discovery.signal.aborted) return;
                const available = [];
                let failed = 0;
                for (const result of results) {
                    if (result.status === "rejected") {
                        failed++;
                        continue;
                    }
                    for (const module of result.value) {
                        if (seen.has(module.id)) continue;
                        seen.add(module.id);
                        available.push(module);
                    }
                }

                // Report incomplete results separately from an empty catalog.
                state.availableModules = available.sort((a, b) => a.id.localeCompare(b.id));
                const messages = [];
                if (failed > 0 && failed === results.length) messages.push("No repository indexes could be loaded.");
                else {
                    if (!available.length) messages.push("No available modules found.");
                    if (failed) messages.push("Some repository indexes could not be loaded.");
                }
                state.availableModulesMessage = messages.join(" ");
            },

            async readRepositoryModules({ id: repository, url }) {
                // Read only the catalog and validate its links before exposing them.
                const response = await fetch(url, { signal: discovery.signal });
                if (!response.ok) throw new Error(`Repository index returned HTTP ${response.status}: ${url}`);
                const entries = (await response.json())?.modules;
                if (!entries || typeof entries !== "object" || Array.isArray(entries)) throw new Error(`Invalid repository index: ${url}`);
                return Object.entries(entries).map(([id, descriptor]) => {
                    if (typeof descriptor?.url !== "string" || !descriptor.url.trim()) throw new Error(`Missing module index URL for '${id}': ${url}`);
                    const moduleUrl = new URL(descriptor.url, url);
                    if (moduleUrl.protocol !== "http:" && moduleUrl.protocol !== "https:") throw new Error(`Invalid module index URL for '${id}': ${url}`);
                    return { id, repository, url: moduleUrl.href };
                });
            },

            unload() {
                // Cancel pending repository requests when the Page is discarded.
                discovery.abort();
            }
        };
    }
};
