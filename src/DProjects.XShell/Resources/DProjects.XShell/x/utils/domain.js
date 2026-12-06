import {getDatasetColumns} from "./dataset.js";
import {normalizeSearchText} from "./text.js";

export const domainLimit = 50;
const metadata = ["icon", "description", "category", "disabled"];

export function hasDomainValue(value) {
    return value != null && value !== "";
}

export function normalizeDomainItems(domain) {
    // Keep the existing key/value syntax and omit local entries with empty values.
    if (domain == null || domain === "") return [];
    if (typeof domain === "string") {
        return domain.split("|").flatMap(entry => {
            const index = entry.indexOf("=");
            return index <= 0 ? [] : [{value: entry.slice(0, index), label: entry.slice(index + 1)}];
        });
    }
    if (Array.isArray(domain)) return domain.map(item => copyItem(item, "Domain")).filter(item => hasDomainValue(item.value));
    if (typeof domain === "object" && Object.hasOwn(domain, "tables")) return normalizeDataset(domain);
    throw new TypeError("Expected an array, key/value text, or a materialized DataSet domain.");
}

export async function loadDomainItems(domain, {loader, queries} = {}, {keyword, limit = domainLimit} = {}) {
    // Leave complete DataSet requests available to ordinary selection fields and label lookup.
    if (typeof domain === "string" && domain.startsWith("dataset:")) {
        const resource = keyword === undefined ? domain : datasetSearchResource(domain, keyword, limit);
        const dataset = await loader.load(resource);
        return normalizeDataset(dataset);
    }
    if (typeof domain === "string" && domain.startsWith("query:")) {
        const id = domain.slice("query:".length);
        if (!id.trim() || /[?#]/u.test(id)) throw new Error("A Query domain must use query:<id>.");
        const Query = await loader.load(domain);
        validateSearchQuery(id, Query?.contract);
        const items = await queries.run({id, args: {search: keyword ?? "", limit}});
        if (!Array.isArray(items)) throw new TypeError(`Domain Query '${id}' must return an array of domain items.`);
        if (items.length > limit) throw new RangeError(`Domain Query '${id}' returned more than ${limit} items.`);
        return items.map((item, index) => copyItem(item, `Domain Query '${id}' item ${index + 1}`, true));
    }

    // Search local options using their text and presentation metadata.
    const items = normalizeDomainItems(domain);
    if (keyword === undefined) return items;
    const term = normalizeSearchText(keyword.trim());
    return items.filter(item => [item.value, item.label, item.description, item.category].some(value =>
        normalizeSearchText(value).includes(term))).slice(0, limit);
}

export async function resolveDomainItem(domain, value, services) {
    // A searchable Query may omit the selected item from its first result batch.
    if (!hasDomainValue(value)) return null;
    const match = item => Object.is(item.value, value);
    const item = (await loadDomainItems(domain, services)).find(match);
    if (item || typeof domain !== "string" || !domain.startsWith("query:")) return item ?? null;
    const keyword = String(value).trim();
    return keyword ? (await loadDomainItems(domain, services, {keyword})).find(match) ?? null : null;
}

function copyItem(item, source, strict = false) {
    // Preserve the actual value while validating the Query presentation contract.
    if (!item || typeof item !== "object" || Array.isArray(item) || !Object.hasOwn(item, "value") ||
        (strict && (!hasDomainValue(item.value) || typeof item.label !== "string"))) {
        throw new TypeError(`${source} must have a value and a label string.`);
    }
    const result = {value: item.value, label: String(item.label ?? item.value ?? "")};
    for (const name of metadata) {
        const value = item[name];
        if (value == null && !strict) continue;
        if (!Object.hasOwn(item, name)) continue;
        if (typeof value !== (name === "disabled" ? "boolean" : "string")) {
            if (strict) throw new TypeError(`${source} has an invalid '${name}'.`);
            continue;
        }
        result[name] = value;
    }
    return result;
}

function normalizeDataset(dataset) {
    // Prefer the standard names within the first table, then fall back to column order.
    const table = Array.isArray(dataset?.tables) ? dataset.tables[0] : null;
    if (!table || !Array.isArray(table.rows)) throw new TypeError("A DataSet domain must have a first table with rows.");
    if (table.rows.some(row => !row || typeof row !== "object" || Array.isArray(row))) {
        throw new TypeError("A DataSet domain must have object rows.");
    }
    if (table.columns !== undefined && (!Array.isArray(table.columns) ||
        table.columns.some(column => typeof column?.name !== "string" || !column.name))) {
        throw new TypeError("A DataSet domain must have valid column metadata.");
    }
    if (!table.rows.length) return [];
    const names = getDatasetColumns(table).map(column => column.name);
    const [value, label] = names.includes("value") && names.includes("label") ? ["value", "label"] : names;
    if (label === undefined) throw new TypeError("A DataSet domain needs a value column and a label column.");
    if (names.indexOf(value) !== names.lastIndexOf(value) || names.indexOf(label) !== names.lastIndexOf(label)) {
        throw new TypeError("A DataSet domain has ambiguous value or label columns.");
    }
    return table.rows.flatMap(row => {
        if (!Object.hasOwn(row, value) || !hasDomainValue(row[value])) return [];
        const item = {value: row[value], label: Object.hasOwn(row, label) ? row[label] : undefined};
        for (const name of metadata) {
            if (Object.hasOwn(row, name)) item[name] = row[name];
        }
        return [copyItem(item, "DataSet domain item")];
    });
}

function datasetSearchResource(resource, keyword, limit) {
    // Replace the picker search and limit while keeping the rest of the logical locator.
    const hashIndex = resource.indexOf("#");
    const hash = hashIndex < 0 ? "" : resource.slice(hashIndex);
    const logical = hashIndex < 0 ? resource : resource.slice(0, hashIndex);
    const index = logical.indexOf("?");
    const params = new URLSearchParams(index < 0 ? "" : logical.slice(index + 1));
    params.set("search", keyword);
    params.set("limit", limit);
    return `${index < 0 ? logical : logical.slice(0, index)}?${params}${hash}`;
}

function validateSearchQuery(id, contract) {
    // Check the two required inputs and array result before starting a Query invocation.
    const types = contract?.types ?? {};
    const typeOf = descriptor => descriptor?.ref === undefined ? descriptor?.type :
        Object.hasOwn(types, descriptor.ref) ? types[descriptor.ref].type : undefined;
    const params = contract?.query?.parameters ?? [];
    const search = params.find(parameter => parameter.name === "search");
    const limit = params.find(parameter => parameter.name === "limit");
    if (typeOf(search) !== "string" || typeOf(limit) !== "integer" || typeOf(contract?.query?.returns) !== "array") {
        throw new TypeError(`Domain Query '${id}' must declare search (string), limit (integer), and an array result.`);
    }
    const required = params.find(parameter => parameter !== search && parameter !== limit && parameter.required &&
        !Object.hasOwn(parameter, "default"));
    if (required) throw new TypeError(`Domain Query '${id}' requires unsupported argument '${required.name}'.`);
}
