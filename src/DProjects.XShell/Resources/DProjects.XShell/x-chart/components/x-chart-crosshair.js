import {choice, configuration, dimensions, prop, scaleName} from "../utils/chart-context.js";
import {inDomain} from "../utils/chart-references.js";
import {color, dashArray, length, opacity, svgElement} from "../utils/svg.js";

const snapping = ["none", "observation"];

function prepare(part, resolve) {
    // Read a sanitized presentation snapshot with the other graphical participants.
    const {element} = part, style = getComputedStyle(element);
    part.scale = resolve(element.scale);
    part.dimension = choice(element, "dimension", dimensions);
    part.snap = choice(element, "snap", snapping, "observation");
    part.paint = {stroke: color(style, "--x-chart-crosshair-color"),
        "stroke-width": length(style, "--x-chart-crosshair-width", 1),
        "stroke-dasharray": dashArray(style, "--x-chart-crosshair-dasharray"),
        opacity: opacity(style, "--x-chart-crosshair-opacity")};
}

function draw({dimension, scale, paint}, {group, region: {rect, project, interactionClip}, value}) {
    // Project the same mathematical value independently inside each participating plot.
    if (value == null || !inDomain(scale, value)) return;
    const horizontal = dimension === "x", position = project(scale, horizontal).map(value);
    const line = horizontal ? {x1: position, x2: position, y1: rect.y, y2: rect.y + rect.height}
        : {x1: rect.x, x2: rect.x + rect.width, y1: position, y2: position};
    svgElement("line", {class: "crosshair", ...line, ...paint, "clip-path": interactionClip}, group);
}

export default {
    contract: {
        description: "Draws a reference line for an active scale value.",
        properties: {scale: scaleName, dimension: prop("string", "", {required: true, enum: dimensions}),
            snap: prop("string", "observation", {enum: snapping}), visible: prop("boolean", true)}
    },
    controller: configuration("crosshair", {prepare, draw})
};
