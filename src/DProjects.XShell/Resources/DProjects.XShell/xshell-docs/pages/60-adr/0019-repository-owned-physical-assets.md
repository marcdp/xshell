# ADR-0019: Repository-owned physical assets

## Status

Implemented. Supersedes the manifest ZIP metadata and Bootstrap handoff details of [ADR-0018](0018-repository-file-inventories.md).

The later [ADR-0020](0020-unified-module-indexes.md) supersedes the descriptor filename and Bootstrap compatibility version.
[ADR-0026](0026-virtual-runtime-asset-addressing.md) supersedes the effective physical asset fields and retains repository ownership.

## Decision

The repository generation inventory owns physical artifact locations, sizes, and hashes. Production manifests and Development descriptors
describe module configuration and canonical resources. Bootstrap derives the effective `assets.url` from the ZIP entry or Development
`baseUrl`. Production also exposes the physical ZIP digest as `assets.hash`, distinct from the canonical generation identity.

XShell-owned SHA-256 fields, including worker mappings and cache identities, encode all 32 digest bytes in lowercase hexadecimal. Native
browser integrity APIs receive the same digest encoded as SRI. The host still verifies the selected framework Bootstrap before handoff.

## Consequences

The host expects framework Bootstrap version 4. The worker uses mapping protocol 2 and IndexedDB version 3. The upgrade clears its prior
mapping record and ignores SRI-keyed cache entries. Coordinated deployment and reload register current mappings.

Repack from source into a fresh destination and deploy at a fresh repository URL. An unchanged canonical generation can have different
external manifest bytes and a different catalog manifest digest. Existing immutable generations must stay intact. See
[repository migration](../10-architecture/50-packaging.md#migrating-an-existing-repository).
