import {svgElement} from "./svg.js";
import {inDomain} from "./chart-references.js";

export function contains(rect, x, y) {
    return x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height;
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

export function pointObservation({cx, cy}, rect, radius, observe, point, {retain = false, proximity = true, outline = false} = {}) {
    // A clipped marker can still be hit if its visible edge intersects the plot.
    if (!observe) return;
    const x = Math.max(rect.x, Math.min(rect.x + rect.width, cx));
    const y = Math.max(rect.y, Math.min(rect.y + rect.height, cy));
    if (Math.hypot(x - cx, y - cy) > radius) {
        if (retain) observe(point, null);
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
        if (geometry.hit?.(pointer.x, pointer.y)) return observation;
        const d = geometry.distance?.(pointer);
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
    const {region: {plot}, serie, table, row, rowIndex, values, normalizedValues} = observation;
    return JSON.parse(JSON.stringify({plot: plot.id, series: serie.id, table, rowIndex, row, values, normalizedValues}));
}

export function contributeObservation(region, serie, point, geometry, presentationIndex = 0, presentation) {
    // Data fields and optional geometry are independent. The series can also supply snapshot presentation.
    const {row, rowIndex} = point, table = serie.table.name;
    const dimensions = Object.keys(serie.columns);
    const values = Object.fromEntries(dimensions.map(key => [key, row[serie.columns[key].name]]));
    const normalizedValues = Object.fromEntries(dimensions.map(key => [key, point[key]]));
    const observation = {region, serie, table, row, rowIndex, values, normalizedValues, geometry, presentation,
        symbol: serie.legendEntries?.[presentationIndex],
        key: JSON.stringify([serie.identity, table, rowIndex]),
        address: identifier(region.plot.id, serie.id, table, rowIndex)};
    region.observations.push(observation);
}

export function indexObservations(region) {
    // Index by resolved scale and dimension, then by series to keep nearest matches independent.
    const indexes = new Map();
    for (const observation of region.observations) {
        const {scales} = observation.serie;
        for (const [dimension, value] of Object.entries(observation.normalizedValues)) {
            const scale = scales[dimension];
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
    const projection = region.project(scale, dimension === "x"), position = pointer[dimension];
    const hit = observation?.normalizedValues[dimension];
    if (hit != null && observation.serie.scales[dimension] === scale && inDomain(scale, hit)) return hit;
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

export function dimensionCssScale({matrix}, dimension) {
    const {a, b, c, d} = matrix ?? {a: 1, b: 0, c: 0, d: 1};
    return dimension === "x" ? Math.hypot(a, b) : Math.hypot(c, d);
}

export function matchingObservations(region, {scale, dimension, match, tolerance}, value, cssScale) {
    // Categories match the inverted category. Continuous nearest matching uses a finite local window.
    if (value == null || !inDomain(scale, value)) return [];
    const series = region.indexes.get(scale)?.get(dimension);
    if (!series) return [];
    const project = region.project(scale, dimension === "x");
    const matches = [];
    for (const {exact, sorted} of series.values()) {
        if (exact.has(value)) matches.push(...exact.get(value));
        else if (match === "nearest" && sorted?.length) {
            const nearest = closest(sorted, value);
            const allowed = tolerance == null ? Math.abs(project.map(nearest) - project.map(value)) * cssScale <= 12
                : Math.abs(nearest - value) <= tolerance;
            if (allowed) matches.push(...exact.get(nearest));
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
