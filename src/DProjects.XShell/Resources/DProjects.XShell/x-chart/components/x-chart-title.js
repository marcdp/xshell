import {alignments, choice, configuration, graphicalText, prop} from "../utils/chart-context.js";
import {alignedOffset, color, fitText, fontSize, fontWeight, length, svgText, textAnchor} from "../utils/svg.js";

const positions = ["top", "bottom"];

function measure({element}, {measureText}) {
    // Measure only nonempty title lines, including a subtitle when the title text is absent.
    const align = choice(element, "align", alignments, "center"), style = getComputedStyle(element);
    const weight = fontWeight(style, "--x-chart-title-font-weight", 600);
    const line = (value, role, font, fontWeight) => {
        const measure = text => measureText(text, font, fontWeight);
        return {value, font, fontWeight, measure, height: measure(value).height, role, fill: color(style, `--x-chart-${role}-color`)};
    };
    const title = graphicalText(element), subtitle = (element.subtitle ?? "").replace(/\s+/gu, " ").trim();
    const lines = [];
    if (title) lines.push(line(title, "title", fontSize(style, "--x-chart-title-font-size", "subtitle", 18, 96), weight));
    if (subtitle) lines.push(line(subtitle, "subtitle", fontSize(style, "--x-chart-subtitle-font-size", "small", 13, 96)));
    const padding = length(style, "--x-chart-title-padding", 6), gap = length(style, "--x-chart-title-gap", 3);
    const size = lines.length ? lines.reduce((height, line) => height + line.height, 2 * padding) + (lines.length - 1) * gap : 0;
    return {size, align, lines, padding, gap};
}

function draw({measurement}, {group, rect}) {
    // Match SVG anchoring to the measured width and truncate whole grapheme clusters.
    const {align, lines, padding, gap} = measurement;
    const width = rect.width - 2 * padding, x = rect.x + padding + alignedOffset(align, width);
    let y = rect.y + padding;
    for (const line of lines) {
        const value = fitText(line.value, width, line.measure);
        if (value) svgText(group, {class: line.role, x, y: y + line.height / 2, "text-anchor": textAnchor(align), fill: line.fill,
            "font-size": line.font, "font-weight": line.fontWeight, "aria-label": value === line.value ? null : line.value}, value);
        y += line.height + gap;
    }
}

export default {
    contract: {
        description: "Displays light DOM text and an optional subtitle beside the chart or plot.",
        properties: {subtitle: prop("string", ""), position: prop("string", "top", {enum: positions}),
            align: prop("string", "center", {enum: alignments}), visible: prop("boolean", true)},
        slots: {"": {description: "Text for the title."}}
    },
    controller: configuration("title", {positions, position: "top", measure, draw})
};
