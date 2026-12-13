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
root dependency graph and loads the advertised framework script. The framework Bootstrap resolves the admitted Profile's module selection, verifies
and loads the manifests, then applies the host's configuration overrides. The owning `package.publish` metadata selects physical files for the repository catalog. Bootstrap strips it from effective configuration before normalization. The manifest
inventory still describes canonical module resources.

## Authored manifests and indexes

Module specifications are normally authored as `manifest.jsonc`. A representative root definition is:

```jsonc
{
    "modules": {
        "shop": {
            "label": "Shop",
            "version": "1.0.0",
            "copyright": "",
            "icon": "",
            "dependencies": {
                "xshell": "module:xshell:^1.0.0",
                "x": "module:x:latest"
            }
        }
    },
    "xshell": {
        "services": {
            "areas": {
                "options": {
                    "default": "shop",
                    "definitions": {
                        "shop": { "prefix": "shop", "routes": { "/orders/{id}": "/pages/order.js" } }
                    }
                }
            }
        }
    }
}
```

A module manifest may contribute its local module definition and other effective sections such as `xshell`. `RepositoryIndexBuilder` copies the local
definition's `dependencies` into the version entry in the repository index. Browser discovery follows those dependencies; it does not scan
downloaded manifests for `configUrl` references.

Modules contribute service configuration under `xshell.services.<service-name>.options`. Declare named application menus under
`xshell.services.menus.options.definitions`. An Area selects named definitions in its `menus` mapping. Menus with `scope: "global"` are
available throughout the application. Declare routes under `xshell.services.areas.options.definitions.<area-id>.routes`. Bootstrap normalizes
Page target values before merging contributions to the same Area. The literal route keys follow [generic precedence](#merge-and-precedence),
so a later value replaces the same key in place. See [Areas and Menus](../30-subsystems/10-areas.md#menus-and-home).

The selected module manifest is the `manifest.json` URL recorded by its chosen version entry in the repository index. `DevRepositoryMiddleware` can generate that strict
JSON response from either an authored `manifest.json` or `manifest.jsonc` file.

## Framework descriptor metadata

The framework manifest can declare four optional fields under `xshell`. `label` and `description` are display strings, and `icon` is an icon resource
identifier. `tags` is an ordered array of unique lowercase kebab-case identifiers using the same rules as module tags. Older framework descriptors
can omit any of these fields. Development serving and framework packaging preserve the fields alongside the generated inventory.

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
      { "id": "xshell", "url": "https://example.test/demo/_repositories/xshell/index.json", "tags": ["framework"] }
    ],
    "environment": "Development"
  }
}
```

Identity and descriptive fields come from the effective root module. `basePath`, `baseUrl`, `params`, and `environment` come from host inputs.
Bootstrap combines the host's ordered repository URLs with available metadata in [`repositories`](../50-specifications/application.md#effective-configapp).
It also emits the exact explicit references used for this startup, the root's transitive dependency IDs, and whether safe mode is active.
It retains entries for unavailable repositories. The current hosting environment
interface is `xshell:app.environment` → `config.app.environment`; `xshell:xshell.environment` and `config.xshell.environment` are obsolete.

Each ASP.NET application handler requires at least one repository index URL. List local or independently hosted repository indexes in
`AppMiddleware`’s `options.repositories` in the [server configuration](40-hosting.md#server-command). For local mounts, select `DevRepositoryMiddleware` for dynamic repositories
or `StaticFilesMiddleware` for prebuilt files. Both handlers take a physical `directory` resolved relative to the configuration file.

The runtime always emits all fields shown above. The current schema defines them all, although `config.schema.json` does not yet list `id`,
`repositories`, or `environment` in the `app.required` array.

## Effective modules and asset locations

A selected module becomes a complete effective `config.modules.<id>` definition. The bootstrap supplies three different location values:

| Property | Meaning |
| --- | --- |
| `configUrl` | Absolute URL of the selected manifest document. |
| `assets.url` | Repository-derived absolute directory or ZIP URL. |
| `assets.hash` | Repository-derived hexadecimal SHA-256 of the physical ZIP. Omitted in Development. |
| `assets.path` | Application-root-relative generation-qualified virtual asset path. |

For example:

```json
{
  "modules": {
    "x": {
      "label": "X",
      "version": "1.2.3",
      "configUrl": "https://repo.example/x/1.2.3.dev/manifest.json",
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

Development generation names are `<version>.dev`. Other environments use `<version>.<hash>` with the full lowercase hexadecimal SHA-256 digest
from the repository index. The active host sets `xshell.assets.basePath` to `/_assets` explicitly. The framework manifest still authors
`app:/_assets`, but the current host does not use that value to select a different virtual namespace.

Physical inventory entries in served manifests are package-relative. Recursive manifest normalization changes their effective copies to virtual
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

Bootstrap recursively normalizes recognized string forms in each selected manifest:

| Authored form | Resolution |
| --- | --- |
| `app:foo` or `app:/foo` | Below `config.app.baseUrl`; escaping the application root is rejected. |
| `url:./foo` | Against the selected physical manifest URL. |
| `/foo` | From the owning module generation's virtual root. |
| `./foo`, `../foo` | From the declaring logical path inside the generation; escaping the generation root is rejected. |
| `literal:foo` | Remove the first prefix and preserve the remainder verbatim. |
| Absolute scheme | Left unchanged. |
| Other string | Left unchanged. |

`url:` therefore normally creates an absolute physical URL, while `/`, `./`, and `../` create application-relative virtual Paths. Object property
names are not normalized.

The same value rules apply to every service's options. In an authored manifest, set `xshell.services.navigation.options.globalPrefix` to
`"literal:/global"` to supply the application-relative path `/global` before composition. See [manifest URL expressions](../50-specifications/module.md#configuration-url-expressions).

## Merge and precedence

Objects merge recursively. An incoming scalar, a different value type, or explicit `null` replaces the previous value. Omitted properties keep
their values. Arrays append in merge order. An incoming object with a matching non-empty string `id` recursively merges into the first existing
object with that ID, preserving its position. New IDs and unidentified entries append, including duplicate primitive entries. These rules apply
at every depth, including nested arrays in service options. The merged configuration is independent of its input manifests.

The merge order is:

```text
selected XShell framework
    -> dependencies of the selected root module
    -> user-selected modules and their dependencies
    -> selected root module
    -> host configuration overrides
```

Dependency traversal follows declaration and saved selection order, deduplicates shared dependencies, and rejects cycles. The root contributes
the last manifest. After merging, bootstrap restores the selected framework's
`xshell.resolver.esm.xshell` entry and its optional `label`, `description`, `tags`, and `icon` fields. Only the selected framework manifest supplies
these fields during manifest composition. Its display text and tags retain their authored values during URL normalization.

The root module's effective `params` is replaced with the parsed `xshell:app.params` host value. The same object becomes `config.app.params`.

## Host overrides

The host can override values below `config.xshell` without changing an authored manifest. Set typed JSON values in the application handler’s
`options.client` in the [server configuration](40-hosting.md#server-command).
Each path is emitted in generated `index.html` as shown below.

```html
<meta name="xshell:<path>" content="<value>">
```

Paths are dotted and relative to `config.xshell`. For example, `services.temp.options.providers.default.options.url=/uploads` targets the
default Temp provider's URL. The path must not begin with `xshell.`. The host rejects `app.*` override paths because that namespace is
reserved for application and hosting inputs.

Bootstrap applies overrides after manifest normalization and merging and after framework and resolver rules are generated. It applies them before
Service Worker mappings are generated, before the effective configuration is frozen, and before `xshell.init(config)`.

Override content is parsed with `JSON.parse`. JSON objects, arrays, numbers, booleans, `null`, and quoted strings therefore retain their JSON value;
content that is not valid JSON remains a string. To pass a string that resembles a JSON literal, use JSON string encoding: for example, `"true"`
produces the string `true`, while `true` produces a boolean. No schema-specific coercion or URL normalization is performed. The effective
configuration is subsequently validated during `XShell.init()`.

An override of `services.areas.options.definitions.shop.routes` replaces the entire route map. Supply a JSON object with effective Page
targets, such as `{"/orders/{id}":"/_assets/shop/1.0.0.dev/pages/order.js"}`.

Override paths have these current restrictions:

- segments are case-sensitive and cannot be empty or named `__proto__`, `prototype`, or `constructor`;
- every intermediate segment must already be an own property whose value is a non-null, non-array object;
- arrays cannot be traversed by index. Bootstrap can create missing `options` on an existing service registration, and can create
  named Temp provider registrations and their immediate options for host publications;
- the final property is assigned directly and may replace or add a property on the resolved object; and
- overrides do not rerun manifest normalization or resolver-rule generation.

Configured middleware can contribute typed values through [Middleware client configuration](40-hosting.md#middleware-client-configuration).
The host validates middleware and endpoint contributions together, then applies explicit overrides. Each Temp endpoint publishes the implementation
and mount for its named provider. The URL for the provider named `default` is `services.temp.options.providers.default.options.url`.

## Generated framework and resolver configuration

Bootstrap fills the fixed effective `xshell.assets.basePath` and adds resolver rules for selected module generations before applying the host
overrides described above. File inventories also generate exact contract and schema entries.

### Module engine defaults

Authored and published Module manifests may omit `defaults`, either group (`component` or `page`), or either engine in a group. The selected
Module generation owns its entire `defaults` object. Contributions from other Modules, including the application root, cannot change it.
Bootstrap fills omissions in both groups with `renderEngine: "x"` and `stateEngine: "proxy"`, preserving explicit values for validation.
Effective configuration requires all four engine names. This ownership makes render engine selection consistent between compilation and runtime.

For definition-based resources, each engine is selected independently: resource `meta.renderEngine` or `meta.stateEngine` takes precedence
over the corresponding effective Module default. Module engine defaults are distinct from global UI infrastructure under `xshell.ui`.

Bootstrap then generates `xshell.serviceWorker.mappings`. An authored `mappings` value is replaced, not appended. The effective array describes this
application startup; the worker's durable registry can contain additional generations. Each ZIP mapping carries `integrity` from the same verified
manifest that supplies its physical `dst`. Directory mappings omit it. Host overrides preserve the production framework's selected asset URL, path,
and digest.

`config.schema.json` describes the final merged object passed to `xshell.init()`. The framework Bootstrap freezes the configuration and
calls `xshell.init(config)`. The runtime performs schema and cross-reference validation before constructing the remaining subsystems.

See [Bootstrap](10-bootstrap.md), [Modules](30-modules.md), [Service Worker](110-service-worker.md), and [Specifications](../50-specifications/).
