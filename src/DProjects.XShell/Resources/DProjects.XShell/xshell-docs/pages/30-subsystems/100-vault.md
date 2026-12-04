# Vault

The framework-owned `vault` Service manages four independent entity types in a browser-local encrypted vault:

- **Secrets** store confidential JSON-compatible values.
- **Passkeys** authenticate access to the vault.
- **Keys** store asymmetric cryptographic signing key pairs.
- **Certificates** store original public certificate files and personal certificate containers.

XShell Core registers the Service under `xshell.services.vault`. Its implementation is `xshell/services/vault.js` and its contract is
`xshell/contracts/vault.json`.

Vault uses envelope encryption. Vault creation generates a random 256-bit data encryption key (DEK). The DEK, imported as a non-extractable
AES-GCM key for the active session, encrypts every secret. Each secret record has a fresh random 96-bit IV, authenticated ciphertext containing the
JSON value, and additional authenticated data that binds the ciphertext to its immutable UUID and V2 purpose. Its optional description and custom
label are encrypted independently with fresh IVs and distinct authenticated-data purposes. UUID-bound encryption lets a name change without
decrypting or re-encrypting the value or other encrypted metadata.

Vault initialization requires a master password of at least 15 Unicode code points. Choose a long, unique passphrase. Spaces and Unicode are
accepted without trimming, normalization, or truncation, and no character classes are required. The authentication Page checks the minimum and
password confirmation, and the Service enforces the minimum before starting key derivation. Password unlock and passkey enrollment verify the
supplied password against the existing vault.

PBKDF2-SHA-256 derives a key encryption key (KEK) from the password, a random 128-bit salt, and exactly 600,000 iterations. Vault rejects
unsupported persisted KDF metadata before invoking Web Crypto password derivation. The KEK authenticates and decrypts one password-wrapped copy
of the random DEK. Password recovery remains available when passkeys are added or removed.

During first-time vault creation, the authentication Page offers **Set up a default passkey** when the secure browser context exposes both WebAuthn
credential creation and retrieval. The checkbox is selected by default. After the master-password vault is initialized and the selected **Keep
unlocked** policy is established, the Page automatically attempts enrollment with ID `this-device`, label **This device**, and description
**Use this device to unlock vault**.
The Page retains the initialization password in private controller closure state only for this optional step because
`vault.passkeys.add()` reauthenticates against the master password; it does not expose the password through reactive Page state or the dialog result.

The checkbox can be cleared to finish without enrollment. If automatic registration is cancelled or fails, the initialized vault remains intact
and the Page exposes **Create passkey** for a user-initiated retry and **Not now** to finish without one. A separate click can be necessary in browser
environments that require fresh user activation for `navigator.credentials.create()`. Automatic enrollment is therefore a best-effort convenience,
not a guarantee. The master password remains the permanent recovery method whether or not a passkey is enrolled.

## Lifecycle and API

The Service exposes `vault.secrets`, `vault.passkeys`, `vault.keys`, and `vault.certificates` through getter-only properties. Each API object
is stable and frozen. All four share the Vault Service's authentication lifecycle. A saved API reference always uses the current session.

### Vault lifecycle

Construction remains synchronous while IndexedDB discovery, remembered-session cleanup, and an eligible restoration attempt run asynchronously.
Consumers can use `await vault.ready()` to wait for these steps and read the resulting `uninitialized`, `locked`, or `unlocked` status. Restoration does not derive a
password key or invoke WebAuthn. `restoreSession()` is an idempotent explicit attempt and reports whether it restored access.

```js
await vault.ready();
await vault.initialize({ password });
await vault.unlock({ password });
await vault.unlock({ password, rememberMinutes: 60 });
await vault.unlockWithPasskey(); // browser selection
await vault.unlockWithPasskey({ id: "work-laptop", rememberMinutes: 60 });
await vault.restoreSession();
const status = vault.status;
const expiration = vault.sessionExpiresAt; // ISO 8601 UTC string or null
const { rememberMinutes, maxRememberMinutes, idleLockMinutes, pageUnlock, pageManager } = vault.options;
vault.lock();
```

`lock()` immediately invalidates the session epoch, clears the active DEK reference, revokes the current tab's remembered material, and aborts
active IndexedDB writes. Operations verify the epoch after asynchronous cryptographic, WebAuthn, and storage work so a late completion cannot
restore an unlocked session. `vault:status-changed` reports lifecycle changes and the current `sessionExpiresAt` on the Bus.
Successful entity mutations emit `vault:changed` with `kind` (`secret`, `passkey`, `key`, or `certificate`) and `action` (`saved` or `removed`).

