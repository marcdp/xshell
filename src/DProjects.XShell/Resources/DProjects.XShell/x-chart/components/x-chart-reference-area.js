import {configuration, scaleValue} from "../utils/chart-context.js";
import {drawReferenceLabel, inDomain, prepareReference, referenceInterval, referenceProperties, referenceValue} from "../utils/chart-references.js";
import {polarReferenceLabel} from "../utils/chart-polar.js";
import {color, length, opacity, svgElement} from "../utils/svg.js";

function prepare(graphic, resolve) {
    // Resolve both endpoints before drawing any interval.
    prepareReference(graphic, resolve, "center", "background");
    graphic.from = referenceValue(graphic.element, "from", graphic.scale);
    graphic.to = referenceValue(graphic.element, "to", graphic.scale);
}

function draw(graphic, context) {
    // Span the orthogonal dimension and use the domain intersection in the referenced dimension.
    const {scale, from, to, dimension} = graphic, {group, rect, project, style} = context;
    const paint = {fill: color(style, "--x-chart-reference-area-color"),
        "fill-opacity": opacity(style, "--x-chart-reference-area-opacity"), stroke: color(style, "--x-chart-reference-area-border-color"),
        "stroke-width": length(style, "--x-chart-reference-area-border-width", 1)};
    if (context.polar) {
        drawPolarArea(graphic, context, paint);
        return;
    }
    const horizontal = dimension === "x";
    const interval = referenceInterval(scale, project(scale, horizontal), from, to);
    if (!interval) return;
    const [start, end] = interval;
    const bounds = horizontal ? {...rect, x: start, width: end - start} : {...rect, y: start, height: end - start};
    svgElement("rect", {...bounds, ...paint}, group);
    drawReferenceLabel(graphic, context, (start + end) / 2, "area");
}

function drawPolarArea(graphic, context, paint) {
    // Project complete category slots or a clipped continuous interval in directed offsets.
    const {scale, from, to, dimension} = graphic, {group, polar} = context;
    const projection = polar.project(scale, dimension);
    let intervals;
    if (dimension === "angle" && scale.categorical) {
        if (!inDomain(scale, from) || !inDomain(scale, to)) return;
        const a = scale.domain.indexOf(from), b = scale.domain.indexOf(to);
        const slots = scale.domain.slice(Math.min(a, b), Math.max(a, b) + 1).flatMap(value => {
            const [low, high] = projection.slot(value);
            if (low < 0) return [[0, high], [polar.sweep + low, polar.sweep]];
            if (high > polar.sweep) return [[0, high - polar.sweep], [low, polar.sweep]];
            return [[low, high]];
        }).sort((a, b) => a[0] - b[0]);
        intervals = [];
        for (const slot of slots) {
            const previous = intervals.at(-1);
            if (previous && slot[0] <= previous[1] + 8 * Number.EPSILON) previous[1] = Math.max(previous[1], slot[1]);
            else intervals.push(slot);
        }
    } else {
        const interval = referenceInterval(scale, projection, from, to);
        if (!interval) return;
        intervals = [interval];
    }
    const paths = intervals.map(([a, b]) => dimension === "angle" ? polar.sector(a, b)?.path : polar.sector(0, polar.sweep, a, b)?.path).filter(Boolean);
    if (!paths.length) return;
    svgElement("path", {d: paths.join(" "), ...paint}, group);
    const [a, b] = intervals.reduce((best, item) => item[1] - item[0] > best[1] - best[0] ? item : best);
    polarReferenceLabel(graphic, context, (a + b) / 2, "area");
}

export default {
    contract: {
        description: "Highlights an interval on an existing scale.",
        properties: {...referenceProperties("center", "background"), from: scaleValue, to: scaleValue}
    },
    controller: configuration("graphic", {className: "reference-area", prepare, draw})
};
