# ADR-0018: Repository file inventories

## Status

Implemented. The inventory contract remains current. The handoff version and manifest ZIP metadata described here are superseded by
[ADR-0019](0019-repository-owned-physical-assets.md). Supersedes the catalog dictionary and version 2 handoff in [ADR-0017](0017-repository-published-artifacts.md).

## Decision

Each repository history entry contains `version`, `dependencies`, and `files[]`. Its composite version determines the catalog-relative directory. The `path`, `size`, and `hash` vocabulary matches the
manifest inventory. Repository entries describe directly accessible generation files. Manifest entries describe canonical module resources
and can also carry resource metadata. The authored `package.publish` declaration selects additional canonical resources to publish.

The catalog always lists the external manifest and lists the ZIP for Production. Development uses null sizes and hashes. Production sizes
are non-negative safe integers and file hashes are complete lowercase hexadecimal SHA-256. Pack preserves the installed sizes and hashes when
reusing a generation. The generation identity continues to be derived from the canonical package.

The stable host verifies and loads the repository-advertised framework script before the version 3 handoff. The framework validates its
own and the other selected manifests, including external manifest sizes and published resource metadata. Browser loading APIs receive the
same digest bytes as before, encoded in padded Base64 SRI. The runtime keeps the manifest ZIP integrity metadata for the worker.

## Consequences

Regenerate catalogs in a fresh destination before deploying the matching host and framework. The old dictionary format is rejected.
Existing canonical packages can be regenerated with the same generation identity when their canonical contents match. See
[Packaging](../10-architecture/50-packaging.md#migrating-an-existing-repository).
