# Profiles

A Profile is a browser-local XShell environment. Tabs using the same Profile at the same mount share persistent settings, OPFS files, and
Accounts Vault when selected. Different Profiles isolate those resources. Profiles are provided by Core and operate within the browser's
same-origin trust boundary. Accounts Vault protects its confidential resources with encryption.

## Using Profiles

Choose **Manage preferences** in the bottom-left Profile menu, then open **Manage profiles**. The list identifies the active profile,
shows when each profile was last used, and offers **Add profile**, **Edit**, and **Remove** where applicable.
The editor shows the ID, creation time, last edit, and last use as read-only fields when editing an existing profile.
To switch, choose a profile in the bottom-left menu or Preferences and confirm. A check mark identifies the active profile in both menus. The tab reloads at its current URL, so save pending work first.
Other tabs do not reload or change profiles.

Non-default profiles prefix the browser tab title with their label (`Work - Preferences`, for example), so tabs running different profiles are easy
to tell apart. The `default` profile never adds a prefix, even if you rename it.

XShell creates the `default` profile with the label **Default** and an empty description. Its display metadata can be edited,
but the Default profile cannot be removed.

Every profile ID is an immutable slug of 1–48 lowercase ASCII letters or digits, optionally separated by single hyphens.
XShell rejects invalid or duplicate IDs and reserves `default`. An ID becomes available again when removal completes.
A recreated profile starts with empty storage. A saved selection of that ID can open the recreated profile.
Labels are required, trimmed display text and do not need to be unique. Descriptions may be empty.
Use the optional **Icon** field in the profile editor to enter an [icon resource identifier](../10-architecture/80-resolvers.md), such as
`x-settings`. Clear the field to remove the custom icon. Select a swatch under **Color** to set the application accent for that Profile. Editing the active Profile's color
updates the accent immediately, including in sibling tabs using that Profile. Choose **Use default blue** and save to clear a custom color. If the saved color is outside the preset palette, it appears as an additional swatch.

The Profiles management list and generated menu items fall back to the `x-profile` icon when there is no custom icon or its resource is unavailable. The fallback icon is determined at render time. Profile IDs, not display metadata, determine storage names.
New profiles start with empty user storage and no explicitly installed modules; nothing is copied from Default. To manage modules,
switch to the target profile and use **Preferences → Modules**. Required modules still come from the application. Catalogs and packages
are shared, but each profile has its own optional selection, rollback, and safe-mode recovery.

