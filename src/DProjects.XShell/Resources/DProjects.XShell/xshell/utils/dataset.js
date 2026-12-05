import JsonValidator from "../services/json-validator.js";

// Group search and searchin into one stage for both local and delegated processing.
const stages = [["table"], ["search", "searchin"], ["orderby"], ["offset"], ["limit"], ["select"]];
const parameters = new Set(stages.flat());

export async function validateDataset(dataset, source, loader) {
    // Validate materialized external results against the same structural schema.
    const schema = await loader.load("schema:dataset");
    const result = new JsonValidator().validate(dataset, schema);
    if (!result.valid) {
        console.error(`Invalid dataset: ${source}`, result.errors);
        throw new Error(`Invalid dataset: ${source}`, {cause: result.errors});
    }
}

export function parseDatasetResource(resource = "") {
    // Read the logical suffix that the Resolver deliberately leaves out of the resolved URL.
    const locator = resource.split("#", 1)[0];
    const index = locator.indexOf("?");
    const params = new URLSearchParams(index < 0 ? "" : locator.slice(index + 1));
    const options = {};
    for (const [name, value] of params) {
        if (!parameters.has(name)) continue;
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
    return {options, params};
}

export function applyDatasetOptions(dataset, options) {
    // Match exact table names before validating column references against each remaining table.
    if (Object.keys(options).length === 0) return dataset;
    let tables = dataset.tables;
    if (options.table !== undefined) {
        tables = tables.filter(table => table.name === options.table);
        if (!tables.length) throw new Error(`Unknown DataSet table '${options.table}'.`);
        if (tables.length > 1) throw new Error(`Ambiguous DataSet table '${options.table}'.`);
    }
    return {...dataset, tables: tables.map(table => processTable(table, options))};
}

export function planDatasetQuery({options, params}, declarations, id) {
    // Keep Query-specific arguments separate and track every active stage in pipeline order.
    const declared = new Map(declarations.map(parameter => [parameter.name, parameter]));
    const args = new Map();
    for (const [name, value] of params) {
        if (parameters.has(name)) continue;
        if (args.has(name)) throw new Error(`Duplicate argument '${name}' for Query '${id}'.`);
        args.set(name, value);
    }
    const local = {};
    let firstLocal;
    const incompatible = (earlier, later) =>
        new Error(`Incompatible DataSet processing for Query '${id}': local '${earlier}' cannot run before delegated '${later}'.`);
    for (const stage of stages) {
        const requested = stage.filter(name => Object.hasOwn(options, name));
        const defaults = stage.filter(name => !requested.includes(name) && Object.hasOwn(declared.get(name) ?? {}, "default") &&
            !isNoOp(name, declared.get(name).default));
        if (!requested.length && !defaults.length) continue;

        // A partially supported search stays local as a unit unless a Query default or required argument prevents that.
        const delegates = requested.every(name => declared.has(name));
        if (!delegates) {
            const required = stage.find(name => declared.get(name)?.required && !Object.hasOwn(declared.get(name), "default"));
            if (defaults.length || required) {
                throw new Error(`Incompatible DataSet processing for Query '${id}': '${stage.join("/")}' must run as one operation.`);
            }
            for (const name of requested) local[name] = options[name];
            if (requested.some(name => !isNoOp(name, options[name]))) firstLocal ??= stage.join("/");
        } else {
            // A Query may only run a prefix; a later delegated operation cannot see locally transformed rows.
            if (firstLocal && (defaults.length || requested.some(name => !isNoOp(name, options[name])))) {
                throw incompatible(firstLocal, stage.join("/"));
            }
            for (const name of requested) args.set(name, params.get(name));
        }
    }
    return {local, args, declared};
}

function isNoOp(name, value) {
    // Empty search and zero offset are harmless even on opposite sides of the delegation boundary.
    return (name === "search" && typeof value === "string" && !value.trim()) ||
        (name === "offset" && (value === 0 || (typeof value === "string" && /^0+$/u.test(value.trim()))));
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
    const seen = new Set();
    return value.split(",").map(entry => {
        const token = entry.trim();
        if (!token) throw new Error(`Empty column in DataSet parameter '${parameter}'.`);
        const column = parse(token);
        const name = typeof column === "string" ? column : column.name;
        if (seen.has(name)) throw new Error(`Duplicate column '${name}' in DataSet parameter '${parameter}'.`);
        seen.add(name);
        return column;
    });
}

function processTable(table, {search, searchin, orderby, offset = 0, limit, select}) {
    // Resolve all references against the original table, including fields that projection will remove.
    const columns = new Map();
    if (searchin || orderby || select) {
        if (table.columns?.length) {
            for (const column of table.columns) columns.set(column.name, columns.has(column.name) ? null : column);
        } else {
            for (const row of table.rows) {
                for (const name of Object.keys(row)) if (!columns.has(name)) columns.set(name, {name});
            }
        }
    }
    const resolve = (name, parameter) => {
        if (!columns.has(name)) throw new Error(`Unknown column '${name}' in DataSet parameter '${parameter}' for table '${table.name}'.`);
        const column = columns.get(name);
        if (!column) throw new Error(`Ambiguous column '${name}' in DataSet parameter '${parameter}' for table '${table.name}'.`);
        return column;
    };
    if (searchin) for (const name of searchin) resolve(name, "searchin");
    const sort = orderby?.map(({name, descending}) => ({...resolve(name, "orderby"), descending}));
    const projection = select?.map(name => resolve(name, "select"));

    // Search, stably sort and slice before projecting without mutating source arrays or objects.
    let rows = table.rows;
    const term = normalizeSearch(search ?? "");
    if (term) rows = rows.filter(row => (searchin ? searchin.map(name => readColumn(row, name)) : Object.values(row))
        .some(value => isScalar(value) && normalizeSearch(String(value)).includes(term)));
    if (sort) rows = sortRows(rows, sort);
    if (offset || limit !== undefined) rows = rows.slice(offset, limit === undefined ? undefined : offset + limit);
    if (!projection) return rows === table.rows ? table : {...table, rows};
    rows = rows.map(row => Object.fromEntries(select.filter(name => Object.hasOwn(row, name)).map(name => [name, row[name]])));
    return {...table, columns: projection, rows};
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
