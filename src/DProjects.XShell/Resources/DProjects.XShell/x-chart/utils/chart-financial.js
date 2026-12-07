import {positionField} from "./chart-context.js";
import {fractionStyle, positionedProperties, prepareMarkPositions, preparePositioned} from "./chart-interval-series.js";
import {color, svgElement} from "./svg.js";

export const financialProperties = {...positionedProperties, fieldOpen: positionField, fieldHigh: positionField,
    fieldLow: positionField, fieldClose: positionField};

export function prepareFinancial(serie, context) {
    // Candle and OHLC observations share validation, extrema and the close-based private coordinate.
    preparePositioned(serie, context, ["time", "point", "band"], ["open", "high", "low", "close"], "fieldClose", point => {
        const {low, high, open, close, rowIndex} = point;
        if (low > high || open < low || open > high || close < low || close > high) {
            throw new Error(`Invalid financial values at row ${rowIndex}: low must be <= high, with open and close within those bounds.`);
        }
        point.direction = close > open ? "up" : close < open ? "down" : "neutral";
        return close;
    });
    prepareMarkPositions(serie, fractionStyle(serie.style, "--x-chart-financial-width-ratio", 0.7));
}

export function financialColors(serie) {
    // Snapshot the validated paint once for the series and its neutral legend symbol.
    serie.directionColors = Object.fromEntries(["up", "down", "neutral"].map(direction =>
        [direction, color(serie.style, `--x-chart-financial-${direction}-color`)]));
}

export function directionPaint(serie, direction) {
    return {class: `financial-mark financial-${direction}`, color: serie.directionColors[direction]};
}

export function financialLegend(serie, symbol) {
    return [{label: serie.label || serie.columnLabel(serie.element.fieldClose), symbol(group, x, y, size) {
        symbol(svgElement("g", directionPaint(serie, "neutral"), group), x, y, size);
    }}];
}
