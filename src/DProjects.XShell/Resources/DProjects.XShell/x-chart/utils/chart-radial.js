import {commonSeriesProperties, configuration, prop} from "./chart-context.js";
import {categoryField, magnitudeField, readField, readMagnitude} from "./chart-data.js";
import {contains} from "./chart-observations.js";
import {color, length, svgElement} from "./svg.js";

const turn = Math.PI * 2;
const primitiveCategory = value => ["string", "boolean"].includes(typeof value) || Number.isFinite(value);
const position = (cx, cy, radius, angle) => [cx + radius * Math.cos(angle), cy + radius * Math.sin(angle)];
const categoryLabel = value => String(value).trim() ? String(value) : JSON.stringify(value);

const properties = {...commonSeriesProperties, fieldCategory: prop("string", "", {required: true}), fieldValue: prop("string", "", {required: true}),
    startAngle: prop("number", -90), clockwise: prop("boolean", true), hiddenCategories: prop("array", [], {attributeParser: "json"})};

export function radialSeries(description, doughnut = false) {
    // Both series own the same radial protocol. Only doughnuts expose an inner radius.
    return {
        contract: {description, properties: doughnut ? {...properties, innerRadius: prop("number", 0.6)} : properties},
        controller: configuration("series", {coordinate: "none", className: "radial", prepareHidden: true, prepare, draw, legend})
    };
}

function prepare(serie, {rows, bind, categoryPalette}) {
    // Validate the radial settings and retain categories even when they have zero angular weight.
    const {element, style} = serie;
    const {fieldCategory, fieldValue, startAngle, clockwise, innerRadius = 0} = element;
    const hiddenCategories = element.hiddenCategories ?? [];
    if (!Number.isFinite(startAngle)) throw new Error("Radial startAngle must be finite.");
    if (!Number.isFinite(innerRadius) || innerRadius < 0 || innerRadius >= 1) throw new Error("Doughnut innerRadius must be in [0, 1).");
    if (!Array.isArray(hiddenCategories) || !hiddenCategories.every(primitiveCategory)) {
        throw new Error("Radial hiddenCategories must contain strings, finite numbers or booleans.");
    }
    serie.start = (startAngle % 360) * (Math.PI / 180);
    serie.direction = clockwise ? 1 : -1;
    serie.innerRadius = innerRadius;
    serie.padding = length(style, "--x-chart-pie-padding", 4);
    serie.sectorPaint = {stroke: color(style, "--x-chart-pie-stroke"), "stroke-width": length(style, "--x-chart-pie-stroke-width", 1)};
    const columns = serie.columns = {category: bind(fieldCategory, categoryField), value: bind(fieldValue, magnitudeField)};
    const seen = new Set(), hidden = new Set(hiddenCategories);
    serie.points = [];
    for (const [rowIndex, row] of rows.entries()) {
        const category = readField(row, columns.category), value = readMagnitude(row, columns.value);
        if (category == null) continue;
        if (!primitiveCategory(category)) throw new Error(`Field '${fieldCategory}' needs primitive category values.`);
        if (seen.has(category)) throw new Error(`Duplicate radial category ${JSON.stringify(category)} in '${element.name || element.localName}'.`);
        seen.add(category);
        if (value != null) serie.points.push({category, value, row, rowIndex, hidden: hidden.has(category)});
    }
    if (serie.table) {
        const palette = categoryPalette(seen);
        for (const point of serie.points) point.paint = {...serie.paint, "data-palette": palette.get(point.category)};
    }
}

export function radialSectors(points) {
    // Normalize before summing so multiple values near Number.MAX_VALUE remain usable.
    const positive = points.filter(point => !point.hidden && point.value > 0);
    const max = positive.reduce((largest, {value}) => Math.max(largest, value), 0);
    const weights = positive.map(point => point.value / max);
    let total = 0, error = 0;
    const cumulative = weights.map(weight => {
        const adjusted = weight - error, next = total + adjusted;
        error = (next - total) - adjusted;
        return total = next;
    });
    let from = 0;
    return positive.map((point, index) => {
        const to = index === positive.length - 1 ? turn : Math.max(from, Math.min(turn, turn * (cumulative[index] / total)));
        const sector = {point, from, to, share: weights[index] / total};
        from = to;
        return sector;
    });
}

