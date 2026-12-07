import {configuration, dimensions, positions, prop, scaleName} from "../utils/chart-context.js";
import {color, fontSize, length, opacity, svgElement, svgText} from "../utils/svg.js";
import {resizeViewport, viewportRange} from "../utils/chart-viewport.js";

function measure({element, dimension}, {width, height}) {
    // Reserve a single bounded layout strip down the major direction.
    const style = getComputedStyle(element), [along, cross] = dimension === "x" ? [width, height] : [height, width];
    const size = Math.min(length(style, "--x-chart-navigator-size", 32), cross / 3);
    return {size: along >= 16 ? size : 0, padding: length(style, "--x-chart-navigator-padding", 6),
        handle: length(style, "--x-chart-navigator-handle-size", 10),
        track: {fill: color(style, "--x-chart-navigator-track-color"), opacity: opacity(style, "--x-chart-navigator-track-opacity")},
        selection: {fill: color(style, "--x-chart-navigator-selection-color"), "fill-opacity": opacity(style, "--x-chart-navigator-selection-opacity"),
            stroke: color(style, "--x-chart-navigator-selection-border-color"), "stroke-width": length(style, "--x-chart-navigator-selection-border-width", 1)},
        grip: {fill: color(style, "--x-chart-navigator-handle-color"), color: color(style, "--x-chart-navigator-focus-color")},
        ink: color(style, "--x-chart-navigator-label-color"), font: fontSize(style, "--x-chart-navigator-label-font-size")};
}

function draw(part, {group, rect, registerNavigator, context}) {
    // Draw the full-domain track and map both canonical endpoints to the appropriate graphical edges.
    const {viewport, dimension, measurement: paint} = part, {element, scale, domain} = viewport;
    const horizontal = dimension === "x", along = horizontal ? rect.width : rect.height, padding = Math.min(paint.padding, along / 4);
    const length = along - 2 * padding;
    if (!viewport.available || !(length >= 1 && paint.size > 0) || !domain.length) return;
    const thickness = Math.min(10, paint.size / 2);
    const track = horizontal ? {x: rect.x + padding, y: rect.y + (paint.size - thickness) / 2, width: length, height: thickness}
        : {x: rect.x + (paint.size - thickness) / 2, y: rect.y + padding, width: thickness, height: length};
    const geometry = (start, width, cross = 0) => horizontal
        ? {x: track.x + start, y: track.y - cross, width, height: thickness + 2 * cross}
        : {x: track.x - cross, y: track.y + start, width: thickness + 2 * cross, height: width};
    const offset = fraction => length * ((horizontal !== Boolean(scale.reverse)) ? fraction : 1 - fraction);
    const [from, to] = viewportRange(viewport).map(offset), first = Math.min(from, to), extent = Math.abs(to - from);
    const enabled = element.enabled !== false && (scale.categorical ? scale.fullDomain.length > 1 : true);
    const register = (node, role, active) => registerNavigator(node, {part, role, track, active});
    const pan = enabled && element.pan !== false;
    const rangeTrack = svgElement("rect", {...geometry(0, length, Math.min(4, (paint.size - thickness) / 2)), class: "navigator-track",
        "data-active": pan ? "" : null, rx: 3, ...paint.track}, group);
    register(rangeTrack, "track", pan);

    // Keep handles independently focusable and use category indices as numerical ARIA slider positions.
    const [low, high] = [domain[0], domain.at(-1)], full = scale.fullDomain;
    const formatted = value => context.formatObservationValue(scale, value);
    const aria = value => scale.categorical ? full.indexOf(value) + 1 : value;
    const control = (role, label, active, attributes, drawShape) => {
        const node = svgElement("g", {class: "navigator-control", role: role === "range" ? "group" : "slider", tabindex: active ? 0 : null,
            "aria-label": `${scale.name}: ${context.translate(label)}`, "aria-disabled": String(!active), color: paint.grip.color, ...attributes}, group);
        const shape = drawShape(node);
        if (active) {
            // Separate keyboard focus paint from the static navigator geometry used by export.
            const outline = shape.cloneNode(false);
            for (const name of ["fill", "fill-opacity", "stroke", "stroke-width", "color"]) outline.removeAttribute(name);
            outline.setAttribute("class", "navigator-focus");
            outline.setAttribute("aria-hidden", "true");
            node.append(outline);
        }
        register(node, role, active);
    };
    control("range", "Move visible range", pan, {"aria-description": `${formatted(low)} – ${formatted(high)}`}, node =>
        svgElement("rect", {...geometry(first, Math.max(1, extent)), class: "navigator-selection", rx: 2, ...paint.selection}, node));
    const cross = Math.min(4, (paint.size - thickness) / 2);
    const handle = Math.min(paint.handle, length / 4);
    for (const [i, role, value, position] of [[0, "start", low, from], [1, "end", high, to]]) {
        const limit = resizeViewport(viewport, i, 1 - i)[i];
        control(role, i === 0 ? "Start of visible range" : "End of visible range", enabled && element.zoom !== false,
            {"aria-orientation": horizontal ? "horizontal" : "vertical", "aria-valuemin": aria(i ? limit : full[0]),
                "aria-valuemax": aria(i ? full.at(-1) : limit),
                "aria-valuenow": aria(value), "aria-valuetext": formatted(value)}, node =>
                svgElement("rect", {...geometry(position - handle / 2, handle, cross), class: "navigator-handle", rx: 2, ...paint.grip}, node));
    }
    // Endpoint labels fit only on roomy horizontal strips.
    if (horizontal && length >= 240 && paint.size >= thickness + paint.font + 12) {
        for (const [value, fraction] of [[full[0], 0], [full.at(-1), 1]]) {
            const start = offset(fraction) === 0;
            svgText(group, {x: track.x + offset(fraction), y: rect.y + paint.size - 1, fill: paint.ink, "font-size": paint.font,
                "text-anchor": start ? "start" : "end", class: "navigator-label"}, formatted(value));
        }
    }
}

export default {
    contract: {
        description: "Draws a range track and keyboard controls for an existing chart viewport.",
        properties: {scale: scaleName, dimension: prop("string", "", {required: true, enum: dimensions}),
            position: prop("string", "bottom", {enum: positions}), visible: prop("boolean", true)}
    },
    controller: configuration("navigator", {positions, position: "bottom", measure, draw})
};
