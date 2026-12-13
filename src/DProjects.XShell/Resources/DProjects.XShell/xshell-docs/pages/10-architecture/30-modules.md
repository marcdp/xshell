# Modules

A Module is a reusable configuration and resource unit. The host selects one module reference as the **root module**; repository version metadata
then supplies its recursive dependency graph. Explicit browser-local selections add dependency-resolution entry points. The root is the final
manifest contributor. The **application** includes the root, selected modules, their dependencies, the XShell framework, and host configuration.

## Four distinct concepts

| Concept | Meaning |
| --- | --- |
| Module reference | `module:<id>:<requirement>` in host metadata or a dependency value in a repository index. |
| Authored module definition | The local `modules.<id>` object in that module's `manifest.jsonc`. |
| Explicit user selection | An exact module reference saved in this browser for this application mount and root ID. |
| Resolved module definition | Final normalized `config.modules.<id>` selected through repository metadata. |
| Runtime module instance | The one instance created by the Modules subsystem for that effective id. |

Do not use “application,” “root module,” `config.app`, resolved definition, or runtime instance as synonyms.

## Authoring identity and dependencies

A module manifest contains its local definition under its canonical id:

```jsonc
{
    "modules": {
        "orders": {
            "label": "Orders",
            "version": "1.2.3",
            "copyright": "",
            "icon": "",
            "tags": ["business", "order-management"],
            "dependencies": {
                "xshell": "module:xshell:^1.0.0",
                "x": "module:x:latest"
            }
        }
    }
}
```

The key is the module identity. Valid ids match `^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$`; `xshell` is reserved for the framework. A normal module's id
must also match its immediate directory name when the server builds its index.

`RepositoryIndexBuilder` copies the local definition's direct `dependencies` into the repository index. Browser bootstrap recursively follows those
index entries. It does not discover packages from `configUrl` entries inside the downloaded manifest. Dependencies are resolved before dependents,
cycles are rejected during merge, and selecting incompatible generations for one module id is an error.

The current `x-demo/manifest.jsonc` is representative: it defines `modules.x-demo`, declares `module:...` dependencies, and contributes application
composition under `xshell.services.areas.options`.

## Resolution and effective definitions

Catalog version entries advertise the generation directory in `baseUrl` and the manifest and other individually published paths in the physical
`files[]` inventory. The versioned framework Bootstrap owns manifest loading and checks the selected version and generation against the owning definition.

For every selected generation, bootstrap validates that the manifest contains the expected `modules.<id>` object and matching version. It then
normalizes the complete manifest and merges it into the effective configuration. A manifest can therefore contribute its own module definition and
additional sections such as `xshell` configuration.

The effective module definition includes generated location and inventory metadata:

```json
{
  "label": "Orders",
  "version": "1.2.3",
  "configUrl": "https://repo.example/orders/1.2.3.dev/manifest.json",
  "assets": {
    "url": "https://repo.example/orders/1.2.3.dev/",
    "path": "/_assets/orders/1.2.3.dev"
  },
  "files": []
}
```

`configUrl` identifies the selected descriptor. `assets.url` identifies the physical resource container. `assets.path` identifies the virtual,
generation-qualified application namespace. They are not interchangeable.

Optional module `tags` are authored classification identifiers retained through normalization and merging at `config.modules[id].tags`. They are
not dependencies or public contracts, and they are not inherited by the module's resources.

The **required modules** are the framework, host-selected root, and their required dependencies. **Available modules** come from the configured
repositories; catalogs and downloaded packages are shared. **User-installed modules** are ordered, exact optional references saved per profile,
mount, and root. **Effective modules** are the resolved composition of one runtime. Removing an explicit reference does not remove a module
still required by the root or another selection. Switch profiles to manage each environment in **Preferences → Modules**; composition changes
take effect only on reload. See [Profiles](../30-subsystems/170-profiles.md) and [ADR-0008](../60-adr/0008-user-installed-modules.md).

