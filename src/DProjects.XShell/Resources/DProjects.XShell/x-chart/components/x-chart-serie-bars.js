import {configuration, prop, seriesProperties} from "../utils/chart-context.js";
import {prepareCartesian} from "../utils/chart-data.js";
import {color, length, svgElement} from "../utils/svg.js";
import {rectangleObservation} from "../utils/chart-observations.js";
import {inDomain} from "../utils/chart-references.js";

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

function draw(serie, {group, rect: bounds, project, style, observe}) {
    // Use the lane and stack baselines computed for the whole plot.
    const {horizontal, key: keyAxis, value: valueAxis, lane, group: coordination, segments} = serie.bars;
    const key = project(serie.scales[keyAxis], !horizontal), value = project(serie.scales[valueAxis], horizontal);
    const width = key.bandwidth ?? coordination.relativeWidth * key.span;
    const laneWidth = width / coordination.lanes.size;
    const paint = barPaint(style);
    for (const segment of segments) {
        const center = key.map(segment.position), from = value.map(segment.from), to = value.map(segment.to);
        const start = center - width / 2 + lane * laneWidth;
        const low = Math.min(from, to), extent = Math.abs(from - to);
        if (!Number.isFinite(extent)) throw new Error(`Series '${serie.element.name || serie.label}' has a bar too large to draw.`);
        if (!Number.isFinite(start)) continue;
        const rect = horizontal ? {x: low, y: start, width: extent, height: laneWidth} : {x: start, y: low, width: laneWidth, height: extent};
        svgElement("rect", {...rect, ...paint}, group);
        if (observe) {
            // Degenerate zero bars use the actual stack boundary and must be inside both mathematical domains.
            const zero = segment.point[valueAxis] === 0 && inDomain(serie.scales[keyAxis], segment.position)
                && inDomain(serie.scales[valueAxis], segment.from);
            observe(segment.point, rectangleObservation(rect, bounds, paint.rx, zero));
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
