# Module Configuration Specification

Every module, including XShell, owns an index with the case-sensitive root discriminator `type: "module"`. Author it as strict `index.json` or JSONC `index.jsonc`. Development and Production
both serve the selected generation's strict `index.json`. The repository catalog locates and verifies that file.

## Module identity

The root `id` is case-sensitive and matches `^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$`. The reserved `xshell` ID identifies the framework and uses
the `xshell/` source directory. Development requires the ID to match the immediate module directory. Pack may build an ordinary module from
a source directory with a different name.

## Authored local definition

```jsonc
{
    "type": "module",
    "id": "orders",
    "label": "Orders",
    "version": "1.2.3",
    "copyright": "",
    "icon": "",
    "tags": ["business", "order-management"],
    "requires": ["toast"],
    "dependencies": {
        "xshell": "module:xshell:^1.0.0",
        "x": "module:x:latest"
    }
}
```

The ordinary module's root holds its metadata, parameters, defaults, dependencies and packaging instructions. The optional `xshell` object
contributes shared framework settings. Put `resolver`, `services`, and `ui` inside that object. Shared settings cannot declare
framework-owned metadata. Both ordinary and framework indexes reject top-level `modules` and `app`. Bootstrap assigns each ordinary
definition to `config.modules[id]` and generates `config.app` separately.

The `defaults` object, its `component` and `page` groups, and the engine names within each group are optional in authored and published manifests.
For example, `"defaults": { "component": { "renderEngine": "none" } }` overrides only the Component render engine.

The selected Module generation owns its entire `modules.<id>.defaults` object. Other Modules, including the application root, cannot contribute
values to it. Bootstrap assigns the owning value and fills each omitted `renderEngine` with `x` and each omitted
`stateEngine` with `proxy`. Effective configuration requires both engines for each group and validates explicit values.

For each engine, a definition-based resource's `meta.renderEngine` or `meta.stateEngine` overrides the corresponding Module value, which in turn
takes precedence over the framework convention. Development and Pack compile with the same render engine precedence, so a consuming application
cannot change the engine a resource was compiled for.

`ModuleIndex` reads the owning definition and validates its version. The index builder copies `dependencies` into the generated repository index.
The browser resolves those index dependencies recursively. A dependency key is the expected module id and its value is a
`module:<id>:<requirement>` reference.

Every downloaded module index must match the selected repository generation's dependency IDs, complete references, and declaration order.
Omitting `dependencies` and declaring `{}` are equivalent when the catalog declares no dependencies. If Development sources change between
catalog discovery and module-index loading, reload to pick up a consistent catalog and index. Inconsistent published packages need republication.

Pack, Development catalog generation, Production catalog processing, and browser Bootstrap accept exact stable versions, `latest`, and
fully specified caret or tilde requirements such as `^1.2.3` or `~1.2.3`. Numeric components use ASCII decimal digits with no leading zeros,
except for `0`. The entire reference must match, without whitespace. Producers reject unsupported expressions before publishing a catalog.

A module's own published version can include semantic version prerelease and build metadata. Browser resolution selects only stable
`major.minor.patch` semantic versions. The last generation for the matching version supplies its dependency map.

Pack identifies module sources by the declared document type and the owning directory context. Bootstrap generates `configUrl` from the selected repository generation.

## Framework index

An index with `id: "xshell"` owns the base framework settings. The `resolver`, `services`, and `ui` settings appear directly at the root
beside the common descriptor metadata and publication declaration. The framework index rejects an inner
`xshell` property. The stable host requires the selected framework generation's repository dependency list to be empty at startup.

```jsonc
{
    "type": "module",
    "id": "xshell",
    "label": "XShell",
    "version": "0.9.0",
    "package": { "publish": ["/bootstrap/index.js", "/bootstrap/sw.js"] },
    "resolver": { "esm": { "xshell": { "src": "/xshell.js", "loader": "esm-js", "cache": true } } },
    "services": {},
    "ui": {}
}
```

Bootstrap generates the effective virtual namespace `/_assets` and reserves `assets` and `serviceWorker` in authored indexes and contributions.
Repository inventories own physical ZIP and directory addressing. Development, the canonical ZIP, and the published
Production index use the same flattened configuration shape. Bootstrap normalizes it using the framework generation and omits descriptor-only
fields such as `type`, `id`, and `package` from effective `config.xshell`.

## Package publication

