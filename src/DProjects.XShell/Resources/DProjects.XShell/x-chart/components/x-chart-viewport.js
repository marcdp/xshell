import {configuration, dimensions, prop, scaleName} from "../utils/chart-context.js";
import {viewportEvent} from "../utils/chart-events.js";

export default {
    contract: {
        description: "Controls the visible domain of a Cartesian chart scale.",
        properties: {scale: scaleName, dimension: prop("string", "", {required: true, enum: dimensions}),
            value: prop("array", null), zoom: prop("boolean", true), pan: prop("boolean", true), wheel: prop("boolean", false),
            minSpan: prop("number", null), enabled: prop("boolean", true)},
        events: {viewportchange: viewportEvent},
        methods: {reset: {description: "Restores the complete domain."}}
    },
    controller(context) {
        return {...configuration("viewport")(context), reset() {
            context.host.value = null;
        }};
    }
};
