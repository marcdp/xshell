import {configuration, prop} from "../utils/chart-context.js";
import {pointObservation} from "../utils/chart-observations.js";
import {polarPosition, polarSeriesProperties, polarSymbol, preparePolar} from "../utils/chart-polar-series.js";
import {length, opacity, svgElement} from "../utils/svg.js";

function prepare(serie, context) {
    // Radar connectivity needs one observation per angular category.
    preparePolar(serie, context, ["point", "band"], ["linear", "logarithmic"], {unique: true});
    serie.fill = opacity(serie.style, "--x-chart-radar-opacity") ?? 0.22;
    serie.width = length(serie.style, "--x-chart-radar-line-width", 1.5);
    serie.radius = length(serie.style, "--x-chart-radar-marker-radius", 3);
}

function draw(serie, {group, rect, polar, observe}) {
    // Use domain order for geometry and source order for observation registration.
    const {element, points, scales, width, radius, fill} = serie;
    const positions = new Map(points.map(point => [point.angle, {point, position: polarPosition(serie, polar, point)}]));
    const vertices = scales.angle.domain.map(value => positions.get(value)).map(vertex => vertex?.position ? vertex : null);
    const complete = polar.full && vertices.length >= 3 && vertices.every(Boolean);
    const firstGap = vertices.indexOf(null), connected = new Set();
    const ordered = polar.full && firstGap >= 0 ? [...vertices.slice(firstGap + 1), ...vertices.slice(0, firstGap + 1)] : vertices;
    const commands = [];
    let prior = null;
    for (const vertex of ordered) {
        if (!vertex) {
            prior = null;
            continue;
        }
        const {cx, cy} = vertex.position;
        commands.push(`${prior ? "L" : "M"}${cx},${cy}`);
        if (element.line && width && prior && (prior.position.cx !== cx || prior.position.cy !== cy)) {
            connected.add(prior.point);
            connected.add(vertex.point);
        }
        prior = vertex;
    }
    const path = commands.join(" ") + (complete ? " Z" : "");

    // Fill only a nondegenerate closed polygon. Isolated observations need actual markers.
    if (complete && element.fill && fill > 0) {
        const area = vertices.reduce((sum, {position: a}, i) => {
            const b = vertices[(i + 1) % vertices.length].position;
            return sum + (a.cx - polar.cx) * (b.cy - polar.cy) - (b.cx - polar.cx) * (a.cy - polar.cy);
        }, 0);
        if (area) {
            svgElement("path", {class: "radar-fill area-fill", d: path, "fill-opacity": fill}, group);
            for (const {point} of vertices) connected.add(point);
        }
    }
    if (element.line && width && connected.size) svgElement("path", {class: "radar-line", d: path, "stroke-width": width}, group);
    for (const point of points) {
        const position = positions.get(point.angle).position, marker = element.markers && radius > 0;
        if (position && marker) svgElement("circle", {...position, r: radius}, group);
        if (position && (marker || connected.has(point))) pointObservation(position, rect, marker ? radius : 0, observe, point, {outline: marker});
        else observe?.(point, null);
    }
}

function legend(serie) {
    return polarSymbol(serie, "fieldRadius", (group, x, y, size) => {
        svgElement("polygon", {class: "radar-symbol", points: `${x},${y} ${x + size / 2},${y - size / 2} ${x + size},${y + size / 3} ${x + size / 3},${y + size / 2}`}, group);
    });
}

export default {
    contract: {description: "Connects authored radial values in angular category order.", properties: {
        ...polarSeriesProperties, fill: prop("boolean", true), line: prop("boolean", true), markers: prop("boolean", false)
    }},
    controller: configuration("series", {coordinate: "polar", className: "radar", prepare, draw, legend})
};
