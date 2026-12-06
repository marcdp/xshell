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
            const sign = Number(amount < 0);
            const from = totals[sign], to = from + amount;
            if (!Number.isFinite(to)) throw new Error(`Bar stack '${stack}' exceeds the numerical range.`);
            totals[sign] = to;
            group.drawn.add(position);
            valueScale.values.add(from);
            valueScale.values.add(to);
            bars.segments.push({position, from, to, point});
        }
    }
}

export function coordinateBarRanges(plots) {
    // Measure each lane group's total extent in domain-relative units before assigning plot ranges.
    const measured = new Set();
    for (const {series} of plots) {
        for (const {bars, scales} of series) {
            if (!bars) continue;
            const {group, key} = bars, scale = scales[key];
            if (measured.has(group) || scale.type === "band") continue;
            measured.add(group);
            const unit = project({...scale, reverse: false}, 0, 1);
            if (scale.type === "time") {
                const keys = [...group.keys].sort((a, b) => a - b);
                let spacing = keys.length > 1 ? 1 : 0.25;
                const span = scale.domain[1] - scale.domain[0];
                for (let i = 1; i < keys.length; i++) spacing = Math.min(spacing, (keys[i] - keys[i - 1]) / span);
                group.relativeWidth = spacing * 0.8;
            }

            // Merge all requests for this scale and direction. An explicit continuous edge stays at the clip boundary.
            const half = (unit.bandwidth ?? group.relativeWidth) / 2;
            scale.barRanges ??= {};
            const range = scale.barRanges[key] ??= {low: 0, high: 0};
            for (const position of group.drawn) {
                const center = unit.map(position);
                if (!(center >= 0 && center <= 1)) continue;
                if (scale.low == null || scale.categorical) range.low = Math.max(range.low, half - center);
                if (scale.high == null || scale.categorical) range.high = Math.max(range.high, center + half - 1);
            }
        }
    }
}
