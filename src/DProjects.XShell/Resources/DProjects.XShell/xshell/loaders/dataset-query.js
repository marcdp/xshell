import {applyDatasetOptions, datasetOptionsParameter, parseDatasetResource, validateDataset} from "../utils/dataset.js";

// class
export default class LoaderDatasetQuery {

    // methods
    async load(url, context) {
        // Inspect the same Loader-cached Query class used by the Queries Service.
        const id = url.slice("query:".length);
        const {loader, queries} = context.services;
        const {options, queryArgs} = parseDatasetResource(context.resource, {query: true});
        const {contract} = await loader.load(url);
        const declarations = new Map((contract?.query?.parameters ?? []).map(parameter => [parameter.name, parameter]));
        const types = contract?.types ?? {};
        const typeOf = parameter => parameter?.ref === undefined ? parameter?.type : types[parameter.ref]?.type;
        const queryOwnsProcessing = declarations.has(datasetOptionsParameter);
        if (queryOwnsProcessing && typeOf(declarations.get(datasetOptionsParameter)) !== "object") {
            throw new TypeError(`Query '${id}' must declare '${datasetOptionsParameter}' as an object for DataSet resources.`);
        }

        // Convert business arguments and bind the complete options object for an opted-in Query.
        const args = Object.fromEntries([...queryArgs].map(([name, value]) => [name, this.#convertArgument(id, name, value, typeOf(declarations.get(name)))]));
        if (queryOwnsProcessing) args[datasetOptionsParameter] = options;

        // Reuse ordinary Query execution and validate the materialized result before returning it.
        const dataset = await queries.run({id, args});
        await validateDataset(dataset, context.resource, loader);
        return queryOwnsProcessing ? dataset : applyDatasetOptions(dataset, options);
    }

    // methods private
    #convertArgument(id, name, value, type) {
        // Convert URL text by contract type and leave final value validation to the Queries Service.
        if (!["integer", "number", "boolean", "object", "array"].includes(type)) return value;
        try {
            return JSON.parse(value);
        } catch (error) {
            throw new TypeError(`Invalid argument '${name}' for Query '${id}': expected a JSON ${type} value.`, {cause: error});
        }
    }
}
