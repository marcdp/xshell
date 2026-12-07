import {choice, prop} from "../utils/chart-context.js";
import {networkLayout} from "../utils/chart-network-layout.js";
import {pointObservation} from "../utils/chart-observations.js";
import {curveObservation} from "../utils/chart-relational-geometry.js";
import {connectedSymbol, drawLabel, edgeOptions, edgePresentation, mark, networkProperties, paintOptions, relationalSeries} from "../utils/chart-relational-series.js";
import {color, length, svgElement} from "../utils/svg.js";

const layouts = ["circle", "fixed"];

function prepare(serie, key) {
    // Resolve theme ink, arrow dimensions and deterministic parallel-edge spacing.
    const {style} = serie;
    serie.layout = choice(serie.element, "layout", layouts, "circle");
    serie.radius = length(style, key + "node-radius", 6);
    serie.gap = length(style, key + "parallel-gap", 18);
    serie.labelGap = length(style, key + "label-gap", 4);
    serie.arrow = length(style, key + "arrow-size", 8);
    serie.border = paintOptions(style, key, "node-stroke");
    serie.edge = edgeOptions(style, key);
    serie.edgeColor = serie.edge.stroke ?? color(style, "--x-color-text-gray");
}

function draw(serie, {group, rect, observe, context}) {
    // Keep room for labels without consuming the diagram in a small container.
    const labelRoom = serie.element.labels ? Math.min(rect.height / 4, serie.font * 1.5 + serie.labelGap) : 0;
    const {items, links, radius, labelWidth} = networkLayout(serie.relations, rect, serie.layout, serie.radius, serie.gap, labelRoom);
    if (serie.edge["stroke-width"] > 0 && serie.edge.opacity !== 0) for (const link of links) {
        const {edge, p0, p1, p2} = link, d = `M${p0.x},${p0.y} Q${p1.x},${p1.y} ${p2.x},${p2.y}`;
        if (p0.x === p1.x && p0.y === p1.y && p1.x === p2.x && p1.y === p2.y) continue;
        const stroke = svgElement("path", {class: "relational-edge", d, ...serie.edge}, group);
        const head = serie.element.directed && drawArrow(group, link, serie.arrow, serie.edgeColor, serie.edge.opacity);
        observe?.(edge, curveObservation(link, {d}, stroke, head, rect, serie.edge["stroke-width"]), 0, {...edgePresentation(edge, {color: serie.edgeColor}), symbolClass: "relational-neutral"});
    }

    // Nodes sit on top and win exact hits even where an edge has a nearby stroke.
    const labels = svgElement("g");
    for (const [node, {x: cx, y: cy}] of items) {
        if (!(radius > 0)) continue;
        mark(group, "circle", node, {cx, cy, r: radius}, serie.border);
        if (observe) pointObservation({cx, cy}, rect, radius, (point, geometry) => observe(point, geometry, 0,
            {heading: node.text, omitFields: ["label", "x", "y"], symbolPaint: node.paint}), node, {proximity: false, outline: true});
        const room = 2 * Math.min(cx - rect.x, rect.x + rect.width - cx);
        drawLabel(serie, labels, context, node.text, cx, cy + radius + serie.labelGap + serie.font / 2,
            Math.min(labelWidth, room), Math.min(labelRoom, rect.y + rect.height - cy - radius - serie.labelGap));
    }
    group.append(labels);
}

function drawArrow(group, {p1, p2}, requested, paint, alpha) {
    // The tip is the edge endpoint and its direction is the curve's final tangent.
    const dx = p2.x - p1.x, dy = p2.y - p1.y, reach = Math.hypot(dx, dy), size = Math.min(requested, reach * 0.8);
    if (!(size > 0)) return null;
    const ux = dx / reach * size, uy = dy / reach * size, x = p2.x - ux, y = p2.y - uy;
    return svgElement("path", {class: "relational-arrow", fill: paint, opacity: alpha,
        d: `M${p2.x},${p2.y} L${x - uy * 0.45},${y + ux * 0.45} L${x + uy * 0.45},${y - ux * 0.45} Z`}, group);
}

export default relationalSeries("Shows directed or undirected relationships between source nodes.", "network",
    {...networkProperties, directed: prop("boolean", false), layout: prop("string", "circle", {enum: layouts}),
        fieldX: prop("string", ""), fieldY: prop("string", "")}, prepare, draw, connectedSymbol);
