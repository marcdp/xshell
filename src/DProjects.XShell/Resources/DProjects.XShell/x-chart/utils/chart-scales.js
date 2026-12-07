const types = ["linear", "point", "band", "time", "logarithmic"];
const days = 86_400_000;
const dateLimit = 8.64e15;

export function parseTime(value) {
    // Date-only values are UTC and date-times must carry an explicit offset.
    if (typeof value === "number" && Number.isInteger(value) && Math.abs(value) <= dateLimit) return value;
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}(?:T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d{2}:[0-5]\d))?$/u.test(value)) return NaN;
    const day = Date.parse(value.slice(0, 10));
    return Number.isFinite(day) && new Date(day).toISOString().slice(0, 10) === value.slice(0, 10) ? Date.parse(value) : NaN;
}

export function scaleDefinition(element) {
    // Keep scale settings and contributors independent of any plot's pixel range.
    const type = element.type ?? "linear", padding = element.padding ?? 0.1, base = element.base ?? 10;
    const name = element.name;
    if (!types.includes(type)) throw new Error(`Scale '${name}' has an unsupported type '${type}'.`);
    if (type === "band" && (!Number.isFinite(padding) || padding < 0 || padding >= 1)) throw new Error(`Scale '${name}' needs band padding in [0, 1).`);
    if (type === "logarithmic" && (!Number.isFinite(base) || base <= 1)) throw new Error(`Scale '${name}' needs a logarithmic base above 1.`);
    const categorical = type === "band" || type === "point";
    const parse = value => {
        const normalized = type === "time" ? parseTime(value) : value;
        if (typeof normalized === "number" && Number.isFinite(normalized) && (type !== "logarithmic" || normalized > 0)) return normalized;
        if (categorical && (typeof normalized === "string" || typeof normalized === "boolean")) return normalized;
        throw new Error(`Invalid ${type} value for scale '${name}'.`);
    };
    const {domain, min, max, reverse, nice, zero} = element;
    if (domain != null && (!Array.isArray(domain) || min != null || max != null)) throw new Error(`Scale '${name}' needs either an array domain or min/max.`);
    if (categorical && (min != null || max != null)) throw new Error(`Categorical scale '${name}' needs a domain array for explicit bounds.`);
    if (!categorical && domain != null && domain.length !== 2) throw new Error(`Scale '${name}' needs two domain boundaries.`);
    const explicit = domain?.map(parse);
    const low = explicit?.[0] ?? (min == null ? null : parse(min));
    const high = explicit?.[1] ?? (max == null ? null : parse(max));
    if (categorical && explicit && new Set(explicit).size !== explicit.length) throw new Error(`Scale '${name}' has duplicate domain categories.`);
    if (!categorical && low != null && high != null && low > high) throw new Error(`Scale '${name}' boundaries must be ascending.`);
    if (!categorical && low != null && low === high) throw new Error(`Scale '${name}' needs distinct continuous domain boundaries.`);
    return {name, type, categorical, padding, base, parse, explicit, low, high, reverse, nice, zero, values: new Set()};
}

function niceStep(span, count) {
    // Round to a repeatable decimal interval without creating subnormal or infinite steps.
    const step = span / count;
    if (!(step > 0)) return span;
    const power = 10 ** Math.floor(Math.log10(step));
    const ratio = step / power;
    const result = power * (ratio >= Math.sqrt(50) ? 10 : ratio >= Math.sqrt(10) ? 5 : ratio >= Math.sqrt(2) ? 2 : 1);
    return result > 0 && Number.isFinite(result) ? result : step;
}

export function calculateDomain(scale) {
    // Only round automatic linear boundaries. Keep explicit, temporal and logarithmic boundaries intact.
    if (scale.categorical) return scale.explicit ?? [...scale.values];
    let min = Infinity, max = -Infinity;
    for (const value of scale.values) {
        min = Math.min(min, value);
        max = Math.max(max, value);
    }
    if (scale.zero && scale.type === "linear") {
        min = Math.min(min, 0);
        max = Math.max(max, 0);
    }
    // Choose a type-specific empty range, or extend from an explicit boundary when it is the only input.
    const fallback = {linear: [0, 1], time: [0, days], logarithmic: [1, scale.base]}[scale.type];
    min = scale.low ?? (min === Infinity ? scale.high ?? fallback[0] : Math.min(min, scale.high ?? Infinity));
    max = scale.high ?? (max === -Infinity ? scale.low ?? fallback[1] : Math.max(max, scale.low ?? -Infinity));
    if (min === max) {
        const [lower, upper] = constantBounds(scale.type, min);
        min = scale.low ?? lower;
        max = scale.high ?? upper;
        if (min === max) throw new Error(`Scale '${scale.name}' has no representable domain beyond its explicit boundary.`);
    }
    if (scale.nice && scale.type === "linear" && max > min) {
        const step = niceStep(max - min, 5);
        const lower = Math.floor(min / step) * step, upper = Math.ceil(max / step) * step;
        if (scale.low == null && Number.isFinite(lower)) min = Math.min(min, lower);
        if (scale.high == null && Number.isFinite(upper)) max = Math.max(max, upper);
    }
    return [min, max];
}

