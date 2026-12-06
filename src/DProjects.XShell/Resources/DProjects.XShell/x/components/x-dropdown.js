import { findFocusableElement, getDeepActiveElement, isDescendantOfElement } from "../utils/dom.js";

// component
export default {
    contract: {
        description: "Displays slotted content in an expandable dropdown panel.",
        tags: ["content", "disclosure", "containers"],
        events: {},
        properties: {
            expanded:       {type:"boolean", default:false, attribute:true, state:true, description:""},
            collapseOnClick:{type:"boolean", default:false, attribute:true, state:true, description:""},
        },
        methods: {
            expand: {description: "Expands the dropdown panel."},
            collapse: {description: "Collapses the dropdown panel."}
        
        },
        slots: {
            "": {
                description: "Default slot for the dropdown content."
            },
            "dropdown": {
                description: "Slot for the dropdown panel content."
            }
        },
        examples: [
            {
                name: "basic",
                description: "Use a button trigger and put the choices in the dropdown slot.",
                template: `
                    <x-dropdown>
                        <x-button label="More"></x-button>
                        <div slot="dropdown"><x-anchor href="page:x:/pages/global.js">Browse global menu</x-anchor></div>
                    </x-dropdown>
                `
            },
            {
                name: "open-programmatically",
                description: "Expand a dropdown through its public method.",
                language: "javascript",
                template: `
                    <x-dropdown id="filters">
                        <x-button label="Filters"></x-button>
                        <div slot="dropdown"><x-datafield type="checkbox" label="Only active"></x-datafield></div>
                    </x-dropdown>
                `,
                code: `document.querySelector("#filters").expand();`
            }
        ]
    },
    style: `
        :host {display:inline-block; position:relative;}
        :host .header {cursor:pointer; }
        :host .header.expanded {color:var(--x-color-primary); }

        :host .body {
            display:none;
            position:absolute;
            z-index:10;
            background:var(--x-dropdown-background);
            box-sizing:border-box;
            border:var(--x-dropdown-border);
            border-radius:var(--x-dropdown-border-radius);
            box-shadow:var(--x-dropdown-shadow);
            overflow: hidden;
            max-width:90vw;
            min-width: clamp(22em, 100%, 200%);
            
        }
        .body > div {
            display:block;
            padding: var(--x-dropdown-padding-vertical) var(--x-dropdown-padding-horizontal) var(--x-dropdown-padding-vertical) var(--x-dropdown-padding-horizontal);            
            border-radius:var(--x-dropdown-border-radius);
            max-height:65vh;
            overflow-y:auto;
            scrollbar-width: var(--x-scrollbar-width);
            scrollbar-gutter: var(--x-scrollbar-gutter);
        }

        /* expanded */
        :host .body.expanded {
            display:block;
            max-width:95vw;
        }
        .expanded ::slotted(x-button) {--x-button-background: var(--x-button-background-hover-light);}

        /* left */
        :host(.bottom.left) .body {
            transform:translateX(calc(-100% + 2.5em));
            margin-top:.5em;
        }

        /* right + up */
        :host(.right.up) .body { transform:translateY(-100%); margin-left:calc(100% + 1em);}

        /* fixed */
        :host(.fixed) .body, :host .body[fixed] {
            min-width:unset;
            position: fixed;
        }
            
        /* Editable triggers keep the panel aligned and clear of viewport edges. */
        :host(.input-dropdown) {anchor-scope:--dropdown-trigger;}
        :host(.input-dropdown) .header {cursor:auto; anchor-name:--dropdown-trigger;}
        :host(.input-dropdown) .body {
            width:100%;
            min-width:0;
            border-radius:var(--x-datafield-border-radius);
            background:var(--x-datafield-background);
            margin-top: .25em;
        }
        @supports (position-area: block-end) {
            :host(.input-dropdown) .body {
                position:fixed;
                position-anchor:--dropdown-trigger;
                position-area:block-end span-inline-end;
                position-try-fallbacks:flip-block;
                justify-self:start;
                align-self:start;
                width:anchor-size(width);
            }
        }
        :host(.input-dropdown) .body[popover] {
            inset:auto;
            margin:.25em 0 0;
            padding:0;
            color:inherit;
        }
        :host(.input-dropdown) .body[popover]:not(:popover-open) {display:none;}
        :host(.input-dropdown) .body > div {
            padding:.1em; 
            max-height:min(45dvh, 20rem);
            scrollbar-width: thin;
            scrollbar-gutter: auto;
        }

        /* menu */
        :host(.menu) .body > div {padding:.25em;padding-bottom:.1em;}

        
 
    `,
    template: `
        <div class="header" x-class:expanded="state.expanded" x-on:focusin="focusHead" x-on:mousedown.stop="mousedownHead" x-on:click="clickHead" x-on:keydown.enter="clickHead">
            <slot></slot>
        </div>
        <div class="body" x-class:expanded="state.expanded" x-on:collapse.stop="collapse" x-on:mousedown.stop="mousedown-body" x-on:click="clickBody" x-attr:fixed="state.fixed"
            x-attr:popover="state.useTopLayer ? 'manual' : null"
            x-attr:tabindex="state.inputDropdown ? -1 : null">
            <div x-attr:tabindex="state.inputDropdown ? -1 : null">
                <slot name="dropdown"></slot>
            </div>
        </div>
    `,
    state: {
        expanded: false,
        inputDropdown: false,
    },
    controller({ state, events, bus, host, postRender, getPage }) {
        return {
            load() {
                // Ordinary dropdowns close when focus leaves or navigation starts.
                host.shadowRoot.addEventListener("focusout", (event) => {
                    if (!state.inputDropdown && !state.collapseOnClick) {
                        //if new focused element is a descendant of this element, does nothing
                        let relatedTarget = event.relatedTarget ?? document.activeElement;
                        if (isDescendantOfElement(host, relatedTarget)) return;
                        //if last mousedown was less than 10ms ago, does nothing
                        let diff = performance.now() - this._mousedownBodyAt;
                        if (isNaN(diff) || diff > 10) this.collapse();
                    }
                }, false);
                events.on(bus, "xshell:navigation:start", () => {
                    if (state.expanded && !state.inputDropdown && !state.collapseOnClick) this.collapse();
                });
                events.on(state, "change:expanded", () => {
                    if (state.useTopLayer) postRender("syncInputPanel");
                });
            },

            mount() {
                // Read the trigger class after the caller sets attributes.
                state.inputDropdown = host.classList.contains("input-dropdown");
                state.useTopLayer = state.inputDropdown && typeof host.togglePopover === "function" && CSS.supports("position-area", "block-end");
                if (state.useTopLayer && state.expanded) postRender("syncInputPanel");
            },

            syncInputPanel() {
                // Escape clipping ancestors while leaving placement and focus to CSS and the caller.
                const panel = host.shadowRoot.querySelector(".body");
                if (panel?.isConnected && panel.hasAttribute("popover")) panel.togglePopover(state.expanded);
            },

            focusHead() {
                //focus-head
                if (!state.inputDropdown && !state.collapseOnClick) {
                    this.expand();
                }
            },
            focus() {
                //focus on slotted element
                const slotted = host.querySelector("slot");
                const assignedElements = slotted ? slotted.assignedElements() : [];
                if (assignedElements.length > 0) {
                    assignedElements[0].focus();
                }
            },

            mousedownHead() {
                //mousedown (remember mousedown time)
                this._mousedownHeadAt = performance.now();
            },

            clickHead() {
                //click-head
                if (state.inputDropdown) return;
                if (state.expanded) {
                    let diff = performance.now() - this._expandedAt;
                    if (diff > 200) {
                        this.collapse();
                    }
                } else {
                    this.expand();
                }
            },

            mousedownBody() {
                //mousedown (remember mousedown time)
                this._mousedownBodyAt = performance.now();
            },

            clickBody() {
                //click-body
                if (state.inputDropdown) return;
                let a = findFocusableElement(host);
                let activeElement = getDeepActiveElement();
                if (a != null && activeElement && activeElement.localName == "body") {
                    //if click in body, focus on first focusable element
                    a.focus();
                }
            },

            expand() {
                //expand
                if (!state.expanded) {
                    if (!state.inputDropdown) {
                        const page = getPage();
                        if (page) state.fixed = (page.layout == "dialog");
                        this._expandedAt = performance.now();
                    }
                    state.expanded = true;
                    if (!state.inputDropdown) postRender("focus");
                }
            },

            collapse() {
                //collapse
                if (state.expanded) {
                    state.expanded = false;
                }
            }
        }
    }
};