The repository catalog advertises these files alongside the automatic `/index.json` and Production `/module.zip` entries. Its physical `files[]` inventory reuses the canonical resource sizes and hexadecimal hashes in Production. Development records
null sizes and hashes in the repository catalog. The module index inventory retains its required size and hash values. Use decoded path names with exact case. The path validator rejects
percent-encoded octets. See [Repository index schemas](index.md#repository-index-schemas).

Ordinary modules and the framework declare the same optional root-level `package.publish` contract.

```jsonc
{
    "type": "module",
    "id": "orders",
    "version": "1.2.3",
    "package": { "publish": ["/initialize.js", "/images/logo.svg"] }
}
```

```jsonc
{
    "type": "module",
    "id": "xshell",
    "version": "0.9.0",
    "package": { "publish": ["/bootstrap/index.js", "/bootstrap/sw.js"] }
}
```

The framework's published Bootstrap comes from its own canonical ZIP. The separate host startup directory supplies the stable host files.

`package` accepts the optional `publish` array and `bootstraps` dictionary. In `publish` use unique, explicit, case-exact file paths with a leading `/` and forward-slash separators.
Pack rejects directories, wildcard and glob syntax, filesystem drive prefixes, URL schemes, queries, fragments, backslashes, empty or dot
segments, filesystem aliases, and collisions including names or directory prefixes that differ only by case. The root reserves `/index.json` for the automatic module index and `/module.zip` for the automatic Production archive. The authored name
`/index.jsonc` and the obsolete names `/manifest.json` and `/manifest.jsonc` are also reserved. `package.publish` cannot declare any of these names
or use them as a root directory prefix, regardless of case. Nested paths such as `/data/index.json` and `/data/manifest.jsonc` are ordinary resources. A file must exist after compilation, so an HTML single-file component or Page is identified by its generated
`.js` path. See the [production package layout](../10-architecture/50-packaging.md#implemented-reusable-package-mechanisms).

Pack retains the declaration in both module indexes and publishes the selected canonical bytes beside the ZIP. Development preserves the declaration
and serves resources as usual. Bootstrap omits descriptor packaging metadata before URL normalization and composition.

### Named Bootstrap configurations

Declare `package.bootstraps` on an ordinary module with a browser-selectable stable `major.minor.patch` version. Each key uses the lowercase module
identifier grammar, for example `default` or `enterprise-eu`. Each value is an independent configuration object.

```jsonc
"package": {
    "publish": ["/images/logo.svg"],
    "bootstraps": {
        "default": { "repositories": ["/repository/index.json"] },
        "enterprise": {
            "basePath": "/apps/shop",
            "description": "Enterprise Shop",
            "repositories": ["../../repository/index.json"],
            "params": { "mode": "enterprise" },
            "xshell": {},
            "manifest": {
                "name": "Enterprise Shop",
                "short_name": "Shop",
                "display": "standalone",
                "icons": [{ "src": "images/logo.svg", "type": "image/svg+xml" }]
            }
        }
    }
}
```

| Property | Behavior |
|---|---|
| `repositories` | Required nonempty, ordered list of [repository index references](application.md#repository-index-references) whose resolved path ends in `/index.json`. |
| `environment` | Defaults to `Production`. |
| `basePath` | Defaults to the origin root. Use `/` or an empty string for root and a rooted URL path such as `/apps/shop` for a nested mount. A nested mount has no trailing slash. |
| `description` | Defaults to the owning module description. |
| `params` | String-valued application parameters. Defaults to an empty object. |
| `xshell` | Structured browser-facing contribution. Defaults to an empty object. |
| `contentSecurityPolicy` | Defaults to the application middleware policy. A supplied value replaces it. |
| `manifest` | Optional native Web App Manifest object. `id`, `start_url` and `scope` default to the mount with a trailing slash. `name` defaults to the description or module ID. |

Pack supplies `root` as `module:<id>:<exact-version>`. The browser still resolves the physical generation from the configured repository catalogs.
Only the properties above may be authored. Repository references resolve against the application mount and retain their authored order.
Unsafe property names are rejected throughout each entry. Entries are independent and the owning module remains a reusable dependency.

Local manifest icons must be existing module resources. Use application-relative paths or origin-relative paths inside the configured mount.
Pack copies their bytes at the corresponding paths in the application archive. Remote HTTP(S) icons retain their URLs.
Pack rejects missing local icons, escaped paths, and collisions with generated application files.

Pack reserves the module-root namespace `/bootstrap.<name>.zip` for these archives, including case aliases and directory prefixes.
Publish other files using `package.publish`. See [the hosting workflow](../10-architecture/40-hosting.md#static-production-hosting).

## Normalized effective module

Bootstrap verifies production module index bytes with native Fetch using the selected repository file hash converted to SRI. For `dev` generations it fetches
the mutable module index without that option. It validates the parsed module index before assigning and enriching the selected definition:

```json
{
  "label": "Orders",
  "version": "1.2.3",
  "copyright": "",
  "icon": "",
  "configUrl": "https://repo.example/orders/1.2.3.dev/index.json",
  "repositoryId": "orders-repository",
  "assets": {
    "path": "/_assets/orders/1.2.3.dev"
  },
  "dependencies": {
    "xshell": "module:xshell:^1.0.0",
    "x": "module:x:latest"
  },
  "files": [],
  "defaults": {
    "page": { "renderEngine": "x", "stateEngine": "proxy" },
    "component": { "renderEngine": "x", "stateEngine": "proxy" }
  }
}
```

The effective schema requires `label`, `version`, `copyright`, `icon`, `configUrl`, `assets`, `defaults`, and `files`. It permits `tags`, `params`,
`requires`, `hash`, `builtAt`, `dependencies`, and `repositoryId`. Both `defaults.component` and `defaults.page` require non-empty `renderEngine` and
`stateEngine` strings.

| Property | Meaning |
| --- | --- |
| `configUrl` | Absolute URL of the selected module index document. |
| `repositoryId` | ID of the configured repository that supplied the selected version, generated by bootstrap. |
| `assets.path` | Generated virtual generation root under `/_assets`. |
| `tags` | Optional authored lowercase kebab-case module classifications, retained at `config.modules[id].tags`. |
| `files` | Effective virtual resource inventory, with required `path`, `size`, and `hash`, plus optional generated `resource` metadata. |
| `dependencies` | Authored dependency declarations retained as module metadata; index copies drive discovery. |

Virtual paths for Development directories use `<version>.dev`. Virtual paths for Production packages use `<version>.<hash>`, with the complete
64-character lowercase hexadecimal SHA-256 generation hash shared by the repository index and the published module index. Both forms follow
the selected generation regardless of the application environment.
Bootstrap also exposes the selected framework's repository ID at `config.xshell.repositoryId`.

## User installation

The Modules Preferences Page lets the user select ordinary modules from configured repositories. Each explicit selection is an exact stable
`module:<id>:<major>.<minor>.<patch>` reference. Selections belong to the browser's storage for the current origin, application base path and root
ID. They supply additional entry points for the same repository resolution and module index composition as authored dependencies. Resolution
selects one generation per module ID and rejects a different version, module index URL, generation hash, or expected digest for an already selected ID.

Preferences shows the selected repository and, for Production, the generation hash and expected hexadecimal module index hash in its confirmation.
Before staging an installation, it requires the confirmed module, version, repository, module index URL, generation hash and expected module index
hash to match the current selection. A changed selection requires fresh confirmation. The saved selection contains exact references,
which subsequent bootstraps resolve through the configured repositories.

Bootstrap generates `config.app.installedModules` from explicit selections used in the composition. Authored module definitions continue to
declare their own dependency requirements in `dependencies`. Resolved definitions live in `config.modules`, and the Modules Service constructs
runtime instances from those definitions during startup. Preferences displays required and explicit statuses independently. Removing a redundant
explicit reference keeps the required generation in the application. In safe mode a saved version can differ from the active required
version and the explicit reference can be removed to recover normal startup. Selected modules execute as trusted application code.
Module Details labels the dependency source for each view. Active modules show effective definition dependencies. Catalog and saved-version
lookups show repository index dependencies, which bootstrap uses for dependency discovery.

### Repository inspection

Open a repository row in Modules Preferences to see its current availability, metadata, and advertised modules, including the framework and
already active modules. The zero-based configured position identifies the repository because IDs can repeat; the Page displays precedence
starting at one. Metadata retained from bootstrap is visible while loading or if the index cannot be read. A loaded catalog shows current
metadata without changing effective configuration.

The published list uses only the repository index and shows the latest stable version advertised for each module. The Module index column links to
that version's `index.json` when the index supplies a valid URL. A dash marks an unavailable version or module index link.
The list marks a module Active when its ID is loaded in the current application. Opening a published module inspects its descriptor in that
repository, even if another generation of the same ID is active. Inspection verifies production module indexes with that repository's selected version
digest and reports retrieval failures for that choice. Inspection leaves installation selection and repository precedence intact.

See [application metadata](application.md#effective-configapp), [Modules Service selection API](../10-architecture/100-services.md#module-selections),
and [ADR-0008](../60-adr/0008-user-installed-modules.md).

## Configuration URL expressions

Bootstrap recursively normalizes configuration values in each selected module index before composition. The prefix of a string determines its
interpretation independently of the service or provider receiving the value.

| Authored form | Interpretation |
| --- | --- |
| `/path` | Resolve from the declaring module's virtual generation root. |
| `./path`, `../path` | Resolve from the declaring logical resource or its parent directory, within that generation. |
| `app:/path` | Resolve below the application base URL. |
| `url:./path` | Resolve against the selected physical module index URL. |
| `literal:value` | Strip the first prefix and keep the remainder verbatim. |
| Absolute URLs and other strings | Keep the authored value. |

Use `literal:` when an authored option looks like a resource URL but represents text, such as `literal:/global` for a navigation prefix.
`literal:` alone yields an empty string, and `literal:literal:/example` yields `literal:/example`. Whitespace, braces, and percent escapes
in the remainder survive verbatim. Service implementations receive the resulting values.

The convention applies to authored values that go through URL normalization, including nested object and array values. Property names,
framework display text and tags, module engine defaults, and generated `files[].resource` metadata retain their values directly.
Generated inventory paths still resolve into the generation's virtual namespace. Application contributions, runtime values, and module source code use
their own rules. Authored and published module indexes reserve asset addressing and Service Worker mappings for Bootstrap.

## Inventories and conventional resources

`DevRepositoryMiddleware` generates package-relative `files` entries in the served descriptor; bootstrap converts their effective copies to virtual
generation paths. Authors should not maintain `files` manually.

Every file remains authoritative physical inventory data. Recognized resources additionally receive a small generated projection:

```json
{
  "path": "/pages/orders.js",
  "size": 4230,
  "hash": "...",
  "resource": {
    "type": "page",
    "title": "Orders",
    "description": "Review current orders.",
    "icon": "x-orders",
    "tags": ["navigation", "order-management"]
  }
}
```

Command and Component entries use the same file shape with their own small projections:

```json
{
  "path": "/commands/orders.refresh.js",
  "size": 1240,
  "hash": "...",
  "resource": { "type": "command", "label": "Refresh orders", "description": "Reload current orders." }
}
```

```json
{
  "path": "/components/orders-grid.js",
  "size": 2150,
  "hash": "...",
  "resource": { "type": "component", "label": "Orders grid", "description": "Displays orders in a grid." }
}
```

Supported types are `page`, `component`, `command`, `query`, `contract`, and `schema`. Page metadata contains `title`, `description`, and `icon`.
Component, Command, Query, and contract metadata uses `label`, `description`, and `icon`. Schema metadata uses `id`, `title`, and `description`.
JavaScript Pages, Components, Commands, and Queries plus standalone JSON contracts may also contain `tags` in authored declaration order. All
descriptive fields are optional. Component metadata prefers `meta.title`, `meta.description`, and `meta.icon`, falling back individually to the corresponding
`contract.label`, `contract.description`, and `contract.icon`. The inventory never embeds full contracts, schemas, templates, or datasets.

Module tags and resource tags are independent. Module tags are authored directly on the module definition and are never inherited by contained
resources. Resource tags are authored on the public resource contract, never inferred from filenames or directories, and generated automatically
as `file.resource.tags`. Both use unique lowercase kebab-case identifiers, allow an empty array, preserve order, and have no automatic runtime
behavior.

A JavaScript file under `/commands/` is a valid generated Command resource only when it default-exports a static definition object whose static
`contract` object contains a static `execute` object. Packaging reads this shape without executing JavaScript and reports the source path when the
required structure, optional descriptive strings, or `contract.tags` are dynamic or malformed. Static tag extraction accepts quoted strings,
comments, multiline arrays, escaped literals, empty arrays, and trailing commas without executing JavaScript.

A `/queries/*.js` file follows the same static metadata rules. Its definition contains `contract.query` and `contract.query.returns` objects.
The same rule applies in subdirectories. See [Queries](../30-subsystems/95-queries.md#discover-queries) for discovery and identifier conventions.

`module.files` remains the authoritative enumeration of packaged resources. `file.resource` permits discovery and presentation without loading an
implementation, but it is not a resource catalog or registry. Resolver and Loader continue to resolve and load the underlying file.
The Modules service's frozen inspection registry copies this optional metadata onto its file snapshots; this projection does not alter resolution
or loading behavior.

The optional module-wide `/styles/index.css`, `/styles/shared.css`, and `/module.js` controller are loaded only when their normalized paths occur in
the inventory. Authors do not declare either stylesheet in the manifest. Both stylesheets use the normal Resolver → Loader path, including CSS
`@import` expansion and resource-URL rewriting:

- `styles/index.css` is adopted only by the document. It owns browser normalization, document-specific selectors, custom properties and design
  tokens, themes, and application layout rules.
- `styles/shared.css` is adopted by the document, every XShell-managed Component Shadow Root, and the native `x-page` Shadow Root. It supplies
  shared visual defaults such as typography and element presentation, but no browser reset. XShell does not inject it into arbitrary third-party
  Web Components.

Each file is optional and discovered independently, so a module may provide either, both, or neither. Previously adopted document sheets remain
first, followed by all `shared.css` sheets in effective module order and then all `index.css` sheets in that order. Managed Shadow Roots adopt the
same shared sheet objects before Component or native `x-page` local sheets. Later document-specific and Component-specific rules therefore
participate in the normal cascade without refetching or reparsing shared CSS. CSS custom properties set on the document continue to inherit through
Component hosts, while document CSS rules and the document reset do not cross a shadow boundary. Components own any normalization required by
their internal implementation. Styling exposed shadow content still follows platform rules: use a component's supported `::part`, `::slotted`,
or custom-property API, and note that `::slotted` reaches only directly assigned nodes.

The controller must default-export a class. Its constructor receives `moduleAssetsPath`, `moduleConfig`, its Module-controller Services scope as
`services`, and ordinary named dependencies resolved through that scope. Each controller gets one independent direct child of the application
root: singletons remain application-wide, scoped services have one instance per Module controller, and transients are created per resolution.
Optional `start()` and `stop()` methods run while the scope is active; Modules disposes the scope after `stop()` completes. Modules without a
controller create no scope, and Module scopes remain independent of Page, Component, and Command scopes.

## Required services

`requires` is an optional array of unique nonempty service names:

```jsonc
"requires": ["toast"]
```

After Services finalizes its registry and before any module controller starts, Modules checks that every name exists. The check does not instantiate
a lazy service. `requires` is distinct from repository module `dependencies`, Component/Page resource `dependencies`, and controller service access.

## Menus and routes

Module module indexes can contribute named application menus through `xshell.services.menus.options.definitions`. Areas explicitly select these
definitions for their menu slots. See [Menus and home](../30-subsystems/10-areas.md#menus-and-home) for the options and lookup APIs.

Module module indexes can also extend `xshell.services.areas.options.definitions.<area-id>.routes`. Route keys are Area-relative application patterns.
Bootstrap normalizes their Page targets against the declaring module index before merging. Distinct patterns retain order, and a later value
for the same pattern replaces the earlier value in place. See [Area routes](../30-subsystems/10-areas.md#routes).

## Public contracts

Modules do not define public contracts. `module.schema.json` rejects a `contract` property on an effective module definition. A module may provide
multiple Services, each with its own contract describing public properties, methods, and published Bus events. Components and Pages retain their
own public contracts. Module controller `start()` and `stop()` methods remain internal lifecycle hooks.

## Runtime instance

Modules creates one runtime instance for every effective `config.modules` id. It exposes effective params, document `styles`, and the
optional controller. The Modules service exposes the frozen ordered `shadowStyleSheets` collection separately; that API name is retained while
the conventional resource is `styles/shared.css`. Controllers start in dependency order and stop in reverse order. Controller scopes remain
private to the Modules service and are not exposed on this runtime object, which is separate from both the authored and resolved definition.

See [Root Module and Application Metadata](application.md), [Modules](../10-architecture/30-modules.md),
[Configuration](../10-architecture/20-configuration.md), and [Packaging](../10-architecture/50-packaging.md).
