import {applyDatasetOptions, parseDatasetResource, planDatasetQuery, validateDataset} from "../utils/dataset.js";

// class
export default class LoaderDatasetQuery {

    // methods
    async load(url, context) {
        // Inspect the same Loader-cached Query class used by the Queries Service.
        const id = url.slice("query:".length);
        const {loader, queries} = context.services;
        const request = parseDatasetResource(context.resource);
        let args = {}, local = {};
        if (request.params.size) {
            const {contract} = await loader.load(url);
            const plan = planDatasetQuery(request, contract?.query?.parameters ?? [], id);
            local = plan.local;
            args = Object.fromEntries([...plan.args].map(([name, value]) => {
                const declaration = plan.declared.get(name);
                const type = declaration?.ref === undefined ? declaration?.type : contract.types?.[declaration.ref]?.type;
                const pageValue = name === "offset" || name === "limit" ? request.options[name] : undefined;
                return [name, this.#convertArgument(id, name, value, type, pageValue)];
            }));
        }

        // Reuse ordinary Query binding, validation, invocation and disposal, then apply only the local suffix.
        const dataset = await queries.run({id, args});
        await validateDataset(dataset, context.resource, loader);
        return applyDatasetOptions(dataset, local);
    }

    // methods private
    #convertArgument(id, name, value, type, pageValue) {
        // Convert URL text by contract type and leave final value validation to the Queries Service.
        if ((type === "integer" || type === "number") && pageValue !== undefined) return pageValue;
        if (!["integer", "number", "boolean", "object", "array"].includes(type)) return value;
        try {
            return JSON.parse(value);
        } catch (error) {
            throw new TypeError(`Invalid argument '${name}' for Query '${id}': expected a JSON ${type} value.`, {cause: error});
        }
    }
}
