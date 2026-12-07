import {contains, pointSegmentDistance} from "./chart-observations.js";
import {quadraticPoint} from "./chart-network-layout.js";
import {svgElement} from "./svg.js";

export function filledPathObservation(node, shape, anchor, bounds) {
    // Query the actual SVG fill, not the bounding rectangle of the ribbon.
    return {anchor, hit: (x, y) => contains(bounds, x, y) && node.isPointInFill(new DOMPoint(x, y)),
        indicate(group, paint) {svgElement("path", {...shape, ...paint}, group);}};
}

export function quadraticDistance(pointer, {p0, p1, p2}) {
    // Subdivide in screen-space error units (0.25 CSS px); cap work for extreme transforms.
    const middle = (a, b) => ({x: (a.x + b.x) / 2, y: (a.y + b.y) / 2});
    const pending = [[p0, p1, p2, 0]];
    let best = Infinity;
    while (pending.length) {
        const [start, control, end, depth] = pending.pop(), chord = {x1: start.x, y1: start.y, x2: end.x, y2: end.y};
        if (depth >= 12 || pointSegmentDistance({...control, matrix: pointer.matrix}, chord) <= 0.5) {
            best = Math.min(best, pointSegmentDistance(pointer, chord));
        } else {
            const a = middle(start, control), b = middle(control, end), midpoint = middle(a, b);
            pending.push([start, a, midpoint, depth + 1], [midpoint, b, end, depth + 1]);
        }
    }
    return best;
}

export function curveObservation(curve, shape, stroke, arrow, bounds, width) {
    // Reject distant hits cheaply. The native stroke/arrow test still wins for visible wide marks.
    const {p0, p1, p2} = curve, points = [p0, p1, p2];
    const left = Math.min(p0.x, p1.x, p2.x), right = Math.max(p0.x, p1.x, p2.x);
    const top = Math.min(p0.y, p1.y, p2.y), bottom = Math.max(p0.y, p1.y, p2.y);
    const half = width / 2;
    return {anchor: quadraticPoint(curve, 0.5),
        hit(x, y) {
            if (!contains(bounds, x, y)) return false;
            const point = new DOMPoint(x, y);
            return Boolean(arrow?.isPointInFill(point) || x >= left - half && x <= right + half && y >= top - half && y <= bottom + half
                && stroke.isPointInStroke(point));
        },
        distance(pointer, tolerance) {
            if (!contains(bounds, pointer.x, pointer.y)) return Infinity;
            const {a, b, c, d} = pointer.matrix ?? {a: 1, b: 0, c: 0, d: 1};
            const xs = [], ys = [];
            for (const {x, y} of points) {
                const dx = x - pointer.x, dy = y - pointer.y;
                xs.push(a * dx + c * dy);
                ys.push(b * dx + d * dy);
            }
            const lower = Math.hypot(Math.max(0, Math.min(...xs), -Math.max(...xs)), Math.max(0, Math.min(...ys), -Math.max(...ys)));
            return lower > tolerance ? Infinity : quadraticDistance(pointer, curve);
        },
        indicate(group, paint) {svgElement("path", {...shape, ...paint}, group);}};
}
