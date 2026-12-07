import {configuration, positionField} from "../utils/chart-context.js";
import {drawPositionMarks, fractionStyle, positionedProperties, prepareMarkPositions, preparePositioned} from "../utils/chart-interval-series.js";
import {length, opacity, svgElement} from "../utils/svg.js";

function present(serie) {
    // Resolve the statistical mark proportions and stroke styles.
    const {style} = serie;
    serie.boxWidth = fractionStyle(style, "--x-chart-boxplot-width-ratio", 0.7);
    serie.cap = fractionStyle(style, "--x-chart-boxplot-cap-ratio", 0.5) / 2;
    serie.fill = opacity(style, "--x-chart-boxplot-opacity") ?? 0.25;
    serie.stroke = {"stroke-width": length(style, "--x-chart-boxplot-line-width", 1)};
    serie.median = {"stroke-width": length(style, "--x-chart-boxplot-median-width", 2)};
}

function prepare(serie, context) {
    // Whiskers, quartiles and median are authored summaries with no inferred outlier thresholds.
    preparePositioned(serie, context, ["point", "band", "time"], ["low", "q1", "median", "q3", "high"], "fieldMedian", point => {
        const {low, q1, median, q3, high, rowIndex} = point;
        if (!(low <= q1 && q1 <= median && median <= q3 && q3 <= high)) {
            throw new Error(`Invalid boxplot summary at row ${rowIndex}: expected low <= q1 <= median <= q3 <= high.`);
        }
        return median;
    });
    prepareMarkPositions(serie, serie.boxWidth);
}

function draw(serie, context) {
    // A collapsed box is a line at the supplied median and quartiles.
    drawPositionMarks(serie, context, (serie, point, {mark, at, center, left, right, y}) => {
        const {stroke, median, cap, fill} = serie, low = y(point.low), high = y(point.high), q1 = y(point.q1), q3 = y(point.q3);
        mark.line(center, low, center, q1, {...stroke, class: "boxplot-whisker"});
        mark.line(center, q3, center, high, {...stroke, class: "boxplot-whisker"});
        mark.line(at(-cap), low, at(cap), low, {...stroke, class: "boxplot-cap"});
        mark.line(at(-cap), high, at(cap), high, {...stroke, class: "boxplot-cap"});
        if (q1 !== q3) mark.box(left, q1, right, q3, {...stroke, "fill-opacity": fill, class: "boxplot-box"});
        mark.line(left, y(point.median), right, y(point.median), {...median, class: "boxplot-median"});
    });
}

function legend(serie) {
    return [{label: serie.label || serie.columnLabel(serie.element.fieldMedian), symbol(group, x, y, size) {
        // Draw the same whisker, box and median structure at legend size.
        const center = x + size / 2, a = x + size / 4, b = x + size * 3 / 4;
        svgElement("path", {class: "boxplot-symbol", d: `M${center} ${y - size / 2} V${y + size / 2} M${a} ${y - size / 2} H${b} M${a} ${y + size / 2} H${b}`,
            fill: "none", ...serie.stroke}, group);
        svgElement("rect", {class: "boxplot-box", x: a, y: y - size / 4, width: b - a, height: size / 2, "fill-opacity": serie.fill, ...serie.stroke}, group);
        svgElement("line", {class: "boxplot-median", x1: a, x2: b, y1: y, y2: y, ...serie.median}, group);
    }}];
}

export default {
    contract: {description: "Draws authored quartiles, median and whisker bounds.", properties: {
        ...positionedProperties, fieldLow: positionField, fieldQ1: positionField, fieldMedian: positionField,
        fieldQ3: positionField, fieldHigh: positionField
    }},
    controller: configuration("series", {className: "boxplots", structuredFields: true, present, prepare, draw, legend})
};