### Secrets

```js
await vault.secrets.set("api-token", "secret", { label: "Production token", description: "Production API token" });
const exists = await vault.secrets.has("api-token");
const token = await vault.secrets.get("api-token");
const tokenWithoutPrompt = await vault.secrets.get("api-token", { interactive: false });
const info = await vault.secrets.getInfo("api-token"); // includes immutable id, name, label, timestamps, and revision
const entries = await vault.secrets.list(); // the same metadata for every secret
await vault.secrets.rename("api-token", "api-token-production");
await vault.secrets.remove("api-token-production");
```

Reading Secret values or metadata and changing Secrets require an unlocked vault. `vault.secrets.get()` can authenticate transparently.
After the remembered-session restoration attempt, it opens the configured Page when the vault is locked or uninitialized, waits for initialization
or unlocking, verifies the actual Service status, and continues the original lookup. A missing secret
still returns `undefined`, including after creating an empty vault. Cancellation rejects with an `AbortError`; it is never represented by
`undefined`. Pass `{ interactive: false }` in automated Tasks, background work, or any call path where UI must not appear. Other methods retain their
existing non-interactive unlock requirement.

`vault.secrets.has(name)` checks the plaintext index for the exact Secret name, including while locked. It does not authenticate the name or prompt.

Concurrent interactive `vault.secrets.get()` calls share one authentication dialog and resume independently, so each caller receives the value for its own name.
Cancellation rejects every caller waiting on that dialog. The pending attempt is cleared after success, cancellation, or load failure, and a later
request may open a new dialog. A non-interactive caller neither opens nor joins an interactive attempt. Expiration and epoch checks run again before
and during decryption, so authentication success cannot make a later lock or expiration return plaintext.

Each secret has three distinct identity fields. `id` is an immutable UUID generated with `crypto.randomUUID()` and used as the IndexedDB primary
key and encryption identity. `name` is the required, unique, case-sensitive identifier used by the Secrets API. `label` is an optional, non-unique display value.
An unset label is reported as an empty string. A custom label survives a rename.
Labels are for display. Lookup uses the exact name. Renaming removes the old name without creating an alias, so application references to it must be updated.

`vault.secrets.getInfo()` and `vault.secrets.list()` return `id`, `name`, decrypted `label`, decrypted `description`, immutable `createdAt`, latest `modifiedAt`,
and current `revision`, without secret values. A new secret receives one timestamp for both `createdAt` and `modifiedAt` and starts at revision `1`.
Every successful `vault.secrets.set()` preserves `id` and `createdAt`, replaces `modifiedAt`, and increments the revision exactly once, even when the value is
unchanged. A successful `vault.secrets.rename()` also updates `modifiedAt` and increments the revision; renaming to the current name is a no-op. Renaming to a
name owned by another secret fails atomically without changing either record.

Descriptions default to an empty string. Passing `{ description }` or `{ label }` to `vault.secrets.set()` changes that encrypted field; omitting a field
preserves it. An empty string clears the corresponding field.

Revisions are current metadata, not stored historical versions. The Vault Service provides no revision history, rollback, or optimistic-
concurrency guarantee. Callers cannot supply ids, timestamps, or revisions through `vault.secrets.set()` options.

### Keys

A Secret stores an application value. A passkey registration wraps the vault DEK for authentication. A Key stores a distinct asymmetric signing
key pair generated by native Web Crypto. The Keys API manages those pairs and uses them to sign bytes and verify signatures.

| Algorithm | Applicable parameters | Defaults |
| --- | --- | --- |
| `ECDSA` | `namedCurve` of `P-256`, `P-384`, or `P-521` | `P-256` |
| `Ed25519` | Algorithm only | — |
| `RSA-PSS` | `modulusLength` of 2048, 3072, or 4096 bits and `hash` of `SHA-256`, `SHA-384`, or `SHA-512` | 3072 bits and `SHA-256` |
| `RSASSA-PKCS1-v1_5` | Same modulus lengths and hashes as RSA-PSS | 3072 bits and `SHA-256` |

Omitting `algorithm` selects ECDSA. The service defaults only omitted applicable parameters and rejects incompatible or out-of-range values.
RSA generation uses a fixed public exponent of 65537. ECDSA and Ed25519 creation take no hash parameter.
Algorithm availability depends on the browser's Web Crypto implementation. An unsupported generation request reports the selected algorithm
and leaves the vault unchanged.

