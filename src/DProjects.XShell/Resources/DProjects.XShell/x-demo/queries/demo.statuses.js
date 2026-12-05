import createStatusDataset from "../data/status-dataset.js";

export default {
    contract: {
        label: "Status DataSet",
        description: "Applies DataSet options to a two-table status DataSet.",
        tags: ["demo", "datasets"],
        query: {
            parameters: [{name: "datasetOptions", type: "object", default: {}}],
            returns: {type: "object"}
        }
    },

    async controller({config, resolver}) {
        // Import the shared utility from the active XShell generation.
        const resource = resolver.resolve(`esm:${config.xshell.assets.path}/utils/dataset.js`);
        const {applyDatasetOptions} = await import(resource.url);
        return {
            query(datasetOptions = {}) {
                // Validate and apply the normalized options through the shared pipeline.
                return applyDatasetOptions(createStatusDataset(), datasetOptions);
            }
        };
    }
};
