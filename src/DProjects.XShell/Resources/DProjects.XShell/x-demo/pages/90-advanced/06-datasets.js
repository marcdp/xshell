
const sources = {
    static: "dataset:static:S=Suspended|I=Inactive|A=Active|R=Réactive|P=Pending|E=Active",
    local: "dataset:query:demo.statuses.local",
    query: "dataset:query:demo.statuses"
};

export default {
    meta: {
        title: "DataSets",
        description: "Demonstrates DataSet resources, declarative loading, and interactive DataSet processing."
    },

    dependencies: {
        statuses: "dataset:x-demo:statuses"
    },

    template: `
        <p>DataSets are structured data resources loaded through XShell's Resolver and Loader. A DataSet contains one or more tables, each with a name, optional column metadata, and an array of rows.</p>

        <h2>DataSet explorer</h2>
        <p>Apply the same options to the static and Query-backed <code>items</code> tables. Both Queries use the same data and produce equivalent results. Clear <code>table</code> with either Query to see both tables.</p>
        <p>Try <code>value asc,key desc</code> or <code>value desc,key asc</code> to change how equal values are ordered. Enter just <code>key</code> in <code>select</code> to keep searching and sorting by <code>value</code> without displaying it.</p>
        <x-datafields columns="2">
            <x-datafield type="select" label="Source" x-prop:domain="state.sources" x-model="state.source"></x-datafield>
            <x-datafield type="text" label="table" placeholder="All tables" x-model="state.table"></x-datafield>
            <x-datafield type="search" label="search" x-model="state.search"></x-datafield>
            <x-datafield type="text" label="searchin" placeholder="key,value" x-model="state.searchin"></x-datafield>
            <x-datafield type="text" label="orderby" placeholder="value asc,key desc" x-model="state.orderby"></x-datafield>
            <x-datafield type="text" label="select" placeholder="value,key" x-model="state.select"></x-datafield>
            <x-datafield type="number" label="Page size (limit)" min="1" x-model="state.size"></x-datafield>
        </x-datafields>
        <p><x-button label="Apply options" command="applyProcessing"></x-button></p>
        <x-code language="text" x-prop:value="state.resource"></x-code>
        <p role="status" x-if="state.processingStatus">{{ state.processingStatus }}</p>
        <x-dataset x-if="state.result" x-prop:value="state.result"></x-dataset>
        <x-pager x-if="state.result" x-prop:index="state.index" x-prop:size="state.appliedSize" x-prop:has-more="state.hasMore" x-on:change="changePage"></x-pager>

        <h2>Query-backed DataSets</h2>
        <p><code>demo.statuses.local</code> returns the source tables for the DataSet loader to process. <code>demo.statuses</code> accepts <code>datasetOptions</code> and processes the tables in the Query. Both use the same resource parameter syntax.</p>
        <p>Call the Query directly with the corresponding normalized options object.</p>
        <x-code language="javascript" x-pre>const dataset = await queries.run({
    id: "demo.statuses",
    args: {datasetOptions: {
        table: "items", search: "active", searchin: ["value"],
        orderby: [{name: "value", descending: false}, {name: "key", descending: true}],
        offset: 0, limit: 2, select: ["value", "key"]
    }}
});</x-code>

        <h2>DataSet structure</h2>
        <p>A DataSet is a plain JavaScript object containing a <code>tables</code> array.</p>
        <x-code language="json" x-pre>{
    "tables": [
        {
            "name": "statuses",
            "columns": [
                {"name": "code", "type": "string"},
                {"name": "label", "type": "string"}
            ],
            "rows": [
                {"code": "A", "label": "Active"},
                {"code": "I", "label": "Inactive"}
            ]
        }
    ]
}</x-code>
        <p>The first table, <code>tables[0]</code>, is the default table by convention. Its rows are ordinary JavaScript objects.</p>

        <h2>Module-owned DataSets</h2>
        <p>A Module can expose DataSets by placing JSON files in its <code>datasets</code> directory. This example uses the actual <code>x-demo/datasets/statuses.json</code> file.</p>
        <x-code language="text" x-pre>x-demo/
    datasets/
        statuses.json

// Logical resource reference:
dataset:x-demo:statuses</x-code>
        <p>The Resolver maps the logical reference to the Module's dataset file, and the Loader fetches and validates its contents.</p>

        <h2>Loading a DataSet</h2>
        <p>Use <code>loader.load()</code> to load a DataSet dynamically.</p>
        <p>
            <x-button label="Load statuses" command="loadStatuses"></x-button>
            <x-button label="Clear results" command="clear"></x-button>
        </p>
        <p>Status: <strong>{{ state.status }}</strong></p>
        <ul>
            <li x-for="row in state.rows" x-key="code">
                <strong>{{ row.code }}</strong> — {{ row.label }}
            </li>
        </ul>
        <p x-if="state.rows.length == 0">No rows loaded.</p>
        <x-code language="javascript" x-pre>const dataset = await loader.load("dataset:x-demo:statuses");
const table = dataset.tables[0];
const rows = table.rows;</x-code>

        <h2>Inspecting tables and columns</h2>
        <p>After loading a DataSet, you can inspect its table names, column definitions, and row counts.</p>
        <x-datafields columns="2">
            <x-datafield label="Table name">{{ state.tableName }}</x-datafield>
            <x-datafield label="Rows">{{ state.rowCount }}</x-datafield>
            <x-datafield label="Columns">{{ state.columnCount }}</x-datafield>
        </x-datafields>
        <ul>
            <li x-for="column in state.columns" x-key="name">
                {{ column.name }} — {{ column.type }}
            </li>
        </ul>
        <x-code language="javascript" x-pre>const table = dataset.tables[0];

const name = table.name;
const columns = table.columns || [];
const rows = table.rows;</x-code>
        <p>Column definitions describe the data but do not automatically convert or validate individual row values.</p>

        <h2>Inline static DataSets</h2>
        <p>Use <code>dataset:static:</code> to define a small list of key/value pairs directly in a resource reference.</p>
        <p><x-button label="Load static DataSet" command="loadStatic"></x-button></p>
        <ul>
            <li x-for="row in state.staticRows" x-key="key">
                {{ row.key }} — {{ row.value }}
            </li>
        </ul>
        <x-code language="javascript" x-pre>const dataset = await loader.load(
    "dataset:static:A=Active|I=Inactive|S=Suspended"
);

// dataset.tables[0].name === "items"
// dataset.tables[0].rows[0] === {key:"A", value:"Active"}</x-code>
        <p>Static DataSets always use an <code>items</code> table with <code>key</code> and <code>value</code> string columns.</p>

        <h2>Declarative dependencies</h2>
        <p>If a Page always needs a DataSet, declare it in <code>dependencies</code>. XShell loads it before constructing the Page controller.</p>
        <x-code language="javascript" x-pre>export default {
    dependencies: {
        statuses: "dataset:x-demo:statuses"
    },

    controller({dependencies, state}) {
        return {
            load() {
                state.rows = dependencies.statuses.tables[0].rows;
            }
        };
    }
};</x-code>
        <p>This Page declares the statuses DataSet as a dependency. Its contents are already available to the controller when the Page loads.</p>
        <p>Declaratively available rows: <strong>{{ state.dependencyCount }}</strong></p>

        <h2>URL DataSets</h2>
        <p>The <code>dataset:url:</code> resource type loads DataSet-formatted JSON from an application-relative URL.</p>
        <x-code language="javascript" x-pre>const dataset = await loader.load(
    "dataset:url:api/customers"
);</x-code>
        <p>The endpoint must return valid DataSet JSON. XShell does not automatically transform arbitrary API responses into DataSet tables.</p>
        <p>For the built-in URL rule, use an application-relative path without a leading slash. Options on the logical resource process the DataSet locally; they are not sent to the endpoint.</p>

        <h2>DataSet limitations</h2>
        <p>DataSets return fully materialized JSON objects. Resource options support simple filtering, sorting, paging, and projection, not streaming, database relations, or persistent CRUD operations.</p>
        <p>Application code can read and transform the returned rows, but DataSets are not database connections or live data-source handles.</p>

        <h2>When to use DataSets</h2>
        <p>Use module-owned DataSets for reusable lookup tables and packaged application data. Use static DataSets for small fixed lists, and URL DataSets for structured JSON supplied by an endpoint.</p>
        <p>For more about how resources are resolved and loaded, see <x-anchor href="05-resolver-and-loader.js">Resolver and Loader</x-anchor>.</p>
    `,

    state: {
        sources: [
            {value: "static", label: "Static DataSet"},
            {value: "local", label: "Query with local processing"},
            {value: "query", label: "Query with Query-owned processing"}
        ],
        source: "static",
        table: "items",
        search: "active",
        searchin: "value",
        orderby: "value asc,key desc",
        select: "value,key",
        size: 2,
        appliedSize: 2,
        index: 0,
        hasMore: false,
        resource: "",
        result: null,
        processingStatus: "",
        status: "Ready",
        rows: [],
        staticRows: [],
        tableName: "",
        rowCount: 0,
        columnCount: 0,
        columns: [],
        dependencyCount: 0
    },

    controller({loader, dependencies, state}) {
        let appliedSource, appliedParams, revision = 0;
        return {
            load() {
                // Load the initial explorer example alongside the declarative dependency.
                state.dependencyCount = dependencies.statuses.tables[0].rows.length;
                return this.applyProcessing();
            },

            applyProcessing() {
                // Capture an applied set of options so paging never uses unapplied edits.
                const size = Number(state.size);
                if (!Number.isSafeInteger(size) || size < 1) {
                    ++revision;
                    state.processingStatus = "Page size must be a positive whole number.";
                    state.result = null;
                    return;
                }
                appliedSource = sources[state.source];
                appliedParams = new URLSearchParams();
                for (const name of ["table", "search", "searchin", "orderby", "select"]) {
                    if (state[name]) appliedParams.set(name, state[name]);
                }
                state.appliedSize = size;
                return this.loadPage(0);
            },

            changePage({event}) {
                // Apply the requested zero-based index to each table.
                return this.loadPage(event.detail.index);
            },

            async loadPage(index) {
                // Use the same processing options for the visible page and the one-row next-page probe.
                const current = ++revision;
                const size = state.appliedSize;
                const source = appliedSource;
                const params = new URLSearchParams(appliedParams);
                params.set("offset", index * size);
                params.set("limit", size);
                const resource = `${source}?${params}`;
                state.resource = resource;
                state.result = null;
                state.processingStatus = "Loading…";
                try {
                    const dataset = await loader.load(resource);
                    if (current !== revision) return;
                    let hasMore = false;
                    if (dataset.tables.some(table => table.rows.length === size)) {
                        params.set("offset", (index + 1) * size);
                        params.set("limit", 1);
                        const next = await loader.load(`${source}?${params}`);
                        if (current !== revision) return;
                        hasMore = next.tables.some(table => table.rows.length > 0);
                    }
                    state.index = index;
                    state.hasMore = hasMore;
                    state.result = dataset;
                    state.processingStatus = "";
                } catch (error) {
                    if (current === revision) state.processingStatus = error.message;
                }
            },

            async loadStatuses() {
                state.status = "Loading statuses...";

                try {
                    const dataset = await loader.load(
                        "dataset:x-demo:statuses"
                    );

                    const table = dataset.tables[0];

                    state.rows = table.rows;
                    state.tableName = table.name;
                    state.columns = table.columns || [];
                    state.rowCount = table.rows.length;
                    state.columnCount = state.columns.length;
                    state.status = "Statuses loaded";
                } catch (error) {
                    state.status = "Load failed: " + error.message;
                    this.clearResults();
                }
            },

            async loadStatic() {
                try {
                    const dataset = await loader.load(
                        "dataset:static:A=Active|I=Inactive|S=Suspended"
                    );

                    state.staticRows = dataset.tables[0].rows;
                } catch (error) {
                    state.status = "Static DataSet failed: " + error.message;
                    state.staticRows = [];
                }
            },

            clear() {
                this.clearResults();
                state.staticRows = [];
                state.status = "Ready";
            },

            clearResults() {
                state.rows = [];
                state.tableName = "";
                state.columns = [];
                state.rowCount = 0;
                state.columnCount = 0;
            }
        };
    }
};
