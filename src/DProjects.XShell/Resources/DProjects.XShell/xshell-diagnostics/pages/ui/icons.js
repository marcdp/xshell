// page
export default {
    contract: {
        description: "Icons page",
        events: {},
        properties: {},
        methods: {}
    },
    meta: {
        title: "Icons",
        description: "Shows available icons by module together with their size, load time, and status."
    },
    style: `
        x-listview-head {position: sticky; top: 0; z-index:1;}
    `,
    template: `
        <x-listview view="icons" views="list,details,tiles,icons">
            <x-listview-head>
                <x-listview-column><x-datafield type="search" x-model="state.id" placeholder="Icon"></x-datafield></x-listview-column>
                <x-listview-column width="12em"><x-datafield type="search" x-model="state.moduleId" placeholder="Module"></x-datafield></x-listview-column>
                <x-listview-column label="Size" width="6em" style="text-align:right"></x-listview-column>
                <x-listview-column label="Time" width="5em" style="text-align:right"></x-listview-column>
                <x-listview-column label="Status" width="5em" style="text-align:right"></x-listview-column>
                <x-listview-column label="File" width="3em" style="text-align:right"></x-listview-column>
            </x-listview-head>
            <x-listview-body>
            <x-listview-item x-for="item in state.items"
                x-attr:label="item.id"
                x-attr:icon="item.id"
                x-attr:description="item.moduleId"
                x-attr:category="item.category"
                target="_blank"
            >
                <div>{{ item.moduleId }}</div>
                <x-file-size x-prop:value="item.size" style="text-align:right"></x-file-size>
                <div style="text-align:right"><x-time-ms x-prop:value="item.time"></x-time-ms></div>
                <div style="text-align:right">{{ item.status }}</div>
                <x-anchor style="text-align:right" x-attr:href="item.url" target="_blank" class="plain"><x-icon icon="x-open-in-new" ></x-icon></x-anchor>
            </x-listview-item>
            </x-listview-body>
        </x-listview>
    `,    
    state:{
        id: "",
        moduleId: "",
        items: null
    },
    controller({ state, events, config, bus, loader}) {
        return {
            load() {
               // load
               this.refresh();
               events.on(state, "change:id", "refresh");
               events.on(state, "change:moduleId", "refresh");
               events.on(bus, "xshell:loader:resource:loaded", (event)=>{
                    if (event.detail.resource.startsWith("icon:")) {
                        this.refresh();
                    }
                });
            },
            async refresh() {
                // refresh
                let items = [];
                let loaderRegistryCache = {};
                for (const loaderRegistryItem of loader.registry) {
                    loaderRegistryCache[loaderRegistryItem.resource] = loaderRegistryItem;
                }
                for(let moduleId of Object.keys(config.modules)) {
                    const moduleConfig = config.modules[moduleId];
                    let moduleIconsPath = moduleConfig.assets.path + "/icons";
                    for(const file of Object.values(moduleConfig.files)) {
                        if (file.path.startsWith(moduleIconsPath) && file.path.endsWith(".svg")) {
                            const id = (file.path.split("/").pop() || "").split(".")[0];    
                            const url = new URL(file.path.replace(/^\/+/, ""), config.app.baseUrl).href;
                            await loader.load("icon:" + id);
                            const loaderRegistryItem = loaderRegistryCache["icon:" + id];
                            let valid = true;
                            if (state.id && id.indexOf(state.id) == -1 ) valid = false;
                            if (state.moduleId && moduleId.indexOf(state.moduleId) == -1 ) valid = false;
                            if (valid) {
                                items.push({
                                    id: id,
                                    url: url,
                                    moduleId: moduleId,
                                    category: moduleConfig.label,
                                    status: "loaded",
                                    time: loaderRegistryItem?.time || 0,
                                    size: file.size
                                });
                            }
                        }                        
                    }
                };
                state.items = items;
            }
        };
    }
}
