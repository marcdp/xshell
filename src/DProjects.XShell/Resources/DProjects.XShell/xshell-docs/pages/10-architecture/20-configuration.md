# Configuration

Bootstrap produces one normalized effective configuration:

```js
config = {
    app: {},
    modules: {},
    xshell: {}
};
```

The sections have different responsibilities:

- `config.app` is effective application identity, metadata, parameters, repositories, and hosting context;
- `config.modules` contains the selected, merged, and normalized module definitions; and
- `config.xshell` contains the selected framework configuration and XShell subsystems.

The selected root module and browser-local user selections are entry points of dependency resolution. The application includes the root, the
user-selected modules, their dependencies, the framework, and host values. `config.app` contains the application's effective metadata.

The selected framework's [versioned Bootstrap](10-bootstrap.md) composes effective configuration after the stable host selects the
root dependency graph and loads the advertised framework script. The configured repository index locations also supply the deployment-owned
allowlist embedded in application `sw.js`. The Profile and the effective `xshell` contribution have no worker source selection fields.
The framework Bootstrap resolves the admitted Profile's module selection, verifies
and loads the module indexes, then merges the application index's structured `xshell` contribution. The owning `package.publish` metadata selects physical files for the repository catalog. Bootstrap strips it from effective configuration before normalization. The module index
inventory still describes canonical module resources.

## Authored module indexes

Module indexes are normally authored as `index.jsonc`. The selected application root uses the ordinary module contract.

```jsonc
{
    "type": "module",
    "id": "orders",
    "label": "Orders",
    "version": "1.0.0",
    "dependencies": { "xshell": "module:xshell:latest" },
    "xshell": { "services": {} }
}
```

A module index owns its module definition and may contribute shared `xshell` settings. `RepositoryIndexBuilder` copies the root
definition's `dependencies` into the version entry in the repository index. Browser discovery follows those dependencies; it does not scan
downloaded module indexes for `configUrl` references.

