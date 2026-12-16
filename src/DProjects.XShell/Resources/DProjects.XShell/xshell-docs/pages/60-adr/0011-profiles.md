# ADR-0011: Application Profiles

## Status

Implemented.

## Context

Multiple environments within one XShell mount need independent user module selections, configuration, credentials and persistent logs while sharing
the same host, package cache and runtime code. The name must identify the application mount and the active profile.
Switching a live Service container or changing an existing worker's database would let one profile's in-memory state affect another.
Removing a profile also differs from switching: a Vault worker can outlive its final tab, and IndexedDB deletion requests may be blocked.

## Decision

Use an application-mount-scoped IndexedDB registry and store only immutable slugs in the selection keys. Session Storage remembers each tab's
selection. Local Storage keeps one mount-scoped last active ID, recorded from foreground activity. Before composing modules, the host
tries the tab choice, last active profile, then Default. See [Profiles](../30-subsystems/170-profiles.md) for foreground activity and
best-effort inheritance. A registry failure is not an unavailable profile and does not trigger fallback.
The version-selected runtime consumes the admitted identity through the startup handoff and ordinary dependency injection, before persistent
logging, Preferences, Vault, or module controllers use it. Switching serializes requests, saves the Session Storage selection, and reloads only that tab.

Keep profile timestamps and optional icon and normalized RGB color metadata, but not theme defaults or edit revisions. Apply the theme
and fallback icon in presentation. Normalize the old Default CSS color at the registry boundary without a version upgrade.

Use `[application-path:]xshell-{service}[@{profile-id}]` for database identities. Preserve the normalized pathname's slashes and hyphens,
remove its trailing slash, and escape percent signs, colons, and at signs. Omit the application prefix at the root and the profile suffix
for Default. Service identifiers exclude `/`, `:`, and `@`. At `/admin/`, the mount-scoped registry is `/admin:xshell-profiles`.
Selection keys have no profile suffix: `/admin:xshell-profile` is per tab and `/admin:xshell-profile-last-active` is shared at the mount.

Keep physical names in `xshell/utils/storage-names.js`, based on the URL utility's mount normalization. Bootstrap retains the same naming rules.
Every Profile-scoped IndexedDB database uses `indexedDBName()` so that Profiles can discover owned storage without a service inventory.
Use one standard log database per mount and profile. Vault uses its profile-aware database name as the SharedWorker and generation
lock name. A versioned handshake validates this identity. The Identities Service owns a separate database for the same admitted Profile,
with its own generation. Vault reset preserves it. See [ADR-0013](0013-first-class-identities-and-vault-ownership.md).
The OPFS provider owns one directory per mount and profile, using
`[application-path:]xshell-opfs[@{profile-id}]` with the mount escaped as a single segment. It resolves that directory lazily from the
admitted runtime identity and keeps `opfs:` and `/` as its logical URL and root. Module packages, Service Worker state, external files,
unrelated origin files and browser permissions are outside profile ownership. Only the explicit module references belong to the profile,
as defined in [ADR-0008](0008-user-installed-modules.md).

For non-default profiles, hold shared document admission (including documents in the back-forward cache) and require exclusive admission
for removal. Build cleanup on [ADR-0009](0009-cooperative-indexeddb-maintenance.md) and discover owned database names from the browser catalog.
Match the exact canonical mount and Profile suffix, including historical named-Profile logs. Retain support for existing custom log metadata
in registry records. Cleanup also removes precisely matched module selections and the exact OPFS directory. Retain a deletion marker through
partial or blocked cleanup and write the minimal retirement marker only after a successful catalog read verifies that no owned databases remain.
Reuse the ID only after that marker exists. A recreated profile uses the same storage names, so saved selections and operations that
refer to the ID can target the replacement.

## Consequences

Root databases with the current names remain accessible in place. XShell does not migrate databases from earlier naming conventions or
legacy files from the OPFS origin root. Older V0 runtimes may reject records without the formerly required `revision`; close older tabs
before updating rather than mixing runtime generations. Same-profile tabs at the same mount share OPFS files and a Vault session.
Other profiles need their own authentication.
Duplicated tabs may start with a browser-provided copy of Session Storage; subsequent selections are independent. Session restoration
follows the browser's own behavior. No synthetic tab identity is stored. Old worker protocols fail closed.
Isolation is logical and cooperative, not a same-origin security boundary. Existing browser quota, permission and external
filesystem semantics still apply.

See [Profiles](../30-subsystems/170-profiles.md) for user workflows, the Service API and recovery instructions.
