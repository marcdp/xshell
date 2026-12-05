# DataSets

DataSets are first-class logical resources with the `dataset:` prefix. They use the same Resolver → Loader architecture as icons, modules,
Components, and Pages:

```text
dataset:<locator>
    ↓
Resolver rule
    ↓
resolved URL + resource-specific loader
    ↓
Loader
    ↓
materialized DataSet JSON object
```

The Loader returns a plain, fully materialized object. It does not return a data-source handle or an object with a `query()` method. The DataSet-specific
loaders also differ from generic JSON loading: the `dataset:` prefix selects a DataSet resolver rule and loader, while a generic JSON loader only
parses JSON for its own resource type.

## Loading from Components and Pages

Definition-based Component and Page controllers receive the shared Loader service through the controller service provider:

```js
controller({ loader }) {
    return {
        async loadStatuses() {
            const dataset = await loader.load(
                "dataset:static:A=Active|I=Inactive"
            );

            const table = dataset.tables[0];
            const rows = table.rows;
        }
    };
}
```

`loader.load(...)` resolves the logical reference, imports the rule's resource-specific loader when necessary, and returns its result. A Component
or Page may alternatively declare a DataSet in its `dependencies` object when it is known while the definition is loaded; it then receives the
loaded value through `controller({ dependencies })` like any other declared resource.

## Inline static DataSets

The built-in static locator represents a small list of key/value pairs:

```text
dataset:static:A=Active|I=Inactive|S=Suspended
```

`dataset-static` splits the definition at each `|` and splits each entry at its first `=`. It creates an `items` table with `key` and `value`
string columns:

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
        { "key": "I", "value": "Inactive" },
        { "key": "S", "value": "Suspended" }
      ]
    }
  ]
}
```

The syntax has no escaping or decoding layer. Keys cannot contain `|` or `=`, values cannot contain `|`, and an entry without `=` fails the load.
A value may contain additional `=` characters because only the first one separates key from value. Whitespace and duplicate keys are preserved;
the loader does not trim values or enforce uniqueness. `?` and `#` are also unsuitable as data because the Resolver removes query and fragment
text before it matches any logical resource.

## URL DataSets

The URL locator fetches JSON and returns the parsed value. An application-base-relative locator without a leading slash is the reliable built-in
form:

```js
const relativeDataset = await loader.load(
    "dataset:url:api/customers"
);
```

The following forms are accepted by the resolver pattern, but have important V0 resolution limitations:

```js
const leadingSlashDataset = await loader.load(
    "dataset:url:/api/customers"
);

const remoteDataset = await loader.load(
    "dataset:url:https://example.com/api/customers"
);
```

The rule's source template is `{definition}`. The current Resolver constructs that template relative to the application base URL before replacing
the placeholder. For an application at `https://app.example/console/`, the three examples resolve as follows:

```text
dataset:url:api/customers
    → https://app.example/console/api/customers

dataset:url:/api/customers
    → https://app.example/console//api/customers

dataset:url:https://example.com/api/customers
    → https://app.example/console/https://example.com/api/customers
```

Therefore a leading slash does not mean origin root and retains a doubled slash after the application base. More importantly, an HTTP(S) locator
does not currently become a cross-origin absolute URL; it is inserted into the application-relative template. Applications needing a cross-origin
DataSet must provide a custom resolver rule whose `src` itself is an absolute URL. This differs from bare HTTP(S) resources handled by the
`response-http` rules.

`dataset-url` uses `fetch`, rejects non-success HTTP responses with the status and status text, and then calls `response.json()`. The response is
expected to already use the [DataSet JSON format](../50-specifications/dataset.md). V0 does not convert an arbitrary API response into that format,
and the loader validates the parsed value against `dataset.schema.json`. Invalid JSON and DataSets that do not conform to the schema reject through
the normal Loader error path. `dataset-static` directly constructs a DataSet using its predefined `items` table structure.

