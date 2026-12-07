import {choice, positionField, prop} from "../utils/chart-context.js";
import {sankeyLayout} from "../utils/chart-network-layout.js";
import {rectangleObservation} from "../utils/chart-observations.js";
import {filledPathObservation} from "../utils/chart-relational-geometry.js";
import {drawLabel, edgePresentation, mark, networkProperties, orientations, paintOptions, relationalSeries} from "../utils/chart-relational-series.js";
import {length, opacity, svgElement} from "../utils/svg.js";

function prepare(serie, key) {
    // Resolve layout lengths and ribbon paint once per render.
    const {style} = serie;
    serie.vertical = choice(serie.element, "orientation", orientations, "horizontal") === "vertical";
    serie.size = length(style, key + "node-size", 16);
    serie.gap = length(style, key + "node-gap", 10);
    serie.labelGap = length(style, key + "label-gap", 4);
    serie.border = paintOptions(style, key, "node-stroke");
    serie.linkOpacity = opacity(style, key + "link-opacity") ?? 0.45;
}

function draw(serie, {group, rect, observe, context}) {
    // Emit ribbons before node rectangles so exact hits follow paint order.
    const {items, ribbons} = sankeyLayout(serie.relations, rect, serie.vertical, serie.size, serie.gap);
    if (serie.linkOpacity > 0) for (const {edge, d, anchor} of ribbons) {
        const path = mark(group, "path", edge.from, {class: "series-paint relational-mark relational-ribbon",
            d, fill: "currentColor", opacity: serie.linkOpacity});
        observe?.(edge, filledPathObservation(path, {d}, anchor, rect), 0, edgePresentation(edge, edge.from.paint));
    }
    const labels = svgElement("g");
    for (const {node, box, incoming, outgoing} of items.values()) {
        if (!(box.width > 0 && box.height > 0)) continue;
        mark(group, "rect", node, box, serie.border);
        observe?.(node, rectangleObservation(box, rect, 0), 0, {heading: node.text, omitField: "label", symbolPaint: node.paint,
            details: () => [{label: "Derived incoming total", value: incoming, format: "total"},
                {label: "Derived outgoing total", value: outgoing, format: "total"}]});
        const stage = (serie.vertical ? rect.height : rect.width) / serie.relations.stages;
        const available = (stage - (serie.vertical ? box.height : box.width)) / 2 - serie.labelGap;
        if (serie.vertical) drawLabel(serie, labels, context, node.text, box.x + box.width / 2, box.y - serie.labelGap - serie.font / 2,
            box.width - 4, available);
        else drawLabel(serie, labels, context, node.text, box.x + box.width + serie.labelGap + available / 2, box.y + box.height / 2,
            available, box.height);
    }
    group.append(labels);
}

function symbol(group, x, y, size) {
    // Depict a single widening bend between square ends.
    svgElement("path", {fill: "currentColor", d: `M${x},${y} C${x + size / 2},${y} ${x + size / 2},${y - size / 3} ${x + size},${y - size / 3}`
        + ` v${size / 3} C${x + size / 2},${y} ${x + size / 2},${y + size / 3} ${x},${y + size / 3} Z`}, group);
}

export default relationalSeries("Shows weighted directional flows through an acyclic graph.", "sankey",
    {...networkProperties, fieldValue: positionField, orientation: prop("string", "horizontal", {enum: orientations})}, prepare, draw, symbol);