```js
await vault.keys.create("default-key");
await vault.keys.create("document-signing", { algorithm: "ECDSA", namedCurve: "P-384", label: "Document signing" });
await vault.keys.create("ed25519-signing", { algorithm: "Ed25519" });
await vault.keys.create("pss-signing", { algorithm: "RSA-PSS" }); // 3072 bits and SHA-256
await vault.keys.create("rsa-signing", { algorithm: "RSASSA-PKCS1-v1_5", modulusLength: 4096, hash: "SHA-512" });
const exists = await vault.keys.has("document-signing");
const info = await vault.keys.getInfo("document-signing");
const keys = await vault.keys.list();
await vault.keys.update("document-signing", { label: "Production signing" });
await vault.keys.rename("document-signing", "production-signing");
await vault.keys.remove("production-signing");
```

| Method | Behavior |
| --- | --- |
| `vault.keys.create(name, options?)` | Generates a new pair and returns its metadata with effective parameters. A duplicate name rejects without changing the existing Key. |
| `vault.keys.has(name)` | Checks the exact name in the index without reading metadata. It works while the vault is locked. |
| `vault.keys.getInfo(name)` | Returns metadata for one Key, or `undefined` if absent. |
| `vault.keys.list()` | Lists Key metadata in the same name order as `vault.secrets.list()`. |
| `vault.keys.update(name, options)` | Updates the label, description, or both. Omitted fields keep their values. An empty string clears its field, and an empty object leaves the record unchanged. |
| `vault.keys.rename(oldName, newName)` | Changes the name without leaving an alias. Renaming to the current name leaves the record unchanged. A collision fails atomically. |
| `vault.keys.remove(name)` | Removes the Key and its encrypted private material if present. |
| `vault.keys.sign(name, data)` | Signs the data with the selected private key and returns a fresh `ArrayBuffer` containing the signature. |
| `vault.keys.verify(name, data, signature)` | Uses the selected public key and returns `true` for a valid signature or `false` for an invalid signature. |

Names must contain a non-whitespace character. They are case-sensitive and unique within Keys. A Key and a Secret can share the same name. The
returned metadata includes the immutable UUID `id`, `name`, optional display `label` and `description` as strings, `algorithm`,
`usages`, `publicKey`, `fingerprint`, UTC `createdAt` and `modifiedAt` timestamps, and `revision`. The public key is standard Base64-encoded
DER SubjectPublicKeyInfo (SPKI). The fingerprint is the lowercase hexadecimal SHA-256 digest of the DER bytes before Base64 encoding. Both
timestamps start with the creation time. A committed update or rename advances the revision from its initial value of 1 and sets `modifiedAt`.
ECDSA metadata includes `namedCurve`. RSA metadata includes `modulusLength` and `hash`. Ed25519 has only the `algorithm` identifier.
Irrelevant parameters are omitted from storage and returned metadata. Edits preserve the UUID, algorithm and its effective parameters, key pair,
public key, fingerprint, and creation time.

Key operations use the existing password, passkey, and remembered sessions. Every operation except `vault.keys.has()` requires an unlocked vault.
None opens the authentication Page. Lock or expiration invalidates in-flight Key operations and aborts active writes. Committed Key mutations
emit `vault:changed` with `kind: "key"` and action `"saved"` or `"removed"`.

Signing and verification copy the exact byte ranges passed as `data` and `signature` before asynchronous work starts. Each binary argument
accepts an `ArrayBuffer` or an `ArrayBuffer`-backed typed array or `DataView`. The message may be empty.

| Stored Key | Effective signing and verification parameters |
| --- | --- |
| ECDSA `P-256`, `P-384`, `P-521` | `SHA-256`, `SHA-384`, `SHA-512`, respectively |
| Ed25519 | Algorithm only |
| RSA-PSS | Stored hash and a salt of 32, 48, or 64 bytes for `SHA-256`, `SHA-384`, or `SHA-512`, respectively |
| RSASSA-PKCS1-v1_5 | Stored hash |

Signatures use the native Web Crypto binary formats, including fixed-width IEEE P1363 (`r || s`) for ECDSA. The service derives the parameters
from the authenticated Key. Verification uses only the public key, and a valid result establishes that the signature matches that key and message.
External certification and trust are outside the scope of this result.

```js
const data = new TextEncoder().encode("Hello XShell");

await vault.keys.create("document-signing");

const signature = await vault.keys.sign("document-signing", data);
const valid = await vault.keys.verify("document-signing", data, signature);
```

