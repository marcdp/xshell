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
            manual:         {type:"boolean", default:false, attribute:true, state:true, description:"Lets the caller control an anchored top-layer panel and its focus."}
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

        :host .body.expanded {
            display:block;
            max-width:95vw;
        }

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
            
        /* input-dropdown  (used in search page) */
        :host(.input-dropdown) .header.expanded {
            --x-datafield-border-radius: .5em .5em 0 0;
        }
        :host(.input-dropdown) .body {
            width:100%;
            border-radius:  0 0 var(--x-datafield-border-radius) var(--x-datafield-border-radius);
            border-top:none;
            background:var(--x-datafield-background);
        }

        /* Editable triggers manage their own opening and focus. */
        :host([manual]) {display:block; anchor-scope:--dropdown-trigger;}
        :host([manual]) .header {cursor:auto; anchor-name:--dropdown-trigger;}
        :host([manual]) .body {
            position:fixed; position-anchor:--dropdown-trigger; position-area:block-end span-inline-end;
            position-try-fallbacks:flip-block; justify-self:start; align-self:start;
            inset:auto; margin:0; width:anchor-size(width); min-width:0;
            overflow:auto; color:inherit;
        }
        :host([manual]) .body > div {max-height:min(45dvh, 20rem);}
        :host([manual]) .body:not(:popover-open) {display:none;}

        /* menu */
        :host(.menu) .body > div {
            padding:.25em;
            padding-bottom:.1em;
        }

        .expanded ::slotted(x-button) {
            --x-button-background: var(--x-button-background-hover-light);
        }
 
    `,
    template: `
        <div class="header" x-class:expanded="state.expanded" x-on:focusin="focusHead" x-on:mousedown.stop="mousedownHead" x-on:click="clickHead" x-on:keydown.enter="clickHead">
            <slot></slot>
        </div>
        <div class="body" x-class:expanded="state.expanded" x-on:collapse.stop="collapse" x-on:mousedown.stop="mousedown-body" x-on:click="clickBody" x-attr:fixed="state.fixed"
            x-attr:popover="state.manual ? 'manual' : null" x-attr:tabindex="state.manual ? -1 : null">
            <div x-attr:tabindex="state.manual ? -1 : null">
                <slot name="dropdown"></slot>
            </div>
        </div>
    `,
    state: {
        expanded: false,
    },
    controller({ state, events, bus, host, postRender, getPage }) {
        return {
            load() {
                //load
                events.on(state, ["change:expanded", "change:manual"], () => postRender("syncPopover"));
                host.shadowRoot.addEventListener("focusout", (event) => {
                    if (!state.manual && !state.collapseOnClick) {
                        //if new focused element is a descendant of this element, does nothing
                        let relatedTarget = event.relatedTarget ?? document.activeElement;
                        if (isDescendantOfElement(host, relatedTarget)) return;
                        //if last mousedown was less than 10ms ago, does nothing
                        let diff = performance.now() - this._mousedownBodyAt;
                        if (isNaN(diff) || diff > 10) this.collapse();
                    }
                }, false);
                events.on(bus, "xshell:navigation:start", () => {
                    //if navigation occurred, collapse
                    if (state.expanded) {
                        if (!state.manual && !state.collapseOnClick) {
                            this.collapse();
                        }
                    }
                });
            },

            mount() {
                if (state.manual) postRender("syncPopover");
            },

            syncPopover() {
                // Use the top layer so scroll containers and native dialogs do not clip the panel.
                const panel = host.shadowRoot.querySelector(".body");
                if (!state.manual || !panel?.isConnected || !panel.hasAttribute("popover")) return;
                if (state.expanded && !panel.matches(":popover-open")) panel.showPopover();
                if (!state.expanded && panel.matches(":popover-open")) panel.hidePopover();
            },
            
            focusHead() {
                //focus-head
                if (!state.manual && !state.collapseOnClick) {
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
                if (state.manual) return;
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
                if (state.manual) return;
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
                    if (state.manual) {
                        state.expanded = true;
                        return;
                    }
                    const page = getPage();
                    if (page) {
                        state.fixed = (page.layout == "dialog")
                    }
                    this._expandedAt = performance.now();
                    state.expanded = true;
                    postRender("focus");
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

