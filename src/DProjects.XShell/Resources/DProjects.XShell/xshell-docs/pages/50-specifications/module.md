# Module Configuration Specification

A normal module is authored in `manifest.json` or, preferably, `manifest.jsonc`, with its local definition under `modules.<id>`. The active browser
selects that document through repository metadata rather than discovering it through another manifest.

## Module identity

A module id is a case-sensitive canonical identifier matching:

```regex
^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$
```

It begins with a lowercase ASCII letter and otherwise uses lowercase letters, decimal digits, and nonrepeating, nonterminal hyphens. `xshell` is
reserved for the framework. Development index generation also requires a normal module id to equal its immediate directory name.

Do not duplicate identity in `name`, `id`, or `moduleId`; the `modules` property key is authoritative.

## Authored local definition

```jsonc
{
    "modules": {
        "orders": {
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
    }
}
```

The `defaults` object, its `component` and `page` groups, and the engine names within each group are optional in authored and published manifests.
For example, `"defaults": { "component": { "renderEngine": "none" } }` overrides only the Component render engine.

The selected Module generation owns its entire `modules.<id>.defaults` object. Other Modules, including the application root, cannot contribute
values to it. After composition, bootstrap restores the owning value and fills each omitted `renderEngine` with `x` and each omitted
`stateEngine` with `proxy`. Effective configuration requires both engines for each group and validates explicit values.

For each engine, a definition-based resource's `meta.renderEngine` or `meta.stateEngine` overrides the corresponding Module value, which in turn
takes precedence over the framework convention. Development and Pack compile with the same render engine precedence, so a consuming application
cannot change the engine a resource was compiled for.

`ModuleManifest` identifies the local definition and validates its version. The index builder copies `dependencies` into the generated repository index.
The browser resolves those index dependencies recursively. A dependency key is the expected module id and its value is a
`module:<id>:<requirement>` reference.

The browser supports exact stable versions, `latest`, and fully specified caret or tilde requirements. The C# builder accepts a wider semantic
version grammar for manifest versions, including prerelease and build metadata, but the browser selector only selects plain stable
`major.minor.patch` version keys.

Pack preserves authored `modules.<id>.configUrl` values on configuration contributions. Pack discovers sources by manifest location. The browser
discovers dependencies from version entries in repository indexes.

## Package publication