An invalid binary signature, including one with an incorrect length, returns `false`. Invalid arguments, a missing Key, a damaged Key identity
or required key material, browser algorithm errors, and a locked or expired session reject. Removing, renaming, or replacing the selected Key
during an operation also causes rejection. Signing and verification are read-only. They emit no mutation events and do not extend the
inactivity deadline.

### Passkeys

```js
const registration = await vault.passkeys.add({ id: "work-laptop", label: "Laptop", password, description: "Work computer" });
const registrations = await vault.passkeys.list();
await vault.passkeys.update(registration.id, { label: "Workstation", description: "Primary workstation" });
await vault.passkeys.remove(registration.id);
```

Each passkey has an immutable XShell `id` chosen during enrollment and unique within the vault. Use lowercase ASCII letters and digits, with
optional single hyphens between groups. `vault.passkeys.list()` is safe while locked and returns only `id`, `label`, `description`, and `createdAt`.
Use the XShell ID to select a passkey for unlock, update, or removal. Omitting the ID on unlock lets WebAuthn select among registered credentials.

`vault.passkeys.add()` requires an unlocked session and master-password reauthentication before prompting for WebAuthn. It checks ID uniqueness before
the prompt and enforces uniqueness of both the XShell ID and credential ID within the write transaction. `vault.passkeys.update()` accepts a label,
a description, or both. The ID, creation time, PRF salt, and wrapped DEK are immutable.

Updating or removing a passkey also requires an unlocked vault.

### Certificates

Certificates are opaque file storage independent of Keys. The classification and format are selected at import:

| Classification | Formats | File selection hints |
| --- | --- | --- |
| Public (`public`) | PEM (`pem`), DER (`der`) | `.cer`, `.crt`, `.pem`, `.der` |
| Personal (`personal`) | PKCS#12 (`pkcs12`) | `.pfx`, `.p12` |

Importing a file does not establish certificate validity, trust, private-key availability, or PKCS#12 password correctness.
Vault preserves every original byte, including any protection already applied to a personal container. Import accepts an `ArrayBuffer` or
typed-array view of 1 byte to 10 MiB and requires a safe original filename. It copies the supplied bytes and rejects duplicate case-sensitive names.

```js
await vault.certificates.import("company-ca", bytes, {
    type: "public", format: "pem", fileName: "company-ca.pem", label: "Company CA"
});
const exists = await vault.certificates.has("company-ca");
const info = await vault.certificates.getInfo("company-ca");
const entries = await vault.certificates.list();
await vault.certificates.update("company-ca", { description: "Internal CA file" });
await vault.certificates.rename("company-ca", "production-ca");
const file = await vault.certificates.export("production-ca"); // { fileName, data: ArrayBuffer }
await vault.certificates.remove("production-ca");
```

`has()` works while locked. All other operations require an unlocked vault and never open an authentication dialog.
`getInfo()` and `export()` return `undefined` for missing names. `list()` returns metadata sorted by name.
Metadata includes the immutable UUID, original filename, type, format, size in bytes, and the lowercase hexadecimal SHA-256 digest of the complete
file. The digest identifies the original file bytes. Vault authenticates the ciphertext and verifies the size and fingerprint before returning
a fresh buffer. Name, label, and description can be changed. Revisions start at 1 and increment on committed changes, alongside `modifiedAt`.
Empty updates, same-name renames, and removal of missing records are no-ops.

## Vault Pages

| Page | Responsibilities and context |
| --- | --- |
| `x/pages/preferences/vault.js` | The Vault entry in Preferences shows vault status, session expiration, and metadata for all four collections. It opens authentication and confirmation dialogs, opens stacked editors, and provides the explicit Lock action. |
| `x/pages/preferences/vault-secret.js` | A nonempty `secret-name` query parameter opens the named Secret for editing. Otherwise the Page adds a Text or JSON Secret. It reads stored values with `vault.secrets.get(name, { interactive: false })`. |
| `x/pages/preferences/vault-passkey.js` | A nonempty `passkey-id` query parameter opens a registration for label and description editing. Otherwise the Page enrolls a Passkey with a user-entered ID and master-password reauthentication. |
| `x/pages/preferences/vault-key.js` | A nonempty `key-name` query parameter opens a Key for name, label, and description editing and displays its immutable parameters and public metadata. Otherwise the Page opens creation mode with algorithm-specific controls. |
| `x/pages/preferences/vault-certificate.js` | A nonempty `certificate-name` query parameter opens a Certificate for name, label, and description editing. Otherwise the Page opens an import form with a local file picker. |
| `x/pages/preferences/vault-unlock.js` | Creates or unlocks a vault and offers optional initial passkey enrollment during creation. It returns `{ unlocked: true }` when authentication is complete. The service checks actual vault access before resuming an interactive read. |

