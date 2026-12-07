import {configuration, prop, seriesProperties} from "../utils/chart-context.js";
import {contributeCoordinates, prepareCartesian} from "../utils/chart-data.js";
import {pointObservation} from "../utils/chart-observations.js";
import {geometryAxis, pixelAxis, polygonPath, polylinePath} from "../utils/chart-geometry.js";
import {length, opacity, svgElement} from "../utils/svg.js";

function present(serie) {
    // Resolve fill and stroke once for both the plot and its legend symbol.
    const {style} = serie;
    serie.fill = opacity(style, "--x-chart-area-opacity") ?? 0.26;
    serie.lineWidth = length(style, "--x-chart-area-line-width", 2);
    serie.markerRadius = length(style, "--x-chart-area-marker-radius", 3);
}

function prepare(serie, context) {
    // Areas bind ordinary Cartesian fields and contribute either a baseline or complete stack boundaries.
    const {element} = serie, {baseline, stack} = element;
    const x = context.scale(element.scaleX), y = context.scale(element.scaleY);
    if (x.type === "logarithmic" || y.type !== "linear") throw new Error("Areas need a linear, time, point or band X scale and a linear Y scale.");
    if (!Number.isFinite(baseline) || (stack && baseline !== 0)) throw new Error("Area baseline must be finite and must be zero for stacked areas.");
    prepareCartesian(serie, context);
    serie.area = {stack};
    if (stack) {
        for (const point of serie.points) {
            if (!point.excluded && point.x != null && (point.y != null || x.categorical)) x.values.add(point.x);
        }
    } else {
        contributeCoordinates(serie);
        y.values.add(baseline);
        for (const point of serie.points) {
            if (!point.excluded && point.x != null && point.y != null) point.area = {from: baseline, to: point.y};
        }
    }
}

function crossing(a, b) {
    // Compute a graphical zero crossing without overflowing the subtraction of opposite extremes.
    if (a === 0 || b === 0 || (a < 0) === (b < 0)) return null;
    const scale = Math.max(Math.abs(a), Math.abs(b));
    const left = Math.abs(a) / scale, right = Math.abs(b) / scale;
    return left / (left + right);
}

export function areaIntervals(left, right, member, baseline) {
    // Subdivide where this contribution or an earlier stack member changes sign.
    const stacked = member != null, a = stacked ? left.amounts : [left.to], b = stacked ? right.amounts : [right.to];
    const own = member ?? 0;
    const level = stacked ? 0 : baseline;
    const crossings = a.slice(0, own + 1).map((value, i) => {
        const left = value - level, right = b[i] - level;
        return Number.isFinite(left) && Number.isFinite(right) ? crossing(left, right) : crossing(value / 2 - level / 2, b[i] / 2 - level / 2);
    });
    const stops = [...new Set([0, ...crossings.filter(t => t > 0 && t < 1), 1])].sort((a, b) => a - b);
    const edges = (t, negative) => {
        if (!stacked) return {t, from: baseline, to: t === crossings[0] ? baseline : (1 - t) * a[0] + t * b[0]};
        let from = 0;
        for (let i = 0; i < own; i++) {
            const amount = t === crossings[i] ? 0 : (1 - t) * a[i] + t * b[i];
            if ((amount < 0) === negative) from += amount;
        }
        const amount = t === crossings[own] ? 0 : (1 - t) * a[own] + t * b[own];
        return {t, from, to: from + amount};
    };
    return stops.slice(1).map((end, i) => {
        const start = stops[i], pivot = crossings[own];
        const negative = pivot == null ? a[own] < level || b[own] < level || (stacked && !a[own] && !b[own] && left.zeroNegative)
            : (start < pivot ? a[own] : b[own]) < level;
        return {negative, edges: [edges(start, negative), edges(end, negative)]};
    });
}

