export default {
    contract: {
        description: "View repositories and manage installed modules.",
        events: {},
        properties: {},
        methods: {}
    },

    meta: {
        title: "Modules",
        description: "View repositories and manage installed modules.",
        icon: "x-module"
    },

    style:`
        .message {
            color: var(--x-color-text-gray);
        }
    `,
    template: `
        <p x-if="state.safeMode" role="status">Safe mode loads only the application and its required modules. You can remove saved selections here.</p>
        <p x-if="state.operationMessage" role="status" x-text="state.operationMessage"></p>
        <p x-if="state.operationError" role="alert" x-text="state.operationError"></p>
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
                            x-attr:key="repository.position"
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
                        <x-listview-column label="Repository"></x-listview-column>
                        <x-listview-column label="Source" width="13em"></x-listview-column>
                        <x-listview-column label="" width="5em"></x-listview-column>
                    </x-listview-head>
                    <x-listview-body>
                        <x-listview-item
                            x-for="module in state.modules"
                            x-attr:key="module.id"
                            x-attr:label="module.id"
                            x-attr:tooltip="module.label"
                            x-attr:icon="module.icon"
                            >
                            <span slot="right">X</span>
                            <span x-text="module.version"></span>
                            <span x-text="module.repository"></span>
                            <span><x-chip x-attr:label="module.source"></x-chip></span>
                            <span style="text-align:right; gap:1em;">
                                <x-button class="round light small" x-if="module.uninstallable" tooltip="Uninstall module" icon="x-close" x-attr:data-id="module.id" x-attr:disabled="state.busy" x-on:click="uninstall"></x-button>
                                <x-anchor class="plain" x-if="module.configUrl" x-attr:href="module.configUrl" target="_blank" tooltip="Open module manifest in a new tab">
                                    <x-icon icon="x-open-in-new"></x-icon>
                                </x-anchor>
                            </span>
                        </x-listview-item>
                    </x-listview-body>
                </x-listview>
            </x-datafield>

            <x-datafield label="Available modules" x-attr:class="(state.availableModules.length ? 'no-padding' : '')">
                <x-listview x-if="state.availableModules.length > 0" view="details">
                    <x-listview-head>
                        <x-listview-column label="Module" width="12em"></x-listview-column>
                        <x-listview-column label="Repository"></x-listview-column>
                        <x-listview-column label="" width="10em" style="text-align:right"></x-listview-column>
                    </x-listview-head>
                    <x-listview-body>
                        <x-listview-item x-for="module in state.availableModules" x-attr:key="module.id" x-attr:label="module.id" icon="x-module">
                            <span x-text="module.repository"></span>
                            <span style="text-align:right; gap:1em;">
                                <x-button class="menuitem" label="install" x-attr:data-id="module.id" x-attr:disabled="state.busy" x-on:click="install" x-if="!state.safeMode" icon="x-install" tooltip="Install module"></x-button>
                                <x-anchor class="plain" x-attr:href="module.url" target="_blank" tooltip="Open module index in a new tab" style="text-align:right"><x-icon icon="x-open-in-new"></x-icon></x-anchor>
                            </span>
                        </x-listview-item>
                    </x-listview-body>
                </x-listview>
                <span class="message">
                    {{ state.availableModulesMessage }}
                </span>
            </x-datafield>
        </x-datafields>
    `,

    state: {
        repositories: [],
        modules: [],
        availableModules: [],
        safeMode: false,
        busy: false,
        operationError: "",
        operationMessage: "",
        availableModulesMessage: "Loading available modules…"
    },

    controller({ state, config, modules, dialog }) {
        const discovery = new AbortController();

        return {
            load() {
                // Load configured repositories in their precedence order.
                const repositories = config.app.repositories || [];
                state.repositories = repositories.map(({ id, url, label, description, tags }, position) => ({
                    id, position, url, label: label || url, description: description ?? "", tags: tags ?? []
                }));

                // Show the active composition immediately and read saved selections separately in safe mode.
                state.safeMode = config.app.safeMode === true;
                this.showInstalledModules(config.app.installedModules ?? []);
                if (state.safeMode) void this.refreshSafeModeSelections();

                // Render the configured and installed lists while repository discovery runs.
                void this.discoverAvailableModules(repositories, new Set(state.modules.map(module => module.id)));
            },

            showInstalledModules(references) {
                // Combine explicit selections with runtime records and the generated root dependency closure.
                const selected = new Map(references.map(reference => reference.split(":").slice(1)));
                const required = new Set(config.app.requiredModules);
                const framework = { ...config.xshell, id: "xshell", label: config.xshell.label || "XShell" };
                const records = new Map([framework, ...modules.registry].map(module => [module.id, module]));
                if (state.safeMode) {
                    // Include inactive selections so the user can remove them during recovery.
                    for (const [id, version] of selected) {
                        if (!records.has(id)) records.set(id, { id, version, label: id });
                    }
                }
                state.modules = [...records.values()].map(({ id, version, label, icon, configUrl }) => {
                    const explicit = selected.has(id);
                    const requiredByApplication = required.has(id);
                    let source = "Dependency of user modules";
                    if (id === "xshell") source = "XShell framework";
                    else if (id === config.app.id) source = "Application root";
                    else if (requiredByApplication) source = "Required by application";
                    else if (explicit) source = state.safeMode ? "Saved · Inactive" : "User installed";
                    const uninstallable = explicit && !requiredByApplication;
                    return { id, version, label, source, uninstallable, icon: icon || "x-module", configUrl,
                        repository: (id === "xshell" ? framework : config.modules?.[id])?.repositoryId ?? "" };
                }).sort((a, b) => a.id.localeCompare(b.id));
            },

            async refreshSafeModeSelections() {
                // Safe mode configuration excludes saved modules, including those no longer in any repository.
                try {
                    const references = await modules.getInstalledModules();
                    if (!discovery.signal.aborted) this.showInstalledModules(references);
                } catch (error) {
                    if (!discovery.signal.aborted) state.operationError = error.message;
                }
            },

            async install({ event }) {
                await this.changeSelection(event.currentTarget.dataset.id, true);
            },

            async uninstall({ event }) {
                await this.changeSelection(event.currentTarget.dataset.id, false);
            },

            async changeSelection(id, installing) {
                // Serialize lookups, confirmations and persistence for this Page.
                if (state.busy || discovery.signal.aborted || (installing && state.safeMode)) return;
                const row = state.modules.find(module => module.id === id);
                if (!installing && !row?.uninstallable) return;
                state.busy = true;
                state.operationError = "";
                state.operationMessage = installing ? `Looking up ${id}…` : "";
                let reloading = false;
                try {
                    let reference, title, message;
                    if (installing) {
                        reference = await modules.resolveInstallation(id);
                        const version = reference.split(":")[2];
                        title = "Install module";
                        message = `Install ${id} ${version}? Modules execute within this application. The application will reload to apply the change.`;
                    } else {
                        title = "Uninstall module";
                        message = `Remove ${id} ${row.version} from your saved selection?`;
                    }
                    if (!installing) message += state.safeMode ? " The change will be applied when you exit safe mode." : " The application will reload to apply the change.";
                    state.operationMessage = "";
                    if (discovery.signal.aborted || await dialog.confirm({ title, message, variant: "yesno" }) !== "yes" || discovery.signal.aborted) return;

                    // Staging affects the next bootstrap only.
                    if (installing) await modules.install(reference);
                    else await modules.uninstall(id);
                    if (state.safeMode) {
                        await this.refreshSafeModeSelections();
                        state.operationMessage = "Removal saved. Exit safe mode to apply the change.";
                    } else {
                        state.operationMessage = "Reloading to apply the module change…";
                        location.reload();
                        reloading = true;
                    }
                } catch (error) {
                    state.operationMessage = "";
                    state.operationError = error.message;
                } finally {
                    if (!reloading) state.busy = false;
                }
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
                if (failed > 0 && failed === results.length) messages.push("No repository indexes could be loaded");
                else {
                    if (!available.length) messages.push("No available modules found");
                    if (failed) messages.push("Some repository indexes could not be loaded");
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
