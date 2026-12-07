import {configuration} from "../utils/chart-context.js";
import {fractionStyle} from "../utils/chart-interval-series.js";
import {polarSeriesProperties, polarSymbol, preparePolar} from "../utils/chart-polar-series.js";
import {sectorGeometry} from "../utils/chart-radial.js";
import {inDomain} from "../utils/chart-references.js";
import {color, length, opacity, svgElement} from "../utils/svg.js";

function prepare(serie, context) {
    // A band supplies angular width. The magnitude retains a mathematical zero baseline.
    preparePolar(serie, context, ["band"], ["linear"], {zero: true});
    serie.ratio = fractionStyle(serie.style, "--x-chart-polar-bars-width-ratio", 1);
    serie.sectorPaint = {"fill-opacity": opacity(serie.style, "--x-chart-polar-bars-opacity"),
        stroke: color(serie.style, "--x-chart-polar-bars-stroke"), "stroke-width": length(serie.style, "--x-chart-polar-bars-stroke-width", 1)};
}

function draw(serie, {group, polar, observe}) {
    // Intersect radial intervals with explicit bounds before projecting either edge.
    const {scales: {angle, radius}, points, ratio, sectorPaint} = serie;
    const angular = polar.project(angle, "angle"), radial = polar.project(radius, "radius");
    for (const point of points) {
        let geometry = null;
        if (point.radius > radius.domain[0] && inDomain(angle, point.angle)) {
            const baseline = radial.map(radius.domain[0]), magnitude = radial.map(Math.min(radius.domain[1], point.radius));
            const center = angular.map(point.angle), half = angular.bandwidth * ratio / 2;
            geometry = polar.sector(Math.max(0, center - half), Math.min(polar.sweep, center + half),
                Math.min(baseline, magnitude), Math.max(baseline, magnitude));
            if (geometry) svgElement("path", {class: "polar-bar", d: geometry.path, ...sectorPaint}, group);
        }
        observe?.(point, geometry);
    }
}

function legend(serie) {
    return polarSymbol(serie, "fieldRadius", (group, x, y, size) => {
        const geometry = sectorGeometry({cx: x + size / 2, cy: y + size / 2, outer: size, inner: size / 4,
            start: -Math.PI / 2, direction: 1, from: -0.5, to: 0.5}, {x, y: y - size, width: size, height: 2 * size});
        svgElement("path", {class: "polar-bar", d: geometry?.path, ...serie.sectorPaint}, group);
    });
}

export default {
    contract: {description: "Draws nonnegative magnitudes as sectors on angular bands.", properties: polarSeriesProperties},
    controller: configuration("series", {coordinate: "polar", className: "polar-bars", prepare, draw, legend})
};
