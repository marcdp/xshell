import assert from "node:assert/strict";
import test from "node:test";
import datasetDefinition from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/components/x-dataset.js";
import LoaderDatasetUrl from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/loaders/dataset-url.js";
import datasetSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/dataset.schema.json" with { type: "json" };
import JsonValidator from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/json-validator.js";
import {applyDatasetOptions, parseDatasetOptions} from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/utils/dataset.js";
import {deepFreeze} from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/utils/object.js";

function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((resolvePromise, rejectPromise) => {
        resolve = resolvePromise;
        reject = rejectPromise;
    });
    return { promise, resolve, reject };
}

function setup(loader) {
    const handlers = new Map();
    const pending = [];
    const state = new Proxy({ value: null, src: "", tables: [] }, {
        set(target, key, value) {
            const oldValue = target[key];
            target[key] = value;
            if (!Object.is(oldValue, value)) pending.push(Promise.resolve(handlers.get(`change:${key}`)?.({ newValue: value, oldValue })));
            return true;
        }
    });
    const controller = datasetDefinition.controller({
        state,
        events: { on(target, event, listener) { handlers.set(event, listener); } },
        loader
    });
    controller.load();
    return {
        state,
        async flush() {
            while (pending.length) await Promise.all(pending.splice(0));
            await new Promise(resolve => setImmediate(resolve));
        }
    };
}

function createLoader() {
    const requests = new Map();
    return {
        requests,
        load(src) {
            const request = deferred();
            requests.set(src, request);
            return request.promise;
        }
    };
}

const datasetA = { tables: [{ name: "a", rows: [{ id: "a" }] }] };
const datasetB = { tables: [{ name: "b", rows: [{ id: "b" }] }] };

test("x-dataset ignores an older source result that completes last", async () => {
    const loader = createLoader();
    const component = setup(loader);
    component.state.src = "dataset:a";
    component.state.src = "dataset:b";

    loader.requests.get("dataset:b").resolve(datasetB);
    await component.flush();
    assert.equal(component.state.value, datasetB);

    loader.requests.get("dataset:a").resolve(datasetA);
    await component.flush();
    assert.equal(component.state.value, datasetB);
    assert.equal(component.state.tables[0].name, "b");
    assert.deepEqual(component.state.tables[0].rows, datasetB.tables[0].rows);
});

test("x-dataset clearing src invalidates pending work and clears only source-derived values", async () => {
    const loader = createLoader();
    const component = setup(loader);
    component.state.src = "dataset:a";
    component.state.src = "";
    loader.requests.get("dataset:a").resolve(datasetA);
    await component.flush();
    assert.equal(component.state.value, null);

    component.state.src = "dataset:b";
    loader.requests.get("dataset:b").resolve(datasetB);
    await component.flush();
    component.state.src = "";
    await component.flush();
    assert.equal(component.state.value, null);

    component.state.src = "dataset:direct";
    component.state.value = datasetA;
    component.state.src = "";
    loader.requests.get("dataset:direct").resolve(datasetB);
    await component.flush();
    assert.equal(component.state.value, datasetA);
});

test("x-dataset ignores an obsolete failure and accepts the current result", async () => {
    const loader = createLoader();
    const component = setup(loader);
    component.state.src = "dataset:a";
    component.state.src = "dataset:b";
    loader.requests.get("dataset:a").reject(new Error("obsolete"));
    loader.requests.get("dataset:b").resolve(datasetB);
    await component.flush();
    assert.equal(component.state.value, datasetB);
});

test("x-dataset direct values invalidate pending source results", async () => {
    const loader = createLoader();
    const component = setup(loader);
    component.state.src = "dataset:a";
    component.state.value = datasetB;
    loader.requests.get("dataset:a").resolve(datasetA);
    await component.flush();
    assert.equal(component.state.value, datasetB);
    assert.equal(component.state.tables[0].name, "b");
    assert.deepEqual(component.state.tables[0].rows, datasetB.tables[0].rows);
});

