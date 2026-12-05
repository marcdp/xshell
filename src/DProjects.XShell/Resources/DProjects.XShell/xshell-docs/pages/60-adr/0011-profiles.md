# ADR-0011: Application Profiles

## Status

Implemented.

## Context

Multiple environments within one XShell mount need independent user configuration, credentials and persistent logs while sharing
the same host, package cache and runtime code. The name must identify the application mount and the active profile.
Switching a live Service container or changing an existing worker's database would let one profile's in-memory state affect another.
Removing a profile also differs from switching: a Vault worker can outlive its final tab, and IndexedDB deletion requests may be blocked.

## Decision

Use an application-mount-scoped IndexedDB registry and a separate Local Storage preference that holds only an immutable slug.
Resolve one active profile during Core startup, before persistent logging and module controllers. Services consume that identity
through ordinary dependency injection. Switch by reloading the document; do not reconcile a running tab with another tab's preference.

Use `[application-path:]xshell-{service}[@{profile-id}]` for database identities. Preserve the normalized pathname's slashes and hyphens,
remove its trailing slash, and escape percent signs, colons, and at signs. Omit the application prefix at the root and the profile suffix
for Default. Service identifiers exclude `/`, `:`, and `@`. The registry and preferred-profile key are shared at each mount, such as
`/admin:xshell-profiles` and `/admin:xshell-profile`.

Non-default custom logs use a distinct `:logs:` namespace containing the scoped log name, escaped custom name, and profile suffix.
Raw custom names cannot alias either generated namespace. Vault uses its profile-aware database name as the SharedWorker and generation
lock name. A versioned handshake validates this identity. Module packages, Service Worker state, file contents and browser permissions
are outside profile ownership.

For non-default profiles, hold shared document admission (including documents in the back-forward cache) and require exclusive admission
for removal. Build cleanup on [ADR-0009](0009-cooperative-indexeddb-maintenance.md) and exact, explicitly owned names.
Register optional custom log names before use so cleanup does not rely on browser-wide enumeration. Retain a deletion marker through partial
or blocked cleanup and a minimal retirement marker after success. This conservatively prevents reuse across interrupted operations and
stale clients without adding per-incarnation database generations.

## Consequences

Root databases with the current names remain accessible in place. XShell does not migrate databases or preferred-profile keys from earlier
naming conventions. Same-profile tabs at the same mount share a Vault session. Other profiles need their own authentication.
Old worker protocols fail closed. Core admits the legacy `x-backup` module only in Default.
Isolation is logical and cooperative, not a same-origin security boundary. Existing browser quota, permission and external
filesystem semantics still apply.

See [Profiles](../30-subsystems/170-profiles.md) for user workflows, the Service API and recovery instructions.
