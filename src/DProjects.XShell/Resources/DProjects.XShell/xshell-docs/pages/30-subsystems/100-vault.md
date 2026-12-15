# Vault

The framework-owned `vault` Service manages five independent entity types in a browser-local encrypted vault:

- **Secrets** store confidential JSON-compatible values.
- **Passkeys** authenticate access to the vault.
- **Keys** store asymmetric cryptographic signing key pairs.
- **Certificates** store original public certificate files and personal certificate containers.
- **Connections** store provider configurations and confidential credentials for authenticated HTTP requests.

The [independent Identities Service](70-identity.md) is the authoritative owner registry. Secrets, Keys, and Certificates may have an immutable
Identity owner. Each Connection requires one.

XShell Core registers the Service under `xshell.services.vault`. Its implementation is `xshell/services/vault/vault.js` and its contract is
`xshell/contracts/vault.json`.

Vault uses envelope encryption. Vault creation generates a random 256-bit data encryption key (DEK). The DEK, imported as a non-extractable
AES-GCM key for the active session, encrypts every secret. Each secret record has a fresh random 96-bit IV, authenticated ciphertext containing the
JSON value, and additional authenticated data that binds the ciphertext to its immutable UUID, ownership, and field purpose. Its description and label are always
encrypted independently with fresh IVs and distinct authenticated-data purposes, even when either string is empty. The encrypted name field lets a name change without
decrypting or re-encrypting the value or other encrypted metadata.

Vault initialization requires a master password of at least 12 Unicode code points. Choose a long, unique passphrase. Spaces and Unicode are
accepted without trimming, normalization, or truncation, and no character classes are required. The authentication Page checks the minimum and
password confirmation, and the Service enforces the minimum before starting key derivation. Password unlock and passkey enrollment verify the
supplied password against the existing vault.

## Password key derivation

The Vault SharedWorker owns password key derivation policy. Its internal `password-kdf.js` separates the **creation policy** from the
**supported persisted configurations**. New Vaults still use PBKDF2-HMAC-SHA-256 (`PBKDF2-SHA-256`) with **600,000 iterations** and a fresh
random 16-byte salt. An existing wrapper may use any integer from **600,000 through 5,000,000**, inclusive. The upper bound limits work on
untrusted metadata; it is not a recommendation. There are no public KDF settings.

The worker validates the exact stored algorithm, iteration count, and 16-byte salt before invoking Web Crypto. It then uses those exact
parameters to derive a non-extractable AES-256-GCM key encryption key (KEK), which authenticates and decrypts the password-wrapped copy of the
DEK. Missing or unexpected fields, malformed values, and unsupported algorithms are rejected; there is no fallback. Unlock and passkey
enrollment verify the persisted wrapper without upgrading it. Passkey authentication still uses WebAuthn PRF output and HKDF-SHA-256, with a
separate wrapper for the same DEK. Password recovery remains available when passkeys are added or removed.

The current layout retains the existing password and Passkey record formats. Older XShell builds that require exactly 600,000 iterations may be unable
to authenticate a Vault with a nondefault count. The worker handshake rejects mismatched protocol generations rather than allowing tabs to
share a worker with different KDF rules. Argon2id is a possible future native algorithm; it is not supported or accepted in stored records.

## Initial passkey enrollment

During first-time vault creation, the authentication Page offers **Set up a default passkey** when the secure browser context exposes both WebAuthn
credential creation and retrieval. The checkbox is selected by default. After the master-password vault is initialized, the Page automatically
attempts enrollment with ID `this-device` and description
**Use this device to unlock vault**.
The Page retains the initialization password in private controller closure state only for this optional step because
`vault.passkeys.add()` reauthenticates against the master password; it does not expose the password through reactive Page state or the dialog result.

The checkbox can be cleared to finish without enrollment. If automatic registration is cancelled or fails, the initialized vault remains intact
and the Page exposes **Create passkey** for a user-initiated retry and **Not now** to finish without one. A separate click can be necessary in browser
environments that require fresh user activation for `navigator.credentials.create()`. Automatic enrollment is therefore a best-effort convenience,
not a guarantee. The master password remains the permanent recovery method whether or not a passkey is enrolled.

## Lifecycle and API

The Vault Service exposes authentication, session settings, storage reset, and verified orphan administration. It also exposes
`vault.connections.fetch()` for application-wide routing and `vault.connections.listProviders()` for Connection authentication provider discovery.

### Resource ownership

Every Secret, Key, Certificate, and Connection has exactly one existing Identity UUID. Every Identity has one Identity Provider. Resource
names are immutable lowercase slugs, unique per collection within an Identity. Each Identity can have its own Secret named `api-token`.
The worker validates the selected owner against the authoritative registry and holds shared lifecycle admission during protected work.

