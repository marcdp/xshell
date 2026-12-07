import {configuration} from "../utils/chart-context.js";
import {directionPaint, financialColors, financialLegend, financialProperties, prepareFinancial} from "../utils/chart-financial.js";
import {drawPositionMarks} from "../utils/chart-interval-series.js";
import {length, svgElement} from "../utils/svg.js";

function present(serie) {
    // Resolve the shared direction paint and the OHLC stroke width.
    financialColors(serie);
    serie.lineWidth = length(serie.style, "--x-chart-ohlc-line-width", 1.5);
}

function draw(serie, context) {
    // Keep opening ticks on the graphical left and closing ticks on the graphical right.
    drawPositionMarks(serie, context, (serie, point, {mark, center, left, right, y}) => {
        const paint = directionPaint(serie, point.direction), stroke = {...paint, "stroke-width": serie.lineWidth};
        mark.line(center, y(point.low), center, y(point.high), {...stroke, class: paint.class + " ohlc-stem"});
        mark.line(left, y(point.open), center, y(point.open), {...stroke, class: paint.class + " ohlc-open"});
        mark.line(center, y(point.close), right, y(point.close), {...stroke, class: paint.class + " ohlc-close"});
    });
}

function legend(serie) {
    return financialLegend(serie, (group, x, y, size) => {
        const center = x + size / 2;
        svgElement("path", {d: `M${center} ${y - size / 2} V${y + size / 2} M${x} ${y + size / 4} H${center} M${center} ${y - size / 4} H${x + size}`,
            fill: "none", "stroke-width": serie.lineWidth}, group);
    });
}

export default {
    contract: {description: "Draws authored open, high, low and close prices as OHLC ticks.", properties: financialProperties},
    controller: configuration("series", {className: "ohlc", structuredFields: true, present, prepare: prepareFinancial, draw, legend})
};
