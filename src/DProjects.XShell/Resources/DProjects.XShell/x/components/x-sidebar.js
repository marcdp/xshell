// component
export default {
    contract: {
        description: "Provides a page layout with a sticky top bar, sticky sidebar and scrolling content.",
        tags: ["layout", "containers", "sticky"],
        events: {},
        properties: {},
        methods: {},
        slots: {
            "": {
                description: "Main content of the layout."
            },
            top: {
                description: "Sticky top bar."
            },
            sidebar: {
                description: "Sticky sidebar below the top bar."
            }
        },
        examples: [
            {
                name: "basic",
                description: "Display a sticky toolbar and sidebar.",
                template: `
                    <x-layout>
                        <x-toolbar slot="top">
                            <x-button label="Save"></x-button>
                            <x-button label="Cancel"></x-button>
                        </x-toolbar>

                        <div slot="sidebar">
                            <p>Navigation</p>
                        </div>

                        <div>
                            <p>Main content</p>
                        </div>
                    </x-layout>
                `
            }
        ]
    },
    style: `
        :host {
            display:grid;
            grid-template-columns:auto minmax(0, 1fr);
            grid-template-rows:auto 1fr;
            grid-template-areas:
                "top     top"
                "sidebar content";
            min-width:0;
        }

        :host(:has(> [slot="sidebar"])) {
            column-gap:var(--x-layout-gap, 1em);
        }

        .top {
            grid-area:top;
            display:flow-root;
            position:sticky;
            top:var(--x-layout-sticky-top, 0px);
            background:var(--x-layout-top-background, var(--x-color-background-page, Canvas));
            z-index:20;
            min-width:0;
        }

        .sidebar {
            --_x-layout-top-height:0px;

            grid-area:sidebar;
            position:sticky;
            align-self:start;

            top:calc(
                var(--x-layout-sticky-top, 0px) +
                var(--_x-layout-top-height)
            );

            width:var(--x-layout-sidebar-width, 18em);

            max-height:max(0px, calc(
                var(--x-layout-scroll-height, 100dvh) -
                var(--x-layout-sticky-top, 0px) -
                var(--_x-layout-top-height)
            ));

            box-sizing:border-box;
            overflow-y:auto;
            padding:.1em;

            scrollbar-width:var(--x-scrollbar-width);
            scrollbar-gutter:var(--x-scrollbar-gutter);

            background:var(--x-layout-sidebar-background, transparent);
            z-index:10;
        }

        .content {
            grid-area:content;
            min-width:0;
        }

        :host(:not(:has(> [slot="sidebar"]))) .sidebar {
            display:none;
        }
    `,
    template: `
        <div class="top" part="top">
            <slot name="top"></slot>
        </div>

        <div class="sidebar" part="sidebar">
            <slot name="sidebar"></slot>
        </div>

        <div class="content" part="content">
            <slot></slot>
        </div>
    `,
    controller({ host, postRender }) {
        let observer = null;

        return {
            
            mount() {
                postRender("observe");
            },

            observe() {
                observer?.disconnect();

                const top = host.shadowRoot.querySelector(".top");
                const sidebar = host.shadowRoot.querySelector(".sidebar");

                if (!host.isConnected || !top || !sidebar) return;

                const refresh = () => {
                    sidebar.style.setProperty(
                        "--_x-layout-top-height",
                        top.getBoundingClientRect().height + "px"
                    );
                };

                observer = new ResizeObserver(refresh);
                observer.observe(top, { box: "border-box" });

                refresh();
            },

            unmount() {
                observer?.disconnect();
                observer = null;
            }
        };
    }
};