import {project} from "./chart-scales.js";
import {length, svgElement, svgText, fitText, fontSize, color} from "./svg.js";
import {sectorGeometry} from "./chart-radial.js";

export const turn = 2 * Math.PI;
export const radians = degrees => (degrees % 360) * (Math.PI / 180);
const epsilon = 8 * Number.EPSILON;
const wrap = angle => {
    const reduced = angle % turn;
    return reduced < 0 ? reduced + turn : reduced;
};

export function polarSettings(element) {
    // Normalize the angular origin without confusing a full sweep with zero degrees.
    const {startAngle = -90, sweepAngle = 360, clockwise = true} = element;
    if (!Number.isFinite(startAngle) || !Number.isFinite(sweepAngle) || !(sweepAngle > 0 && sweepAngle <= 360)) {
        throw new Error("Polar plots need a finite start angle and a sweep in (0, 360].");
    }
    const sweep = sweepAngle * (Math.PI / 180);
    if (!sweep) throw new Error("The polar sweep is too small to represent.");
    return {start: radians(startAngle), sweep, full: sweepAngle === 360, direction: clockwise ? 1 : -1,
        padding: length(getComputedStyle(element), "--x-chart-polar-padding", 6)};
}

export function angularProjection(scale, sweep, full) {
    // The full-circle point lattice has a distinct position for every category.
    const {domain, reverse, type} = scale;
    const count = domain.length;
    const circular = type === "point" && full;
    const base = project(scale, 0, sweep);
    const step = sweep / Math.max(1, count - Number(type === "point" && !full));
    const indices = scale.categorical && new Map(domain.map((value, i) => [value, reverse ? count - 1 - i : i]));
    const map = circular ? value => indices.has(value) ? indices.get(value) * step : NaN : base.map;
    return {
        ...base, map,
        invert(position) {
            if (!Number.isFinite(position)) return null;
            if (circular) {
                if (!count) return null;
                const index = wrap(position) / step, previous = Math.floor(index);
                const a = previous % count, b = (previous + 1) % count;
                const ordinal = i => reverse ? count - 1 - i : i;
                const fraction = index - previous;
                return domain[fraction < 0.5 - epsilon ? ordinal(a) : fraction > 0.5 + epsilon ? ordinal(b) : Math.min(ordinal(a), ordinal(b))];
            }
            // The directed origin is the canonical boundary, including reversed continuous projections.
            return base.invert(full && Math.abs(position - sweep) <= epsilon ? 0 : position);
        },
        slot(value, padded = false) {
            // Reference areas use whole slots. Series can apply the band's existing padding.
            const center = map(value);
            if (!Number.isFinite(center)) return null;
            if (count === 1 && type === "point") return [0, sweep];
            const half = padded && type === "band" ? base.bandwidth / 2 : step / 2;
            if (circular) return [center - half, center + half];
            return [Math.max(0, center - half), Math.min(sweep, center + half)];
        }
    };
}

export function polarContext(settings, rect, axes, context) {
    // Pass the same projection, radius and clip geometry to every layer in this plot.
    const {start, sweep, direction, full, padding} = settings;
    const radius = Math.max(0, Math.min(rect.width, rect.height) / 2);
    const measured = axes.map(axis => axis.measure(axis, {...context, radius}));
    const inset = Math.max(0, ...measured.map(item => item.inset));
    const outer = Math.max(0, radius - padding - inset), cx = rect.x + rect.width / 2, cy = rect.y + rect.height / 2;
    const angle = new Map(), radiusScales = new Map();
    const at = (offset, radial) => {
        const a = start + direction * offset;
        return {x: cx + radial * Math.cos(a), y: cy + radial * Math.sin(a)};
    };
    const polar = {
        rect, cx, cy, outer, start, sweep, direction, full, measured, at,
        project(scale, dimension) {
            const cache = dimension === "angle" ? angle : radiusScales;
            if (!cache.has(scale)) cache.set(scale, dimension === "angle" ? angularProjection(scale, sweep, full) : project(scale, 0, outer));
            return cache.get(scale);
        },
        coordinates({x, y}) {
            const dx = x - cx, dy = y - cy, radius = Math.hypot(dx, dy);
            if (!radius) return {angle: null, radius};
            const angle = wrap((Math.atan2(dy, dx) - start) * direction);
            return {angle: angle >= turn - epsilon ? 0 : angle, radius};
        },
        contains(x, y) {
            const point = polar.coordinates({x, y});
            return outer > 0 && point.radius <= outer + epsilon * Math.max(1, outer)
                && (full || point.angle == null || point.angle <= sweep + epsilon);
        },
        invert(scale, dimension, pointer) {
            const coordinate = polar.coordinates(pointer)[dimension];
            return coordinate == null ? null : polar.project(scale, dimension).invert(coordinate);
        },
        spoke(offset, from = 0, to = outer) {
            const a = at(offset, from), b = at(offset, to);
            return {x1: a.x, y1: a.y, x2: b.x, y2: b.y};
        },
        arc(radius, from = 0, to = sweep) {
            if (!(radius > 0 && to > from)) return "";
            const a = at(from, radius), b = at(to, radius), flag = Number(direction > 0);
            const arc = (end, large = 0) => `A${radius},${radius} 0 ${large},${flag} ${end.x},${end.y}`;
            return to - from >= turn - epsilon ? `M${a.x},${a.y} ${arc(at(from + Math.PI, radius))} ${arc(a)} Z`
                : `M${a.x},${a.y} ${arc(b, Number(to - from > Math.PI))}`;
        },
        sector(from, to, inner = 0, radius = outer) {
            return sectorGeometry({cx, cy, inner, outer: radius, start, direction, from, to, originHit: false}, rect);
        },
        clip(group) {
            if (full) svgElement("circle", {cx, cy, r: outer}, group);
            else svgElement("path", {d: polar.sector(0, sweep)?.path ?? ""}, group);
        }
    };
    return polar;
}

export function polarLine(polar, dimension, position, group, paint) {
    // Spokes and rings reuse the coordinate frame across guides and interaction overlays.
    if (!(polar.outer > 0) || !Number.isFinite(position)) return;
    if (dimension === "angle") svgElement("line", {...polar.spoke(position), ...paint}, group);
    else if (position > 0) svgElement("path", {d: polar.arc(position), fill: "none", ...paint}, group);
}

export function polarReferenceLabel({element, align, dimension}, {polar, group, rect, style, measureText}, position, role) {
    // Keep unrotated reference labels within the authored region where the clip permits.
    if (!element.label) return;
    const font = fontSize(style, `--x-chart-reference-${role}-label-font-size`);
    const factor = {start: 0.2, center: 0.5, end: 0.8}[align];
    const point = dimension === "angle" ? polar.at(position, polar.outer * factor) : polar.at(polar.sweep * factor, position);
    const text = fitText(element.label, Math.min(rect.width, polar.outer) - 4, value => measureText(value, font));
    if (text) svgText(group, {class: "reference-label", x: point.x, y: point.y, "text-anchor": "middle", "font-size": font,
        fill: color(style, `--x-chart-reference-${role}-label-color`)}, text);
}