Modules contribute service configuration under `xshell.services.<service-name>.options`. Declare named application menus under
`xshell.services.menus.options.definitions`. An Area selects named definitions in its `menus` mapping. Menus with `scope: "global"` are
available throughout the application. Declare routes under `xshell.services.areas.options.definitions.<area-id>.routes`. Bootstrap normalizes
Page target values before merging contributions to the same Area. The literal route keys follow [generic precedence](#merge-and-precedence),
so a later value replaces the same key in place. See [Areas and Menus](../30-subsystems/10-areas.md#menus-and-home).

The selected module index is the `index.json` URL recorded by its chosen version entry in the repository index. `DevRepositoryMiddleware` can generate that strict
JSON response from either an authored `index.json` or `index.jsonc` file.

## Framework descriptor metadata

The [framework index](../50-specifications/module.md#framework-index) declares its base configuration and metadata directly at the root.
`label` and `description` are display strings, `icon` is an icon resource identifier, and `tags` is an ordered array of unique lowercase kebab-case
identifiers. These fields are optional. Development and Pack preserve them alongside the generated inventory, and Bootstrap projects them into
effective `config.xshell`. The framework index rejects an inner `xshell` property.

## Effective application metadata

Bootstrap generates, rather than authors, `config.app`:

```json
{
  "app": {
    "id": "shop",
    "label": "Shop",
    "version": "1.0.0",
    "copyright": "",
    "icon": "",
    "basePath": "/demo",
    "baseUrl": "https://example.test/demo/",
    "params": { "tenant": "acme" },
    "repositories": [
      { "id": "xshell", "url": "https://example.test/demo/_repositories/xshell-dev/index.json", "tags": ["framework"] }
    ],
    "environment": "Development"
  }
}
```

Identity and descriptive fields come from the effective root module. `basePath`, `baseUrl`, `params`, and `environment` come from host inputs.
Bootstrap combines the host's ordered repository URLs with available metadata in [`repositories`](../50-specifications/application.md#effective-configapp).
It also emits the exact explicit references used for this startup, the root's transitive dependency IDs, and whether safe mode is active.
It retains entries for unavailable repositories. The current hosting environment
interface is the application index's `environment` → `config.app.environment`.

Each ASP.NET application handler requires at least one repository index URL. List local or independently hosted repository indexes in
`AppMiddleware`’s `options.repositories` in the [server configuration](40-hosting.md#server-command). For local mounts, select `DevRepositoryMiddleware` for dynamic repositories
or `StaticFilesMiddleware` for prebuilt files. Both handlers take a physical `directory` resolved relative to the configuration file.

The runtime always emits all fields shown above. The current schema defines them all, although `config.schema.json` does not yet list `id`,
`repositories`, or `environment` in the `app.required` array.

## Effective modules and asset locations

A selected module becomes a complete effective `config.modules.<id>` definition. The bootstrap supplies three different location values:

| Property | Meaning |
| --- | --- |
| `configUrl` | Absolute URL of the selected module index document. |
| `assets.url` | Repository-derived absolute directory or ZIP URL. |
| `assets.hash` | Repository-derived hexadecimal SHA-256 of the physical ZIP. Omitted for directory assets. |
| `assets.size` | Repository-derived size of the physical ZIP in bytes. Omitted for directory assets. |
| `assets.path` | Application-root-relative generation-qualified virtual asset path. |

For example:

```json
{
  "modules": {
    "x": {
      "label": "X",
      "version": "1.2.3",
      "configUrl": "https://repo.example/x/1.2.3.dev/index.json",
      "assets": {
        "url": "https://repo.example/x/1.2.3.dev/",
        "path": "/_assets/x/1.2.3.dev"
      },
      "files": [
        { "path": "/_assets/x/1.2.3.dev/components/x-button.js", "size": 1234, "hash": "..." }
      ]
    }
  }
}
```

The selected repository generation determines the virtual asset path in every application environment. Development directories use
`<version>.dev` and Production packages use `<version>.<hash>` with the full lowercase hexadecimal canonical generation digest.
The active host sets `xshell.assets.basePath` to `/_assets` explicitly. The module index still authors
`app:/_assets`, but the current host does not use that value to select a different virtual namespace.

Physical inventory entries in served module indexes are package-relative. Recursive module index normalization changes their effective copies to virtual
generation paths while preserving `size` and `hash`.

## Path and URL normalization

In effective configuration, a **Path** is application-root-relative, begins with `/`, and has no scheme or origin. A **URL** is fully qualified and
can be passed to browser URL, fetch, or import APIs. For example:

```text
app.basePath = "/demo"
app.baseUrl  = "https://example.test/demo/"
assets.path  = "/_assets/x/1.2.3.dev"
assets.url   = "https://repo.example/x/1.2.3.dev/"
```

Bootstrap recursively normalizes recognized string forms in each selected module index:

| Authored form | Resolution |
| --- | --- |
| `app:foo` or `app:/foo` | Below `config.app.baseUrl`; escaping the application root is rejected. |
| `url:./foo` | Against the selected physical module index URL. |
| `/foo` | From the owning module generation's virtual root. |
| `./foo`, `../foo` | From the declaring logical path inside the generation; escaping the generation root is rejected. |
| `literal:foo` | Remove the first prefix and preserve the remainder verbatim. |
| Absolute scheme | Left unchanged. |
| Other string | Left unchanged. |

`url:` therefore normally creates an absolute physical URL, while `/`, `./`, and `../` create application-relative virtual Paths. Object property
names are not normalized.

The same value rules apply to every service's options. In an authored module index, set `xshell.services.navigation.options.globalPrefix` to
`"literal:/global"` to supply the application-relative path `/global` before composition. See [module index URL expressions](../50-specifications/module.md#configuration-url-expressions).

## Merge and precedence

Objects merge recursively. An incoming scalar, a different value type, or explicit `null` replaces the previous value. Omitted properties keep
their values. Arrays append in merge order. An incoming object with a matching non-empty string `id` recursively merges into the first existing
object with that ID, preserving its position. New IDs and unidentified entries append, including duplicate primitive entries. These rules apply
at every depth, including nested arrays in service options. The merged configuration is independent of its input indexes.

The merge order is:

```text
selected XShell framework
    -> dependencies of the selected root module
    -> user-selected modules and their dependencies
    -> selected root module
    -> application index xshell contribution
```

Dependency traversal follows declaration and saved selection order, deduplicates shared dependencies, and rejects cycles. The root contributes
the last manifest. After merging, bootstrap restores the selected framework's
`xshell.resolver.esm.xshell` entry and its optional `label`, `description`, `tags`, and `icon` fields. Only the selected module index supplies
these fields during module index composition. Its display text and tags retain their authored values during URL normalization.

The application index's string-valued `params` object replaces the root module's effective `params`. The same object becomes `config.app.params`.

## Application contributions

The application index and ordinary module indexes use the same `xshell` contribution vocabulary. Set structured XShell settings in the application handler's
`options.xshell` for [server hosting](40-hosting.md#server-command) or in the static application index's `xshell` object.

```json
{
  "services": {
    "logger": {
      "options": {
        "provider": "indexeddb",
        "providers": { "indexeddb": { "options": { "maxEntries": 50000 } } }
      }
    }
  }
}
```

Bootstrap merges the application contribution after the module contributions. Existing branches keep their unspecified members, a route map
gains new routes without losing earlier ones, and an item with a matching ID can change selected properties at its existing menu position.
Use effective resource addresses in application settings. Module-relative URL normalization applies to module indexes, and the application index's
strings are preserved as supplied. Native JSON values retain their types throughout composition, including strings such as `"true"` and explicit nulls.

Application settings reserve the selected framework's identity, version, inventory, generation and repository metadata, asset addressing,
`resolver.esm.xshell`, and Service Worker mappings. Existing Identity Provider registrations can receive options while their owners retain the
registration. Keys are literal and case-sensitive. Prototype-sensitive keys are rejected at every depth. `XShell.init()` validates the effective configuration.

[Handler configuration contributions](40-hosting.md#handler-configuration-contributions) are combined by the server before it applies authored
application settings. Independent handlers can add compatible members to the same object and share equal values, including arrays. Different
values at the same location cause a configuration error. Authored application settings use the recursive object and array merge described above.

## Generated framework and resolver configuration

After authored composition, Bootstrap fills the fixed `xshell.assets.basePath` and generates resolver rules for selected module generations.
File inventories supply exact contract, schema, Command, and Query entries with collision checks. [Conventional resolver rules](80-resolvers.md#conventional-rule-defaults)
fill omitted properties while preserving explicit values and the selected framework runtime entry.

### Module engine defaults

Authored and published Module module indexes may omit `defaults`, either group (`component` or `page`), or either engine in a group. The selected
Module generation owns its entire `defaults` object. Contributions from other Modules, including the application root, cannot change it.
Bootstrap fills omissions in both groups with `renderEngine: "x"` and `stateEngine: "proxy"`, preserving explicit values for validation.
Effective configuration requires all four engine names. This ownership makes render engine selection consistent between compilation and runtime.

For definition-based resources, each engine is selected independently: resource `meta.renderEngine` or `meta.stateEngine` takes precedence
over the corresponding effective Module default. Module engine defaults are distinct from global UI infrastructure under `xshell.ui`.

Bootstrap then generates `xshell.serviceWorker.mappings`. An authored `mappings` value is replaced, not appended. The effective array describes this
application startup. The worker's durable registry can contain additional generations. Each ZIP mapping carries the hexadecimal `hash` of the
physical ZIP from the repository inventory. Directory mappings omit it.

`config.schema.json` describes the final merged object passed to `xshell.init()`. The framework Bootstrap freezes the configuration and
calls `xshell.init(config)`. The runtime performs schema and cross-reference validation before constructing the remaining subsystems.

See [Bootstrap](10-bootstrap.md), [Modules](30-modules.md), [Service Worker](110-service-worker.md), and [Specifications](../50-specifications/).
