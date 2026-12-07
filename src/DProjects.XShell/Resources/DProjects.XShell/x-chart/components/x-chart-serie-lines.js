import {configuration, prop, seriesProperties} from "../utils/chart-context.js";
import {contributeCoordinates, prepareCartesian} from "../utils/chart-data.js";
import {length, svgElement} from "../utils/svg.js";
import {pointObservation} from "../utils/chart-observations.js";
import {geometryAxis, pixelAxis, polylinePath} from "../utils/chart-geometry.js";

const lineWidth = style => length(style, "--x-chart-line-width", 2);

function prepare(serie, context) {
    // Bind paired observations and retain categorical positions at gaps.
    prepareCartesian(serie, context);
    contributeCoordinates(serie);
}

function draw(serie, {group, rect, project, style, observe, bounded}) {
    // Restart at every gap and preserve the original order of valid points.
    const x = project(serie.scales.x, true), y = project(serie.scales.y, false);
    const path = [], markers = [], segment = [];
    const axes = [x, y].map(axis => axis.domain ? geometryAxis(axis, bounded) : pixelAxis);
    const r = length(style, "--x-chart-marker-radius", 3);
    const flush = () => {
        if (!segment.length) return;
        const line = polylinePath(segment.map(({values}) => values), axes);
        if (line) path.push(line);
        for (const {point, marker} of segment) {
            const visible = serie.element.markers || segment.length === 1;
            if (visible) markers.push(marker);
            pointObservation(marker, rect, visible ? r : 0, observe, point);
        }
        segment.length = 0;
    };
    for (const point of serie.points) {
        if (!point.excluded && point.x != null && point.y != null) {
            const px = (bounded && x.boundedMap || x.map)(point.x), py = (bounded && y.boundedMap || y.map)(point.y);
            if (!Number.isFinite(px) || !Number.isFinite(py)) {
                flush();
                observe?.(point, null);
            } else {
                segment.push({point, marker: {cx: px, cy: py}, values: [x.domain ? point.x : px, y.domain ? point.y : py]});
            }
        } else flush();
    }
    flush();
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
