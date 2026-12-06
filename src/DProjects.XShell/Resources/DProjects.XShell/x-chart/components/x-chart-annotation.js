import {alignments, choice, configuration, graphicalText, prop, scaleName, scaleValue} from "../utils/chart-context.js";
import {inDomain, referenceValue} from "../utils/chart-references.js";
import {color, fontSize, fontWeight, length, svgElement, svgText, textAnchor} from "../utils/svg.js";

function prepare(graphic, resolve) {
    // Resolve both anchor coordinates and validate offsets in CSS pixels.
    const {element} = graphic;
    graphic.x = resolve(element.scaleX);
    graphic.y = resolve(element.scaleY);
    graphic.valueX = referenceValue(element, "valueX", graphic.x);
    graphic.valueY = referenceValue(element, "valueY", graphic.y);
    graphic.offsetX = element.offsetX ?? 8;
    graphic.offsetY = element.offsetY ?? -8;
    if (![graphic.offsetX, graphic.offsetY].every(Number.isFinite)) throw new Error("Chart annotation offsets must be finite numbers.");
    graphic.align = choice(element, "align", alignments, "start");
}

function draw(graphic, {group, project, style}) {
    // Leave the offsets authored in pixels and clip the complete graphic to its plot.
    const {element, x, y, valueX, valueY, offsetX, offsetY, align} = graphic;
    if (!inDomain(x, valueX) || !inDomain(y, valueY)) return;
    const cx = project(x, true).map(valueX), cy = project(y, false).map(valueY);
    const tx = cx + offsetX, ty = cy + offsetY, label = graphicalText(element);
    if (label && Number.isFinite(tx) && Number.isFinite(ty)) {
        if (element.leader) svgElement("line", {x1: cx, y1: cy, x2: tx, y2: ty, stroke: color(style, "--x-chart-annotation-leader-color"),
            "stroke-width": length(style, "--x-chart-annotation-leader-width", 1)}, group);
        svgText(group, {x: tx, y: ty, "text-anchor": textAnchor(align), fill: color(style, "--x-chart-annotation-color"),
            "font-size": fontSize(style, "--x-chart-annotation-font-size"),
            "font-weight": fontWeight(style, "--x-chart-annotation-font-weight", 500)}, label);
    }
    if (element.marker) svgElement("circle", {cx, cy, r: length(style, "--x-chart-annotation-marker-size", 3),
        fill: color(style, "--x-chart-annotation-marker-color")}, group);
}

export default {
    contract: {
        description: "Labels a position defined by two scales.",
        properties: {scaleX: scaleName, scaleY: scaleName, valueX: scaleValue, valueY: scaleValue,
            offsetX: prop("number", 8), offsetY: prop("number", -8), align: prop("string", "start", {enum: alignments}),
            leader: prop("boolean", true), marker: prop("boolean", true), visible: prop("boolean", true)},
        slots: {"": {description: "Text for the anchor label."}}
    },
    controller: configuration("graphic", {className: "annotation", layer: "annotations", plotOnly: true, prepare, draw})
};
