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
                <x-listview x-if="state.repositories.length > 0" view="details">
                    <x-listview-head>
                        <x-listview-column label="Label"></x-listview-column>
                        <x-listview-column label="Description"></x-listview-column>
                        <x-listview-column label="Repository URL"></x-listview-column>
                    </x-listview-head>
                    <x-listview-body>
                        <x-listview-item
                            x-for="repository in state.repositories"
                            x-attr:key="repository.id"
                            x-attr:label="repository.label">
                            <span x-text="repository.description"></span>
                            <span x-text="repository.url"></span>
                        </x-listview-item>
                    </x-listview-body>
                </x-listview>
            </x-datafield>

            <x-datafield label="Installed modules" class="no-padding">
                <x-listview x-if="state.modules.length > 0" view="details">
                    <x-listview-head>
                        <x-listview-column label="Name" width="12em"></x-listview-column>
                        <x-listview-column label="Version" width="8em"></x-listview-column>
                        <x-listview-column label="Label"></x-listview-column>
                    </x-listview-head>
                    <x-listview-body>
                        <x-listview-item
                            x-for="module in state.modules"
                            x-attr:key="module.id"
                            x-attr:label="module.id"
                            x-attr:icon="module.icon">
                            <span x-text="module.version"></span>
                            <span x-text="module.label"></span>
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
                state.repositories = (config.app.repositories || []).map(({ url, label, description }, position) => ({
                    id: position, url, label: label || url, description: description ?? ""
                }));

                // Include the framework alongside installed application modules.
                const framework = { ...config.xshell, id: "xshell", label: config.xshell.label || "XShell" };

                // Project module metadata and sort by module name.
                state.modules = [framework, ...modules.registry].map(module => ({
                    id: module.id,
                    version: module.version,
                    label: module.label,
                    icon: module.icon || "x-module"
                })).sort((a, b) => a.id.localeCompare(b.id));
            }
        };
    }
};
