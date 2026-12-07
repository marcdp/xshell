import {choice, configuration, polarDimensions, prop, scaleName} from "../utils/chart-context.js";
import {formatScaleLabels} from "../utils/chart-format.js";
import {polarLine, radians} from "../utils/chart-polar.js";
import {color, fitText, fontSize, length, svgElement, svgText} from "../utils/svg.js";

function prepare(part, resolve) {
    // Radial directions use the same directed angular origin as the plot.
    const {element} = part;
    part.scale = resolve(element.scale);
    part.dimension = choice(element, "dimension", polarDimensions);
    if (part.dimension === "radius" && !Number.isFinite(element.angle ?? 0)) throw new Error("Polar axis angle must be finite.");
}

function measure(part, {radius, measureText, locale}) {
    // Reserve bounded radial room before any series or guides project data.
    const {element, scale, values, dimension} = part, style = getComputedStyle(element);
    const font = fontSize(style, "--x-chart-polar-axis-font-size");
    const tick = element.ticks ? length(style, "--x-chart-polar-axis-tick-size", 4) : 0;
    const gap = length(style, "--x-chart-polar-axis-label-gap", 4);
    const format = formatScaleLabels(scale, values, element.format, locale, element.tickInterval ?? (values.length > 1 ? values[1] - values[0] : null));
    const text = value => measureText(value, font), room = Math.max(0, radius * 0.32 - tick - gap);
    const labels = element.labels && room >= font / 2 ? values.map(value => fitText(format(value), room, text)) : [];
    const title = fitText(element.label, radius, text);
    const labelExtent = labels.length ? labels.reduce((max, label) => Math.max(max, text(label).width, text(label).height / 2), 0) : 0;
    const inset = Math.min(radius * 0.42, tick + (labelExtent ? gap + labelExtent : 0) + (title && dimension === "angle" ? font : 0));
    return {font, tick, gap, labels, title, inset, paint: {stroke: color(style, "--x-chart-polar-axis-color"),
        "stroke-width": length(style, "--x-chart-polar-axis-width", 1)}};
}

function draw(part, {group, polar, measurement: m}) {
    // Label ticks in screen orientation. Keep axes, grid and marks on one projection.
    if (!(polar.outer > 0)) return;
    const {element, dimension, scale, values} = part, angular = dimension === "angle";
    const direction = radians(((element.angle ?? 0) % 360 + 360) % 360);
    if (!angular && direction > polar.sweep) return;
    const projection = polar.project(scale, dimension);
    if (element.line) polarLine(polar, angular ? "radius" : "angle", angular ? polar.outer : direction, group, m.paint);
    const text = (value, {x, y}, align) => {
        if (value) svgText(group, {x, y, "text-anchor": align, "font-size": m.font, fill: m.paint.stroke}, value);
    };
    values.forEach((value, i) => {
        const coordinate = projection.map(value);
        if (!Number.isFinite(coordinate) || angular && polar.full && !scale.categorical && coordinate === polar.sweep
            && values.includes(projection.invert(0))) return;
        if (angular) {
            const edge = polar.at(coordinate, polar.outer + m.tick + m.gap);
            const dx = edge.x - polar.cx;
            if (m.tick) svgElement("line", {...polar.spoke(coordinate, polar.outer, polar.outer + m.tick), ...m.paint}, group);
            text(m.labels[i], edge, Math.abs(dx) < 1 ? "middle" : dx < 0 ? "end" : "start");
        } else {
            const a = polar.at(direction, coordinate), perpendicular = polar.start + polar.direction * direction + Math.PI / 2;
            const dx = Math.cos(perpendicular), dy = Math.sin(perpendicular);
            if (m.tick) svgElement("line", {x1: a.x, y1: a.y, x2: a.x + dx * m.tick, y2: a.y + dy * m.tick, ...m.paint}, group);
            const distance = m.tick + m.gap + (Math.abs(dx) < 0.4 ? m.font / 2 : 0);
            text(m.labels[i], {x: a.x + dx * distance, y: a.y + dy * distance}, Math.abs(dx) < 0.4 ? "middle" : dx < 0 ? "end" : "start");
        }
    });
    if (m.title) {
        const at = angular ? {x: polar.cx, y: polar.cy + polar.outer + m.inset - m.font / 2}
            : polar.at(direction + Math.PI / 7, polar.outer * 0.6);
        text(m.title, at, "middle");
    }
}

export default {
    contract: {description: "Draws a mathematical angular or radial axis within a polar plot.", properties: {
        scale: scaleName, dimension: prop("string", "", {required: true, enum: polarDimensions}), label: prop("string", ""),
        visible: prop("boolean", true), line: prop("boolean", true), ticks: prop("boolean", true), labels: prop("boolean", true),
        tickCount: prop("integer", null, {attributeParser: "json"}), tickInterval: prop("number", null), format: prop("object", null), angle: prop("number", 0)
    }},
    controller: configuration("polarAxis", {prepare, measure, draw})
};
