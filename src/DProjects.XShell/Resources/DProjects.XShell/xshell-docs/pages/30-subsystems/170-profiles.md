# Profiles

A Profile is a browser-local XShell environment. Tabs using the same profile share its persistent settings and Vault worker;
tabs using different profiles can run at the same time without sharing that state. Profiles are a Core capability, not a module.
They provide logical isolation, not authorization or a security boundary between same-origin scripts. Vault encryption still protects
Vault contents. Profiles do not supply user accounts, browser permission boundaries, backup, cloning, or synchronization.

## Using Profiles

Open **Preferences → Profiles**, or select **Manage profiles** in the profile selector in the main layout. The list identifies the
active profile, shows when each profile was last used, and offers **Add profile**, **Edit**, **Switch**, and **Remove** where applicable.
The detail page shows the ID, creation time, last edit, last use, and revision as read-only fields. Switching asks for confirmation because
it reloads the whole tab at its current URL. Save pending work before switching. Other tabs do not reload or change profiles.

The initial profile is `{id: "default", label: "Default", description: ""}`. Its label and description can be edited, but it cannot
be removed. Every profile ID is immutable. It is an exact slug of 1–48 lowercase ASCII letters or digits, optionally separated by
single hyphens. XShell rejects invalid, duplicate, reserved, and retired IDs rather than rewriting the supplied identity.
Labels are required, trimmed display text and do not need to be unique. Descriptions may be empty. Neither field affects storage names.
New profiles start with their own empty user storage; data is not copied from Default.

## Service, registry, and startup

Resolve the Core singleton with `services.resolve("profiles")`. See [Service contracts](../10-architecture/100-services.md)
and the framework's `contracts/profiles.json` for the public contract.

| API | Behavior |
| --- | --- |
| `current` | Read-only profile snapshot for this runtime. Its ID is fixed; metadata can refresh. |
| `preferred` | Syntactically valid Local Storage selection or `null`. It is not necessarily the active ID or a usable profile. |
| `list()`, `get(id)` | Return usable definitions, ordered by ID for `list()`; `get()` returns `null` for a missing or unavailable profile. |
| `create({id, label, description?})` | Add a new profile and return its definition. |
| `update(id, {label?, description?})` | Edit only the supplied display metadata and return the updated definition. |
| `select(id)` | Validate the target, save and verify the preference, then reload this tab. The already-active profile is a no-op (`false`). |
| `remove(id)`, `listPendingRemovals()` | Remove an inactive profile or retry cleanup; list IDs whose cleanup has not finished. |

`profiles:changed` on the XShell Bus prompts UI consumers to refresh. A mount-specific BroadcastChannel propagates registry change hints
to participating tabs without transmitting profile records. IndexedDB, not notifications, determines the outcome of writes.

The application-wide registry uses `indexedDBName("profiles", basePath)` with schema version 2 and one `profiles` object store,
keyed inline by `id`. Records hold display metadata and, when needed, private cleanup state and previously used custom log names.
An IndexedDB read/write transaction creates Default only if absent, so concurrent startups cannot overwrite its metadata.
New profiles start at revision 1 with UTC `createdAt` and `modifiedAt` timestamps. Saving an edit updates `modifiedAt` and advances
`revision`. Admitting a profile at startup records `lastUsedAt` independently. Version 1 upgrades start at revision 1 and keep
unrecorded dates as `null`.

After configuration, contracts, and Service registration, XShell initializes Profiles before Logger, module controllers, Navigation,
and other profile-aware consumers. Profiles initializes the registry, reads the preferred ID, validates it and checks membership,
then admits the active profile before exposing it to Services. The preference is a single string at
`indexedDBName("profile", basePath)`: `xshell-profile` at the root and, for example, `admin-xshell-profile` at `/admin`.
An absent, malformed, missing, or deleting choice falls back to Default; an obsolete entry is cleared if storage permits.
An inaccessible registry, invalid registry record, or unreadable Local Storage produces a startup error instead of silently
opening Default. A profile that disappears during admission is not opened. Local Storage changes affect subsequent startups only.

## Storage scope and compatibility

The two-argument `indexedDBName(service, basePath)` and the Default profile keep the existing names. Other profiles append
`@profile-id` to that same application-scoped database name. The registry is shared by all profiles at a mount and never gets a suffix.

| Resource | Root, Default | Root, `work` | `/admin/`, Default | `/admin/`, `work` |
| --- | --- | --- | --- | --- |
| Profiles registry | `xshell-profiles` | Shared | `admin-xshell-profiles` | Shared |
| Preferences | `xshell-preferences` | `xshell-preferences@work` | `admin-xshell-preferences` | `admin-xshell-preferences@work` |
| Vault | `xshell-vault` | `xshell-vault@work` | `admin-xshell-vault` | `admin-xshell-vault@work` |
| Logs | `xshell-logs` | `xshell-logs@work` | `admin-xshell-logs` | `admin-xshell-logs@work` |
| Identity keys | `xshell-x-identity` | `xshell-x-identity@work` | `admin-xshell-x-identity` | `admin-xshell-x-identity@work` |

