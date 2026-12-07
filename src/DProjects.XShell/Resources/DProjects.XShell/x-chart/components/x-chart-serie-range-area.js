import {configuration, positionField, prop} from "../utils/chart-context.js";
import {geometryAxis, intervalMidpoint, pixelAxis, polygonPath, polylinePath} from "../utils/chart-geometry.js";
import {markPrimitives, positionedProperties, preparePositioned} from "../utils/chart-interval-series.js";
import {compoundObservation} from "../utils/chart-observations.js";
import {length, opacity, svgElement} from "../utils/svg.js";

function present(serie) {
    // Resolve boundary and fill styles for the render snapshot.
    const {style} = serie;
    serie.fill = opacity(style, "--x-chart-range-area-opacity") ?? 0.25;
    serie.stroke = {"stroke-width": length(style, "--x-chart-range-area-line-width", 1.5)};
    serie.radius = length(style, "--x-chart-range-area-marker-radius", 3);
}

function prepare(serie, context) {
    // Preserve source order and gaps. Derive the representative Y in the scale's projection space.
    preparePositioned(serie, context, ["linear", "time", "point", "band"], ["low", "high"], "fieldHigh", ({low, high, rowIndex}, y) => {
        if (low > high) throw new Error(`Invalid range at row ${rowIndex}: low must be <= high.`);
        return intervalMidpoint(y, low, high);
    });
}

function rangePaths(run, axes, fills, lines, filled, endpoints, fillVisible, lineVisible, intersects) {
    // Split fills at repeated positions and direction changes so each contour is monotone in X.
    const boundary = (points, field) => points.map(({position, point}) => [position, point[field]]);
    if (lineVisible) for (const field of ["low", "high"]) {
        const vertices = boundary(run, field);
        lines.push(polylinePath(vertices, axes));
        for (let i = 1; i < vertices.length; i++) {
            const [a, b] = [vertices[i - 1], vertices[i]];
            if (a[0] === b[0] && a[1] === b[1] || !polylinePath([a, b], axes)) continue;
            endpoints[field].add(run[i - 1].point);
            endpoints[field].add(run[i].point);
        }
    }
    let first = 0, direction = 0;
    const fill = end => {
        if (!fillVisible || end <= first) return;
        const segment = run.slice(first, end + 1);
        if (!segment.some(({point}) => point.low !== point.high)) return;
        const upper = boundary(segment, "high"), lower = boundary(segment, "low");
        const [forward, backward] = direction > 0 ? [upper, lower] : [lower, upper];
        const path = polygonPath([...forward, ...backward.reverse()], axes);
        if (!path) return;
        fills.push(path);
        for (let i = 1; i < segment.length; i++) {
            const [a, b] = [segment[i - 1].point, segment[i].point];
            if ((a.low !== a.high || b.low !== b.high) && intersects(segment[i - 1].position, segment[i].position)) {
                filled.add(a);
                filled.add(b);
            }
        }
    };
    for (let i = 1; i < run.length; i++) {
        const next = Math.sign(run[i].position - run[i - 1].position);
        if (!next || direction && direction !== next) {
            fill(i - 1);
            first = next ? i - 1 : i;
        }
        direction = next;
    }
    fill(run.length - 1);
}

function draw(serie, {group, rect, project, observe, bounded}) {
    // Clip paths in the same mathematical space as the final projection, including logarithmic interpolation.
    const {scales, element, points, stroke, fill, radius} = serie, x = project(scales.x, true), y = project(scales.y, false);
    const axes = [x.domain ? geometryAxis(x, bounded) : pixelAxis, geometryAxis(y, bounded)], fills = [], lines = [];
    const isolated = new Set(), filled = new Set(), endpoints = {low: new Set(), high: new Set()};
    const lineVisible = element.line && stroke["stroke-width"] > 0, fillVisible = fill > 0;
    const mapX = bounded && x.boundedMap || x.map, mapY = bounded ? y.boundedMap : y.map;
    const intersects = (a, b) => {
        const first = x.domain ? mapX(a) : a, last = x.domain ? mapX(b) : b;
        return Math.max(first, last) > rect.x && Math.min(first, last) < rect.x + rect.width;
    };
    let run = [];
    const flush = () => {
        if (run.length === 1) isolated.add(run[0].point);
        else if (run.length) rangePaths(run, axes, fills, lines, filled, endpoints, fillVisible, lineVisible, intersects);
        run = [];
    };
    for (const point of points) {
        const position = point ? (x.domain ? point.x : x.map(point.x)) : NaN;
        if (Number.isFinite(position)) run.push({point, position});
        else flush();
    }
    flush();
    const area = fills.filter(Boolean).join(" "), boundaries = lines.filter(Boolean).join(" ");
    if (area) svgElement("path", {class: "area-fill range-area-fill", d: area, "fill-opacity": fill}, group);
    if (element.line && boundaries) svgElement("path", {class: "range-area-line", d: boundaries, ...stroke}, group);

    // A filled band has a source-position target. A boundary or marker targets its actual visible endpoint.
    for (const point of points) {
        if (!point) continue;
        const cx = mapX(point.x), low = mapY(point.low), high = mapY(point.high);
        if (!Number.isFinite(cx) || bounded && x.domain && (point.x < x.domain[0] || point.x > x.domain[1])) {
            observe?.(point, null);
            continue;
        }
        const mark = markPrimitives(group, rect, bounded);
        const sample = isolated.has(point) && lineVisible && low !== high;
        if (sample || filled.has(point)) mark.line(cx, low, cx, high, {class: "range-area-sample",
            "stroke-width": sample ? stroke["stroke-width"] : 1}, sample);
        for (const [field, cy] of [["low", low], ["high", high]]) {
            if (field === "high" && low === high && element.markers) continue;
            if (bounded && (point[field] < y.domain[0] || point[field] > y.domain[1])) continue;
            if (element.markers) mark.marker(cx, cy, radius);
            if (endpoints[field].has(point)) mark.line(cx, cy, cx, cy, stroke, false);
        }
        if (observe) observe(point, serie.paint.opacity === 0 ? null : compoundObservation(mark.primitives, {x: cx, y: mapY(point.coordinates.y)}, rect));
    }
}

function legend(serie) {
    return [{label: serie.label || serie.columnLabel(serie.element.fieldHigh), symbol(group, x, y, size) {
        svgElement("rect", {class: "range-area-symbol", x, y: y - size / 4, width: size, height: size / 2,
            "fill-opacity": serie.fill, ...serie.stroke}, group);
    }}];
}

export default {
    contract: {description: "Draws a band between authored lower and upper boundaries.", properties: {
        ...positionedProperties, fieldLow: positionField, fieldHigh: positionField, line: prop("boolean", true), markers: prop("boolean", false)
    }},
    controller: configuration("series", {className: "range-areas", structuredFields: true, present, prepare, draw, legend})
};