export function sectorGeometry({cx, cy, outer, inner, start, direction, from, to, originHit = true}, bounds) {
    // Build both paths and hit tests from the same angular interval.
    const sweep = to - from;
    if (!(outer > 0 && inner < outer && sweep > 0)) return null;
    const full = sweep >= turn, low = start + direction * from, high = start + direction * to, flag = Number(direction > 0);
    const at = (radius, angle) => position(cx, cy, radius, angle).join(",");
    const arc = (radius, angle, large, forward) => `A${radius},${radius} 0 ${large},${forward} ${at(radius, angle)}`;
    const loop = (radius, forward) => `M${at(radius, low)} ${arc(radius, low + Math.PI, 0, forward)} ${arc(radius, low, 0, forward)} Z`;
    const large = Number(sweep > Math.PI);
    const path = full ? loop(outer, flag) + (inner ? " " + loop(inner, 1 - flag) : "")
        : `M${at(outer, low)} ${arc(outer, high, large, flag)} ${inner ? `L${at(inner, high)} ${arc(inner, low, large, 1 - flag)}` : `L${cx},${cy}`} Z`;
    const [x, y] = position(cx, cy, (inner + outer) / 2, low + direction * sweep / 2);
    return {
        path, anchor: {x, y},
        hit(x, y) {
            if (!contains(bounds, x, y)) return false;
            const dx = x - cx, dy = y - cy, radius = Math.hypot(dx, dy);
            if (radius < inner || radius > outer) return false;
            // The center has no angular position. Proportional pies assign their shared center to the first sector.
            if (!radius) return originHit && from === 0;
            if (full) return true;
            const delta = ((Math.atan2(dy, dx) - start) * direction) % turn;
            const angle = delta < 0 ? delta + turn : delta;
            const epsilon = 8 * Number.EPSILON;
            const offset = angle >= turn - epsilon ? 0 : angle;
            return (offset >= from || Math.abs(offset - from) <= epsilon) && offset < to && Math.abs(offset - to) > epsilon;
        },
        indicate(group, paint) {
            svgElement("path", {d: path, ...paint}, group);
        }
    };
}

function draw(serie, {group, rect, observe}) {
    // The allocated rectangle alone determines the position and size of the distribution.
    const {x, y, width, height} = rect, outer = Math.min(width, height) / 2 - serie.padding;
    const cx = x + width / 2, cy = y + height / 2, inner = outer * serie.innerRadius;
    const indexes = new Map(serie.points.map((point, index) => [point, index]));
    for (const {point, from, to, share} of radialSectors(serie.points)) {
        const geometry = sectorGeometry({cx, cy, outer, inner, start: serie.start, direction: serie.direction, from, to}, rect);
        if (!geometry) continue;
        svgElement("path", {class: "series-paint sector", ...point.paint, opacity: null, d: geometry.path, ...serie.sectorPaint}, group);
        observe?.(point, geometry, indexes.get(point), {heading: categoryLabel(point.category), omitField: "category", share});
    }
}

function legend(serie) {
    // Read and update the public property on interaction. Category identity is independent of entry order.
    return serie.points.map(point => ({
        category: point.category, label: categoryLabel(point.category), hidden: point.hidden, paint: point.paint,
        toggle() {
            const {element} = serie;
            const categories = new Set(element.hiddenCategories), visible = categories.delete(point.category);
            if (!visible) categories.add(point.category);
            element.hiddenCategories = [...categories];
            return visible;
        },
        symbol(group, x, y, size) {
            svgElement("rect", {x, y: y - size / 3, width: size, height: size * 2 / 3, ...serie.sectorPaint}, group);
        }
    }));
}