test("dataset-url returns valid DataSets and rejects invalid parsed values", async t => {
    t.mock.method(console, "error", () => {});
    const loader = new LoaderDatasetUrl();
    const context = { services: { loader: { async load(resource) {
        assert.equal(resource, "schema:dataset");
        return datasetSchema;
    } } } };
    let dataset = datasetA;
    t.mock.method(globalThis, "fetch", async () => ({ ok: true, json: async () => dataset }));
    assert.equal(await loader.load("valid.json", context), datasetA);

    for (const value of [null, "dataset", 42, true, [], {}, { tables: "invalid" }]) {
        dataset = value;
        await assert.rejects(loader.load("invalid.json", context), /Invalid dataset: invalid\.json/);
    }
});

const products = deepFreeze({$schema: "./dataset.schema.json", tables: [
    {name: "catalog", columns: [
        {name: "id", label: "Product ID", type: "string"},
        {name: "label", label: "Product", type: "string"},
        {name: "stock", type: "number"},
        {name: "note"}
    ], rows: [
        {id: "a", label: "Thé vert", stock: 2, note: false},
        {id: "b", label: "Tea", stock: 10, note: "THÉ"},
        {id: "c", label: "Thé noir", stock: 20, note: true, extra: "undeclared"},
        {id: "d", label: "THÉ vert", stock: 20, note: {label: "object only"}},
        {id: "e", label: "Thé rouge", stock: null},
        {id: "f", label: "Thé blanc"}
    ]},
    {name: "archivé", rows: [{id: "g", label: "Thé brun"}, {id: "h", stock: 100, "étiquette": "été & +" }]}
]});

function process(dataset, query) {
    const options = parseDatasetOptions(`dataset:test?${query}`);
    return applyDatasetOptions(dataset, options);
}

test("DataSet table names match exactly and unselected tables are processed in order", () => {
    assert.strictEqual(process(products, ""), products);
    assert.deepEqual(process(products, "table=archiv%C3%A9").tables, [products.tables[1]]);
    assert.throws(() => process(products, "table=Catalog"), /Unknown DataSet table 'Catalog'/);
    assert.throws(() => process(products, "table=+catalog"), /Unknown DataSet table ' catalog'/);
    const duplicates = {tables: [...products.tables, products.tables[0]]};
    assert.throws(() => process(duplicates, "table=catalog"), /Ambiguous DataSet table 'catalog'/);
    assert.deepEqual(process(products, "orderby=id+desc&offset=1&limit=1").tables.map(table => [table.name, table.rows[0].id]),
        [["catalog", "e"], ["archivé", "g"]]);
});

test("DataSet processing searches and sorts before paging and projecting, without changing its source", () => {
    const original = structuredClone(products);
    const result = process(products, "table=catalog&search=%20the%20&searchin=label&orderby=stock+desc&offset=1&limit=2&select=label%2Cid");
    assert.deepEqual(result, {$schema: products.$schema, tables: [{
        name: "catalog", columns: [products.tables[0].columns[1], products.tables[0].columns[0]],
        rows: [{label: "THÉ vert", id: "d"}, {label: "Thé vert", id: "a"}]
    }]});
    assert.deepEqual(Object.keys(result.tables[0].rows[0]), ["label", "id"]);
    assert.deepEqual(products, original);
    assert.deepEqual(process(products, "table=catalog&limit=0&select=label").tables[0], {
        name: "catalog", columns: [products.tables[0].columns[1]], rows: []
    });
});

test("DataSet infers columns across all original rows, including rows removed by search or paging", () => {
    const projected = process(products, new URLSearchParams({
        table: "archivé", search: "ete & +", searchin: "étiquette", orderby: "étiquette desc", select: "étiquette, id"
    })).tables[0];
    assert.deepEqual(projected, {name: "archivé", columns: [{name: "étiquette"}, {name: "id"}], rows: [{"étiquette": "été & +", id: "h"}]});
    assert.deepEqual(process(products, "table=archiv%C3%A9&limit=1&select=stock,id").tables[0].rows, [{id: "g"}]);
    assert.throws(() => process(products, "select=note"), /Unknown column 'note'.*table 'archivé'/);
});

