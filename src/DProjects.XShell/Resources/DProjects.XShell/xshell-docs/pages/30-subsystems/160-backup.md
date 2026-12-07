# Backup & Restore

`x-backup` provides **encrypted backup and restoration of XShell application configuration**. It covers **Preferences** (application settings)
and **Vault** (encrypted records such as Secrets, Keys, Certificates, Identities, and Connections). Application databases, logs, Local Storage,
Session Storage, Cache Storage, OPFS, and Storage Buckets are outside its scope. The module is optional: include it in the root module's repository
dependencies.

```jsonc
"dependencies": {
    "x-backup": "module:x-backup:latest"
}
```

The backup and passwords stay in the browser. The current application's mount, origin, and browser storage partition determine which configuration
is available to export and where restored configuration is written.
[Modules](../10-architecture/30-modules.md) · [Packaging](../10-architecture/50-packaging.md)

The legacy module only supports the [default profile](170-profiles.md). XShell checks the destination's effective module composition at startup.
You can switch from Default with Backup to a profile without it. A non-default profile cannot start with Backup, so its commands and Service
cannot operate on Default storage from another active profile. Backup does not include the Profiles registry.

## Preferences workflow

Open **Preferences → Backup & Restore**. In **Create backup**, both available resources are selected initially; deselect anything you don't want
to include. Enter and confirm a long, unique passphrase, then download the timestamped encrypted `.xbackup` file. The passphrase cannot be recovered.
New archives use ZIP STORE. Older v1 archives that use ZIP DEFLATE can still be imported in browsers that support raw DEFLATE decoding.

In **Restore backup**, choose a file and enter its passphrase to inspect it. Inspection shows which resources can be restored and whether each
would create or replace configuration. It does not write or reserve the destination. Select the resources explicitly, authorize restoring them
into the current application, and re-enter the passphrase. Review the report and reload the application if any configuration changed. Vault
session invalidation happens before the restore and does not depend on reloading.

### Safety backup

Restoration replaces the selected resources rather than merging their data. If you need the current configuration, use **Back up current
configuration first** to open the normal export Page. Download the encrypted archive and verify it was saved before returning to restore.
The browser does not confirm that a download was saved. No maintenance locks are held while you decide what to restore or while you save a file.
The separate backup may not reflect the exact state immediately before replacement; there is no automatic rollback.

### Destination mapping

For recognized sources, Preferences and Vault restore to the current application's corresponding databases. The legacy archive reader recognizes
root source names `xshell-preferences` and `xshell-vault`. Non-root source database names are unsupported, including at the same mount.
Source identities and ZIP entry paths are preserved. The archive cannot choose a destination. Existing destinations must match the source schema
version and layout. Authentication and schema validation do not establish provenance or validate all application-specific record semantics.
Only restore archives you trust.

## Service and Commands

Resolve the singleton with `services.resolve("backup")`. All operations are asynchronous:

| Method | Result |
| --- | --- |
| `list({signal}?)` | `{resources}` with `id`, `label`, `available`, and an optional `reason` for each of the two supported resources. Does not open databases. |
| `export({resources, password, signal?, onProgress?})` | `{file: Blob, filename}`; the Blob is encrypted. |
| `inspect(file, {password, signal?, onProgress?})` | `{version, createdAt, resources, maintenanceAvailable, warnings}`. Each resource has `id`, `label`, `restorable`, and either `mode` (`"create"` or `"replace"`) or a reason. Unsupported legacy resources have `id: null` and cannot be selected. |
| `restore(file, {resources, password, authorizeReplacement: true, signal?, onProgress?})` | `{resources, warnings, canceled, reloadRequired}`. Each resource has its logical ID and label, status, whether it was modified, and a reason if applicable. |
| `lastRestoreReport()` | A copy of the last report in this application session that modified configuration, or `null`. It survives Page closure, not application reload. |

`file` is a local `File` or `Blob`. Select one or both distinct logical IDs: `"preferences"` and `"vault"`. `authorizeReplacement: true` only
authorizes the operation; the Service verifies readiness itself. Pass an `AbortSignal` for cooperative cancellation. Progress callbacks receive
`{stage, value, max}` with `value: null` for indeterminate work. The Service emits a local `backup:restored` Bus event with
`{reloadRequired: true}` after releasing maintenance locks if any resource changed.

