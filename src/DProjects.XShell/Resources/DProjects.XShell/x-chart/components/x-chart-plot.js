import {configuration, prop} from "../utils/chart-context.js";

export default {
    contract: {
        description: "Allocates an independent plotting area in a chart.",
        properties: {
            name: prop("string", ""), weight: prop("number", 1), table: prop("string", ""), coordinate: prop("string", "cartesian", {enum: ["cartesian", "polar", "none"]}),
            startAngle: prop("number", -90), sweepAngle: prop("number", 360), clockwise: prop("boolean", true),
            clip: prop("boolean", true), visible: prop("boolean", true)
        },
        slots: { "": {description: "Local scales, axes, series, layout participants and reference graphics."} }
    },
    controller: configuration("plot")
};
