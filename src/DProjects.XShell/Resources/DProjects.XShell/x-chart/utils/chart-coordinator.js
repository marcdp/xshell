import {project} from "./chart-scales.js";
import {excludedCategory} from "./chart-data.js";

export function coordinateSeries(series) {
    // Allocate one lane per unstacked series or compatible stack, in light DOM order.
    const groups = new Map();
    for (const serie of series) {
        const {points, bars, scales} = serie;
        if (!bars) continue;
        const {key, value, stack, horizontal} = bars;
        const keyScale = scales[key], valueScale = scales[value];
        const groupId = JSON.stringify([keyScale.name, horizontal]);
        if (!groups.has(groupId)) groups.set(groupId, {lanes: new Map(), keys: new Set(), drawn: new Set()});
        const group = groups.get(groupId);
        const laneId = stack ? JSON.stringify([valueScale.name, stack]) : serie;
        if (!group.lanes.has(laneId)) group.lanes.set(laneId, {index: group.lanes.size, totals: new Map()});
        const lane = group.lanes.get(laneId);
        bars.group = group;
        bars.lane = lane.index;
        bars.segments = [];

        // Align by parsed category or instant and keep positive and negative baselines independent.
        const seen = new Set();
        for (const point of points) {
            const position = point[key], amount = point[value];
            if (position == null) continue;
            if (seen.has(position)) throw new Error(`Duplicate bar key in '${serie.element.name || serie.label}'.`);
            seen.add(position);
            if (point.excluded ?? excludedCategory(keyScale, position)) continue;
            if (amount != null || keyScale.categorical) keyScale.values.add(position);
            group.keys.add(position);
            if (amount == null) continue;
            if (!lane.totals.has(position)) lane.totals.set(position, [0, 0]);
            const totals = lane.totals.get(position);
            const {from, to} = accumulateSigned(totals, amount, `Bar stack '${stack}'`);
            group.drawn.add(position);
            valueScale.values.add(from);
            valueScale.values.add(to);
            bars.segments.push({position, from, to, point});
        }
    }
    coordinateAreaStacks(series);
}

function accumulateSigned(totals, amount, stack) {
    // Keep positive and negative baselines independent, including zero on the positive side.
    const sign = Number(amount < 0), from = totals[sign], to = from + amount;
    if (!Number.isFinite(to)) throw new Error(`${stack} exceeds the numerical range.`);
    totals[sign] = to;
    return {from, to};
}

function coordinateAreaStacks(series) {
    // Area stacks share normalized positions within a plot and never allocate bar lanes.
    const groups = new Map();
    for (const serie of series) {
        const {area, scales: {x, y}} = serie;
        if (!area?.stack) continue;
        const key = JSON.stringify([x.name, y.name, area.stack]);
        if (!groups.has(key)) groups.set(key, {x, y, stack: area.stack, members: [], positions: new Map()});
        const {members, positions} = groups.get(key);
        const member = area.member = members.length;
        members.push(serie);
        const seen = new Set();
        for (const point of serie.points) {
            if (point.x == null) continue;
            if (seen.has(point.x)) throw new Error(`Duplicate area stack position in '${serie.element.name || serie.label}'.`);
            seen.add(point.x);
            if (point.excluded) continue;
            if (!positions.has(point.x)) positions.set(point.x, new Map());
            if (point.y != null) positions.get(point.x).set(member, point);
        }
    }

    // An incomplete position separates adjacent runs, even if a member has no source row there.
    for (const {x, y, stack, members, positions} of groups.values()) {
        const keys = x.categorical ? x.explicit ?? [...x.values].filter(key => positions.has(key)) : [...positions.keys()].sort((a, b) => a - b);
        const paths = members.map(({area}) => area.pathPoints = []);
        y.values.add(0);
        for (const key of keys) {
            const points = positions.get(key);
            if (points?.size !== members.length) {
                for (const path of paths) if (path.at(-1)) path.push(null);
                continue;
            }
            const amounts = members.map((_, index) => points.get(index).y), totals = [0, 0];
            for (const [index, amount] of amounts.entries()) {
                const {from, to} = accumulateSigned(totals, amount, `Area stack '${stack}'`);
                const point = points.get(index);
                point.area = {from, to, amounts};
                paths[index].push(point);
                y.values.add(from);
                y.values.add(to);
            }
        }
        for (const [member, path] of paths.entries()) resolveAreaZeros(path, member);
    }
}

