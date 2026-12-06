const namespace = "http://www.w3.org/2000/svg";
let clipId = 0;

export function svgElement(tag, attributes = {}, parent) {
    // All attribute names come from the drawing code. Skip non-finite numeric geometry.
    const node = document.createElementNS(namespace, tag);
    for (const [name, value] of Object.entries(attributes)) {
        if (value != null && (typeof value !== "number" || Number.isFinite(value))) node.setAttribute(name, value);
    }
    parent?.append(node);
    return node;
}

export function clipPlot(defs, rect) {
    // Clip references use generated identifiers, independent of user-supplied names.
    const id = `x-chart-clip-${++clipId}`;
    svgElement("rect", rect, svgElement("clipPath", {id}, defs));
    return `url(#${id})`;
}

export function svgText(group, attributes, value) {
    const node = svgElement("text", attributes, group);
    node.textContent = value;
    return node;
}

export function color(style, property) {
    // SVG presentation values must be CSS colors with no substitutions, escapes or paint servers.
    const value = style.getPropertyValue(property).trim();
    return /^[\w# .,%+()/\-]+$/u.test(value) && !/\b(?:url|var|attr|env)\s*\(/iu.test(value) && CSS.supports("color", value) ? value : null;
}

export function length(style, property, fallback, max = 100) {
    const value = style.getPropertyValue(property).trim();
    const number = /^(?:\d+(?:\.\d+)?|\.\d+)(?:px)?$/u.test(value) ? parseFloat(value) : NaN;
    return number >= 0 && number <= max ? number : fallback;
}

export function opacity(style) {
    const value = style.getPropertyValue("--x-chart-serie-opacity").trim();
    return /^(?:\d+(?:\.\d+)?|\.\d+)$/u.test(value) && Number(value) <= 1 ? Number(value) : null;
}

export function textMeasurer(host) {
    // Use the chart font, in CSS pixels, for both SVG labels and canvas measurement.
    const {fontFamily, fontStyle, fontWeight} = getComputedStyle(host);
    const context = document.createElement("canvas").getContext("2d");
    context.textAlign = "center";
    return (value, size) => {
        context.font = `${fontStyle} ${fontWeight} ${size}px ${fontFamily}`;
        const metrics = context.measureText(value);
        return {width: Math.max(metrics.width, 2 * metrics.actualBoundingBoxLeft, 2 * metrics.actualBoundingBoxRight),
            height: Math.max(size, metrics.fontBoundingBoxAscent + metrics.fontBoundingBoxDescent)};
    };
}
