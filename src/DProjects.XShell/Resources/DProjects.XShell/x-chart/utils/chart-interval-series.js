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

export function markPrimitives(group, rect, bounded) {
    // Track the visible part independently of the shape sent to SVG.
    const primitives = [], right = rect.x + rect.width, bottom = rect.y + rect.height;
    const add = (tag, shape, visible, paint, width, draw = true) => {
        if (group && draw && (!bounded || visible)) svgElement(tag, {...(bounded ? visible : shape), ...paint}, group);
        if (visible) primitives.push({tag, shape: visible, width});
    };
    return {
        primitives,
        line(x1, y1, x2, y2, paint = {}, draw = true) {
            if (![x1, y1, x2, y2].every(Number.isFinite)) return;
            const shape = {x1: Math.min(x1, x2), y1: Math.min(y1, y2), x2: Math.max(x1, x2), y2: Math.max(y1, y2)};
            const visible = {x1: Math.max(rect.x, shape.x1), y1: Math.max(rect.y, shape.y1),
                x2: Math.min(right, shape.x2), y2: Math.min(bottom, shape.y2)};
            const width = paint["stroke-width"] ?? 1;
            if (width > 0) add("line", shape, visible.x1 <= visible.x2 && visible.y1 <= visible.y2 ? visible : null, paint, width, draw);
        },
        box(x1, y1, x2, y2, paint) {
            const x = Math.min(x1, x2), y = Math.min(y1, y2), endX = Math.max(x1, x2), endY = Math.max(y1, y2);
            const shape = {x, y, width: endX - x, height: endY - y};
            const vx = Math.max(rect.x, x), vy = Math.max(rect.y, y);
            const visible = {x: vx, y: vy, width: Math.min(right, endX) - vx, height: Math.min(bottom, endY) - vy};
            if ((!bounded && !Object.values(shape).every(Number.isFinite)) || !(shape.width > 0 && shape.height > 0)) return;
            add("rect", shape, visible.width > 0 && visible.height > 0 ? visible : null, paint);
        },
        marker(cx, cy, r) {
            if (!(r > 0) || !Number.isFinite(cx) || !Number.isFinite(cy)) return;
            const shape = {cx, cy, r};
            const dx = Math.max(0, rect.x - cx, cx - right), dy = Math.max(0, rect.y - cy, cy - bottom);
            add("circle", shape, Math.hypot(dx, dy) <= r ? shape : null, {});
        }
    };
}

export function drawPositionMarks(serie, {group, rect, project, observe, bounded}, drawMark) {
    // Keep full mathematical widths, bounding only the projection into a restricted viewport.
    const {scales, positionMark: {timeWidth, ratio}} = serie, x = project(scales.x, true), y = project(scales.y, false);
    const direction = scales.x.reverse ? -1 : 1, mapX = bounded && x.boundedMap || x.map, mapY = bounded ? y.boundedMap : y.map;
    for (const point of serie.points) {
        if (!point) continue;
        const center = mapX(point.x);
        const at = fraction => x.mapOffset ? (bounded ? x.boundedMap : x.mapOffset)(point.x, direction * fraction * timeWidth)
            : center + fraction * x.bandwidth * ratio;
        const left = at(-0.5), right = at(0.5);
        if (!Number.isFinite(center) || bounded && (right < rect.x || left > rect.x + rect.width)) {
            observe?.(point, null);
            continue;
        }
        const mark = markPrimitives(group, rect, bounded);
        drawMark(serie, point, {mark, at, center, left, right, y: mapY});
        if (observe) observe(point, compoundObservation(mark.primitives, {x: center, y: mapY(point.coordinates.y)}, rect));
    }
}
