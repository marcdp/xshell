# Resolvers

A Resolver maps a logical resource such as `icon:x-file` to a concrete resource location and loader metadata. The Loader then obtains the resource.
They are separate responsibilities. Both global and module-qualified locators use this same Resolver → Loader pipeline; qualification does not imply
navigation or a different loading mechanism.

Generated resolver entries use generation-qualified, application-root-relative virtual Paths such as
`/_assets/x/<generation>/icons/x-file.svg`. See [Configuration](20-configuration.md#path-and-url-normalization).

## Resource-addressing conventions

Global resource locators preserve the existing application-wide names and versioned physical Paths:

```text
icon:x-file
layout:x-layout-main
component:x-button
esm:x-utils
page:/_assets/x-demo/<generation>/pages/index.js
```

Module-qualified locators put the owning module id immediately after the resource type:

```text
icon:x:x-file
layout:x:x-layout-main
component:x:x-button
esm:x:x-utils
esm:x-demo:/utils/formatter.js
page:x-demo:/pages/index.js
style:x-demo:/styles/main.css
string:x-demo:/data/info.txt
bytes:x-demo:/images/logo.png
dataset:x-demo:statuses
dataset:x-demo:/datasets/statuses.json
contract:x:x-button
schema:x-demo:customer
schema:x-demo:/schemas/customer.schema.json
```

The forms coexist. A qualified locator can select an existing logical resource name, such as `component:x:x-button`, or a physical path relative to
the identified module root, such as `esm:x-demo:/utils/formatter.js`. In a root-relative form, the `/` after the second colon is literal. Bootstrap
supplies the module's versioned virtual asset Path in the generated rule. The resource type still selects the resource-specific loader.

For each canonical module, `fillXShellResolverRules()` generates the following conventions. `<assets-path>` is that module's normalized versioned virtual
Path, for example `/_assets/x-demo/<generation>`.

| Type | Global form | Module-qualified form | Loader |
| --- | --- | --- | --- |
| `icon` | `icon:<module-id>`; `icon:<module-id>-{name}` | `icon:<module-id>:<module-id>-{name}` | `icon-svg` |
| `layout` | `layout:<module-id>-layout-{name}` | `layout:<module-id>:<module-id>-layout-{name}` | `component-js` |
| `component` | `component:<module-id>`; `component:<module-id>-{name}` | `component:<module-id>:<module-id>-{name}` | `component-js` |
| `page` | `page:<assets-path>/{path}.js`; `.html`; `.md` | `page:<module-id>:/{path}.js`; `.html`; `.md` | `.js` and `.html`: `page-js`; `.md`: `page-md` |
| `esm` | `esm:<module-id>-{name}`; `esm:<assets-path>/{path}.js` | `esm:<module-id>:<module-id>-{name}`; `esm:<module-id>:/{path}.js` | `esm-js` |
| `style` | `style:<assets-path>/{path}.css` | `style:<module-id>:/{path}.css` | `style-css` |
| `string` | `string:<assets-path>/{path}` | `string:<module-id>:/{path}` | `string-any` |
| `object` | `object:<assets-path>/{path}` | `object:<module-id>:/{path}` | `object-json` |
| `bytes` | `bytes:<assets-path>/{path}` | `bytes:<module-id>:/{path}` | `bytes-any` |
| `dataset` | `dataset:<assets-path>/{path}` | `dataset:<module-id>:{name}`; `dataset:<module-id>:/{path}` | `dataset-url` |
| `schema` | exact `schema:<id>` entries from framework and module inventories under `/schemas/` | `schema:<module-id>:{name}`; `schema:<module-id>:/{path}` | `schema-json` |
| `contract` | exact `contract:<id>` entries discovered from `/contracts/*.json` inventory | `contract:<module-id>:{name}` | `object-json` |
| `command` | exact `command:<id>` entries discovered under `/commands/` | `command:<module-id>:{name}` | `command-js` |
| `query` | exact `query:<id>` entries discovered under `/queries/` | `query:<module-id>:{name}` | `query-js` |

The exact Component form loads `/components/<module-id>.js`, for example `component:x-chart`. The suffixed form loads
`/components/<module-id>-{name}.js`, for example `component:x-chart-tooltip`.
The `.html` Page convention resolves to the corresponding `.js` source. Exact global contract ids can include nested inventory paths without the
`.json` suffix. Exact global schema ids keep the path below `/schemas/` and omit the final `.schema.json`. The module-qualified schema name form
expands to `/schemas/{name}.schema.json` inside the module. Its module-root form uses the captured path as supplied, including the extension.
Bootstrap rejects duplicate global schema ids and conflicts with existing exact schema rules.
Global [Query](../30-subsystems/95-queries.md) and [Command](../30-subsystems/90-commands.md) IDs retain nested paths and omit the final `.js`.

An inventory-backed entry comes from a listed file in the owning framework or module descriptor. A convention matches any locator with the
required shape, so `has()` can succeed for a name whose file is missing. Loader reports missing files and validates resources as applicable.
Bootstrap generates rules once per canonical module definition. Inventory entries can also carry optional `file.resource` descriptions so
consumers can display a title, label, description, or icon before loading the resource.

## Conventional rule defaults

Module and application configuration can supply individual properties of a conventional rule. After merging the authored layers, Bootstrap fills
omitted properties from the convention. This application index contribution enables the Loader cache for module-qualified `x-demo` Objects and
inherits the generation-qualified `src`, the `object-json` loader, and the module ownership fields:

```json
{
    "xshell": {
        "resolver": {
            "object": {
                "x-demo:/{path}": { "cache": true }
            }
        }
    }
}
```

Explicit properties such as `cacheMode`, `loader`, and `src` keep their authored values. The effective configuration validator still rejects
invalid values such as `src: null`. Bootstrap supplies omitted `moduleId` and `modulePath` only when the effective source uses the conventional
locator and every explicit ownership field agrees with the convention. An explicitly redirected rule keeps any ownership it declares.

This completion also applies to the qualified contract, schema, Command, and Query conventions. Exact declarations from the owning file inventory
reject duplicate or conflicting authored entries. The selected framework runtime entry retains its own protection.

## Resolver patterns and placeholders

A custom rule may use this nested shape:

```jsonc
{
    "xshell": {
        "resolver": {
            "icon": {
                "x-{name}": { "src": "/icons/x-{name}.svg", "loader": "icon-svg" }
            }
        }
    }
}
```

Resolver patterns consist of literal text and named placeholders. Placeholder names follow `[A-Za-z_][A-Za-z0-9_]*`, and literal text has no
regular-expression semantics.

- `{name}` represents one safe, nonempty resource-name segment. It excludes `/`, `\\`, `?`, `#`, and `%`, and cannot be `.` or `..`.
- `{path}` represents one or more safe, nonempty relative path segments separated by `/`. It cannot begin or end with `/`, contain empty, `.`, or
  `..` segments, or contain `\\`, `?`, `#`, or `%`.

Rejecting `%` also rejects encoded separators and traversal attempts for this resolver version. In a module-root rule such as
`dataset:x-demo:/{path}`, the leading `/` is literal and is not captured: `dataset:x-demo:/datasets/statuses.json` captures
`datasets/statuses.json`. Other placeholder names retain the compatible generic nonempty matching behavior; they do not receive the `{name}` or
`{path}` safety checks. Multiple placeholders must be separated by literal text. Empty, malformed, adjacent, or duplicate placeholders are invalid
rule definitions.

The `statuses` entries below are concrete references to the cookbook's `x-demo/datasets/statuses.json` resource. The remaining entries are
deliberately illustrative pattern-validation examples and are not claims that those files exist.

| Locator | Result |
| --- | --- |
| `dataset:x-demo:statuses` | Valid `{name}`; resolves below the module's `/datasets/` directory. |
| `dataset:x-demo:/datasets/lookups/countries.json` | Valid `/{path}` from the module root. |
| `esm:x-demo:/utils/formatter.js` | Valid `/{path}.js` from the module root. |
| `dataset:x-demo:crm/customers` | Rejected: `{name}` cannot contain `/`. |
| `dataset:x-demo:/crm/../config.json` | Rejected: `{path}` cannot contain `..`. |
| `dataset:x-demo:/crm//customers.json` | Rejected: `{path}` cannot contain an empty segment. |
| `dataset:x-demo:/%2e%2e/config.json` | Rejected: `{path}` cannot contain `%`. |

## Rule precedence

At startup Resolver compiles the nested `config.xshell.resolver` rules and sorts them by full logical pattern. Resolution checks exact matches
in forward order, then checks generic patterns in reverse order. Programmatic `addDefinition()` appends a rule without re-sorting. When multiple
rules match, the first registered exact rule or the last matching generic rule in the current order wins.

## Resolution, suffixes, and caching

`Resolver.has()` and `Resolver.resolve()` remove query and fragment suffixes
before rule matching. The removed suffixes are therefore not substituted into the rule or returned in the resolved `path` or `url`. For example,
`page:x-demo:/pages/index.js?mode=edit#details` resolves the same location as the unsuffixed locator. The resource-specific loader receives the
resolved URL separately from the original locator in `context.resource`, allowing, for example, DataSet loaders to read logical query options.

The Resolver expands every matching placeholder in the authored `src` in a single pass. Captures are inserted literally, including dollar
signs and braces. Captured text is never interpolated again. Unmatched placeholders and authored escapes such as `%7Bname%7D` remain in the
expanded source. Query strings and fragments authored in `src` are carried through to the resolved location.

The authored source selects how Resolver builds `{ definition, url, path }`.

- Application-relative sources return the expanded virtual path as `path`, including its original spelling and any source-authored suffixes.
  The fetchable `url` serializes that location under the application mount and encodes characters such as spaces. Resolver removes leading
  slashes written in the template when building the URL. Slashes introduced by captures stay in the virtual path and cannot reset the URL to
  the origin root or change its origin. URL dot-segment normalization takes place within the virtual root before Resolver applies the mount.
- Scheme-qualified sources return `path: null`. Resolver serializes absolute HTTP(S) and file URLs after interpolation and passes opaque sources such
  as `static:` through as expanded text for the selected loader.

`definition` is read-only metadata captured at registration and reused across resolutions. It includes loader-specific options and ownership
fields. The compiled matcher is private. Programmatic metadata can contain primitive values, plain objects, and arrays. Nested records and
arrays are copied and frozen. Functions, accessors in nested metadata, and objects with mutable internal state are rejected at registration.

This resolution behavior is separate from Loader cache identity. The Loader receives the original logical reference. With the default
`cacheMode: "full"`, its cache key includes that original query and fragment. With `cacheMode: "path"`, it removes only the query and preserves a
fragment in the cache key. Bootstrap uses `path` for generated Page rules; unrelated generated rules retain `full`. Consequently, global and
module-qualified locators that resolve to the same URL can still have separate cache entries because their logical references differ. See
[Loaders](90-loaders.md#cache-identity).

Filesystem references and Store provider URLs are domain-owned exceptions to this global namespace. `filesystems.open(src)` resolves its reserved
`named:<name>` references or matches raw URL schemes against its provider table; `stores.open(url)` matches its scheme against its provider table. Each domain
Service directly imports and validates the selected implementation and constructs and optionally caches it. The global Resolver and Loader have no corresponding
provider category or synthetic provider identities.

Absolute HTTP(S) URLs are a built-in Resolver case and do not require an authored rule. The built-in `http:` and `https:` rules map these resources
to their absolute URL and the `response-http` loader. See [Absolute HTTP(S) resources](90-loaders.md#absolute-https-resources) for the return value,
caching, suffix limitation, and browser security behavior.

## Declarative component and Page dependencies

Values in a Component or Page implementation's `dependencies` object are ordinary logical resource references, such as
`esm:x:/utils/markdown.js`, `icon:x-file`, or `component:x:x-code-editor`. The Resolver determines which resource definition matches a reference
and maps it to its URL and loader metadata. The Loader then obtains that resource and exposes the value under the declaration's key in
`controller({ dependencies })`.

`dependencies` is therefore a declarative way for a definition-based Component or Page to request known resources through the existing Resolver
and Loader infrastructure; it is not a separate resolver rule set or dependency-injection system.

See [Configuration](20-configuration.md), [Loaders](90-loaders.md), and [DataSets](95-datasets.md).

## Working example

When the host application registers the optional `x-demo` module, `page:x-demo:/pages/90-advanced/05-resolver-and-loader.js` provides an interactive
resolver inspector and dynamic loader example. The locator is itself a module-qualified Loader input, not a browser-facing navigation URL.