function constantBounds(type, value) {
    // Saturate at representable limits while keeping the observed value in the domain.
    if (type === "time") return [Math.max(-dateLimit, value - days / 2), Math.min(dateLimit, value + days / 2)];
    if (type === "logarithmic") return [Math.max(Number.MIN_VALUE, value / 2), Math.min(Number.MAX_VALUE, value * 2)];
    const delta = value === 0 ? 1 : Math.max(Number.MIN_VALUE, Math.abs(value) * 0.05);
    return [Math.max(-Number.MAX_VALUE, value - delta), Math.min(Number.MAX_VALUE, value + delta)];
}

export function project(scale, start, end, accommodation) {
    // A band projects to its center so every drawable uses the same position.
    if (scale.reverse) [start, end] = [end, start];
    const {type, domain} = scale;
    const edges = [Math.min(start, end), Math.max(start, end)];
    const range = end - start, {low = 0, high = 0} = accommodation ?? {};
    const span = range / (1 + low + high);
    start += low * span;
    if (scale.categorical) {
        const indexes = new Map(domain.map((value, index) => [value, index]));
        const band = type === "band", step = span / (Math.max(1, domain.length - Number(!band)));
        return {
            map(value) {
                if (!indexes.has(value)) return NaN;
                if (!band && domain.length === 1) return start + span / 2;
                return start + (indexes.get(value) + (band ? 0.5 : 0)) * step;
            },
            invert(position) {
                // Clamp to the nearest center, breaking midpoint ties in domain order.
                if (!domain.length || !Number.isFinite(position)) return null;
                if (domain.length === 1 || !step) return domain[0];
                const boundary = (position - start) / step - (band ? 1 : 0.5);
                const integer = Math.round(boundary);
                const index = Math.abs(boundary - integer) <= Number.EPSILON * Math.max(2, Math.abs(boundary)) ? integer : Math.ceil(boundary);
                return domain[Math.max(0, Math.min(domain.length - 1, index))];
            },
            bandwidth: Math.abs(step) * (band ? 1 - scale.padding : 0.8)
        };
    }
    const [min, max] = domain;
    const distance = max - min;
    let fraction, interpolate;
    if (type === "logarithmic") {
        // Use log1p when subtracting logs would collapse adjacent logarithmic values.
        const logMin = Math.log(min);
        const logDistance = value => {
            const relative = (value - min) / min;
            return Math.abs(relative) < 0.5 ? Math.log1p(relative) : Math.log(value) - logMin;
        };
        const logSpan = logDistance(max);
        fraction = value => logDistance(value) / logSpan;
        interpolate = t => logSpan < 0.5 ? min + min * Math.expm1(t * logSpan)
            : Math.exp((1 - t) * logMin + t * Math.log(max));
    } else if (Number.isFinite(distance)) {
        // Subtract in the original units unless an off-domain value overflows that subtraction.
        fraction = value => {
            const offset = value - min;
            return Number.isFinite(offset) ? offset / distance : (value / 2 - min / 2) / (distance / 2);
        };
        interpolate = t => t <= 0.5 ? min + t * distance : max - (1 - t) * distance;
    } else {
        const halfDistance = max / 2 - min / 2;
        fraction = value => (value / 2 - min / 2) / halfDistance;
        interpolate = t => (1 - t) * min + t * max;
    }
    return {
        type, domain,
        map(value) {
            const point = start + fraction(value) * span;
            if (!Number.isFinite(point)) throw new Error(`Scale '${scale.name}' cannot project an observation into a finite position.`);
            return point;
        },
        boundedMap(value, offset = 0) {
            // Guard point and rectangle geometry against extreme off-screen projections.
            // Apply time offsets after subtracting the domain origin to retain sub-millisecond widths.
            const t = offset && type === "time" ? (value - min + offset) / distance : fraction(value);
            const point = start + t * span;
            return Math.max(edges[0] - 128, Math.min(edges[1] + 128, point));
        },
        invert(position) {
            // Clamp graphical accommodation and outside positions to the mathematical boundaries.
            if (!Number.isFinite(position)) return null;
            if (!span) return min;
            const t = (position - start) / span;
            if (t <= 0) return min;
            if (t >= 1) return max;
            const value = Math.max(min, Math.min(max, interpolate(t)));
            return type === "time" ? Math.round(value) : value;
        },
        span: Math.abs(span)
    };
}

