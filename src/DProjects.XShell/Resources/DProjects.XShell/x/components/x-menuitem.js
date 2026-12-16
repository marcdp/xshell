// component
export default {
    contract: {
        description: "Displays a menu item with optional nested menu content.",
        tags: ["navigation", "menus", "commands"],
        events: {},
        properties: {
            icon:        {type:"string", default:"", attribute:true, state:true, description:""},
            label:       {type:"string", default:"", attribute:true, state:true, description:""},
            description: {type:"string", default:"", attribute:true, state:true, description:""},
            href:        {type:"string", default:"", attribute:true, state:true, description:""},
            target:      {type:"string", default:null, attribute:true, state:true, description:"Optional browser target for the navigation link."},
            suffix:      {type:"string", default:"", attribute:true, state:true, description:""},
            command:     {type:"string", default:"", attribute:true, state:true, description:""},
            selected:    {type:"boolean", default:false, attribute:true, state:true, description:""},
            checked:     {type:"boolean", default:false, attribute:true, state:true, description:""},
            disabled:    {type:"boolean", default:false, attribute:true, state:true, description:""},
            shortcut:    {type:"string", default:"", attribute:true, state:true, description:"Keyboard combination displayed alongside the item label."},
            tooltip:     {type:"string", default:"", attribute:true, state:true, description:"Optional tooltip text shown on the navigation anchor."},
            expandOn:    {type: "string", default: "auto", attribute: true, state: true, enum: ["auto", "click", "hover"], description: "Determines how child menu items are expanded."},
            open:        {type: "string", default: "auto", attribute: true, state: true, enum: ["auto", "top", "stack", "dialog", "dock", "embed"], description: "Determines how the target Page is presented."},
            scope:       {type: "string", attribute: true, state: true, enum: ["area", "global"], description: "Optional navigation scope used to resolve the link URL."},
            outlet:      {type: "string", default: "", attribute: true, state: true, description: "Names the destination outlet for embedded Page presentation; 'self' hosts the Page inside this item."},
            loading:     {type:"string", default:"lazy", attribute:true, state:true, enum:["lazy", "eager"], description:"Loading strategy for embedded Pages."},
            badge:     {type:"string", default:"", attribute:true, state:true, description:""},
            badgeClass: {type:"string", default:"plain", attribute:true, state:true, description:""},
        },
        methods: {
            focus: {description: "Focuses the menu item."},
            expand: {description: "Expands the child menu items."},
            activate: {description: "Activates the item or toggles its submenu.", returns: {type: "boolean"}}
        },
        slots: {
            "": {
                description: "Default slot for the menu item content."
            }
        },
        examples: [
            {
                name: "basic",
                description: "Display an icon and a link as a menu item.",
                template: `<x-menuitem label="Global" icon="x-folder" href="page:x:/pages/global.js"></x-menuitem>`
            },
            {
                name: "submenu",
                description: "Toggle an inline submenu explicitly by clicking its parent item.",
                template: `
                    <x-menuitem class="inline" label="Tools" expand-on="click">
                        <x-menuitem label="Tasks" href="page:x:/pages/tasks.js" open="stack"></x-menuitem>
                    </x-menuitem>
                `
            },
            {
                name: "eager-embed",
                description: "Load an embedded Page while its parent menu is collapsed.",
                template: `
                    <x-menuitem label="Tools" expand-on="click">
                        <x-menuitem label="Search options" href="x:/pages/search.js" open="embed" outlet="self" loading="eager"></x-menuitem>
                    </x-menuitem>
                `
            }
        ]
    },
    style: `
        :host {display:flex; position:relative; box-sizing:border-box; flex-direction:column; margin-bottom:.15em; --x-menuitem-icon-background:initial; --x-menuitem-indent: calc(var(--x-menu-indent, -1) + 1);}
        :host(:last-child) {margin-bottom:0;}
        
        /* default */
        :host x-anchor {display:flex; flex:1; flex-direction:row; align-items:center; cursor:pointer; border-radius:var(--x-menuitem-border-radius); user-select: none; }
        :host x-anchor:hover {background:var(--x-menuitem-background-hover); z-index:1;}
        :host x-anchor x-icon {color:var(--x-color-text)!important; text-align:center; width:2em;}
        :host x-anchor span.label {color:var(--x-color-text)!important; flex:1;  display:flex; padding-top:.4em; padding-bottom:.4em; white-space:nowrap; padding-right:1.5em; padding-left: calc(var(--x-menuitem-indent) * 1em)!important; flex-direction:column;}
        :host x-anchor span.label .text {flex:1; display:flex;}
        :host x-anchor span.label .description {display:block; font-size:var(--x-font-size-small); color:var(--x-color-text-gray)!important;}
        :host x-anchor span.suffix {color:var(--x-color-text-gray)!important; padding-left:1em;}
        :host kbd {display:var(--x-menuitem-shortcut-display, inline); margin-inline-start:auto; padding-inline-start:.5em; color:var(--x-color-text-gray); font:inherit; font-size:var(--x-font-size-small); white-space:nowrap; overflow:hidden; padding-right:.5em;}
        :host x-anchor x-icon.has-childs {width:unset; margin-left:.25em;}
        :host x-anchor x-icon:first-child {width:2em; text-align:center;}
        :host x-anchor x-icon:first-child:last-child {align-self:flex-end;}
        :host x-anchor x-icon ~ .label {apadding-left:.35em!important;}
        :host x-anchor.selected {font-weight: 500!important; background:var(--x-menuitem-background-selected);}
        :host x-anchor:active {font-weight: normal; background:var(--x-menuitem-background-active);}
        :host .menuitem[disabled] {pointer-events:none; cursor:default; --x-color-text:var(--x-color-text-disabled);}
        :host HR {border:none; background:var(--x-menuitem-separator-color); height:.05em; margin-top:.15em; margin-bottom:.15em; display:block; box-sizing: border-box; width:100%;}

        :host:has(.description) x-anchor::part(a) {align-items: baseline;}

        /* no-has-childs */
        :host(.no-has-childs) x-anchor .has-childs {display:none;}
        
        /* no-padded */
        :host(.no-padded) x-anchor .label {padding-right:0;}

        /* badge */
        :host x-badge {position:absolute; right:-.25em; bottom:-.25em;}
       
        /* dropdown */
        x-contextmenu {width: var(--x-contextmenu-width);position:absolute; left:100%;box-sizing:border-box; margin-left:0em;margin-top:-.2em;}
        x-contextmenu.down {top:calc(100% + .2em); left:-.1em;}
        x-contextmenu.left {left:100%!important; margin-left:.1em; transform:translateX(-100%);}

        /* inline */
        :host(.inline) {display:block;}
        :host(.inline) x-anchor .has-childs {transform:rotate(90deg); transition: transform var(--x-transition-duration);}
        :host(.inline) x-anchor[expanded] .has-childs {transform:rotate(-90deg)}
        :host(.inline) > x-contextmenu {--x-menu-indent: var(--x-menuitem-indent);position:unset; width:100%; margin:0; margin-bottom: -.15em;}

        /* collapsible */
        :host(.collapsible) x-anchor::part(a) {padding-left:.3em; padding-right:.3em; box-sizing:border-box;}
        :host(.collapsible) x-anchor .label {overflow:hidden; padding:0}
        :host(.collapsible) x-icon.has-childs {display:none;}
        :host(.collapsible) x-button::part(button) {overflow:hidden;}

        /* Icon backgrounds and selection apply to both anchors and command buttons. */
        :host x-anchor .icon {background:var(--x-menuitem-icon-background, transparent);}
        :host x-button.selected::part(button) {background:var(--x-menuitem-background-selected);}
        /* Each entry owns its identity, including entries nested under the active Profile. */
        :host(.profile-icon) {
            --x-profile-background: initial;
            --x-profile-foreground: initial;
            --x-menuitem-icon-background: initial;
        }
        :host(.profile-icon) x-anchor .icon,  :host(.profile-icon) x-button::part(icon) {
            display:flex;
            margin-left:0em;
            margin-right:0em;
            width:1.4em;
            min-width:1.4em;
            font-size:1em;
            height:1.4em;
            border-radius: 50%;
            justify-content: center;
            padding:0;
            padding-bottom:.15em;
            box-sizing: border-box;
            align-items: center;
            transform: translateY(0em);
            __outline:.1em var(--x-menuitem-icon-background, var(--x-profile-background, var(--x-profile-default-background))) solid;
            color:var(--x-profile-foreground, light-dark(#fff, #000))!important;
            background:var(--x-menuitem-icon-background, var(--x-profile-background, var(--x-profile-default-background)))!important;
        }
        @supports (color: contrast-color(white)) {
            :host(.profile-icon) x-button::part(icon), :host(.profile-icon) x-anchor .icon {
                color:var(--x-profile-foreground, contrast-color(var(--x-menuitem-icon-background, var(--x-profile-default-background))))!important;
            }
        }
        :host(.profile-icon) x-anchor .icon {
            margin-left:.3em;
            margin-right:.4em;
        }

        /* top right */
        :host(.top.right) x-contextmenu {bottom:0!important;}
        :host(.top.right) x-contextmenu::part(container) {transform:translateY(-100%); margin-left:.05em;}

        /* under */
        :host(.under) x-contextmenu {left:0; top:100%; }
        
    `,
    state: {
        command:"",
        href:"",
        expanded: false,
        childsInline: false,
        childsDown: false,
        childsLeft: false,
    },
    template: `
        <hr x-if="state.label=='-' && !state.command" />
        <div x-elseif="state.open == 'embed' && state.outlet == 'self'">
            <x-page x-attr:src="state.href" layout="embed" x-attr:loading="state.loading"></x-page>
        </div>
        <x-button x-elseif="state.command" class="menuitem" x-attr:message="state.description" x-class:selected="state.selected" x-attr:suffix="state.suffix" x-attr:command="state.command" x-attr:label="state.label" x-attr:icon="state.icon" x-attr:disabled="state.disabled" x-attr:badge="state.badge" x-attr:badge-class="state.badgeClass" x-attr:tooltip="state.tooltip" x-attr:shortcut="state.shortcut">
        </x-button>
        <x-anchor x-else class="menuitem anchor" x-class:down="state.childsDown" x-attr:href="state.href" x-attr:target="state.target" x-attr:disabled="state.disabled" x-attr:expanded="state.expanded" x-class:selected="state.selected" x-attr:tooltip="state.tooltip || state.shortcut" x-attr:open="state.open" x-attr:scope="state.scope" x-attr:outlet="state.outlet">
            <x-icon x-if="state.checked" icon="x-check"></x-icon>
            <x-icon x-if="!state.checked && state.icon" class="icon" x-attr:icon="state.icon"></x-icon>
            <x-badge x-if="state.badge" x-attr:value="state.badge" x-attr:class="state.badgeClass"></x-badge>
            <span x-if="state.label" class="label">
                <span class="text">
                    {{ state.label + ' ' + state.command}}
                    <kbd x-if="state.shortcut" aria-hidden="true" x-text="state.shortcut"></kbd>
                </span>
                <span x-if="state.description" class="description">{{ state.description }}</span>
             </span>
            <span   x-if="state.suffix" class="suffix">{{ state.suffix }}</span>            
            <x-icon x-if="state.hasChilds" class="has-childs" x-attr:icon="(state.childsDown ? 'x-keyboard-arrow-down' : 'x-keyboard-arrow-right')" x-on:click="expandTrigger"></x-icon>           
        </x-anchor>
        
        <x-contextmenu x-if="state.hasChilds" x-show="state.expanded" submenu x-class:down="state.childsDown" x-class:left="state.childsLeft" x-class:inline="state.childsInline">
            <slot x-on:slotchange="refresh"></slot>
        </x-contextmenu>
        
    `,
    controller({ state, host, postRender }) {
        return {
            mount() {
                // Bind interaction listeners once for the mounted Component.
                this._mouseEnter = event => this.mouseEnter(event);
                this._mouseLeave = event => this.mouseLeave(event);
                this._click = event => this.click(event);
                this._keydown = event => this.keydown(event);
                this._commandActivated = event => this.commandActivated(event);
                this._documentPointerDown = event => this.documentPointerDown(event);
                this._siblingExpanded = event => this.siblingExpanded(event);
                host.addEventListener("mouseenter", this._mouseEnter);
                host.addEventListener("mouseleave", this._mouseLeave);
                host.addEventListener("click", this._click, true);
                host.addEventListener("keydown", this._keydown);
                host.addEventListener("command", this._commandActivated);
                this.refresh();
            },

            unmount() {
                // Remove host and document listeners retained by this Component.
                host.removeEventListener("mouseenter", this._mouseEnter);
                host.removeEventListener("mouseleave", this._mouseLeave);
                host.removeEventListener("click", this._click, true);
                host.removeEventListener("keydown", this._keydown);
                host.removeEventListener("command", this._commandActivated);
                this.collapse();
            },

            activate() {
                // Let the native control handle commands, links, and their existing click listeners.
                if (state.disabled || state.label === "-" || (state.open === "embed" && state.outlet === "self")) return false;
                if (state.command || state.href) {
                    const component = host.shadowRoot.querySelector(state.command ? "x-button" : "x-anchor");
                    const target = component?.shadowRoot?.querySelector(state.command ? "button" : "a");
                    if (!target) return false;
                    target.click();
                    return true;
                }

                // Open any containing submenus, then toggle the requested presenter and its embedded Page.
                if (!state.hasChilds) return false;
                const parents = [];
                for (let item = host.parentElement?.closest("x-menuitem"); item; item = item.parentElement?.closest("x-menuitem")) {
                    parents.unshift(item);
                }
                if (parents.some(item => item.disabled) || (parents[0] ?? host).checkVisibility?.({visibilityProperty: true}) === false) return false;
                for (const item of parents) item.expand();
                this.focus();
                this.toggle();
                return true;
            },

            expansionMode() {
                // Resolve automatic behavior without coupling explicit modes to presentation.
                if (state.expandOn !== "auto") return state.expandOn;
                const horizontal = host.parentNode?.parentNode?.host?.classList.contains("horizontal");
                return host.classList.contains("inline") || horizontal ? "click" : "hover";
            },

            mouseEnter() {
                // Expand hover-driven items while the pointer is within the item or its submenu.
                if (this.expansionMode() === "hover") this.expand();
            },

            mouseLeave() {
                // Collapse hover-driven items after the pointer leaves the complete item subtree.
                if (this.expansionMode() === "hover") this.collapse();
            },

            click(event) {
                // Ignore embedded Page interactions except navigation link activations.
                const path = event.composedPath();
                const descendants = path.slice(0, path.indexOf(host));
                const pageIndex = descendants.findIndex(element => element.localName === "x-page");

                if (pageIndex !== -1) {
                    const anchor = descendants.slice(0, pageIndex).find(element => element.localName === "x-anchor");

                    if (anchor?.href && !anchor.disabled && !event.defaultPrevented &&
                        !descendants.some(element => element.classList?.contains("has-childs"))) {
                        if (state.expanded && !host.classList.contains("inline")) this.collapse();
                    }
                    return;
                }

                // Let nested items activate independently and dismiss this dropdown after activation.
                const item = path.find(element => element.localName === "x-menuitem");
                if (item !== host) {
                    if (state.expanded && !host.classList.contains("inline")) this.collapse();
                    return;
                }

                // Let the dedicated indicator handler own indicator activation.
                if (path.some(element => element.classList?.contains("has-childs"))) return;
                if (state.disabled) {
                    event.preventDefault();
                    event.stopPropagation();
                    return;
                }

                // Focus the trigger and toggle click or touch-driven items without swallowing activation.
                host.shadowRoot.querySelector("x-anchor")?.focus();
                const touch = event.pointerType && event.pointerType !== "mouse" || event.sourceCapabilities?.firesTouchEvents;
                const togglesItem = this.expansionMode() === "click" || touch;
                if (!togglesItem || !state.hasChilds) return;
                this.toggle();
                if (!state.href && !state.command) {
                    event.preventDefault();
                    event.stopPropagation();
                }
            },

            expandTrigger({event}) {
                // Use the submenu indicator without consuming an item's destination activation.
                if (!state.hasChilds || state.disabled) return;
                event.preventDefault();
                event.stopPropagation();
                this.toggle();
            },

            keydown(event) {
                // Dismiss the nearest expanded dropdown with Escape.
                if (event.key !== "Escape" || !state.expanded || host.classList.contains("inline")) return;
                event.preventDefault();
                event.stopPropagation();
                this.collapse();
                this.focus();
            },

            commandActivated(event) {
                // Dismiss a dropdown after a command inside it is activated.
                const path = event.composedPath();
                if (path.slice(0, path.indexOf(host)).some(element => element.localName === "x-page")) return;

                // Dismiss the dropdown after menu command activation.
                if (state.expanded && !host.classList.contains("inline") && event.target !== host) this.collapse();
            },

            documentPointerDown(event) {
                // Dismiss a dropdown when pointer activation starts outside its subtree.
                if (!event.composedPath().includes(host)) this.collapse();
            },

            siblingExpanded(event) {
                // Keep only one dropdown expanded for sibling items in the same menu.
                const item = event.detail?.item;
                if (item && item !== host && item.parentNode === host.parentNode) this.collapse();
            },

            expand() {
                // Expand only enabled items that currently contain child menu items.
                this.refresh();
                if (!state.hasChilds || state.disabled || state.expanded) return;
                state.expanded = true;
                // Request focus once the submenu is visible.
                this._focusRequest = new AbortController();
                postRender("focusEmbeddedPage", this._focusRequest);
                if (!host.classList.contains("inline")) {
                    document.addEventListener("pointerdown", this._documentPointerDown, true);
                    document.addEventListener("x-menuitem-expand", this._siblingExpanded, true);
                    host.dispatchEvent(new CustomEvent("x-menuitem-expand", {detail: {item: host}, bubbles: true, composed: true}));
                }
            },

            collapse() {
                // Collapse centrally and release dropdown dismissal listeners.
                state.expanded = false;
                this._focusRequest?.abort();
                this._focusRequest = null;
                document.removeEventListener("pointerdown", this._documentPointerDown, true);
                document.removeEventListener("x-menuitem-expand", this._siblingExpanded, true);
            },

            async focusEmbeddedPage(request) {
                // Visit this submenu's Pages in DOM order, including items that host their own Page.
                const {signal} = request;
                try {
                    if (signal.aborted || !state.expanded || !host.isConnected) return;
                    for (const element of host.querySelectorAll("x-menuitem, x-page")) {
                        if (signal.aborted) break;
                        if (element.parentElement?.closest("x-menuitem, x-page") !== host) continue;
                        const page = element.localName === "x-page" ? element : element.shadowRoot?.querySelector("x-page");
                        if (page?.layout && page.layout !== "embed") continue;
                        if (page?.requestFocus && await page.requestFocus(signal)) break;
                    }
                } catch (error) {
                    console.error("x-menuitem: embedded Page focus failed.", error);
                } finally {
                    if (this._focusRequest === request) this._focusRequest = null;
                }
            },

            toggle() {
                // Toggle through the shared expansion and collapse paths.
                if (state.expanded) this.collapse();
                else this.expand();
            },

            refresh(args) {
                //refresh
                state.hasChilds = host.firstElementChild != null;
                if (state.hasChilds) {
                    let rect = host.getBoundingClientRect();
                    // childsInline
                    state.childsInline = host.classList.contains("inline");
                    // childsDown
                    const horizontal = host.parentNode?.parentNode?.host?.classList.contains("horizontal");
                    if (horizontal) {
                        state.childsDown = horizontal;
                    }
                    // childsLeft
                    let right = rect.left + rect.width * 2.5;
                    state.childsLeft = right > window.innerWidth;
                }
            },

            focus() {
                const button = host.shadowRoot.querySelector("x-button");
                const anchor = host.shadowRoot.querySelector("x-anchor");
                if (button) {
                    button.focus();
                } else if (anchor) {
                    anchor.focus();
                }
            }
        };
    }
};
