# ADR-0011: Application Profiles

## Status

Implemented.

## Context

Multiple environments within one XShell mount need independent user configuration, credentials and persistent logs while sharing
the same host, package cache and runtime code. Existing applications must keep access to their databases and encrypted Vault records.
Switching a live Service container or changing an existing worker's database would let one profile's in-memory state affect another.
Removing a profile also differs from switching: a Vault worker can outlive its final tab, and IndexedDB deletion requests may be blocked.

## Decision

Use an application-mount-scoped IndexedDB registry and a separate Local Storage preference that holds only an immutable slug.
Resolve one active profile during Core startup, before persistent logging and module controllers. Services consume that identity
through ordinary dependency injection. Switch by reloading the document; do not reconcile a running tab with another tab's preference.

Default preserves the existing names and schemas. Append `@profile-id` to the application-scoped database name for other profiles,
without changing mount encoding. Reserve `@` and disallow service identifiers that mimic the `xshell-` namespace boundary. Custom logs
in non-default profiles use a distinct `:logs:` namespace containing the scoped log name, escaped custom name, and profile suffix.
Raw custom names cannot alias either generated namespace. Vault uses its profile-aware database name as the SharedWorker and generation
lock name; a versioned handshake validates this identity. Module packages, Service Worker state, file contents and browser permissions
are outside profile ownership.

For non-default profiles, hold shared document admission (including documents in the back-forward cache) and require exclusive admission
for removal. Build cleanup on [ADR-0009](0009-cooperative-indexeddb-maintenance.md) and exact, explicitly owned names.
Register optional custom log names before use so cleanup does not rely on browser-wide enumeration. Retain a deletion marker through partial
or blocked cleanup and a minimal retirement marker after success. This conservatively prevents reuse across interrupted operations and
stale clients without adding per-incarnation database generations.

## Consequences

Default data remains accessible in place. Profile-aware storage does not migrate, open, or remove databases created with the former
non-default `:profile:` convention. Same-profile tabs share a Vault session; other profiles need their own authentication.
Old worker protocols fail closed. Legacy `x-backup` continues on Default, but the Core refuses to run it with other profiles.
Isolation is logical and cooperative, not a same-origin security boundary. Existing browser quota, permission and external
filesystem semantics still apply.

See [Profiles](../30-subsystems/170-profiles.md) for user workflows, the Service API and recovery instructions.
