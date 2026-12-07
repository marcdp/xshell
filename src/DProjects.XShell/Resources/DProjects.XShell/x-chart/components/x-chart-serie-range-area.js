import {configuration, positionField, prop} from "../utils/chart-context.js";
import {intervalMidpoint, pixelAxis, polygonPath, polylinePath} from "../utils/chart-geometry.js";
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

function rangePaths(run, axes, fills, lines) {
    // Split fills at repeated positions and direction changes so each contour is monotone in X.
    const boundary = (points, field) => points.map(({position, point}) => [position, point[field]]);
    for (const field of ["low", "high"]) lines.push(polylinePath(boundary(run, field), axes));
    let first = 0, direction = 0;
    const fill = end => {
        if (end <= first) return;
        const segment = run.slice(first, end + 1);
        if (!segment.some(({point}) => point.low !== point.high)) return;
        const upper = boundary(segment, "high"), lower = boundary(segment, "low");
        const [forward, backward] = direction > 0 ? [upper, lower] : [lower, upper];
        fills.push(polygonPath([...forward, ...backward.reverse()], axes));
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

function draw(serie, {group, rect, project, observe}) {
    // Clip paths in the same mathematical space as the final projection, including logarithmic interpolation.
    const {scales, element, points, stroke, fill, radius} = serie, x = project(scales.x, true), y = project(scales.y, false);
    const axes = [x.domain ? x : pixelAxis, y], fills = [], lines = [], isolated = new Set();
    let run = [];
    const flush = () => {
        if (run.length === 1) isolated.add(run[0].point);
        else if (run.length) rangePaths(run, axes, fills, lines);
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

    // Interaction uses the visible vertical segment at each original row, not interpolated fill geometry.
    for (const point of points) {
        if (!point) continue;
        const cx = (x.boundedMap ?? x.map)(point.x), low = y.boundedMap(point.low), high = y.boundedMap(point.high);
        if (!Number.isFinite(cx)) {
            observe?.(point, null);
            continue;
        }
        const mark = markPrimitives(group, rect), single = isolated.has(point);
        mark.line(cx, low, cx, high, {class: "range-area-sample", "stroke-width": stroke["stroke-width"] || 1}, single && element.line);
        if (element.markers || single && element.line && low === high) {
            mark.marker(cx, low, radius);
            if (low !== high) mark.marker(cx, high, radius);
        }
        if (observe) observe(point, compoundObservation(mark.primitives, {x: cx, y: y.boundedMap(point.coordinates.y)}, rect));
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
