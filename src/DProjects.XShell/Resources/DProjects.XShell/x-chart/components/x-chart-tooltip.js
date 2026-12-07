import {choice, configuration, positioningDimensions, positions, prop} from "../utils/chart-context.js";
import {scaleCoordinate} from "../utils/chart-observations.js";
import {color, fitText, fontSize, length, opacity, svgElement, svgText} from "../utils/svg.js";

const modes = ["point", "scale"], policies = ["exact", "nearest"], placements = ["auto", ...positions];

function prepare(part, resolve) {
    // Resolve the scale only for scale-mode tooltips and validate the interaction distance.
    const {element} = part, style = getComputedStyle(element);
    part.mode = choice(element, "mode", modes, "point");
    part.dimension = choice(element, "dimension", positioningDimensions, "x");
    part.match = choice(element, "match", policies, "exact");
    part.position = choice(element, "position", placements, "auto");
    if (part.mode === "scale") part.scale = resolve(element.scale);
    part.tolerance = element.tolerance;
    part.offset = element.offset ?? 12;
    if ([part.tolerance, part.offset].some(value => value != null && (!Number.isFinite(value) || value < 0))) {
        throw new Error("Chart tooltip tolerance and offset must be non-negative finite numbers.");
    }

    // Snapshot validated lengths and paints so pointer updates need no style reads.
    part.font = fontSize(style, "--x-chart-tooltip-font-size");
    part.padding = length(style, "--x-chart-tooltip-padding", 8);
    part.gap = length(style, "--x-chart-tooltip-row-gap", 4);
    part.symbolSize = length(style, "--x-chart-tooltip-symbol-size", 10, 64);
    part.opacity = opacity(style, "--x-chart-tooltip-opacity");
    part.paint = {fill: color(style, "--x-chart-tooltip-background"), stroke: color(style, "--x-chart-tooltip-border-color"),
        "stroke-width": length(style, "--x-chart-tooltip-border-width", 1), rx: length(style, "--x-chart-tooltip-border-radius", 4)};
    part.ink = color(style, "--x-chart-tooltip-color");
}

