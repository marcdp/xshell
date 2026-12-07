import {pointObservation} from "./chart-observations.js";
import {color, length, svgElement} from "./svg.js";

export function circlePaint(style, prefix) {
    return {stroke: color(style, prefix + "-stroke"), "stroke-width": length(style, prefix + "-stroke-width", 1)};
}

export function drawCircles(serie, {group, rect, project, observe, bounded}, radiusFor, proximity) {
    // Keep source drawing order so the topmost overlapping circle wins an exact hit.
    const x = project(serie.scales.x, true), y = project(serie.scales.y, false);
    for (const point of serie.points) {
        if (point.excluded || point.x == null || point.y == null) continue;
        const radius = radiusFor(point);
        if (radius == null) continue;
        if (radius === 0) {
            observe?.(point, null);
            continue;
        }
        const marker = {cx: (bounded && x.boundedMap || x.map)(point.x), cy: (bounded && y.boundedMap || y.map)(point.y)};
        if (!Number.isFinite(marker.cx) || !Number.isFinite(marker.cy)) {
            observe?.(point, null);
            continue;
        }
        svgElement("circle", {...marker, r: radius, ...serie.circlePaint}, group);
        // A clipped circle can be hit only within its actual visible intersection.
        const {cx, cy} = marker;
        const whole = cx - radius >= rect.x && cx + radius <= rect.x + rect.width
            && cy - radius >= rect.y && cy + radius <= rect.y + rect.height;
        pointObservation(marker, rect, radius, observe, point, {proximity: proximity && whole, outline: true});
    }
}

export function circleLegend(label, paint, radius) {
    return [{label, symbol(group, x, y, size) {
        svgElement("circle", {cx: x + size / 2, cy: y, r: Math.min(radius, size / 2), fill: "currentColor", ...paint}, group);
    }}];
}

export function bubbleDomain(points, min, max) {
    // Automatic bounds include zero and widen to honor a lone floor above the data maximum.
    if ([min, max].some(value => value != null && (!Number.isFinite(value) || value < 0))) {
        throw new Error("Bubble size bounds must be finite nonnegative numbers.");
    }
    const low = min ?? 0;
    const high = max ?? points.reduce((largest, {size, x, y, excluded}) =>
        !excluded && size != null && x != null && y != null ? Math.max(largest, size) : largest, low);
    if (high < low) throw new Error("Bubble sizeMax must be greater than or equal to sizeMin.");
    return [low, high];
}

export function bubbleRadius(value, [low, high], minRadius, maxRadius) {
    // Interpolate squared radii. A collapsed positive domain uses the maximum radius.
    const ratio = high === low ? Number(high > 0) : (Math.max(low, Math.min(high, value)) - low) / (high - low);
    return Math.hypot(minRadius * Math.sqrt(1 - ratio), maxRadius * Math.sqrt(ratio));
}
