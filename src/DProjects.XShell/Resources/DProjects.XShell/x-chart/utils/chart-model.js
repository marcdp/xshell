import {choice, configurations} from "./chart-context.js";
import {calculateDomain, scaleDefinition, tickValues} from "./chart-scales.js";
import {coordinateBarRanges, coordinateSeries} from "./chart-coordinator.js";
import {bindField, selectTable} from "./chart-data.js";
import {horizontalAxis} from "./chart-layout.js";
import {color, opacity} from "./svg.js";

export function documentOrder(a, b) {
    return a.element === b.element ? 0 : a.element.compareDocumentPosition(b.element) & 4 ? -1 : 1;
}

export function chartModel(chart, dataset, vertical, paletteFor) {
    // Discover immediate children and reject nested or ambiguous composition.
    const root = discover(chart);
    if (root.plot.length && root.series.length) throw new Error("Put all series inside plots when using explicit plots.");
    if (root.plot.length && root.graphic.some(element => configurations.get(element).plotOnly)) {
        throw new Error("Put chart annotations inside a plot when using explicit plots.");
    }
    uniqueNames(root.plot, "plot");
    const shared = scales(root.scale);
    const plots = [];
    for (const element of root.plot.length ? root.plot : [null]) {
        const parts = element ? discover(element) : {...root, scale: [], axis: [], title: [], legend: [], graphic: []};
        if (parts.plot.length) throw new Error("Plots must be direct children of the chart.");
        const local = scales(parts.scale, shared);
        uniqueNames(parts.series, "series");
        const coordinate = element?.coordinate ?? "cartesian", weight = element?.weight ?? 1;
        if (coordinate !== "cartesian") throw new Error(`Unsupported plot coordinate system '${coordinate}'.`);
        if (!Number.isFinite(weight) || weight <= 0) throw new Error("Plot weight must be a positive number.");
        // Give hidden series an identity in the same order as initially visible series.
        parts.series.forEach(paletteFor);
        if (element?.visible === false) continue;
        const scope = new Map([...shared, ...local]);
        const table = selectTable(dataset, element?.table);
        const axes = parts.axis.filter(axis => axis.visible).map(axis => prepareAxis(axis, scope));
        const presentations = parts.series.map(serie => prepareSeries(serie, scope, dataset, table, paletteFor(serie)));
        const series = presentations.filter(serie => !serie.hidden);
        coordinateSeries(series);
        plots.push({element, weight, clip: element?.clip ?? true, local, scope, axes, localAxes: [...axes], series, presentations,
            decorations: layoutParts(parts), graphicElements: parts.graphic});
    }

    // Shared axes require a common range, or belong to one participating plot.
    const sharedAxes = [], chartAxes = root.axis.filter(axis => axis.visible).map(axis => prepareAxis(axis, shared));
    for (const axis of chartAxes) {
        const users = plots.filter(plot => usesScale(plot, axis));
        if ((axis.dimension === "x") !== vertical && plots.length > 1) {
            if (users.length !== 1) throw new Error(`Chart axis '${axis.scale.name}' has no common range across these plots.`);
            users[0].axes.push(axis);
        } else {
            sharedAxes.push(axis);
        }
    }
    for (const scale of [...shared.values(), ...plots.flatMap(plot => [...plot.local.values()])]) scale.domain = calculateDomain(scale);
    coordinateBarRanges(plots);

    // Resolve shared graphics against actual dimension usage and keep tick arrays shared with axes.
    for (const axis of [...chartAxes, ...plots.flatMap(plot => plot.localAxes)]) {
        axis.values = tickValues(axis.scale, axis.element.tickCount, axis.element.tickInterval);
    }
    const chartGraphics = prepareGraphics(root.graphic, shared);
    for (const plot of plots) {
        const sharedGraphics = chartGraphics.filter(graphic => !plot.element || usesScale(plot, graphic)
            || (plots.length === 1 && chartAxes.some(axis => axis.scale === graphic.scale && axis.dimension === graphic.dimension)));
        plot.graphics = [...prepareGraphics(plot.graphicElements, plot.scope), ...sharedGraphics].sort(documentOrder)
            .map(graphic => ({...graphic, values: graphic.ticks?.(graphic, plot.localAxes, chartAxes)}));
        plot.axes.sort(documentOrder);
        plot.entries = legendEntries(plot.presentations);
    }
    const decorations = layoutParts(root);
    const entries = plots.flatMap(plot => plot.entries);
    for (const participant of decorations) participant.entries = entries;
    for (const plot of plots) for (const participant of plot.decorations) participant.entries = plot.entries;
    return {plots, sharedAxes, decorations};
}

