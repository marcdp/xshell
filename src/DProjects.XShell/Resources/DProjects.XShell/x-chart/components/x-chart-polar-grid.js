import {choice, configuration, polarDimensions, prop, scaleName} from "../utils/chart-context.js";
import {tickValues} from "../utils/chart-scales.js";
import {polarLine} from "../utils/chart-polar.js";
import {color, dashArray, length, opacity, svgElement} from "../utils/svg.js";

const shapes = ["circle", "polygon"];

function prepare(part, resolve) {
    // Only polygonal radial rings need a second, categorical angular scale.
    const {element} = part;
    part.scale = resolve(element.scale);
    part.dimension = choice(element, "dimension", polarDimensions);
    part.shape = choice(element, "shape", shapes, "circle");
    if (part.dimension === "radius" && part.shape === "polygon") {
        part.angleScale = resolve(element.angleScale);
        if (!part.angleScale.categorical) throw new Error("Polygonal polar grid needs a categorical angle scale.");
    }
}

function ticks(part, local, shared) {
    // Honor explicit grid settings and otherwise share the exact matching axis tick array.
    const {element, scale, dimension} = part;
    const matches = axis => axis.scale === scale && axis.dimension === dimension;
    return (element.tickCount == null && element.tickInterval == null
        && (local.find(matches) ?? shared.find(matches))?.values) || tickValues(scale, element.tickCount, element.tickInterval, "Polar grid");
}

function draw(part, {group, polar, style}) {
    // Draw the same angular positions as the series and axes in the grid layer.
    const {dimension, scale, values, angleScale} = part, projection = polar.project(scale, dimension);
    const paint = {stroke: color(style, "--x-chart-polar-grid-color"), "stroke-width": length(style, "--x-chart-polar-grid-width", 1),
        opacity: opacity(style, "--x-chart-polar-grid-opacity"), "stroke-dasharray": dashArray(style, "--x-chart-polar-grid-dasharray")};
    const offsets = angleScale && angleScale.domain.map(polar.project(angleScale, "angle").map);
    for (const value of values) {
        const position = projection.map(value);
        if (offsets && position > 0) {
            const points = offsets.map(angle => polar.at(angle, position)).map(({x, y}) => `${x},${y}`).join(" ");
            svgElement("polygon", {points, fill: "none", ...paint}, group);
        } else if (!offsets) polarLine(polar, dimension, position, group, paint);
    }
}

export default {
    contract: {description: "Draws spokes or radial rings from polar scale ticks.", properties: {
        scale: scaleName, dimension: prop("string", "", {required: true, enum: polarDimensions}), shape: prop("string", "circle", {enum: shapes}),
        angleScale: prop("string", ""), tickCount: prop("integer", null, {attributeParser: "json"}), tickInterval: prop("number", null), visible: prop("boolean", true)
    }},
    controller: configuration("graphic", {coordinate: "polar", layer: "grid", className: "polar-grid", prepare, ticks, draw})
};