The repository catalog advertises these files alongside the automatic `/manifest.json` and Production `/module.zip` entries. Its physical `files[]` inventory reuses the canonical resource sizes and hexadecimal hashes in Production. Development records
null sizes and hashes in the repository catalog. The manifest inventory retains its required size and hash values. Use decoded path names with exact case. The path validator rejects
percent-encoded octets. See [Repository index schemas](index.md#repository-index-schemas).

The owning local module definition and the XShell framework definition use the same optional `package.publish` contract.
Module references, framework contributions from ordinary modules, and top-level manifest fields cannot declare package settings.

```jsonc
{
    "modules": {
        "orders": {
            "version": "1.2.3",
            "package": { "publish": ["/initialize.js", "/images/logo.svg"] }
        }
    }
}
```

```jsonc
{
    "xshell": {
        "version": "0.9.0",
        "package": { "publish": ["/bootstrap.js", "/sw.js"] }
    }
}
```

In the framework example, both files must exist in the framework's own canonical package. Host startup files in the separate `bootstrap`
directory are outside that package.

`package` accepts only the optional `publish` array. Use unique, explicit, case-exact file paths with a leading `/` and forward-slash separators.
Pack rejects directories, wildcard and glob syntax, filesystem drive prefixes, URL schemes, queries, fragments, backslashes, empty or dot
segments, filesystem aliases, and collisions including names or directory prefixes that differ only by case. Root-level `manifest.json` and
`module.zip` are reserved. A file must exist after compilation, so an HTML single-file component or Page is identified by its generated
`.js` path. See the [production package layout](../10-architecture/50-packaging.md#implemented-reusable-package-mechanisms).

Pack retains the declaration in both manifests and publishes the selected canonical bytes beside the ZIP. Development preserves the declaration
and serves resources as usual. Bootstrap omits descriptor packaging metadata before URL normalization and composition.

## Normalized effective module

Bootstrap verifies production manifest bytes with native Fetch using the selected repository entry's `integrity`. For `dev` generations it fetches
the mutable manifest without that option. It validates the parsed manifest before merging it and enriching the selected definition:

```json
{
  "label": "Orders",
  "version": "1.2.3",
  "copyright": "",
  "icon": "",
  "configUrl": "https://repo.example/orders/1.2.3.dev/manifest.json",
  "repositoryId": "orders-repository",
  "assets": {
    "path": "/_assets/orders/1.2.3.dev",
    "url": "https://repo.example/orders/1.2.3.dev/"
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
| `configUrl` | Absolute URL of the selected manifest document. |
| `repositoryId` | ID of the configured repository that supplied the selected version, generated by bootstrap. |
| `assets.url` | Absolute physical directory or ZIP container; authored `url:./` is the normal default. |
| `assets.integrity` | Generated digest of the published ZIP in canonical `sha256-<padded Base64>` form. Bootstrap pairs it with `assets.url` in the Service Worker mapping, and the worker verifies the full archive before serving entries. Development descriptors and directory mappings omit it. |
| `assets.path` | Generated virtual generation root under `/_assets`. |
| `tags` | Optional authored lowercase kebab-case module classifications, retained at `config.modules[id].tags`. |
| `files` | Effective virtual resource inventory, with required `path`, `size`, and `hash`, plus optional generated `resource` metadata. |
| `dependencies` | Authored dependency declarations retained as module metadata; index copies drive discovery. |

Development paths use `<version>.dev`. Non-Development paths use `<version>.<hash>`, with the complete 64-character lowercase hexadecimal
SHA-256 generation hash shared by the repository index and the published manifest.
Bootstrap also exposes the selected framework's repository ID at `config.xshell.repositoryId`.

## User installation

The Modules Preferences Page lets the user select ordinary modules from configured repositories. Each explicit selection is an exact stable
`module:<id>:<major>.<minor>.<patch>` reference. Selections belong to the browser's storage for the current origin, application base path and root
ID. They supply additional entry points for the same repository resolution and manifest composition as authored dependencies. Resolution
selects one generation per module ID and rejects a different version, manifest URL, generation hash, or expected digest for an already selected ID.

Preferences shows the selected repository and, for production, the generation hash and expected manifest integrity in its confirmation.
Before staging an installation, it requires the confirmed module, version, repository, manifest URL, generation hash and expected manifest
integrity to match the current selection. A changed selection requires fresh confirmation. The saved selection contains exact references,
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

The published list uses only the repository index and shows the latest stable version advertised for each module. The Manifest column links to
that version's `manifest.json` when the index supplies a valid URL. A dash marks an unavailable version or manifest link.
The list marks a module Active when its ID is loaded in the current application. Opening a published module inspects its descriptor in that
repository, even if another generation of the same ID is active. Inspection verifies production manifests with that repository's selected version
digest and reports retrieval failures for that choice. Inspection leaves installation selection and repository precedence intact.

See [application metadata](application.md#effective-configapp), [Modules Service selection API](../10-architecture/100-services.md#module-selections),
and [ADR-0008](../60-adr/0008-user-installed-modules.md).

## Configuration URL expressions

Bootstrap recursively normalizes configuration values in each selected manifest before composition. The prefix of a string determines its
interpretation independently of the service or provider receiving the value.

| Authored form | Interpretation |
| --- | --- |
| `/path` | Resolve from the declaring module's virtual generation root. |
| `./path`, `../path` | Resolve from the declaring logical resource or its parent directory, within that generation. |
| `app:/path` | Resolve below the application base URL. |
| `url:./path` | Resolve against the selected physical manifest URL. |
| `literal:value` | Strip the first prefix and keep the remainder verbatim. |
| Absolute URLs and other strings | Keep the authored value. |

Use `literal:` when an authored option looks like a resource URL but represents text, such as `literal:/global` for a navigation prefix.
`literal:` alone yields an empty string, and `literal:literal:/example` yields `literal:/example`. Whitespace, braces, and percent escapes
in the remainder survive verbatim. Service implementations receive the resulting values.

The convention applies to authored values that go through URL normalization, including nested object and array values. Property names,
framework display text and tags, module engine defaults, and generated `files[].resource` metadata retain their values directly.
Generated inventory paths still resolve into the generation's virtual namespace. Host overrides, runtime values, and module source code use
their own rules. Structural descriptor fields such as the owning definition's `assets.url` also retain their own validation requirements.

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

Module manifests can contribute named application menus through `xshell.services.menus.options.definitions`. Areas explicitly select these
definitions for their menu slots. See [Menus and home](../30-subsystems/10-areas.md#menus-and-home) for the options and lookup APIs.

Module manifests can also extend `xshell.services.areas.options.definitions.<area-id>.routes`. Route keys are Area-relative application patterns.
Bootstrap normalizes their Page targets against the declaring manifest before merging. Distinct patterns retain order, and a later value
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
