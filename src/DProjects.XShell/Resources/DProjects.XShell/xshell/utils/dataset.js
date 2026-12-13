import JsonValidator from "../services/json-validator.js";
import datasetSchema from "../schemas/dataset.schema.json" with {type: "json"};

const optionsSchema = datasetSchema.$defs.options;
const validator = new JsonValidator();
const parameters = new Set(Object.keys(optionsSchema.properties));

export async function validateDataset(dataset, source, loader) {
    // Validate materialized external results against the same structural schema.
    const schema = await loader.load("schema:dataset");
    const result = validator.validate(dataset, schema);
    if (!result.valid) {
        console.error(`Invalid dataset: ${source}`, result.errors);
        throw new Error(`Invalid dataset: ${source}`, {cause: result.errors});
    }
}

export function parseDatasetOptions(resource = "") {
    // Read the logical suffix that the Resolver deliberately leaves out of the resolved URL.
    const locator = resource.split("#", 1)[0];
    const index = locator.indexOf("?");
    const params = new URLSearchParams(index < 0 ? "" : locator.slice(index + 1));
    const options = {};
    for (const [name, value] of params) {
        if (!parameters.has(name)) throw new Error(`Unknown DataSet parameter '${name}'.`);
        if (Object.hasOwn(options, name)) throw new Error(`Duplicate DataSet parameter '${name}'.`);
        switch (name) {
            case "table":
                if (!value) throw new Error("DataSet parameter 'table' requires a table name.");
                options.table = value;
                break;
            case "search":
                options.search = value.trim();
                break;
            case "select":
                options.select = parseColumns(name, value, parseProjection);
                break;
            case "searchin":
                options[name] = parseColumns(name, value, column => column);
                break;
            case "orderby":
                options.orderby = parseColumns(name, value, clause => {
                    const match = /^(\S+)(?:\s+(asc|desc))?$/iu.exec(clause);
                    if (!match) throw new Error(`Invalid DataSet orderby clause '${clause}': expected a column and optional asc or desc.`);
                    return {name: match[1], descending: match[2]?.toLowerCase() === "desc"};
                });
                break;
            case "offset":
            case "limit":
                options[name] = parsePageValue(name, value);
                break;
        }
    }
    validateDatasetOptions(options);
    return options;
}

export function validateDatasetOptions(options) {
    // Validate the same normalized object for URL and programmatic callers.
    if (!options || typeof options !== "object" || ![Object.prototype, null].includes(Object.getPrototypeOf(options))) {
        throw new TypeError("Invalid DataSet options: expected a plain object.");
    }
    let result;
    try {
        result = validator.validate(options, optionsSchema);
    } catch (error) {
        throw new TypeError("Invalid DataSet options: expected JSON values.", {cause: error});
    }
    if (!result.valid) {
        const detail = result.errors.findLast(error => error.error && error.keyword !== "false");
        const message = detail ? ` (${detail.instanceLocation}: ${detail.error})` : "";
        throw new TypeError(`Invalid DataSet options${message}`, {cause: result.errors});
    }

    // A sort column is unique even when its direction differs.
    if (options.orderby) {
        const names = new Set();
        for (const {name} of options.orderby) {
            if (names.has(name)) throw new Error(`Duplicate column '${name}' in DataSet parameter 'orderby'.`);
            names.add(name);
        }
    }

    // Projection output names must be distinct, even across strings and alias descriptors.
    if (options.select) {
        const names = new Set();
        for (const entry of options.select) {
            const name = typeof entry === "string" ? entry : entry.alias;
            if (names.has(name)) throw new Error(`Duplicate column '${name}' in DataSet parameter 'select'.`);
            names.add(name);
        }
    }
}

export function applyDatasetOptions(dataset, options = {}) {
    // Match exact table names before validating column references against each remaining table.
    validateDatasetOptions(options);
    if (Object.keys(options).length === 0) return dataset;
    let tables = dataset.tables;
    if (options.table !== undefined) {
        tables = tables.filter(table => table.name === options.table);
        if (!tables.length) throw new Error(`Unknown DataSet table '${options.table}'.`);
        if (tables.length > 1) throw new Error(`Ambiguous DataSet table '${options.table}'.`);
    }
    return {...dataset, tables: tables.map(table => processTable(table, options))};
}

function parsePageValue(name, value) {
    // Avoid partial, negative, fractional or unsafe row counts.
    const number = Number(value);
    if (!/^\d+$/u.test(value.trim()) || !Number.isSafeInteger(number)) {
        throw new Error(`DataSet parameter '${name}' must be a non-negative safe integer.`);
    }
    return number;
}