Use [Identity handles](70-identity.md#scoped-vault-resources) for reads and operational use. Use the owning Identity Provider's
[management handle](70-identity.md#provider-implementation) to create, change, or remove records. Master password configuration,
Vault unlock Passkeys, key wrapping, and storage metadata belong to Vault.

```js
const identity = await identities.getByName("office");
const token = await identity.secrets.get("api-token", {interactive:false});
const signature = await identity.keys.sign("signing-key", data);
const response = await identity.connections.fetch(url);
```

Protected requests authenticate indexed names and encrypted ownership. An Identity handle is bound to the exact UUID even when obtained by
name. Scoped access to a removed Identity fails. Identity disposal and provisioning use
[coordinated lifecycle admission](70-identity.md#restricted-removal).

### Verified orphan administration

In an unlocked Vault, `vault.orphans.list()` returns resources whose persisted ownership authenticates but whose exact Identity UUID is absent.
An optional `{collection}` selects `secrets`, `keys`, `certificates`, or `connections`. The worker scans the selected primary stores under shared
Identity lifecycle admission. It authenticates ownership before looking for missing owners in the authoritative registry. An unindexed record
cannot escape the scan. Damaged ownership, a malformed record, or an unavailable registry causes failure, not a partial inventory.

```js
const orphans = await vault.orphans.list();
for (const orphan of orphans) {
    console.log(orphan.collection, orphan.name, orphan.identityId);
}
```

A snapshot contains `collection`, `id`, `identityId`, `name`, `label`, `description`, `createdAt`, `modifiedAt`, `lastUsedAt`, and `revision`.
Connection snapshots also include `lastTestedAt` and `lastTestSucceeded`.
The worker does not decrypt the confidential payload for classification. Neither counts nor metadata are exposed while locked. Orphan
management never opens an authentication dialog. Unlock Vault first, then inspect and explicitly select an individual record:

```js
await vault.orphans.remove({
    collection: selectedOrphan.collection,
    id: selectedOrphan.id,
    identityId: selectedOrphan.identityId,
    expectedRevision: selectedOrphan.revision
});
```

Removal holds exclusive lifecycle admission through the guarded transaction's commit or confirmed abort. It reads by primary UUID, authenticates
ownership, verifies the original UUID is still absent, and rechecks the persisted record and revision in the deleting transaction.
`vault-orphan-not-found` means that collection has no record with the supplied UUID; `vault-orphan-ineligible` means it is not an orphan of that
owner; `vault-orphan-conflict` means the observation is stale. A committed deletion emits the ordinary `vault:changed` removal event.
Removing a Connection also invalidates its routing state and cancels its active requests. No automatic cleanup, ownership change, or bulk deletion
is supported. Authenticated routing excludes verified orphans.

### Vault lifecycle

Construction is synchronous. The Service connects to the Vault SharedWorker for the active [profile](170-profiles.md). The first connection starts IndexedDB
metadata discovery; concurrent connections share that work. `await vault.ready()` waits for the handshake and returns the authoritative status:
`uninitialized`, `locked`, or `unlocked`. A new worker starts locked if a Vault already exists, or uninitialized if it does not.

Initializing or unlocking in one tab unlocks the Vault in all connected tabs using the same application and profile. A newly opened or reloaded tab
joins the existing unlocked session while the same worker is alive. The non-extractable active DEK remains only in worker memory. Browser or worker
termination clears the authenticated session. The encrypted entities and configured duration remain in IndexedDB.

```js
await vault.ready();
await vault.initialize({ password }); // first-time setup
await vault.unlock({ password }); // or authenticate an existing vault with a password
await vault.unlockWithPasskey({ id: "work-laptop" }); // or use WebAuthn; omit id for browser selection
const status = vault.status;
const expiration = vault.sessionExpiresAt; // ISO 8601 UTC string or null
const configuredMinutes = vault.sessionMinutes;
const { pageUnlock, pageManager } = vault.options;
await vault.lock();
```

The lifecycle methods are asynchronous. Explicit locking applies to every tab using that worker. Inside the worker, lock immediately invalidates the epoch
and authentication attempts, clears the DEK reference and deadline, and aborts active protected IndexedDB transactions. The document's
`vault.lock()` Promise resolves after worker acknowledgement. Call `await vault.lock()` before depending on the new state.
Protected calls carry the session revision observed by their tab when the call began. The worker checks expiration and rejects stale revisions
before admitting those calls. Once admitted, the request stays bound to its session epoch through asynchronous work. Explicit lock remains available
to tabs with an outdated snapshot.

The worker authorizes protected calls. `vault.status`, `vault.sessionExpiresAt`, and `vault.sessionMinutes` are read-only local snapshots.
The Service updates lifecycle state before emitting `vault:status-changed` on its local Bus. The worker broadcasts changes to every connected tab,
including the initiator. Successful entity mutations emit `vault:changed` with `kind` (`secret`, `passkey`, `key`, or `certificate`) and `action`
(`saved` or `removed`).

### Resetting the Vault

Open **Preferences → Vault → Reset**, choose **Reset vault**, and confirm the named Profile. Reset is available when Vault is
uninitialized, locked, unlocked, or unable to complete storage discovery. It requires browser storage coordination and explicit confirmation.
A master password, Passkey, and successful worker handshake are unnecessary.

```js
await vault.reset({confirm:true});
await vault.ready(); // Discover the uninitialized replacement.
```

The only accepted option is the enumerable own data property `confirm:true`. The Service deletes the exact Vault database bound to its
original application mount and Profile. This permanently removes all Vault resources, local Passkey
registrations, DEK wrappers, and persisted authentication settings. Independent Identities retain their UUIDs, claims, revisions,
timestamps, and usage history. Preferences, logs, Filesystem definitions, optional modules, OPFS, browser permissions, and storage
for other Profiles and mounts are preserved.

The document takes shared Profile admission where applicable, a non-queueing exclusive reset-intent lock for this Vault, then the
exclusive Vault generation lock. [Cooperative maintenance](../60-adr/0009-cooperative-indexeddb-maintenance.md) requests worker shutdown.
The worker cancels interactions and requests, invalidates the session, drains admitted work, and closes storage before releasing its lock.
The reset requires no exclusive Identity lock and does not invalidate independent Identity metadata handles.
An older worker that cannot release the same generation lock can prevent preparation.
Close other application tabs or restart the browser before trying again.

After submission, IndexedDB deletion must settle before the live initiator releases the restart barrier. `vault:reset-changed` reports
`preparing`, `deleting`, `blocked`, `completed`, or `failed`. `vault.resetProgress` exposes the locally observed in-progress phase or
`null`. These notifications are refresh hints. While blocked, the original Promise remains pending. Close tabs or tools holding the
database open and allow that request to finish. A second reset rejects as busy while admission is held. A failed preparation can
invalidate the previous unlocked session. Restarting Vault requires fresh authentication if storage still exists.

The Promise resolves only after IndexedDB confirms deletion. If the initiating document is destroyed, JavaScript cannot report that
outcome or retain Web Locks. A surviving native deletion stays ahead of later opens in IndexedDB's connection queue for the same
storage key and database name. Another document can observe release of reset admission as `idle` and rediscover storage. An interrupted
operation triggers no automatic retry. Discovery can find the intact Vault, a fresh uninitialized Vault, or storage that remains
temporarily unavailable. Creating the next Vault and enrolling a new Passkey are explicit actions.

Generation loss invalidates admitted protected operations and existing authentication dialogs and editors. Use a fresh Identity handle
for protected work after reset. Independent Identity metadata remains accessible through the original active Identity runtime.

Reset removes local credential representations. Authenticators and credential managers can retain the WebAuthn credential and may
need separate cleanup. Remote tokens, passwords, certificates, and other credentials remain subject to revocation by their issuers.
Deletion supplies no secure physical erasure guarantee. The maintenance protocol assumes cooperation within the browser origin.

### Identity-only storage replacement

The internal [Identity replacement](70-identity.md#identity-storage-generations) explicitly stops the dependent worker even though it does
not modify the Vault database. The Vault generation lock retains its physical database name and stays exclusive through Identity commit
or abort. Before it releases the lock, the old worker stops admitting work, revokes grants, cancels requests and response streams, drains
transactions (including Identity usage), and disposes its unlocked session, owner registry context, and routing state.

The next worker must authenticate normally and validate owners against the replacement registry. It does not replay work from the old
worker. The encrypted records and authentication wrappers are unchanged. Valid resources with absent owners remain persisted as verified
orphans; missing owners exclude Connections from automatic routing. Restoring an original UUID can restore eligibility, but cannot revive
an obsolete handle. Authenticated ownership failures are still integrity failures, never verified orphans.

### Changing the master password

In unlocked Vault Preferences, choose **Change master password**, enter the current password, and confirm the new one. The Service API takes
only the two credentials; confirmation is handled by the Page:

```js
await vault.changePassword({ currentPassword, newPassword });
// vault.status is now "locked".
```

Changing the password requires an initialized, unlocked Vault and the current master password, even after passkey unlock. The new password must
be cryptographically different from the current one and contain at least 12 Unicode code points. Distinct strings can produce equivalent
credentials. Passwords are accepted as supplied, including spaces and Unicode, and are never persisted or logged. The operation never prompts
for authentication or retries automatically.

The worker verifies the current wrapper using its persisted parameters. The replacement uses the greater of the existing iteration count and the
600,000-iteration creation policy, so an existing stronger configuration is not downgraded. The worker derives a new KEK with a fresh 16-byte
salt and rewraps the same DEK with AES-256-GCM and a fresh IV. It tests the current password against the proposed wrapper using the replacement
parameters and rejects the change if the password still unwraps it. This rejection leaves the active session and its deadline intact.
A protected transaction checks the Vault identity, complete KDF configuration, and wrapped key bytes before atomically replacing only the password
wrapper. Concurrent settings changes are preserved. Bad credentials, superseded sessions, or conflicting writes cannot replace the wrapper.
The worker locks all connected tabs after a successful commit and before acknowledging it.

While the editor shows **Changing password**, Cancel, the stack back button, the backdrop, and Escape are disabled for dismissal. The worker's
acknowledgement closes the editor and returns to the locked Vault management Page. A failed submission with the original session still active
allows another attempt. Browser history, navigation that removes the editor, and tab or browser closure can still dismiss it. The editor clears
its fields when it unmounts and discards late results. The worker aborts an uncommitted write when it observes request cancellation in time.
If the write has committed, the new password is authoritative and Vault locks even if the initiating document cannot receive the acknowledgement.

The previous password no longer unlocks the current password wrapper. Existing encrypted items and passkeys remain valid. There is no rollback
protection: previously exported backups or captured wrappers remain usable with their original credentials, and an earlier weaker wrapper can
still be attacked at its original cost. Changing the password does not recover from a compromised DEK. Using a passkey to reset a forgotten
master password is not supported, and full DEK rotation would be a separate feature.

### Operational usage

All five collections expose read-only `lastUsedAt` metadata. New records start at `null` (**Never** in Preferences). The lists show the localized
date and time to the minute. Saved entity editors show the full localized date and time under **Advanced**. Usage is recorded only for:

| Collection | Qualifying operation |
| --- | --- |
| Secrets | Successfully reading and decoding an existing value, including JSON `null` and reads made while opening an editor. |
| Keys | Successful signing or verification that returns `true`. |
| Certificates | None: Vault stores certificates but does not execute operations with their contents. |
| Passkeys | Successful PRF-based Vault authentication, for the registration selected by WebAuthn. |
| Connections | A valid final HTTP response to an admitted Fetch or saved Connection test, recorded at response headers. Draft tests do not record usage. |

HTTP error responses count as Connection usage; the timestamp does not prove that the server accepted the credentials. Failed network requests,
requests cancelled before final response headers, intermediate Digest challenges, and tests of unsaved or replacement configurations do not count.
Only the selected persisted Connection can record usage. AuthenticatedFetch uses the same Vault Connection path. Metadata reads, management,
password authentication, enrollment, and realm identity checks do not record usage.

Vault records the first qualifying usage in each newer UTC calendar minute, preserving the actual seconds and milliseconds. Activity in the same
minute or an older minute does not overwrite that timestamp. Two uses seconds apart can therefore both qualify if they cross a minute boundary.
A fresh record snapshot can skip the write transaction entirely. Otherwise, a protected IndexedDB read/modify/write rechecks the entity identity
and minute against the current record and merges only `lastUsedAt`, preserving current ciphertext and configuration. This reduces writes without
timers, background flushing, extra stores, or extra credential decryption.

Recording is best effort. Usage does not change `createdAt`, `modifiedAt`, `revision`, Connection mutation preconditions, routing state, or the
session deadline. It does not emit `vault:changed` or any usage event; normal metadata reads and Preferences refreshes show committed values.
Metadata updates and configuration replacements preserve usage; removing and recreating an entity starts with `null`.

Successful associated Secret reads, Key operations, and qualifying saved Connection activity also update
[Identity usage](70-identity.md#operational-usage) independently of the resource timestamp. Vault authentication never records Identity usage.
For Connections, Vault revalidates the session, owner, and exact saved credential generation under short admission after the response;
it holds no lifecycle lock for remote I/O or streaming.

The timestamp is plaintext local metadata, so code with database access can observe patterns of activity. It is not tamper-proof or a complete
audit history. Earlier alpha records that lack required usage metadata are incompatible; Vault neither migrates nor deletes them.

### Resource names

| Resource | Name required | Lowercase slug | Immutable |
| --- | --- | --- | --- |
| Secret | Yes | Yes | Yes |
| Key | Yes | Yes | Yes |
| Certificate | Yes | Yes | Yes |

Choose a name at creation, using lowercase ASCII letters or digits with single hyphens between segments. Names are unique within each collection
and ownership scope. The same name can be reused after deletion, which creates a new UUID. For a human-readable display name, edit the optional Label.

### Secrets

```js
// In an Identity Provider workflow with its management handle.
await management.secrets.set("api-token", "secret", { label: "Production token", description: "Production API token" });
const exists = await identity.secrets.has("api-token");
const token = await identity.secrets.get("api-token");
const tokenWithoutPrompt = await identity.secrets.get("api-token", { interactive: false });
const info = await identity.secrets.getInfo("api-token"); // includes immutable id, name, label, timestamps, and revision
const entries = await identity.secrets.list();
await management.secrets.remove("api-token");
```

Reading Secret values or metadata and changing Secrets require an unlocked vault. `identity.secrets.get()` can authenticate transparently.
The Service opens the configured Page when the vault is locked or uninitialized, waits for initialization or unlocking, confirms the active
session, and continues the original lookup. A missing secret
still returns `undefined`, including after creating an empty vault. Cancellation rejects with an `AbortError`; it is never represented by
`undefined`. Pass `{ interactive: false }` in automated Tasks, background work, or any call path where UI must not appear. Identity handle methods accept the same interaction option.

`identity.secrets.has(name)` authenticates the exact Secret name in the selected Identity. Use `{interactive:false}` for a non-interactive check.

Concurrent interactive `identity.secrets.get()` calls in one tab share its authentication dialog, then resume independently against the resulting
shared session. An unlock in another tab can satisfy the authentication Page; a global lock invalidates pending retrievals. Cancellation rejects
every caller waiting on that dialog, and a dialog load error is propagated. A non-interactive caller neither opens nor waits for a dialog.
Only a worker response saying that authentication is required *before* lookup can prompt. An interrupted lookup is never automatically retried.
When a caller abandons that challenge, the document revokes its exact request on the original worker port. Cancellation of one waiter leaves
other grants and the shared dialog available. The worker binds each grant to the port, method, owner, session transition, barrier, and
interaction policy. The document keeps the original operation arguments and uses that snapshot on resume. The grant itself holds no full
argument payload. A consumed or revoked grant cannot resume.
The same authentication flight serves interactive [Identity-scoped calls](70-identity.md#scoped-vault-resources). Direct Vault defaults are unchanged:
`secrets.get()` and `connections.fetch()` can prompt by default. Direct protected management and `connections.test()` do not prompt.

Each Secret has an immutable UUID generated with `crypto.randomUUID()` as its IndexedDB primary key and encryption identity. Its
`identityId` selects the immutable ownership scope. The immutable `name` is used for lookup within that scope.
The optional `label` can repeat. An unset label is reported as an empty string.

`identity.secrets.getInfo()` and `identity.secrets.list()` return `id`, `identityId`, `name`, decrypted `label`, decrypted `description`, `createdAt`, `modifiedAt`,
nullable `lastUsedAt`, and current `revision`, without secret values. A new secret receives one timestamp for both `createdAt` and `modifiedAt` and starts at revision `1`.
Every successful `management.secrets.set()` update preserves `id`, `name`, ownership, and `createdAt`. It sets `modifiedAt` and increments
the revision exactly once, even when the value is unchanged.

Descriptions default to an empty string. Passing `{ description }` or `{ label }` to `management.secrets.set()` changes that encrypted field; omitting a field
preserves it. An empty string clears the corresponding field.

Revisions are current metadata, not stored historical versions. The Vault Service provides no revision history, rollback, or optimistic-
concurrency guarantee. Callers cannot supply ids, timestamps, or revisions through `management.secrets.set()` options.

### Keys

A Secret stores an application value. A passkey registration wraps the vault DEK for authentication. A Key stores a distinct asymmetric signing
key pair generated by native Web Crypto. The Keys API manages those pairs and uses them to sign bytes and verify signatures.

| Algorithm | Applicable parameters | Defaults |
| --- | --- | --- |
| `ECDSA` | `namedCurve` of `P-256`, `P-384`, or `P-521` | `P-256` |
| `Ed25519` | Algorithm only | — |
| `RSA-PSS` | `modulusLength` of 2048, 3072, or 4096 bits and `hash` of `SHA-256`, `SHA-384`, or `SHA-512` | 3072 bits and `SHA-256` |
| `RSASSA-PKCS1-v1_5` | Same modulus lengths and hashes as RSA-PSS | 3072 bits and `SHA-256` |
| `ML-DSA-44` | Algorithm only, NIST category 2 | — |
| `ML-DSA-65` | Algorithm only, NIST category 3 | — |
| `ML-DSA-87` | Algorithm only, NIST category 5 | — |

Omitting `algorithm` selects ECDSA. The service defaults only omitted applicable parameters and rejects incompatible or out-of-range values.
RSA generation uses a fixed public exponent of 65537. ECDSA and Ed25519 creation take no hash parameter.
Algorithm availability depends on the browser's Web Crypto implementation. An unsupported generation request reports the selected algorithm
and leaves the vault unchanged. For general-purpose post-quantum signing, choose **ML-DSA-65**. Creating a Key requires native generation and
PKCS#8 and SPKI export in the SharedWorker. Signing requires PKCS#8 import and signing. Verification requires SPKI import and verification.
When a required operation is unavailable, the worker reports the selected algorithm. Existing ML-DSA Keys remain readable and manageable.

```js
// In an Identity Provider workflow with its management handle.
await management.keys.create("default-key");
await management.keys.create("document-signing", { algorithm: "ECDSA", namedCurve: "P-384", label: "Document signing" });
await management.keys.create("ed25519-signing", { algorithm: "Ed25519" });
await management.keys.create("pss-signing", { algorithm: "RSA-PSS" }); // 3072 bits and SHA-256
await management.keys.create("rsa-signing", { algorithm: "RSASSA-PKCS1-v1_5", modulusLength: 4096, hash: "SHA-512" });
const exists = await identity.keys.has("document-signing");
const info = await identity.keys.getInfo("document-signing");
const keys = await identity.keys.list();
await management.keys.update("document-signing", { label: "Production signing" });
await management.keys.remove("document-signing");
```

| Method | Behavior |
| --- | --- |
| `management.keys.create(name, options?)` | Generates a new pair and returns its metadata with effective parameters. A duplicate name rejects without changing the existing Key. |
| `identity.keys.has(name)` | Authenticates the exact name without returning descriptive metadata. |
| `identity.keys.getInfo(name)` | Returns metadata for one Key, or `undefined` if absent. |
| `identity.keys.list()` | Lists Key metadata in the same name order as `identity.secrets.list()`. |
| `management.keys.update(name, metadata, options?)` | Updates the label, description, or both. Omitted fields keep their values. An empty string clears its field, and an empty object leaves the record unchanged. |
| `management.keys.remove(name)` | Removes the Key and its encrypted private material if present. |
| `identity.keys.sign(name, data)` | Signs the data with the selected private key and returns a fresh `ArrayBuffer` containing the signature. |
| `identity.keys.verify(name, data, signature)` | Uses the selected public key and returns `true` for a valid signature or `false` for an invalid signature. |

Returned metadata includes the immutable UUID `id`, `identityId`, `name`, display `label` and `description`, `algorithm`,
`usages`, `publicKey`, `fingerprint`, UTC `createdAt` and `modifiedAt` timestamps, nullable `lastUsedAt`, and `revision`. The public key is standard Base64-encoded
DER SubjectPublicKeyInfo (SPKI). The fingerprint is the lowercase hexadecimal SHA-256 digest of the DER bytes before Base64 encoding. Both
timestamps start with the creation time. A committed metadata update advances the revision from its initial value of 1 and sets `modifiedAt`.
ECDSA metadata includes `namedCurve`. RSA metadata includes `modulusLength` and `hash`. Ed25519 and ML-DSA have only the `algorithm` identifier.
Irrelevant parameters are omitted from storage and returned metadata. Edits preserve the UUID, algorithm and its effective parameters, key pair,
public key, fingerprint, and creation time.

Key operations use the current session, authenticated by password or Passkey.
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
| ML-DSA-44, ML-DSA-65, ML-DSA-87 | Pure ML-DSA with an empty context, using the supplied bytes directly |

Signatures use the native Web Crypto binary formats, including fixed-width IEEE P1363 (`r || s`) for ECDSA. The service derives the parameters
from the authenticated Key. Verification uses only the public key, and a valid result establishes that the signature matches that key and message.
External certification and trust are outside the scope of this result.

```js
const data = new TextEncoder().encode("Hello XShell");

await management.keys.create("document-signing");

const signature = await identity.keys.sign("document-signing", data);
const valid = await identity.keys.verify("document-signing", data, signature);
```

ML-DSA follows [NIST FIPS 204](https://csrc.nist.gov/pubs/fips/204/final). Its private PKCS#8 and public SPKI encodings follow
[RFC 9881](https://www.rfc-editor.org/rfc/rfc9881.html). Signatures are raw byte strings of 2,420, 3,309, and 4,627 bytes respectively.
The existing AES-256-GCM DEK continues to protect the encrypted private key and other Vault data. Vault storage protection, TLS, and the other
authentication providers have their own security properties.

```js
try {
    const name = "post-quantum-signing";
    await management.keys.create(name, {algorithm:"ML-DSA-65"});
    const data = new TextEncoder().encode("Hello XShell");
    const signature = await identity.keys.sign(name, data);
    const valid = await identity.keys.verify(name, data, signature);
    const {publicKey, fingerprint} = await identity.keys.getInfo(name);
    showVerificationResult({valid, publicKey, fingerprint});
} catch (error) {
    showVaultError(error.message);
}
```

An invalid binary signature, including one with an incorrect length, returns `false`. Invalid arguments, a missing Key, a damaged Key identity
or required key material, browser algorithm errors, and a locked or expired session reject. Removing, renaming, or replacing the selected Key
during an operation also causes rejection. Signing and valid verification can record usage, but they do not change Key configuration,
emit mutation events, or move the session deadline.

### Passkeys

```js
const registration = await vault.passkeys.add({ id: "work-laptop", password, description: "Work computer" });
const expected = item => ({expectedRegistration:item.registration, expectedRevision:item.revision});
await vault.passkeys.update(registration.id, {label:"Workstation", description:"Primary workstation"}, expected(registration));
const current = (await vault.passkeys.list()).find(item => item.id === registration.id);
await vault.passkeys.remove(current.id, expected(current));
```

Each passkey has a caller-chosen XShell `id` that can be reused after removal. Use lowercase ASCII letters and digits, with optional single
hyphens between groups. `vault.passkeys.add()` and `vault.passkeys.list()` return `id`, `registration`, `label`, `description`, `createdAt`,
`modifiedAt`, `lastUsedAt`, and `revision`. Listing is available while locked. The opaque `registration` token identifies one enrollment.
An omitted label is stored as an empty string. The passkey ID is the fallback display name in the UI and in WebAuthn enrollment.
Use the XShell ID to select a passkey for unlock, update, or removal. Omitting the ID on unlock lets WebAuthn select among registered credentials.

`vault.passkeys.add()` requires an unlocked session and master-password reauthentication before prompting for WebAuthn. It checks ID uniqueness before
the prompt and enforces uniqueness of both the XShell ID and credential ID within the write transaction. `vault.passkeys.update()` accepts a label,
a description, or both. An empty label clears it. The ID, creation time, PRF salt, and wrapped DEK are immutable.

Both management mutations require an unlocked Vault. Supply both `expectedRegistration` and `expectedRevision` to match the observed
enrollment in the write transaction. A missing, replaced, or revised registration rejects with `vault-passkey-conflict`.
Omitting the pair preserves unconditional behavior. An unconditional update requires a matching ID, and removing a missing ID is a no-op.
Revision starts at 1 and advances with each metadata update. The Preferences editor and removal confirmation use both observed values.

### Certificates

Certificates store opaque encrypted files independently of Keys. Select the classification and format at import.

| Classification | Formats | File selection hints |
| --- | --- | --- |
| Public (`public`) | PEM (`pem`), DER (`der`) | `.cer`, `.crt`, `.pem`, `.der` |
| Personal (`personal`) | PKCS#12 (`pkcs12`) | `.pfx`, `.p12` |

Importing a file does not establish certificate validity, trust, private-key availability, or PKCS#12 password correctness.
Vault preserves every original byte internally, including any protection already applied to a personal container. The public Vault API exposes
only metadata for both classifications and provides no way to retrieve the stored bytes. Import accepts an `ArrayBuffer` or
typed-array view of 1 byte to 10 MiB and requires a safe original filename. It copies the supplied bytes and rejects duplicate names within the ownership scope.

```js
// In an Identity Provider workflow with its management handle.
await management.certificates.import("company-ca", bytes, {
    type: "public", format: "pem", fileName: "company-ca.pem", label: "Company CA"
});
const exists = await identity.certificates.has("company-ca");
const info = await identity.certificates.getInfo("company-ca");
const entries = await identity.certificates.list();
await management.certificates.update("company-ca", { description: "Internal CA file" });
await management.certificates.remove("company-ca");
```

Certificate operations require an unlocked Vault. Pass `{interactive:false}` to disable prompting.
`getInfo()` returns `undefined` for missing names. `list()` returns metadata sorted by name.
Metadata includes the immutable UUID and owner, original filename, type, format, size in bytes, and the lowercase hexadecimal SHA-256 digest of the complete
file. The digest identifies the original file bytes. Label and description can be changed. Revisions start at 1 and increment on
committed changes, alongside `modifiedAt`. Empty updates and removal of missing records are no-ops.
Certificate processing and cryptographic operations may be added separately in the future.

### Identities

The [Identities Service](70-identity.md) stores public metadata independently of Vault. Use its handles to access owned Vault resources.
[Identity removal](70-identity.md#restricted-removal) authenticates ownership across all four Vault resource collections. Explicit cascade deletes
associated resources in one Vault transaction before the separate Identity registry deletion.

### Connections

A Connection binds an immutable lowercase slug name, destination realm, and provider to one existing independent Identity. The name and
normalized realm are each unique within that owner. The provider account and destination are independent of the Identity's issuer and subject.

| Connection API | Behavior |
| --- | --- |
| `management.connections.create(name, { realm, authType, authInfo, label?, description? })` | Creates a Connection and returns detached metadata. |
| `identity.connections.has(name)` | Checks the exact name within the authenticated owner scope. |
| `identity.connections.getInfo(name)` | Returns metadata, or `undefined` if absent. |
| `identity.connections.list()` | Lists this Identity’s Connection metadata by name. |
| `management.connections.update(name, metadata, { expectedId?, expectedRevision? })` | Edits label or description and optionally replaces the entire confidential configuration. |
| `management.connections.remove(name, { expectedId?, expectedRevision? })` | Removes only the selected Connection if present. |
| `vault.connections.listProviders()` | Returns detached provider schemas. Available while Vault is locked. |
| `vault.connections.fetch(input, init?)` | Executes authenticated Fetch with automatic routing or a qualified Connection reference. May prompt for Vault authentication. |
| `identity.connections.test(options, { signal }?)` | Tests a saved Connection or a draft using GET within its realm. |

All methods are asynchronous. Connection writes use the provider's managed Identity handle. Management and tests require an unlocked Vault. Connection metadata contains `id`, `identityId`, `name`, `label`,
`description`, `authType`, `realm`, `createdAt`, `modifiedAt`, `lastUsedAt`, `lastTestedAt`, `lastTestSucceeded`, and `revision`.
The worker keeps saved `authInfo` confidential.
Committed mutations publish `vault:changed` with `kind:"connection"` and `action:"saved"` or `"removed"`.

Supply both `expectedId` and `expectedRevision` to update or remove the record observed by `getInfo()` or `list()`. The worker checks both
in the writing transaction. A missing, replaced, or revised record rejects a conditional mutation. An update that supplies `authInfo` must
supply the complete provider configuration. Omitted metadata is preserved. A nonempty update advances the revision by one.

#### Providers and realms

| ID | Configuration |
| --- | --- |
| `httpBasic` | Requires nonempty `username` and `password` strings. The username cannot contain a colon. Uses UTF-8 Basic authentication. |
| `httpBearer` | `{ token, expiresAt?, refresh? }`. Uses an RFC 6750 bearer token in the Authorization header. |
| `httpApiKey` | `{ headerName, apiKey }`. Uses a custom `X-` header (for example `X-API-Key`), excluding reserved names such as routing and method-override headers. No query-string credentials. |
| `httpAuthorization` | `{ scheme, token }`. Sends a preconfigured credential in `Authorization` under a custom HTTP authentication scheme. |
| `httpSignature` | `{ algorithm, keyId, key }`. Signs requests with ECDSA P-256/SHA-256, HMAC-SHA256, or ML-DSA. |
| `httpDigest` | `{ username, password }`. Answers a SHA-256 Digest challenge with `qop=auth` for bodyless GET and HEAD requests. |

Each trusted built-in provider declares a static JSON Schema named `optionsSchema`. The Vault SharedWorker validates the entire `authInfo`
object against that schema on creation, replacement, testing, and after decryption for Fetch. Each implementation owns its operation and uses the
worker's guarded Fetch helper. The schemas enforce required fields and reject additional properties. Passwords, bearer and custom Authorization tokens,
API keys, and signing keys are marked `writeOnly: true` so `x-schema` renders them as confidential fields.

Connection creation, Fetch, and tests require HTTPS. HTTP Basic also accepts `http://localhost` and `http://127.0.0.1` on any port.
The other five providers accept those exact loopback hosts over HTTP only when Vault loads from an XShell development generation
(`<version>.dev`). HTTP sends provider credentials without transport encryption. Connections with disallowed realms can still be
listed and removed.
Existing HTTP Basic Connections with an empty password need a replacement configuration before they can be used for Fetch.

Realms normalize to a path ending in one slash. Credentials, fragments, realm queries, and ambiguous paths such as encoded separators
are rejected. Routing uses the exact scheme, hostname, and effective port, plus case-sensitive whole path segments. For example,
`https://example.com/app/` matches `/app` and `/app/files`. Query parameters have no effect on selection.

For automatic routing, the worker authenticates the persisted names, owners, providers, and realms across the routing inventory before
filtering against the authoritative Identity registry. A valid Connection with a missing owner stays persisted and ineligible; a damaged
routing record or unreadable registry fails the operation. Exact cached name ciphertext can skip repeated authentication in the same session.
The most specific eligible whole-segment realm wins. Equally specific matches reject with `connection-ambiguous`.

Use `connection: "work"` to restrict automatic routing to one Identity, or `connection: "work:api"` to select exactly one of its Connections,
even if a more specific realm matches. Omitted or `undefined` references leave global routing unrestricted. Null, empty and malformed
references reject. Both segments use the [shared lowercase slug convention](60-authentication.md#sending-a-request); names match exactly,
not by label or inferred UUID format.

For explicit Connection selection, the worker authenticates the selected record, checks its owner, and enforces the same destination and
provider transport policy as automatic routing. A missing selected Identity reports `identity-not-found`; a missing Connection or one outside
the selected owner reports `connection-not-found`; an out-of-realm destination reports `connection-realm-mismatch`. There is no fallback.

The worker resolves the Identity name using the unique name index of the admitted mount and Profile. A scoped Identity handle instead checks
its bound UUID and rejects a reference whose Identity name does not match that owner. Names are portable references; UUIDs identify particular
persisted entities. A new name-based request may resolve a reused name after deletion, but revalidation cannot switch an admitted request to a
different Identity, Connection, or credential snapshot.

The worker uses three short shared lifecycle admissions:

1. Validate the session, registry, route, and provider restrictions. Register the operation before releasing admission for upload handoff.
2. After handoff, revalidate the session, owner, route, and ciphertext. Decrypt only the selected credentials. Release admission before provider execution.
3. Before each outbound dispatch, including each Digest request, revalidate again. Invoke native Fetch inside admission and release it before
   awaiting response headers. Upload reads, provider signing, remote challenges, and response streaming run outside lifecycle admission.

```js
// Configure the personal and work Connections using their Identity Providers.
const realm = "https://api.example/";

const reports = await authenticatedFetch(realm + "reports/latest");
const workProfile = await authenticatedFetch(realm + "profile", {connection:"work:api"});
const personalProfile = await vault.connections.fetch(realm + "profile", {connection:"personal"});
```

Removing or replacing a Connection's credentials cancels affected requests, including active response streams. The worker cancels an owner's
draft tests after committed Identity removal. Public Identity edits preserve eligibility. Lock, expiry, a new session, worker disconnection,
and generation shutdown invalidate affected operations. Profile maintenance drains the worker before taking Identity locks.

#### Bearer expiration and renewal

Token-only configurations such as `{"token":"opaque-access-token"}` remain static. With an explicit `expiresAt`, Vault checks the access
credential before dispatch. The expiration instant itself counts as expired. Both credentials are opaque, and UTC timestamps support
up to seven fractional digits. If present, the refresh expiration must be at or after the access expiration.

```json
{
    "authType": "httpBearer",
    "realm": "https://server.example/api/resources/",
    "authInfo": {
        "token": "opaque-access-token",
        "expiresAt": "2026-12-15T18:00:00Z",
        "refresh": {
            "endpoint": "https://server.example/api/login/refresh",
            "value": "opaque-refresh-token",
            "expiresAt": "2026-12-22T18:00:00Z"
        }
    }
}
```

An eligible request to the resource realm can renew at access expiry if the refresh credential is still valid and has a configured endpoint.
The endpoint must be an unambiguous HTTPS URL on the normalized resource origin. Embedded credentials, queries, fragments and unsafe paths
are rejected. The separate endpoint may sit outside the resource path. The provider posts only the refresh value in the JSON body to that
exact URL. Renewal omits cookies and referrers, disallows redirects and caching, and applies a 15-second deadline and a 1 MiB JSON body limit.

The worker validates the complete response, then replaces encrypted `authInfo` in one revision-checked Connection update. A returned refresh value
replaces the old one. If the response omits refresh credentials, only the configured `refresh.endpoint` is retained in the refresh object.
Renewal requires both `refresh.value` and `refresh.expiresAt` in addition to the endpoint.
Concurrent requests for that Connection queue behind a Web Lock and re-read the committed credentials. Independent Connections use separate locks.
Cancelling the active request retires its renewal. After a failed renewal, another waiting request may make its own attempt once it acquires
the lock. Each request attempts renewal at most once.

Routine renewal lets previously dispatched requests finish, including requests waiting for headers and requests with open response streams.
Before a new dispatch, the worker checks the saved credential snapshot and access deadline. A request still in preparation uses valid committed
credentials or fails before dispatch. Manual replacement, including interactive reauthentication, still cancels admitted Connection operations.
Connection or Identity deletion, Vault locking, reset or generation changes, and caller cancellation keep their existing cancellation scope.

A request that needs renewal runs only after a successful commit and final admission check. HTTP 401 or 403 from the resource never triggers
renewal or replay. Missing, expired or rejected refresh credentials and older configurations without a refresh endpoint require reauthentication
or explicit credential replacement. Network and server failures, timeouts and invalid responses produce sanitized errors and leave the saved
configuration intact. If a server immediately invalidates a rotated refresh credential's predecessor and the local update fails, the saved
credential may require interactive reauthentication. A Connection test uses the current valid access credential and rejects expired credentials
without renewing or replacing saved or draft credentials.

The Connection editor's **Keep current configuration** option preserves the entire encrypted configuration. **Replace entire configuration**
stores the submitted configuration in full. A token-only replacement clears the previous expiration and refresh configuration.

#### HTTP Authorization

```js
// In the Identity Provider management workflow.
await identity.connections.create("custom-api", {
    authType: "httpAuthorization", realm: "https://api.example/custom/", authInfo: {scheme: "Token", token: customToken}
});
```

The worker sends `Authorization: Token <credential>` in this example. The scheme follows HTTP authentication token syntax. Custom schemes
such as `Token`, `ApiKey`, and `Custom` are supported. The nonempty credential must use printable ASCII without leading or trailing whitespace.
Reserved schemes are case-insensitive and include Basic, Bearer, Digest, NTLM, and Negotiate. This provider sends a credential preemptively
and performs no challenge negotiation.

#### HTTP Message Signature

```js
// In the Identity Provider management workflow.
await identity.connections.create("signed-api", {
    authType: "httpSignature",
    realm: "https://api.example.com/",
    authInfo: {
        algorithm: "hmac-sha256",
        keyId: "application-key",
        key: encodedSharedSecret
    }
});
```

Select the algorithm explicitly. The key ID is a nonempty printable ASCII string up to 256 characters. All algorithms require canonical
standard Base64 for `key`, with at most 4,096 characters and no whitespace or PEM markers.

- `ecdsa-p256-sha256` uses asymmetric authentication. Enter an externally generated ECDSA P-256 private key in PKCS#8 DER and register
  the corresponding public key with the verifier. The XShell server accepts the complete public PEM in `publicKeyPem`. The signature is 64 bytes.
- `hmac-sha256` uses symmetric authentication: the client and verifier hold the same confidential key. XShell requires at least 32 decoded
  bytes. Use cryptographically random key material, not a password. The worker applies HMAC-SHA256 ([RFC 2104](https://www.rfc-editor.org/rfc/rfc2104.html))
  directly to the signature base and sends the full 32-byte result. The XShell server takes the same Base64 value in `secretKey`.
- `ml-dsa-44`, `ml-dsa-65`, and `ml-dsa-87` use the corresponding ML-DSA parameter set. Supply an externally provisioned private seed of
  exactly 32 decoded bytes, bound to the selected algorithm. The worker imports it with native Web Crypto's `raw-seed` format.
  The remote verifier enrolls the corresponding public key through its existing trust mechanism. The Connection owns its seed independently
  of the Vault Keys collection. See [C2SP HTTP Signature Algorithms v1.0.1](https://c2sp.org/httpsig-pq@v1.0.1).

The verifier must associate each registered key ID with its permitted algorithm and reject a different `alg` instead of trusting the request's
advertisement. There is no algorithm fallback. The worker validates keys before saving or replacing a configuration and after decrypting a saved
configuration for use. It imports non-extractable, signing-only keys for the current operation and stores only the encrypted configuration.

During alpha, `{ keyId, privateKey }` was replaced by `{ algorithm, keyId, key }` without automatic migration. Existing Connections can still be
managed or removed, but their full configuration must be replaced before a saved Connection test or Fetch. Replacement can also change the
algorithm without changing the Connection's identity, provider type, or realm.

All algorithms use the same restricted [RFC 9421](https://www.rfc-editor.org/rfc/rfc9421.html) profile. The worker emits `Signature-Input` and
`Signature` using the `xshell` label and `xshell-v1` tag. It covers `@method`, `@target-uri`, `content-digest`, `content-type` when present, and
stable application headers in name order. Signature parameters include `created`, `expires` (60 seconds after creation), a random per-request
`nonce`, `alg`, and `keyid`. Caller-supplied signature and authentication fields are rejected, along with unstable browser-controlled fields and
header values outside ASCII and horizontal tab.

ML-DSA signs the exact ASCII signature base with an empty context. The raw signature is serialized as a Structured Fields byte sequence. The
Base64 payloads alone are 3,228, 4,412, and 6,172 characters for `ml-dsa-44`, `ml-dsa-65`, and `ml-dsa-87` respectively. The server and all
intermediaries must allow the resulting field and total header sizes. Successful local signing still requires compatible remote verification.
Without native seed import or signing support, the operations requiring it report an unsupported algorithm. Existing Connections stay visible
and can be edited descriptively or removed. See the [request example](60-authentication.md#post-quantum-http-message-signatures).

The worker buffers at most **8 MiB** of serialized request content before dispatch. It sends those same bytes with a SHA-256 `Content-Digest` per
[RFC 9530](https://www.rfc-editor.org/rfc/rfc9530.html), including the digest of empty content for a bodyless request. Native FormData serialization
and its multipart boundary are preserved. Oversized or cancelled uploads stop during body reading. Responses can still be consumed progressively.
The transport follows the HTTPS and development-localhost policy above. It omits ambient credentials and rejects redirects.

#### HTTP Digest

```js
// In the Identity Provider management workflow.
await identity.connections.create("digest-api", {
    authType: "httpDigest", realm: "https://api.example/digest/", authInfo: {username: "admin", password: digestPassword}
});
```

This restricted [RFC 7616](https://www.rfc-editor.org/rfc/rfc7616.html) profile supports SHA-256 with `qop=auth` and bodyless GET and HEAD.
Credentials are nonempty printable ASCII. Usernames cannot contain a colon. The provider preserves credential whitespace and supports ASCII challenge
realms and UTF-8 challenge realms advertised with `charset=UTF-8`. Nonce and opaque values use printable ASCII.

The first request is anonymous and must return HTTP 401 with a usable `WWW-Authenticate: Digest` challenge. The worker selects a supported challenge,
discards the intermediate body, and sends at most one authenticated follow-up through the same guarded transport. Digest covers the method and exact
path and query. Each exchange uses a fresh cryptographically random client nonce. The authentication realm and any server `domain` parameter cannot
expand Vault's destination realm.

The worker allocates nonce counts per saved Connection, credential generation, server authentication realm, and server nonce. A new counter starts
at `00000001` and advances atomically as eight lowercase hexadecimal digits. Allocated counts are consumed even if a request fails or is cancelled.
Saved Connection tests share the same counts as authenticated requests. An unsaved test uses its own single exchange.

The worker keeps up to 1,024 counters for the active Vault session. It retains existing counters and rejects new entries when that limit is reached.
A counter stops after `ffffffff`. Replacing credentials or removing a Connection discards the associated counters. Locking, session expiry, and session
replacement clear all counters. Nonce state lives only in worker memory and is lost when the SharedWorker terminates or restarts.

An anonymous success or unusable challenge fails the operation. The authenticated request's final HTTP response is returned, including errors.
The profile excludes MD5, session algorithms, SHA-512-256, `auth-int`, challenges without qop, username hashing, stale-nonce retries, and `rspauth`
verification. It relies on HTTPS for server authentication.

#### Requests, responses, and cancellation

Prefer the injectable [Authenticated Fetch Service](../10-architecture/100-services.md#authenticated-fetch) when a consumer only needs to make
requests. It forwards calls to the API below without modifying their arguments or results. The Vault worker owns authentication,
routing, worker execution, and cancellation.

```js
// Use a configured realm you control; this example sends no real credentials.
const reply = await vault.connections.fetch("https://storage.example/files", {
    method: "POST", body: file, signal: abortController.signal, interactive: false
});
if (!reply.ok) throw new Error(`Upload failed: ${reply.status}`);

const download = await vault.connections.fetch("https://storage.example/download");
await download.body.pipeTo(writable);
```

By default, Fetch can open the configured unlock Page before the worker requests the body. Set `interactive: false` to fail instead of
prompting. The input can be an absolute HTTP or HTTPS string, URL, or native Request matching a configured realm. Supported RequestInit
members include `method`, `headers`, `body`, `signal`, `mode`, `integrity`, and `duplex`. Vault consumes `interactive` and the
`connection` reference before building the native Request. Fetch rejects the removed `identity`, `identityId`, and `connectionId` options. The worker overrides
`credentials`, `redirect`, `cache`, `referrer`,
and `referrerPolicy` to omit ambient credentials and referrers, disallow redirects, and disable caching. It rejects keepalive, navigation
and no-CORS modes, and conflicting authentication headers. Normal browser CORS, CSP, and Fetch restrictions still apply.

For native Request inputs, omitted or explicitly `undefined` options inherit the Request's method, headers, mode, integrity, signal,
and body. Defined overrides apply as in the native Request constructor. In particular, `body: null` still inherits the input's body,
whereas `signal: null` opts out of the input's signal without disabling worker cancellation. Use an empty headers object to replace inherited
headers with an empty set; `headers: null` is invalid.

Bodies can be strings, URLSearchParams, ArrayBuffers or exact typed-array/DataView ranges, Blobs, Files, or FormData with duplicate names
and filenames preserved. Files and Blobs are cloned without converting their contents to Base64 or ArrayBuffers. Stream bodies (including a
body inherited from a native Request) transfer once after worker admission. A new ReadableStream body requires `duplex: "half"` and browser,
server, and protocol support for streaming uploads. Basic, Bearer, API Key and Authorization use the ordinary streaming upload path. Message
Signature buffers within its limit, and Digest accepts bodyless reads only.

A native Response exposes status, status text, browser-visible headers, and a transferred body stream or `null`. HTTP error statuses
are returned as responses. The proxy also exposes `url`, `type`, and `redirected` on the returned object; the constructor cannot restore
their native internal slots, so native methods such as `clone()` do not preserve those extra properties.

AbortSignal cancellation affects only that operation, including while waiting for authentication or consuming a response. Explicit lock,
Vault session expiration, and session replacement cancel operations across tabs. Tab disconnection cancels that tab's operations. Explicit
credential replacement, Connection removal, and deletion of the owning Identity cancel the affected operations. Descriptive edits and next-session
settings changes leave active operations alone. [Automatic Bearer renewal](#bearer-expiration-and-renewal) lets dispatched requests finish.
Control messages and body handoff are bounded, but admitted uploads and downloads do not use the generic RPC timeout. Cancellation cannot recall data already sent, undo a
remote mutation, or erase response bytes already delivered. Digest explicitly performs one authenticated follow-up after a valid challenge.
Other providers send a single request. Connection Fetch never retries failed requests.

#### Testing a Connection

```js
const info = await work.connections.getInfo("my-service");
const {status, duration} = await work.connections.test({
    name: info.name, expectedId: info.id, expectedRevision: info.revision,
    url: "https://myserver.example/app1/api/me"
}, {signal: abortController.signal});

const draftResult = await work.connections.test({
    authType: "httpBearer", realm: "https://myserver.example/app1/", authInfo: {token: draftToken}
});
```

Resolve the owning Identity first. Supply either `name` or `authType`, `realm`, and `authInfo`. Supply both expected-record fields or omit both. An omitted `url` uses the selected
realm. The worker authenticates and rechecks the saved record before sending a request. Tests use the selected configuration even when
ordinary Fetch would choose a more specific realm. Saved credentials stay in the worker.

The read-only fields `lastTestedAt` and `lastTestSucceeded` start at `null` on new Connections. Stored Connections must explicitly contain
both fields, either both `null` or a UTC timestamp and a Boolean. Incomplete or invalid pairs are rejected without repair.
A completed saved test records its UTC completion timestamp and whether the result was HTTP 2xx. A non-2xx response or a failed exchange
after dispatch, including a network failure, records `false`. Cancelled tests and tests rejected before dispatch preserve the previous result. Draft tests and
ordinary authenticated Fetch leave both fields alone. Vault stores only the timestamp and Boolean outcome, and emits `vault:changed` with
kind `connection` and action `tested` after the pair commits.

`lastUsedAt` is the approximate timestamp of operational use, which includes saved tests that return an HTTP result. A network failure
can update `lastTestedAt` while leaving `lastUsedAt` unchanged. The test metadata write leaves `modifiedAt` and `revision` unchanged.
Label and description edits and automatic Bearer renewal preserve both test fields. Manual credential replacement resets both to `null`. Preferences shows **Never** and
**Not tested** for an untested configuration. **Successful** and **Failed** describe the historical result for the endpoint tested at
that time. Current availability or authentication at other endpoints can differ.

The worker generates a bodyless GET and uses the provider's ordinary realm and transport policies. Message Signature signs that GET. Digest
performs its challenge and authenticated follow-up. Use a read-only endpoint that requires authentication. GET can still have side effects
on the server, and providers that send credentials preemptively can receive a success from an endpoint that also allows anonymous access.

The result is `{ status, statusText, duration }`. It includes HTTP errors, such as a 401 for a rejected request or a 404 for an endpoint
the server did not find. `statusText` is always empty because a remote reason phrase can include sensitive data. `duration` measures
milliseconds from the first network dispatch to the final response headers, including the complete Digest exchange. The worker discards
the body and returns no headers or other response data. The Connection editor shows known, sanitized Digest diagnostics for challenge, request,
and nonce-state failures.
Network failures may be indistinguishable from browser policy failures. The Test URL must respond directly to GET because redirects
are rejected. Check that it points to the service you intend to test. The XShell app can return its HTML for unhandled client paths,
and that response does not test the service's authentication.

An origin includes the scheme, host, and effective port, so `localhost` and `127.0.0.1` count as different origins even on the same port.
Cross-origin requests must allow the app's origin, method, and the provider's request headers in CORS. Allow `Authorization` explicitly for
Basic, Bearer, Authorization, and Digest. For Message Signature allow `Content-Digest`, `Signature-Input`, `Signature`, and applicable
application headers. Digest must also expose `WWW-Authenticate` in the 401 response via `Access-Control-Expose-Headers`. Both the challenge
and the final response must allow the app's origin. A worker Content Security Policy must permit the destination in `connect-src`.

The worker cancels the entire test after 15 seconds, including both Digest requests. The caller's signal or tab disconnection, a lock or session change, and removal or credential
replacement of the saved Connection also cancel it. Committed owner deletion cancels draft tests. A locked vault never prompts for testing. Cancellation cannot reverse remote
side effects.

## Vault Pages

**Preferences → Vault** shows the session status, session duration, master password, Passkeys, verified orphan removal, and Vault reset. Open [Preferences → Identities](70-identity.md#identities-in-preferences) for public metadata, claims, and access to an
Identity Provider's resource workflows.

| Page | Responsibilities and context |
| --- | --- |
| `x/pages/preferences/vault.js` | Shows session status and countdown, provides explicit unlock and lock, and hosts Passkey management, verified orphan removal, and Vault reset. |
| `x/pages/preferences/vault-password.js` | Changes the master password without passing credentials in navigation or close results. On success it returns to the locked manager. |
| `x/pages/preferences/vault-secret.js` | Edits a Secret by `secret-id` or creates a Text or JSON Secret. An existing value is read non-interactively in its captured scope, and counts as operational usage. |
| `x/pages/preferences/vault-key.js` | Edits a Key by `key-id`, showing immutable public metadata, or creates one with the selected algorithm and applicable parameters. |
| `x/pages/preferences/vault-certificate.js` | Edits a Certificate by `certificate-id` or imports an original local file. Vault stores the file encrypted without validating its certificate contents. |
| `x/pages/preferences/vault-connection.js` | Edits by `connection-id` and `identity-id` or creates a Connection for an existing Identity. Identity, name, realm, and provider are read-only on saved Connections. |
| `x/pages/preferences/vault-passkey.js` | Edits by `passkey-id` or enrolls a Passkey with master-password reauthentication. |
| `x/pages/preferences/vault-unlock.js` | Creates or unlocks Vault and may offer initial Passkey enrollment. It returns `{unlocked:true}`; callers still check session admission. |

Vault Preferences opens the Passkey editor. The Manual Identity Provider opens Secret, Key, Certificate, and Connection editors as stacked
Pages. Their routes carry the explicit owner UUID and, when editing, the resource UUID. Reads use the Identity handle and writes go through the
registered provider.

Locking hides Passkey management and verified orphan diagnostics. **Reset vault** is available while locked and clears Vault storage for the admitted Profile.
Independent Identities remain available.

Management mutations check the observed resource UUID and revision in the worker's write transaction. Secret creation uses `createOnly:true` to
prevent a concurrent same-name creation from turning it into an update. Existing API calls without these preconditions retain their existing behavior.
The Secret, Key, and Certificate editors require a Name on creation and show it read-only when editing. Label and Description remain editable
under Advanced. Private Key and personal Certificate removals warn about local private material.

Connection editors discover providers through `listProviders()` and never retrieve stored credential configuration. The Provider selector shows registry
icons and descriptions in browsers that support [rich options](../20-components/80-forms.md#native-selects-with-rich-options).
**Replace entire configuration** opens a blank schema-driven form. **Advanced → Test connection** uses saved credentials in keep mode,
or the current generated form for a new Connection or replacement. Leave **Test URL** blank to use the normalized realm.
Test results are invalidated when the test context changes.
Failed tests do not prevent saving a structurally valid draft.

Orphan removal has no bulk or automatic mode and cannot transfer ownership. It requires the authoritative registry: an unavailable registry or damaged
ownership is an error, not evidence of an orphan. If the original UUID is restored before a deletion commits, the worker rejects the now-ineligible removal.

## Unlock-session policy

`vault.options` is a read-only snapshot of the effective Service configuration. The framework supplies these defaults:

```jsonc
"options": {
    "pageUnlock": null,
    "pageManager": null
}
```

The `x` module supplies the authentication and management Pages when it participates in the application. `pageUnlock` identifies the Page opened
by interactive `identity.secrets.get()`, `vault.connections.fetch()`, and other protected Identity handle operations. Vault requires the Dialog
Service only when it opens this Page. Vault startup, explicit password or passkey unlock, and non-interactive operations work without Dialog.
Set `pageUnlock` to `null` to disable automatic dialogs. `pageManager` identifies the Page for explicit management navigation. Either option
may be null or a nonempty Page reference, including a path normalized from a module manifest. Page selection governs user interaction.
Same-origin Services can use an unlocked vault directly.

Vault accepts integer durations from **0** through **43,200** minutes (30 days). A fresh or uninitialized Vault defaults to **60 minutes**.
For a positive duration, the worker sets one deadline when it installs the key after successful initialization, password unlock, or passkey unlock.
The worker checks the deadline around protected operations even when browser timers are suspended. For long sessions, it reschedules the timer
when the browser's maximum timer delay elapses before the deadline.

A duration of **0** disables automatic locking. The session remains unlocked until explicitly locked or its SharedWorker terminates, with no
expiration timer. `vault.sessionExpiresAt` reports the active session's absolute UTC deadline when set. It returns `null` while locked or
uninitialized and while unlocked without a deadline. Use `vault.status` to distinguish these states.

**Preferences → Vault** offers **15 minutes**, **30 minutes**, **1 hour**, **2 hours**, **4 hours**, **8 hours**, **24 hours**, **3 days**, **7 days**,
**30 days**, and **Never automatically lock**. It also displays a custom duration previously saved through `vault.setSessionMinutes(minutes)`.
Selecting a duration while unlocked saves it automatically. A change applies at the next successful authentication. The active session retains
its countdown or stays unlocked without a deadline according to the policy in effect when it began.

The worker updates the duration atomically in the existing IndexedDB metadata record. After a successful commit, each connected tab updates
`vault.sessionMinutes` before emitting `vault:settings-changed` with `{sessionMinutes}`. The worker orders the final step of authentication
against metadata writes so a new session uses the latest committed setting. The duration persists across tab reloads, worker termination,
and browser restarts. The authentication time and active deadline exist only in worker memory. This bounded setting is plaintext metadata
and can be modified by arbitrary same-origin code with database access. It grants no authentication capability.

User input, background work, ordinary Vault calls, document reloads, and new tabs leave the active session's expiration policy fixed. With automatic
locking disabled, an unattended browser may remain authenticated indefinitely while its worker lives. Use **Lock** before leaving the application
unattended if access should require fresh authentication. A browser restart always requires fresh authentication.

## Service and core

The registered Service (`xshell/services/vault/vault.js`) exposes frozen entity APIs, coordinates authentication Pages, and forwards worker
events and sanitized diagnostics to the Bus and Logger. The worker opens the Vault database and holds the DEK. The document coordinates explicit
Vault reset so the operation can complete independently of the worker handshake.

`vault/worker.js` is an exclusive native module SharedWorker. It manages MessagePorts, validates a versioned handshake and allowlisted
Vault requests (`vault/protocol.js`), and owns one instance of `vault/core.js`. The core owns the session, DEK, deadline, settings, authentication and
entity operations, using `vault/crypto.js` and `vault/storage.js` for confidential Web Crypto and IndexedDB access. No unrelated Services run there.

The worker script URL is resolved relative to the loaded Service in the versioned [asset namespace](../10-architecture/110-service-worker.md),
whether the controlling Service Worker maps it to development resources or to a production ZIP. Its name is
`indexedDBName("vault", config.app.basePath, profiles.current.id)`. Work at `/admin/` uses `/admin:xshell-vault@work` for the worker,
the database, and the generation Web Lock.
The handshake checks the mount and profile ID against the worker name. An exclusive, non-persistent Web Lock of that same name prevents
distinct URLs from owning the same Vault database
in the browser storage partition. Different application mounts and profiles get independent workers and databases.
The current worker admits only protocol 32. Close tabs using earlier workers and reload to release their storage admission.
See [Vault storage](#vault-storage) for database compatibility.

[Profile removal](170-profiles.md#removing-a-profile) uses the database ownership lock. The worker stops admitting requests, cancels client
interactions, drains outstanding work, and discards the session before relinquishing the database. Reloading a tab alone is not a
storage-maintenance mechanism.

The worker prepares WebAuthn requests and sends each only to its initiating connection. `vault/authentication.js` invokes the browser credential
API in that tab and returns only the credential identifier and required PRF fields. The worker checks the credential and PRF, derives the wrapping
key, and persists enrollment. Lock, connection loss, and timeouts invalidate outstanding interactions. Temporary PRF buffers are cleared after use.

Vault requires a secure context with native module SharedWorker, Web Locks, IndexedDB and Web Crypto support; passkeys also require WebAuthn PRF.
Closing or navigating away from one tab does not lock other tabs. Vault requests the browser's native SharedWorker `extendedLifetime` in development
and production. Where supported, the worker may briefly retain the unlocked session without any connected documents. Reloading the only tab or
reopening the application shortly after closing its last tab may reconnect to that session with its original expiration policy. Use **Lock** before closing
the app if the next visit should require authentication. The browser decides how long the worker survives. Browsers that ignore the option retain
their normal SharedWorker behavior. Explicit locking, expiration, and worker termination still end the unlocked session.

On a connection failure, requests reject and the proxy invalidates its
session snapshot. The proxy keeps the last reported duration until a new handshake refreshes it. The worker cancels that connection's
requests, including on request timeout. Each request can abort only its own active IndexedDB transactions. The shared session and other tabs' requests remain active. Native cryptographic work may finish after
cancellation. Vault discards those results and clears temporary confidential buffers.

A communication failure can leave the outcome of a mutation unknown to its caller. The worker aborts the transaction if it observes cancellation
while IndexedDB can still abort it. Once a mutation commits, other connected tabs receive the change notification even when the response is lost.
After reconnecting through a fresh handshake, inspect the current record before deciding whether to retry. Vault never replays mutations automatically.

After a worker startup failure, a new handshake retries opening the Vault database. The Vault still requires the worker and keeps its
authenticated session in memory.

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

After WebAuthn and key import, the worker reads the current Vault metadata and selected enrollment together before activating the session.
An in-flight assertion for a removed or replaced enrollment cannot unlock Vault. Metadata edits and usage timestamps preserve enrollment identity.

Multiple passkeys do not duplicate or re-encrypt secret records. Removing a registration deletes only its local wrapped DEK. It does not remove the
credential from an authenticator, alter other registrations, or change master-password recovery.

## Vault storage

For Default, `/admin` and `/admin/` both use `/admin:xshell-vault`. The root application uses `xshell-vault`.
Other profiles append their ID, as in `/admin:xshell-vault@work`. All profiles follow the same
[database naming rules](170-profiles.md#storage-scope-and-compatibility) and storage and encryption schemas.
Vault supports only IndexedDB schema 6. It creates this schema for an empty database name and opens existing databases at version 6.
Earlier and unsupported schemas are rejected with `vault-schema-incompatible` and remain untouched. Use a fresh Profile or
[explicitly reset Vault](#resetting-the-vault) to start with the current schema. Reset deletes the selected Vault’s confidential resources
and authentication registrations and preserves the independent Identity registry.

All operational collections use UUID primary keys, a nonunique `identityId` index, and a unique `[identityId, name]` index. Connections also
enforce uniqueness for `[identityId, realm]`. The Identity UUID is the sole ownership reference.

| Store | Contents |
| --- | --- |
| `metadata` | Format version, configured session duration, non-sensitive vault/WebAuthn user identity, PBKDF2 parameters, and the password-wrapped DEK with its IV. |
| `passkeys` | XShell passkey ID as primary key, internal Base64url `credentialId`, plaintext label and description, creation, modification, and usage timestamps, current revision, PRF salt, and that credential's wrapped DEK with its IV. |
| `secrets` | UUID primary key, indexed owner and name, format version, timestamps, revision, and separate fresh-IV AES-GCM ciphertexts for the authenticated name, JSON value, description, and label. |
| `keys` | UUID primary key, indexed owner and name, algorithm and applicable parameters, DER SPKI encoded as Base64, SHA-256 fingerprint, timestamps, revision, and separate fresh-IV AES-GCM ciphertexts for the authenticated name, PKCS#8 private key material, description, and label. |
| `certificates` | UUID primary key, indexed owner and name, type, format, size, SHA-256 file fingerprint, timestamps, revision, and separate fresh-IV AES-GCM ciphertexts for the authenticated name, original bytes, original filename, label, and description. |
| `connections` | UUID primary key, plaintext owner UUID, indexed name and normalized realm, authentication type, timestamps, revision, and separate fresh-IV AES-GCM ciphertexts for the authenticated name, `authInfo`, label, and description. |

Startup checks exact stores, key paths, and indexes. The `metadata` store accepts at most one authentication record. Unexpected entries report
`vault-schema-incompatible`. An unsupported authentication record format reports `vault-format-unsupported`. Damaged authentication metadata
reports `vault-metadata-damaged`, including a missing authentication record in nonempty storage. Authentication validates the password wrapper’s
KDF before derivation. IndexedDB can also report `vault-storage-blocked` or `vault-storage-unavailable`.

Vault authentication records and Passkeys use encrypted record format 2. Secrets, Keys, and Certificates use format 4. Connections use format 5.
These formats and their authenticated data are independent of IndexedDB schema 6 and worker protocol 32.
Startup also checks the indexed resource names and reports `vault-resource-name-incompatible` for names outside the lowercase slug format.

The plaintext name indexes for Secrets, Keys, Certificates, and Connections support exact lookup. Each record also has a mandatory encrypted
`authenticatedName` field that preserves the exact string using its JSON string encoding. Protected reads, listings, mutations, and removals
authenticate the name under the DEK before proceeding. All operational existence checks require authentication.
Removal verifies the name without decrypting the Secret value, private key, certificate file, or provider configuration.

Secrets, Keys, Certificates, and Connections always store both `label` and `description` as independently encrypted strings. Omitted fields default to
empty strings on creation and preserve the current value on update. An explicit empty string clears the field by encrypting empty text with a
fresh IV. A missing encrypted field is an invalid current-format record. Passkey metadata is stored as plaintext.

Renaming a Secret, Key, or Certificate atomically commits the new plaintext name, a freshly encrypted `authenticatedName`, `modifiedAt`, and the
next revision. It preserves the UUID, creation timestamp, and independently encrypted payload and metadata. Before writing or deleting a record, the
transaction compares the UUID, immutable identity, and encrypted name bytes with the verified record. Updates merge with the current
revision so independent edits are preserved.

Vault prefixes authenticated data and Passkey HKDF contexts with `xshell-vault:v2:`. In the current resource layout, it appends the JSON
serialization of these fixed-order tuples.

| Collection | Authenticated data after the prefix |
| --- | --- |
| Secrets | `["secret", 4, field, id, identityId]` |
| Keys | `["key", 4, field, id, identityId, algorithm, parameters, publicKey, fingerprint]` |
| Certificates | `["certificate", 4, field, id, identityId, type, format, size, fingerprint]` |
| Connections | `["connection", 5, field, id, identityId, authType, realm]` |

The Secret field is `value`, `name`, `label`, or `description`. Key fields are `private`, `name`, `label`, and `description`. Key parameters are
`[namedCurve]` for ECDSA, `[modulusLength, hash]` for RSA, and `[]` for Ed25519 and ML-DSA. Key generation temporarily exports an extractable
private key to PKCS#8, encrypts it with the DEK, and clears the temporary bytes. Key metadata edits authenticate the encrypted description.

Certificate fields are `data`, `fileName`, `name`, `label`, and `description`. Metadata updates authenticate the encrypted filename.
Metadata operations leave private key and certificate payload ciphertext unopened. Connection ownership and the authenticated name must
verify before the worker relies on an indexed owner or realm. The Connection tuple binds every encrypted field, including the authenticated name, description, label, and credentials.

Ownership provides lifecycle coordination within one Vault session. Same-origin code with access to an unlocked Vault can call the scoped APIs.

Secret values, encrypted descriptive fields, passwords, raw DEKs, derived KEKs, and PRF outputs are never persisted as plaintext.
Passkey descriptions are plaintext local metadata and must not contain sensitive information.

IndexedDB remains origin-scoped. Prefix-based names prevent accidental storage collisions between XShell applications at different paths on the
same origin. Changing `config.app.basePath` selects a different database. During alpha, use a fresh database for
this layout. Vault does not migrate or automatically delete earlier layouts.

## Browser-local boundary

The encrypted vault, Keys, and passkey registration records live only in this browser profile's IndexedDB. A platform provider may synchronize a passkey,
but that does not synchronize the encrypted vault, its PRF salt, or its wrapped-DEK record. Clearing site data removes the local vault. Copying only
the database is also insufficient unless the user still has the master password or a matching PRF-capable credential.

The SharedWorker separates execution contexts: the document receives no active DEK, wrapping keys, decrypted private-key bytes or handles,
or stored Certificate contents. Signing imports a non-extractable handle for the operation and clears the temporary PKCS#8 buffer in the worker.
Secrets remain intentionally retrievable. Arbitrary same-origin code can invoke permitted Vault operations in an unlocked session; the worker is
not an access-control boundary against that code. The trusted XShell bootstrap and controlling Service Worker remain part of the trusted infrastructure.
The Connections API does not directly return stored configuration, but same-origin code can invoke authenticated requests, and an authorized
remote server can expose credentials in a response or interpret requests in unexpected ways. Connections are not hardware-backed or
universally non-extractable.
Clearing JavaScript buffers provides no guarantee of browser memory erasure. Authenticated names detect plaintext name tampering and
substitutions that violate their authenticated context. Complete database rollback, deletion, and a compromised browser are outside that protection.

PRF is optional in WebAuthn and support varies by browser, operating system, authenticator, and credential. The service reports unsupported PRF,
missing PRF results, unavailable or unexpected credentials, user cancellation/timeouts, and damaged encrypted records without falling back to an
insecure unlock. Password initialization and unlocking do not require WebAuthn.

This design is local encryption, not server-verified authentication. XShell does not validate assertion signatures against a server-side public
key or make claims about the user's remote identity. WebAuthn origin and relying-party restrictions are enforced by the browser.

Expiration is enforced by application logic and the local clock, not a hardware-backed or cryptographically irreversible guarantee.
Locking drops Vault's key reference and prevents late Vault results; it cannot erase data already obtained by a caller or guarantee physical
memory or storage erasure. Only the password- and passkey-wrapped DEKs persist.

## Release validation

The client test suite covers password KDF agility, password rotation, mocked-PRF Passkey enrollment and unlock, exact registration checks,
session transitions, authentication resume, conditional resource mutations, ownership integrity, and authenticated routing. Chromium and Firefox
exercise native IndexedDB, Web Locks, and SharedWorker coordination for Identity replacement and interrupted reset. The packed runtime tests
exercise the real bootstrap, Service contracts, and Identity and Vault Preferences in both browsers. Signature tests exercise Web Crypto
with capability-based skips for unavailable algorithms. The separate XVault workflow verifies V1 and V2 file-format interoperability with Python.

```powershell
$env:XSHELL_TEST_BROWSER = "C:/Program Files/Google/Chrome/Application/chrome.exe"
$env:XSHELL_TEST_FIREFOX = "C:/Program Files/Mozilla Firefox/firefox.exe"
Push-Location test/DProjects.XShell.Client.Test
npm test
node benchmark-vault-routing.mjs --expanded
Pop-Location

dotnet test --project test/DProjects.XShell.Test/DProjects.XShell.Test.csproj -- --filter-class '*ProductionRuntimeTests'
```

The routing benchmark uses mocked IndexedDB and a local Fetch stub with real Web Crypto. It measures worker admission separately from remote
execution. Expanded inventory workloads sample process ArrayBuffers while scanning full records. Browser IndexedDB allocation and peak memory
require native profiling. Routing still reads the authenticated inventory and the authoritative owner registry at each admission boundary.

Mocked WebAuthn verifies XShell's request, response, error, and lifecycle handling but cannot prove browser, operating-system, or authenticator
compatibility. Before release, serve XShell from its normal secure origin and complete this checklist with a real PRF-capable authenticator in each
supported browser:

- Create a fresh vault with **Set up a default passkey** enabled. Complete automatic registration, confirm that the dialog closes only after
  registration, and verify `this-device` appears in the Manager with the label **This device**.
- Repeat after cancelling the browser ceremony and after reproducing a missing-user-activation rejection. Confirm the vault remains initialized,
  **Create passkey** retries from a fresh click, and **Not now** finishes without a passkey.
- Clear **Set up a default passkey** and verify that vault creation completes without a WebAuthn prompt. Repeat where credential creation is
  unavailable and confirm password initialization and unlocking remain usable.
- Lock and unlock with the registered passkey, then lock and recover with the master password. Open a second tab while unlocked; read a Secret
  without a prompt, confirm changes appear in both tabs, reload one tab, and confirm closing the other does not lock the surviving tab.
- In a browser that supports extended SharedWorker lifetime, reload the only application tab and verify that a surviving session keeps its deadline.
- Change the duration in Preferences while unlocked. Confirm the configured value updates across tabs and after a reload while the countdown
  continues toward its original deadline. Use both tabs near that deadline and verify the session still expires.
- Select **Never automatically lock**, then lock and unlock. Check that the session has no countdown and that explicitly locking from each tab
  still updates the other tab's Manager and editors. Restart the browser with the same profile and confirm the setting and encrypted records
  persist and the Vault starts locked.
- Open a second application base path to verify isolation. With an old asset generation still open, try a newer generation of the same application
  and confirm it cannot activate a second session. After closing the conflicting tabs, reload and authenticate again.
- Create text and structured secrets; edit values, labels, and descriptions; delete them; and verify revision and `modifiedAt` changes
  while immutable ids and `createdAt` remain stable.
- Add a passkey with a unique ID through the Manager, edit its label and description, and remove it by ID. Verify the list refreshes after each change.
- In each supported browser, create Keys with all three ECDSA curves, Ed25519, RSA-PSS, and RSASSA-PKCS1-v1_5. Exercise the RSA defaults and
  alternate sizes and hashes. Verify the form shows only applicable parameters and reports any browser generation error for the requested
  algorithm without adding a list entry. Record supported combinations for each browser version.
- Reopen the mixed Keys list after locking and unlocking. Inspect the public key and fingerprint, and edit the label or description while preserving the name and UUID.
- Import synthetic public and personal files from Certificates. Check the original filename and file fingerprint in metadata, edit the label
  or description, and confirm the list clears on lock and refreshes after removal.
- Complete and cancel each stacked editor and verify it returns to the management Page. Confirm that a cancelled edit leaves the list unchanged.
- Inspect IndexedDB for the six documented stores and confirm no authentication state is written to Web Storage. Passwords, plaintext Secret
  values, plaintext private keys, raw DEKs, KEKs, and PRF outputs must be absent.

Record the browser version, operating system, authenticator, whether automatic enrollment retained user activation, PRF registration result, and
password/passkey unlock outcome. Chromium, Firefox, and WebKit/Safari may differ in WebAuthn PRF and user-activation behavior; a successful check in
one does not validate the others. Browsers that meet the Vault's requirements but lack credential creation, PRF support, or an eligible
authenticator remain password-only. Without a secure context, Vault is unavailable.
