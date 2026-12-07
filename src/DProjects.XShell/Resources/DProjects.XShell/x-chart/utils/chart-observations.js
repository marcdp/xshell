import {svgElement} from "./svg.js";
import {inDomain} from "./chart-references.js";

export function contains(rect, x, y) {
    return x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height;
}

const identityMatrix = {a: 1, b: 0, c: 0, d: 1};
const clamp = (value, a, b) => Math.max(a, Math.min(b, value));

export function pointSegmentDistance(pointer, {x1, y1, x2, y2}) {
    // Project the relative vectors to CSS pixels before measuring the closest point.
    const {x, y, matrix: {a, b, c, d} = identityMatrix} = pointer;
    const dx = x2 - x1, dy = y2 - y1, px = x - x1, py = y - y1;
    const sx = a * dx + c * dy, sy = b * dx + d * dy, tx = a * px + c * py, ty = b * px + d * py;
    const length = Math.hypot(sx, sy);
    const offset = length ? clamp(tx * (sx / length) + ty * (sy / length), 0, length) / length : 0;
    return Math.hypot(tx - offset * sx, ty - offset * sy);
}

function rectangleEdges({x, y, width, height}) {
    return [{x1: x, y1: y, x2: x + width, y2: y}, {x1: x + width, y1: y, x2: x + width, y2: y + height},
        {x1: x, y1: y + height, x2: x + width, y2: y + height}, {x1: x, y1: y, x2: x, y2: y + height}];
}

function exactStrokeDistance({x1, x2, y1, y2}, width, {a, b, c, d} = identityMatrix) {
    // Measure stroke thickness along its transformed normal, with bounded tolerance for hairlines.
    const dx = x2 - x1, dy = y2 - y1, length = Math.hypot(dx, dy);
    const transformed = Math.hypot(a * dx + c * dy, b * dx + d * dy);
    const normal = transformed ? Math.abs(a * d - b * c) * length / transformed : 1;
    return Math.min(2, Math.max(0.5, width * normal / 2));
}

export function compoundObservation(primitives, preferred, bounds) {
    // Primitives describe visible geometry. Choose the closest visible point to the representative projection.
    if (!primitives.length) return null;
    const parts = primitives.map(({tag, shape, width}) => ({
        tag, shape, width, edges: tag === "rect" ? rectangleEdges(shape) : null,
        anchor: tag === "rect" ? {x: clamp(preferred.x, shape.x, shape.x + shape.width), y: clamp(preferred.y, shape.y, shape.y + shape.height)}
            : tag === "circle" ? {x: clamp(shape.cx, bounds.x, bounds.x + bounds.width), y: clamp(shape.cy, bounds.y, bounds.y + bounds.height)}
            : {x: clamp(preferred.x, Math.min(shape.x1, shape.x2), Math.max(shape.x1, shape.x2)),
                y: clamp(preferred.y, Math.min(shape.y1, shape.y2), Math.max(shape.y1, shape.y2))}
    }));
    const distanceToAnchor = ({x, y}) => Math.hypot(x - preferred.x, y - preferred.y);
    const anchor = parts.reduce((best, part) => distanceToAnchor(part.anchor) < distanceToAnchor(best) ? part.anchor : best, parts[0].anchor);
    return {
        anchor,
        hit(x, y, matrix) {
            if (!contains(bounds, x, y)) return false;
            return parts.some(({tag, shape, width}) => tag === "rect" ? contains(shape, x, y)
                : tag === "circle" ? Math.hypot(x - shape.cx, y - shape.cy) <= shape.r
                : pointSegmentDistance({x, y, matrix}, shape) <= exactStrokeDistance(shape, width, matrix));
        },
        distance(pointer) {
            return Math.min(...parts.map(({tag, shape, edges}) => tag === "rect" ? Math.min(...edges.map(edge => pointSegmentDistance(pointer, edge)))
                : tag === "circle" ? pointSegmentDistance(pointer, {x1: shape.cx, y1: shape.cy, x2: shape.cx, y2: shape.cy})
                : pointSegmentDistance(pointer, shape)));
        },
        indicate(group, paint) {
            for (const {tag, shape} of parts) svgElement(tag, {...shape, ...paint}, group);
        }
    };
}

