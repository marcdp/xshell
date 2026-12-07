import {tickValues} from "./chart-scales.js";

export function prepareGridTicks({element: {tickCount, tickInterval}, scale}, label) {
    // Resolve explicit settings even when a shared Cartesian grid has no participating plot.
    return tickCount != null || tickInterval != null ? tickValues(scale, tickCount, tickInterval, label) : null;
}

export function inheritedGridTicks({scale, dimension, explicitTicks}, localAxes, sharedAxes, label = "Grid") {
    // Only compare settings at the winning scope and reuse the exact resolved tick array.
    if (explicitTicks) return explicitTicks;
    const matches = axis => axis.scale === scale && axis.dimension === dimension;
    const local = localAxes.filter(matches), axes = local.length ? local : sharedAxes.filter(matches);
    if (!axes.length) return tickValues(scale);
    const settings = ({element}) => element.tickInterval == null ? `count:${element.tickCount ?? 6}` : `interval:${element.tickInterval}`;
    if (axes.some(axis => settings(axis) !== settings(axes[0]))) {
        throw new Error(`${label} for scale '${scale.name}' in dimension '${dimension}' matches axes with incompatible tick settings. Set grid tick-count or tick-interval.`);
    }
    return axes[0].values;
}