function draw(part, {group, observations, value, anchor, context}) {
    // Measure the heading and series rows, fitting long labels and summarizing overflowing rows.
    const {width, height, measureText, translate, formatObservationValue, formatMatchedNumbers, observationFields} = context;
    const {font, padding, gap, symbolSize, paint, ink, offset, position, scale, dimension} = part;
    const first = observations[0];
    if (!first) return;
    const headingKey = scale ? dimension
        : Object.keys(first.serie.scales).find(key => first.serie.scales[key].categorical || first.serie.scales[key].type === "time") ?? (dimension in first.serie.scales ? dimension : Object.keys(first.serie.scales)[0] ?? dimension);
    const headingScale = scale ?? first.serie.scales[headingKey];
    const matches = scale && new Set(observations.map(item => scaleCoordinate(item, dimension)));
    const formatHeading = scale && !scale.categorical && scale.type !== "time" && !(matches.size === 1 && matches.has(value))
        ? formatMatchedNumbers([value, ...matches])
        : value => formatObservationValue(headingScale, value);
    const interval = !scale && first.serie.intervalHeading ? observationFields(first).slice(0, 2).map(field => field.value).join(" – ") : null;
    const heading = interval ?? first.presentation?.heading ?? formatHeading(scale ? value : scaleCoordinate(first, headingKey));
    const measure = text => measureText(text, font);
    const rowHeight = Math.max(symbolSize, measure("M").height), step = rowHeight + gap;
    const inset = Math.min(Math.max(2, paint["stroke-width"] / 2), width / 4, height / 4);
    const room = width - 2 * (padding + inset);
    const slots = Math.floor((height - 2 * (padding + inset) + gap) / step);
    if (slots < 2 || room < measure("…").width) return;
    const count = observations.reduce((total, observation) => total + 1
        + (observation.serie.structuredFields ? observationFields(observation).length : 0), 0);
    const overflow = count + 1 > slots, capacity = slots - (overflow ? 2 : 1);
    const rows = [{text: fitText(heading, room, measure), start: 0}];
    for (const observation of observations) {
        if (rows.length > capacity) break;
        const entry = observation.symbol;
        const matched = scaleCoordinate(observation, dimension);
        const start = entry ? symbolSize + gap : 0;
        const fields = observationFields(observation);
        const match = scale && matched !== value ? translate("Matched") + " " + formatHeading(matched) : "";
        if (observation.serie.structuredFields) {
            // Give each source field its own text row while keeping the series and symbol together.
            const title = [observation.serie.label, match].filter(Boolean).join(" · ");
            rows.push({entry, text: fitText(title, room - start, measure), start});
            for (const {label, value} of fields.slice(0, capacity - rows.length + 1)) {
                const fitted = fitText(label, room - measure(": " + value).width, measure);
                rows.push({text: fitText(fitted ? fitted + ": " + value : value, room, measure), start: 0});
            }
            continue;
        }
        const detail = fields.map(({label, value}) => label + ": " + value).join(" · ");
        const suffix = match ? " · " + match : "";
        // Give the values and matched coordinate room before shortening the series label.
        const available = room - start;
        const data = measure(detail + suffix).width <= available ? detail
            : fields.map(field => field.value).join(" · ");
        const prefix = fitText(observation.serie.label, available - measure(" · " + data + suffix).width, measure);
        const text = fitText((prefix ? prefix + " · " : "") + data, available - measure(suffix).width, measure) + suffix;
        rows.push({entry, text: fitText(text, available, measure), start});
    }
    if (overflow) rows.push({text: fitText("… +" + (count - capacity), room, measure), start: 0});
    const boxWidth = 2 * padding + Math.max(...rows.map(row => row.start + measure(row.text).width));
    const boxHeight = 2 * padding + rows.length * step - gap;

    // Try the requested side first, then choose the least overflow before clamping into the chart.
    const minX = inset, minY = inset, maxX = width - inset - boxWidth, maxY = height - inset - boxHeight;
    const candidates = {top: [anchor.x - boxWidth / 2, anchor.y - offset - boxHeight],
        bottom: [anchor.x - boxWidth / 2, anchor.y + offset], left: [anchor.x - offset - boxWidth, anchor.y - boxHeight / 2],
        right: [anchor.x + offset, anchor.y - boxHeight / 2]};
    const order = [position, "right", "left", "bottom", "top"].filter(side => side !== "auto");
    const excess = ([x, y]) => Math.max(minX - x, 0, x - maxX) + Math.max(minY - y, 0, y - maxY);
    const [left, top] = order.map(side => candidates[side]).reduce((best, item) => excess(item) < excess(best) ? item : best);
    const x = Math.max(minX, Math.min(maxX, left)), y = Math.max(minY, Math.min(maxY, top));
    const tip = svgElement("g", {class: "chart-tooltip", opacity: part.opacity}, group);
    svgElement("rect", {class: "tooltip-background", x, y, width: boxWidth, height: boxHeight, ...paint}, tip);
    rows.forEach((row, index) => {
        const tx = x + padding, ty = y + padding + rowHeight / 2 + index * step;
        if (row.entry) row.entry.symbol(svgElement("g", {class: `legend-symbol series-paint${row.entry.symbolClass ? " " + row.entry.symbolClass : ""}`, ...row.entry.paint}, tip), tx, ty, symbolSize);
        svgText(tip, {x: tx + row.start, y: ty, fill: ink, "font-size": font}, row.text);
    });
}

export default {
    contract: {
        description: "Displays original observations at a graphical mark or along a scale.",
        properties: {mode: prop("string", "point", {enum: modes}), scale: prop("string", ""), dimension: prop("string", "x", {enum: positioningDimensions}),
            match: prop("string", "exact", {enum: policies}), tolerance: prop("number", null), position: prop("string", "auto", {enum: placements}),
            offset: prop("number", 12), visible: prop("boolean", true)}
    },
    controller: configuration("tooltip", {prepare, draw})
};