function parseColumns(parameter, value, parse) {
    // Decode at the query-string boundary, then trim each comma-separated entry.
    return value.split(",").map(entry => {
        const token = entry.trim();
        if (!token) throw new Error(`Empty column in DataSet parameter '${parameter}'.`);
        return parse(token);
    });
}

function parseProjection(token) {
    // Keep literal column names and reserve the whitespace-delimited alias operator.
    const parts = token.split(/(?<=\s)as(?=\s|$)|^as(?=\s)/iu).map(part => part.trim());
    if (parts.length === 1) return token;
    const [name, alias] = parts;
    if (parts.length !== 2 || !name || !/^\S+$/u.test(alias)) {
        throw new Error(`Invalid DataSet select clause '${token}': expected a column and optional AS alias.`);
    }
    return {name, alias};
}

function getDatasetColumns(table) {
    // Match the UI's column discovery across the independently versioned packages.
    if (table.columns?.length) return table.columns;
    const names = new Set();
    for (const row of table.rows ?? []) {
        for (const name of Object.keys(row ?? {})) names.add(name);
    }
    return Array.from(names, name => ({name}));
}

function processTable(table, {search, searchin, orderby, offset = 0, limit, select}) {
    // Resolve all references against the original table, including fields that projection will remove.
    const columns = new Map();
    if (searchin || orderby || select) {
        for (const column of getDatasetColumns(table)) columns.set(column.name, columns.has(column.name) ? null : column);
    }
    const resolve = (name, parameter) => {
        if (!columns.has(name)) throw new Error(`Unknown column '${name}' in DataSet parameter '${parameter}' for table '${table.name}'.`);
        const column = columns.get(name);
        if (!column) throw new Error(`Ambiguous column '${name}' in DataSet parameter '${parameter}' for table '${table.name}'.`);
        return column;
    };
    if (searchin) for (const name of searchin) resolve(name, "searchin");
    const sort = orderby?.map(({name, descending}) => ({...resolve(name, "orderby"), descending}));
    const projection = select?.map(entry => {
        const {name, alias} = typeof entry === "string" ? {name: entry} : entry;
        const column = resolve(name, "select");
        return {name, output: alias === undefined ? column : {...column, name: alias}};
    });

    // Search, stably sort and slice before projecting without mutating source arrays or objects.
    let rows = table.rows;
    const term = normalizeSearch(search?.trim() ?? "");
    if (term) rows = rows.filter(row => (searchin ? searchin.map(name => readColumn(row, name)) : Object.values(row))
        .some(value => isScalar(value) && normalizeSearch(String(value)).includes(term)));
    if (sort) rows = sortRows(rows, sort);
    if (offset || limit !== undefined) rows = rows.slice(offset, limit === undefined ? undefined : offset + limit);
    if (!projection) return rows === table.rows ? table : {...table, rows};
    rows = rows.map(row => Object.fromEntries(projection.filter(({name}) => Object.hasOwn(row, name))
        .map(({name, output}) => [output.name, row[name]])));
    return {...table, columns: projection.map(({output}) => output), rows};
}

function readColumn(row, name) {
    return Object.hasOwn(row, name) ? row[name] : undefined;
}

function isScalar(value) {
    return typeof value === "string" || typeof value === "number" || typeof value === "boolean";
}

function normalizeSearch(value) {
    return value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

function sortRows(rows, criteria) {
    // Compute comparison keys once; native sort preserves ties on the copied array.
    const entries = rows.map(row => ({row, keys: criteria.map(({name, type}) => sortKey(readColumn(row, name), type))}));
    entries.sort((a, b) => {
        for (let index = 0; index < criteria.length; index++) {
            const left = a.keys[index];
            const right = b.keys[index];
            if (left === right) continue;
            if (left === null || right === null) return left === null ? 1 : -1;
            const comparison = typeof left === typeof right ? (left < right ? -1 : 1)
                : (typeof left < typeof right ? -1 : 1);
            return criteria[index].descending ? -comparison : comparison;
        }
        return 0;
    });
    return entries.map(({row}) => row);
}

function sortKey(value, type) {
    // Use declared scalar types without coercion; invalid or non-scalar values sort with nulls.
    if (type === "date") {
        if (typeof value !== "string" ||
            !/^\d{4}-\d{2}-\d{2}(?:T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d{2}:[0-5]\d))?$/u.test(value)) return null;
        const day = Date.parse(value.slice(0, 10));
        const date = Date.parse(value);
        return Number.isFinite(date) && Number.isFinite(day) && new Date(day).toISOString().slice(0, 10) === value.slice(0, 10) ? date : null;
    }
    if (type === "integer") return Number.isInteger(value) ? value : null;
    if (type && type !== "any" && typeof value !== type) return null;
    return isScalar(value) && (typeof value !== "number" || Number.isFinite(value)) ? value : null;
}