export function rectangleObservation(rect, bounds, radius, zero = false) {
    // Keep the original corners for hit testing and the visible intersection for positioning.
    const x = Math.max(rect.x, bounds.x), y = Math.max(rect.y, bounds.y);
    const width = Math.min(rect.x + rect.width, bounds.x + bounds.width) - x;
    const height = Math.min(rect.y + rect.height, bounds.y + bounds.height) - y;
    if (zero) {
        // Include boundary contacts and anchor at the midpoint of the actual intersection.
        if (width < 0 || height < 0) return null;
        const anchor = {x: x + width / 2, y: y + height / 2};
        return {anchor, indicate(group, paint, size) {
            svgElement("circle", {cx: anchor.x, cy: anchor.y, r: size, ...paint}, group);
        }};
    }
    if (!(width > 0 && height > 0)) return null;
    const rx = Math.min(radius, rect.width / 2), ry = Math.min(radius, rect.height / 2);
    const hit = (x, y) => {
        if (!contains(bounds, x, y) || !contains(rect, x, y)) return false;
        if (!rx || !ry) return true;
        const dx = Math.max(0, rect.x + rx - x, x - (rect.x + rect.width - rx));
        const dy = Math.max(0, rect.y + ry - y, y - (rect.y + rect.height - ry));
        return (dx / rx) ** 2 + (dy / ry) ** 2 <= 1;
    };
    const middle = {x: x + width / 2, y: y + height / 2};
    const anchor = hit(middle.x, middle.y) ? middle : {
        x: Math.max(x, Math.min(x + width, rect.x + rect.width / 2)),
        y: Math.max(y, Math.min(y + height, rect.y + rect.height / 2))
    };
    if (!hit(anchor.x, anchor.y)) return null;
    return {
        anchor, hit,
        indicate(group, paint) {
            svgElement("rect", {...rect, rx: radius, ...paint}, group);
        }
    };
}

export function pointObservation({cx, cy}, rect, radius, observe, point, {proximity = true, outline = false} = {}) {
    // Keep source observations independently of whether their marker intersects the plot.
    if (!observe) return;
    const x = Math.max(rect.x, Math.min(rect.x + rect.width, cx));
    const y = Math.max(rect.y, Math.min(rect.y + rect.height, cy));
    if (Math.hypot(x - cx, y - cy) > radius) {
        observe(point, null);
        return;
    }
    observe(point, {
        anchor: {x, y},
        hit: (x, y) => radius > 0 && contains(rect, x, y) && Math.hypot(x - cx, y - cy) <= radius,
        distance: proximity ? ({x, y, matrix}) => {
            const dx = x - cx, dy = y - cy;
            return Math.hypot(matrix.a * dx + matrix.c * dy, matrix.b * dx + matrix.d * dy);
        } : null,
        indicate(group, paint, size) {
            svgElement("circle", {cx, cy, r: outline ? radius : size, ...paint}, group);
        }
    });
}

export function graphicalHit(observations, pointer, tolerance) {
    // Exact marks beat proximity. Later marks win ties in the SVG drawing order.
    let nearest = null, distance = Infinity;
    for (let i = observations.length - 1; i >= 0; i--) {
        const observation = observations[i], {geometry} = observation;
        if (!geometry?.anchor) continue;
        if (geometry.hit?.(pointer.x, pointer.y, pointer.matrix)) return observation;
        const d = geometry.distance?.(pointer, tolerance);
        if (d <= tolerance && d < distance) {
            distance = d;
            nearest = observation;
        }
    }
    return nearest;
}

export function identifier(plot, series, table, rowIndex) {
    return JSON.stringify([plot, series, table, rowIndex]);
}

export function observationDescriptor(observation) {
    // Application code receives fresh JSON snapshots, including nested row values.
    const {region: {plot}, serie, table, row, rowIndex, values, normalizedValues, kind} = observation;
    return JSON.parse(JSON.stringify({plot: plot.id, series: serie.id, table, rowIndex, row, values, normalizedValues, kind}));
}

export function contributeObservation(region, serie, point, geometry, presentationIndex = 0, presentation) {
    // Data fields and optional geometry are independent. The series can also supply snapshot presentation.
    if (serie.paint?.opacity === 0) geometry = null;
    const source = point.observationSource ?? point, {row, rowIndex, kind} = source;
    const table = (source.table ?? serie.table).name, columns = source.columns ?? serie.columns;
    const dimensions = Object.keys(columns);
    const values = Object.fromEntries(dimensions.map(key => [key, Object.hasOwn(row, columns[key].name) ? row[columns[key].name] : undefined]));
    const normalizedValues = source.normalizedValues ?? Object.fromEntries(dimensions.map(key => [key, point[key]]));
    const entry = serie.legendEntries?.[presentationIndex];
    const observation = {region, serie, table, row, rowIndex, kind, columns, values, normalizedValues, geometry, presentation,
        coordinates: kind ? {} : point.coordinates ?? normalizedValues,
        symbol: entry && presentation?.symbolPaint ? {...entry, symbolClass: presentation.symbolClass, paint: {...entry.paint, ...presentation.symbolPaint}} : entry,
        key: JSON.stringify([serie.identity, table, rowIndex]),
        address: identifier(region.plot.id, serie.id, table, rowIndex)};
    region.observations.push(observation);
}

