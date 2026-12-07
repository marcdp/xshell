import {choice, configuration, prop, selectionChanged} from "../utils/chart-context.js";
import {selectionEvent} from "../utils/chart-events.js";
import {color, length, opacity, svgElement} from "../utils/svg.js";

const modes = ["single", "multiple"];

function prepare(part) {
    // Validate mode and resolve selection styling independently of the series paint.
    const style = getComputedStyle(part.element);
    part.mode = choice(part.element, "mode", modes, "single");
    part.paint = {stroke: color(style, "--x-chart-selection-color"), "stroke-width": length(style, "--x-chart-selection-width", 2),
        opacity: opacity(style, "--x-chart-selection-opacity")};
    part.size = length(style, "--x-chart-selection-marker-size", 5);
}

function draw({paint, size}, {group, observations}) {
    // Ask each geometry to draw its own outline or point indication.
    for (const {geometry, region} of observations) {
        if (!geometry?.anchor) continue;
        const indicator = svgElement("g", {class: "selection-indicator", "clip-path": region.interactionClip}, group);
        geometry.indicate(indicator, paint, size);
    }
}

const configure = configuration("selection", {prepare, draw});

export default {
    contract: {
        description: "Selects chart observations within a chart or plot.",
        properties: {mode: prop("string", "single", {enum: modes}), value: prop("array", [], {attribute: false}),
            clearOnBackground: prop("boolean", true), visible: prop("boolean", true)},
        methods: {clear: {description: "Clears the current selection."}},
        events: {selectionchange: selectionEvent}
    },
    controller(context) {
        // Handle bound values synchronously and keep configuration changes on the chart lifecycle.
        const {host, state, events} = context, lifecycle = configure(context);
        return {...lifecycle,
            load() {
                events.on(state, "change:value", () => selectionChanged(host));
            },
            stateChange({changes}) {
                if (changes.some(({prop}) => prop !== "value")) lifecycle.stateChange();
            },
            clear() {
                state.value = [];
            }
        };
    }
};
