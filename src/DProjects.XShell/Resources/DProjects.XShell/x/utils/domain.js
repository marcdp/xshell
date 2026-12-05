export const domainLimit = 50;
const metadata = ["icon", "description", "category", "disabled"];

function normalizeDomainText(value) {
    return String(value ?? "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

export function hasDomainValue(value) {
    return value != null && value !== "";
}

export function normalizeDomainItems(domain) {
    // Keep the existing key/value syntax and copy selectable fields from arrays.
    if (domain == null || domain === "") return [];
    if (typeof domain === "string") {
        return domain.split("|").flatMap(entry => {
            const index = entry.indexOf("=");
            return index < 0 ? [] : [{value: entry.slice(0, index), label: entry.slice(index + 1)}];
        });
    }
    if (!Array.isArray(domain)) throw new TypeError("Expected an array or key/value domain.");
    return domain.map(item => copyItem(item, "Domain"));
}

export async function loadDomainItems(domain, {loader, queries}, {keyword, limit = domainLimit} = {}) {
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
    const term = normalizeDomainText(keyword.trim());
    return items.filter(item => [item.value, item.label, item.description, item.category].some(value =>
        normalizeDomainText(value).includes(term))).slice(0, limit);
}

function copyItem(item, source, strict = false) {
    // Preserve the actual value while validating the Query presentation contract.
    if (!item || typeof item !== "object" || Array.isArray(item) || !Object.hasOwn(item, "value") ||
        (strict && (item.value == null || typeof item.label !== "string"))) {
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
    // Use the first two columns, including inferred row keys when metadata is absent.
    const table = dataset?.tables?.[0];
    if (!table || !Array.isArray(table.rows)) throw new TypeError("A DataSet domain must have a first table with rows.");
    if (!table.rows.length) return [];
    const [value, label] = table.columns?.length ? table.columns.map(column => column.name) : Object.keys(table.rows[0]);
    if (label === undefined) throw new TypeError("A DataSet domain needs a value column and a label column.");
    return table.rows.map(row => {
        const item = {value: row[value], label: row[label]};
        for (const name of metadata) {
            if (Object.hasOwn(row, name)) item[name] = row[name];
        }
        return copyItem(item, "DataSet domain item");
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
