export default {
    contract: {
        description: "View configured repositories, the XShell framework and installed modules.",
        events: {},
        properties: {},
        methods: {}
    },

    meta: {
        title: "Modules",
        description: "View configured repositories, the XShell framework and installed modules.",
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
                        <x-listview-column label="Installed module" width="12em"></x-listview-column>
                        <x-listview-column label="Version" width="4em"></x-listview-column>
                        <x-listview-column label="Label"></x-listview-column>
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
                            <x-anchor class="plain" x-attr:href="module.configUrl" target="_blank" style="text-align:right"><x-icon icon="x-open-in-new"></x-icon></x-anchor>
                        </x-listview-item>
                    </x-listview-body>
                </x-listview>
            </x-datafield>
        </x-datafields>
    `,

    state: {
        repositories: [],
        modules: []
    },

    controller({ state, config, modules }) {
        return {
            load() {
                // Load configured repositories in their precedence order.
                state.repositories = (config.app.repositories || []).map(({ id, url, label, description, tags }, position) => ({
                    id, position, url, label: label || url, description: description ?? "", tags: tags ?? []
                }));

                // Include the framework alongside installed application modules.
                const framework = { ...config.xshell, id: "xshell", label: config.xshell.label || "XShell" };

                // Project module metadata and sort by module name.
                state.modules = [framework, ...modules.registry].map(module => ({
                    id: module.id,
                    version: module.version,
                    label: module.label,
                    icon: module.icon || "x-module",
                    configUrl: module.configUrl
                })).sort((a, b) => a.id.localeCompare(b.id));
            }
        };
    }
};
