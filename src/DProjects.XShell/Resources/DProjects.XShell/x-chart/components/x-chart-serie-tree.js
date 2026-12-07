import {choice, prop} from "../utils/chart-context.js";
import {treeLayout} from "../utils/chart-hierarchy-layout.js";
import {pointObservation} from "../utils/chart-observations.js";
import {connectedSymbol, drawLabel, edgeOptions, hierarchyPresentation, hierarchyProperties, mark, orientations, paintOptions,
    relationalSeries} from "../utils/chart-relational-series.js";
import {length, svgElement} from "../utils/svg.js";

function prepare(serie, key) {
    // Resolve orientation and local node, connector and label presentation.
    const {style} = serie;
    serie.vertical = choice(serie.element, "orientation", orientations, "vertical") === "vertical";
    serie.radius = length(style, key + "node-radius", 5);
    serie.labelGap = length(style, key + "label-gap", 3);
    serie.border = paintOptions(style, key, "node-stroke");
    serie.edge = edgeOptions(style, key);
}

function draw(serie, {group, rect, observe, context}) {
    // Draw non-observable connectors to the circular node boundaries.
    const {items, primary, secondary} = treeLayout(serie.relations, rect, serie.depth, serie.vertical, serie.radius);
    for (const {node, cx, cy, r} of items.values()) {
        const parent = items.get(node.parentNode);
        if (!parent) continue;
        const dx = cx - parent.cx, dy = cy - parent.cy, extent = Math.hypot(dx, dy);
        if (extent > 2 * r) svgElement("line", {class: "relational-edge", ...serie.edge,
            x1: parent.cx + dx * r / extent, y1: parent.cy + dy * r / extent, x2: cx - dx * r / extent, y2: cy - dy * r / extent}, group);
    }

    // Keep source nodes and their fitted labels above relationship lines.
    const labels = svgElement("g");
    for (const {node, cx, cy, r} of items.values()) {
        if (!(r > 0)) continue;
        mark(group, "circle", node, {cx, cy, r}, serie.border);
        if (observe) pointObservation({cx, cy}, rect, r, (item, geometry) => observe(item, geometry, 0, hierarchyPresentation(serie, item)),
            node, {proximity: false, outline: true});
        const available = primary / 2 - r - serie.labelGap;
        if (serie.vertical) drawLabel(serie, labels, context, node.text, cx, cy + r + serie.labelGap + serie.font / 2, secondary - 4, available);
        else drawLabel(serie, labels, context, node.text, cx + r + serie.labelGap + available / 2, cy, available, secondary);
    }
    group.append(labels);
}

export default relationalSeries("Shows source nodes and explicit parent-child connectors.", "tree",
    {...hierarchyProperties, orientation: prop("string", "vertical", {enum: orientations})}, prepare, draw,
    (group, x, y, size) => connectedSymbol(group, x, y, size, true));
