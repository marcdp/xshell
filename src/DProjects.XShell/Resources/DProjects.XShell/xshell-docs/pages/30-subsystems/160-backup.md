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

Discovery and restoration use the database names for the application's mount path in the current origin and browser storage partition.
An archive from a different mount path can be inspected, with its resources marked outside the scope of restoration. The backup and
password stay in the browser. The UI reports when `indexedDB.databases()` is unavailable. The module uses the usual XShell lifecycle.
[Modules](../10-architecture/30-modules.md) · [Packaging](../10-architecture/50-packaging.md)

## Preferences workflow

Open **Preferences → Backup & Restore**. In **Create backup**, select Preferences, Vault, or both, then enter and confirm an independent
backup password. Download the encrypted file when the Task finishes. Keep the password somewhere safe. The module cannot recover it.
If a selected database contains an unsupported record, the export fails.

In **Restore backup**, choose the file and enter its password to inspect it. The Page shows the creation time, included resources, record
counts, payload sizes and destination compatibility. It does not preview records or change storage during inspection. Select resources
explicitly, confirm replacement and that storage consumers are stopped, and re-enter the password. Read the report before reloading.
Create a separate safety backup first if you need to preserve current data.

Close other tabs and stop application code, workers and other writers that can access the destination. If you cannot do this in the current
app, use a clean browser profile and restore before starting the consumers. The browser has no API to list clients holding a database.
An active consumer can rewrite restored records or continue
using stale in-memory state. Do not resume using restored storage until the application is reloaded.

## Service and Commands

Resolve the singleton with `services.resolve("backup")`. All operations are asynchronous:

| Method | Result |
| --- | --- |
| `list({signal}?)` | `{resources, capabilities, warnings}`. Does not open IndexedDB databases. |
| `export({resources, password, signal?, onProgress?})` | `{file: Blob, filename, resources, warnings}`; the Blob is encrypted. |
| `inspect(file, {password, signal?, onProgress?})` | `{version, createdAt, resources, warnings}`. Each resource contains identity, serialization version, bytes, count and destination compatibility. |
| `restore(file, {resources, password, authorizeReplacement: true, quiescent?, signal?, onProgress?})` | `{resources, warnings, canceled, reloadRequired}`. `quiescent: true` is additionally required for an existing destination. |

`file` is a local `File` or `Blob`. `resources` is a nonempty array of distinct IDs from discovery or inspection. Backed-up resources use
`indexeddb/default/<encoded-name>` and `container: null`. Operation progress is `{stage, value, max}` with `value: null` for indeterminate
work. Use an `AbortSignal` for cooperative cancellation, including from a progress callback.

Use [Commands](90-commands.md) for Task-backed execution:

- `x-backup.export`: arguments `resources` and `takePassword`. Result: a `blob-url` for an encrypted file. The caller should revoke it when
  done; the Command also revokes it on cancellation or after five minutes. The Preferences Page assigns the `.xbackup` filename and revokes
  the URL when leaving the Page or starting another export.
- `x-backup.import`: arguments `file`, `resources`, `takePassword`, `authorizeReplacement`, optional `quiescent`, and required `onReport`.
  The callback receives the report even if the Task is canceled after a resource commits and [`getResult()`](80-tasks.md) rejects. A
  cancellation or failure before any destination work can reject without a report. Otherwise the Command returns the report as its result.

`takePassword` is a one-shot function, not a string argument. Clear its captured secret on consumption and if execution never starts.
The Pages use native password controls so the password does not enter XShell reactive state, navigation parameters or datafield event
details. They clear temporary fields and references. Neither the module nor JavaScript can guarantee zeroization of strings or browser
memory. Task descriptions and output use fixed messages and counts, not data, passwords or filenames.

## Replacement and partial completion

- **IndexedDB:** Existing databases are replaced only when the version, stores, key paths, auto-increment flags and indexes exactly
  match. All stores are cleared and repopulated in one read-write transaction. A missing database is created and populated in one
  version-change transaction at the original version. Success means the transaction committed. An incompatible database is skipped
  with no changes. The module never issues `deleteDatabase()`: a blocked deletion cannot be withdrawn. A blocked or expired open is
  guarded so a late upgrade is aborted and a late connection is closed. Work can also abort on concurrent version changes.
- The module validates supported Preferences and Vault payloads and checks selected destinations before the first write. It skips resources
  outside the application's scope and resources with incompatible schemas or unsupported serialization versions. Origin-wide quota
  estimates are advisory.
- Web Locks, when available, coordinate restores from this module across tabs. Each selected resource reports its status and whether it
  changed the destination. Cancellation stops new work and aborts a live transaction where possible. Any completed transactions stay
  committed. Preferences and Vault are backed up and restored independently. `reloadRequired` means the restore modified a destination.

IndexedDB exposes auto-increment configuration, not the current internal key-generator state. A recreated store derives its counter
from restored keys. A transactional replacement keeps the destination counter, which may have advanced further. Neither path promises
the same next generated key as on the source.

### Vault and authentication portability

The core [Vault](100-vault.md) stores encrypted records and key material in IndexedDB and uses a SharedWorker that can keep the database
open while an application is active. The backup module does not interpret or re-encrypt its records. Chromium integration verifies
that an ordinary database backup restored **before** starting Vault in a separate clean profile can be unlocked with the original
master password and yields usable encrypted records. This is separate from the optional `x-vault` Filesystems filter module.
WebAuthn private credentials are not exportable. Restored passkey metadata, remembered sessions or browser-bound keys do not guarantee
authentication in another browser. A database containing unsupported values (including `CryptoKey`) fails export rather than omitting them.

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
native compression and decompression are available and compression saves space. A browser without raw DEFLATE support can write
STORE backups but cannot open compressed backups. The format does not support ZIP64, ZIP comments, extra fields or data descriptors.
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

Limits in v1 are 64 MiB compressed ZIP (plus envelope/tag), 64 MiB total expanded data, 32 MiB per binary entry, 2 MiB per JSON entry,
1,024 archive entries, 256 manifest resources and 100,000 records. New exports can select up to two databases. Database, store and index names
are bounded to 255 UTF-16 code units. Schema key
paths, compound keys, graph depth and total serialized items also have bounds. The process is in-memory and can use multiple times
the archive size. IndexedDB snapshots use one read-only transaction per database and read Blob bytes after that transaction finishes.
Do not assume the same support for structured-clone types, quotas or storage APIs across browsers; native storage and Vault round trips
are tested in Chromium. Some browsers or partitioned contexts may deny storage access.