Use [Commands](90-commands.md) for Task-backed execution:

- `x-backup.export`: `resources`, `takePassword`, and optional `onDownload({filename, expiresAt})`. The result is a `blob-url`. The caller should
  revoke it when done; the Command also revokes it on cancellation or after five minutes. The Page revokes it on exit or a new export and hides the
  link at expiry.
- `x-backup.import`: `file`, `resources`, `takePassword`, `authorizeReplacement`, and required `onReport`. The callback receives the report even
  if cancellation causes [`getResult()`](80-tasks.md) to reject. Failure or cancellation before destination work can reject without a report.

`takePassword` is a one-shot function, not a string argument. Clear its captured secret on consumption and if execution never starts.
The Pages use native password controls and keep secrets out of reactive state, navigation, Task output and datafield event details.
Neither the module nor JavaScript guarantees zeroization of strings or browser memory.

## Storage maintenance

A restore that could write requires Web Locks, BroadcastChannel, AbortSignal timeouts and IndexedDB enumeration in a supported
browser context. The Service serializes restores in the browser storage partition and takes exclusive locks on the affected database
names. Preferences holds a shared lock from before opening IndexedDB until transaction completion or abort. An idle Preferences connection
can remain open: it has no cached records and cannot issue a transaction during maintenance. Running and newly opened tabs use the same lock.

Vault holds its database lock for the entire SharedWorker generation. BroadcastChannel requests shutdown; only the exclusive lock grant
confirms the barrier. The worker stops admitting requests, disconnects clients, cancels interactions and drains startup and admitted work.
It then discards its session and closes storage before relinquishing ownership. New requests during maintenance may fail to connect;
afterward the next generation starts from the restored metadata without inheriting the old authentication state. It requires fresh
authentication for protected operations. This is safe even if a different tab had kept the old worker alive.

Preparation can be canceled and times out after five seconds if participating owners do not release their locks. The Service refuses
writes if coordination is unavailable. A failed or canceled preparation can still end a Vault session if shutdown was requested;
the next operation can reconnect once the worker stops. An older Vault worker holds the same lock but cannot acknowledge maintenance.
Close older tabs, wait for their workers to stop or restart the browser, then retry. Older Preferences code and arbitrary same-origin
scripts are **not** fenced by these locks: close older XShell tabs and stop nonparticipating writers before trying a restore. If they
cannot be stopped, use another browser profile. There is no origin-wide guarantee or browser API to identify every IndexedDB consumer.

See [ADR-0009: Cooperative IndexedDB Maintenance](../60-adr/0009-cooperative-indexeddb-maintenance.md).

## Replacement and partial completion

- **IndexedDB:** Existing databases are replaced only when the version, stores, key paths, auto-increment flags and indexes exactly
  match. All stores are cleared and repopulated in one read-write transaction. A missing database is created and populated in one
  version-change transaction at the original version. Success means the transaction committed. An incompatible database is skipped
  with no changes. The module never issues `deleteDatabase()`: a blocked deletion cannot be withdrawn. A blocked or expired open is
  guarded so a late upgrade is aborted and a late connection is closed. Work can also abort on concurrent version changes.
- Supported payloads are validated before maintenance; selected destinations are checked again under the barrier before the first write.
  Unsupported and incompatible resources are skipped; origin-wide quota estimates are advisory.
- Cancellation stops new work and requests abort for an active transaction. Maintenance does not release until it actually commits or
  aborts. Completed commits stay committed, including when cancellation arrives too late. Results are reported per database;
  multiple databases are not one atomic restore. `reloadRequired` means at least one destination changed. Leaving the Restore Page requests
  cancellation. The report remains accessible from Backup & Restore if any write committed. There is no automatic reload.

IndexedDB exposes auto-increment configuration, not the current internal key-generator state. A recreated store derives its counter
from restored keys. A transactional replacement keeps the destination counter, which may have advanced further. Neither path promises
the same next generated key as on the source.