export function scaleCoordinate(observation, dimension) {
    return (observation?.coordinates ?? observation?.normalizedValues)?.[dimension];
}

export function indexObservations(region) {
    // Index by resolved scale and dimension, then by series to keep nearest matches independent.
    const indexes = new Map();
    for (const observation of region.observations) {
        const {scales} = observation.serie;
        for (const [dimension, scale] of Object.entries(scales)) {
            const value = scaleCoordinate(observation, dimension);
            if (!scale || value == null || !inDomain(scale, value)) continue;
            if (!indexes.has(scale)) indexes.set(scale, new Map());
            const directions = indexes.get(scale);
            if (!directions.has(dimension)) directions.set(dimension, new Map());
            const series = directions.get(dimension);
            if (!series.has(observation.serie)) series.set(observation.serie, {exact: new Map()});
            const {exact} = series.get(observation.serie);
            if (!exact.has(value)) exact.set(value, []);
            exact.get(value).push(observation);
        }
    }
    for (const [scale, directions] of indexes) {
        if (scale.categorical) continue;
        for (const series of directions.values()) {
            for (const index of series.values()) index.sorted = [...index.exact.keys()].sort((a, b) => a - b);
        }
    }
    return indexes;
}

export function activateScale(region, {scale, dimension}, pointer, observation, scope) {
    // Categories retain their inversion semantics, including empty categories and reversed ranges.
    const hit = scaleCoordinate(observation, dimension);
    if (hit != null && observation.serie.scales[dimension] === scale && inDomain(scale, hit)) return hit;
    if (region.polar) return activatePolar(region.polar, scale, dimension, pointer, scope);
    const projection = region.project(scale, dimension === "x"), position = pointer[dimension];
    if (scale.categorical) return projection.invert(position);

    // Search the neighbors around the pointer in the active plot's final projected range.
    const ascending = projection.map(scale.domain[0]) <= projection.map(scale.domain[1]);
    const cssScale = dimensionCssScale(pointer, dimension), limit = 12, epsilon = 1e-9;
    let active = null, distance = Infinity;
    for (const target of scope) {
        for (const {sorted} of target.indexes?.get(scale)?.get(dimension)?.values() ?? []) {
            const before = (value, coordinate) => ascending ? projection.map(value) < coordinate : projection.map(value) > coordinate;
            const index = lowerBound(sorted, value => before(value, position));
            let prior = index - 1;
            // Distinct domain values can collapse to one projected pixel coordinate at extreme scales.
            if (prior > 0 && projection.map(sorted[prior]) === projection.map(sorted[prior - 1])) {
                const coordinate = projection.map(sorted[prior]);
                prior = lowerBound(sorted, value => before(value, coordinate));
            }
            for (const value of [sorted[prior], sorted[index]]) {
                if (value === undefined) continue;
                const delta = Math.abs(projection.map(value) - position) * cssScale;
                if (delta <= limit && (delta < distance - epsilon || (Math.abs(delta - distance) <= epsilon && value < active))) {
                    active = value;
                    distance = delta;
                }
            }
        }
    }
    return active;
}

function polarDistance(polar, dimension, a, b, anchor, {a: m11, b: m21, c: m12, d: m22} = identityMatrix) {
    // Compare points along the actual pointer radius or direction in transformed CSS pixels.
    if (dimension === "angle" && !polar.full && Math.abs(a - b) > Math.PI) return Infinity;
    const first = dimension === "angle" ? polar.at(a, anchor.radius) : polar.at(anchor.angle ?? 0, a);
    const last = dimension === "angle" ? polar.at(b, anchor.radius) : polar.at(anchor.angle ?? 0, b);
    const dx = first.x - last.x, dy = first.y - last.y;
    return Math.hypot(m11 * dx + m12 * dy, m21 * dx + m22 * dy);
}

function polarNeighbors(sorted, projection, position, circular) {
    // Compare neighbors in projection order and include the two ends of the circular seam.
    const ascending = projection.map(sorted[0]) <= projection.map(sorted.at(-1));
    const i = lowerBound(sorted, value => ascending ? projection.map(value) < position : projection.map(value) > position);
    const adjacent = [sorted[i - 1], sorted[i]];
    if (circular) adjacent.push(sorted[0], sorted.at(-1));
    return adjacent.filter(value => value !== undefined);
}

