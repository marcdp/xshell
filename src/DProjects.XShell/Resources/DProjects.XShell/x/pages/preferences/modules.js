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
        .message {color: var(--x-color-text-gray); }
    `,
    template: `
        <p x-if="state.safeMode" role="status">Safe mode loads only the application and its required modules. You can remove saved selections here.</p>
        <p x-if="state.operationMessage" role="status" x-text="state.operationMessage"></p>
        <p x-if="state.operationError" role="alert" x-text="state.operationError"></p>
        <x-datafields>
            <x-datafield label="Repositories" class="no-padding">
                <x-listview view="details" x-on:activate="openRepository">
                    <x-listview-head>
                        <x-listview-column label="Repository" width="12em"></x-listview-column>
                        <x-listview-column label="Details" ></x-listview-column>
                        <x-listview-column label="Tags" width="12em"></x-listview-column>
                        <x-listview-column label="Size" width="6em" style="text-align:right"></x-listview-column>
                        <x-listview-column label="" width="5em"></x-listview-column>
                    </x-listview-head>
                    <x-listview-body>
                        <x-listview-item
                            x-for="repository in state.repositories"
                            x-attr:key="repository.position"
                            x-prop:value="repository.position"
                            x-attr:label="repository.id"
                        >
                            <span x-text="repository.label"></span>
                            <div>
                                <x-chip x-for="tag in repository.tags" x-attr:label="tag"></x-chip>
                            </div>
                            <span style="text-align:right">
                                <x-file-size x-if="repository.size != null" x-prop:value="repository.size"></x-file-size>
                                <span x-else>—</span>
                            </span>
                            <x-anchor class="plain" x-attr:href="repository.url" target="_blank" style="text-align:right"
                                tooltip="Open repository index in a new tab" x-on:keydown.enter="keepIndexActivation" x-on:dblclick="keepIndexActivation">
                                <x-icon icon="x-open-in-new"></x-icon>
                            </x-anchor>
                        </x-listview-item>
                    </x-listview-body>
                </x-listview>

            </x-datafield>

            <x-datafield label="Installed modules" class="no-padding">
                <x-listview x-if="state.modules.length > 0" view="details" x-on:activate="openDetails">
                    <x-listview-head>
                        <x-listview-column label="Module" width="12em"></x-listview-column>
                        <x-listview-column label="Version" width="4em"></x-listview-column>
                        <x-listview-column label="Repository" width="7em"></x-listview-column>
                        <x-listview-column label="Label" ></x-listview-column>
                        <x-listview-column label="Source" width="12em"></x-listview-column>
                        <x-listview-column label="Size" width="6em" style="text-align:right"></x-listview-column>
                        <x-listview-column label="" width="5em"></x-listview-column>
                    </x-listview-head>
                    <x-listview-body>
                        <x-listview-item
                            x-for="module in state.modules"
                            x-attr:key="module.id"
                            x-prop:value="module"
                            x-attr:label="module.id"
                            x-attr:tooltip="module.label"
                            x-attr:icon="module.icon"
                            >
                            <span>
                                <span x-if="module.active" x-text="module.version"></span>
                                <small x-if="module.selectedVersion && module.selectedVersion != module.version">Saved {{ module.selectedVersion }}</small>
                            </span>
                            <span x-text="module.repository"></span>
                            <span x-text="module.label"></span>
                            <span>
                                <x-chip x-for="status in module.statuses" x-attr:label="status"></x-chip>
                            </span>
                            <span style="text-align:right">
                                <x-file-size x-if="module.size != null" x-prop:value="module.size"></x-file-size>
                                <span x-else>—</span>
                            </span>
                            <span style="text-align:right; gap:1em;">
                                <x-button class="round light small" x-if="module.removable" x-attr:tooltip="module.required ? 'Remove explicit selection' : 'Uninstall module'"                                    icon="x-close" x-attr:data-id="module.id" x-attr:disabled="state.busy" x-on:click="uninstall"></x-button>
                                <x-anchor class="plain" x-if="module.configUrl" x-attr:href="module.configUrl" target="_blank" tooltip="Open module manifest in a new tab">
                                    <x-icon icon="x-open-in-new"></x-icon>
                                </x-anchor>
                            </span>
                        </x-listview-item>
                    </x-listview-body>
                </x-listview>
            </x-datafield>

            <x-datafield label="Available modules" x-attr:class="(state.availableModules.length ? 'no-padding' : '')">
                <x-listview x-if="state.availableModules.length > 0" view="details" x-on:activate="openDetails">
                    <x-listview-head>
                        <x-listview-column label="Module" width="16em"></x-listview-column>
                        <x-listview-column label="Repository"></x-listview-column>
                        <x-listview-column label="Size" width="6em" style="text-align:right"></x-listview-column>
                        <x-listview-column label="" width="5em" style="text-align:right"></x-listview-column>
                    </x-listview-head>
                    <x-listview-body>
                        <x-listview-item x-for="module in state.availableModules" x-attr:key="module.id" x-attr:label="module.id" x-prop:value="module" icon="x-module">
                            <span x-text="module.repository"></span>
                            <span style="text-align:right">
                                <x-file-size x-if="module.size != null" x-prop:value="module.size"></x-file-size>
                                <span x-else>—</span>
                            </span>
                            <span style="text-align:right; gap:1em;">
                                <x-button class="round light small" tooltip="Install module" x-attr:data-id="module.id" x-attr:disabled="state.busy" x-on:click="install" x-if="!state.safeMode" icon="x-add"></x-button>
                                <x-anchor class="plain" x-attr:href="module.url" target="_blank" tooltip="Open repository index in a new tab" style="text-align:right"><x-icon icon="x-open-in-new"></x-icon></x-anchor>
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

    controller({ state, config, modules, dialog, navigation, page, profiles, bus, events }) {
        const discovery = new AbortController();
        let catalog;

        return {
            load() {
                // Load configured repositories in their precedence order.
                const repositories = config.app.repositories || [];
                state.repositories = repositories.map(({ id, url, label, description, tags }, position) => ({
                    id, position, url, label: label || url, description: description ?? "", tags: tags ?? [], size: null
                }));

                // Show the active composition immediately while the available list loads.
                state.safeMode = config.app.safeMode === true;
                this.showInstalledModules(config.app.installedModules ?? []);
                void this.discoverAvailableModules();
            },

            showInstalledModules(references) {
                // Combine explicit selections with runtime records and the generated root dependency closure.
                const selected = new Map(references.map(reference => reference.split(":").slice(1)));
                const required = new Set(config.app.requiredModules);
                const framework = { ...config.xshell, id: "xshell", label: config.xshell.label || "XShell" };
                const records = new Map([framework, ...modules.registry].map(module => [module.id, module]));
                if (state.safeMode) {
                    // Include inactive selections so the user can remove them during recovery.
                    for (const id of selected.keys()) {
                        if (!records.has(id)) records.set(id, { id, label: id, active: false });
                    }
                }
                state.modules = [...records.values()].map(({ id, version, label, icon, tags = [], configUrl, files, active = true }) => {
                    const selectedVersion = selected.get(id);
                    const explicit = selectedVersion !== undefined;
                    const requiredByApplication = required.has(id);
                    const isFramework = id === "xshell", isRoot = id === config.app.id;
                    const statuses = [];
                    if (isFramework) statuses.push("XShell framework");
                    if (isRoot) statuses.push("Application root");
                    if (requiredByApplication) statuses.push("Required by application");
                    if (explicit) statuses.push("User selected");
                    if (active && !isFramework && !isRoot && !requiredByApplication && !explicit) statuses.push("Dependency of user modules");
                    if (state.safeMode) statuses.push(active ? "Active" : "Inactive");
                    // Prefer the selected ZIP size and fall back to the complete resource inventory.
                    const definition = isFramework ? framework : config.modules?.[id];
                    const size = active ? modules.getActiveModuleAssets(id)?.size ?? this.sumFileSizes(files ?? definition?.files) : null;
                    return { id, version, selectedVersion, label, statuses, active, tags, required: requiredByApplication,
                        removable: explicit, icon: icon || "x-module", configUrl, size, repository: definition?.repositoryId ?? "" };
                }).sort((a, b) => a.id.localeCompare(b.id));
            },

            sumFileSizes(files) {
                // Only report an uncompressed total when every resource size is known.
                if (!Array.isArray(files) || !files.every(file => Number.isSafeInteger(file?.size) && file.size >= 0)) return null;
                const size = files.reduce((total, file) => total + file.size, 0);
                return Number.isSafeInteger(size) ? size : null;
            },

            async refreshSafeModeSelections() {
                // Safe mode configuration excludes saved modules, including those no longer in any repository.
                try {
                    const references = await modules.getInstalledModules();
                    if (!discovery.signal.aborted) {
                        this.showInstalledModules(references);
                        this.showAvailableModules();
                    }
                } catch (error) {
                    if (!discovery.signal.aborted) state.operationError = error.message;
                }
            },

            async openRepository({ event }) {
                // Identify the configured repository by its position, even when IDs repeat.
                const position = event.detail?.value;
                if (!Number.isSafeInteger(position) || !Object.hasOwn(state.repositories, position) || state.busy || discovery.signal.aborted) return;
                state.operationError = "";
                try {
                    await navigation.navigate({ href: "page:x:/pages/preferences/modules-repository.js", page, open: "stack", params: { position } });
                } catch (error) {
                    state.operationError = error.message;
                }
            },

            keepIndexActivation({ event }) {
                // Keep Enter and double-click on the external link instead of activating the row.
                event.stopPropagation();
            },

            async openDetails({ event }) {
                // Keep the module identity and inspection mode in the stacked Page URL.
                const module = event.detail?.value;
                if (!module?.id || state.busy || discovery.signal.aborted) return;
                const params = { id: module.id };
                if (module.active === undefined) params.catalog = true;
                else if (!module.active) params.version = module.selectedVersion;
                state.operationError = "";
                try {
                    await navigation.navigate({ href: "page:x:/pages/preferences/modules-detail.js", page, open: "stack", params });
                } catch (error) {
                    state.operationError = error.message;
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
                if (!installing && !row?.removable) return;
                state.busy = true;
                state.operationError = "";
                state.operationMessage = "";
                let reloading = false;
                try {
                    let candidate, title, message;
                    if (installing) {
                        candidate = await modules.resolveInstallation(id, { signal: discovery.signal });
                        const { id: moduleId, version, repository, hash, manifestHash } = candidate;
                        const name = repository.label || repository.id || repository.url;
                        const source = name === repository.url ? name : `${name} (${repository.url})`;
                        title = "Install module";
                        message = `Install ${moduleId} ${version} from ${source} in this profile?`;
                        if (manifestHash !== undefined) message += `\n\nGeneration hash\n${hash}\n\nModule index hash\n${manifestHash}`;
                        message += "\n\nThe module will execute with the application's privileges.";
                    } else {
                        title = row.required ? "Remove explicit selection" : "Uninstall module";
                        message = `Remove ${id} ${row.selectedVersion} from this profile's saved selection?`;
                        if (row.required) message += " The application will continue loading this required module.";
                    }
                    message += "\n\n" + (state.safeMode ? "The change will be applied when you exit safe mode." : "This tab will reload to apply the change.");
                    state.operationMessage = "";
                    if (discovery.signal.aborted || await dialog.confirm({ title, message, variant: "yesno" }) !== "yes" || discovery.signal.aborted) return;

                    // Staging affects the next bootstrap only.
                    if (installing) await modules.install(candidate.reference, candidate);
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
                    if (!discovery.signal.aborted) {
                        state.operationMessage = "";
                        state.operationError = error.message;
                    }
                } finally {
                    if (!reloading) state.busy = false;
                }
            },

            async discoverAvailableModules() {
                // Apply the catalog and saved selections together, regardless of which finishes first.
                try {
                    const [result] = await Promise.all([
                        modules.getAvailableModules({ includeSizes: true, signal: discovery.signal }),
                        state.safeMode ? this.refreshSafeModeSelections() : undefined
                    ]);
                    if (discovery.signal.aborted) return;
                    catalog = result;
                    state.repositories = state.repositories.map(repository => ({ ...repository, size: result.repositorySizes?.[repository.position] ?? null }));
                    this.showAvailableModules();
                } catch (error) {
                    if (!discovery.signal.aborted) state.availableModulesMessage = error.message;
                }
            },

            showAvailableModules() {
                // Keep saved inactive modules in the installed list while they are selected.
                if (!catalog) return;
                const displayed = new Set(state.modules.map(module => module.id));
                state.availableModules = catalog.modules.filter(module => !displayed.has(module.id));
                const messages = [];
                if (catalog.failedRepositories && !catalog.loadedRepositories) messages.push("No repository indexes could be loaded");
                else {
                    if (!state.availableModules.length) messages.push("No available modules found");
                    if (catalog.failedRepositories) messages.push("Some repository indexes could not be loaded");
                }
                state.availableModulesMessage = messages.join(" ");
            },

            unload() {
                // Cancel pending repository requests when the Page is discarded.
                discovery.abort();
            }
        };
    }
};
