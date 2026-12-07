import {alignments, choice, dimensions, prop, referenceLayers, positioningDimensions, scaleName} from "./chart-context.js";
import {alignedOffset, color, fitText, fontSize, svgText, textAnchor} from "./svg.js";

export const scaleConsumerProperties = {
    scale: scaleName, dimension: prop("string", "", {required: true, enum: dimensions}), visible: prop("boolean", true)
};

export function referenceProperties(align, layer) {
    return {...scaleConsumerProperties, dimension: prop("string", "", {required: true, enum: positioningDimensions}), label: prop("string", ""), labelAlign: prop("string", align, {enum: alignments}),
        layer: prop("string", layer, {enum: referenceLayers})};
}

export function prepareScaleConsumer(graphic, resolve) {
    const {element} = graphic;
    graphic.dimension = choice(element, "dimension", dimensions);
    graphic.scale = resolve(element.scale);
}

export function prepareReference(graphic, resolve, defaultAlign, defaultLayer) {
    graphic.dimension = choice(graphic.element, "dimension", positioningDimensions);
    graphic.scale = resolve(graphic.element.scale);
    graphic.align = choice(graphic.element, "labelAlign", alignments, defaultAlign);
    graphic.layer = choice(graphic.element, "layer", referenceLayers, defaultLayer);
}

export function referenceValue(element, property, scale) {
    // Give errors enough context to identify the authored value and its scale.
    try {
        return scale.parse(element[property]);
    } catch (error) {
        throw new Error(`<${element.localName}> ${property}: ${error.message}`, {cause: error});
    }
}

export function inDomain(scale, value) {
    return scale.categorical ? scale.domain.includes(value) : value >= scale.domain[0] && value <= scale.domain[1];
}

export function referenceInterval(scale, projection, from, to) {
    // Intersect in data units before projecting potentially extreme values.
    if (scale.categorical) {
        if (!inDomain(scale, from) || !inDomain(scale, to)) return null;
    } else {
        [from, to] = [Math.max(scale.domain[0], Math.min(from, to)), Math.min(scale.domain[1], Math.max(from, to))];
        if (from >= to) return null;
    }
    const a = projection.map(from), b = projection.map(to);
    const half = scale.type === "band" ? projection.bandwidth / 2 : 0;
    const start = Math.min(a, b) - half, end = Math.max(a, b) + half;
    return end > start ? [start, end] : null;
}

export function dimensionLine(rect, dimension, point) {
    return dimension === "x" ? {x1: point, x2: point, y1: rect.y, y2: rect.y + rect.height}
        : {x1: rect.x, x2: rect.x + rect.width, y1: point, y2: point};
}

export function drawReferenceLabel({element, align, dimension}, {group, rect, style, measureText}, point, role) {
    // Align along the line or interval and keep the label inside the plot when it fits.
    if (!element.label) return;
    const font = fontSize(style, `--x-chart-reference-${role}-label-font-size`);
    const measure = value => measureText(value, font);
    const value = fitText(element.label, rect.width - 8, measure);
    const {width, height} = measure(value);
    if (!value || height + 4 > rect.height) return;
    const vertical = dimension === "x", padding = 4;
    const left = rect.x + padding, top = rect.y + padding;
    const x = vertical ? Math.max(left, Math.min(point + padding, rect.x + rect.width - padding - width))
        : left + alignedOffset(align, rect.width - 2 * padding);
    const y = vertical ? top + height / 2 + alignedOffset(align, Math.max(0, rect.height - 2 * padding - height))
        : Math.max(top + height / 2, Math.min(point - padding - height / 2, rect.y + rect.height - padding - height / 2));
    svgText(group, {class: "reference-label", x, y, "text-anchor": vertical ? "start" : textAnchor(align), "font-size": font,
        fill: color(style, `--x-chart-reference-${role}-label-color`)}, value);
}
