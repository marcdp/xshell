import { getDeepActiveElement } from "../utils/dom.js";
import { mergeLayoutClasses } from "../utils/layout.js";

// layout
export default {
    contract: {
        description: "Layout for a dialog page.",
        events: {},
        properties: {
            label: { type: "boolean", default: false, attribute: true, state: true, description: "" },
            status: { type: "string", default: "", attribute: true, state: true, description: "" },
            opened: { type: "boolean", default: false, attribute: true, state: true, description: "" }
        },
        methods: {},
        slots: {
            "": {
                description: "Default slot for the layout content."
            },
            "header-actions": {
                description: "Slot for header action buttons."
            }
        }
    },
    meta: {
        renderEngine: "x",
        stateEngine: "proxy"
    },
    style:`
        dialog {
            max-width:90vw;
            min-width:25vw;
            min-height:7em;
            padding:var(--x-layout-dialog-page-padding-vertical) var(--x-layout-dialog-page-padding-horizontal) var(--x-layout-dialog-page-padding-vertical) var(--x-layout-dialog-page-padding-horizontal);
            border:var(--x-layout-dialog-border);
            border-radius:var(--x-layout-dialog-border-radius);
            box-shadow:var(--x-layout-dialog-shadow);
            box-sizing:border-box;
        }
        dialog::backdrop {
            background-color: transparent;
            transition: background-color var(--x-transition-duration) ease;  
            
        }
        dialog:focus {outline:none;}
        dialog.opened::backdrop {
            background-color: var(--x-layout-dialog-backdrop);
        }

        x-loading {
            position:fixed;
            width:var(--x-loading-width);
            left:50%;
            top:var(--x-loading-top);
            transform:translateX(-50%);
            z-index:10;
        }
        .container { position:relative; }
        .header {display:flex; align-items:baseline; padding-bottom:.5em;}
        .header div:first-child {flex:1;}
        .header div h2 {margin:0; flex:1; font-size: var(--x-font-size-subtitle); margin-right:1em}
        .header div h2 ~ x-page-description {font-size:var(--x-font-size-small);display:block;}
        .header .header-actions {display:flex; gap:0.5em; justify-content:flex-end; padding-right:.5em;}
        .header x-page-info {margin-left:.5em; margin-right:.5em;}
        .header x-button {_transform:translateY(-0.2em);}

        /* custom */
        .no-title .header {display:none;}
        .no-description x-page-description {display:none;}
        .no-padding {padding: 0;}
        .dialog-no-title .header {display:none;}
        .dialog-no-description x-page-description {display:none;}
        .dialog-no-padding {padding: 0;}

        /* layout-fill */
        @media (min-width: 769px) {
            dialog:is(.layout-fill, .dialog-layout-fill) {width:100%; height:100%; }
            dialog:is(.layout-fill, .dialog-layout-fill) > .container {width:100%; height:100%; display:flex; flex-direction:column;}
            dialog:is(.layout-fill, .dialog-layout-fill) > .container .body {display:flex; flex-direction:column; flex:1;}
        }

        /* size */
        @media (min-width: 769px) {
            dialog {max-width:33vw; min-width:0;}
            dialog.size-compact {width:24rem; min-width:0;}
            dialog.size-narrow {width:34rem; min-width:0;}
            dialog.size-medium {width:48rem; min-width:0;}
            dialog.size-wide {width:64rem; min-width:0;}

            /* Layout-specific sizes win by source order. */
            dialog.dialog-size-compact {width:24rem; min-width:0;}
            dialog.dialog-size-narrow {width:34rem; min-width:0;}
            dialog.dialog-size-medium {width:48rem; min-width:0;}
            dialog.dialog-size-wide {width:64rem; min-width:0;}

            /* Skip the common full-size rule when a different Dialog size is present. */
            dialog.size-full:not(:where(.dialog-size-compact, .dialog-size-narrow, .dialog-size-medium, .dialog-size-wide)),
            dialog.dialog-size-full {width:calc(100vw - 2rem); min-width:0; max-width:none;}
        }

        /* responsive */
        @media (max-width: 768px) {
            dialog {
                min-width:50vw;                
            }
        }

        /* show horizontal bar in x-form footer*/
        ::slotted(x-form) {
            --x-form-footer-hr-display: block;
            --x-form-footer-hr-margin-left: calc( var(--x-layout-dialog-page-padding-horizontal) * -1);
            --x-form-footer-hr-margin-right: calc( var(--x-layout-dialog-page-padding-horizontal) * -1);
        }
        
    `,
    template: `
        <dialog x-attr:class="(state.opened ? 'opened ' : '') + state.pageClasses" x-on:cancel="queryClose">
            <div class="container" >
                <x-loading x-if="state.status=='loading'"></x-loading>
                <div class="header">
                    <div>
                        <h2><x-page-title></x-page-title></h2>
                        <x-page-description></x-page-description>                        
                    </div>
                    <div class="header-actions">
                        <slot name="header-actions"></slot>
                    </div>
                    <x-page-info></x-page-info>
                    <x-button class="round light" icon="x-close" x-on:click="queryClose" tooltip="Close"></x-button>                                        
                </div>
                
                <div class="body">
                    <slot></slot>
                </div>            
            </div>
        </dialog>

    `,
    state: {
        pageClasses: ""
    },
    controller({ state, events, getPage, host, postRender }) {
        let previousFocus = null;
        return {
            mount() {
                // The Page host emits load after committing the Page and its context.
                previousFocus = getDeepActiveElement();
                const pageHost = host.getRootNode().host;
                if (pageHost) events.on(pageHost, "load", "refresh");
                this.refresh();
            },
            open() {
                // Show the modal only after its effective classes have rendered.
                const dialog = host.shadowRoot.querySelector("dialog");
                if (dialog && !dialog.open) {
                    dialog.showModal();
                    state.opened = true;
                }
            },
            refresh() {
                const page = getPage();
                if (!page) return;

                // Keep the native dialog's open-state class under layout control.
                state.pageClasses = mergeLayoutClasses(page.meta?.classes, page.context?.classes, "opened");
                state.label = page.label;

                // Schedule a render even when the Page has no classes.
                postRender("open");
                host.invalidate();
            },

            queryClose(args) {
                //query close
                args.event.preventDefault();
                host.dispatchEvent(new CustomEvent("queryClose", { composed: true }));
            },
            unmount() {
                // Release the Page host listener for this mount.
                events.dispose();

                // try restore previous focus
                if (previousFocus?.isConnected) {
                    setTimeout(() => {
                        previousFocus.focus({ preventScroll: true });
                    }, 0);
                }                
            }
        }
    }
};
