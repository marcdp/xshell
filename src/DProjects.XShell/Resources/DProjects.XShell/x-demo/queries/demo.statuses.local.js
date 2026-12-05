import createStatusDataset from "../data/status-dataset.js";

export default {
    contract: {
        label: "Status DataSet (local processing)",
        description: "Returns the status DataSet for the DataSet loader to process.",
        tags: ["demo", "datasets"],
        query: {
            returns: {type: "object"}
        }
    },

    controller() {
        return {
            query() {
                // Give the DataSet loader the complete fixture.
                return createStatusDataset();
            }
        };
    }
};
