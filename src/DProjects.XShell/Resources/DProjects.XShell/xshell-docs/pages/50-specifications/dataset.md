# DataSet JSON Specification

The canonical `xshell/schemas/dataset.schema.json` describes the JSON shape returned by XShell DataSet resource loaders.

```json
{
  "tables": [
    {
      "name": "items",
      "columns": [
        { "name": "key", "type": "string" },
        { "name": "value", "type": "string" }
      ],
      "rows": [
        { "key": "A", "value": "Active" },
        { "key": "I", "value": "Inactive" }
      ]
    }
  ]
}
```

## DataSet

A DataSet is an object with one required property:

- `tables` — a non-empty, ordered array of table objects. The first table is the default table by convention.

The schema also permits an optional `$schema` URI reference and no other top-level properties.

## Table

Each table requires:

- `name` — a non-empty string;
- `rows` — an ordered array of JSON objects.

`columns` is optional. When present, it is an ordered array of column metadata. A table permits no properties other than `name`, `columns`, and
`rows`. Row objects may contain arbitrary properties and values; the schema does not require every row to have every declared column, reject
undeclared properties, or coerce values.

The schema describes table names as unique, but does not enforce uniqueness. A `table` parameter must match exactly one table; without it,
processing preserves the original table collection and order.

## Column metadata

Each column requires a non-empty `name`. It may also provide:

- `type` — optional logical metadata with one of `string`, `number`, `integer`, `boolean`, `object`, `array`, `date`, or `any`;
- `label` — a human-readable string.

Column objects permit no other properties. Column order is preserved as metadata unless explicitly reordered by `select`. Sort comparisons can
use `type`, but processing does not coerce or validate stored row values. The schema does not enforce column-name uniqueness or require a
column declaration for each row property.

## Resource parameters

The logical resource suffix supplies processing options. The result uses the DataSet JSON structure described above. Processing follows this order.

```text
table → search / searchin → orderby → offset → limit → select
```

| Parameter | Syntax | Rules |
|---|---|---|
| `table` | `table=customers` | Case-sensitive exact table name, with no trimming. An empty, unknown, or ambiguous name is an error. |
| `search` | `search=active` | Trim surrounding whitespace, remove accents and ignore case. Match a substring of any searched string, number, or boolean. Empty text does not filter. |
| `searchin` | `searchin=name,description` | Only examine these columns. Column references are validated even if search is omitted or blank. Without it, search examines all scalar row properties, including undeclared ones. |
| `orderby` | `orderby=name asc,created desc` | Apply each criterion in order. `asc` is the default; direction is case-insensitive. |
| `offset` | `offset=20` | Non-negative safe decimal integer, default zero. Skip this many filtered and sorted rows per table. |
| `limit` | `limit=20` | Non-negative safe decimal integer, omitted for no limit. Zero keeps the table with no rows. |
| `select` | `select=name,id` | Keep only the named row properties and return the corresponding column metadata in that order. Missing row properties stay missing. |

For column lists, surrounding whitespace is ignored on each comma-separated entry. Column names are case-sensitive. `orderby` uses whitespace
to separate a single column token from its optional direction, so sorting does not support names that contain whitespace. Commas always
separate entries after decoding; there are no quotes, escapes, wildcards, aliases, or expressions in list syntax.

All explicit column references must be known in every table being processed. A non-empty `columns` array supplies the available names; with
no declared columns, the loader derives names from the union of own row properties before any rows are removed. A table with no declared
columns and no rows cannot resolve a column reference. Unknown or ambiguous columns, empty or repeated list entries, invalid sort syntax,
invalid page counts, and repeated standardized parameters reject the load. Projection preserves the original metadata for declared columns
and emits only `{ "name": … }` metadata for inferred columns. The `columns` array is authoritative for display order.

Build the suffix with `URLSearchParams`. It decodes percent escapes, treats `+` as a space, and accepts a literal plus encoded as `%2B`.
Encode literal `&`, `#`, and other reserved characters inside values. The parser ignores fragments. Static, URL, and module-owned DataSets
reject unknown parameters. Query-backed DataSets bind other parameters as Query arguments and reserve `datasetOptions` for automatic binding.

```js
const params = new URLSearchParams({
    table: "customers", search: "café", searchin: "name,description",
    orderby: "created desc,name asc", offset: "10", limit: "20", select: "id,name"
});
const dataset = await loader.load(`dataset:query:crm.customers?${params}`);
```

## Normalized DataSet options

The options schema lives at `xshell/schemas/dataset-options.schema.json` and is available as `schema:dataset-options`. All properties are optional
and `{}` is valid.

```js
const options = {
    table: "customers",
    search: "café",
    searchin: ["name", "description"],
    orderby: [{name: "created", descending: true}, {name: "name", descending: false}],
    offset: 10,
    limit: 20,
    select: ["id", "name"]
};
const page = applyDatasetOptions(dataset, options);
```

The schema requires string values for `table` and `search`, non-empty arrays of unique non-blank column names for `searchin` and `select`,
and non-negative safe integers for `offset` and `limit`. Each `orderby` entry contains a non-blank `name` and a boolean `descending`.
The array must contain at least one entry when present. Unknown properties are invalid. The shared validator also rejects repeated sorting
columns, including a column repeated with a different direction. The parser and `applyDatasetOptions()` both use this validation.

Programmatic callers can pass the object directly to `applyDatasetOptions()` or to a Query that accepts `datasetOptions`. The shared local
pipeline resolves table and column names against the DataSet and trims surrounding search whitespace.

### Sorting comparisons

Comparisons are stable: when all criteria tie, original row order is preserved. Missing values and `null` sort last for each criterion,
in either direction. Invalid values for a declared sort type and non-scalar values also sort with nulls. Sorting does not modify the source
array or the values inside it.

- Declared `number` and `integer` compare finite numbers numerically, with integral values required for `integer`. Numeric strings are not coerced.
- Declared `string` values compare in case-sensitive UTF-16 code-unit order, independent of locale. Only search ignores case and accents.
- Declared `boolean` sorts `false` before `true` in ascending order.
- Declared `date` compares ISO calendar dates (`YYYY-MM-DD`, treated as midnight UTC) and ISO timestamps with `Z` or a numeric offset
  (`±HH:MM`), chronologically by their UTC millisecond value. Invalid dates and timestamps without a timezone sort with nulls.
- With no declared type or type `any`, comparison uses the actual scalar value. Mixed types sort by type first (boolean, number, string in
  ascending order), then by value. Objects and arrays are not sortable.

The shared pipeline does not mutate the source DataSet. It may reuse unchanged objects and does not deep-clone row values.

## Runtime validation boundary

The schema is the canonical structural specification. The built-in `dataset-url` loader fetches and parses JSON, then validates the parsed value
against `dataset.schema.json`; invalid DataSets reject through the normal Loader error path. The `dataset-static` loader directly constructs a
DataSet using its predefined `items` table structure. The `dataset-query` loader validates the Query result as a DataSet after the Queries Service
validates it against the Query's return contract.

All built-in DataSet loaders share the logical parameter parser. The loader runs the full pipeline locally for static, URL, module-owned,
and ordinary Query results. A Query that declares an object argument named `datasetOptions` receives the complete normalized request and owns
all processing and reference validation. See [Query-backed DataSets](../10-architecture/95-datasets.md#query-backed-datasets).

The returned value is a materialized JSON object. There is no DataSet class, `query()` API, relation engine, or mutation contract in V0. See
[DataSets](../10-architecture/95-datasets.md) for locators, resolution, loading, and examples.
