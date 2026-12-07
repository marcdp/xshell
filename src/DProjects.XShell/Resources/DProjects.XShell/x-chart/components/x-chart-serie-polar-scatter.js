import {configuration} from "../utils/chart-context.js";
import {pointObservation} from "../utils/chart-observations.js";
import {polarPosition, polarSeriesProperties, polarSymbol, preparePolar} from "../utils/chart-polar-series.js";
import {color, length, svgElement} from "../utils/svg.js";

function prepare(serie, context) {
    // Preserve each row, including coincident points, in source drawing order.
    preparePolar(serie, context, ["point", "band", "linear", "time"], ["linear", "logarithmic"]);
    serie.radius = length(serie.style, "--x-chart-polar-scatter-radius", 4);
    serie.markerPaint = {stroke: color(serie.style, "--x-chart-polar-scatter-stroke"),
        "stroke-width": length(serie.style, "--x-chart-polar-scatter-stroke-width", 1)};
}

function draw(serie, {group, rect, polar, observe}) {
    // The chart owns circular clipping and eligible pointer bounds.
    for (const point of serie.points) {
        const position = polarPosition(serie, polar, point);
        if (!position || !serie.radius) {
            observe?.(point, null);
            continue;
        }
        svgElement("circle", {...position, r: serie.radius, ...serie.markerPaint}, group);
        pointObservation(position, rect, serie.radius, observe, point, {outline: true});
    }
}

function legend(serie) {
    return polarSymbol(serie, "fieldRadius", (group, x, y, size) => {
        svgElement("circle", {class: "polar-scatter-symbol", cx: x + size / 2, cy: y, r: Math.min(serie.radius ?? 4, size / 2), ...serie.markerPaint}, group);
    });
}

export default {
    contract: {description: "Positions independent observations on angular and radial scales.", properties: polarSeriesProperties},
    controller: configuration("series", {coordinate: "polar", className: "polar-scatter", prepare, draw, legend})
};
