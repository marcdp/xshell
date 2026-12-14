# ADR-0026: Virtual runtime asset addressing

Status: Accepted and implemented

## Context

The runtime loads generation-qualified virtual resources through the Resolver and Loader. Bootstrap previously put repository retrieval
details and generated mapping rules in effective configuration so other startup operations could read them.

## Decision

Effective module assets contain `path`. Effective framework assets contain `basePath` and `path`. Bootstrap generates the fixed
`/_assets` namespace and rejects authored `assets` and `serviceWorker` fields. The selected generation still supplies `configUrl`,
canonical generation identity, and the resource inventory.

Repository inventories own physical artifact URLs, sizes, and digests. Bootstrap derives each `{ src, dst, hash? }` rule directly from
the selected generation and sends it through mapping protocol 2. The worker stores routing rules in the existing application scope.

Bootstrap gives the Modules service a minimal immutable snapshot of the active generations' physical assets. `getActiveModuleAssets(id)`
reads that snapshot locally, including for `xshell`. `getRepositoryModule()` continues inspecting current catalog selections.

## Compatibility

This decision supersedes the authored namespace setting in [ADR-0001](0001-asset-url-namespace.md) and the effective physical asset fields
in [ADR-0019](0019-repository-owned-physical-assets.md). It preserves the delegation and lifecycle described in
[ADR-0025](0025-versioned-service-worker.md).

Remove obsolete authored fields and repack the framework and affected modules together. Update consumers to use virtual paths for resource
loading and the Modules service for inspection. The host handoff and Profile startup contracts retain their versions. The existing worker
protocol and persisted entries carry the same routing and integrity fields.
