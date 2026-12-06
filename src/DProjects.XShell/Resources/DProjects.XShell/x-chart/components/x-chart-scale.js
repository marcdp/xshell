import {configuration, prop} from "../utils/chart-context.js";

export default {
    contract: {
        description: "Declares a mathematical mapping for one or more axes and series.",
        properties: {
            name: prop("string", "", {required: true}), type: prop("string", "linear"),
            min: prop("any", null, {attributeParser: "json"}), max: prop("any", null, {attributeParser: "json"}), domain: prop("array", null),
            reverse: prop("boolean", false), nice: prop("boolean", true), zero: prop("boolean", false),
            padding: prop("number", 0.1), base: prop("number", 10)
        }
    },
    controller: configuration("scale")
};
