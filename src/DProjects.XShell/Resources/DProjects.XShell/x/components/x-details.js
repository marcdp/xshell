// component


// implementation
export default {
    contract: {
        description: "Displays a single expandable disclosure section.",
        tags: ["content", "disclosure"],
        events: {
            toggle: {
                description: "Raised when the open state changes."
            }
        },
        properties: {
            label: {type: "string", default: "", attribute: true, state: true, description: "Text displayed in the disclosure header."},
            description: {type: "string", default: "", attribute: true, state: true, description: "Description displayed below the label."},
            open: {type: "boolean",default: false,attribute: true,state: true,description: "Whether the disclosure content is expanded."},
            disabled: {type: "boolean",default: false,attribute: true,state: true,description: "Whether the disclosure can be toggled by the user."}
        },
        methods: {
            toggle: {description: "Toggles the disclosure state."},
            expand: {description: "Expands the disclosure."},
            collapse: {description: "Collapses the disclosure."}
        },
        slots: {
            "": {description: "Disclosure body content."},
            summary: {description: "Optional custom summary content. Replaces the label when provided."}
        },
        examples: [
            {
                name: "basic",
                template: `
                    <x-details label="Advanced options">
                        <p>Additional content.</p>
                    </x-details>
                `
            },
            {
                name: "custom-summary",
                template: `
                    <x-details>
                        <strong slot="summary">More information</strong>
                        <p>Additional content.</p>
                    </x-details>
                `
            }
        ]
    },

    // style
    style: `
        :host {display: block; margin-bottom:1em;}

        .header {color:var(--x-color-text); _min-height: 2.5em; padding: 0 .75em; padding-left:0;cursor: pointer;user-select: none;}
        :host([disabled]) .header { cursor: default; opacity: .6; }
        .header:hover {cursor:pointer;}
        .header:hover span {}
        .header > .label { flex: 1; display:flex; align-items: baseline; font-weight:500;}
        .chevron {flex: none; transition: transform var(--x-transition-duration); }
        .header > .label + .description { display:block; font-size:var(--x-font-size-small); margin-top:-.15em; margin-bottom:.5em; padding:0; color:var(--x-color-text-xx-gray)}
        .header > .label + .description:empty {display:none; margin-bottom:10em;}
        .header:not([open]) .chevron {transform:rotate(-90deg);}
        .body {display: grid;grid-template-rows: 0fr;transition: grid-template-rows var(--x-transition-duration) ease;}
        .body[open] {grid-template-rows: 1fr;}
        .body > div {overflow: hidden;}
        :host ::slotted(x-datafields:first-child) {padding-top:.5em;}

        /* .datafield */
        
        :host(.datafield) .body .content {
            background:var(--x-datafield-background);
            border-radius: var(--x-datafield-border-radius);
            border: var(--x-datafield-border); 
            padding: var(--x-datafield-padding);
            padding-left: var(--x-datafield-padding-left);
            padding-right: var(--x-datafield-padding-left);
            position:relative;
        }
        :host(.datafield) .header > .label + .description {margin:0;}
        :host(.datafield) .header { margin-bottom:.5em; }

        /* .card */
        :host(.card) {padding-left:1em;border:var(--x-card-border); border-radius:var(--x-card-border-radius); box-shadow:var(--x-card-shadow); position:relative;}
        :host(.card) x-icon { right:.5em; position:absolute;}
        :host(.card) .body .content { padding: .5em 1em 1.5em; }
        :host(.card) ::slotted(p:first-child) {}
 
    `,
    // template
    template: `
        <div class="header" x-attr:open="state.open" x-on:click="toggle">
            <div class="label">
                <slot name="summary">
                    <span class="label" x-text="state.label"></span>                    
                </slot>
                <x-icon class="chevron" icon="x-keyboard-arrow-down"></x-icon>
            </div>            
            <span class="description" x-if="state.description" x-text="state.description"></span>
        </div>
        <div class="body" x-attr:open="state.open">
            <div>
                <div class="content">
                    <slot></slot>
                </div>
            </div>
        </div>
    `,
    // controller
    controller({ state, host }) {
        const setOpen = (value) => {
            if (state.open === value) return;
            state.open = value;
            host.dispatchEvent(new CustomEvent("toggle", {bubbles: true, composed: false, detail: { open: state.open }}));
        };
        return {
            toggle({ event } = {}) {
                if (state.disabled) return;
                setOpen(!state.open);
                if (event) event.preventDefault();
            },

            expand() {
                if (state.disabled) return;
                setOpen(true);
            },

            collapse() {
                if (state.disabled) return;
                setOpen(false);
            }
        };
    }
};
