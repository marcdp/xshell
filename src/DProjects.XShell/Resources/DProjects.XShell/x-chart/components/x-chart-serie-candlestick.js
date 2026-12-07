import {configuration} from "../utils/chart-context.js";
import {directionPaint, financialColors, financialLegend, financialProperties, prepareFinancial} from "../utils/chart-financial.js";
import {drawPositionMarks} from "../utils/chart-interval-series.js";
import {length, opacity, svgElement} from "../utils/svg.js";

function present(serie) {
    // Share direction colors with the legend and validate mark-specific paints.
    financialColors(serie);
    serie.wickWidth = length(serie.style, "--x-chart-candlestick-wick-width", 1);
    serie.bodyWidth = length(serie.style, "--x-chart-candlestick-body-stroke-width", 1);
    serie.bodyOpacity = opacity(serie.style, "--x-chart-candlestick-body-opacity") ?? 0.8;
}

function draw(serie, context) {
    // Draw the wick and either a body or a doji stroke as one observation.
    drawPositionMarks(serie, context, (serie, point, {mark, center, left, right, y}) => {
        const paint = directionPaint(serie, point.direction), open = y(point.open), close = y(point.close);
        mark.line(center, y(point.low), center, y(point.high), {...paint, class: paint.class + " candle-wick", "stroke-width": serie.wickWidth});
        const body = {...paint, class: paint.class + " candle-body", "stroke-width": serie.bodyWidth};
        if (point.open === point.close || open === close) mark.line(left, open, right, open, body);
        else mark.box(left, open, right, close, {...body, "fill-opacity": point.direction === "up" ? 0 : serie.bodyOpacity});
    });
}

function legend(serie) {
    return financialLegend(serie, (group, x, y, size) => {
        // Use the same neutral direction and wick/body styles as the chart.
        svgElement("line", {x1: x + size / 2, x2: x + size / 2, y1: y - size / 2, y2: y + size / 2, "stroke-width": serie.wickWidth}, group);
        svgElement("rect", {x: x + size / 4, y: y - size / 4, width: size / 2, height: size / 2,
            "stroke-width": serie.bodyWidth, "fill-opacity": serie.bodyOpacity}, group);
    });
}

export default {
    contract: {description: "Draws authored open, high, low and close prices as candlesticks.", properties: financialProperties},
    controller: configuration("series", {className: "candlesticks", structuredFields: true, present, prepare: prepareFinancial, draw, legend})
};