The Core UI controller registers the [inline menu source](10-areas.md#sources) named `profiles`. It loads the shared Profile inventory and
resolves icons before Menus initializes. When Profile metadata changes locally or in a sibling tab, the controller prepares a new snapshot
and refreshes both menus. Menu commands call `profiles.select(id)` after confirmation.

## Service, registry, and startup

Resolve the Core singleton with `services.resolve("profiles")`. See [Service contracts](../10-architecture/100-services.md)
and the framework's `contracts/profiles.json` for the public contract.

| API | Behavior |
| --- | --- |
| `current` | Read-only profile snapshot for this runtime. Its ID is fixed; metadata can refresh. |
| `list()`, `get(id)` | Return usable definitions, ordered by ID for `list()`; `get()` returns `null` for a missing or unavailable profile. |
| `estimateStorage(id, {signal}?)` | Estimate logical bytes on demand. Returns `{bytes, complete}`, with `bytes: null` when unavailable. |
| `create({id, label, description?, icon?, color?})` | Add a new profile and return its definition. |
| `update(id, {label?, description?, icon?, color?})` | Edit only the supplied display metadata and return the updated definition. |
| `select(id)` | Validate the target, save the tab selection in Session Storage, and reload this tab. Returns `false` if already active or a switch is in progress. |
| `remove(id)`, `listPendingRemovals()` | Remove an inactive profile or retry cleanup; list IDs whose cleanup has not finished. |

`profiles:changed` on the XShell Bus prompts UI consumers to refresh. A mount-specific BroadcastChannel propagates registry change hints
to participating tabs without transmitting profile records. IndexedDB, not notifications, determines the outcome of writes.

A public profile definition contains `id`, `label`, `description`, `createdAt`, `modifiedAt`, and `lastUsedAt`.
It also includes `icon` and `color` when customized. Colors supplied to `create()` or `update()` must be six-digit hexadecimal RGB
strings such as `#2563eb` or blank. Hex digits can be uppercase or lowercase on input and are stored in lowercase.
Omit either field during an update to keep its current value, or pass an empty or whitespace-only string to clear it.

```js
await profiles.create({id: "work", label: "Work", icon: "x-settings", color: "#2563eb"});
await profiles.update("work", {color: ""});
```

The application-wide registry uses `indexedDBName("profiles", basePath)` with schema version 3 and one `profiles` object store,
keyed inline by `id`. Records hold display metadata and, when needed, private cleanup state and previously used custom log names.
An IndexedDB read/write transaction creates Default only if absent, so concurrent startups cannot overwrite its metadata.
New profiles have UTC `createdAt` and `modifiedAt` timestamps. Saving an edit updates `modifiedAt`; startup admission records
`lastUsedAt` separately. The version 1 upgrade sets unrecorded dates to `null` and preserves cleanup state and custom log ownership.
The version 3 upgrade preserves existing records and storage names.

The registry treats the former built-in CSS color on existing Default records as absent. The next ordinary write of that record
omits the old value; existing hexadecimal colors are unchanged. This does not require a database version change or a bulk rewrite.
Existing records with a stored `revision` remain readable, but new runtimes neither expose nor advance it. Older V0 runtimes required
`revision` and may reject new records or records upgraded from version 1 by the new runtime. Close older tabs before using the updated
runtime; mixed-generation use and downgrading are not supported. Existing profile-owned data retains the same storage names.

After the host selects the framework generation, the versioned Bootstrap opens the registry and admits a Profile before reading installed
modules or composing the application. Admission tries these choices in order.

1. The remembered tab profile in Session Storage.
2. The last active profile in Local Storage.
3. Default.

Both selection keys are scoped to the normalized, escaped application mount and have no profile suffix. They store only the profile ID.
The tab key is unchanged; old Local Storage entries using the same name are ignored and are not migrated.

| Storage | Helper | Root | `/admin/` |
| --- | --- | --- | --- |
| Session Storage | `tabProfileKey(basePath)` | `xshell-profile` | `/admin:xshell-profile` |
| Local Storage | `lastActiveProfileKey(basePath)` | `xshell-profile-last-active` | `/admin:xshell-profile-last-active` |

Profiles records the runtime's active ID when initialization finishes in a visible, focused document, when its window receives focus,
and on trusted `pointerdown` and `keydown` events captured before native link activation. Hidden or unfocused documents cannot record activity.
Activity does not change the tab selection or the navigation URL.

Missing, malformed, deleting, or retired choices are skipped. Startup replaces an unusable tab selection only after another profile
has been admitted. Access to the last active entry is best effort, but registry failures, corrupt records, admission failures, and
inaccessible Session Storage stop initialization instead of opening a different environment.

Bootstrap remembers the admitted ID in Session Storage and passes the admitted context to the runtime outside effective configuration.
Runtime Profiles adopts that identity before Logger, module controllers, Navigation and other profile-aware consumers. Existing tabs retain
their remembered profile on reload. New tabs, including independently opened tabs, can inherit the last active profile regardless of how
much time has elapsed. This is best-effort inheritance from a shared value, not guaranteed identification of the tab that opened a link.
Browser duplication or an opener may copy initial Session Storage, which takes precedence; later changes are independent.
Closed-tab and session restoration follow browser behavior.

A switch writes only the tab selection and does not reload if Session Storage cannot retain it. The menu disables switching while awaiting
confirmation or selection; direct calls cannot overwrite the first pending selection. Last active still changes only with foreground activity,
including successful runtime initialization in the reloaded tab. Metadata can refresh in another tab without changing its runtime profile.

## Storage scope and compatibility

`xshell/utils/storage-names.js` defines the IndexedDB and OPFS names, tab and last-active keys, and profile lifecycle lock names.
It uses `normalizeUrlPrefix()` from `xshell/utils/urls.js` without resolving runtime Services. The self-contained framework Bootstrap
inlines the naming rules needed for early admission. The runtime uses the packaged naming module. Optional module keys remain defined
by `xshell/utils/module.js`.

Database names follow `[application-path:]xshell-{service}[@{profile-id}]`. The application prefix uses the normalized mount pathname
without its trailing slash, followed by `:`. A root mount omits this prefix. Default omits the `@profile-id` suffix, as does the
application-wide registry shared by all profiles at the mount.

| Resource | Root, Default | Root, `work` | `/admin/`, Default | `/admin/`, `work` |
| --- | --- | --- | --- | --- |
| Profiles registry | `xshell-profiles` | Shared | `/admin:xshell-profiles` | Shared |
| Preferences | `xshell-preferences` | `xshell-preferences@work` | `/admin:xshell-preferences` | `/admin:xshell-preferences@work` |
| Accounts | `xshell-accounts` | `xshell-accounts@work` | `/admin:xshell-accounts` | `/admin:xshell-accounts@work` |
| Logs | `xshell-logs` | `xshell-logs@work` | `/admin:xshell-logs` | `/admin:xshell-logs@work` |
| OPFS directory | `xshell-opfs` | `xshell-opfs@work` | `%2Fadmin:xshell-opfs` | `%2Fadmin:xshell-opfs@work` |

Only the pathname of a full application URL participates in the name. Origins, query strings, and fragments are ignored.
Mount paths retain their slashes and hyphens, so `/apps/demo` and `/apps-demo` remain distinct. The path escapes percent signs as `%25`,
colons as `%3A`, and at signs as `%40`. This keeps `/a@b/` (prefix `/a%40b`) distinct from `/a%40b/` (prefix `/a%2540b`).
Service identifiers must be nonblank and may not contain `/`, `:`, or `@`.

Every Profile-scoped IndexedDB database created by an XShell service or module must use `indexedDBName(service, basePath, profileId)`.
It supplies the canonical application namespace and appends the exact `@<profile-id>` suffix for named Profiles. Default omits the suffix.
Profiles discovers databases from the browser catalog by name, including databases left by uninstalled modules. The unsuffixed Profiles registry
is shared within its application mount. Service Worker state is also shared. At the root mount, names that overlap the Service Worker's
database namespace are reserved for that infrastructure and excluded from Default ownership.

OPFS uses one directory immediately below the origin's root. Its name follows `[application-path:]xshell-opfs[@{profile-id}]`.
The mount uses the same normalization and namespace escaping as IndexedDB, but also escapes separators and unsafe filename characters
to fit one path segment. Work at `/apps/demo/` uses `%2Fapps%2Fdemo:xshell-opfs@work`; at `/apps%2Fdemo/` it uses
`%2Fapps%252Fdemo:xshell-opfs@work`. Existing URL escapes are not decoded. Only the immutable ID participates, never display metadata.
The [OPFS provider](130-filesystems.md) still uses `opfs:` and logical root `/`. It creates the directory on first use if writable,
not at bootstrap, profile creation, or listing. Read-only access never creates it. Legacy origin-root files are not moved, copied,
scanned for migration, or removed, and are no longer visible through the normal provider.

Earlier browser authentication generations left databases with service names `identities`, `vault`, and `x-identity`. Discovery recognizes
exactly owned historical databases for inspection and explicit Profile deletion. Startup leaves those databases in place.
Historical custom log databases are not renamed, merged, or deleted on update. A canonical name such as `:logs:/admin:xshell-logs:custom@work`
identifies an owned named-Profile store by the exact historical application namespace, escaped resource name, and Profile suffix.
Discovery works without historical `logNames` metadata. The registry continues to accept that metadata for compatibility. Raw historical
Default custom log names are unclassified.
See [Persistent logging](150-logging.md) for logging and how to inspect historical records.

| Resource | Scope |
| --- | --- |
| Profiles registry and last active ID | Application mount, shared by its profiles |
| Remembered tab profile ID | Browser tab and application mount |
| User-installed module selection | Application mount, root module ID, and profile ID; Default keeps the old application key |
| Preferences, appearance, layout state | Active profile |
| Account metadata, protected resource ownership, and Account events | Application mount and active Profile |
| Language and shortcuts | No existing user persistence to migrate or isolate; configured languages and shortcut declarations remain application configuration |
| Accounts Vault authentication, session, and worker | Application mount, active Profile and applicable storage generation |
| Historical browser authentication databases | Original application mount and Profile |
| User-created Filesystem registrations | Active profile through Preferences |
| Persistent IndexedDB logs and matching notifications | Application mount and active profile |
| Files written through the XShell OPFS provider | Application mount and active profile |
| Legacy or unrelated origin-root files, remote and external files, server-managed temporary files | Not owned by Profiles |
| Service Worker registration/state, downloaded package ZIPs and Cache Storage | Shared framework infrastructure; not duplicated per profile |
| Browser permissions, authenticator credentials, storage policy and quota | Browser-managed |
| Storage diagnostics and Page lifecycle demo session storage | Origin diagnostics and demo-only state, not managed by Profiles |

Core language switching is still a placeholder, and the Keyboard Shortcuts Page is diagnostic. This feature does not introduce new
language or shortcut customization. Module-specific settings stored through Preferences are automatically profile-local.

Preferences keeps its API, record format, transaction revisions, and local Bus events. The [Accounts worker](105-accounts.md#trust-boundary)
uses the Profiles admission and incarnation rules. Its writer lock is scoped to the Accounts database. Worker names also include the physical
script generation. Each Profile has its own Vault authentication state, key, and expiration.

## Estimated storage size

**Preferences → Profiles** shows the profile list while it estimates sizes, with at most two scans running at once. A row shows its
size as soon as its scan finishes. New profiles are estimated as they appear. Reopen the Page to recalculate all sizes.
Empty or missing owned databases and OPFS directories contribute zero.
A **partial** result displays the bytes that could be measured. **Unavailable** means the incomplete scan had no measurable bytes, such
as when the browser could not enumerate databases. Estimates stay on the Page.

The estimate includes all existing Profile-owned databases, including historical authentication stores and named-Profile custom log databases.
Profiles applies the same ownership rule during removal. The estimate excludes shared databases, raw historical Default custom logs, Web Storage including
module selections, other apps and profiles, packages, Service Worker and Cache Storage data, unrelated and external files, and browser-managed
credentials. Accounts Vault storage is measured from its stored encrypted records and can remain locked.

The scan sums logical primary-key and value bytes from readonly IndexedDB cursors. It counts UTF-8 bytes for strings and property names,
8 bytes for numbers and Dates, 1 for booleans, and 4 for null or undefined. BigInts use their decimal text size and regular expressions
use their source and flags. Arrays contribute their present properties, and Maps and Sets contribute their entries. Binary buffers
contribute their byte length, with shared backing buffers counted once per record graph. Blobs and Files contribute their payload
sizes. Reference tracking handles sharing and cycles within each value. Unsupported values can yield partial estimates.

Profiles adds the logical payload sizes of files recursively enumerated under the exact owned OPFS directory. The scan reads file
metadata and leaves missing storage untouched. Cancellation stops between native operations. Inaccessible files or directories can
make the combined result partial or unavailable.

The scan waits for pending IndexedDB opens, including temporarily blocked opens, until they finish or the scan is canceled.
It scans all records in batches, yields between short transactions, and closes database
connections on cancellation or when removal or a schema change asks for them to close. Different batches and databases may reflect
different moments if records change. The service discards a result if the Profile was removed or its ID was reused during the scan.
Logical bytes omit indexes, engine overhead, and compression and cannot predict disk usage, quota consumption, or space recovered by deleting a profile.

## Storage diagnostics

**Preferences → Storage** inventories the whole origin. Each profile of the current application mount has its own list under its label and
immutable ID, with the active profile first. A profile pending removal is marked **Removal incomplete**. The Page applies the same IndexedDB
ownership rule as estimation and removal and attributes OPFS root directories by exact name. Optional module selections are grouped by their
mount, root module ID, and profile ID. Each profile's logical subtotal reuses its measured rows, including module selections. A subtotal
is marked partial if sizes are missing or an owned resource catalog could not be fully read.

The Profiles registry and last active profile are shared within the application mount. The current tab's remembered profile is also
application-scoped. Session Storage diagnostics cover only this tab. Shared application storage, shared origin storage, and unclassified
storage each have their own list. Each list heading shows its logical subtotal, including whether the measurement is partial or unavailable.
Shared origin storage shows cache names and visible cookie totals. The cache API can create a missing cache
when opening it, so read-only inventory reports cache names with size and entry count
unavailable. Cookie totals exclude HttpOnly or otherwise inaccessible cookies. Unrelated databases, unrecognized root entries and Web Storage,
and resources from other mounts or retired profiles remain visible under **Other or unclassified storage**.

Browser-reported usage, quota, and persistence describe the entire origin. Logical subtotals measure approximate IndexedDB payloads,
OPFS file sizes, and UTF-16 Web Storage payloads. Browser overhead and different storage representations account for differences from
the browser's usage figure. The Page uses read-only scans and creates no stores. For historical authentication stores it uses non-queueing
reads and reports unavailable or partial data if maintenance intervenes. Accounts Vault can stay locked. The Page shows counts and storage
sizes while keeping record contents and resource ownership private. Refreshing or leaving the Page cancels the previous scan.

## Resetting Vault within a profile

In [Accounts Vault](105-accounts.md#vault-and-events), **Reset vault** clears confidential resources and authentication registrations for the
active Profile. Published Account metadata, Preferences, logs, module choices, Filesystems, and OPFS stay available. Reset uses shared
Profile admission where applicable and acquires the Accounts writer lock before clearing records. Profile creation leaves Accounts stores untouched.

**Remove Profile** retires a selected non-default Profile and cleans up all its explicitly owned storage using the procedure below.

## Removing a profile

Default and the active profile cannot be removed. Non-default profiles require Web Locks: every participating document holds shared
profile admission until the browser discards it, including while it can return from the back-forward cache. An attempted removal
fails if any such document still holds admission. Close the other tabs using the profile and retry. The browser may need to discard
a history entry that still holds a lock. Removal also requires the capabilities used by
[cooperative IndexedDB maintenance](../60-adr/0009-cooperative-indexeddb-maintenance.md).

After confirmation, removal takes exclusive Profile admission, marks the Profile deleting, and enumerates its databases. The Accounts worker
uses Profile admission and the deleting record to cancel and settle work. Storage maintenance drains native users before deleting owned databases.
It retains the older Vault generation and Identity admission locks solely so older tabs and workers can release native resources during cleanup.
Preparation failure leaves the stores pending for another attempt. Removal can delete historical databases only when their exact names are owned
by the Profile. Core also removes the owned OPFS directory, including when the Filesystems module is absent.
A missing directory is a successful no-op. Unavailable or inaccessible OPFS keeps removal incomplete. Shared data, other profiles'
storage, unrelated origin files, browser credentials, and the registry itself are not deleted.
Cleanup also removes all committed and pending module selections owned by the profile at this mount, across all root module IDs.
It does not evict shared ZIPs or mappings. A saved selection or an operation that still uses the ID may target a recreated profile.

A blocked IndexedDB deletion cannot be canceled. XShell reports pending removal and keeps the admission and cleanup locks while the native
requests remain unresolved and the removing document stays alive. The deleting record denies new admission. Close DevTools or tabs that hold
the affected connections open. **Incomplete removals** offers a retry if cleanup was interrupted or partially failed.
Closing the removing tab releases its locks. The committed deleting record still blocks admission and ID reuse until another tab finishes cleanup.
Removal re-enumerates databases under the same locks and retires the Profile only after a successful catalog read confirms that no owned databases
remain. Completed removals retain only a private retirement marker. Creation can replace that marker and reuse the ID once cleanup has finished.
Participating documents hold shared admission while their provider can access its files, so exclusive removal cannot race with their
operations. Cooperative locks do not control arbitrary same-origin code or older runtimes; those clients can access or recreate
directories directly. Other software that opens a profile-owned database can still block removal. Profiles do not provide separate browser quotas.
