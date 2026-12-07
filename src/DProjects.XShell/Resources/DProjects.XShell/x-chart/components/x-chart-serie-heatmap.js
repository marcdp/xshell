import {configuration, positionField, prop, seriesProperties} from "../utils/chart-context.js";
import {prepareFields} from "../utils/chart-data.js";
import {colorDomain, colorMapping, heatmapColors} from "../utils/chart-color.js";
import {rectangleObservation} from "../utils/chart-observations.js";
import {color, length, opacity, svgElement} from "../utils/svg.js";

const numerical = {bindingLabel: "finite color values", parse(value) {
    if (!Number.isFinite(value)) throw new Error("Heatmap color values must be finite numbers.");
    return value;
}};

function present(serie) {
    // Resolve a single color ramp and cell paint per snapshot.
    const {style} = serie;
    serie.colors = heatmapColors(style);
    serie.inset = length(style, "--x-chart-heatmap-inset", 0);
    serie.cellPaint = {"fill-opacity": opacity(style, "--x-chart-heatmap-opacity"),
        stroke: color(style, "--x-chart-heatmap-stroke"), "stroke-width": length(style, "--x-chart-heatmap-stroke-width", 1)};
}

function prepare(serie, context) {
    // Retain eligible categories even when an authored cell has no numerical magnitude.
    const {element} = serie, x = context.scale(element.scaleX), y = context.scale(element.scaleY);
    if (x.type !== "band" || y.type !== "band") throw new Error("Heatmap needs band scales for X and Y.");
    serie.scales = {x, y};
    serie.label = element.label || serie.columnLabel(element.fieldValue);
    const cells = new Map();
    serie.points = prepareFields(serie, context, {x, y, value: numerical}, {keepMissing: true}).filter(point => {
        if (!point || point.x == null || point.y == null) return false;
        if (!cells.has(point.x)) cells.set(point.x, new Set());
        const row = cells.get(point.x);
        if (row.has(point.y)) throw new Error(`Duplicate heatmap cell at row ${point.rowIndex}.`);
        row.add(point.y);
        x.values.add(point.x);
        y.values.add(point.y);
        return point.value != null;
    });
    const domain = colorDomain(serie.points.map(point => point.value), element.colorMin, element.colorMax);
    serie.colorPresentation = {domain, label: serie.label, map: colorMapping(domain, serie.colors)};
}

function draw(serie, {group, rect, project, observe}) {
    // Use the same categorical bands as axes and interaction. Colors use the full-series domain.
    const x = project(serie.scales.x, true), y = project(serie.scales.y, false);
    const inset = Math.min(serie.inset, x.bandwidth / 2, y.bandwidth / 2);
    const width = x.bandwidth - inset * 2, height = y.bandwidth - inset * 2;
    for (const point of serie.points) {
        const cx = x.map(point.x), cy = y.map(point.y);
        if (!(Number.isFinite(cx) && Number.isFinite(cy) && width > 0 && height > 0)) {
            observe?.(point, null);
            continue;
        }
        const paint = serie.colorPresentation.map(point.value);
        const shape = {x: cx - width / 2, y: cy - height / 2, width, height};
        svgElement("rect", {class: "heatmap-cell", color: paint, ...shape, ...serie.cellPaint}, group);
        observe?.(point, rectangleObservation(shape, rect, 0), 0, {symbolPaint: {color: paint}});
    }
}

function legend(serie) {
    const {colorPresentation: colors} = serie;
    const paint = colors?.map(colors.domain?.[0] / 2 + colors.domain?.[1] / 2) ?? colorMapping(null, serie.colors)();
    return [{label: serie.label || serie.columnLabel(serie.element.fieldValue), paint: {...serie.paint, color: paint}, symbol(group, x, y, size) {
        svgElement("rect", {x, y: y - size / 2, width: size, height: size, ...serie.cellPaint}, group);
    }}];
}

export default {
    contract: {description: "Colors categorical cells using one authored numerical value per row.", properties: {
        ...seriesProperties, fieldValue: positionField, colorMin: prop("number", null), colorMax: prop("number", null)
    }},
    controller: configuration("series", {colorEncoded: true, className: "heatmap", structuredFields: true, present, prepare, draw, legend})
};
