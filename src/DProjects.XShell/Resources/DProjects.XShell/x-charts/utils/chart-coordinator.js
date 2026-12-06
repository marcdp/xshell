export function coordinateSeries(series) {
    // Allocate one lane per unstacked series or compatible stack, in light DOM order.
    const groups = new Map();
    for (const serie of series) {
        const {x, y, points, bars} = serie;
        if (!bars) {
            for (const point of points) {
                if (point.x != null) x.values.add(point.x);
                if (point.y != null) y.values.add(point.y);
            }
            continue;
        }
        const {key, value, stack, horizontal} = bars;
        const keyScale = serie[key], valueScale = serie[value];
        const groupId = JSON.stringify([keyScale.name, horizontal]);
        if (!groups.has(groupId)) groups.set(groupId, {lanes: new Map(), keys: new Set()});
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
            keyScale.values.add(position);
            if (keyScale.explicit && keyScale.categorical && !keyScale.explicit.includes(position)) continue;
            group.keys.add(position);
            if (amount == null) continue;
            if (!lane.totals.has(position)) lane.totals.set(position, [0, 0]);
            const totals = lane.totals.get(position);
            const sign = Number(amount < 0);
            const from = totals[sign], to = from + amount;
            if (!Number.isFinite(to)) throw new Error(`Bar stack '${stack}' exceeds the numerical range.`);
            totals[sign] = to;
            valueScale.values.add(from);
            valueScale.values.add(to);
            bars.segments.push({position, from, to});
        }
    }
}
