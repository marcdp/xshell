import {project} from "./chart-scales.js";
import {rangeAccommodation} from "./chart-coordinator.js";

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const float = new DataView(new ArrayBuffer(8));

export function sameWindow(a, b) {
    return a === b || Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((value, i) => value === b[i]);
}

function nextFloat(value, up) {
    // Expand a collapsed interval by one representable value.
    if (value === 0) return up ? Number.MIN_VALUE : -Number.MIN_VALUE;
    float.setFloat64(0, value);
    float.setBigUint64(0, float.getBigUint64(0) + ((value > 0) === up ? 1n : -1n));
    return float.getFloat64(0);
}

function continuousSpace(scale, a, b) {
    // Logarithmic navigation is relative to the request, preserving precision in narrow ranges far from one.
    if (scale.type === "logarithmic") {
        const log = Math.log(a);
        const encode = value => {
            const relative = (value - a) / a;
            return Math.abs(relative) < 0.5 ? Math.log1p(relative) : Math.log(value) - log;
        };
        const decode = value => Math.abs(value) < 0.5 ? a + a * Math.expm1(value) : Math.exp(log + value);
        return {encode, decode, unit: 1};
    }
    // Halve large operands only when needed to keep interval arithmetic finite.
    const unit = Math.max(Math.abs(a), Math.abs(b)) > Number.MAX_VALUE / 4 ? 0.5 : 1;
    return {encode: value => value * unit, decode: value => value / unit, unit};
}

function fit(a, b, low, high, minimum, anchor) {
    // Preserve interval width by translating at domain edges. Widen about the anchor for minimum-span constraints.
    const span = Math.max(b - a, minimum);
    if (span >= high - low) return [low, high];
    if (b - a < span) {
        a -= (span - (b - a)) * anchor;
        b = a + span;
    }
    if (a < low) return [low, Math.min(high, low + span)];
    if (b > high) return [Math.max(low, high - span), high];
    return [a, b];
}

function minimumSpan(scale, minimum, unit) {
    return scale.type === "logarithmic" ? Math.log(minimum ?? 1)
        : scale.type === "time" ? Math.max(1, Math.ceil(minimum ?? 1)) : (minimum ?? 0) * unit;
}

function continuousWindow(scale, minimum, a, b, transform = (a, b) => [a, b], anchor = 0.5) {
    // Fit in scale units and round only temporal coordinates.
    const [min, max] = scale.fullDomain, {encode, decode, unit} = continuousSpace(scale, a, b);
    const low = encode(min), high = encode(max), start = encode(a), end = encode(b);
    const [from, to] = transform(start, end);
    const floor = minimumSpan(scale, minimum, unit);
    const [left, right] = fit(from, to, low, high, floor, anchor);
    const boundary = value => {
        if (value === low) return min;
        if (value === high) return max;
        const decoded = value === start ? a : value === end ? b : decode(value);
        return clamp(scale.type === "time" ? Math.round(decoded) : decoded, min, max);
    };
    const first = boundary(left), last = boundary(right);
    if (first < last) return [first, last];
    if (last > min && (anchor === 1 || first === max)) return [scale.type === "time" ? last - 1 : nextFloat(last, false), last];
    return [first, scale.type === "time" ? first + 1 : nextFloat(first, true)];
}

function categoricalWindow(scale, minimum, a, b, anchor = 0.5) {
    // Use category-edge coordinates so a category always occupies a full slot.
    const domain = scale.fullDomain;
    const [left, right] = fit(Math.round(a), Math.round(b), 0, domain.length, minimum ?? 1, anchor);
    return [domain[Math.round(left)], domain[Math.round(right) - 1]];
}

function reconciledIndex(domain, previous, value) {
    // Find the closest surviving old neighbor, preferring the earlier category on a tie.
    const direct = domain.indexOf(value);
    if (direct >= 0) return direct;
    const index = previous.indexOf(value), indexes = new Map(domain.map((item, i) => [item, i]));
    for (let distance = 1; distance < previous.length; distance++) {
        const match = indexes.get(previous[index - distance]) ?? indexes.get(previous[index + distance]);
        if (match != null) return match;
    }
    return clamp(index, 0, domain.length - 1);
}

