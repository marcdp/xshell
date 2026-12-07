import {positionField, prop} from "../utils/chart-context.js";
import {sunburstLayout} from "../utils/chart-hierarchy-layout.js";
import {sectorGeometry} from "../utils/chart-radial.js";
import {drawLabel, hierarchyPresentation, hierarchyProperties, mark, paintOptions, relationalSeries} from "../utils/chart-relational-series.js";
import {length, svgElement} from "../utils/svg.js";

function prepare(serie, key) {
    // This origin controls drawing only; it is not a positioning scale.
    const {style, element: {startAngle = -90, clockwise = true, innerRadius = 0.15}} = serie;
    if (!Number.isFinite(startAngle)) throw new Error("Sunburst startAngle must be finite.");
    if (!Number.isFinite(innerRadius) || innerRadius < 0 || innerRadius >= 1) throw new Error("Sunburst innerRadius must be in [0, 1).");
    serie.start = (startAngle % 360) * Math.PI / 180;
    serie.direction = clockwise ? 1 : -1;
    serie.innerRadius = innerRadius;
    serie.padding = length(style, key + "padding", 4);
    serie.border = paintOptions(style, key, "stroke");
}

function draw(serie, {group, rect, observe, context}) {
    // Use the ordinary radial sector renderer and hit geometry with hierarchy-derived angles.
    const cx = rect.x + rect.width / 2, cy = rect.y + rect.height / 2, outer = Math.min(rect.width, rect.height) / 2 - serie.padding;
    const labels = svgElement("g");
    for (const {node, ...part} of sunburstLayout(serie.relations, serie.depth, outer * serie.innerRadius, outer)) {
        const geometry = sectorGeometry({...part, cx, cy, start: serie.start, direction: serie.direction}, rect);
        if (!geometry) continue;
        mark(group, "path", node, {d: geometry.path, fill: "currentColor"}, serie.border);
        observe?.(node, geometry, 0, hierarchyPresentation(serie, node));
        const arc = Math.min(Math.PI / 2, (part.to - part.from) / 2), thickness = part.outer - part.inner;
        // Conservative bounds for unrotated text in a ring segment.
        const room = Math.min(thickness, (part.outer + part.inner) * Math.sin(arc)) / Math.SQRT2;
        drawLabel(serie, labels, context, node.text, geometry.anchor.x, geometry.anchor.y, room - 2, thickness / Math.SQRT2);
    }
    group.append(labels);
}

function symbol(group, x, y, size) {
    const rect = {x, y: y - size / 2, width: size, height: size};
    for (const [inner, outer, to] of [[size / 9, size / 3, 2 * Math.PI], [size / 2.7, size / 2, 1.65 * Math.PI]]) {
        const {path} = sectorGeometry({cx: x + size / 2, cy: y, inner, outer, start: -Math.PI / 2, direction: 1, from: 0, to}, rect);
        svgElement("path", {d: path, fill: "currentColor"}, group);
    }
}

export default relationalSeries("Shows hierarchy as proportional concentric sectors.", "sunburst",
    {...hierarchyProperties, fieldValue: positionField, startAngle: prop("number", -90), clockwise: prop("boolean", true),
        innerRadius: prop("number", 0.15)}, prepare, draw, symbol);
