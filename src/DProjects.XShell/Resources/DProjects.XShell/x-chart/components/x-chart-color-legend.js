import {configuration, positions, prop} from "../utils/chart-context.js";
import {numberFormatter} from "../utils/chart-format.js";
import {horizontalAxis} from "../utils/chart-layout.js";
import {project} from "../utils/chart-scales.js";
import {color, fitText, fontSize, length, svgElement, svgText} from "../utils/svg.js";

function measure(part, {width, height, locale, measureText}) {
    // Measure against the available strip once, using the same domain and color mapping as the cells.
    const {element, presentation, position} = part;
    if (!presentation?.domain) return {size: 0};
    const style = getComputedStyle(element), horizontal = horizontalAxis(position);
    const along = horizontal ? width : height, cross = horizontal ? height : width;
    const padding = length(style, "--x-chart-color-legend-padding", 6);
    const font = fontSize(style, "--x-chart-color-legend-font-size");
    const ramp = length(style, "--x-chart-color-legend-size", 10);
    const major = Math.min(length(style, "--x-chart-color-legend-length", 112, 512), along - padding * 2 - font * 2);
    if (major < 12 || cross < font + ramp + 2 * padding) return {size: 0};
    const count = part.element.tickCount ?? 3;
    if (!Number.isInteger(count) || count < 2 || count > 100) throw new Error("Color legend tickCount must be between 2 and 100.");
    const slots = Math.max(2, Math.floor(major / (font * (horizontal ? 3 : 1.5))) + 1);
    const ticks = Math.min(count, slots);
    const {domain, label, map} = presentation, [low, high] = domain;
    const value = low === high ? () => low : project({type: "linear", domain}, 0, 1).invert;
    const positions = low === high ? [0.5] : Array.from({length: ticks}, (_, i) => i / (ticks - 1));
    const format = numberFormatter(positions.map(value), locale, element.format);
    const text = label => measureText(label, font);
    const tickRoom = horizontal ? major / Math.max(1, positions.length - 1) : cross / 3;
    const labels = positions.map(fraction => fitText(format(value(fraction)), tickRoom, text));
    const title = fitText(element.label || label, horizontal ? along - 2 * padding : cross / 3, text);
    const textCross = horizontal ? text("M").height : Math.max(0, ...labels.map(label => text(label).width), text(title).width);
    const size = 2 * padding + ramp + textCross + (title && horizontal ? textCross : 0) + 4;
    if (size >= cross) return {size: 0};
    return {size, major, ramp, font, padding, title, labels, positions, value, map,
        paint: {stroke: color(style, "--x-chart-color-legend-border-color"), "stroke-width": length(style, "--x-chart-color-legend-border-width", 1)},
        ink: color(style, "--x-chart-color-legend-color")};
}

function draw({position, measurement: m}, {group, rect}) {
    // Use bounded native swatches and station labels around the ramp.
    const horizontal = horizontalAxis(position);
    const along = horizontal ? rect.width : rect.height, origin = (along - m.major) / 2;
    const x = rect.x + (horizontal ? origin : m.padding), y = rect.y + (horizontal ? m.padding : origin);
    const swatches = m.positions.length === 1 ? 1 : 32, step = m.major / swatches;
    for (let i = 0; i < swatches; i++) {
        const fraction = swatches === 1 ? 0.5 : i / (swatches - 1);
        const bounds = horizontal ? {x: x + i * step, y, width: step, height: m.ramp}
            : {x, y: y + (swatches - i - 1) * step, width: m.ramp, height: step};
        svgElement("rect", {class: "color-swatch", ...bounds, fill: m.map(m.value(fraction))}, group);
    }
    svgElement("rect", {class: "color-legend-border", x, y, width: horizontal ? m.major : m.ramp,
        height: horizontal ? m.ramp : m.major, fill: "none", ...m.paint}, group);
    const label = (text, x, y, align) => svgText(group, {x, y, "text-anchor": align, "font-size": m.font, fill: m.ink}, text);
    m.positions.forEach((value, i) => horizontal
        ? label(m.labels[i], x + m.major * value, y + m.ramp + m.font, "middle")
        : label(m.labels[i], x + m.ramp + 4, y + (1 - value) * m.major, "start"));
    if (m.title) {
        if (horizontal) label(m.title, x + m.major / 2, y + m.ramp + m.font * 2.2, "middle");
        else label(m.title, x, Math.max(rect.y + m.font / 2, y - m.font), "start");
    }
}

export default {
    contract: {description: "Displays the resolved numerical color ramp of a named series.", properties: {
        series: prop("string", "", {required: true}), position: prop("string", "right", {enum: positions}), label: prop("string", ""),
        tickCount: prop("integer", null, {attributeParser: "json"}), format: prop("object", null), visible: prop("boolean", true)
    }},
    controller: configuration("colorLegend", {className: "chart-color-legend", position: "right", positions, measure, draw})
};