Mount paths retain their existing normalization and segment encoding: `/a@b/` becomes `a%40b`, and `/a-b/` and `/a/b/` remain distinct.
The service identifier must be nonblank and cannot contain `@`, start with `xshell-`, or contain `-xshell-`. This prevents a service
from imitating a profile suffix or a different mount. Ambiguous service identifiers are rejected rather than renamed.

Non-default custom logs use `:logs:<application-scoped standard log name>:<custom name>@<profile-id>`, for example
`:logs:admin-xshell-logs:custom logs@work`. Ordinary characters stay readable; percent signs, `@`, ASCII controls, and lone surrogates
are escaped to preserve the configured identity. The reserved `:logs:` prefix separates these names from standard databases.
In Default, custom names are unchanged unless they start with `:logs:` or use the standard `xshell-` namespace (root or encoded mount).
Those conflicting names are rejected, not redirected. See [Persistent logging](150-logging.md) for configuration guidance.

Default data, including existing Vault passwords and encrypted records, needs no migration. Databases created using the previous
non-default `:profile:` convention are left untouched: profile-aware storage neither opens nor migrates them, and profile removal does not
delete them. A non-default profile uses only its new database names; any data under the previous names is not available in that runtime.

| Resource | Scope |
| --- | --- |
| Profiles registry and preferred ID | Application mount, shared by its profiles |
| User-installed module selection | Host/application startup state, shared across profiles |
| Preferences, appearance, layout state | Active profile |
| Language and shortcuts | No existing user persistence to migrate or isolate; configured languages and shortcut declarations remain application configuration |
| Vault data, authentication, session, worker, and generation lock | Active profile |
| Legacy `x-identity` registrations and provider credentials/keys | Active profile |
| Filesystem registrations and stored provider credentials | Active profile through Preferences and Vault |
| Persistent IndexedDB logs and matching notifications | Active profile; existing Default custom names retain their legacy sharing semantics |
| OPFS file contents, remote and external files, server-managed temporary files | Shared or externally owned; unaffected by Profiles |
| Service Worker registration/state, downloaded package ZIPs and Cache Storage | Shared framework infrastructure; not duplicated per profile |
| Browser permissions, authenticator credentials, storage policy and quota | Browser-managed |
| Storage diagnostics and Page lifecycle demo session storage | Origin diagnostics and demo-only state, not managed by Profiles |

Core language switching is still a placeholder, and the Keyboard Shortcuts Page is diagnostic. This feature does not introduce new
language or shortcut customization. Module-specific settings stored through Preferences are automatically profile-local.

Preferences keeps its existing API, record format, transaction revisions, and local Bus events. Vault uses the same profile-aware
identity (for example, `xshell-vault@work`) for its database, SharedWorker name, and generation Web Lock. Its handshake validates the
mount and ID and rejects incompatible protocol generations. Each worker has its own encryption key, authentication state and expiration
policy. A reload leaves other tabs and
any retained previous worker on their original profile. Older workers with the same Default name may have to terminate before
an upgraded tab can connect; close older tabs and reload if Vault reports an incompatible worker.

## Removing a profile

Default and the active profile cannot be removed. Non-default profiles require Web Locks: every participating document holds shared
profile admission until the browser discards it, including while it can return from the back-forward cache. An attempted removal
fails if any such document still holds admission. Close the other tabs using the profile and retry. The browser may need to discard
a history entry that still holds a lock. Removal also requires the capabilities used by
[cooperative IndexedDB maintenance](../60-adr/0009-cooperative-indexeddb-maintenance.md).

After explicit confirmation, removal takes exclusive profile admission and marks the record as deleting before requesting database
maintenance. It obtains exclusive database locks and stops a retained Vault worker using the existing maintenance handshake.
Only the exact names owned by the profile are deleted: Preferences, Vault, logs (including previously configured custom log
stores), and the legacy Identity `keypairs` database. Shared data, browser credentials and the registry itself are not deleted.
The preferred ID is cleared if it still points at the profile.

A blocked IndexedDB deletion cannot be canceled. XShell reports that it is pending and retains both admission barriers while
the native requests are unresolved. Close DevTools or tabs that hold the affected databases open. If cleanup is interrupted or
partially fails, **Incomplete removals** offers a retry; the profile stays unavailable. Completed removals retain only a private
retirement marker; this implementation never reuses a removed ID, including after reload or interrupted cleanup.
Cooperative locks cannot control arbitrary same-origin code or older runtimes. Default cannot be removed. Other software that opens
a profile-owned database can still block removal.

The unchanged `x-backup` module only supports Default. A composition containing it cannot select or start a non-default profile:
the Core rejects the combination before Logger and module controllers initialize, not just in the UI. To recover if startup is
already blocked, remove the module from the application's composition or clear only the application-specific preferred-profile
Local Storage key and reload to use Default. Existing Default backup archives and operations are unaffected by the Profiles registry.
