import {configuration, prop, seriesProperties} from "../utils/chart-context.js";
import {prepareCartesian} from "../utils/chart-data.js";
import {color, length, svgElement} from "../utils/svg.js";
import {rectangleObservation} from "../utils/chart-observations.js";

function prepare(serie, context) {
    // Bars use one positional scale and a linear value scale with a zero baseline.
    const columns = prepareCartesian(serie, context);
    const orientation = serie.element.orientation ?? "vertical";
    if (!["horizontal", "vertical"].includes(orientation)) throw new Error(`Unsupported bar orientation '${orientation}'.`);
    const horizontal = orientation === "horizontal", [key, value] = horizontal ? ["y", "x"] : ["x", "y"];
    const positionScale = serie.scales[key];
    if ((!positionScale.categorical && positionScale.type !== "time") || serie.scales[value].type !== "linear") {
        throw new Error("Bars need a band, point or time position scale and a linear value scale.");
    }
    serie.label = serie.element.label || columns[value].label || columns[value].name;
    serie.bars = {horizontal, key, value, stack: serie.element.stack || ""};
}

function draw(serie, {group, rect: bounds, project, style, observe, bounded}) {
    // Use the lane and stack baselines computed for the whole plot.
    const {horizontal, key: keyAxis, value: valueAxis, lane, group: coordination, segments} = serie.bars;
    const key = project(serie.scales[keyAxis], !horizontal), value = project(serie.scales[valueAxis], horizontal);
    const width = key.bandwidth ?? coordination.relativeWidth * key.span;
    const laneWidth = width / coordination.lanes.size;
    const paint = barPaint(style);
    for (const segment of segments) {
        let start, size = laneWidth;
        if (bounded && key.boundedMap) {
            // Project the time lane edges independently, including bars that straddle a viewport edge.
            const slot = coordination.timeWidth / coordination.lanes.size;
            const direction = Boolean(serie.scales[keyAxis].reverse) === horizontal ? 1 : -1;
            const first = direction * (lane - coordination.lanes.size / 2) * slot;
            const left = key.boundedMap(segment.position, first), right = key.boundedMap(segment.position, first + direction * slot);
            start = Math.min(left, right);
            size = Math.abs(right - left);
        } else {
            start = key.map(segment.position) - width / 2 + lane * laneWidth;
        }
        if (!Number.isFinite(start) || size === 0) {
            observe?.(segment.point, null);
            continue;
        }
        const edge = bounded ? value.boundedMap : value.map;
        const from = edge(segment.from), to = edge(segment.to);
        const low = Math.min(from, to), extent = Math.abs(from - to);
        if (!Number.isFinite(extent)) throw new Error(`Series '${serie.element.name || serie.label}' has a bar too large to draw.`);
        const rect = horizontal ? {x: low, y: start, width: extent, height: size} : {x: start, y: low, width: size, height: extent};
        svgElement("rect", {...rect, ...paint}, group);
        if (observe) {
            // A zero contribution can match its mathematical coordinates even if the lane is clipped.
            const zero = segment.point[valueAxis] === 0;
            const geometry = rectangleObservation(rect, bounds, paint.rx, zero);
            observe(segment.point, geometry);
        }
    }
}

function barPaint(style) {
    return {rx: length(style, "--x-chart-bar-radius", 0), stroke: color(style, "--x-chart-bar-stroke"),
        "stroke-width": length(style, "--x-chart-bar-stroke-width", 1)};
}

function legend({element, label, columnLabel, style}) {
    // Use the plotted value column and the same bar presentation for the symbol.
    const field = element.orientation === "horizontal" ? element.fieldX : element.fieldY;
    const paint = barPaint(style);
    return [{label: label || columnLabel(field), symbol(group, x, y, size) {
        svgElement("rect", {x, y: y - size / 3, width: size, height: size * 2 / 3, ...paint}, group);
    }}];
}

export default {
    contract: {
        description: "Draws grouped or stacked bars in a Cartesian plot.",
        properties: {...seriesProperties, orientation: prop("string", "vertical"), stack: prop("string", "")}
    },
    controller: configuration("series", {className: "bars", prepare, draw, legend})
};
