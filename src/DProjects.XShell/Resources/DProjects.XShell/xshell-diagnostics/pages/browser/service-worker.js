// page
export default {
    contract: {
        description: "Service Worker mappings",
        events: {},
        properties: {},
        methods: {}
    },
    meta: {
        title: "Service Worker",
        description: "Shows the virtual asset mappings requested by the current application composition."
    },

    style: `
        x-listview-head {position: sticky; top: 0; z-index:1;}
    `,

    template: `
        <x-listview view="details">
            <x-listview-head>
                <x-listview-column width="10em"><x-datafield type="search" x-model="state.name" placeholder="Name"></x-datafield></x-listview-column>
                <x-listview-column width="6em"><x-datafield type="search" x-model="state.version" placeholder="Version"></x-datafield></x-listview-column>
                <x-listview-column><x-datafield type="search" x-model="state.src" placeholder="Source"></x-datafield></x-listview-column>
                <x-listview-column><x-datafield type="search" x-model="state.dst" placeholder="Destination"></x-datafield></x-listview-column>
            </x-listview-head>
            <x-listview-body>
            <x-listview-item x-for="item in state.items" x-attr:label="item.name">
                <div>{{ item.version }}</div>
                <div><x-anchor class="plain" x-attr:href="item.src" target="_blank">{{ item.src }}</x-anchor></div>
                <div><x-anchor class="plain" x-attr:href="item.dst" target="_blank">{{ item.dst }}</x-anchor></div>
            </x-listview-item>
            </x-listview-body>
        </x-listview>
    `,

    state: {
        name: "",
        version: "",
        src: "",
        dst: "",
        items: []
    },

    controller({ state, events, config, modules }) {
        return {
            load() {
                events.on(state, "change:name", "refresh");
                events.on(state, "change:version", "refresh");
                events.on(state, "change:src", "refresh");
                events.on(state, "change:dst", "refresh");
                this.refresh();
            },

            refresh() {
                // Project the current composition from its virtual paths and pinned physical destinations.
                const items = [];
                for (const [name, definition] of [["xshell", config.xshell], ...Object.entries(config.modules)]) {
                    const assets = modules.getActiveModuleAssets(name);
                    if (!assets) continue;
                    const { version } = definition, dst = assets.url;
                    const src = new URL(definition.assets.path.substring(1), config.app.baseUrl);
                    if (name.includes(state.name) && version.includes(state.version) && src.href.includes(state.src) && dst.includes(state.dst)) {
                        items.push({ name, version, src: src.pathname, dst });
                    }
                }
                state.items = items;
            }
        };
    }
};