The management Page opens editors through Navigation as normal stack entries. Their identities use query parameters, and stack navigation
does not return a child close result. Successful vault mutations emit `vault:changed`, which refreshes the manager while it remains underneath
the editor. Save and Cancel clear sensitive editor state and close the stack entry. Authentication and destructive confirmation remain modal dialogs. A vault
status change also refreshes the management view; locking clears the lists and invalidates open editors.

A secret edit writes changed value or metadata first, then performs a requested rename. If the write succeeds and the rename fails, the editor
reports the name under which the changes were saved and allows the user to retry the rename.

The unlocked manager lists Keys after Passkeys and opens the editor at `page:x:/pages/preferences/vault-key.js`. Creation begins on Save and uses
the selected algorithm and the applicable fields. The editor displays existing keys' algorithm and effective parameters as read-only values.
The Key editor also saves metadata before attempting a rename, and reports a partial save so the user can retry the rename. Deletion requires
confirmation because permanently removing the local private key may prevent future signing operations.

In the unlocked manager, **Certificates** appears after **Keys**. Choose **Add certificate**, select a type and format, and select the original local
file. Vault reads it in the browser and stores it encrypted. Editing displays metadata and allows changes to the name, label, and description.
**Export** asks for confirmation before reading the file bytes, for both public and personal classifications. Vault stores opaque files, so either
classification can contain sensitive information or private-key material. The exact original bytes are downloaded under the original filename
outside Vault encryption, with any original PKCS#12 password protection intact. The confirmation helps prevent accidental disclosure.
Same-origin consumers can call `vault.certificates.export(name)` on an unlocked vault and receive the authenticated original bytes without a dialog.
Removing a certificate deletes its locally stored original file after confirmation.

## Unlock-session policy

`vault.options` is a read-only snapshot of the effective Service configuration. The framework supplies these defaults:

```jsonc
"options": {
    "rememberMinutes": 0,
    "maxRememberMinutes": 60,
    "idleLockMinutes": 15,
    "pageUnlock": null,
    "pageManager": null
}
```

The `x` module supplies the authentication and management Pages when it participates in the application. `pageUnlock` identifies the Page opened
by interactive `vault.secrets.get()` through the Dialog Service with an empty context. Set it to `null` to disable automatic dialogs. `pageManager`
identifies the Page for explicit management navigation. Either option may be null or a nonempty Page reference, including a path normalized from
a module manifest. Page selection governs user interaction. Same-origin Services can use an unlocked vault directly.

`rememberMinutes` is the duration used when an unlock call omits it. Zero keeps the non-extractable DEK in memory for the current page and
requires authentication after reload. A positive duration remembers access in that tab and sets an absolute expiration. Applications can
override these options. Both remembered durations are nonnegative integers up to 43,200 minutes (30 days). `rememberMinutes` must be at most
`maxRememberMinutes`, and setting the maximum to zero disables remembered access.

The authentication Page's **Keep unlocked** selector offers memory-only access and permitted remembered durations, including one hour with the
default framework configuration. A positive duration during creation initializes the vault, then establishes the remembered session before
optional passkey enrollment. If remembering fails, the vault remains initialized and the Page returns to locked authentication for a retry.

`idleLockMinutes` applies to memory-only and remembered sessions. It accepts integers from 0 to 1,440 minutes. Zero disables inactivity locking.
The Vault starts tracking after successful initialization, password unlock, passkey unlock, or restoration. Only trusted keyboard and pointer input
in the current document extends the inactivity deadline. On browsers without Pointer Events, Vault listens for mouse and touch input. Synthetic
events, pointer movement, background Vault calls, and activity in other tabs leave the deadline unchanged.

The first applicable deadline locks Vault. Activity renews the inactivity deadline only, and `sessionExpiresAt` always shows the original
absolute remembered-session expiry. Vault uses a timer and checks deadlines when protected work starts and resumes after asynchronous steps.
Locking invalidates the epoch, discards the active DEK reference, aborts tracked writes, removes activity listeners and timers, and revokes the
tab's remembered access. The existing `vault:status-changed` event invalidates open editors.

Remembered access stays scoped to the current tab through `sessionStorage`. Reloading uses the persisted last-activity time and absolute
expiration. Restoration rejects expired inactivity or an invalid last-activity time when inactivity locking is enabled, and checks both
deadlines again before activating the key. If a trusted event cannot safely update this tab's stored activity, the Vault locks.
Tabs normally have independent wrapping keys and sessions. Tab duplication and session restoration depend on browser policy, so closing a tab
is insufficient to guarantee revocation.