function usesScale(plot, {scale, dimension}) {
    return plot.series.some(serie => serie.scales[dimension] === scale)
        || plot.axes.some(axis => axis.scale === scale && axis.dimension === dimension);
}

function layoutParts(parts) {
    // Reserve room from the data outward in axis, legend, title order.
    return [...parts.legend, ...parts.title].filter(element => element.visible !== false).map(element => {
        const protocol = configurations.get(element);
        return {...protocol, element, position: choice(element, "position", protocol.positions, protocol.position)};
    });
}

function prepareGraphics(elements, scope) {
    // Scale consumers resolve configuration without access to the data preparation pipeline.
    return elements.filter(element => element.visible !== false).map(element => {
        const graphic = {element, ...configurations.get(element)};
        graphic.prepare(graphic, name => scaleReference(scope, name, element));
        return graphic;
    });
}

function legendEntries(series) {
    // Share each series' resolved paint with every symbol it provides.
    return series.flatMap(serie => (serie.legend?.(serie) ?? []).filter(entry => entry.label?.trim())
        .map(entry => ({...entry, hidden: serie.hidden, paint: serie.paint})));
}

function discover(parent) {
    // Report unregistered children now. Their eventual mount schedules a fresh discovery pass.
    const parts = {plot: [], scale: [], axis: [], series: [], title: [], legend: [], graphic: []};
    for (const child of parent.children) {
        const configuration = configurations.get(child);
        if (!configuration || !Object.hasOwn(parts, configuration.kind)) throw new Error(`Unexpected <${child.localName}> in <${parent.localName}>.`);
        parts[configuration.kind].push(child);
    }
    return parts;
}

function uniqueNames(elements, kind) {
    const names = new Set();
    for (const {name} of elements) {
        if (!name) continue;
        if (names.has(name)) throw new Error(`Duplicate ${kind} name '${name}'.`);
        names.add(name);
    }
}

function scales(elements, shared = new Map()) {
    const scope = new Map();
    for (const element of elements) {
        const {name} = element;
        if (typeof name !== "string" || !name.trim()) throw new Error("Every chart scale needs a name.");
        if (scope.has(name) || shared.has(name)) throw new Error(`Duplicate or shadowed scale '${name}'.`);
        scope.set(name, scaleDefinition(element));
    }
    return scope;
}

function scaleReference(scope, name, consumer) {
    if (!scope.has(name)) throw new Error(`Unknown chart scale '${name || "(missing)"}'${consumer ? ` on <${consumer.localName}>` : ""}.`);
    return scope.get(name);
}

function prepareAxis(element, scope) {
    const position = element.position ?? "left";
    if (!["top", "bottom", "left", "right"].includes(position)) throw new Error(`Unsupported axis position '${position}'.`);
    return {element, position, dimension: horizontalAxis(position) ? "x" : "y", scale: scaleReference(scope, element.scale), ...configurations.get(element)};
}

function prepareSeries(element, scope, dataset, defaultTable, palette) {
    // Hidden series resolve presentation and column labels without validating bindings or preparing observations.
    const hidden = element.visible === false;
    const table = element.table ? (hidden ? dataset?.tables.find(table => table.name === element.table) : selectTable(dataset, element.table)) : defaultTable;
    const style = getComputedStyle(element);
    const paint = {"data-palette": palette, color: color(style, "--x-chart-serie-color"), opacity: opacity(style)};
    const columnLabel = field => table?.columns?.find(column => column.name === field)?.label || field || element.name;
    const serie = {element, scales: {}, label: element.label || (hidden ? "" : element.name), hidden, style, paint, columnLabel, ...configurations.get(element)};
    if (typeof serie.draw !== "function") throw new Error(`Chart series <${element.localName}> has no drawing implementation.`);
    if (!hidden) serie.prepare?.(serie, {rows: table?.rows ?? [], scale: name => scaleReference(scope, name), bind: (field, scale) => bindField(table, field, scale)});
    return serie;
}
