import {commonSeriesProperties, configuration, positionField, prop} from "./chart-context.js";
import {prepareHierarchy, prepareNetwork, weightShare} from "./chart-relationships.js";
import {color, fitText, fontSize, length, opacity, svgElement, svgText} from "./svg.js";

const shared = {...commonSeriesProperties, fieldId: positionField, fieldLabel: prop("string", ""), labels: prop("boolean", true)};
export const hierarchyProperties = {...shared, fieldParent: positionField, maxDepth: prop("integer", null, {attributeParser: "json"})};
export const networkProperties = {...shared, edgeTable: positionField, fieldSource: positionField, fieldTarget: positionField};
export const orientations = ["horizontal", "vertical"];

export function relationalSeries(description, type, properties, prepareLayout, draw, symbol) {
    // All relational series participate in ordinary chart preparation, paint, legends and observation overlays.
    const hierarchy = Object.hasOwn(properties, "fieldParent"), weighted = Object.hasOwn(properties, "fieldValue");
    return {contract: {description, properties}, controller: configuration("series", {
        coordinate: "none", className: `relational ${type}`, structuredFields: true,
        prepare(serie, {dataset, categoryPalette}) {
            if (hierarchy) {
                serie.relations = prepareHierarchy(serie.table, serie.element, weighted);
                const depth = serie.element.maxDepth;
                if (depth != null && (!Number.isInteger(depth) || depth < 0)) throw new Error("Hierarchy maxDepth must be a nonnegative integer.");
                serie.depth = depth ?? Infinity;
            } else serie.relations = prepareNetwork(dataset, serie.table, serie.element, weighted);
            const {nodes} = serie.relations, identities = nodes.map(node => hierarchy ? node.branch : node.id);
            const palette = serie.table ? categoryPalette(new Set(identities)) : new Map();
            for (const [i, node] of nodes.entries()) node.paint = {"data-palette": palette.get(identities[i]), color: serie.paint.color};
            const key = `--x-chart-${type}-`, {style} = serie;
            serie.ink = color(style, key + "label-color");
            serie.font = fontSize(style, key + "label-font-size");
            prepareLayout(serie, key);
        },
        draw(serie, context) {
            // Completely transparent paint is presentation-only and cannot receive focus or pointer hits.
            draw(serie, serie.paint.opacity === 0 ? {...context, observe: null} : context);
        },
        legend(serie) {
            return [{label: serie.label || serie.element.name || type[0].toUpperCase() + type.slice(1),
                symbol(group, x, y, size) {symbol(group, x, y, size);}}];
        }
    })};
}

export function paintOptions(style, key, name, fallback = 1) {
    // Lengths and paints are validated before being sent to the SVG renderer.
    return {stroke: color(style, key + name), "stroke-width": length(style, key + name + "-width", fallback)};
}

export function edgeOptions(style, key) {
    return {stroke: color(style, key + "edge-color"), "stroke-width": length(style, key + "edge-width", 1.5),
        opacity: opacity(style, key + "edge-opacity"), fill: "none"};
}

export function mark(group, tag, node, shape, paint = null) {
    return svgElement(tag, {class: "series-paint relational-mark", ...node.paint, ...shape, ...paint}, group);
}

export function drawLabel(serie, group, context, text, x, y, width, height = Infinity) {
    // Give text a bounded region, and omit it when even a fitted line is too tall.
    const {font, ink} = serie;
    if (!serie.element.labels || font <= 0 || font > height || width < font) return;
    const measure = value => context.measureText(value, font), value = fitText(text, width, measure);
    if (value && measure(value).height <= height) {
        svgText(group, {class: "relational-label", x, y, fill: ink, "font-size": font, "text-anchor": "middle"}, value);
    }
}

export function hierarchyPresentation(serie, node) {
    // Resolve a bounded breadcrumb on demand; deep hierarchies need no per-node path copies.
    return {heading: node.text, omitFields: ["label", "parent", ...(node.children.length ? ["value"] : [])],
        symbolPaint: node.paint, details() {
            const path = [];
            for (let at = node; at && path.length < 16; at = at.parentNode) path.push(at.text.slice(0, 256));
            if (node.depth >= 16) path.push("…");
            const rows = [];
            if (node.parentNode) {
                rows.push({label: "Parent", value: node.parentNode.text}, {label: "Path", value: path.reverse().join(" / ")});
            }
            if (node.weight) {
                rows.push({label: "Derived subtree total", value: node.weight, format: "total"},
                    {label: "Share of hierarchy", value: weightShare(node.weight, serie.relations.weight), format: "percent"});
                if (node.parentNode) rows.push({label: "Share of parent", value: weightShare(node.weight, node.parentNode.weight), format: "percent"});
            }
            return rows;
        }};
}

export function edgePresentation(edge, paint) {
    return {heading: edge.from.text + " → " + edge.to.text, symbolPaint: paint, omitFields: ["source", "target"],
        details: () => [{label: "Source", value: edge.from.text}, {label: "Target", value: edge.to.text}]};
}

export function connectedSymbol(group, x, y, size, tree = false) {
    // Use real marks in the ordinary legend rather than a separate relational key.
    const offset = size / 3, end = x + size - offset, start = x + offset, r = size / 6;
    for (const dy of tree ? [-offset, offset] : [offset]) {
        svgElement("line", {x1: start, y1: y - (tree ? 0 : offset), x2: end, y2: y + dy, stroke: "currentColor"}, group);
        svgElement("circle", {cx: end, cy: y + dy, r, fill: "currentColor"}, group);
    }
    svgElement("circle", {cx: start, cy: y - (tree ? 0 : offset), r, fill: "currentColor"}, group);
}
