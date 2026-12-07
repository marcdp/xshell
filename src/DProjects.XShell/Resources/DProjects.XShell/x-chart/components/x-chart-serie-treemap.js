import {positionField} from "../utils/chart-context.js";
import {treemapLayout} from "../utils/chart-hierarchy-layout.js";
import {rectangleObservation} from "../utils/chart-observations.js";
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
    for (const {node, box, header} of treemapLayout(serie.relations, rect, serie.depth, serie.spacing)) {
        mark(group, "rect", node, box, serie.border);
        const geometry = observe && rectangleObservation(box, rect, 0);
        if (geometry) {
            if (header) geometry.anchor.y = box.y + header / 2;
            observe(node, geometry, 0, hierarchyPresentation(serie, node));
        }
        drawLabel(serie, labels, context, node.text, box.x + box.width / 2, box.y + (header || box.height) / 2,
            box.width - 6, header || box.height);
    }
    group.append(labels);
}

function symbol(group, x, y, size) {
    svgElement("rect", {x, y: y - size / 2, width: size, height: size}, group);
    svgElement("path", {d: `M${x},${y} h${size} m${-size / 2},0 v${size / 2}`, class: "relational-divider", fill: "none"}, group);
}

export default relationalSeries("Shows hierarchy with proportional nested rectangles.", "treemap",
    {...hierarchyProperties, fieldValue: positionField}, prepare, draw, symbol);
