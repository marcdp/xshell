# ADR-0023: Flattened framework index

## Status

Implemented. Refines [ADR-0020](0020-unified-module-indexes.md) and [ADR-0022](0022-structured-application-configuration.md).

[ADR-0024](0024-explicit-index-document-types.md) requires physical index discriminators and sets the current Bootstrap compatibility version.

## Decision

The `xshell` framework index owns its base configuration at the root alongside its identity, metadata, packaging declaration, and generated file
inventory. Ordinary module indexes still contribute configuration through an optional `xshell` object, as does the application index. The
framework index rejects the former inner `xshell` property. Ordinary module indexes reject misplaced root-level
framework configuration. All descriptors continue using the same development and packaging pipelines.

The selected framework Bootstrap separates its base settings from descriptor metadata and applies the same normalization used before.
Ordinary module definitions stay independently owned, and the application index supplies the final authored contribution. The existing
effective configuration schema, generated metadata ownership, and native integrity checks continue to apply.

## Migration

Move the old framework index's inner `xshell` members to the root. Publish the flattened framework index with its own versioned Bootstrap
into a fresh repository and preserve existing immutable generations. The canonical hash changes with the descriptor content, using the same
algorithm. The host handoff remains at compatibility version 7, and the stable Service Worker continues using mapping protocol 2.
