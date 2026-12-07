import {configuration, prop} from "../utils/chart-context.js";
import {dimensionLine, prepareScaleConsumer, scaleConsumerProperties} from "../utils/chart-references.js";
import {inheritedGridTicks, prepareGridTicks} from "../utils/chart-grid-ticks.js";
import {color, dashArray, length, opacity, svgElement} from "../utils/svg.js";

function prepare(graphic, resolve) {
    prepareScaleConsumer(graphic, resolve);
}

function prepareTicks(graphic) {
    graphic.explicitTicks = prepareGridTicks(graphic, "Grid");
}

function draw({scale, dimension}, {group, rect, project, style, values}) {
    // Project the same ticks as the axis into this plot's own clipped range.
    const projection = project(scale, dimension === "x");
    const paint = {stroke: color(style, "--x-chart-grid-color"), "stroke-width": length(style, "--x-chart-grid-width", 1),
        opacity: opacity(style, "--x-chart-grid-opacity"), "stroke-dasharray": dashArray(style, "--x-chart-grid-dasharray")};
    for (const value of values) svgElement("line", {...dimensionLine(rect, dimension, projection.map(value)), ...paint}, group);
}

export default {
    contract: {
        description: "Draws grid lines at ticks of an existing scale.",
        properties: {...scaleConsumerProperties, tickCount: prop("integer", null, {attributeParser: "json"}), tickInterval: prop("number", null)}
    },
    controller: configuration("graphic", {className: "grid", layer: "grid", prepare, prepareTicks, ticks: inheritedGridTicks, draw})
};