### Vault and authentication portability

Vault backups use schema version 3 with ownership-aware Secrets, Keys, and Certificates, plus encrypted Vault Identities and their
existing Connections. Restore validates layouts, record structure, scope consistency, and per-scope uniqueness before writing. It preserves
the exact ciphertext, UUIDs, and `null` ownership. The archive validator checks structure and the Vault worker authenticates encrypted ownership
when the restored Vault is used. Earlier layouts are incompatible.

Configuration backups do not include the independent Identity registry. An associated resource restored without its original Identity retains
its UUID association and remains unusable through normal scoped access. All-owner inventory fails explicitly when it encounters an authenticated
orphan. Legacy encrypted Vault Identities and their Connections travel together in the supported Vault archive.

Vault replacement stops and drains the current worker and holds the exclusive Vault database lock throughout replacement. Subsequent
authentication uses the restored records. Future Identity-only restoration requires invalidation of dependent Vault generations and stale
Identity handles even when the Vault database is left in place.

Vault export and restore copy the password wrapper, including exact KDF parameters, salt, IV, and ciphertext, without deriving a Vault password
key or rewriting its protection. Vault validates the stored KDF when authenticating after restore. A backup with a supported nondefault
PBKDF2 count can be restored and unlocked with its original master password in a compatible XShell build. Older builds that require exactly
600,000 iterations may fail to authenticate it. This is separate from the KDF used to encrypt the backup file itself.

