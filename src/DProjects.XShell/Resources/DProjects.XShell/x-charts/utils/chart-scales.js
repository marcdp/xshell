const types = ["linear", "point", "band", "time", "logarithmic"];
const days = 86_400_000;

export function parseTime(value) {
    // Date-only values are UTC and date-times must carry an explicit offset.
    if (typeof value === "number" && Number.isInteger(value) && Math.abs(value) <= 8.64e15) return value;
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
    const fallback = {linear: [0, 1], time: [0, days], logarithmic: [1, scale.base]}[scale.type];
    min = scale.low ?? (min === Infinity ? scale.high ?? fallback[0] : Math.min(min, scale.high ?? Infinity));
    max = scale.high ?? (max === -Infinity ? scale.low ?? fallback[1] : Math.max(max, scale.low ?? -Infinity));
    if (!Number.isFinite(max - min)) throw new Error(`Scale '${scale.name}' has a domain too wide to project.`);
    if (scale.nice && scale.type === "linear" && max > min) {
        const step = niceStep(max - min, 5);
        const lower = Math.floor(min / step) * step, upper = Math.ceil(max / step) * step;
        if (Number.isFinite((scale.high ?? upper) - (scale.low ?? lower))) {
            min = scale.low ?? lower;
            max = scale.high ?? upper;
        }
    }
    return [min, max];
}

export function project(scale, start, end) {
    // A band projects to its center so every drawable uses the same position.
    if (scale.reverse) [start, end] = [end, start];
    const {type, domain} = scale;
    const span = end - start;
    if (scale.categorical) {
        const indexes = new Map(domain.map((value, index) => [value, index]));
        const band = type === "band", step = span / (Math.max(1, domain.length - Number(!band)));
        return {
            map(value) {
                if (!indexes.has(value)) return NaN;
                if (!band && domain.length === 1) return start + span / 2;
                return start + (indexes.get(value) + (band ? 0.5 : 0)) * step;
            },
            bandwidth: Math.abs(step) * (band ? 1 - scale.padding : 0.8)
        };
    }
    const transform = type === "logarithmic" ? Math.log : value => value;
    const low = transform(domain[0]), high = transform(domain[1]);
    return {map: value => low === high ? start + span / 2 : start + (transform(value) - low) / (high - low) * span};
}

export function tickValues(scale, count, interval) {
    // Tick intervals use raw units on linear scales and milliseconds on time scales.
    const {type, domain, base} = scale;
    if (count != null && (!Number.isInteger(count) || count < 1 || count > 100)) throw new Error("Axis tick-count must be an integer from 1 to 100.");
    if (interval != null && (!["linear", "time"].includes(type) || !Number.isFinite(interval) || interval <= 0 || (type === "time" && !Number.isInteger(interval)))) {
        throw new Error("Axis tick-interval needs a positive linear interval or a whole number of milliseconds on a time scale.");
    }
    const density = count ?? 6;
    if (scale.categorical) return domain.filter((_, i) => i % Math.max(1, Math.ceil(domain.length / density)) === 0);
    const [min, max] = domain;
    if (min === max) return [min];
    if (type === "logarithmic") {
        // Sample powers of the base. Narrow domains still show their configured boundaries.
        const log = value => Math.log(value) / Math.log(base);
        const first = Math.ceil(log(min) - 1e-10), last = Math.floor(log(max) + 1e-10);
        const step = Math.max(1, Math.ceil((last - first + 1) / density));
        const ticks = Array.from({length: Math.max(0, Math.floor((last - first) / step) + 1)}, (_, i) => base ** (first + i * step))
            .filter(value => value >= min && value <= max);
        return ticks.length ? ticks : [min, max];
    }
    const step = interval ?? (type === "time" ? Math.max(1, Math.round(niceStep(max - min, density))) : niceStep(max - min, density));
    const first = Math.ceil(min / step - 1e-10) * step;
    const size = Math.floor((max - first) / step + 1e-10) + 1;
    if (size > 200) throw new Error("Axis interval produces more than 200 ticks.");
    if (size < 1 || !Number.isFinite(size) || !Number.isFinite(first)) return interval == null ? [min, max] : [];
    return Array.from({length: size}, (_, i) => first + i * step)
        .filter(value => value >= min - step * 1e-9 && value <= max + step * 1e-9);
}