function areaPaths(segment, member, baseline, axes) {
    // Combine compatible intervals into a path, splitting fills at sign and X direction changes.
    const fills = [], lines = [];
    let fill, line;
    const joins = (edge, point) => edge && edge[0] === point[0] && edge[1] === point[1];
    for (let i = 1; i < segment.length; i++) {
        const a = segment[i - 1], b = segment[i], direction = Math.sign(b.x - a.x);
        for (const {negative, edges} of areaIntervals(a.point.area, b.point.area, member, baseline)) {
            const [p, q] = edges.map(({t, from, to}) => {
                const x = (1 - t) * a.x + t * b.x;
                return {top: [x, to], bottom: [x, from], thick: from !== to};
            });
            if (!joins(line?.at(-1), p.top)) lines.push(line = [p.top]);
            line.push(q.top);
            if (!direction || (!p.thick && !q.thick)) {
                fill = null;
                continue;
            }
            if (!fill || fill.direction !== direction || fill.negative !== negative || !joins(fill.top.at(-1), p.top) || !joins(fill.bottom.at(-1), p.bottom)) {
                fills.push(fill = {direction, negative, top: [p.top], bottom: [p.bottom]});
            }
            fill.top.push(q.top);
            fill.bottom.push(q.bottom);
        }
    }
    return {fill: fills.map(({top, bottom, direction, negative}) => {
        // Match polygon winding across runs, so overlapping subpaths cannot cancel the fill.
        if ((direction < 0) !== negative) [top, bottom] = [bottom, top];
        return polygonPath([...top, ...bottom.reverse()], axes);
    }).filter(Boolean).join(" "),
        line: lines.map(points => polylinePath(points, axes)).filter(Boolean).join(" ")};
}

function draw(serie, {group, rect, project, observe, bounded}) {
    // Draw ordinary runs in source order and stacked runs over their common positional intervals.
    const {element, scales, area, markerRadius} = serie;
    const x = project(scales.x, true), y = project(scales.y, false);
    const axes = [x.domain ? geometryAxis(x, bounded) : pixelAxis, geometryAxis(y, bounded)];
    const fills = [], lines = [], isolated = new Set();
    let segment = [];
    const flush = () => {
        if (!segment.length) return;
        const paths = areaPaths(segment, area.member, element.baseline, axes);
        if (paths.fill) fills.push(paths.fill);
        if (paths.line) lines.push(paths.line);
        if (segment.length === 1) isolated.add(segment[0].point);
        segment = [];
    };
    for (const point of area.pathPoints ?? serie.points) {
        const position = point?.area ? (x.domain ? point.x : x.map(point.x)) : NaN;
        if (Number.isFinite(position)) segment.push({point, x: position});
        else flush();
    }
    flush();
    if (fills.length) svgElement("path", {class: "area-fill", d: fills.join(" "), "fill-opacity": serie.fill}, group);
    if (element.line && lines.length) svgElement("path", {class: "area-line", d: lines.join(" "), "stroke-width": serie.lineWidth}, group);
    // Register the original rows in source order, including for stacks drawn in positional order.
    for (const point of serie.points) {
        if (!point.area) continue;
        const marker = {cx: (bounded && x.boundedMap || x.map)(point.x), cy: (bounded && y.boundedMap || y.map)(point.area.anchor ?? point.area.to)};
        if (!Number.isFinite(marker.cx) || !Number.isFinite(marker.cy)) {
            observe?.(point, null);
            continue;
        }
        const radius = isolated.has(point) ? markerRadius || 3 : element.markers ? markerRadius : 0;
        if (radius) svgElement("circle", {...marker, r: radius}, group);
        pointObservation(marker, rect, radius, observe, point, {outline: radius > 0});
    }
}

function legend({element, label, columnLabel, fill, lineWidth}) {
    return [{label: label || columnLabel(element.fieldY), symbol(group, x, y, size) {
        const top = y - size / 3, bottom = y + size / 3, middle = x + size / 2, end = x + size;
        svgElement("path", {d: `M${x},${y} L${middle},${top} L${end},${y} L${end},${bottom} L${x},${bottom} Z`,
            fill: "currentColor", "fill-opacity": fill}, group);
        if (element.line) svgElement("path", {d: `M${x},${y} L${middle},${top} L${end},${y}`,
            fill: "none", stroke: "currentColor", "stroke-width": lineWidth}, group);
    }}];
}

export default {
    contract: {
        description: "Draws an area from a baseline or a signed stack.",
        properties: {...seriesProperties, baseline: prop("number", 0), stack: prop("string", ""), line: prop("boolean", true), markers: prop("boolean", false)}
    },
    controller: configuration("series", {coordinate: "cartesian", className: "areas", present, prepare, draw, legend})
};
