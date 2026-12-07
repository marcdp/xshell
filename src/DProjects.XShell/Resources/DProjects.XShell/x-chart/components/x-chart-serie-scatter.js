import {configuration, seriesProperties} from "../utils/chart-context.js";
import {contributeCoordinates, prepareCartesian} from "../utils/chart-data.js";
import {circleLegend, circlePaint, drawCircles} from "../utils/chart-circles.js";
import {length} from "../utils/svg.js";

function present(serie) {
    serie.radius = length(serie.style, "--x-chart-scatter-radius", 4);
    serie.circlePaint = circlePaint(serie.style, "--x-chart-scatter");
}

function prepare(serie, context) {
    prepareCartesian(serie, context);
    contributeCoordinates(serie);
}

function draw(serie, context) {
    drawCircles(serie, context, () => serie.radius, true);
}

function legend({element, label, columnLabel, circlePaint, radius}) {
    return circleLegend(label || columnLabel(element.fieldY), circlePaint, radius);
}

export default {
    contract: {description: "Draws independent Cartesian points in source row order.", properties: seriesProperties},
    controller: configuration("series", {coordinate: "cartesian", className: "scatter", present, prepare, draw, legend})
};