URL loading follows browser Fetch restrictions. When a custom rule resolves a DataSet to a cross-origin URL, that request requires CORS permission,
and the application's Content Security Policy must permit the destination through `connect-src`.

The Resolver removes the query string and fragment before rule matching. The DataSet loader reads standardized options from the original logical
resource rather than sending them to the server. For example, `dataset:url:api/customers?search=acme&limit=20` fetches `api/customers` without
those parameters and processes the validated JSON locally. A query string written into a custom rule's resolved `src` is part of the actual fetch URL.

## Module-owned DataSets

A module exposes a conventional DataSet by storing a JSON file below its `datasets` directory:

```text
<module>/datasets/statuses.json
```

Consumers use the module id and an extensionless logical name:

```js
const dataset = await loader.load(
    "dataset:x-demo:statuses"
);

const table = dataset.tables[0];
const rows = table.rows;
```

After module discovery and asset normalization, bootstrap generates this rule for every canonical module:

```jsonc
"dataset": {
    "<module-id>:{name}": {
        "src": "/_assets/<module-id>/<generation>/datasets/{name}.json",
        "loader": "dataset-url",
        "cache": false,
        "moduleId": "<module-id>",
        "modulePath": "/_assets/<module-id>/<generation>"
    },
    "<module-id>:/{path}": {
        "src": "/_assets/<module-id>/<generation>/{path}",
        "loader": "dataset-url",
        "cache": false,
        "moduleId": "<module-id>",
        "modulePath": "/_assets/<module-id>/<generation>"
    }
}
```

The `{name}` rule maps one extensionless resource-name segment, such as `dataset:orders:statuses`, to `datasets/statuses.json`. The `/{path}` rule
addresses a safe relative path from the module root, so `dataset:orders:/datasets/lookups/statuses.json` captures
`datasets/lookups/statuses.json`. Its leading `/` is part of the rule rather than the `{path}` value. Bootstrap does not check the inventory before
generating either general rule; a missing file fails when fetched. See [Resolvers](80-resolvers.md) for the placeholder safety rules.

Module qualification makes ownership explicit. `dataset:x-demo:statuses` resolves through the `x-demo` assets regardless of which Component or
Page requests it, so the consuming resource's own module does not change its meaning. This is a concrete cookbook example: the `x-demo` module
provides `datasets/statuses.json`, and the **Advanced / DataSets** Page at `pages/90-advanced/06-datasets.js` loads it. The `orders` locators above
are deliberately generic examples of the two generated rule forms; they do not identify cookbook resources.

## Processing DataSets

Static, URL, module-owned, and Query-backed DataSets use the same seven resource options:

| Parameter | Example | Effect |
|---|---|---|
| `table` | `table=customers` | Keep one table by exact name. |
| `search` | `search=active` | Match scalar values by case- and accent-insensitive substring. |
| `searchin` | `searchin=name,description` | Restrict search to these columns. With no search term, validate the columns without filtering. |
| `orderby` | `orderby=name asc,created desc` | Sort stably by columns in the listed order. An omitted direction means ascending. |
| `offset` | `offset=20` | Skip matching, sorted rows in each table. |
| `limit` | `limit=20` | Return at most this many rows from each table. |
| `select` | `select=id,name,icon` | Return only these columns, in the requested metadata order. |

After materialization, the pipeline is `table → search/searchin → orderby → offset → limit → select`. Without `table`, all tables are kept in
their original order and each is processed independently. Search and sorting can use fields that do not appear in the final projection.

```text
dataset:static:A=Active|I=Inactive?search=active
dataset:x-demo:statuses?select=label,code&orderby=label
dataset:myapp:inventory?table=products&select=id,name,price
dataset:query:demo.statuses?table=items&search=active&searchin=value&orderby=value+asc,key+desc&offset=2&limit=2&select=value
```

