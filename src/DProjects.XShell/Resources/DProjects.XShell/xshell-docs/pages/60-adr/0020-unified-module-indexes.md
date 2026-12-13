# ADR-0020: Unified module indexes and exclusive ownership

## Status

Implemented. Supersedes the module descriptor filename and owning structure described by [ADR-0019](0019-repository-owned-physical-assets.md).

[ADR-0021](0021-application-root-startup-configuration.md) supersedes Bootstrap compatibility version 5.

[ADR-0023](0023-flattened-framework-index.md) records the framework's root-level configuration and retains common descriptor ownership.

[ADR-0024](0024-explicit-index-document-types.md) requires physical index discriminators and sets the current Bootstrap compatibility version.

## Decision

Each module, including the framework, owns an index with an explicit root-level `id` and all of its definition fields. Sources use
`index.json` or `index.jsonc`. The repository advertises `/index.json` in each generation, and the canonical archive also contains
`index.json`. The repository catalog and module index share a filename and have distinct owners and contracts.

Module indexes reject top-level `modules` and `app`. Bootstrap assigns definitions exclusively from their owning indexes. It merges
shared `xshell` contributions in dependency order using the existing normalization rules and protects framework-owned metadata.

## Consequences

The stable host verifies and loads framework Bootstrap version 5. The worker mapping protocol continues unchanged. Canonical package bytes
change through the descriptor rename and restructuring. Regenerate repositories from migrated sources into a fresh destination and deploy
the compatible host, framework and repository together. Legacy generations remain immutable.
