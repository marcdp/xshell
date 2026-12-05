# Backup & Restore

`x-backup` exports the current XShell application's **Preferences** and **Vault** to password-encrypted `.xbackup` files. Each is a selectable
IndexedDB database. The backup includes stored preference values and encrypted Vault records, such as secrets, keys and connections.
Application databases, logs, Local Storage and files are outside this scope. Include the optional module in the root module's repository
dependencies.

```jsonc
"dependencies": {
    "x-backup": "module:x-backup:latest"
}
```

Discovery lists only configuration databases for the current application's mount. The current origin and browser storage partition are
the destination. Each source and proposed destination is shown independently. The backup and passwords stay in the browser.
[Modules](../10-architecture/30-modules.md) · [Packaging](../10-architecture/50-packaging.md)

## Preferences workflow

Open **Preferences → Backup & Restore**. In **Create backup**, select Preferences, Vault, or both. Enter and confirm a long, unique
backup passphrase (for example, several randomly chosen words). The short-passphrase hint does not enforce a new password rule;
existing archives with short passwords remain readable. By default, export uses native DEFLATE where available and beneficial.
Select **Use ZIP STORE for maximum compatibility** if the destination browser may lack raw DEFLATE. Download the timestamped encrypted
file when the Task finishes. Keep the password somewhere safe: the module cannot recover it.

In **Restore backup**, choose the file and enter its password for inspection. The Page shows counts, sizes, source identities and
proposed destination identities. It distinguishes creating a database, replacing an existing one and resources that cannot be restored.
Inspection does not return records or reserve the destination. Select resources explicitly, approve any cross-mount mappings,
authorize replacement and re-enter the archive password. Reload after reviewing the report to refresh views that may still display old data.
Vault session invalidation is handled before restore and does not depend on reloading.

### Safety backup

**Create a safety backup before restoring** is enabled by default on the Page. You can explicitly turn it off. If a selected, compatible
destination already exists, enter and confirm a separate safety archive password. Restore acquires maintenance protection and then reads
only the existing destinations it is about to replace. New databases are not included. The encrypted ZIP STORE safety file uses the same
v1 format and ordinary storage provider as export.

Download the safety file and verify that it was actually saved, then confirm in the Page. The browser does not report successful
downloads to the Page. Selected consumers remain paused between snapshot and replacement. If saving is declined, times out after two
minutes, or the backup fails, nothing is replaced. Cancel or retry with a valid password or an explicit opt-out. A saved safety file can
be restored manually; there is no automatic rollback. Its exact recovery-point guarantee applies to participating consumers only.

### Destination mapping

Same-mount resources retain their original target. On a different mount, only a canonical Preferences name can map to local Preferences,
and only a canonical Vault name can map to local Vault. The source schema must match a supported core storage layout. Existing
destinations must also match the source version and schema. Explicit approval names the already-proposed local destination ID;
the archive cannot grant authority to write to another name. Duplicate targets and attempts to retarget an entry are rejected.
Source manifest identities and entry paths are never rewritten. Authentication does not establish archive provenance: use archives you trust.

## Service and Commands

Resolve the singleton with `services.resolve("backup")`. All operations are asynchronous:

| Method | Result |
| --- | --- |
| `list({signal}?)` | `{resources, capabilities, warnings}`. Does not open IndexedDB databases. |
| `export({resources, password, compression?, signal?, onProgress?})` | `{file: Blob, filename, resources, warnings}`; the Blob is encrypted. Compression is `"auto"` (default) or `"store"`. |
| `inspect(file, {password, signal?, onProgress?})` | `{version, createdAt, resources, maintenanceAvailable, warnings}`. A resource includes its own identity, counts, proposed `destination`, `mappingRequired`, and the tentative compatibility result. |
| `restore(file, {resources, password, authorizeReplacement: true, mappings?, safetyBackup?, signal?, onProgress?})` | `{resources, warnings, canceled, reloadRequired}`. Each resource identifies the source, destination and write outcome. |
| `lastRestoreReport()` | A copy of the last report in this application session that modified storage, or `null`. It survives Page closure, not application reload. |

`file` is a local `File` or `Blob`. `resources` is a nonempty array of distinct IDs from discovery or inspection. IDs use
`indexeddb/default/<encoded-name>` and `container: null`. For cross-mount restore pass `mappings: {[sourceId]: destinationId}`
for selected resources. `authorizeReplacement: true` only authorizes the operation; it does not establish readiness. Legacy
`quiescent` is ignored. For a safety backup pass `{takePassword, save}` as `safetyBackup`; the Service calls `save({file, filename}, signal)`
with an encrypted Blob and requires `true` after saving or explicit user confirmation. `false` or omission opts out for programmatic
callers (including older callers). Password callbacks must be one-shot; no callback runs when no compatible existing target needs a backup.

Progress is `{stage, value, max}` with `value: null` for indeterminate work. Stages include preparation, safety backup, waiting for save,
and restoring. Use an `AbortSignal` for cooperative cancellation, including from progress callbacks. A local `backup:restored` Bus event
with `{reloadRequired: true}` is emitted after maintenance releases if any resource changed; retrieve the report from the Service.

Use [Commands](90-commands.md) for Task-backed execution:

- `x-backup.export`: arguments `resources`, `takePassword`, optional `compression` and `onDownload({filename, expiresAt})`. The result
  stays a `blob-url`. The caller should revoke it when done; the Command also revokes it on cancellation or after five minutes. The
  Page revokes it when leaving or starting another export and hides the link at expiry.
- `x-backup.import`: arguments `file`, `resources`, `takePassword`, `authorizeReplacement`, required `onReport`, optional `mappings` and
  `safetyBackup`. The deprecated `quiescent` argument is accepted and ignored. The callback receives the report even when a
  partial restore cancels and [`getResult()`](80-tasks.md) rejects. Failure or cancellation before destination work can reject without a report.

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

The classic ZIP profile uses STORE or standard raw DEFLATE, with local sizes and checksums already present. DEFLATE is used when both
native compression and decompression are available and compression saves space. ZIP STORE removes only the raw-DEFLATE dependency;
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