Merge order is framework, root dependencies, user-selected modules and their dependencies, then the root. Host overrides apply afterward.
Objects merge recursively and later scalar values replace earlier values. Array entries with the same non-empty string ID merge at the
original position. Other entries are appended.
See [Configuration precedence](20-configuration.md#merge-and-precedence).

## Root module and application metadata

The host chooses the root using `xshell:app.module`, for example `module:x-demo:latest`. No `main`, `root`, `isRoot`, or module-type field is stored
in the manifest. The root contributes last, but it remains a module definition in `config.modules`.

Bootstrap separately derives `config.app` from root metadata and host values. `config.app.id` is the root id, while base path, base URL, parameters,
repositories, and environment describe the composed application's hosting context.

## Runtime module instances

Modules is a declaratively registered runtime service selected by `xshell.services.modules`; its default implementation is
`xshell/services/modules.js`. `Services.init()` registers the implementation metadata, and `Services.initialize("modules")` constructs the singleton
lazily through the standard service injection proxy and awaits its once-only initialization. Application module definitions remain the separate top-level `config.modules` object; they
are not Modules service options.

Startup explicitly initializes Modules. Its `init()` method iterates effective `config.modules` once and creates one runtime record
per id. Repeated dependency requirements therefore do not create multiple runtime module instances. Retrieve a module with
`xshell.modules.getModuleById(id)`; the accessor delegates to the configured singleton, and `xshell.modules.registry` is a frozen inspection
snapshot. Each snapshot file retains its path and size plus a frozen copy of optional generated `resource` metadata, including a separately frozen
tags array when present, so management interfaces can
present inventory descriptions without loading the underlying resource.

The **Modules** Page in Diagnostics lists that registry snapshot alongside a read-only row for the XShell framework. The framework row uses the
implicit `xshell` ID and reads its metadata, asset locations, configuration link, and generated file inventory from `config.xshell`. Both sources
use the same filters, ID sort, file statistics, and `loaded` display status. Runtime module instances come from `config.modules`, and the framework
row exists only in the diagnostic inventory. See [Framework descriptor metadata](20-configuration.md#framework-descriptor-metadata).

Before controllers start, Modules verifies optional `requires` service names against the finalized service registry. It independently discovers
conventional module-wide `/styles/index.css`, `/styles/shared.css`, and `/module.js` resources only when those paths occur in the generated
inventory. Both stylesheet categories load through Resolver → Loader and finish before controllers start. Document-only sheets remain on each
runtime module's `styles` collection. Shared sheets are published as the frozen `xshell.modules.shadowStyleSheets` collection. After controller
startup, Modules preserves previously adopted document sheets, then adopts shared sheets in module order followed by document-only sheets in
module order. The exact shared objects are reused by XShell-managed Component and native `x-page` Shadow Roots before their local sheets. The
existing `shadowStyleSheets` API name remains, while `shared.css` reflects that the resource applies to both the document and managed Shadow Roots.
Document normalization remains exclusively in `index.css`; shared sheets contain visual defaults, and each Component owns any normalization its
internal implementation requires.

Controllers start sequentially in dependency order and stop in reverse order. Every controller receives one independent Services scope created as
a direct child of the application root; Modules owns and keeps that scope private, so a Module without `/module.js` creates none. A controller receives
`moduleAssetsPath`, `moduleConfig`, its owning scope as `services`, and named services resolved through that scope. Application singletons remain
shared, scoped services are cached once per Module controller, and transients are constructed per resolution. `start()` runs with the scope active;
on shutdown, `stop()` runs before Modules disposes the scope. Module scopes are siblings of Page, Component, and Command scopes and do not inherit
them. XShell resolves Areas and Menus before module controllers start. Once Modules has initialized, XShell initializes contextual menus,
derives Area homes, and initializes Navigation.

## Menus, routes, Areas, and services

Module manifests contribute menu definitions to `xshell.services.menus.options.definitions` and route mappings to
`xshell.services.areas.options.definitions.<area-id>.routes`. Areas select menus by name and expose configured routes. A route can target resources
from any loaded module. The dependency graph determines module loading, and normalized resource paths identify the owning module.
See [Areas](../30-subsystems/10-areas.md) for configuration and lookups.

Modules are composition units and do not define public contracts. A module may provide multiple Services, each with its own contract describing
public properties, methods, and published Bus events. Components and Pages have their own public contracts. Optional `requires` names services and
is distinct from repository module dependencies and from a Component or Page implementation's resource `dependencies`.

See [Module Specification](../50-specifications/module.md), [Configuration](20-configuration.md), [Areas](../30-subsystems/10-areas.md), and
[Service Worker](110-service-worker.md).

The [Modules Service selection API](100-services.md#module-selections) delegates catalog discovery and stages changes for bootstrap. Each normal
startup creates runtime instances from the newly resolved definitions. Preferences derives independent classifications from the framework
and root IDs, `config.app.requiredModules`, explicit references, and the runtime registry. A required module may also be user selected.
Removing its explicit selection lets the root dependency continue to select the active generation. In safe mode Preferences combines the
active registry with saved references and shows both versions when they differ.

## Packaging boundary

Pack publishes immutable packages and repository indexes from explicit filesystem sources and preserves their authored dependency requirements.
The host supplies application startup files. See [Packaging](50-packaging.md).
