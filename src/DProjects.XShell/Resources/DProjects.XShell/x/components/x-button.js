
// component
export default {
    contract: {
        description: "Renders a button or navigation link and can emit a command.",
        tags: ["interaction", "commands", "navigation"],
        events: {
            command: {
                description: "Raised when a configured button command is invoked.",
                detail: {
                    command: {type:"string"},
                    data: {type:"object"}
                }
            }
        },
        properties: {
            icon:      {type:"string", default:"", attribute:true, state:true, description:""},
            label:     {type:"string", default:"", attribute:true, state:true, description:""},
            message:   {type:"string", default:"", attribute:true, state:true, description:""},
            badge:     {type:"string", default:"", attribute:true, state:true, description:""},
            badgeClass: {type:"string", default:"plain", attribute:true, state:true, description:""},
            suffix:    {type:"string", default:"", attribute:true, state:true, description:"Optional text following the button label."},
            command:   {type:"string", default:"", attribute:true, state:true, description:""},
            disabled:  {type:"boolean", default:false, attribute:true, state:true, description:"Disables activation of the button."},
            shortcut:  {type:"any", default:"", attribute:true, state:true, description:"Page keyboard shortcut. Use a string or bind an array of alternatives. The first combination is displayed.", schema:{oneOf:[{type:"string"}, {type:"array", minItems:1, items:{type:"string"}}]}},
            href:      {type:"string", default:"", attribute:true, state:true, description:""},
            autofocus: {type:"boolean", default:false, attribute:true, state:true, description:""},
            tooltip:    {type:"string", default:"", attribute:true, state:true, description:""}
        },
        methods: {
            focus:{
                description: "Sets focus on the button."
            }
        },
        slots: {
            "": {
                description: "Default slot for the button content."
            }
        },
        examples: [
            {
                name: "basic",
                description: "Display a labeled button.",
                template: `<x-button label="Continue"></x-button>`
            },
            {
                name: "with-icon",
                description: "Give the save action a recognizable icon.",
                template: `<x-button label="Save" icon="x-save"></x-button>`
            },
            {
                name: "with-badge",
                description: "Show how many items are waiting.",
                template: `<x-button label="Inbox" badge="3"></x-button>`
            },
            {
                name: "command",
                description: "Read a bubbling UI command and its dataset. The listener runs when the button is clicked.",
                language: "javascript",
                template: `<x-button id="refresh" label="Refresh" command="refresh" data-scope="summary"></x-button>`,
                code: `
                    document.querySelector("#refresh").addEventListener("command", ({ detail }) => {
                        console.log(detail.command, detail.data.scope);
                    });
                `
            }
        ]
    },
    style: `
        :host {position:relative; display:inline-flex;}
        :host > div {display:flex; flex:1; overflow:hidden;}
        :host .button {
            border: var(--x-button-border); 
            padding: var(--x-button-padding); 
            line-height: var(--x-button-line-height);
            border-radius: var(--x-button-border-radius);
            user-select: none; 
            display:inline-flex; 
            position:relative; 
            align-items:baseline; 
            box-sizing: border-box;
            flex:1;
            cursor:pointer; 
            justify-content: var(--x-button-justify-content);
            text-decoration:none;            
            color:var(--x-button-color, var(--x-color-primary));
            font-family: var(--x-font-family); 
            font-size: var(--x-font-size);
            background: var(--x-button-background);
        }
        :host .button:hover {border-color:var(--x-color-text); color:var(--x-color-text); background:var(--x-button-background-hover); cursor:pointer; }
        :host .button:active {background:var(--x-button-background-active);}
        :host .button > x-icon.icon {transform:translateY(-.1em); }
        :host .button > x-icon.icon[icon] + div {padding-left:.4em;}
        :host .button > x-icon.down {transform:translateY(-.1em); padding-left:.15em; margin-right:-.25em; }
        :host .button[expanded] > x-icon.down {transform:translateY(.1em) rotate(-180deg) ; }
        :host .button > div {display:flex; flex-direction:column; align-items:flex-start;}
        :host .button > div span.label {white-space:nowrap; font-weight: 700;}
        :host .button > div span.message {font-size:var(--x-font-size-small);}
        :host .button[has-more] { border-radius:var(--x-button-border-radius) 0 0 var(--x-button-border-radius); border-right:none;}
        :host .button[expanded] {background:var(--x-button-background-hover)!important;}
        :host .button x-badge {position:absolute; right:-.25em; bottom:-.25em;}
        :host .button > .suffix {margin-inline-start:.6em; color:var(--x-color-text-gray);}
        
        :host([disabled])  {pointer-events:none;}
        :host([disabled]) .button {none; border-color:var(--x-color-xx-gray); color:var(--x-color-xx-gray);}

        :host div.more {width:1.75em; border:var(--x-button-border); border-radius:0 var(--x-button-border-radius) var(--x-button-border-radius) 0; display:flex; align-items:center; color:var(--x-button-color, var(--x-color-primary)); justify-content:center;}
        :host div.more x-icon {margin-right:.1em; }
        :host div.more:hover {border-color:var(--x-color-text); color:var(--x-color-text); background:var(--x-button-background-hover); cursor:pointer; }
        :host div.more:active {background: var(--x-button-background-active);}
        :host div.more[expanded] {background:var(--x-button-background-hover)!important;}
        :host div.more[expanded] x-icon {transform:  rotate(-180deg) ; }

        :host(.submit) .button {background:var(--x-color-secondary); border-color:var(--x-color-secondary); color:light-dark(var(--x-color-text), var(--x-color-text-white)); }
        :host(.submit) .button x-icon {}
        :host(.submit) .button:hover {background:var(--x-color-secondary-dark); border-color:var(--x-color-secondary-dark);}
        :host(.submit) .button:active {background:var(--x-color-secondary-x-dark); border-color:var(--x-color-secondary-x-dark);}
        :host(.submit[disabled]) .button {background:var(--x-color-xxxxx-gray); border-color:var(--x-color-xxxxx-gray); color:var(--x-color-x-gray);}
        :host(.submit) div.more {background:var(--x-color-secondary); border-color:var(--x-color-secondary); color:var(--x-color-text); margin-left:.1em;}
        :host(.submit) div.more:hover {background:var(--x-color-secondary-dark); border-color:var(--x-color-secondary-dark);}
        :host(.submit) div.more:active {background:var(--x-color-secondary-x-dark);  border-color:var(--x-color-secondary-x-dark);}
        :host(.submit) div.more[expanded] {background:var(--x-color-secondary-dark)!important; border-color:var(--x-color-secondary-dark)!important;}

        :host(.cancel) .button {background:none; border-color:transparent; color:var(--x-button-color, var(--x-color-primary)); }
        :host(.cancel) .button:hover {color:var(--x-color-text); background:var(--x-button-background-hover); cursor:pointer; }
        :host(.cancel) .button:active {background:var(--x-button-background-active);}
        :host(.cancel[disabled]) .button {color:var(--x-color-xxx-gray)}
        :host(.cancel[disabled]) x-icon {color:var(--x-color-xxx-gray)}

        :host(.anchor) {display:inline;}
        :host(.anchor) > div {display:inline;}
        :host(.anchor) .button {padding:unset; border:none; color:var(--x-color-text);}
        :host(.anchor) .button > div span.label {font-weight: normal; }
        :host(.anchor) .button:hover {background: none; color:var(--x-color-primary); }
        :host(.anchor) .button:active {background: none; color:var(--x-color-primary-dark)}
        :host(.anchor) div.more {border:none;}
        :host(.anchor.big) .button {padding:.25em .25em;}
        :host(.anchor.big) .button x-icon {font-size:1.1em;}
        :host(.anchor[disabled]) .button {color:var(--x-color-xxx-gray)}
        :host(.anchor[disabled]) x-icon {color:var(--x-color-xxx-gray)}

        :host(.menuitem) {}
        :host(.menuitem) .button {display:flex; padding-left:.7em; padding-right:.6em; text-decoration:none; min-height:2.1em; outline:none; border:none; background:var(--x-button-background); border-radius:var(--x-menuitem-border-radius); align-items:baseline;}
        :host(.menuitem) .button > div {flex:1;}
        :host(.menuitem) .button > x-icon {font-weight:normal; color:var(--x-color-text); margin-right:.1em;}
        :host(.menuitem) .button > div span.label {font-weight: normal; color:var(--x-color-text);}
        :host(.menuitem) .button > div span.message {font-weight: normal; color:var(--x-color-text-gray);}
        :host .button > kbd {display:var(--x-menuitem-shortcut-display, inline); margin-inline-start:auto; padding-inline-start:.5em; color:var(--x-color-text-gray); font:inherit; font-size:var(--x-font-size-small); white-space:nowrap; overflow:hidden;}
        :host(.menuitem) .button:hover {background:var(--x-color-background-xx-gray); }
        :host(.menuitem) .button:active {background:var(--x-color-background-xx-gray); }
        :host(.menuitem) .button:focus {outline:none; background:var(--x-color-background-x-gray);}
        :host(.menuitem[disabled]) .button {color:var(--x-color-xxx-gray)}
        :host(.menuitem[disabled]) x-icon {color:var(--x-color-xxx-gray)}
        :host(.menuitem.pressed) .button {background:var(--x-color-background-x-gray);}
        
        :host(.round) .button {padding-left:0; padding-right:0; width:100%; width:2.4em; justify-content: center;}

        :host(.light) .button {background:var(--x-button-background); border:var(--x-button-border-light); color:var(--x-color-text); }
        :host(.light) .button > div span.label {font-weight:500;}
        :host(.light) .button:hover {background:var(--x-button-background-hover-light); border-color:var(--x-color-background-x-gray); }
        :host(.light) .button:active {background:var(--x-button-background-active-light); border-color:var(--x-color-background-xx-gray); }
        :host(.light[disabled]) .button {opacity:.5;}
        
        :host(.small) {vertical-align: bottom;}
        :host(.small) .button {font-size:65%; border: none; ___aspect-ratio:1 / 1;}
        :host(.small) .button x-icon.icon {transform: none;}
        
        :host(.plain) .button {border-radius: var(--x-datafield-border-radius); border:var(--x-datafield-border); padding:0 0 0 0; line-height:unset; width:100%; width:2em; color:var(--x-color-gray);align-items:center;justify-content: center; min-height:2.2em}
        :host(.plain) .button > div span.label {font-weight: normal; color:var(--x-color-gray);}
        :host(.plain) .button:focus {outline:none!important; border-color:var(--x-datafield-border-focus)!important}
        :host(.plain.selected) .button {background:var(--x-color-background-x-gray);}        
        :host(.plain[disabled]) .button {color:var(--x-color-xxx-gray); border-color:var(--x-color-xxx-gray); pointer-events:none;}
        :host(.plain.more) .button {border-radius:0 var(--x-datafield-border-radius) var(--x-datafield-border-radius) 0;}

        :host(.icon-big) .button {padding:.25em .5em;}
        :host(.icon-big) .button x-icon {font-size:1.1em;}
        
        
        ::slotted(x-contextmenu) {left:0;  top:calc(100% + .1em); }
       
    `,
    template: ` 
        <div>
            <button part="button" class="button" tabindex="1" x-attr:disabled="state.disabled" x-attr:expanded="(state.expanded && !state.command ? true : false)" x-on:click="command" x-attr:has-more="(state.childs && state.command ? true : false)" x-on:keydown.enter="command" x-attr:title="state.tooltip || state.shortcutHint" x-attr:aria-keyshortcuts="state.shortcutKeys">
                <x-icon part="icon" class="icon" x-if="state.icon" x-attr:icon="state.icon"></x-icon>
                <div x-if="state.label" part="label">
                    <span class="label"   x-if="state.label" x-text="state.label"></span>
                    <span class="message" x-if="state.message" x-text="state.message"></span>
                </div>
                <span x-if="state.suffix" class="suffix">{{ state.suffix }}</span>
                <kbd x-if="state.shortcutHint" aria-hidden="true" x-text="state.shortcutHint"></kbd>
                <x-icon class="down" x-if="state.childs && !state.command" icon="x-arrow-down-fill"></x-icon>
                <x-badge x-if="state.badge" x-attr:value="state.badge" x-attr:class="state.badgeClass"></x-badge>
            </button>
            <div class="more" tabindex="2" x-if="state.childs && state.command" x-on:click="expand" x-attr:expanded="state.expanded" x-on:keydown.enter="toggle">
                <x-icon class="independent" icon="x-arrow-down-fill"></x-icon>
            </div>
        </div>
        <div x-class:right="state.forceRight" x-if="state.childs" x-show="state.expanded" x-attr:expanded="state.expanded">
            <slot x-on:slotchange="refresh"></slot>
        </div>
    `,
    state: {
        breadcrumb: false,
        childs: false,
        expanded: false,
        forceRight: "",
        shortcutHint: "",
        shortcutKeys: null
    },
    controller({ state, events, services, getPage, host, timer }) {
        let mounted = false;
        let registration = null;
        return {
            load(args) {
                // load
                events.on(state, "change:href", "refresh");
                events.on(state, "change:shortcut", "refreshShortcut");
                this.refresh();
            },

            mount(args) {
                // Register shortcuts even if application keyboard handling has yet to initialize.
                mounted = true;
                this.refreshShortcut();
                if (state.autofocus) {
                    timer.setTimeout(() => {
                        this.focus();
                    }, 25);
                }
            },

            unmount() {
                // Release the Page binding and any open dropdown's document listener.
                mounted = false;
                registration?.dispose();
                registration = null;
                if (state.expanded) this.collapse();
            },

            refreshShortcut() {
                // Keep the visual hint and tooltip scalar for multiple alternatives.
                const shortcut = state.shortcut;
                const alternatives = Array.isArray(shortcut) ? shortcut : [shortcut];
                state.shortcutHint = typeof alternatives[0] === "string" ? alternatives[0] : "";
                registration?.dispose();
                registration = null;
                state.shortcutKeys = null;

                // Menu renderers own activation for their internal buttons.
                const presenter = host.getRootNode().host?.localName;
                if (!mounted || !shortcut || !alternatives.length || presenter === "x-menuitem" || presenter === "x-page-menu" || !services.has("shortcuts")) return;
                registration = services.resolve("shortcuts").register({shortcut, host, getPage, activate: () => this.activateShortcut()});
                state.shortcutKeys = registration.keys.map(key => key.replace(/^Ctrl\+/, "Control+")).join(" ") || null;
            },

            activateShortcut() {
                // Use the native click path for commands, dropdowns, and declarative click listeners.
                const button = host.shadowRoot.querySelector("button");
                if (!button || state.disabled || button.disabled) return false;
                button.click();
                return true;
            },

            command(args) {
                // command
                if (state.disabled) return;
                let handled = false;
                if (state.command) {
                    host.dispatchEvent(new CustomEvent("command", {detail: {command: state.command, data: host.dataset}, bubbles: true, composed: true}));
                    handled = true;
                } else if (state.childs) {
                    if (state.expanded) {
                        this.collapse();
                    } else {
                        this.expand();
                    }
                    handled = true;
                }
                //cancel propagation
                if (handled) {
                    let event = args.event;
                    if (event) {
                        event.preventDefault();
                        event.stopPropagation();
                    }
                }
            },

            expand(args) {
                // expand
                state.expanded = true;
                // bind event
                if (!this.onDocumentClick) {
                    this.onDocumentClick = () => { this.collapse(); };
                }
                document.addEventListener("click", this.onDocumentClick, true);
            },

            collapse(args) {
                // collapse
                state.expanded = false;
                // unbind event
                document.removeEventListener("click", this.onDocumentClick, true);
                delete this.onDocumentClick;
            },

            toggle(args) {
                //toggle
                if (state.expanded) {
                    this.collapse();
                } else {
                    this.expand();
                }
            },

            refresh(args) {
                // refresh
                state.childs = (host.firstElementChild != null);
                // childsClass
                if (state.childs) {
                    let rect = host.getBoundingClientRect();
                    if (window.innerWidth - rect.right < 100) {
                        state.forceRight = true;
                    }
                }
            },

            focus(){
                const button = host.shadowRoot.querySelector("button");
                if (button) {
                    button.focus();
                }
            }

        }
    }
};

