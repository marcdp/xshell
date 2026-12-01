
// component
export default {
    contract: {
        description: "Displays diagnostic information about the current Page",
        tags: ["developer-tools", "diagnostics", "pages"],
        events: {},
        properties: {},
        methods: {}
    },
    style: `
        :host {display:block; }
        h3 {font-weight:600; margin-top:0;}
        x-object {width:40em;}
    `,
    template: `
        <x-dropdown class="bottom left" ccollapse-on-click >
            <x-button class="light round" icon="x-info" tooltip="Page information"></x-button>
            <div slot="dropdown" x-if="state.id">
                <h3>Page information</h3>
                <x-object x-prop:value="state" expanded="true"></x-object>
                Open in: 
                <x-anchor x-attr:href="state.href" target="_blank" class="plain">new tab</x-anchor>,
                <x-anchor x-attr:href="state.href" open="stack"  class="plain">stack</x-anchor>,
                <x-anchor x-attr:href="state.href" open="dialog"  class="plain"> dialog</x-anchor>
            </div>
        </x-dropdown>
        
    `,
    state: {
        id: "",
        label: "",
        description: "",
        href: "",
        path: "",
        module: "",
        status: "",
        query: {},
        breadcrumb: [],
        context: {},
        contract: null
    },
    controller({ events, config, bus, state, getPage, areas, menus, host}) {
        return {
            async load() {
                // mount
                //host.style.display = (config.app.environment.toLowerCase() === "development") ? "block" : "none";
                events.on(bus, ["xshell:page:load", "xshell:page:change"], (event) => {
                    let page = getPage();
                    if (event.detail.id == page?.id) {
                        this.refresh();
                    }
                });
            },  
            mount() {
                // mount
                let page = getPage();
                if (page!=null) this.refresh();
            },
            refresh() {
                // refresh
                const page = getPage();
                const url = menus.resolveHref(page.src);
                state.id = page.id; 
                state.label = page.label; 
                state.description = page.description; 
                state.href = page.src;
                state.query = page.query;
                state.path = page.path;
                state.module = url?.module ?? areas.getModuleId(page.src);
                state.status = page.host.status;
                state.breadcrumb = page.breadcrumb;
                state.context = page.context || {};
                state.contract = page.contract;
                state.layout = page.layout;
                state.meta = page.meta || {};
                const object = host.shadowRoot.querySelector("x-object");
                object?.refresh();
            }
        }
    }
};

