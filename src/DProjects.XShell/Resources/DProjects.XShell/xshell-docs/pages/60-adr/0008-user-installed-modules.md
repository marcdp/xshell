# ADR-0008: User-installed Modules

## Status

Implemented.

## Decision

The Modules Service stages explicit user selections for the host bootstrap. It stores one JSON record in `localStorage` under
`xshell:installed-modules:<encoded-base-path>:<encoded-root-id>`. Each segment uses `encodeURIComponent` after trimming trailing slashes
from the base path. Origin isolation comes from browser storage. An application at `/demo` with root `shop` uses
`xshell:installed-modules:%2Fdemo:shop`.

```json
{
    "modules": ["module:reports:1.0.0"],
    "pending": ["module:reports:1.0.0", "module:charts:2.1.0"]
}
```

`modules` is the last successfully initialized selection. Optional `pending` is the next candidate, including an empty array when the user
removes the last selection. References use exact stable versions and are unique by module ID. Bootstrap ignores malformed selections and
starts without user modules when storage is unavailable. The rollback notification uses a temporary `rolledBack` boolean in the same record.

Bootstrap resolves the root and explicit references through the configured repositories and uses their indexed dependencies.
It merges the framework, root dependencies, user selections and their dependencies, the root, and finally host overrides.
Selection order breaks ties among independent user entries. Dependencies precede their dependents and shared modules contribute once.
The selected root and framework retain their identity and generation. A user module that depends on the root would violate root-last
composition and fails startup.

## Startup and recovery

Installation and uninstallation stage changes for the next reload. Bootstrap commits the candidate after `xshell.init(config)` resolves.
The intermediate reload while the Service Worker takes control preserves the candidate. A failed candidate is discarded before reloading
the last successful selection. If that startup also fails, the bootstrap error page displays the failure and offers a safe mode link.
Rollback restores the application composition. Side effects already performed by module code may persist.

`?xshell.safe=true` starts the host-selected root, framework and root dependencies without applying browser selections or writing to storage.
The Modules Preferences Page can stage the removal of saved references, including modules that are unavailable from their repositories.
Exiting safe mode reloads with the resulting candidate.

Selected modules execute with the application's privileges and use the same validation, resource loading, and initialization as other modules.
Removing an explicit reference removes the module and its dependencies only where the new dependency graph no longer requires them.

See [repository resolution](0006-repository-resolution-and-host-bootstrap.md), [Bootstrap](../10-architecture/10-bootstrap.md),
and [Module specification](../50-specifications/module.md).
