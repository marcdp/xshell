import {configuration, prop, seriesProperties} from "../utils/chart-context.js";
import {contributeCoordinates, prepareCartesian} from "../utils/chart-data.js";
import {length, svgElement} from "../utils/svg.js";
import {pointObservation} from "../utils/chart-observations.js";

const lineWidth = style => length(style, "--x-chart-line-width", 2);

function prepare(serie, context) {
    // Bind paired observations and retain categorical positions at gaps.
    prepareCartesian(serie, context);
    contributeCoordinates(serie);
}

function draw(serie, {group, rect, project, style, observe}) {
    // Restart at every gap and preserve the original order of valid points.
    const x = project(serie.scales.x, true), y = project(serie.scales.y, false);
    const path = [], markers = [];
    const r = length(style, "--x-chart-marker-radius", 3);
    let segmentSize = 0, first;
    const addMarker = (marker, point) => {
        markers.push(marker);
        pointObservation(marker, rect, r, observe, point);
    };
    for (const point of serie.points) {
        if (!point.excluded && point.x != null && point.y != null) {
            const px = x.map(point.x), py = y.map(point.y);
            const marker = {cx: px, cy: py};
            path.push(`${segmentSize ? "L" : "M"}${px},${py}`);
            if (segmentSize++ === 0) first = {marker, point};
            if (serie.element.markers) addMarker(marker, point);
            else if (segmentSize > 1) {
                if (segmentSize === 2 && observe) pointObservation(first.marker, rect, 0, observe, first.point);
                if (observe) pointObservation(marker, rect, 0, observe, point);
            }
        } else {
            if (segmentSize === 1 && !serie.element.markers) addMarker(first.marker, first.point);
            segmentSize = 0;
        }
    }
    if (segmentSize === 1 && !serie.element.markers) addMarker(first.marker, first.point);
    if (path.length) svgElement("path", {d: path.join(" "), "stroke-width": lineWidth(style)}, group);
    for (const marker of markers) svgElement("circle", {...marker, r}, group);
}

function legend({element, label, columnLabel, style}) {
    // Match the stroke of the plotted series.
    const width = lineWidth(style);
    return [{label: label || columnLabel(element.fieldY), symbol(group, x, y, size) {
        svgElement("line", {x1: x, x2: x + size, y1: y, y2: y, stroke: "currentColor", "stroke-width": width}, group);
    }}];
}

export default {
    contract: {
        description: "Draws a line in source row order, with optional point markers.",
        properties: {...seriesProperties, markers: prop("boolean", false)}
    },
    controller: configuration("series", {className: "lines", prepare, draw, legend})
};
