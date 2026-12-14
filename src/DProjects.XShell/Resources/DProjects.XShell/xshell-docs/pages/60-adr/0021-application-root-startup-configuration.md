# ADR-0021: Application-root startup configuration

## Status

Historical. The application document described here was superseded by [configuration embedded in the application scripts](../50-specifications/application.md#application-startup-configuration).
This decision originally superseded the HTML startup contract in [ADR-0006](0006-repository-resolution-and-host-bootstrap.md) and
[ADR-0016](0016-versioned-framework-bootstrap.md), and the Bootstrap compatibility version in [ADR-0020](0020-unified-module-indexes.md).

[ADR-0022](0022-structured-application-configuration.md) supersedes the flattened contribution and Bootstrap version described here.

[ADR-0024](0024-explicit-index-document-types.md) introduced physical index discriminators and set the compatibility version for that change.

## Context

The stable host previously extracted startup inputs from XShell-specific HTML metadata. Parameters required a query-string round trip and typed
client overrides required parsing JSON embedded in HTML. Relative repository references depended on the document base, so deep SPA routes could
resolve them differently. A Service Worker cannot read the application's HTML metadata.

## Decision

Serve a strict application index at the application mount's `index.json`.
It declares the required `module`, `environment`, and ordered `repositories`, and the optional string-valued `params` and native JSON `client` overrides.
The application index supplies startup inputs. The repository index advertises generations and physical files. The module index owns its module's
definition, canonical resources, and configuration contributions.

The stable host derives the mount from `import.meta.url`, loads and validates the index, and resolves relative repository URLs against the mount.
It resolves and pins the root graph and verifies the selected framework Bootstrap before calling its version 6 startup interface. The handoff
supplies native parameters and client overrides alongside the same repository snapshot, pinned graph, and resolver. The framework owns module index
loading and application composition. The host stops startup if the index or selected Bootstrap is invalid.

## Consequences

`AppMiddleware` generates the index from existing server options and browser-facing client contributions. Static hosting requires an authored
application index and compatible host and framework scripts. Application HTML keeps ordinary metadata and the mount-relative entry script and
favicon. Repository and module index formats and executable integrity rules continue under their existing ADRs.

The stable Service Worker can read the application index in a future change. This decision keeps mapping protocol 2 and leaves worker startup
and composition with their current owners.
