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

These are options on the logical DataSet resource, not new JSON properties. Processing runs in the following order after materialization:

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

Build the suffix with `URLSearchParams`. It decodes percent escapes and treats `+` as a space (encode a literal plus as `%2B`); fragments
are ignored. Encode literal `&`, `#`, and other reserved characters inside values. Non-standard suffix parameters are ignored by the
static and URL loaders and bound as Query arguments by the Query loader.

```js
const params = new URLSearchParams({
    table: "customers", search: "café", searchin: "name,description",
    orderby: "created desc,name asc", offset: "10", limit: "20", select: "id,name"
});
const dataset = await loader.load(`dataset:query:crm.customers?${params}`);
```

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

All loaders share the logical parameter parser and local processing pipeline. For a Query-backed resource, the declared Query parameters
can delegate an ordered prefix of that pipeline; only the remaining operations run locally. A combination that requires a local operation
to precede a delegated one is rejected. Delegated operations must observe the same rules, including reference validation, in the Query
implementation. See [Query-backed DataSets](../10-architecture/95-datasets.md#query-backed-datasets) for argument conversion and delegation.

The returned value is a materialized JSON object. There is no DataSet class, `query()` API, relation engine, or mutation contract in V0. See
[DataSets](../10-architecture/95-datasets.md) for locators, resolution, loading, and examples.
