import {configuration, scaleValue} from "../utils/chart-context.js";
import {dimensionLine, drawReferenceLabel, inDomain, prepareReference, referenceProperties, referenceValue} from "../utils/chart-references.js";
import {polarLine, polarReferenceLabel} from "../utils/chart-polar.js";
import {color, dashArray, length, opacity, svgElement} from "../utils/svg.js";

function prepare(graphic, resolve) {
    // Resolve the value in the mathematical scale's units.
    prepareReference(graphic, resolve, "end", "foreground");
    graphic.value = referenceValue(graphic.element, "value", graphic.scale);
}

function draw(graphic, context) {
    // Only project values inside the domain, even if bars added graphical room around it.
    const {scale, value, dimension} = graphic, {group, rect, project, style} = context;
    if (!inDomain(scale, value)) return;
    const paint = {stroke: color(style, "--x-chart-reference-line-color"),
        "stroke-width": length(style, "--x-chart-reference-line-width", 1), opacity: opacity(style, "--x-chart-reference-line-opacity"),
        "stroke-dasharray": dashArray(style, "--x-chart-reference-line-dasharray")};
    const polar = context.polar;
    if (polar) {
        const point = polar.project(scale, dimension).map(value);
        polarLine(polar, dimension, point, group, paint);
        polarReferenceLabel(graphic, context, point, "line");
        return;
    }
    const point = project(scale, dimension === "x").map(value);
    svgElement("line", {...dimensionLine(rect, dimension, point), ...paint}, group);
    drawReferenceLabel(graphic, context, point, "line");
}

export default {
    contract: {
        description: "Draws a reference line at one value on a scale.",
        properties: {...referenceProperties("end", "foreground"), value: scaleValue}
    },
    controller: configuration("graphic", {className: "reference-line", prepare, draw})
};
