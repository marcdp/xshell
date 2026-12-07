import {positionField, scaledSeriesProperties} from "./chart-context.js";
import {prepareFields} from "./chart-data.js";
import {compoundObservation} from "./chart-observations.js";
import {opacity, svgElement} from "./svg.js";

export const positionedProperties = {...scaledSeriesProperties, fieldX: positionField};

export function fractionStyle(style, name, fallback) {
    // Invalid and zero width ratios fall back to the component default.
    const value = opacity(style, name);
    return value > 0 ? value : fallback;
}

export function preparePositioned(serie, context, xTypes, fields, labelField, validate) {
    // Resolve only the two positioning scales, then bind all the source fields.
    const {element} = serie, x = context.scale(element.scaleX), y = context.scale(element.scaleY);
    if (!xTypes.includes(x.type) || !["linear", "logarithmic"].includes(y.type)) {
        throw new Error(`<${element.localName}> needs a ${xTypes.join(", ")} X scale and a linear or logarithmic Y scale.`);
    }
    serie.scales = {x, y};
    serie.points = prepareFields(serie, context, {x, ...Object.fromEntries(fields.map(field => [field, y]))});
    serie.label = element.label || serie.columnLabel(element[labelField]);
    for (const point of serie.points) {
        if (!point) continue;
        point.coordinates = {x: point.x, y: validate(point, y)};
        x.values.add(point.x);
        y.values.add(point.low);
        y.values.add(point.high);
    }
}

export function prepareMarkPositions(serie, ratio) {
    // Reject duplicate normalized summaries without touching source rows or stacking lanes.
    const positions = new Set();
    for (const point of serie.points) {
        if (!point) continue;
        if (positions.has(point.x)) throw new Error(`Duplicate position in <${serie.element.localName}> at row ${point.rowIndex}.`);
        positions.add(point.x);
    }
    serie.positionMark = {positions, ratio};
}

export function markPrimitives(group, rect) {
    // Clip axis-aligned lines and rectangles before creating SVG and recording their geometry.
    const primitives = [], right = rect.x + rect.width, bottom = rect.y + rect.height;
    const add = (tag, shape, paint, width) => {
        if (group) svgElement(tag, {...shape, ...paint}, group);
        primitives.push({tag, shape, width});
    };
    return {
        primitives,
        line(x1, y1, x2, y2, paint = {}, draw = true) {
            if (![x1, y1, x2, y2].every(Number.isFinite)) return;
            const x = Math.max(rect.x, Math.min(x1, x2)), y = Math.max(rect.y, Math.min(y1, y2));
            const endX = Math.min(right, Math.max(x1, x2)), endY = Math.min(bottom, Math.max(y1, y2));
            const width = paint["stroke-width"] ?? 1;
            if (endX < x || endY < y || !width) return;
            const shape = {x1: x, y1: y, x2: endX, y2: endY};
            if (draw) add("line", shape, paint, width);
            else primitives.push({tag: "line", shape, width});
        },
        box(x1, y1, x2, y2, paint) {
            const x = Math.max(rect.x, Math.min(x1, x2)), y = Math.max(rect.y, Math.min(y1, y2));
            const width = Math.min(right, Math.max(x1, x2)) - x, height = Math.min(bottom, Math.max(y1, y2)) - y;
            if (width > 0 && height > 0) add("rect", {x, y, width, height}, paint);
        },
        marker(cx, cy, r) {
            if (cx >= rect.x && cx <= right && cy >= rect.y && cy <= bottom && r > 0) add("circle", {cx, cy, r}, {});
        }
    };
}

export function drawPositionMarks(serie, {group, rect, project, observe}, drawMark) {
    // Project the same mathematical width through every viewport. Use bounded edges for finite geometry.
    const {scales, positionMark: {timeWidth, ratio}} = serie, x = project(scales.x, true), y = project(scales.y, false);
    const direction = scales.x.reverse ? -1 : 1;
    for (const point of serie.points) {
        if (!point) continue;
        const center = (x.boundedMap ?? x.map)(point.x);
        const at = fraction => x.boundedMap ? x.boundedMap(point.x, direction * fraction * timeWidth) : center + fraction * x.bandwidth * ratio;
        const left = at(-0.5), right = at(0.5);
        if (!Number.isFinite(center) || right < rect.x || left > rect.x + rect.width) {
            observe?.(point, null);
            continue;
        }
        const mark = markPrimitives(group, rect);
        drawMark(serie, point, {mark, at, center, left, right, y: value => y.boundedMap(value)});
        if (observe) observe(point, compoundObservation(mark.primitives, {x: center, y: y.boundedMap(point.coordinates.y)}, rect));
    }
}
