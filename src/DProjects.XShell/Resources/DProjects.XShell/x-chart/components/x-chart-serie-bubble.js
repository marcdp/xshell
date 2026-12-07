import {configuration, prop, seriesProperties} from "../utils/chart-context.js";
import {contributeCoordinates, magnitudeField, prepareCartesian, readMagnitude} from "../utils/chart-data.js";
import {bubbleDomain, bubbleRadius, circleLegend, circlePaint, drawCircles} from "../utils/chart-circles.js";
import {length} from "../utils/svg.js";

function present(serie) {
    // Cap the minimum at the validated maximum when CSS supplies incompatible radii.
    serie.maxRadius = length(serie.style, "--x-chart-bubble-max-radius", 24);
    serie.minRadius = Math.min(serie.maxRadius, length(serie.style, "--x-chart-bubble-min-radius", 0));
    serie.circlePaint = circlePaint(serie.style, "--x-chart-bubble");
}

function prepare(serie, context) {
    // Bind size independently of the positioning scales and exclude missing magnitudes from their domains.
    prepareCartesian(serie, context);
    const {fieldSize, sizeMin, sizeMax} = serie.element;
    const column = serie.columns.size = context.bind(fieldSize, magnitudeField);
    for (const point of serie.points) {
        point.size = readMagnitude(point.row, column);
        if (point.size == null) point.excluded = true;
    }
    serie.sizeDomain = bubbleDomain(serie.points, sizeMin, sizeMax);
    contributeCoordinates(serie);
}

function draw(serie, context) {
    drawCircles(serie, context, point => bubbleRadius(point.size, serie.sizeDomain, serie.minRadius, serie.maxRadius), false);
}

function legend({element, label, columnLabel, circlePaint, maxRadius}) {
    return circleLegend(label || columnLabel(element.fieldY), circlePaint, maxRadius);
}

export default {
    contract: {
        description: "Draws Cartesian circles with area proportional to a numerical magnitude.",
        properties: {...seriesProperties, fieldSize: prop("string", "", {required: true}), sizeMin: prop("number", null), sizeMax: prop("number", null)}
    },
    controller: configuration("series", {coordinate: "cartesian", className: "bubble", present, prepare, draw, legend})
};