test("x-dataset renders the ordered union of own row columns when metadata is absent", async () => {
    const component = setup(createLoader());
    const rows = [{id: 1}, Object.assign(Object.create({inherited: true}), {label: "Later", id: 2})];
    component.state.value = {tables: [{name:"items", rows}, {name:"empty", rows: []}]};
    await component.flush();
    assert.deepEqual(component.state.tables.map(table => table.columns), [[{name:"id"}, {name:"label"}], []]);
    component.state.value = products;
    await component.flush();
    assert.equal(component.state.tables[0].columns, products.tables[0].columns);
});

test("DataSet projection aliases preserve metadata, values and processing order", () => {
    const select = [{name:"id", alias:"value"}, "note", {name:"label", alias:"label"}, {name:"id", alias:"copy"}];
    const query = new URLSearchParams({table:"catalog", search:"the", searchin:"label", orderby:"stock desc", select:"id AS value,note,label as label,id as copy"});
    const options = parseDatasetOptions(`dataset:test?${query}#ignored`);
    assert.deepEqual(options.select, select);
    assert.deepEqual(parseDatasetOptions("dataset:test"), {});
    const table = applyDatasetOptions(products, options).tables[0];
    assert.deepEqual(table.columns, [{name:"value", label:"Product ID", type:"string"}, {name:"note"},
        {name:"label", label:"Product", type:"string"}, {name:"copy", label:"Product ID", type:"string"}]);
    assert.deepEqual(Object.keys(table.rows[0]), ["value", "note", "label", "copy"]);
    assert.deepEqual(table.rows[0], {value:"c", note:true, label:"Thé noir", copy:"c"});
    assert.deepEqual(table.rows.at(-1), {value:"f", label:"Thé blanc", copy:"f"});
    assert.deepEqual(applyDatasetOptions(products, {...options, select:["id", {name:"label", alias:"display"}]}).tables[0].rows[0],
        {id:"c", display:"Thé noir"});
    assert.throws(() => process(products, "table=catalog&searchin=value&select=id+as+value"), /Unknown column 'value'.*searchin/);
    assert.throws(() => process(products, "table=catalog&orderby=value&select=id+as+value"), /Unknown column 'value'.*orderby/);
    assert.throws(() => process(products, "table=catalog&select=missing+as+value"), /Unknown column 'missing'.*select/);
    const duplicates = {tables: [{name:"ambiguous", columns:[{name:"id"}, {name:"id"}], rows: []}]};
    assert.throws(() => process(duplicates, "select=id+as+value"), /Ambiguous column 'id'/);
});

test("DataSet search uses scalar row values by default and validates searchin even without a search", () => {
    const ids = query => process(products, `table=catalog&${query}`).tables[0].rows.map(row => row.id);
    assert.deepEqual(ids("search=ThE"), ["a", "b", "c", "d", "e", "f"]);
    assert.deepEqual(ids("search=ThE&searchin=label"), ["a", "c", "d", "e", "f"]);
    assert.deepEqual(ids("search=undeclared"), ["c"]);
    assert.deepEqual(ids("search=true"), ["c"]);
    assert.deepEqual(ids("search=object"), []);
    assert.deepEqual(ids("search=%20&searchin=label"), ["a", "b", "c", "d", "e", "f"]);
    assert.throws(() => ids("searchin=missing"), /Unknown column 'missing'.*searchin/);
});

test("DataSet sorting is stable and typed, with null, missing and invalid values last in either direction", () => {
    const ids = orderby => process(products, new URLSearchParams({table: "catalog", orderby})).tables[0].rows.map(row => row.id);
    assert.deepEqual(ids("stock"), ["a", "b", "c", "d", "e", "f"]);
    assert.deepEqual(ids("stock DESC"), ["c", "d", "b", "a", "e", "f"]);
    assert.deepEqual(ids("stock desc, id desc"), ["d", "c", "b", "a", "f", "e"]);
    assert.deepEqual(ids("label asc"), ["d", "b", "f", "c", "e", "a"]);
    const typed = {tables: [{name: "typed", columns: [{name: "date", type: "date"}, {name: "flag", type: "boolean"}], rows: [
        {id: "future", date: "2026-03-01", flag: false},
        {id: "early", date: "2025-01-02T00:01:00+02:00", flag: true},
        {id: "later", date: "2025-01-01T23:00:00Z", flag: true},
        {id: "invalid", date: "2025-02-29", flag: "false"},
        {id: "missing"}
    ]}]};
    assert.deepEqual(process(typed, "orderby=date").tables[0].rows.map(row => row.id), ["early", "later", "future", "invalid", "missing"]);
    assert.deepEqual(process(typed, "orderby=flag+desc,date+asc").tables[0].rows.map(row => row.id),
        ["early", "later", "future", "invalid", "missing"]);
    const mixed = {tables: [{name: "mixed", rows: [{v: "1"}, {v: 10}, {v: true}, {v: 2}, {v: false}, {v: null}, {v: []}]}]};
    assert.deepEqual(process(mixed, "orderby=v").tables[0].rows.map(row => row.v), [false, true, 2, 10, "1", null, []]);
});

