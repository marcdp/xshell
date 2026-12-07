import {configuration, positionField, scaledSeriesProperties} from "../utils/chart-context.js";
import {prepareFields} from "../utils/chart-data.js";
import {intervalMidpoint} from "../utils/chart-geometry.js";
import {compoundObservation, rectangleObservation} from "../utils/chart-observations.js";
import {markPrimitives} from "../utils/chart-interval-series.js";
import {color, length, opacity, svgElement} from "../utils/svg.js";

function present(serie) {
    // Validate cosmetic inset and paint without modifying the numerical interval.
    const {style} = serie;
    serie.inset = length(style, "--x-chart-histogram-inset", 0);
    serie.binPaint = {"fill-opacity": opacity(style, "--x-chart-histogram-opacity"),
        stroke: color(style, "--x-chart-histogram-stroke"), "stroke-width": length(style, "--x-chart-histogram-stroke-width", 1)};
}

function prepare(serie, context) {
    // Bind precomputed intervals and nonnegative magnitudes on continuous linear scales.
    const {element} = serie, x = context.scale(element.scaleX), y = context.scale(element.scaleY);
    if (x.type !== "linear" || y.type !== "linear") throw new Error("Histograms need linear X and Y scales.");
    serie.scales = {x, y};
    serie.label = element.label || serie.columnLabel(element.fieldValue);
    serie.points = prepareFields(serie, context, {from: x, to: x, value: y}).filter(Boolean);
    for (const point of serie.points) {
        const {from, to, value, rowIndex} = point;
        if (!(from < to) || value < 0) throw new Error(`Invalid histogram bin at row ${rowIndex}: expected from < to and value >= 0.`);
        point.coordinates = {x: intervalMidpoint(x, from, to), y: value};
        x.values.add(from);
        x.values.add(to);
        y.values.add(0);
        y.values.add(value);
    }

    // Sort only a private copy for overlap checks. Render and expose observations in source order.
    const sorted = serie.points.slice().sort((a, b) => a.from - b.from);
    for (let i = 1; i < sorted.length; i++) {
        if (sorted[i].from < sorted[i - 1].to) throw new Error(`Overlapping histogram bins at rows ${sorted[i - 1].rowIndex} and ${sorted[i].rowIndex}.`);
    }
}

function draw(serie, {group, rect, project, observe, bounded}) {
    // Let ordinary plot clipping act on the original rectangle. Restrict viewport geometry before drawing.
    const {scales, points, inset, binPaint} = serie, x = project(scales.x, true), y = project(scales.y, false);
    const mapX = bounded ? x.boundedMap : x.map, mapY = bounded ? y.boundedMap : y.map;
    const zero = mapY(0);
    for (const point of points) {
        const {from, to, value, coordinates} = point, a = mapX(from), b = mapX(to), end = mapY(value);
        const trim = Math.min(inset, Math.abs(b - a) / 2);
        const left = Math.min(a, b) + trim, right = Math.max(a, b) - trim;
        const mark = markPrimitives(group, rect, bounded);
        mark.box(left, zero, right, end, {class: "histogram-bin", ...binPaint});
        if (!observe) continue;
        const geometry = value === 0 && right > left ? rectangleObservation({x: left, y: zero, width: right - left, height: 0}, rect, 0, true)
            : compoundObservation(mark.primitives, {x: mapX(coordinates.x), y: zero / 2 + end / 2}, rect);
        observe(point, geometry);
    }
}

function legend(serie) {
    return [{label: serie.label || serie.columnLabel(serie.element.fieldValue), symbol(group, x, y, size) {
        svgElement("rect", {x, y: y - size / 3, width: size, height: size * 2 / 3, ...serie.binPaint}, group);
    }}];
}

export default {
    contract: {description: "Draws authored numerical bins and their supplied magnitudes.", properties: {
        ...scaledSeriesProperties, fieldFrom: positionField, fieldTo: positionField, fieldValue: positionField
    }},
    controller: configuration("series", {className: "histograms", structuredFields: true, intervalHeading: true, present, prepare, draw, legend})
};