Use `URLSearchParams` to encode values that contain spaces, Unicode or reserved characters. The
[DataSet JSON specification](../50-specifications/dataset.md#resource-parameters) defines validation, comparison, and name rules. The
**Advanced / DataSets** explorer shows the generated identifier and lets you apply the same options to static and Query-backed examples.

## Query-backed DataSets

`dataset:query:<id>` resolves the same Query as `query:<id>` and executes it through the [Queries Service](../30-subsystems/95-queries.md).
The result must conform to both the Query's return contract and the DataSet JSON schema. The seven DataSet parameter names are reserved for the
processing semantics above. Other suffix parameters are named Query arguments; they use the Query's inline parameter types, including type
references, for conversion from URL text. Strings, dates, and `any` are passed as decoded text; numbers, integers, booleans, objects, and arrays
are read as JSON. Numeric `offset` and `limit` use the already parsed DataSet counts. The Queries Service still owns argument validation,
default binding, and the invocation lifecycle.

```text
dataset:query:crm.customers?region=north&search=acme&orderby=name&offset=20&limit=20
```

Delegation is determined only by the Query's existing parameter declarations:

1. If the Query declares none of the requested processing parameters, the loader passes only Query-specific arguments and processes the result locally.
2. A Query that declares a requested parameter receives that argument and is responsible for performing the corresponding operation, in pipeline
   order, including checking table and column references. The loader does not repeat delegated operations. The Query receives decoded URL values
   converted by contract type, not a parsed expression tree.
3. `search` and `searchin` are one stage. Delegate it only when the Query declares every supplied member. Otherwise both are local, unless a
   required argument without a default or an active default prevents that; then the load fails.
4. Active delegated stages must come before active local stages. Undeclared options can form a local suffix, such as `select` after delegated
   pagination, provided the Query returns the columns needed by the local operation. A local search or sort before delegated paging is rejected
   rather than applied to an already paged result. The same guard applies to other out-of-order combinations.
5. Omitted arguments are left to ordinary Query defaults. Defaults on standardized parameters count as delegated work for this ordering check;
   blank search text and zero offset are no-ops. Queries that want callers to process locally should omit those parameters or make unused
   parameters optional without active defaults.

A Query contract that opts into delegation is a promise about its implementation. The loader cannot verify that the Query really filtered or
sorted unseen rows correctly. Use Queries for business-specific filters, aggregation, or data retrieval, not as a second generic query language.

## Additional rules and loaders

Modules may contribute more entries under `xshell.resolver.dataset`. A rule can select a built-in loader or a module-provided resource-specific
loader. Module-relative `/...` values in authored module configuration are normalized into that module's versioned asset namespace:

```jsonc
{
    "xshell": {
        "resolver": {
            "dataset": {
                "service:{name}": {
                    "src": "app:/api/datasets/{name}",
                    "loader": "/loaders/dataset-service.js",
                    "cache": true
                }
            }
        }
    }
}
```

The custom loader module must default-export a class with a `load(url, context)` method that returns, or resolves to, the materialized DataSet
object. This extends the existing Resolver → Loader mechanism; it does not create a provider registry or a separate Data Source framework.

## Caching

The built-in `static:`, `url:`, `query:`, and generated module-owned DataSet rules do not cache DataSet results in the Loader. Browser HTTP
caching can still apply to fetched resources, and ordinary Query class caching still applies. A custom rule may set `cache: true`; use the
default `cacheMode: "full"` when the result depends on the resource options. See [Loaders](90-loaders.md#cache-identity).

## V0 boundaries

V0 does not provide:

- general-purpose query expressions, joins, or aggregation;
- streaming, incremental materialization, or a total-count envelope;
- CRUD operations or mutation persistence;
- database-specific operations;
- relations or constraints between tables;
- automatic conversion of arbitrary HTTP response shapes;
- forwarding logical resource parameters to HTTP endpoints;
- cross-origin absolute URLs through the built-in `dataset:url:` rule.

Application code reads the returned JSON object directly, normally beginning with `dataset.tables[0]`. See the
[DataSet JSON specification](../50-specifications/dataset.md) for its structure and validation boundary.
