import {formatFileSize} from "../utils/format.js";

// component
export default {
    contract: {
        description: "Formats and displays a byte count.",
        tags: ["files", "formatting"],
        events: {},
        properties: {
            value: {type:"number", default:0, attribute:true, state:true, description:""}
        },
        methods: {},
        examples: [
            {
                name: "basic",
                description: "Format a byte count from the containing definition's state.",
                state: {bytes: 1536},
                template: `<x-file-size x-prop:value="state.bytes"></x-file-size>`
            }
        ]
    },
    template: `
        {{ state.valueFormatted || ''}}
    `,
    state: {
        valueFormatted: null
    },
    controller({ state, events }) {
        return {
            load(params) {
                //load
                events.on(state, "change:value", ({newValue}) => {
                    // Preserve the component's displays for null and undefined.
                    if (newValue === null) state.valueFormatted = "NaN";
                    else if (newValue === undefined) state.valueFormatted = "";
                    else state.valueFormatted = formatFileSize(newValue);
                });
            }
        }
    }
}