A supported archive can contain Preferences entries or Vault Secrets from the retired Identity module. Restoring those records does not reactivate
the old authentication runtime, migrate registrations, or clean up legacy data. The separate historical key database is not a supported export
or restore resource. See [Legacy registrations](70-identity.md#legacy-registrations).

The core [Vault](100-vault.md) stores encrypted records and key material in IndexedDB and uses a SharedWorker that can keep the database
open while an application is active. The backup module does not interpret or re-encrypt its records. Chromium integration verifies
that an ordinary database backup can be restored in a separate clean profile or into an already-unlocked Vault with different key material.
After replacement, the old session is unusable; the source master password unlocks the restored records. This is separate from the optional
`x-vault` Filesystems filter module. WebAuthn private credentials are not exportable. Restored passkey metadata and other browser-bound
references do not guarantee authentication in another browser. A live worker session is never part of a backup. A database containing unsupported values (including `CryptoKey`) fails export rather than omitting them.

## File format, version 1

### Encrypted envelope

All integer fields in the envelope are big-endian. The fixed header is the AES-GCM additional authenticated data:

| Offset | Bytes | Value |
| ---: | ---: | --- |
| 0 | 8 | ASCII `XBACKUP` followed by NUL |
| 8 | 1 | Envelope version `1` |
| 9 | 1 | KDF ID `1`: PBKDF2-SHA-256 |
| 10 | 1 | Cipher ID `1`: AES-256-GCM |
| 11 | 1 | Reserved, `0` |
| 12 | 4 | `600000` iterations, the only accepted count in envelope v1 |
| 16 | 16 | Fresh cryptographically random salt |
| 32 | 12 | Fresh cryptographically random nonce |
| 44 | variable | Ciphertext of the complete ZIP followed by the 16-byte authentication tag |

The password is encoded as UTF-16BE code units without normalization or BOM, from 1 to 1024 code units. Use a long, unique passphrase:
a stolen archive is subject to offline guesses. The derived key is non-extractable. Web Crypto in a secure context is required.
Header and size checks occur before PBKDF2. Authentication completes before anything is unpacked. Wrong passwords and tampering are
rejected without writes. No password, plaintext ZIP or temporary payload is persisted. Keep the local file secure even though it is encrypted.

### ZIP and manifest

The decrypted ZIP contains `manifest.json` and one directory per selected IndexedDB database with
`default/indexeddb/<name>/schema.json` and `default/indexeddb/<name>/stores/<name>.cbor`. A name segment is `n` followed by four
lowercase hex digits per UTF-16 code unit. Thus every string is reversible, even an empty name or one containing path separators.

The manifest uses `format: "xshell-backup"`, `version: 1`, an ISO UTC `createdAt`, and `compatibility` identifying the scope and
lack of cross-resource atomicity and credential portability. Each resource identifies its technology, container, exact name, stable ID,
serialization version, record count, and ordered entry references `{path, size}`. Entry paths must be safe and referenced exactly once.
The reader checks ZIP header consistency, lengths, CRCs and compression output. Older v1 archives can contain other resources, such as
Local Storage. Inspection marks those resources outside the restore scope and checks record counts for the supported payloads.

The classic ZIP profile uses STORE or standard raw DEFLATE, with local sizes and checksums already present. New archives use STORE.
The reader still accepts raw DEFLATE in existing v1 archives. ZIP STORE removes only the raw-DEFLATE dependency;
it does not replace Web Crypto, IndexedDB, or the restore coordination capabilities. A compressed archive in a browser without
raw DEFLATE reports a capability error rather than a password error. The format does not support ZIP64, ZIP comments, extra fields or data descriptors.
This archive is unrelated to XShell module package ZIPs.

### IndexedDB serialization profile

The JSON schema stores the database name and version, stores, `keyPath`, `autoIncrement`, indexes, and their `unique` and `multiEntry`
settings. Each store has a record count and a CBOR sequence. An empty store has a zero-byte sequence. Each sequence item represents
`{key, value}` with an independent primary key. The reader checks compound keys, inline-key equality, uniqueness and primary key order
before restoration.

Each CBOR item is `[root, nodes]` using definite-length arrays, byte strings, unsigned integers, binary64 and CBOR simple values.
A token is a scalar, UTF-16BE byte string, `[null, decimalBigIntAsBytes]` or a reference `[nodeIndex]`. Each node is one of:

| Tag | Node operands |
| ---: | --- |
| 0 | Object entries: array of `[propertyNameBytes, token]` pairs |
| 1 | Sparse array length and entries as above |
| 2 | Date milliseconds, or NaN for an invalid Date |
| 3 | ArrayBuffer bytes |
| 4 | View type ID, buffer reference, byte offset, and element count (byte length for DataView) |
| 5 | Map entries: array of `[keyToken, valueToken]` pairs |
| 6 | Set items: array of tokens |
| 7 | RegExp source and flags as byte strings |
| 8 | Blob bytes and media type as a byte string |
| 9 | File bytes, media type and name as byte strings, and last-modified milliseconds |

View type IDs start at zero in this order: DataView, Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array, Int32Array,
Uint32Array, Float32Array, Float64Array, BigInt64Array, BigUint64Array, Float16Array. The destination must support the view type.
Object properties are created as own data properties, never assigned through a prototype. Cycles, shared references and shared
view buffers are preserved within an individual stored record. Separate IndexedDB records are already independent structured clones.
The profile preserves NaN, infinities and negative zero as values. It does not preserve custom prototypes, accessors, RegExp
`lastIndex` (which IndexedDB does not retain), shared or resizable buffers, CryptoKeys, filesystem handles or other host types.

### Bounds and compatibility

Limits are 64 MiB compressed ZIP (plus envelope/tag), 64 MiB total expanded data, 32 MiB per binary entry, 2 MiB per JSON entry,
1,024 archive entries, 256 manifest resources and 100,000 records. New exports can select up to two databases. Database, store and index names
are bounded to 255 UTF-16 code units. In addition to byte limits, export and decoding bound graph depth (128), total CBOR atoms (2 million),
atoms per record (200,000), allocated graph nodes (200,000), object/collection entries (500,000), aggregate declared array slots (2 million)
and aggregate BigInt digits (1 million). Compound keys, repeated index/key-path work and binary/view ranges are validated and bounded.
These bounds protect against authenticated but hostile data, including tiny payloads that declare many large sparse arrays.

The v1 envelope and schema/graph encoding are unchanged; older archives that exceed the new resource budgets can be refused. The
process remains in-memory and can use multiple times the archive size. Snapshots use one read-only transaction per database and read Blob
bytes after that transaction finishes. Do not assume identical support for native types, storage APIs or quotas across browsers or contexts.