## Passkey wrapping

WebAuthn registrations use the user name `xshell-vault` and display name `XShell Vault`.

Passkey enrollment and unlocking require a secure origin, user verification, WebAuthn, and a credential/authenticator combination that implements
the WebAuthn PRF extension. These are distinct checkpoints: exposing `navigator.credentials.create()` means the browser can start credential
creation, not that the selected authenticator supports PRF or registration will succeed. Registration requests PRF capability and confirms
`prf.enabled`. If registration does not return a PRF evaluation, the service obtains one through a follow-up assertion. A stored registration proves
that enrollment completed locally, but later authentication can still be cancelled, return an unexpected credential, or omit a usable PRF output.
An assertion without a usable PRF result cannot unlock the vault.

Each local registration stores a random 256-bit PRF input salt. The internal `credentialId` identifies the WebAuthn credential for filtering,
assertion matching, and PRF inputs keyed by credential. HKDF-SHA-256 derives the KEK from the credential-specific PRF output, the stable local
vault user ID as salt, and the credential ID in the domain-separated context. The same credential ID binds the AES-256-GCM authenticated
additional data for that credential's independent wrapping of the DEK.

Multiple passkeys do not duplicate or re-encrypt secret records. Removing a registration deletes only its local wrapped DEK. It does not remove the
credential from an authenticator, alter other registrations, or change master-password recovery.

## Vault storage

The Service derives a normalized application prefix from `config.app.basePath` and places its encoded path segments before `xshell-vault`. URL path
separators become `-`, literal hyphens remain escaped to avoid path-boundary collisions, and empty segments remain encoded so names never start with
`-` or contain `--`. The normalized prefix starts and ends with `/`; an empty base path is `/`. For example, `/admin` and `/admin/` both use
`admin-xshell-vault`, while the root application uses `xshell-vault`. Fresh databases use schema version 1 and create all six stores.
The `secrets`, `keys`, and `certificates` stores each have a unique `name` index.

| Store | Contents |
| --- | --- |
| `metadata` | Format version, non-sensitive vault/WebAuthn user identity, PBKDF2 parameters, and the password-wrapped DEK with its IV. |
| `passkeys` | XShell passkey ID as primary key, internal Base64url `credentialId`, label, plaintext description, creation time, PRF salt, and that credential's wrapped DEK with its IV. |
| `secrets` | UUID primary key, plaintext indexed name, format version, timestamps, revision, and separate fresh-IV AES-GCM ciphertexts for the authenticated name, JSON value, description, and optional custom label. |
| `sessions` | `{ id, key, vaultId, createdAt, expiresAt }` with a random session ID, a structured-cloned non-extractable AES-256-GCM wrapping key, the vault ID, and canonical UTC lifetime timestamps. |
| `keys` | UUID primary key, plaintext indexed name, algorithm and applicable parameters, DER SPKI encoded as Base64, SHA-256 fingerprint, timestamps, revision, and separate fresh-IV AES-GCM ciphertexts for the authenticated name, PKCS#8 private key material, description, and optional custom label. |
| `certificates` | UUID primary key, plaintext indexed name, type, format, size, SHA-256 file fingerprint, timestamps, revision, and separate fresh-IV AES-GCM ciphertexts for the authenticated name, original bytes, original filename, label, and description. |

The plaintext name indexes for Secrets, Keys, and Certificates support exact lookup. Each record also has a mandatory encrypted
`authenticatedName` field that preserves the exact string using its JSON string encoding. Protected reads, listings, mutations, and removals
authenticate the name under the DEK before proceeding. The three `has()` methods check only index existence, including while locked.
Removal verifies the name without decrypting the Secret value, private key, or certificate file.

A rename atomically commits the new plaintext name, a freshly encrypted `authenticatedName`, `modifiedAt`, and the next revision.
It preserves the UUID, creation timestamp, and independently encrypted payload and metadata. Before writing or deleting a record, the
transaction compares the UUID, immutable identity, and encrypted name bytes with the verified record. Updates merge with the current
revision so independent edits are preserved.

Vault prefixes its authenticated data and passkey HKDF contexts with `xshell-vault:v2:`. The purpose binds each ciphertext to its password or
passkey wrapping, Secret field, Key field, Certificate field, or remembered session. Secret names use `xshell-vault:v2:secret-name:<id>`.

