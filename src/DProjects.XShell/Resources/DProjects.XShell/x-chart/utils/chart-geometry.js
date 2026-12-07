// Categorical projections enter path construction as existing pixel coordinates.
export const pixelAxis = {map: value => value};
export const geometryAxis = (axis, bounded) => bounded ? axis : {...axis, domain: null};
const samePoint = (a, b) => a && a[0] === b[0] && a[1] === b[1];

function logDifference(a, b) {
    const relative = (b - a) / a;
    return Math.abs(relative) < 0.5 ? Math.log1p(relative) : Math.log(b) - Math.log(a);
}

function fraction(axis, a, b, value) {
    // Work in the same mathematical space as the graphical projection.
    if (axis.type === "logarithmic") return logDifference(a, value) / logDifference(a, b);
    const span = b - a, offset = value - a;
    return Number.isFinite(span) && Number.isFinite(offset) ? offset / span : (value / 2 - a / 2) / (b / 2 - a / 2);
}

function interpolate(axis, a, b, t) {
    if (axis.type !== "logarithmic") return (1 - t) * a + t * b;
    const delta = t * logDifference(a, b);
    return Math.abs(delta) < 0.5 ? a + a * Math.expm1(delta) : Math.exp(Math.log(a) + delta);
}

export function intervalMidpoint(axis, a, b) {
    // Keep midpoints in the original range even for adjacent or extreme endpoints.
    const span = b - a;
    let middle;
    if (axis.type === "logarithmic") {
        const product = a * b;
        // Avoid overflow and loss of precision from a subnormal product.
        middle = product >= 2 ** -1022 && Number.isFinite(product) ? Math.sqrt(product) : Math.sqrt(a) * Math.sqrt(b);
    } else {
        middle = Number.isFinite(span) ? a + span / 2 : a / 2 + b / 2;
    }
    return Math.max(a, Math.min(b, middle));
}

function intersection(a, b, index, boundary, axes) {
    // Interpolate from the nearer endpoint to preserve intersections near representable extremes.
    let t = fraction(axes[index], a[index], b[index], boundary);
    if (t > 0.5) {
        [a, b] = [b, a];
        t = fraction(axes[index], a[index], b[index], boundary);
    }
    const point = [...a], cross = 1 - index;
    point[index] = boundary;
    point[cross] = interpolate(axes[cross], a[cross], b[cross], t);
    return point;
}

function clippingEdges(axes) {
    return axes.flatMap(({domain}, i) => domain ? [
        {i, bound: domain[0], inside: point => point[i] >= domain[0]},
        {i, bound: domain[1], inside: point => point[i] <= domain[1]}
    ] : []);
}

function command(point, axes) {
    return `${axes[0].map(point[0])},${axes[1].map(point[1])}`;
}

export function polylinePath(points, axes) {
    // Clip connecting segments before projecting. Clipped endpoints are private drawing geometry.
    const edges = clippingEdges(axes);
    if (!points.length) return "";
    if (!edges.length) return `M${points.map(point => command(point, axes)).join(" L")}`;
    const path = [];
    let previous;
    for (let i = 1; i < points.length; i++) {
        let a = points[i - 1], b = points[i];
        for (const {i, bound, inside} of edges) {
            const keepA = inside(a), keepB = inside(b);
            if (!keepA && !keepB) {
                a = null;
                break;
            }
            if (keepA !== keepB) {
                const cut = intersection(a, b, i, bound, axes);
                if (keepA) b = cut;
                else a = cut;
            }
        }
        if (a) {
            if (!samePoint(previous, a)) path.push("M" + command(a, axes));
            path.push("L" + command(b, axes));
        }
        previous = a && b;
    }
    return path.join(" ");
}

export function polygonPath(points, axes) {
    // Clip a fill contour against each bounded dimension before serializing its vertices.
    for (const {i, bound, inside} of clippingEdges(axes)) {
        if (!points.length) return "";
        const visible = [];
        let previous = points.at(-1), retained = inside(previous);
        for (const current of points) {
            const keep = inside(current);
            if (keep !== retained) visible.push(intersection(previous, current, i, bound, axes));
            if (keep) visible.push(current);
            previous = current;
            retained = keep;
        }
        points = visible;
    }
    return points.length > 2 ? `M${points.map(point => command(point, axes)).join(" L")} Z` : "";
}