test("DataSet rejects invalid column lists, sort clauses and pagination values", () => {
    for (const parameter of ["select", "searchin", "orderby"]) {
        assert.throws(() => process(products, `${parameter}=id,,label`), /Empty column/);
        assert.throws(() => process(products, `${parameter}=id,%20id`), /Duplicate (items|column 'id')/);
        assert.throws(() => process(products, `${parameter}=missing`), /Unknown column 'missing'/);
    }
    for (const expression of ["id descending", "id asc desc", "id desc,", "asc id"]) {
        assert.throws(() => process(products, new URLSearchParams({orderby: expression})), /Invalid DataSet orderby|Empty column/);
    }
    assert.throws(() => process(products, "orderby=id+asc,id+desc"), /Duplicate column 'id'/);
    assert.throws(() => process(products, "select=id&select=label"), /Duplicate DataSet parameter 'select'/);
    for (const expression of ["id as", "as value", "id as value as other", "id as value extra"]) {
        assert.throws(() => process(products, new URLSearchParams({select: expression})), /Invalid DataSet select clause/);
    }
    assert.throws(() => process(products, "select=id+as+label,label"), /Duplicate column 'label'/);
    assert.throws(() => applyDatasetOptions(products, {select:[{name:"id", alias:"a"}, {name:"label", alias:"a"}]}), /Duplicate column 'a'/);
    for (const value of ["", "-1", "2.5", "0x10", "10abc", "9007199254740992"]) {
        assert.throws(() => process(products, `offset=${value}`), /non-negative safe integer/);
    }
    assert.deepEqual(process(products, "offset=+02+&limit=1").tables[0].rows.map(row => row.id), ["c"]);
});

test("the DataSet schema defines standalone options outside the DataSet object", () => {
    const validator = new JsonValidator();
    assert.deepEqual(Object.keys(datasetSchema.$defs).sort(), ["column", "options", "table"]);
    assert.equal(validator.validate({}, datasetSchema.$defs.options).valid, true);
    assert.equal(validator.validate({searchin: [" "]}, datasetSchema.$defs.options).valid, false);
    assert.equal(validator.validate({...products, options: {}}, datasetSchema).valid, false);
});

test("DataSet applies and validates the canonical options object directly", () => {
    const options = {table: "catalog", search: "  the  ", searchin: ["label"], orderby: [{name:"stock", descending:true}],
        offset: 1, limit: 1, select: ["id"]};
    assert.deepEqual(applyDatasetOptions(products, options).tables[0].rows, [{id: "d"}]);
    assert.strictEqual(applyDatasetOptions(products, {}), products);
    for (const invalid of [null, [], new Date(), {extra: 1}, {table: ""}, {search: true}, {select: []}, {select: [" "]},
        {select: ["id", "id"]}, {select: [{name:"id"}]}, {select: [{name:"id", alias:" "}]},
        {searchin: "label"}, {orderby: []}, {orderby: [{name: "id"}]}, {orderby: [{name: "id", descending: "asc"}]},
        {offset: -1}, {limit: "1"}, {limit: 1.5}, {limit: undefined}, {limit: Number.MAX_SAFE_INTEGER + 1}]) {
        assert.throws(() => applyDatasetOptions(products, invalid), /Invalid DataSet options/);
    }
    assert.throws(() => applyDatasetOptions(products, {orderby: [{name:"id", descending:false}, {name:"id", descending:true}]}),
        /Duplicate column 'id'/);
    assert.throws(() => applyDatasetOptions(products, {select: ["unknown"]}), /Unknown column 'unknown'/);
});