Key generation temporarily creates an extractable private key so Web Crypto can export PKCS#8 bytes. The vault DEK encrypts those bytes with
AES-GCM before storage. Separate authenticated-data purposes bind the private key, description, label, and name to the Key UUID, algorithm, applicable
parameters, public key, and fingerprint. Each purpose begins with `xshell-vault:v2:key-<field>:`, where `<field>` is `private`,
`description`, `label`, or `name`. The colon-separated fields that follow are shown below.

| Algorithm | Authenticated identity fields |
| --- | --- |
| ECDSA | `id:algorithm:namedCurve:publicKey:fingerprint` |
| Ed25519 | `id:algorithm:publicKey:fingerprint` |
| RSA-PSS and RSASSA-PKCS1-v1_5 | `id:algorithm:modulusLength:hash:publicKey:fingerprint` |

Edits and renames also authenticate the encrypted description before writing. Metadata reads, edits, and renames leave the
private key ciphertext unopened. The Service clears its temporary private byte buffer after encryption.

Each Certificate ciphertext uses `xshell-vault:v2:certificate-<field>:<id>:<type>:<format>:<size>:<fingerprint>` as authenticated data. The field
is `data`, `filename`, `label`, `description`, or `name`. Updates and renames also authenticate the encrypted filename.
These operations and metadata reads leave the file ciphertext unopened.

Secret values, Secret descriptions, custom Secret labels, passwords, raw DEKs, derived KEKs, and PRF outputs are never persisted as plaintext.
Passkey descriptions are plaintext local metadata and must not contain sensitive information.

The `xshell-vault:session:v1` entry in `sessionStorage` holds the version, random session ID, vault ID, creation and absolute expiration times,
`lastActivityAt` in Unix milliseconds, and the AES-GCM-wrapped DEK with a fresh IV. Additional authenticated data binds the wrapping to its purpose,
session ID, vault ID, creation time, and expiration. Restoration requires the IndexedDB wrapping key record to match that identity and lifetime.
Vault publishes the tab metadata after saving the separate IndexedDB key record and cleans up interrupted attempts.

During startup, one IndexedDB transaction validates the session records and deletes expired, malformed, or foreign-vault records. It preserves
valid unexpired sessions from other tabs without consulting this tab's `sessionStorage` for ownership. If the selected database is uninitialized,
startup removes orphaned wrapping keys. Cleanup and revocation failures report sanitized warnings. Logical deletion does not guarantee physical
storage erasure.

IndexedDB remains origin-scoped. Prefix-based names prevent accidental storage collisions between XShell applications at different paths on the
same origin. Changing `config.app.basePath` selects a different database. Vault opens the version 1 database with all six stores and rejects
earlier experimental layouts with missing stores. The existing database is preserved in that case.

## Browser-local boundary

The encrypted vault, Keys, and passkey registration records live only in this browser profile's IndexedDB. A platform provider may synchronize a passkey,
but that does not synchronize the encrypted vault, its PRF salt, or its wrapped-DEK record. Clearing site data removes the local vault. Copying only
the database is also insufficient unless the user still has the master password or a matching PRF-capable credential.

The Vault API enforces private-key non-exportability. Signing imports a non-extractable handle for that operation and clears the temporary
decrypted PKCS#8 buffer. The API boundary provides no hardware-backed guarantee or protection against compromised same-origin JavaScript.
Clearing JavaScript buffers provides no guarantee of browser memory erasure. Authenticated names detect plaintext name tampering and
substitutions that violate their authenticated context. Complete database rollback, deletion, and a compromised browser are outside that protection.
Same-origin code running during an unlocked session can access Vault data and request signatures.

PRF is optional in WebAuthn and support varies by browser, operating system, authenticator, and credential. The service reports unsupported PRF,
missing PRF results, unavailable or unexpected credentials, user cancellation/timeouts, and damaged encrypted records without falling back to an
insecure unlock. Password initialization and unlocking do not require WebAuthn.

This design is local encryption, not server-verified authentication. XShell does not validate assertion signatures against a server-side public
key or make claims about the user's remote identity. WebAuthn origin and relying-party restrictions are enforced by the browser.

Remembered sessions are weaker than fresh password or passkey authentication. A non-extractable `CryptoKey` cannot be exported through Web Crypto,
but same-origin JavaScript can still ask it to decrypt; this mechanism does not protect against script execution in the application origin. Expiry
depends on application logic and the local clock. The mutable last-activity timestamp is application metadata and provides no hardware-backed
or cryptographically irreversible expiry. `sessionStorage` is tab-scoped by browser policy, but tab
duplication, browser session restoration, and browser closing behavior vary and must not be treated as guaranteed deletion. Storage restrictions,
missing Web Crypto, malformed metadata, policy changes, missing keys, and authentication failures leave the vault locked.