export function tickValues(scale, count, interval, consumer = "Axis") {
    // Tick intervals use raw units on linear scales and milliseconds on time scales.
    const {type, domain, base} = scale;
    if (count != null && (!Number.isInteger(count) || count < 1 || count > 100)) throw new Error(`${consumer} tick-count must be an integer from 1 to 100.`);
    if (interval != null && (!["linear", "time"].includes(type) || !Number.isFinite(interval) || interval <= 0 || (type === "time" && !Number.isInteger(interval)))) {
        throw new Error(`${consumer} tick-interval needs a positive linear interval or a whole number of milliseconds on a time scale.`);
    }
    const density = count ?? 6;
    if (scale.categorical) return domain.filter((_, i) => i % Math.max(1, Math.ceil(domain.length / density)) === 0);
    const [min, max] = domain;
    if (type === "logarithmic") {
        // Sample powers of the base. Narrow domains still show their configured boundaries.
        const log = value => Math.log(value) / Math.log(base);
        const first = Math.ceil(log(min) - 1e-10), last = Math.floor(log(max) + 1e-10);
        const step = Math.max(1, Math.ceil((last - first + 1) / density));
        const ticks = Array.from({length: Math.max(0, Math.floor((last - first) / step) + 1)}, (_, i) => base ** (first + i * step))
            .filter(value => value >= min && value <= max);
        return ticks.length ? ticks : [min, max];
    }
    if (type === "time" && interval == null) return calendarTicks(min, max, density);
    const span = max - min;
    const step = interval ?? (Number.isFinite(span) ? niceStep(span, density) : max / Math.max(2, density) - min / Math.max(2, density));
    return intervalTicks(min, max, step, 0, type === "linear", interval == null ? [min, max] : [], consumer);
}

function intervalTicks(min, max, step, origin, approximate, fallback, consumer = "Axis") {
    // Work in interval units to avoid overflowing the distance between finite endpoints.
    const tolerance = approximate ? 1e-10 : 0;
    const first = Math.ceil((min - origin) / step - tolerance);
    const last = Math.floor((max - origin) / step + tolerance);
    const size = last - first + 1;
    if (size > 200 || (Number.isNaN(size) && (max - min) / step >= 201)) throw new Error(`${consumer} interval produces more than 200 ticks.`);
    if (!(size >= 1)) return fallback;
    const ticks = Array.from({length: size}, (_, i) => (first + i) * step + origin)
        .filter(value => value >= min - step * tolerance && value <= max + step * tolerance && Number.isFinite(value))
        .map(value => Math.min(max, Math.max(min, value)));
    return ticks.length ? [...new Set(ticks)] : fallback;
}

const timeIntervals = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10_000, 15_000, 30_000,
    60_000, 120_000, 300_000, 600_000, 900_000, 1_800_000, 3_600_000, 7_200_000, 10_800_000, 21_600_000, 43_200_000, days, 2 * days];
const yearDays = 365.2425;
const monthDuration = yearDays * days / 12;

function calendarTicks(min, max, count) {
    // Approximate durations only select an interval. Calendar ticks use UTC dates and months.
    const target = (max - min) / count;
    const yearStep = Math.max(2, niceStep(target / (yearDays * days), 1));
    const intervals = [...timeIntervals.map(step => ({duration: step, step, origin: 0})),
        ...[1, 2].map(weeks => ({duration: 7 * weeks * days, step: 7 * weeks * days, origin: -3 * days})),
        ...[1, 3, 6, 12, 12 * yearStep].map(months => ({duration: months * monthDuration, months}))];
    const distance = candidate => Math.abs(Math.log(candidate.duration / target));
    const preferred = intervals.reduce((best, candidate, i) => distance(candidate) < distance(intervals[best]) ? i : best, 0);
    for (let i = preferred; i >= 0; i--) {
        const {months, step, origin} = intervals[i];
        const ticks = months ? monthTicks(min, max, months) : intervalTicks(min, max, step, origin, false, []);
        if (ticks.length) return ticks;
    }
    return [];
}

function monthTicks(min, max, months) {
    // Align month indices across year boundaries, including years before the Unix epoch.
    const date = new Date(min), ticks = [];
    let index = Math.floor((date.getUTCFullYear() * 12 + date.getUTCMonth()) / months) * months;
    for (let i = 0; i <= 201; i++, index += months) {
        date.setTime(0);
        date.setUTCFullYear(Math.floor(index / 12), index - Math.floor(index / 12) * 12, 1);
        const time = date.getTime();
        if (i === 0 && !Number.isFinite(time)) continue;
        if (!Number.isFinite(time) || time > max) break;
        if (time >= min) ticks.push(time);
    }
    if (ticks.length > 200) throw new Error("Axis interval produces more than 200 ticks.");
    return ticks;
}
