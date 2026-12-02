// component
export default {
    contract: {
        description: "Provides a page layout with a sticky top bar, resizable sticky sidebar and scrolling content.",
        tags: ["layout", "containers", "sticky", "resizing"],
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
                description: "Resizable sticky sidebar below the top bar."
            }
        },
        examples: [
            {
                name: "basic",
                description: "Display a sticky toolbar and resizable sidebar.",
                template: `
                    <x-sidebar>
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
                    </x-sidebar>
                `
            }
        ]
    },
    style: `
        :host {
            display:block;
            min-width:0;
        }

        /* top */
        .top {
            display:flow-root;
            position:sticky;
            top:var(--x-sidebar-sticky-top, 0px);
            background:var(--x-color-background-page);
            z-index:1;
            padding:.5em;
            min-width:0;
        }

        /* body */
        .body {
            display:flex;
            flex-direction:row;
            flex-wrap:nowrap;
            min-width:0;

            min-height:max(0px, calc(
                var(--x-sidebar-scroll-height, 100dvh) -
                var(--x-sidebar-body-offset, 0px) -
                var(--x-sidebar-bottom-gap, 0px)
            ));
        }

        /* sidebar */
        .sidebar {
            flex:0 0 var(--x-layout-main-drawer-width);
            align-self:stretch;

            min-width:min(12em, 50%);
            max-width:50%;

            background:var(--x-layout-main-drawer-background);
            box-sizing:border-box;
            contain:size;
        }

        /* sidebar content */
        .sidebar-content {
            position:sticky;

            top:calc(
                var(--x-sidebar-sticky-top, 0px) +
                var(--x-sidebar-top-height, 0px)
            );

            height:var(--x-sidebar-available-height, 0px);

            padding:.5em; padding-right:0;
            box-sizing:border-box;

            overflow-y:auto;

            scrollbar-width:var(--x-scrollbar-width);
            scrollbar-gutter:var(--x-scrollbar-gutter);

            z-index:1;
        }

        /* splitter */
        x-splitter {
            align-self:stretch;
        }

        /* content */
        .content {
            flex:1 1 0;
            min-width:0;
            box-sizing:border-box;
            padding:.5em;
            padding-top:0;
        }

        /* no sidebar */
        :host(:not(:has(> [slot="sidebar"]))) .sidebar,
        :host(:not(:has(> [slot="sidebar"]))) x-splitter {
            display:none;
        }

        /* if --x-layout-name: main*/
        :host([class*="__main-no-padding"]) .sidebar-content {
            padding:0;
        }
    `,
    template: `
        <div class="top" part="top">
            <slot name="top"></slot>
        </div>

        <div class="body">
            <div class="sidebar" part="sidebar">
                <div class="sidebar-content" part="sidebar-content">
                    <slot name="sidebar"></slot>
                </div>
            </div>

            <x-splitter opaque part="splitter"></x-splitter>

            <div class="content" part="content">
                <slot></slot>
            </div>
        </div>
    `,
    controller({ host, postRender }) {
        let observer = null;
        let refresh = null;
        let scroll = null;

        return {
            mount() {
                postRender("observe");
            },

            observe() {
                this.unmount();

                const top = host.shadowRoot.querySelector(".top");
                const body = host.shadowRoot.querySelector(".body");
                const sidebar = host.shadowRoot.querySelector(".sidebar");

                if (!host.isConnected || !top || !body || !sidebar) return;

                // Calculate the available visible height
                scroll = () => {
                    const topRect = top.getBoundingClientRect();
                    const sidebarRect = sidebar.getBoundingClientRect();

                    const start = Math.max(
                        0,
                        topRect.bottom,
                        sidebarRect.top
                    );

                    const end = Math.min(
                        document.documentElement.clientHeight,
                        sidebarRect.bottom
                    );

                    const height = Math.max(0, end - start);

                    sidebar.style.setProperty(
                        "--x-sidebar-available-height",
                        height + "px"
                    );
                };

                // Refresh layout dimensions
                refresh = () => {
                    const topHeight = top.getBoundingClientRect().height;
                    const bodyOffset = body.getBoundingClientRect().top + window.scrollY;

                    body.style.setProperty(
                        "--x-sidebar-top-height",
                        topHeight + "px"
                    );

                    body.style.setProperty(
                        "--x-sidebar-body-offset",
                        bodyOffset + "px"
                    );

                    scroll();
                };

                observer = new ResizeObserver(refresh);

                observer.observe(top, { box: "border-box" });
                observer.observe(body, { box: "border-box" });

                if (host.parentElement) {
                    observer.observe(host.parentElement);
                }

                window.addEventListener("resize", refresh);
                window.addEventListener("scroll", scroll, { passive:true });

                refresh();
            },

            unmount() {
                observer?.disconnect();
                observer = null;

                if (refresh) {
                    window.removeEventListener("resize", refresh);
                    refresh = null;
                }

                if (scroll) {
                    window.removeEventListener("scroll", scroll);
                    scroll = null;
                }
            }
        };
    }
};