## Release validation

The client test suite covers password initialization and fixed KDF validation, password and mocked-PRF passkey unlock, optional automatic
enrollment, remembered restoration, inactivity and absolute expiration, session cleanup, authenticated names, concurrent mutations, editor
cancellation, and export confirmation. The Chromium scenario uses native IndexedDB, Web Crypto, trusted pointer input, and a local download.
Key tests additionally validate the public contract and Pages, exercise signing and verification across the supported algorithms, and check
the version 1 layout, authenticated storage, metadata editing, concurrent mutations, and session invalidation. Run these checks.

```sh
node --test test/DProjects.XShell.Client.Test/vault.test.mjs
node --test test/DProjects.XShell.Client.Test/vault-page.test.mjs
node --test test/DProjects.XShell.Client.Test/vault-secret-page.test.mjs
node --test test/DProjects.XShell.Client.Test/vault-passkey-page.test.mjs
node --test test/DProjects.XShell.Client.Test/vault-key-page.test.mjs
node --test test/DProjects.XShell.Client.Test/vault-certificate-page.test.mjs
node --test test/DProjects.XShell.Client.Test/vault-unlock-page.test.mjs
dotnet test --project test/DProjects.XShell.Test/DProjects.XShell.Test.csproj --filter FullyQualifiedName~VaultPageTemplatesCompile
cd test/DProjects.XShell.Client.Test && npm test
```

Mocked WebAuthn verifies XShell's request, response, error, and lifecycle handling but cannot prove browser, operating-system, or authenticator
compatibility. Before release, serve XShell from its normal secure origin and complete this checklist with a real PRF-capable authenticator in each
supported browser:

- Create a fresh vault with **Set up a default passkey** enabled and a positive **Keep unlocked** duration. Complete automatic registration, confirm
  that the dialog closes only after registration, and verify `this-device` appears in the Manager with the label **This device**.
- Repeat after cancelling the browser ceremony and after reproducing a missing-user-activation rejection. Confirm the vault remains initialized,
  **Create passkey** retries from a fresh click, and **Not now** finishes without a passkey.
- Clear **Set up a default passkey** and verify that vault creation completes without a WebAuthn prompt. Repeat where credential creation is
  unavailable and confirm password initialization and unlocking remain usable.
- Lock and unlock with the registered passkey using zero and positive remembered durations. Then lock and recover with the master password.
- Reload before remembered-session expiration and confirm restoration prompts for neither password nor passkey and does not extend
  `sessionExpiresAt`. Verify inactivity across reloads, absolute expiration, and explicit Lock require authentication again in that tab.
- Create text and structured secrets; edit values, labels, and descriptions; rename and delete them; and verify revision and `modifiedAt` changes
  while immutable ids and `createdAt` remain stable.
- Add a passkey with a unique ID through the Manager, edit its label and description, and remove it by ID. Verify the list refreshes after each change.
- In each supported browser, create Keys with all three ECDSA curves, Ed25519, RSA-PSS, and RSASSA-PKCS1-v1_5. Exercise the RSA defaults and
  alternate sizes and hashes. Verify the form shows only applicable parameters and reports any browser generation error for the requested
  algorithm without adding a list entry. Record supported combinations for each browser version.
- Reopen the mixed Keys list after locking and unlocking. Inspect the public key and fingerprint, edit the label or description, and rename
  a Key without changing its public identity or algorithm parameters. Delete a Key and verify the list refreshes.
- Import synthetic public and personal files from Certificates. Edit metadata and export under the original filename. Confirm both classifications
  prompt, compare the downloaded bytes with the original, and confirm the list clears on lock and refreshes after removal.
- Complete and cancel each stacked editor and verify it returns to the management Page. Confirm that a cancelled edit leaves the list unchanged.
- Reload the application and verify vault discovery, remembered restoration when eligible, and locked password/passkey authentication otherwise.
- Inspect IndexedDB and `sessionStorage`. Confirm they contain the documented records and wrapping material. Passwords, plaintext Secret values,
  plaintext private keys, raw DEKs, KEKs, and PRF outputs must be absent.

Record the browser version, operating system, authenticator, whether automatic enrollment retained user activation, PRF registration result, and
password/passkey unlock outcome. Chromium, Firefox, and WebKit/Safari may differ in WebAuthn PRF and user-activation behavior; a successful check in
one does not validate the others. Environments without credential creation, PRF support, a secure context, or an eligible authenticator remain
password-only and must not be reported as passkey-validated.
