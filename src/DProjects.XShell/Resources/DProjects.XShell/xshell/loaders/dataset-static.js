import {applyDatasetOptions, parseDatasetResource} from "../utils/dataset.js";

// class
export default class LoaderDatasetStatic {

    // methods
    async load(url, context) {
        // static:a=1|b=2|c=3
        const definition = url.substring("static:".length);
        const columns = [
            { name: "key", type: "string" },
            { name: "value", type: "string" }
        ];
        const rows = definition.split("|").map(entry => {
            const index = entry.indexOf("=");
            if (index < 0) {
                throw new Error(`Invalid static dataset entry: '${entry}'`);
            }
            return {
                key: entry.substring(0, index),
                value: entry.substring(index + 1)
            };
        });
        // Process the materialized table using the logical resource's options.
        const {options} = parseDatasetResource(context?.resource);
        return applyDatasetOptions({tables: [{name: "items", columns, rows}]}, options);
    }
}