function requestedWindow(scale, minimum, input, previous) {
    if (input == null) return null;
    if (!Array.isArray(input) || input.length !== 2) throw new Error(`Viewport '${scale.name}' needs exactly two boundaries.`);
    const [a, b] = Array.from(input, value => scale.parse(value));
    if (!scale.categorical) {
        if (!(a < b)) throw new Error(`Viewport '${scale.name}' needs ascending continuous boundaries.`);
        return continuousWindow(scale, minimum, a, b);
    }

    // Restored requests can reconcile against the last stable full domain. New requests must name existing categories.
    const domain = scale.fullDomain;
    if (!domain.length) return null;
    let first = domain.indexOf(a), last = domain.indexOf(b);
    if (previous) {
        first = reconciledIndex(domain, previous, a);
        last = reconciledIndex(domain, previous, b);
        if (first > last) [first, last] = [last, first];
    }
    if (first < 0 || last < 0 || first > last) throw new Error(`Viewport '${scale.name}' needs categories in full-domain order.`);
    return categoricalWindow(scale, minimum, first, last + 1);
}

export function prepareViewport(part, history, available) {
    // Keep scale identity and full bounds intact. Publish canonical requests only after data is ready.
    const {element, scale} = part, {minSpan, value} = element;
    if (minSpan != null && (!Number.isFinite(minSpan) || minSpan <= (scale.type === "logarithmic" ? 1 : 0)
        || scale.categorical && !Number.isInteger(minSpan))) {
        throw new Error(`Invalid minSpan for viewport '${scale.name}'.`);
    }
    const saved = history.get(element);
    const previous = saved && saved.input === value && saved.type === scale.type && saved.scale === scale.element ? saved.domain : null;
    const current = available ? requestedWindow(scale, minSpan, value, previous) : null;
    part.available = available;
    part.minimum = minSpan;
    part.value = current;
    part.domain = effectiveDomain(scale, current);
    part.restricted = !sameWindow(part.domain, scale.fullDomain);
    scale.viewport = part;
    scale.domain = part.domain;
    if (available && (!scale.categorical || scale.fullDomain.length || value == null)) {
        if (!sameWindow(value, current)) element.value = current;
        rememberViewport(part, history);
    }
}

export function rememberViewport({element, scale}, history) {
    // Keep an accepted request and its domain together, including immediately after a gesture.
    history.set(element, {input: element.value, domain: scale.fullDomain, scale: scale.element, type: scale.type});
}

export function effectiveDomain(scale, value) {
    if (value == null) return scale.fullDomain;
    if (!scale.categorical) return value;
    return scale.fullDomain.slice(scale.fullDomain.indexOf(value[0]), scale.fullDomain.indexOf(value[1]) + 1);
}

export function viewportRange({scale, domain}) {
    // Represent the visible window on a full-domain navigator using ascending fractions.
    const full = scale.fullDomain;
    if (!domain.length) return [0, 0];
    if (scale.categorical) return [full.indexOf(domain[0]) / full.length, (full.indexOf(domain.at(-1)) + 1) / full.length];
    const projection = project({...scale, domain: full, reverse: false}, 0, 1);
    return domain.map(value => projection.map(value));
}

export function zoomViewport({scale, domain, minimum}, factor, anchor, coordinate) {
    // Resize about a fraction of the visible window, clamping only at the full bounds.
    if (!domain.length) return null;
    if (scale.categorical) {
        const a = scale.fullDomain.indexOf(domain[0]), count = Math.max(minimum ?? 1, Math.min(scale.fullDomain.length, Math.round(domain.length * factor)));
        const start = a + (domain.length - count) * anchor;
        return categoricalWindow(scale, minimum, start, start + count);
    }
    return continuousWindow(scale, minimum, ...domain, (a, b) => {
        const {encode, unit} = continuousSpace(scale, ...domain);
        const low = encode(scale.fullDomain[0]), high = encode(scale.fullDomain[1]);
        const span = b - a, size = Math.max(span * factor, minimumSpan(scale, minimum, unit));
        if (size >= high - low) return [low, high];
        const aligned = coordinate === undefined ? a + (span - size) * anchor : encode(coordinate) - size * anchor;
        const start = clamp(aligned, low, high - size);
        return [start, start + size];
    }, anchor);
}

