# ADR-0027: Named application Bootstrap archives

## Status

Accepted and implemented.

## Context

The application middleware renders deployment settings into the stable application Bootstrap. A static host serves the same files,
but previously needed a separate preparation process to construct them. Pack already publishes immutable module generations
with precise inventories, byte verification, and atomic catalog replacement.

## Decision

The owning module's optional `package.bootstraps` dictionary declares named deployment configurations.
Pack renders each configuration with the shared application renderer, using the owning module ID and exact stable version for the root reference.
The deployment supplies its repositories and browser-facing settings explicitly. Pack performs no catalog discovery or native handler invocation.

Pack adds the resulting deterministic `bootstrap.<name>.zip` files to the canonical module before computing its generation hash. It publishes
the identical archives beside `module.zip` using the existing repository file inventory and immutable publication lifecycle described in
[ADR-0017](0017-repository-published-artifacts.md) and [ADR-0019](0019-repository-owned-physical-assets.md).
The module index owns the declaration. Development retains it without publishing generated archives.

The named ZIP contains the stable application startup files and any configured native manifest and local icons. It uses the embedded
application configuration that superseded the document in [ADR-0021](0021-application-root-startup-configuration.md).
The administrator extracts the named ZIP into the configured mount. The Service Worker consumes the separate `module.zip`.

## Consequences

An application deployment can select a named artifact with the repository's existing integrity metadata. Changes to the rendered archives change
their owning module's generation. Archive names, their case aliases, and their directory prefixes are reserved at the module root.
A framework Bootstrap that understands the named declaration must be available to any application that selects a module using it.

See the [declaration contract](../50-specifications/module.md#named-bootstrap-configurations) and the [static hosting workflow](../10-architecture/40-hosting.md#static-production-hosting).