function resolveAreaZeros(path, member) {
    // At zeros use the preceding sign in the same complete run, then the following sign, then positive.
    let following = false;
    for (let i = path.length - 1; i >= 0; i--) {
        const point = path[i];
        if (!point) following = false;
        else if (point.y === 0) point.area.zeroNegative = following;
        else following = point.y < 0;
    }
    let preceding;
    for (const point of path) {
        if (!point) preceding = undefined;
        else if (point.y !== 0) preceding = point.y < 0;
        else {
            const {area} = point;
            area.zeroNegative = preceding ?? area.zeroNegative;
            if (area.zeroNegative) {
                area.anchor = area.amounts.slice(0, member).reduce((sum, amount) => sum + Math.min(amount, 0), 0);
            }
        }
    }
}

export function temporalMarkWidth(scale, positions, ratio) {
    // Use full-domain spacing so a visible subset cannot resize its marks.
    const keys = [...positions].sort((a, b) => a - b);
    const domain = scale.fullDomain ?? scale.domain, span = domain[1] - domain[0];
    let spacing = keys.length > 1 ? span : span / 4;
    for (let i = 1; i < keys.length; i++) spacing = Math.min(spacing, keys[i] - keys[i - 1]);
    return spacing * ratio;
}

export function coordinateRanges(plots) {
    // Collect positional width requests by resolved scale and dimension, independent of lane allocation.
    const measured = new Set();
    for (const {series} of plots) {
        for (const {bars, positionMark, scales} of series) {
            const mark = positionMark ?? bars?.group;
            if (!mark || measured.has(mark)) continue;
            measured.add(mark);
            const dimension = bars?.key ?? "x", scale = scales[dimension];
            const ratio = positionMark?.ratio ?? 1, positions = positionMark?.positions ?? mark.drawn;
            const full = scale.fullDomain ?? scale.domain;
            scale.rangeRequests ??= {};
            const requests = scale.rangeRequests[dimension] ??= [];
            if (scale.type === "time") {
                mark.timeWidth = temporalMarkWidth(scale, positionMark ? positions : mark.keys, positionMark ? ratio : 0.8);
                mark.relativeWidth = mark.timeWidth / (full[1] - full[0]);

                // Measure only once. Time accommodation applies to the full projection.
                const projection = project({...scale, domain: full, reverse: false}, 0, 1);
                const half = mark.relativeWidth / 2;
                let low = 0, high = 0;
                for (const position of positions) {
                    if (position < full[0] || position > full[1]) continue;
                    const center = projection.map(position);
                    if (scale.low == null) low = Math.max(low, half - center);
                    if (scale.high == null) high = Math.max(high, center + half - 1);
                }
                requests.push({low, high});
            } else if (scale.type === "point") {
                requests.push({positions, ratio});
            }
        }
    }
}

export function rangeAccommodation(scale, dimension, domain = scale.domain) {
    // Resolve point edges for the requested categories, including windows pending a redraw.
    const requests = scale.rangeRequests?.[dimension];
    if (!requests?.length) return;
    if (scale.categorical ? domain.length < 2
        : domain[0] !== (scale.fullDomain ?? scale.domain)[0] || domain[1] !== (scale.fullDomain ?? scale.domain)[1]) return;
    let low = 0, high = 0;
    for (const request of requests) {
        const half = request.ratio * 0.4 / (domain.length - 1);
        low = Math.max(low, request.low ?? (request.positions.has(domain[0]) ? half : 0));
        high = Math.max(high, request.high ?? (request.positions.has(domain.at(-1)) ? half : 0));
    }
    return {low, high};
}