export function wheelAnchor({scale, domain, dimension}, rect, pointer, previous) {
    // Keep an anchor across coalesced inputs at the same pointer, even when a bound prevents alignment.
    const position = pointerFraction(dimension, scale.reverse, rect, pointer);
    if (previous?.position === position) return previous;
    const projection = project({...scale, domain, reverse: false}, 0, 1, rangeAccommodation(scale, dimension, domain));
    const value = projection.invert(position);
    return {position, value, target: projection.map(value),
        edge: value === domain[0] ? 0 : value === domain[1] ? 1 : null};
}

export function wheelWindow(part, factor, {value, target, edge}) {
    const {scale, domain, minimum, dimension} = part;
    if (scale.categorical) {
        // Keep the nearest category in the window, choosing the start that best retains its center.
        const full = scale.fullDomain, index = full.indexOf(value);
        const count = clamp(Math.round(domain.length * factor), Math.min(minimum ?? 1, full.length), full.length);
        if (count === domain.length) return [domain[0], domain.at(-1)];
        let low = Math.max(0, index - count + 1), high = Math.min(index, full.length - count);
        const center = start => {
            const domain = full.slice(start, start + count);
            return project({...scale, domain, reverse: false}, 0, 1, rangeAccommodation(scale, dimension, domain)).map(value);
        };
        while (low < high) {
            const middle = Math.floor((low + high) / 2);
            if (center(middle) > target) low = middle + 1;
            else high = middle;
        }
        const prior = Math.max(0, index - count + 1, low - 1);
        const start = Math.abs(center(prior) - target) <= Math.abs(center(low) - target) ? prior : low;
        return [full[start], full[start + count - 1]];
    }

    // Restricted continuous windows use the whole range. Full windows are clamped to their authored bounds.
    // Keep an edge anchor at the edge when the pointer lies in the accommodated padding.
    return zoomViewport(part, factor, edge ?? target, value);
}

export function panViewport({scale, domain, minimum}, distance) {
    // Translate relative to the original visible span for the entire gesture.
    if (!domain.length) return null;
    if (scale.categorical) {
        const a = scale.fullDomain.indexOf(domain[0]), shift = Math.round(distance * domain.length);
        return categoricalWindow(scale, minimum, a + shift, a + shift + domain.length);
    }
    return continuousWindow(scale, minimum, ...domain, (a, b) => {
        const span = b - a, shift = span * clamp(distance, -Number.MAX_VALUE, Number.MAX_VALUE);
        // Clamp before adding to avoid losing the old span beyond the ends.
        const {encode} = continuousSpace(scale, ...domain);
        const left = encode(scale.fullDomain[0]), right = encode(scale.fullDomain[1]);
        if (shift <= left - a) return [left, left + span];
        if (shift >= right - b) return [right - span, right];
        if (scale.type === "time") return [a + Math.round(shift), b + Math.round(shift)];
        return [a + shift, b + shift];
    });
}

export function resizeViewport({scale, domain, minimum}, side, fraction) {
    // Move one endpoint and keep the opposite endpoint fixed when enforcing the minimum span.
    const full = scale.fullDomain;
    if (!full.length) return null;
    const position = clamp(fraction, 0, 1);
    if (scale.categorical) {
        const a = full.indexOf(domain[0]), b = full.indexOf(domain.at(-1)) + 1, span = Math.min(minimum ?? 1, full.length);
        return side === 0 ? categoricalWindow(scale, minimum, Math.min(position * full.length, b - span), b, 1)
            : categoricalWindow(scale, minimum, a, Math.max(position * full.length, a + span), 0);
    }
    const value = project({...scale, domain: full, reverse: false}, 0, 1).invert(position);
    return continuousWindow(scale, minimum, ...domain, (a, b) => {
        const {encode} = continuousSpace(scale, ...domain);
        return side === 0 ? [Math.min(encode(value), b), b] : [a, Math.max(encode(value), a)];
    }, 1 - side);
}

export function pointerFraction(dimension, reverse, rect, point) {
    const fraction = dimension === "x" ? (point.x - rect.x) / rect.width : 1 - (point.y - rect.y) / rect.height;
    return reverse ? 1 - fraction : fraction;
}
