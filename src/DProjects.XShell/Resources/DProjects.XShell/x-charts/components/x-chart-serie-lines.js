import {configuration, prop, seriesProperties} from "../utils/chart-context.js";
import {length, svgElement} from "../utils/svg.js";

function draw(serie, {group, x, y, style}) {
    // Restart at every gap and preserve the original order of valid points.
    const path = [], markers = [];
    let connected = false;
    for (const point of serie.points) {
        const px = point.x == null ? NaN : x.map(point.x), py = point.y == null ? NaN : y.map(point.y);
        if (Number.isFinite(px) && Number.isFinite(py)) {
            path.push(`${connected ? "L" : "M"}${px},${py}`);
            if (serie.element.markers) markers.push({cx: px, cy: py});
            connected = true;
        } else {
            connected = false;
        }
    }
    if (path.length) svgElement("path", {d: path.join(" "), "stroke-width": length(style, "--x-chart-line-width", 2)}, group);
    const r = length(style, "--x-chart-marker-radius", 3);
    for (const marker of markers) svgElement("circle", {...marker, r}, group);
}

export default {
    contract: {
        description: "Draws a line in source row order, with optional point markers.",
        properties: {...seriesProperties, markers: prop("boolean", false)}
    },
    controller: configuration("series", {className: "lines", draw})
};
