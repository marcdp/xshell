// component
export default {
    contract: {
        description: "Edits an array of strings using removable chips.",
        tags: ["forms", "inputs", "editing"],
        events: {
            change: {
                description: "Raised when the collection of values changes.",
                detail: {
                    oldValue: {type:"array"},
                    newValue: {type:"array"}
                }
            }
        },
        properties: {
            value:       {type:"array", default:[], attribute:true, attributeParser:"json", state:true, description:"The array of string values."},
            label:       {type:"string", default:"", attribute:true, state:true, description:"Accessible input label."},
            placeholder: {type:"string", default:"Add value...", attribute:true, state:true, description:"Input placeholder."},
            disabled:    {type:"boolean", default:false, attribute:true, state:true, description:"Disables editing."},
            readonly:    {type:"boolean", default:false, attribute:true, state:true, description:"Prevents modification of values."}
        },
        methods: {
            focus: {
                description: "Focuses the text input."
            }
        },
        examples: [
            {
                name: "keywords",
                description: "Edit an array of keywords.",
                state: {keywords:["JavaScript", "XShell"]},
                template: `<x-tags label="Keywords" placeholder="Add keyword..." x-model="state.keywords"></x-tags>`
            },
            {
                name: "readonly",
                description: "Display a readonly collection of tags.",
                state: {tags:["Active", "Internal"]},
                template: `<x-tags readonly x-prop:value="state.tags"></x-tags>`
            }
        ]
    },

    style: `
        :host {display:block;box-sizing:border-box;background:var(--x-datafield-background);color:var(--x-datafield-color);}
        .container {display:flex;flex-wrap:wrap;align-items:center;min-width:0;overflow-x:auto;}
        input {
            flex:1 1 7em;
            box-sizing: border-box;
            padding:0;
            width:0; min-width:5em; border:none; outline:none; background:transparent; color:inherit; font:inherit; height:unset;
            font-family: var(--x-datafield-font-family);
            font-size: var(--x-datafield-font-size);
            line-height: var(--x-datafield-line-height);
        }
        input::placeholder {color:var(--x-datafield-color-placeholder); font-style:italic;}
        x-chip {--x-chip-line-height:1.05em;}
        :host([disabled]) {opacity:.6;}
    `,

    template: `
        <div class="container">
            <x-chip x-for="(item,index) in state.items"
                x-attr:label="item"
                x-attr:data-index="index"
                x-attr:removable="!state.disabled && !state.readonly"
                x-on:remove.stop="removeTag">
            </x-chip>

            <input x-if="!state.disabled && !state.readonly"
                type="text"
                autocomplete="off"
                spellcheck="false"
                x-attr:placeholder="state.placeholder"
                x-attr:aria-label="state.label || 'Add value'"
                x-on:keydown="keydown"
                x-on:keypress.stop="stopKeypress"
                x-on:input.stop="input"
                x-on:compositionend="input"
                x-on:paste="paste"
                x-on:change.stop="commitDraft"
                x-on:blur="commitDraft"
            />

        </div>
    `,

    state: {
        items: []
    },

    controller({state, events, host}) {
        return {
            load() {
                // Synchronize externally supplied values.
                events.on(state, "change:value", "refresh");
                this.refresh();
            },

            refresh() {
                // Keep the displayed collection synchronized with the public value.
                state.items = Array.isArray(state.value) ? state.value : [];
            },

            focus() {
                // Focus the native text input.
                host.shadowRoot.querySelector("input")?.focus();
            },

            commitDraft() {
                // Commit any text remaining in the input.
                if (state.disabled || state.readonly) return;

                const input = host.shadowRoot.querySelector("input");
                if (!input || !input.value.trim()) return;

                const text = input.value;
                input.value = "";
                this.addValues(text);
            },

            addValues(text) {
                // Split, trim and deduplicate the supplied values.
                if (state.disabled || state.readonly) return;

                const values = text.split(/[,;\r\n]+/).map(value => value.trim()).filter(Boolean);
                const newValue = [...state.items];

                for (const value of values) {
                    if (!newValue.includes(value)) newValue.push(value);
                }

                this.updateValue(newValue);
            },

            removeTag({event}) {
                // Remove the chip associated with the selected index.
                if (state.disabled || state.readonly) return;

                const index = Number(event.currentTarget.dataset.index);
                this.removeAt(index);
                this.focus();
            },

            removeAt(index) {
                // Remove a value without mutating the existing array.
                if (state.disabled || state.readonly) return;
                if (!Number.isInteger(index) || index < 0 || index >= state.items.length) return;

                const newValue = state.items.filter((item, i) => i !== index);
                this.updateValue(newValue);
            },

            updateValue(newValue) {
                // Publish only meaningful changes to the collection.
                const oldValue = [...state.items];

                if (oldValue.length === newValue.length &&
                    oldValue.every((value, index) => value === newValue[index])) return;

                state.value = newValue;

                host.dispatchEvent(new CustomEvent("change", {
                    detail: {oldValue, newValue},
                    bubbles: true,
                    composed: false
                }));
            },

            keydown({event}) {
                // Preserve input method composition and prevent accidental form submission.
                if (event.isComposing || event.keyCode === 229) return;

                if (event.key === "Enter" || event.key === "," || event.key === ";") {
                    event.preventDefault();
                    event.stopPropagation();
                    this.commitDraft();
                } else if (event.key === "Backspace" && !event.target.value && state.items.length) {
                    event.preventDefault();
                    this.removeAt(state.items.length - 1);
                } else if (event.key === "Escape" && event.target.value) {
                    event.preventDefault();
                    event.stopPropagation();
                    event.target.value = "";
                }
            },

            stopKeypress() {
                // Prevent the parent form from submitting while editing tags.
            },

            input({event}) {
                // Commit separators introduced by mobile keyboards or other input methods.
                if (event.isComposing || state.disabled || state.readonly) return;

                const input = event.target;
                if (!/[,;\r\n]/.test(input.value)) return;

                const parts = input.value.split(/[,;\r\n]+/);
                input.value = parts.pop() ?? "";
                this.addValues(parts.join(","));
            },

            paste({event}) {
                // Convert pasted delimited text into multiple chips.
                if (state.disabled || state.readonly) return;

                const text = event.clipboardData?.getData("text/plain") ?? "";
                if (!/[,;\r\n]/.test(text)) return;

                event.preventDefault();

                const input = event.target;
                const start = input.selectionStart ?? input.value.length;
                const end = input.selectionEnd ?? start;
                const value = input.value.slice(0, start) + text + input.value.slice(end);

                input.value = "";
                this.addValues(value);
            }
        };
    }
};