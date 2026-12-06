import {configurations} from "./chart-context.js";
import {calculateDomain, parseTime, scaleDefinition} from "./chart-scales.js";
import {coordinateSeries} from "./chart-coordinator.js";
import {horizontalAxis} from "./chart-layout.js";

const builtins = new Set(["x-chart-plot", "x-chart-scale", "x-chart-axis", "x-chart-serie-bars", "x-chart-serie-lines"]);

export function chartModel(chart, dataset, vertical) {
    // Discover immediate children and reject nested or ambiguous composition.
    const root = discover(chart);
    if (!root) return null;
    if (root.plot.length && root.series.length) throw new Error("Put all series inside plots when using explicit plots.");
    uniqueNames(root.plot, "plot");
    const shared = scales(root.scale);
    const plots = [];
    for (const element of root.plot.length ? root.plot : [null]) {
        const parts = element ? discover(element) : {...root, scale: [], axis: []};
        if (!parts) return null;
        if (parts.plot.length) throw new Error("Plots must be direct children of the chart.");
        const local = scales(parts.scale, shared);
        uniqueNames(parts.series, "series");
        const coordinate = element?.coordinate ?? "cartesian", weight = element?.weight ?? 1;
        if (coordinate !== "cartesian") throw new Error(`Unsupported plot coordinate system '${coordinate}'.`);
        if (!Number.isFinite(weight) || weight <= 0) throw new Error("Plot weight must be a positive number.");
        if (element?.visible === false) continue;
        const scope = new Map([...shared, ...local]);
        const table = selectTable(dataset, element?.table);
        const axes = parts.axis.filter(axis => axis.visible).map(axis => prepareAxis(axis, scope));
        const series = parts.series.filter(serie => serie.visible).map(serie => prepareSeries(serie, scope, dataset, table));
        coordinateSeries(series);
        plots.push({element, weight, clip: element?.clip ?? true, local, axes, series});
    }

    // Shared axes require a common range, or belong to one participating plot.
    const sharedAxes = [];
    for (const element of root.axis.filter(axis => axis.visible)) {
        const axis = prepareAxis(element, shared);
        const horizontal = horizontalAxis(axis.position);
        const users = plots.filter(plot => plot.series.some(serie => (horizontal ? serie.x : serie.y) === axis.scale)
            || plot.axes.some(local => local.scale === axis.scale && horizontalAxis(local.position) === horizontal));
        if (horizontal !== vertical && plots.length > 1) {
            if (users.length !== 1) throw new Error(`Chart axis '${axis.scale.name}' has no common range across these plots.`);
            users[0].axes.push(axis);
        } else {
            sharedAxes.push(axis);
        }
    }
    for (const scale of [...shared.values(), ...plots.flatMap(plot => [...plot.local.values()])]) scale.domain = calculateDomain(scale);
    return {plots, sharedAxes};
}

function discover(parent) {
    // Wait for supported children to mount, including children upgraded after their parent.
    const parts = {plot: [], scale: [], axis: [], series: []};
    for (const child of parent.children) {
        const configuration = configurations.get(child);
        if (!configuration && builtins.has(child.localName)) return null;
        if (!configuration || !parts[configuration.kind]) throw new Error(`Unexpected <${child.localName}> in <${parent.localName}>.`);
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

function selectTable(dataset, name) {
    if (!dataset) return null;
    if (!name) return dataset.tables[0];
    const table = dataset.tables.find(table => table.name === name);
    if (!table) throw new Error(`Unknown DataSet table '${name}'.`);
    return table;
}

function prepareAxis(element, scope) {
    const position = element.position ?? "left";
    if (!["top", "bottom", "left", "right"].includes(position)) throw new Error(`Unsupported axis position '${position}'.`);
    return {element, position, scale: scaleReference(scope, element.scale), ...configurations.get(element)};
}

function prepareSeries(element, scope, dataset, defaultTable) {
    const x = scaleReference(scope, element.xScale), y = scaleReference(scope, element.yScale);
    const table = element.table ? selectTable(dataset, element.table) : defaultTable;
    const xColumn = bindField(table, element.xField, x), yColumn = bindField(table, element.yField, y);
    // Keep source order and preserve nulls for the drawing implementation.
    const points = table?.rows.map(row => ({x: readField(row, xColumn, x), y: readField(row, yColumn, y)})) ?? [];
    const serie = {element, x, y, points, label: element.label || yColumn.label || yColumn.name, ...configurations.get(element)};
    serie.prepare?.(serie, {x: xColumn, y: yColumn});
    return serie;
}

function bindField(table, name, scale) {
    if (typeof name !== "string" || !name.trim()) throw new Error("Every chart series needs X and Y fields.");
    if (!table) return {name};
    const column = table.columns?.find(column => column.name === name);
    if (!column && (table.columns?.length || (table.rows.length && !table.rows.some(row => Object.hasOwn(row, name))))) {
        throw new Error(`Unknown field '${name}' in DataSet table '${table.name}'.`);
    }
    const type = column?.type;
    const compatible = scale.categorical ? ["string", "number", "integer", "boolean", "date"]
        : scale.type === "time" ? ["date", "string", "number", "integer"] : ["number", "integer"];
    if (type && type !== "any" && !compatible.includes(type)) throw new Error(`Field '${name}' is incompatible with scale '${scale.name}'.`);
    return column ?? {name};
}

function readField(row, {name, type}, scale) {
    const value = Object.hasOwn(row, name) ? row[name] : null;
    if (value == null) return null;
    const compatible = type === "integer" ? Number.isInteger(value) : type === "date" ? typeof value === "string" && Number.isFinite(parseTime(value))
        : !type || type === "any" || typeof value === type;
    if (!compatible) {
        throw new Error(`Value in field '${name}' does not match its '${type}' column type.`);
    }
    return scale.parse(value);
}
