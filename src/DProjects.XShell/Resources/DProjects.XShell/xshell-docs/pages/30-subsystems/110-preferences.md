# Preferences

Use [Preferences → Identities](70-identity.md#identities-in-preferences) for Identity metadata, claims, and resources owned by an individual Identity.
Use [Preferences → Vault](100-vault.md#vault-pages) to manage resources across owners and configure Vault authentication.

Preferences is the Core browser-local key/value service for non-secret application settings. Its implementation is
`xshell/services/preferences/preferences.js`, its contract is `xshell/contracts/preferences.json`, and XShell registers it as `xshell.services.preferences`.
The `x` module opens the global Preferences menu through `page:x:/pages/workspace.js?menu-name=preferences`. To open a specific section,
add its item ID to the [Workspace](10-areas.md#workspace) URL. For example:

```text
page:x:/pages/workspace.js?menu-name=preferences&item=appearance
page:x:/pages/workspace.js?menu-name=preferences&item=i18n
page:x:/pages/workspace.js?menu-name=preferences&item=filesystems
page:x:/pages/workspace.js?menu-name=preferences&item=vault
page:x:/pages/workspace.js?menu-name=preferences&item=modules
page:x:/pages/workspace.js?menu-name=preferences&item=profiles
```

The `profiles` section opens **Manage profiles**. The Profile choices above the Preferences sections switch profiles after confirmation.

The Filesystems section is available when the application includes the `x-filesystem` module.

**Preferences → Appearance** controls theme mode and animations. Both apply immediately. Configure the application accent through
**Color** in the [Profile editor](170-profiles.md). Changes to the active Profile's color appear live. Clearing the color restores
the default blue palette.
**Default** animations use the shared 250ms transition duration. **Reduced** sets that duration to 0ms for UI that uses it.
The X Theme Service stores mode in `xshell.theme` and animations in `xshell.theme.animations` for each profile. The independent
accent preference and its Theme Service methods were removed. The active Profile's color supplies the accent.
The main layout uses `xshell.toggled`, `xshell.dockSrc`, `xshell.dockPosition`, and `xshell.dockSize.*` for menu and dock settings.
These keys store strings. The settings restore asynchronously, and changes made while a read is pending take precedence over the saved value.

## API

`set(key, value, options?)` creates or updates a preference. Names are unique, case-sensitive, nonempty strings. The optional `label` and
`description` metadata is intended for management interfaces; omitted metadata is preserved during updates.

```js
await preferences.set("x-editor:fontSize", 14);
await preferences.set("x-editor:fontSize", 16, {
    label: "Editor Font Size",
    description: "Font size in pixels"
});
```

`get(key, defaultValue?)` returns the stored value rather than the record. The default is returned only when the name is absent, so a stored
`undefined` remains distinct from a missing preference.

```js
const fontSize = await preferences.get("x-editor:fontSize", 14);
```

`list(keyPrefix?)` returns complete records in name order. An omitted or empty prefix lists everything; a nonempty prefix uses the `name` index.
`delete(key)` removes a matching record and succeeds when the name is absent.

```js
const editorPreferences = await preferences.list("x-editor:");
await preferences.delete("x-editor:fontSize");
```

## Change event

After a successful `set()` or deletion of an existing record commits, Preferences emits `preferences:changed` on the XShell Bus:

```js
{name: "x-editor:fontSize", action: "updated"}
```

The action is `added` for a new record, `updated` for an existing record (even when the supplied value is unchanged), or `removed` for a deleted
record. Deleting a missing name and failed or aborted writes emit nothing. The payload contains no stored value. Listeners in the current XShell
runtime can use the event to refresh their views; it does not synchronize other tabs or persist event history.

## Storage model

The Service lazily opens a database at version `1` for the active [profile](170-profiles.md). Default uses `xshell-preferences` at the root,
or `/admin:xshell-preferences` at `/admin` and `/admin/`. Work at that mount uses `/admin:xshell-preferences@work`.
The prefix comes from the normalized pathname of `config.app.basePath`.

Non-default profiles explicitly use their own database name without changing the schema or the Bus event. IndexedDB remains origin-scoped.
The database name prevents accidental collisions between XShell applications at different URL prefixes and profiles, but it
does not establish a security boundary between same-origin code. Changing `config.app.basePath` selects a different database; there is no migration
from the previous or another prefix's database. The database uses the `preferences` object store with `id` as its primary key and a unique `name`
index. A record has this shape:

```js
{
    id: "generated-uuid",
    name: "x-editor:fontSize",
    label: "Editor Font Size",
    description: "Font size in pixels",
    createdAt: "2026-11-17T10:00:00.000Z",
    modifiedAt: "2026-11-17T10:30:00.000Z",
    revision: 2,
    value: 16
}
```

Creation generates the UUID with `crypto.randomUUID()`, defaults `label` to `name` and `description` to an empty string, and starts revision at
one. An update preserves `id`, `name`, and `createdAt`, replaces `value`, updates `modifiedAt`, and increments revision in the same transaction.

## Structured-clone values

Values are written directly to IndexedDB. The service does not use JSON serialization, so the browser can preserve structured-clone values such
as arrays, plain objects, `Map`, `Set`, `Date`, `ArrayBuffer`, typed arrays, `Blob`, `File`, and supported filesystem handles. Unsupported values,
including functions and DOM elements, reject the write and leave an existing record unchanged.

Filesystem handles remain subject to browser support and permission rules. Preferences stores and restores a handle; it does not request,
persist, or manage access permission.

## Scope and durability

IndexedDB data belongs to the browser origin and profile. It is not automatically shared across origins, profiles, devices, or browsers. The
service does not request persistent-storage status, and browsers may evict site data under their storage policies or when the user clears it.
There is no synchronization, deletion tombstone, history, or automatic backup.

Preferences data is **not encrypted**. Use [Vault](100-vault.md) for sensitive values requiring encrypted-at-rest storage and explicit vault
authentication. Vault stores Secrets as JSON values; Preferences is intended for non-sensitive settings and supports native structured-clone
values.
