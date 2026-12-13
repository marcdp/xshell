# ADR-0008: User-installed Modules

## Status

Implemented.

## Decision

The Modules Service stages explicit selections for the admitted [profile](0011-profiles.md). The host stores one JSON record in
`localStorage` under `xshell:installed-modules:<encoded-base-path>:<root-id>[@<profile-id>]`. The mount pathname is normalized without
its trailing slash and encoded with `encodeURIComponent`; root and profile IDs are validated slugs. Origin isolation comes from the browser.
At `/demo/` with root `shop`, Development uses `xshell:installed-modules:%2Fdemo:shop@development`. Default deliberately retains the original
unsuffixed key, preserving previously saved selections, including pending and rollback state, in place. New profiles start with no selections.

```json
{
    "modules": ["module:reports:1.0.0"],
    "revision": 3,
    "pending": ["module:reports:1.0.0", "module:charts:2.1.0"]
}
```

`modules` is the last successfully initialized selection. Optional `pending` is the next candidate, including an empty array when the user
removes the last selection. References use exact stable versions and are unique by module ID. Bootstrap ignores malformed selections and
starts without user modules when storage is unavailable. The rollback notification uses a temporary `rolledBack` boolean in the same record.
Writes use a selection-key Web Lock and compare the record read by the caller before replacing it. Each successful write advances the
optional internal `revision` (legacy records start at zero), so even a newer identical candidate is not committed or rolled back by an older startup.

Bootstrap resolves the root and explicit references through the configured repositories and uses their indexed dependencies. It enforces
one selected version and manifest URL per module ID. The dependency graph supplies an ordered list to the configuration merge
with the framework, root dependencies, user selections and their dependencies, the root, and finally host overrides.
Selection order breaks ties among independent user entries. Dependencies precede their dependents and shared modules contribute once.
The selected root and framework retain their identity and generation. A user module that depends on the root would violate root-last
composition and fails startup.

The framework Bootstrap supplies repository discovery and profile-bound selection operations as the `moduleSelection` dependency registered during `XShell.init()`.
The Modules Service provides the public API. The available list uses the first catalog advertising each ID. Installation confirmation uses
the repository and exact stable version returned by version resolution. Staging a confirmed candidate also requires the same module, manifest URL,
generation hash and expected manifest integrity. Development candidates omit manifest integrity.

## Startup and recovery

Installation and uninstallation stage changes for the next reload. Bootstrap commits the candidate after `xshell.init(config)` resolves.
The intermediate reload while the Service Worker takes control preserves the candidate. A failed candidate is discarded only for the admitted
profile before reloading that tab with its last successful selection. If that startup also fails, the bootstrap error page displays the failure and offers a safe mode link.
Rollback restores the application composition. Side effects already performed by module code may persist.

`?xshell.safe=true` starts the host-selected root, framework and root dependencies without changing the tab's profile or its saved selection. The error page offers recovery
from the application base URL. Navigation retains resolvable destinations, trims invalid stack entries and substitutes the default Area home
when the main destination is unavailable. Preferences can stage removal of unavailable or redundant saved references and shows active and
saved versions separately when they differ. Exiting safe mode reloads with the resulting candidate.

Selected modules execute with the application's privileges and use the same validation, resource loading, and initialization as other modules.
Removing an explicit reference removes the module and its dependencies only where the new dependency graph no longer requires them.

Package ZIPs and Service Worker infrastructure remain shared. Mappings are additive, generation-qualified, and cannot be remapped to
a different destination; simultaneous tabs can resolve different generations without changing one another's resource URLs. Removing a
selection or profile does not evict caches. Profile removal deletes only exact selection keys for that mount and profile across its root IDs.

See [repository resolution](0006-repository-resolution-and-host-bootstrap.md), [Bootstrap](../10-architecture/10-bootstrap.md),
and [Module specification](../50-specifications/module.md).
