import {parseTime} from "./chart-scales.js";

export function selectTable(dataset, name) {
    // Use the first table unless the plot or series explicitly names one.
    if (!dataset) return null;
    if (!name) return dataset.tables[0];
    const table = dataset.tables.find(table => table.name === name);
    if (!table) throw new Error(`Unknown DataSet table '${name}'.`);
    return table;
}

export function prepareCartesian(serie, {rows, scale, bind}) {
    // Bind Cartesian columns while retaining source order and null observations.
    const {element} = serie;
    const x = scale(element.scaleX), y = scale(element.scaleY);
    const columns = {x: bind(element.fieldX, x), y: bind(element.fieldY, y)};
    serie.scales = {x, y};
    serie.columns = columns;
    serie.points = rows.map((row, rowIndex) => {
        const px = readField(row, columns.x, x), py = readField(row, columns.y, y);
        return {x: px, y: py, row, rowIndex, excluded: excludedCategory(x, px) || excludedCategory(y, py)};
    });
    serie.label = element.label || columns.y.label || columns.y.name;
    return columns;
}

export function excludedCategory(scale, value) {
    return value != null && scale.categorical && scale.explicit != null && !scale.explicit.includes(value);
}

export function prepareFields(serie, {rows, bind}, fieldScales, {keepMissing = false} = {}) {
    // Bind each source field to its own parser, independently of positioning dimensions.
    serie.fieldScales = fieldScales;
    const bindings = Object.entries(fieldScales).map(([field, scale]) => {
        const property = "field" + field[0].toUpperCase() + field.slice(1);
        return [field, bind(serie.element[property], scale), scale];
    });
    serie.columns = Object.fromEntries(bindings.map(([field, column]) => [field, column]));
    return rows.map((row, rowIndex) => {
        const point = {row, rowIndex};
        let included = true;
        for (const [field, column, scale] of bindings) {
            try {
                point[field] = readField(row, column, scale);
            } catch (error) {
                throw new Error(`Field '${column.name}' in row ${rowIndex}: ${error.message}`, {cause: error});
            }
            if (!keepMissing && point[field] == null || excludedCategory(scale, point[field])) included = false;
        }
        return included ? point : null;
    });
}

export function contributeCoordinates({scales, points}) {
    // Keep categories for incomplete observations and skip both coordinates of an excluded observation.
    for (const {x, y, excluded} of points) {
        if (excluded) continue;
        if (x != null && (y != null || scales.x.categorical)) scales.x.values.add(x);
        if (y != null && (x != null || scales.y.categorical)) scales.y.values.add(y);
    }
}

export function bindField(table, name, scale, {allowSparse = false} = {}) {
    // Validate the column declaration and its compatibility with the chosen scale.
    if (typeof name !== "string" || !name.trim()) throw new Error("Every chart field binding needs a column name.");
    if (!table) return {name};
    const column = table.columns?.find(column => column.name === name);
    if (!column && (table.columns?.length || (!allowSparse && table.rows.length && !table.rows.some(row => Object.hasOwn(row, name))))) {
        throw new Error(`Unknown field '${name}' in DataSet table '${table.name}'.`);
    }
    const type = column?.type;
    const compatible = scale.categorical ? ["string", "number", "integer", "boolean", "date"]
        : scale.type === "time" ? ["date", "string", "number", "integer"] : ["number", "integer"];
    if (type && type !== "any" && !compatible.includes(type)) throw new Error(`Field '${name}' is incompatible with ${scale.bindingLabel ?? `scale '${scale.name}'`}.`);
    return column ?? {name};
}

export function readField(row, {name, type}, scale) {
    // Validate a non-null observation before normalizing it for the scale.
    const value = Object.hasOwn(row, name) ? row[name] : null;
    if (value == null) return null;
    const compatible = type === "integer" ? Number.isInteger(value) : type === "date" ? typeof value === "string" && Number.isFinite(parseTime(value))
        : !type || type === "any" || typeof value === type;
    if (!compatible) {
        throw new Error(`Value in field '${name}' does not match its '${type}' column type.`);
    }
    return scale ? scale.parse(value) : value;
}

export function readMagnitude(row, column) {
    // Radial values and bubble magnitudes share nonnegative numerical semantics.
    const value = readField(row, column);
    if (value != null && (!Number.isFinite(value) || value < 0)) throw new Error(`Field '${column.name}' needs finite nonnegative numbers.`);
    return value;
}

export const categoryField = {categorical: true, bindingLabel: "category values"};
export const magnitudeField = {bindingLabel: "nonnegative numerical magnitudes"};
