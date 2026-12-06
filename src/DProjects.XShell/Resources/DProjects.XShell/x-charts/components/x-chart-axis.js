import {configuration, prop} from "../utils/chart-context.js";
import {horizontalAxis} from "../utils/chart-layout.js";
import {tickValues} from "../utils/chart-scales.js";
import {color, length, svgElement, svgText} from "../utils/svg.js";

function measure(axis, {measureText, locale}) {
    // Resolve formatting and presentation before reserving room for tick labels and titles.
    const {element, scale, position} = axis, horizontal = horizontalAxis(position);
    const style = getComputedStyle(element);
    const font = length(style, "--x-chart-axis-label-font-size", 12, 64);
    const rotation = element.labelRotation ?? 0;
    if (!Number.isFinite(rotation)) throw new Error("Axis label rotation must be a finite number.");
    const ticks = element.ticks ? 5 : 0;
    const values = tickValues(scale, element.tickCount, element.tickInterval);
    const format = formatLabels(scale, element.format, locale, element.tickInterval ?? (values.length > 1 ? values[1] - values[0] : null));
    const labels = element.labels ? values.map(format) : [];
    const radians = (rotation % 360) / 180 * Math.PI;
    const sin = Math.abs(Math.sin(radians)), cos = Math.abs(Math.cos(radians));
    const extents = labels.map(label => {
        const {width, height} = measureText(label, font);
        return {width: width * cos + height * sin, height: width * sin + height * cos};
    });
    const outward = Math.max(0, ...extents.map(extent => horizontal ? extent.height : extent.width));
    const along = Math.max(0, ...extents.map(extent => horizontal ? extent.width : extent.height));
    const title = element.label || "";
    const labelOffset = labels.length ? ticks + 4 + outward / 2 : 0;
    const content = labels.length ? ticks + 4 + outward : ticks;
    const titleHeight = title ? measureText(title, font).height : 0;
    const titleOffset = content + 5 + titleHeight / 2;
    return {start: along / 2, end: along / 2, size: title ? content + 5 + titleHeight : content,
        values, labels, ticks, font, rotation: rotation % 360, title, labelOffset, titleOffset,
        paint: color(style, "--x-chart-axis-color")};
}

function formatLabels(scale, options, locale, interval) {
    // Restrict formatting to Intl options and use the application's language and UTC by default.
    if (options != null && (typeof options !== "object" || Array.isArray(options))) throw new Error("Axis format must be an Intl options object.");
    if (scale.categorical) {
        if (options != null) throw new Error("Axis format applies to numerical and time scales.");
        return String;
    }
    if (scale.type !== "time") return new Intl.NumberFormat(locale, options ?? {maximumSignificantDigits: 8}).format;
    const span = scale.domain[1] - scale.domain[0];
    const step = interval ?? span;
    const defaults = step >= 86_400_000 ? {dateStyle: "medium"} : step < 1000
        ? {hour: "numeric", minute: "numeric", second: "numeric", fractionalSecondDigits: 3}
        : {dateStyle: "short", timeStyle: "medium"};
    return new Intl.DateTimeFormat(locale, {timeZone: "UTC", ...options ?? defaults}).format;
}

function draw(axis, {group, rect, projection}) {
    // Position the baseline and its ticks in the local or shared graphical range.
    const {element, position, offset, measurement: m} = axis;
    const horizontal = horizontalAxis(position), direction = position === "bottom" || position === "right" ? 1 : -1;
    const start = horizontal ? rect.x : rect.y, end = start + (horizontal ? rect.width : rect.height);
    const edge = (horizontal ? rect.y : rect.x) + (direction > 0 ? (horizontal ? rect.height : rect.width) : 0);
    const baseline = edge + offset * direction;
    if (m.paint) group.setAttribute("color", m.paint);
    group.setAttribute("font-size", m.font);
    const line = (a, b, near, far) => svgElement("line", horizontal ? {x1: a, x2: b, y1: near, y2: far}
        : {x1: near, x2: far, y1: a, y2: b}, group);
    const label = (along, out, value, rotation) => {
        const [x, y] = horizontal ? [along, baseline + out * direction] : [baseline + out * direction, along];
        svgText(group, {x, y, transform: rotation ? `rotate(${rotation} ${x} ${y})` : null}, value);
    };
    if (element.line) line(start, end, baseline, baseline);
    m.values.forEach((value, i) => {
        const point = projection.map(value);
        if (!Number.isFinite(point)) return;
        if (m.ticks) line(point, point, baseline, baseline + m.ticks * direction);
        if (i < m.labels.length) label(point, m.labelOffset, m.labels[i], m.rotation);
    });
    if (m.title) label((start + end) / 2, m.titleOffset, m.title, horizontal ? 0 : direction * 90);
}

export default {
    contract: {
        description: "Draws ticks, labels and an optional title for an existing scale.",
        properties: {
            scale: prop("string", "", {required: true}), position: prop("string", "left"), label: prop("string", ""), visible: prop("boolean", true),
            line: prop("boolean", true), ticks: prop("boolean", true), labels: prop("boolean", true),
            tickCount: prop("integer", null, {attributeParser: "json"}), tickInterval: prop("number", null),
            labelRotation: prop("number", 0), format: prop("object", null)
        }
    },
    controller: configuration("axis", {measure, draw})
};
