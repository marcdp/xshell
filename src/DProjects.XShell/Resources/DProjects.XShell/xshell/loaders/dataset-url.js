import {applyDatasetOptions, parseDatasetResource, validateDataset} from "../utils/dataset.js";

// class
export default class LoaderDatasetUrl {

    // methods
    async load(url, context) {
        const {options} = parseDatasetResource(context.resource);
        // fetch the dataset from the given URL
        const response = await fetch(url);
        if (!response.ok) {
            throw new Error(
                `Failed to load dataset '${url}': HTTP ${response.status} ${response.statusText}`
            );
        }
        const dataset = await response.json();
        // Validate the fetched DataSet before processing logical parameters locally.
        await validateDataset(dataset, url, context.services.loader);
        return applyDatasetOptions(dataset, options);
    }
}
