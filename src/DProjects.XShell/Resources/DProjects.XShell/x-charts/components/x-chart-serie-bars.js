import {configuration, prop, seriesProperties} from "../utils/chart-context.js";
import {color, length, svgElement} from "../utils/svg.js";

function prepare(serie, columns) {
    // Bars use one positional scale and a linear value scale with a zero baseline.
    const orientation = serie.element.orientation ?? "vertical";
    if (!["horizontal", "vertical"].includes(orientation)) throw new Error(`Unsupported bar orientation '${orientation}'.`);
    const horizontal = orientation === "horizontal", [key, value] = horizontal ? ["y", "x"] : ["x", "y"];
    if ((!serie[key].categorical && serie[key].type !== "time") || serie[value].type !== "linear") {
        throw new Error("Bars need a band, point or time position scale and a linear value scale.");
    }
    serie.label = serie.element.label || columns[value].label || columns[value].name;
    serie.bars = {horizontal, key, value, stack: serie.element.stack || ""};
}

function barWidth(group, projection, span) {
    // Cache one width per group per render. Only the derived pixel positions are sorted.
    if (group.width !== undefined) return group.width;
    if (projection.bandwidth !== undefined) return group.width = projection.bandwidth;
    const positions = [...group.keys].map(projection.map).filter(position => Number.isFinite(position)).sort((a, b) => a - b);
    let spacing = span / 4;
    if (positions.length > 1) {
        spacing = span;
        for (let i = 1; i < positions.length; i++) {
            if (positions[i] > positions[i - 1]) spacing = Math.min(spacing, positions[i] - positions[i - 1]);
        }
    }
    return group.width = spacing * 0.8;
}

function draw(serie, {group, rect, x, y, style}) {
    // Use the lane and stack baselines computed for the whole plot.
    const {horizontal, lane, group: coordination, segments} = serie.bars;
    const key = horizontal ? y : x, value = horizontal ? x : y;
    const width = barWidth(coordination, key, horizontal ? rect.height : rect.width);
    const laneWidth = width / coordination.lanes.size;
    const radius = length(style, "--x-chart-bar-radius", 0);
    const stroke = color(style, "--x-chart-bar-stroke");
    const strokeWidth = length(style, "--x-chart-bar-stroke-width", 1);
    for (const segment of segments) {
        const center = key.map(segment.position), from = value.map(segment.from), to = value.map(segment.to);
        const start = center - width / 2 + lane * laneWidth;
        const low = Math.min(from, to), extent = Math.abs(from - to);
        if (![start, low, extent].every(Number.isFinite)) continue;
        const rect = horizontal ? {x: low, y: start, width: extent, height: laneWidth} : {x: start, y: low, width: laneWidth, height: extent};
        svgElement("rect", {...rect, rx: radius, stroke, "stroke-width": strokeWidth}, group);
    }
}

export default {
    contract: {
        description: "Draws grouped or stacked bars in a Cartesian plot.",
        properties: {...seriesProperties, orientation: prop("string", "vertical"), stack: prop("string", "")}
    },
    controller: configuration("series", {className: "bars", prepare, draw})
};
