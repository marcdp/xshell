import {positionField} from "../utils/chart-context.js";
import {treemapLayout} from "../utils/chart-hierarchy-layout.js";
import {contains, rectangleObservation} from "../utils/chart-observations.js";
import {drawLabel, hierarchyPresentation, hierarchyProperties, mark, paintOptions, relationalSeries} from "../utils/chart-relational-series.js";
import {length, svgElement} from "../utils/svg.js";

function prepare(serie, key) {
    // Snapshot cosmetic insets independently of the data's area ratios.
    const {style} = serie;
    serie.spacing = {padding: length(style, key + "padding", 2), gap: length(style, key + "gap", 2), header: length(style, key + "header-size", 18)};
    serie.border = paintOptions(style, key, "stroke");
}

function draw(serie, {group, rect, observe, context}) {
    // Parents paint first so observation hit order follows visual containment.
    const labels = svgElement("g");
    const lineHeight = serie.element.labels ? context.measureText("Mg", serie.font).height : Infinity;
    for (const {node, box, exposed, anchorBox, headerBox} of treemapLayout(serie.relations, rect, serie.depth, serie.spacing)) {
        mark(group, "rect", node, box, serie.border);
        if (observe && anchorBox) {
            const geometry = rectangleObservation(anchorBox, rect, 0);
            if (geometry) {
                // Use exposed areas for hits and indicators, not the rectangle behind the descendants.
                geometry.hit = (x, y) => contains(rect, x, y) && exposed.some(part => contains(part, x, y));
                geometry.indicate = (group, paint) => {
                    for (const part of exposed) svgElement("rect", {...part, ...paint}, group);
                };
                observe(node, geometry, 0, hierarchyPresentation(serie, node));
            }
        }
        // Fit a single line inside the header or a sufficiently wide and tall exposed strip.
        const labelBox = headerBox?.height >= lineHeight ? headerBox : exposed.reduce((best, part) =>
            part.height >= lineHeight && (!best || part.width > best.width) ? part : best, null);
        if (labelBox) drawLabel(serie, labels, context, node.text, labelBox.x + labelBox.width / 2, labelBox.y + labelBox.height / 2,
            labelBox.width - 6, labelBox.height);
    }
    group.append(labels);
}

function symbol(group, x, y, size) {
    svgElement("rect", {x, y: y - size / 2, width: size, height: size}, group);
    svgElement("path", {d: `M${x},${y} h${size} m${-size / 2},0 v${size / 2}`, class: "relational-divider", fill: "none"}, group);
}

export default relationalSeries("Shows hierarchy with proportional nested rectangles.", "treemap",
    {...hierarchyProperties, fieldValue: positionField}, prepare, draw, symbol);
