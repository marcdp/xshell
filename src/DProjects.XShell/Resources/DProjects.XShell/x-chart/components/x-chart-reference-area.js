import {configuration, scaleValue} from "../utils/chart-context.js";
import {drawReferenceLabel, prepareReference, referenceInterval, referenceProperties, referenceValue} from "../utils/chart-references.js";
import {color, length, opacity, svgElement} from "../utils/svg.js";

function prepare(graphic, resolve) {
    // Resolve both endpoints before drawing any interval.
    prepareReference(graphic, resolve, "center", "background");
    graphic.from = referenceValue(graphic.element, "from", graphic.scale);
    graphic.to = referenceValue(graphic.element, "to", graphic.scale);
}

function draw(graphic, context) {
    // Span the orthogonal dimension and use the domain intersection in the referenced dimension.
    const {scale, from, to, dimension} = graphic, {group, rect, project, style} = context;
    const horizontal = dimension === "x";
    const interval = referenceInterval(scale, project(scale, horizontal), from, to);
    if (!interval) return;
    const [start, end] = interval;
    const bounds = horizontal ? {...rect, x: start, width: end - start} : {...rect, y: start, height: end - start};
    svgElement("rect", {...bounds, fill: color(style, "--x-chart-reference-area-color"),
        "fill-opacity": opacity(style, "--x-chart-reference-area-opacity"), stroke: color(style, "--x-chart-reference-area-border-color"),
        "stroke-width": length(style, "--x-chart-reference-area-border-width", 1)}, group);
    drawReferenceLabel(graphic, context, (start + end) / 2, "area");
}

export default {
    contract: {
        description: "Highlights an interval on an existing scale.",
        properties: {...referenceProperties("center", "background"), from: scaleValue, to: scaleValue}
    },
    controller: configuration("graphic", {className: "reference-area", prepare, draw})
};
