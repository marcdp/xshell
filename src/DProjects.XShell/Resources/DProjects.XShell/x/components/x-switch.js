// component
export default {
    contract: {
        description: "Toggles a boolean value using a compact switch.",
        tags: ["forms", "inputs"],
        properties: {
            value:    {type:"boolean", default:false, attribute:true, state:true, description:"Whether the switch is on."},
            label:    {type:"string", default:"", attribute:true, state:true, description:"Accessible name of the switch."},
            disabled: {type:"boolean", default:false, attribute:true, state:true, description:"Disables interaction."},
            readonly: {type:"boolean", default:false, attribute:true, state:true, description:"Displays the value without allowing changes."}
        },
        methods: {
            focus: {description:"Focuses the switch when it is editable."}
        },
        events: {
            change: {
                description: "Raised when the user toggles the switch.",
                detail: {oldValue:{type:"boolean"}, newValue:{type:"boolean"}}
            }
        },
        examples: [
            {
                name: "standalone",
                description: "Bind a switch to a boolean value.",
                state: {enabled:false},
                template: `<x-switch label="Enabled" x-model="state.enabled"></x-switch>`
            },
            {
                name: "list-item",
                description: "Place a switch at the right edge of a list item.",
                state: {notifications:true},
                template: `
                    <x-listview view="list">
                        <x-listview-body>
                            <x-listview-item label="Notifications">
                                <x-switch slot="right" label="Enable notifications" x-model="state.notifications"></x-switch>
                            </x-listview-item>
                        </x-listview-body>
                    </x-listview>`
            }
        ]
    },

    style: `
        :host {display:inline-flex; vertical-align:middle;}
        input {
            appearance:none; position:relative; flex:none; width:2.25em; height:1.25em;
            box-sizing:border-box; margin:0; padding:0; border:0; border-radius:1em; font:inherit;
            background:var(--x-color-text-gray); transition:background-color var(--x-transition-duration); cursor:pointer;
        }
        input::before {
            content:""; position:absolute; top:.125em; left:.125em; width:1em; height:1em;
            border-radius:50%; background:var(--x-color-text-inverse); transition:transform var(--x-transition-duration);
        }
        input:checked {background:var(--x-color-primary);}
        input:checked::before {transform:translateX(1em);}
        input:enabled:hover {box-shadow:0 0 0 2px color-mix(in srgb, var(--x-color-primary) 30%, transparent);}
        input:focus-visible {outline:2px solid var(--x-color-primary); outline-offset:2px;}
        input:disabled {opacity:.5; cursor:default;}
        input[readonly] {pointer-events:none;}
        @media (prefers-reduced-motion: reduce) {
            input, input::before {transition:none;}
        }
    `,

    template: `
        <input type="checkbox" role="switch" x-attr:aria-label="state.label || 'Switch'"
            x-prop:checked="state.value" x-attr:disabled="state.disabled" x-attr:readonly="state.readonly"
            x-on:change.stop="change" 
            x-on:click="stopRowInteraction"
            x-on:dblclick="stopRowInteraction"
            x-on:focusin="stopRowInteraction" 
            x-on:keydown.enter="stopRowInteraction" />
    `,

    controller({state, host}) {
        return {
            focus() {
                // Forward focus to the native checkbox.
                host.shadowRoot.querySelector("input")?.focus();
            },

            change({event}) {
                // Publish a single boolean change for the native activation.
                if (state.disabled || state.readonly) return;
                const oldValue = Boolean(state.value);
                const newValue = event.currentTarget.checked;
                if (oldValue === newValue) return;
                state.value = newValue;
                host.dispatchEvent(new CustomEvent("change", {detail:{oldValue, newValue}, bubbles:true, composed:false}));
            },

            stopRowInteraction({event}) {
                // Keep switch interactions from selecting or activating a containing list item.
                event.stopPropagation();
            }
        };
    }
};
