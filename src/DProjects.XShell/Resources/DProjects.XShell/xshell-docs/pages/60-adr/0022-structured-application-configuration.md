# ADR-0022: Structured application configuration

## Status

Implemented. Supersedes the flattened `client` contribution and version 6 startup handoff in
[ADR-0021](0021-application-root-startup-configuration.md).

[ADR-0023](0023-flattened-framework-index.md) distinguishes framework base settings from ordinary module and application contributions.

[ADR-0024](0024-explicit-index-document-types.md) requires physical index discriminators and supersedes the Bootstrap compatibility version recorded here.

## Decision

Application and module indexes use structured `xshell` objects to contribute to effective `config.xshell`. The server's
`AppMiddleware.Options.XShell` binds to `options.xshell`. A native middleware or endpoint publishes its browser-facing fragment through
`GetXShellConfiguration(string path, Options options)`, or through the path-only signature for handlers without options. The fragment
contains the members of `xshell` directly.

The server snapshots handler fragments and recursively combines compatible object members. Equal values, including arrays, coexist.
Conflicting values or types fail with both declaration locations. Explicit application settings then merge with higher precedence.
Objects merge recursively, scalar values and null replace earlier values, and arrays merge objects by matching nonempty string IDs and
append unmatched entries in declaration order.

Bootstrap compatibility version 7 hands the structured contribution to the selected framework. The framework merges it after the root
module using the same rules as module contributions. Application resource strings retain their authored addressing. Bootstrap protects
the selected framework runtime, generated mappings, repository metadata, and existing Identity Provider registrations. Inventoried exact
resolver rules retain collision checks.

## Migration

Replace the former dotted `client` map in server application options or static application indexes with nested `xshell` members.
Rename custom handler publishers from `GetClientConfiguration` to `GetXShellConfiguration` and return the structured fragment.
Earlier direct assignments to objects and arrays now use generic merge semantics. Deploy the version 7 host and framework Bootstrap together.
Repository and module indexes retain their contracts, and the Service Worker continues to use mapping protocol 2.
