import {configurations} from "./chart-context.js";
import {calculateDomain, scaleDefinition} from "./chart-scales.js";
import {coordinateBarRanges, coordinateSeries} from "./chart-coordinator.js";
import {bindField, selectTable} from "./chart-data.js";
import {horizontalAxis} from "./chart-layout.js";

export function chartModel(chart, dataset, vertical, paletteFor) {
    // Discover immediate children and reject nested or ambiguous composition.
    const root = discover(chart);
    if (root.plot.length && root.series.length) throw new Error("Put all series inside plots when using explicit plots.");
    uniqueNames(root.plot, "plot");
    const shared = scales(root.scale);
    const plots = [];
    for (const element of root.plot.length ? root.plot : [null]) {
        const parts = element ? discover(element) : {...root, scale: [], axis: []};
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
        const series = parts.series.filter(serie => serie.visible !== false).map(serie => prepareSeries(serie, scope, dataset, table, paletteFor(serie)));
        coordinateSeries(series);
        plots.push({element, weight, clip: element?.clip ?? true, local, axes, series});
    }

    // Shared axes require a common range, or belong to one participating plot.
    const sharedAxes = [];
    for (const element of root.axis.filter(axis => axis.visible)) {
        const axis = prepareAxis(element, shared);
        const horizontal = horizontalAxis(axis.position);
        const users = plots.filter(plot => plot.series.some(serie => (horizontal ? serie.scales.x : serie.scales.y) === axis.scale)
            || plot.axes.some(local => local.scale === axis.scale && horizontalAxis(local.position) === horizontal));
        if (horizontal !== vertical && plots.length > 1) {
            if (users.length !== 1) throw new Error(`Chart axis '${axis.scale.name}' has no common range across these plots.`);
            users[0].axes.push(axis);
        } else {
            sharedAxes.push(axis);
        }
    }
    for (const scale of [...shared.values(), ...plots.flatMap(plot => [...plot.local.values()])]) scale.domain = calculateDomain(scale);
    coordinateBarRanges(plots);
    return {plots, sharedAxes};
}

function discover(parent) {
    // Report unregistered children now. Their eventual mount schedules a fresh discovery pass.
    const parts = {plot: [], scale: [], axis: [], series: []};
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

function scaleReference(scope, name) {
    if (!scope.has(name)) throw new Error(`Unknown chart scale '${name || "(missing)"}'.`);
    return scope.get(name);
}

function prepareAxis(element, scope) {
    const position = element.position ?? "left";
    if (!["top", "bottom", "left", "right"].includes(position)) throw new Error(`Unsupported axis position '${position}'.`);
    return {element, position, scale: scaleReference(scope, element.scale), ...configurations.get(element)};
}

function prepareSeries(element, scope, dataset, defaultTable, palette) {
    // A series chooses its bindings and domain contributions within the plot's scope.
    const table = element.table ? selectTable(dataset, element.table) : defaultTable;
    const serie = {element, scales: {}, label: element.label || element.name, palette, ...configurations.get(element)};
    if (typeof serie.draw !== "function") throw new Error(`Chart series <${element.localName}> has no drawing implementation.`);
    serie.prepare?.(serie, {rows: table?.rows ?? [], scale: name => scaleReference(scope, name), bind: (field, scale) => bindField(table, field, scale)});
    return serie;
}
