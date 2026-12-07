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

export function clipPlot(defs, rect, draw) {
    // Clip references use generated identifiers, independent of user-supplied names.
    const id = `x-chart-clip-${++clipId}`;
    const group = svgElement("clipPath", {id}, defs);
    if (draw) draw(group);
    else svgElement("rect", rect, group);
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

export function fontSize(style, property, theme = "small", fallback = 12, max = 64) {
    // Measure and draw with the same validated theme or Component font size.
    return length(style, property, length(style, `--x-font-size-${theme}`, fallback, max), max);
}

export function opacity(style, property = "--x-chart-serie-opacity") {
    const value = style.getPropertyValue(property).trim();
    return /^(?:\d+(?:\.\d+)?|\.\d+)$/u.test(value) && Number(value) <= 1 ? Number(value) : null;
}

export function dashArray(style, property) {
    // Accept a bounded list of unitless SVG lengths or CSS pixel lengths.
    const value = style.getPropertyValue(property).trim();
    if (value === "none") return value;
    if (!value || value.length > 256) return null;
    const parts = value.split(/\s*,\s*|\s+/u);
    if (parts.length > 32 || !parts.every(part => /^(?:\d+(?:\.\d+)?|\.\d+)(?:px)?$/u.test(part) && parseFloat(part) <= 1000)) return null;
    return parts.map(part => parseFloat(part)).join(" ");
}

export function fontWeight(style, property, fallback) {
    const value = style.getPropertyValue(property).trim();
    if (value === "normal" || value === "bold") return value;
    return /^\d{1,4}$/u.test(value) && Number(value) >= 1 && Number(value) <= 1000 ? Number(value) : fallback;
}

export const textAnchor = align => align === "center" ? "middle" : align;

export function alignedOffset(align, available) {
    return available * (align === "center" ? 0.5 : align === "end" ? 1 : 0);
}

export function textMeasurer(host) {
    // Use the chart font, in CSS pixels, for both SVG labels and canvas measurement.
    const {fontFamily, fontStyle, fontWeight} = getComputedStyle(host);
    const context = document.createElement("canvas").getContext("2d");
    context.textAlign = "center";
    return (value, size, weight = fontWeight) => {
        context.font = `${fontStyle} ${weight} ${size}px ${fontFamily}`;
        const metrics = context.measureText(value);
        return {width: Math.max(metrics.width, 2 * metrics.actualBoundingBoxLeft, 2 * metrics.actualBoundingBoxRight),
            height: Math.max(size, metrics.fontBoundingBoxAscent + metrics.fontBoundingBoxDescent)};
    };
}

export function fitText(value, width, measure) {
    // Find the longest fitting prefix without splitting grapheme clusters.
    if (width <= 0) return "";
    if (measure(value).width <= width) return value;
    if (measure("…").width > width) return "";
    const characters = Array.from(new Intl.Segmenter().segment(value), segment => segment.index);
    let low = 0, high = characters.length - 1;
    while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        if (measure(value.slice(0, characters[middle]) + "…").width <= width) low = middle;
        else high = middle - 1;
    }
    return value.slice(0, characters[low]) + "…";
}
