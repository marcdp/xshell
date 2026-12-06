import {svgElement} from "./svg.js";

export function contains(rect, x, y) {
    return x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height;
}

export function rectangleObservation(rect, bounds, radius) {
    // Keep the original corners for hit testing and the visible intersection for positioning.
    const x = Math.max(rect.x, bounds.x), y = Math.max(rect.y, bounds.y);
    const width = Math.min(rect.x + rect.width, bounds.x + bounds.width) - x;
    const height = Math.min(rect.y + rect.height, bounds.y + bounds.height) - y;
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

export function pointObservation({cx, cy}, rect, radius, observe, point) {
    // A clipped marker can still be hit if its visible edge intersects the plot.
    if (!observe) return;
    const x = Math.max(rect.x, Math.min(rect.x + rect.width, cx));
    const y = Math.max(rect.y, Math.min(rect.y + rect.height, cy));
    if (Math.hypot(x - cx, y - cy) > radius) return;
    observe(point, {
        anchor: {x, y},
        hit: (x, y) => radius > 0 && contains(rect, x, y) && Math.hypot(x - cx, y - cy) <= radius,
        distance: ({x, y, matrix}) => {
            const dx = x - cx, dy = y - cy;
            return Math.hypot(matrix.a * dx + matrix.c * dy, matrix.b * dx + matrix.d * dy);
        },
        indicate(group, paint, size) {
            svgElement("circle", {cx, cy, r: size, ...paint}, group);
        }
    });
}

export function graphicalHit(observations, pointer, tolerance) {
    // Exact marks beat proximity. Later marks win ties in the SVG drawing order.
    let nearest = null, distance = Infinity;
    for (let i = observations.length - 1; i >= 0; i--) {
        const observation = observations[i], {geometry} = observation;
        if (geometry.hit(pointer.x, pointer.y)) return observation;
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

export function contributeObservation(region, serie, point, geometry, boundaries) {
    // Coordinate names come from the series, so new geometry need not use Cartesian pairs.
    if (!geometry) return;
    const {row, rowIndex} = point, table = serie.table.name;
    const dimensions = Object.keys(serie.columns);
    const values = Object.fromEntries(dimensions.map(key => [key, row[serie.columns[key].name]]));
    const normalizedValues = Object.fromEntries(dimensions.map(key => [key, point[key]]));
    const observation = {region, serie, table, row, rowIndex, values, normalizedValues, geometry, boundaries,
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

export function matchingObservations(region, {scale, dimension, match, tolerance}, value, cssScale) {
    // Categories match the inverted category. Continuous nearest matching uses a finite local window.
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
    // Locate the neighbors and prefer the smaller value on an exact tie.
    let low = 0, high = sorted.length - 1;
    while (low < high) {
        const middle = Math.floor((low + high) / 2);
        if (sorted[middle] < value) low = middle + 1;
        else high = middle;
    }
    return low && value - sorted[low - 1] <= sorted[low] - value ? sorted[low - 1] : sorted[low];
}
