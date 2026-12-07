import {alignments, choice, configuration, directions, positions, prop} from "../utils/chart-context.js";
import {horizontalAxis} from "../utils/chart-layout.js";
import {legendEvent} from "../utils/chart-events.js";
import {alignedOffset, color, fitText, fontSize, length, opacity, svgElement, svgText} from "../utils/svg.js";

function measure({element, position, entries}, {measureText, width, height}) {
    // Fit labels and wrap rows within the available span. A side legend can use up to 40% of the width.
    const align = choice(element, "align", alignments, "center"), direction = choice(element, "direction", directions, "auto");
    const horizontal = horizontalAxis(position), wrap = direction === "horizontal" || (direction === "auto" && horizontal);
    const style = getComputedStyle(element);
    const font = fontSize(style, "--x-chart-legend-font-size"), symbol = length(style, "--x-chart-legend-symbol-size", 12, 64);
    const itemGap = length(style, "--x-chart-legend-item-gap", 8), symbolGap = length(style, "--x-chart-legend-symbol-gap", 5);
    const padding = length(style, "--x-chart-legend-padding", 6);
    const limit = width * (horizontal ? 1 : 0.4) - 2 * padding;
    const measure = value => measureText(value, font), rowHeight = Math.max(symbol, measure("M").height);
    if (rowHeight <= 0) return {size: 0};
    const rows = [];
    for (const entry of entries) {
        if (entry.hidden && element.showHidden === false) continue;
        const label = fitText(entry.label, limit - symbol - symbolGap, measure);
        if (!label) continue;
        const width = symbol + symbolGap + measure(label).width;
        let row = rows.at(-1);
        if (!row || !wrap || row.width + itemGap + width > limit) {
            row = {width: 0, items: []};
            rows.push(row);
        }
        const x = row.items.length ? row.width + itemGap : 0;
        row.items.push({entry, label, x});
        row.width = x + width;
    }
    // Drop complete trailing rows in constrained vertical space and reserve only for the rows that fit.
    const rowGap = itemGap / 2;
    const room = height * (horizontal ? 0.4 : 1) - 2 * padding;
    rows.length = Math.min(rows.length, Math.max(0, Math.floor((room + rowGap) / (rowHeight + rowGap))));
    const blockHeight = rows.length ? rows.length * (rowHeight + rowGap) - rowGap : 0;
    const size = rows.length ? 2 * padding + (horizontal ? blockHeight : Math.max(...rows.map(row => row.width))) : 0;
    return {size, rows, align, horizontal, font, symbol, symbolGap, rowHeight, rowGap, padding, paint: color(style, "--x-chart-legend-color"),
        hiddenOpacity: opacity(style, "--x-chart-legend-hidden-opacity") ?? 0.45,
        focus: color(style, "--x-chart-legend-focus-color")};
}

function draw(part, {group, rect, registerLegend}) {
    // Align each horizontal row or align the entire block down the side of the plot.
    const {rows, align, horizontal, font, symbol, symbolGap, rowHeight, rowGap, padding, paint, hiddenOpacity, focus} = part.measurement;
    const interactive = part.element.interactive === true;
    const fit = Math.max(0, Math.floor((rect.height - 2 * padding + rowGap + 1e-8) / (rowHeight + rowGap)));
    const count = Math.min(rows.length, fit);
    const remaining = rect.height - 2 * padding - count * (rowHeight + rowGap) + rowGap;
    const top = rect.y + padding + (horizontal ? 0 : alignedOffset(align, Math.max(0, remaining)));
    for (const [index, row] of rows.slice(0, count).entries()) {
        const y = top + index * (rowHeight + rowGap) + rowHeight / 2;
        const start = rect.x + padding + (horizontal ? alignedOffset(align, Math.max(0, rect.width - 2 * padding - row.width)) : 0);
        for (const [index, {entry, label, x}] of row.items.entries()) {
            const item = svgElement("g", {class: "legend-item", "aria-label": entry.label, opacity: entry.hidden ? hiddenOpacity : null,
                role: interactive ? "button" : null, tabindex: interactive ? 0 : null,
                "aria-pressed": interactive ? String(!entry.hidden) : null, "data-hidden": interactive && entry.hidden ? "" : null,
                "aria-disabled": interactive && entry.toggle && entry.serie.hidden ? "true" : null}, group);
            if (interactive) {
                const width = (row.items[index + 1]?.x ?? row.width) - x;
                svgElement("rect", {class: "legend-target", x: start + x, y: y - rowHeight / 2, width, height: rowHeight, color: focus}, item);
                registerLegend(item, part.element, entry);
            }
            const symbolGroup = svgElement("g", {class: "legend-symbol series-paint", ...entry.paint}, item);
            entry.symbol(symbolGroup, start + x, y, symbol);
            svgText(item, {x: start + x + symbol + symbolGap, y, "font-size": font, fill: paint}, label);
        }
    }
}

export default {
    contract: {
        description: "Lists the graphical series or categories in its chart or plot.",
        properties: {position: prop("string", "bottom", {enum: positions}), align: prop("string", "center", {enum: alignments}),
            direction: prop("string", "auto", {enum: directions}), visible: prop("boolean", true), showHidden: prop("boolean", true),
            interactive: prop("boolean", false)},
        events: {legendchange: legendEvent}
    },
    controller: configuration("legend", {positions, position: "bottom", measure, draw})
};
