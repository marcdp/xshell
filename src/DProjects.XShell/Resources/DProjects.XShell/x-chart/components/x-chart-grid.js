import {configuration, prop} from "../utils/chart-context.js";
import {dimensionLine, prepareScaleConsumer, scaleConsumerProperties} from "../utils/chart-references.js";
import {tickValues} from "../utils/chart-scales.js";
import {color, dashArray, length, opacity, svgElement} from "../utils/svg.js";

function prepare(graphic, resolve) {
    prepareScaleConsumer(graphic, resolve);
}

function prepareTicks(graphic) {
    // Validate explicit ticks once the effective domain is known, even without a participating plot.
    const {tickCount, tickInterval} = graphic.element;
    if (tickCount != null || tickInterval != null) graphic.explicitTicks = tickValues(graphic.scale, tickCount, tickInterval, "Grid");
}

function ticks({scale, dimension, explicitTicks}, localAxes, sharedAxes) {
    // Reuse measured axis values in the plot's dimension, with local axes taking precedence.
    if (explicitTicks) return explicitTicks;
    const matches = axis => axis.scale === scale && axis.dimension === dimension;
    const local = localAxes.filter(matches), axes = local.length ? local : sharedAxes.filter(matches);
    if (!axes.length) return tickValues(scale);
    const settings = axis => axis.element.tickInterval == null ? `count:${axis.element.tickCount ?? 6}` : `interval:${axis.element.tickInterval}`;
    if (axes.some(axis => settings(axis) !== settings(axes[0]))) {
        throw new Error(`Grid for scale '${scale.name}' in dimension '${dimension}' matches axes with incompatible tick settings. Set grid tick-count or tick-interval.`);
    }
    return axes[0].values;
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
    controller: configuration("graphic", {className: "grid", layer: "grid", prepare, prepareTicks, ticks, draw})
};
