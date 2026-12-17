import {hasOnlyAccountFields} from "../metadata.js";
import {resourceOptionSpecs} from "../resources/protocol.js";

// class
export default class ManualAccountProvider {
    // options schema
    static optionsSchema = {type:"object", additionalProperties:false};

    // methods
    create({input}) {
        return input?.metadata === undefined ? undefined : {metadata:input.metadata};
    }

    manage(account, {input}) {
        // Programmatic edits use only methods on the already admitted handle.
        if (input === undefined) return;
        if (!hasOnlyAccountFields(input, ["edit"]) || !hasOnlyAccountFields(input.edit, ["collection", "method", "args"])) {
            throw new TypeError("Invalid manual Account edit.");
        }
        const {collection, method, args} = input.edit;
        if (typeof method !== "string" || !Array.isArray(args)) throw new TypeError("Invalid manual Account edit.");
        if (collection === undefined && method === "update") return account.update(...args);
        if (typeof collection === "string" && Object.hasOwn(account, collection) &&
            resourceOptionSpecs[collection + "." + method]?.[2]) return account[collection][method](...args);
        throw new TypeError("Unknown manual Account edit.");
    }
}
