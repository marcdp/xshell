import {configuration, prop} from "../utils/chart-context.js";

export default {
    contract: {
        description: "Allocates an independent plotting area in a chart.",
        properties: {
            name: prop("string", ""), weight: prop("number", 1), table: prop("string", ""), coordinate: prop("string", "cartesian", {enum: ["cartesian", "none"]}),
            clip: prop("boolean", true), visible: prop("boolean", true)
        },
        slots: { "": {description: "Local scales, axes, series, layout participants and reference graphics."} }
    },
    controller: configuration("plot")
};
