// component
export default {
    contract: {
        description: "Displays an empty-state message when no content is available.",
        tags: ["feedback", "empty-state"],
        events: {},
        properties: {
            icon:    {type:"string", default:"", attribute:true, state:true, description:"The icon displayed for the empty state."},
            label:   {type:"string", default:"", attribute:true, state:true, description:"The primary empty-state label."},
            message: {type:"string", default:"", attribute:true, state:true, description:"Additional information about the empty state."}
        },
        methods: {},
        slots: {
            "": {
                description: "Optional additional empty-state content."
            },
            "actions": {
                description: "Optional actions displayed below the empty-state message."
            }
        },
        examples: [
            {
                name: "basic",
                description: "Explain an empty collection and offer a way to navigate elsewhere.",
                template: `
                    <x-empty icon="x-folder" label="No projects" message="Projects you follow appear here.">
                        <x-anchor slot="actions" href="page:x:/pages/global.js">Browse global</x-anchor>
                    </x-empty>
                `
            }
        ]
    },
    style: `
        :host {
            display:block;
            text-align:center;
            padding:var(--x-empty-padding, 2em);
            color:var(--x-empty-color);
        }

        .container {
            display:flex;
            flex-direction:column;
            align-items:center;
            justify-content:center;
        }

        x-icon {
            font-size:var(--x-empty-icon-size);
            color:var(--x-empty-icon-color);
            margin-top:.5em;
            margin-bottom:.5em;
        }

        .label {
            font-size:var(--x-empty-label-size, var(--x-font-size-subtitle));
            font-weight:600;
            color:var(--x-empty-label-color);
        }

        .message {
            margin-top:.35em;
            max-width:32em;
        }

        .content {
            margin-top:.75em;
        }

        .actions {
            margin-top:1em;
        }

        .content:empty,
        .actions:empty {
            display:none;
        }

        /* plain */
        :host(.plain) {padding:.175em .175em; }
        :host(.plain) .container {flex-direction:row;flex-wrap:wrap;gap:.5em;}
        :host(.plain) x-icon {font-size:var(--x-empty-label-size-plain); margin:0;}
        :host(.plain) .label {font-size:inherit;font-weight:400;color:inherit; color:var(--x-empty-label-color-plain); font-size:var(--x-empty-label-size-plain);}
        :host(.plain) .message {display:none;}
        :host(.plain) .content,
        :host(.plain) .actions {display:contents;}
    `,

    template: `
        <div class="container">
            <x-icon x-if="state.icon" x-attr:icon="state.icon"></x-icon>
            <div class="label" x-if="state.label" x-text="state.label"></div>
            <div class="message" x-if="state.message" x-text="state.message"></div>
            
            <div class="content">
                <slot></slot>
            </div>

            <div class="actions">
                <slot name="actions"></slot>
            </div>
        </div>
    `
};
