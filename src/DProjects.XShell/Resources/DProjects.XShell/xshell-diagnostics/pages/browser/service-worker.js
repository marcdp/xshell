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
        description: "Shows the Service Worker mappings registered for virtual XShell and module asset paths."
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
                <x-listview-column label="Exceptions" width="5em" style="text-align:right"></x-listview-column>
            </x-listview-head>
            <x-listview-body>
            <x-listview-item x-for="item in state.items" x-attr:label="item.name">
                <div>{{ item.version }}</div>
                <div><x-anchor class="plain" x-attr:href="item.src" target="_blank">{{ item.src }}</x-anchor></div>
                <div><x-anchor class="plain" x-attr:href="item.dst" target="_blank">{{ item.dst }}</x-anchor></div>
                <div style="text-align:right"  x-attr:title="item.exceptionUrls">{{ item.exceptionsCount }}</div>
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

    controller({ state, events, config }) {
        return {
            load() {
                events.on(state, "change:name", "refresh");
                events.on(state, "change:version", "refresh");
                events.on(state, "change:src", "refresh");
                events.on(state, "change:dst", "refresh");
                this.refresh();
            },

            refresh() {
                const mappings = config.xshell.serviceWorker?.mappings ?? [];
                state.items = mappings
                    .filter(mapping =>
                        (!state.name || (mapping.name || "").includes(state.name)) &&
                        (!state.version || (mapping.version || "").includes(state.version)) &&
                        (!state.src || mapping.src.includes(state.src)) &&
                        (!state.dst || mapping.dst.includes(state.dst))
                    )
                    .map(mapping => ({
                        name: mapping.name || "",
                        version: mapping.version || "",
                        src: new URL(mapping.src, config.app.baseUrl).pathname,
                        dst: mapping.dst,
                        exceptions: mapping.exceptions || [],
                        exceptionUrls: (mapping.exceptions || []).join(", "),
                        exceptionsCount: mapping.exceptions?.length ?? 0
                    }));
            }
        };
    }
};