function polarCandidates(sorted, projection, position, circular, dimension, matrix = identityMatrix) {
    // Angular neighbors are sufficient only when the linear transform maps circles to circles.
    const {a, b, c, d} = matrix, first = Math.hypot(a, b), second = Math.hypot(c, d);
    const epsilon = 8 * Number.EPSILON;
    const similarity = first > 0 && second > 0 && Math.abs(first - second) <= epsilon * Math.max(first, second)
        && Math.abs((a / first) * (c / second) + (b / first) * (d / second)) <= epsilon;
    return dimension === "angle" && !similarity ? sorted : polarNeighbors(sorted, projection, position, circular);
}

function activatePolar(polar, scale, dimension, pointer, scope) {
    const anchor = polar.coordinates(pointer), position = anchor[dimension];
    if (position == null) return null;
    const projection = polar.project(scale, dimension);
    if (scale.categorical) return projection.invert(position);
    const canonical = projection.invert(position);
    let best = null, distance = Infinity;
    for (const target of scope) {
        for (const {sorted} of target.indexes?.get(scale)?.get(dimension)?.values() ?? []) {
            for (const candidate of polarCandidates(sorted, projection, position, polar.full && dimension === "angle", dimension, pointer.matrix)) {
                const delta = polarDistance(polar, dimension, projection.map(candidate), position, anchor, pointer.matrix);
                const tie = Math.abs(delta - distance) <= 1e-9;
                if (delta <= 12 && (delta < distance - 1e-9 || tie && (candidate === canonical || best !== canonical && candidate < best))) {
                    best = candidate;
                    distance = delta;
                }
            }
        }
    }
    return best;
}

export function dimensionCssScale({matrix}, dimension) {
    const {a, b, c, d} = matrix ?? {a: 1, b: 0, c: 0, d: 1};
    return dimension === "x" ? Math.hypot(a, b) : Math.hypot(c, d);
}

export function matchingObservations(region, {scale, dimension, match, tolerance}, value, cssScale) {
    // Categories match the inverted category. Continuous nearest matching uses a finite local window.
    if (value == null || !inDomain(scale, value)) return [];
    const series = region.indexes.get(scale)?.get(dimension);
    if (!series) return [];
    const polar = region.polar;
    const project = polar ? polar.project(scale, dimension) : region.project(scale, dimension === "x");
    const matches = [];
    for (const {exact, sorted} of series.values()) {
        if (exact.has(value)) matches.push(...exact.get(value));
        else if (match === "nearest" && sorted?.length) {
            if (polar) {
                const position = project.map(value), circular = polar.full && dimension === "angle";
                const source = cssScale.source, pointer = cssScale.pointer, anchor = source.coordinates(pointer);
                if (dimension === "angle" && tolerance == null && anchor.angle == null) continue;
                anchor.radius *= polar.outer / (source.outer || 1);
                const distance = item => {
                    if (tolerance == null) return polarDistance(polar, dimension, project.map(item), position, anchor, pointer.matrix);
                    if (!circular) return Math.abs(item - value);
                    // Scale the subtraction to preserve the period at the finite numerical limits.
                    const [lo, hi] = scale.domain, half = Math.abs(item / 2 - value / 2);
                    return 2 * Math.min(half, Math.abs(hi / 2 - lo / 2 - half));
                };
                let nearest, best = Infinity;
                const graphical = tolerance == null, limit = tolerance ?? 12, epsilon = graphical ? 1e-9 : 0;
                const candidates = graphical ? polarCandidates(sorted, project, position, circular, dimension, pointer.matrix)
                    : polarNeighbors(sorted, project, position, circular);
                for (const item of candidates) {
                    const d = distance(item);
                    if (d <= limit && (d < best - epsilon || Math.abs(d - best) <= epsilon && item < nearest)) {
                        nearest = item;
                        best = d;
                    }
                }
                if (nearest !== undefined) matches.push(...exact.get(nearest));
            } else {
                const nearest = closest(sorted, value);
                const allowed = tolerance == null ? Math.abs(project.map(nearest) - project.map(value)) * cssScale <= 12
                    : Math.abs(nearest - value) <= tolerance;
                if (allowed) matches.push(...exact.get(nearest));
            }
        }
    }
    return matches;
}

function closest(sorted, value) {
    // Compare neighbors in mathematical units and prefer the smaller value on an exact tie.
    const index = lowerBound(sorted, item => item < value);
    if (index === sorted.length) return sorted[index - 1];
    return index && value - sorted[index - 1] <= sorted[index] - value ? sorted[index - 1] : sorted[index];
}

function lowerBound(sorted, before) {
    let low = 0, high = sorted.length;
    while (low < high) {
        const middle = Math.floor((low + high) / 2);
        if (before(sorted[middle])) low = middle + 1;
        else high = middle;
    }
    return low;
}
