# Secrets

The framework-owned `secrets` service stores named JSON-compatible values and signing key pairs in a browser-local encrypted vault. Its default implementation is
`xshell/services/secrets.js`, its contract is `xshell/contracts/secrets.json`, and XShell Core registers it through `xshell.services.secrets`.

Secrets V2 uses envelope encryption. Vault creation generates a random 256-bit data encryption key (DEK). The DEK, imported as a non-extractable
AES-GCM key for the active session, encrypts every secret. Each secret record has a fresh random 96-bit IV, authenticated ciphertext containing the
JSON value, and additional authenticated data that binds the ciphertext to its immutable UUID and V2 purpose. Its optional description and custom
label are encrypted independently with fresh IVs and distinct authenticated-data purposes. UUID-bound encryption lets a name change without
decrypting or re-encrypting the value or other encrypted metadata.

The master password does not encrypt individual secrets. PBKDF2-SHA-256 derives a key encryption key (KEK) from the password, a random 128-bit salt,
and 600,000 iterations. That KEK authenticates and decrypts one password-wrapped copy of the random DEK. The password mechanism is always retained
as the vault recovery path when passkeys are added or removed.

During first-time vault creation, the authentication Page offers **Set up a default passkey** when the secure browser context exposes both WebAuthn
credential creation and retrieval. The checkbox is selected by default. After the master-password vault is initialized and the selected **Keep
unlocked** policy is established, the Page automatically attempts enrollment with ID `this-device`, label **This device**, and description
**Use this device to unlock vault**.
The Page retains the initialization password in private controller closure state only for this optional step because
`addPasskey()` reauthenticates against the master password; it does not expose the password through reactive Page state or the dialog result.

The checkbox can be cleared to finish without enrollment. If automatic registration is cancelled or fails, the initialized vault remains intact
and the Page exposes **Create passkey** for a user-initiated retry and **Not now** to finish without one. A separate click can be necessary in browser
environments that require fresh user activation for `navigator.credentials.create()`. Automatic enrollment is therefore a best-effort convenience,
not a guarantee. The master password remains the permanent recovery method whether or not a passkey is enrolled.

## Lifecycle and API

Construction remains synchronous while IndexedDB discovery and an eligible remembered-session restoration attempt are asynchronous. Consumers can
use `await secrets.ready()` to wait for both and read the resulting `uninitialized`, `locked`, or `unlocked` status. Restoration does not derive a
password key or invoke WebAuthn. `restoreSession()` is an idempotent explicit attempt and reports whether it restored access.

```js
await secrets.ready();
await secrets.initialize({ password });
await secrets.unlock({ password });
await secrets.unlock({ password, rememberMinutes: 60 });
await secrets.unlockWithPasskey(); // browser selection
await secrets.unlockWithPasskey({ id: "work-laptop", rememberMinutes: 60 });
const expiration = secrets.sessionExpiresAt; // ISO 8601 UTC string or null
const { rememberMinutes, maxRememberMinutes, pageUnlock, pageManager } = secrets.options;

await secrets.set("api-token", "secret", { label: "Production token", description: "Production API token" });
const exists = await secrets.has("api-token");
const token = await secrets.get("api-token");
const tokenWithoutPrompt = await secrets.get("api-token", { interactive: false });
const info = await secrets.getInfo("api-token"); // includes immutable id, name, label, timestamps, and revision
const entries = await secrets.list(); // the same metadata for every secret
await secrets.rename("api-token", "api-token-production");
await secrets.delete("api-token-production");

const registration = await secrets.addPasskey({ id: "work-laptop", label: "Laptop", password, description: "Work computer" });
const registrations = await secrets.listPasskeys();
await secrets.updatePasskey(registration.id, { label: "Workstation", description: "Primary workstation" });
await secrets.removePasskey(registration.id);
secrets.lock();
```

Secret CRUD and metadata access, passkey enrollment, passkey metadata updates, and passkey removal require an unlocked vault. `get()` is the one
operation that can authenticate transparently: after the remembered-session restoration attempt, it opens the configured Page when the vault is
locked or uninitialized, waits for initialization or unlocking, verifies the actual Service status, and continues the original lookup. A missing
secret still returns `undefined`, including after creating an empty vault. Cancellation rejects with an `AbortError`; it is never represented by
`undefined`. Pass `{ interactive: false }` in automated Tasks, background work, or any call path where UI must not appear. Other methods retain their
existing non-interactive unlock requirement.

`has(name)` is a metadata-free existence check over the exact Secret name. It returns only a boolean, does not decrypt the record, does not require
an unlocked vault, and never triggers authentication.

Concurrent interactive `get()` calls share one authentication dialog and resume independently, so each caller receives the value for its own name.
Cancellation rejects every caller waiting on that dialog. The pending attempt is cleared after success, cancellation, or load failure, and a later
request may open a new dialog. A non-interactive caller neither opens nor joins an interactive attempt. Expiration and epoch checks run again before
and during decryption, so authentication success cannot make a later lock or expiration return plaintext.

Each secret has three distinct identity fields. `id` is an immutable UUID generated with `crypto.randomUUID()` and used as the IndexedDB primary
key and encryption identity. `name` is the required, unique, case-sensitive identifier used by `set()`, `get()`, `getInfo()`, `rename()`, and
`delete()`. `label` is an optional, non-unique display value. An unset label is reported as an empty string. A custom label survives a rename.
Labels cannot retrieve secrets. Renaming removes the old name without creating an alias, so application references to it must be updated.

`getInfo()` and `list()` return `id`, `name`, decrypted `label`, decrypted `description`, immutable `createdAt`, latest `modifiedAt`,
and current `revision`, without secret values. A new secret receives one timestamp for both `createdAt` and `modifiedAt` and starts at revision `1`.
Every successful `set()` preserves `id` and `createdAt`, replaces `modifiedAt`, and increments the revision exactly once, even when the value is
unchanged. A successful `rename()` also updates `modifiedAt` and increments the revision; renaming to the current name is a no-op. Renaming to a
name owned by another secret fails atomically without changing either record.

Descriptions default to an empty string. Passing `{ description }` or `{ label }` to `set()` changes that encrypted field; omitting a field
preserves it. An empty string clears the corresponding field.

Revisions are current metadata, not stored historical versions. The Secrets service provides no revision history, rollback, or optimistic-
concurrency guarantee. Callers cannot supply ids, timestamps, or revisions through `set()` options.

Each passkey has an immutable XShell `id` chosen during enrollment and unique within the vault. Use lowercase ASCII letters and digits, with
optional single hyphens between groups. `listPasskeys()` is safe while locked and returns only `id`, `label`, `description`, and `createdAt`.
Use the XShell ID to select a passkey for unlock, update, or removal. Omitting the ID on unlock lets WebAuthn select among registered credentials.

`addPasskey()` requires an unlocked session and master-password reauthentication before prompting for WebAuthn. It checks ID uniqueness before
the prompt and enforces uniqueness of both the XShell ID and credential ID within the write transaction. `updatePasskey()` accepts a label,
a description, or both. The ID, creation time, PRF salt, and wrapped DEK are immutable.

`lock()` immediately invalidates the session epoch, clears the active DEK reference, revokes the current tab's remembered material, and aborts
active IndexedDB writes. Operations verify the epoch after asynchronous cryptographic, WebAuthn, and storage work so a late completion cannot
restore an unlocked session. `secrets:status-changed` reports lifecycle changes and the current `sessionExpiresAt` on the Bus.

### Keys

A Secret stores an application value. A passkey registration wraps the vault DEK for authentication. A Key stores a distinct asymmetric signing
key pair generated by native Web Crypto, with intended usages `sign` and `verify`.
The public API manages Keys. It currently provides no signing operations, private key export, X.509 certification, or externally verified identity.
Certificates are outside the current vault model.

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
await secrets.createKey("default-key");
await secrets.createKey("document-signing", { algorithm: "ECDSA", namedCurve: "P-384", label: "Document signing" });
await secrets.createKey("ed25519-signing", { algorithm: "Ed25519" });
await secrets.createKey("pss-signing", { algorithm: "RSA-PSS" }); // 3072 bits and SHA-256
await secrets.createKey("rsa-signing", { algorithm: "RSASSA-PKCS1-v1_5", modulusLength: 4096, hash: "SHA-512" });
const exists = await secrets.hasKey("document-signing");
const info = await secrets.getKeyInfo("document-signing");
const keys = await secrets.listKeys();
await secrets.updateKey("document-signing", { label: "Production signing" });
await secrets.renameKey("document-signing", "production-signing");
await secrets.deleteKey("production-signing");
```

| Method | Behavior |
| --- | --- |
| `createKey(name, options?)` | Generates a new pair and returns its metadata with effective parameters. A duplicate name rejects without changing the existing Key. |
| `hasKey(name)` | Checks the exact name in the index without reading metadata. It works while the vault is locked. |
| `getKeyInfo(name)` | Returns metadata for one Key, or `undefined` if absent. |
| `listKeys()` | Lists Key metadata in the same name order as `list()`. |
| `updateKey(name, options)` | Updates the label, description, or both. Omitted fields keep their values. An empty string clears its field, and an empty object leaves the record unchanged. |
| `renameKey(oldName, newName)` | Changes the name without leaving an alias. Renaming to the current name leaves the record unchanged. A collision fails atomically. |
| `deleteKey(name)` | Removes the Key and its encrypted private material if present. |

Names must contain a non-whitespace character. They are case-sensitive and unique within Keys. A Key and a Secret can share the same name. The
returned metadata includes the immutable UUID `id`, `name`, optional display `label` and `description` as strings, `algorithm`,
`usages`, `publicKey`, `fingerprint`, UTC `createdAt` and `modifiedAt` timestamps, and `revision`. The public key is standard Base64-encoded
DER SubjectPublicKeyInfo (SPKI). The fingerprint is the lowercase hexadecimal SHA-256 digest of the DER bytes before Base64 encoding. Both
timestamps start with the creation time. A committed update or rename advances the revision from its initial value of 1 and sets `modifiedAt`.
ECDSA metadata includes `namedCurve`. RSA metadata includes `modulusLength` and `hash`. Ed25519 has only the `algorithm` identifier.
Irrelevant parameters are omitted from storage and returned metadata. Edits preserve the UUID, algorithm and its effective parameters, key pair,
public key, fingerprint, and creation time.

Key management uses the existing password, passkey, and remembered sessions. Every management operation except `hasKey()` requires an unlocked vault.
None opens the authentication Page. Lock or expiration invalidates in-flight access to Key metadata and aborts active writes. Committed Key mutations
emit `secrets:changed` with `kind: "key"` and action `"saved"` or `"removed"`.

## Secrets Pages

| Page | Responsibilities and context |
| --- | --- |
| `x/pages/preferences/secrets.js` | The Secrets entry in Preferences shows vault status, session expiration, and Secret, passkey, and Key metadata. It opens authentication and confirmation dialogs, opens management editors as stacked Pages, and provides the explicit Lock action. |
| `x/pages/preferences/secrets-secret.js` | An empty or omitted `secretName` adds a Text or JSON secret. A nonempty `secretName` opens the existing value and metadata for editing. The Page reads the value with `get(name, { interactive: false })`. |
| `x/pages/preferences/secrets-passkey.js` | An empty or omitted `passkeyId` enrolls a passkey with a user-entered ID and master-password reauthentication. A nonempty `passkeyId` opens the registration for label and description editing, with a disabled ID field and a read-only creation date. |
| `x/pages/preferences/secrets-key.js` | An empty or omitted `keyName` opens creation mode with algorithm-specific controls. A `key-name` query parameter opens the selected Key for editing its name, label, and description and inspecting its immutable parameters, public key, fingerprint, dates, and revision. |
| `x/pages/preferences/secrets-unlock.js` | Creates or unlocks a vault and offers optional initial passkey enrollment during creation. It returns `{ unlocked: true }` when authentication is complete. The service checks actual vault access before resuming an interactive read. |

The management Page opens Secret, passkey, and Key editors through Navigation as normal stack entries. Their identities use query parameters, and stack navigation
does not return a child close result. Successful vault mutations emit `secrets:changed`, which refreshes the manager while it remains underneath
the editor. Save and Cancel clear sensitive editor state and close the stack entry. Authentication and destructive confirmation remain modal dialogs. A vault
status change also refreshes the management view; locking clears the lists and invalidates open editors.

A secret edit writes changed value or metadata first, then performs a requested rename. If the write succeeds and the rename fails, the editor
reports the name under which the changes were saved and allows the user to retry the rename.

The unlocked manager lists Keys after Passkeys and opens the editor at `page:x:/pages/preferences/secrets-key.js`. Creation begins on Save and uses
the selected algorithm and the applicable fields. The editor displays existing keys' algorithm and effective parameters as read-only values.
The Key editor also saves metadata before attempting a rename, and reports a partial save so the user can retry the rename. Deletion requires
confirmation because permanently removing the local private key may prevent future signing operations.

## Unlock-session policy

`secrets.options` is a read-only, immutable snapshot of the effective Service configuration. It contains exactly `rememberMinutes`,
`maxRememberMinutes`, `pageUnlock`, and `pageManager`. The framework sets both Pages to `null`, so applications without the `x` UI module never
prompt. The `x` module supplies the authentication and management Pages when it participates in the application:

```jsonc
"xshell": {
    "services": {
        "secrets": {
            "options": {
                "pageUnlock": "page:x:/pages/preferences/secrets-unlock.js",
                "pageManager": "page:x:/pages/preferences/secrets.js",
                "rememberMinutes": 60,
                "maxRememberMinutes": 43200
            }
        }
    }
}
```

Set `pageUnlock: null` to disable automatic dialogs. `pageUnlock` identifies the initialization and authentication Page opened by interactive
`get()` through the Dialog Service with an empty context. `pageManager` identifies the Page used for explicit management navigation; ordinary
Secrets calls never open it. Either Page option may be null or a nonempty Page reference, including a path normalized from a module manifest.
The Service does not hardcode an `x` resource. A configured Page is an interaction policy, not an authorization boundary for same-origin Services.

Memory-only sessions are the most restrictive mode. `rememberMinutes: 0` keeps the non-extractable DEK only in the current JavaScript process, does
not create session material, and requires password or passkey authentication after an application reload. Both duration values default to zero when
omitted.

The authentication Page shows the **Keep unlocked** selector during both vault creation and later password or passkey authentication. During vault
creation, zero leaves the session memory-only. A positive selection initializes the vault and then establishes the requested remembered session
before optional passkey enrollment begins. If remembered-session establishment fails, the vault metadata remains initialized but the Page returns
to locked authentication so the user can retry; it does not report successful completion with a silently different policy.

`xshell.services.secrets.options.rememberMinutes` is the default used when an unlock call omits a duration. `maxRememberMinutes` in the same options
object is the application-enforced maximum. Both are nonnegative integer minutes, are limited to 43,200 (30 days), and `rememberMinutes` cannot exceed
`maxRememberMinutes`. Zero maximum disables persistence. An application that allows an optional one-hour session overrides the service options:

```jsonc
"services": {
    "secrets": {
        "options": {
            "rememberMinutes": 0,
            "maxRememberMinutes": 43200
        }
    }
}
```

Setting both values to `60` remembers successful unlocks for one hour by default. A caller may explicitly request any permitted integer duration;
values above the maximum fail rather than being clamped. The authentication Page offers session-only, 15-minute, and 60-minute choices when
allowed, plus a configured non-preset default.

A positive duration creates a remembered session with an absolute expiration. Reloading or using secrets never extends it. A timer updates state
promptly while per-operation checks enforce expiration after tab suspension or delayed timers. Expiration and explicit Lock invalidate the epoch,
abort active writes, discard the active key, remove the tab metadata, and delete its session-key record.

Remembered metadata is stored in `sessionStorage`, so restoration is scoped to the current browser tab under normal browser behavior. Each tab has
its own session id and wrapping key record. Explicit Lock revokes the current tab's remembered session; it does not synchronize unlocked state to
other tabs. Browser tab duplication and session restoration policies vary, so tab closure must not be treated as a cryptographic revocation event.

## Passkey wrapping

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

## IndexedDB V2 layout

The Service derives a normalized application prefix from `config.app.basePath` and places its encoded path segments before `xshell-secrets`. URL path
separators become `-`, literal hyphens remain escaped to avoid path-boundary collisions, and empty segments remain encoded so names never start with
`-` or contain `--`. The normalized prefix starts and ends with `/`; an empty base path is `/`. For example, `/admin` and `/admin/` both use
`admin-xshell-secrets`, while the root application uses `xshell-secrets`. Fresh databases use schema version 1 and create all five stores.
The `secrets` and `keys` stores each have a unique `name` index:

| Store | Contents |
| --- | --- |
| `metadata` | Format version, non-sensitive vault/WebAuthn user identity, PBKDF2 parameters, and the password-wrapped DEK with its IV. |
| `passkeys` | XShell passkey ID as primary key, internal Base64url `credentialId`, label, plaintext description, creation time, PRF salt, and that credential's wrapped DEK with its IV. |
| `secrets` | UUID primary key, plaintext indexed name, format version, timestamps, revision, and separate fresh-IV AES-GCM ciphertexts for the JSON value, description, and optional custom label. |
| `sessions` | Random session id and its structured-cloned, non-extractable AES-256-GCM session-wrapping `CryptoKey`. |
| `keys` | UUID primary key, plaintext indexed name, algorithm and applicable parameters, DER SPKI encoded as Base64, SHA-256 fingerprint, timestamps, revision, and separate fresh-IV AES-GCM ciphertexts for PKCS#8 private key material, description, and optional custom label. |

Key generation temporarily creates an extractable private key so Web Crypto can export PKCS#8 bytes. The vault DEK encrypts those bytes with
AES-GCM before storage. Separate authenticated-data purposes bind the private key, description, and label to the Key UUID, algorithm, applicable
parameters, public key, and fingerprint. Each purpose begins with `xshell-secrets:v2:key-<field>:`, where `<field>` is `private`,
`description`, or `label`. The colon-separated fields that follow are shown below.

| Algorithm | Authenticated identity fields |
| --- | --- |
| ECDSA | `id:algorithm:namedCurve:publicKey:fingerprint` |
| Ed25519 | `id:algorithm:publicKey:fingerprint` |
| RSA-PSS and RSASSA-PKCS1-v1_5 | `id:algorithm:modulusLength:hash:publicKey:fingerprint` |

ECDSA keeps its original authenticated identity format, so existing P-256 ciphertexts remain usable without a schema or format change.
Edits and renames verify the stored identity against the encrypted description before writing. Metadata reads, edits, and renames leave the
private key ciphertext unopened. The Service clears its temporary private byte buffer after encryption.

Secret names are plaintext at rest because IndexedDB uses them for efficient unique lookup. Secret values, secret descriptions, custom secret
labels, passwords, raw DEKs, derived KEKs, and PRF outputs are never persisted as plaintext. Passkey descriptions are
ordinary plaintext local metadata and must not contain sensitive information. For a remembered session, `sessionStorage` holds a version,
random session id, vault id, creation and absolute expiration times, and an AES-GCM-wrapped DEK with its fresh IV. The separate non-extractable
session-wrapping key is structured-cloned into IndexedDB. Additional authenticated data binds the wrapping to its purpose, session id, vault id,
creation time, and expiration. Persistence publishes tab metadata only after the key record and cleans up interrupted attempts.

IndexedDB remains origin-scoped. Prefix-based names prevent accidental storage collisions between XShell applications at different paths on the
same origin; they are not a security boundary between same-origin code. Changing `config.app.basePath` selects a different database. Vaults
created with the earlier four-store version 1 layout retain their stores and continue to support Secrets and Passkeys. Keys require a database
created with the current layout. The service does not upgrade or migrate existing databases.

Passkey records from before the XShell ID change remain in storage and are unavailable for listing and passkey unlock. Recover access with the
master password and enroll replacement passkeys in the existing vault. If an earlier record occupies the chosen ID, use a different ID.

## Browser-local boundary

The encrypted vault, Keys, and passkey registration records live only in this browser profile's IndexedDB. A platform provider may synchronize a passkey,
but that does not synchronize the encrypted vault, its PRF salt, or its wrapped-DEK record. Clearing site data removes the local vault. Copying only
the database is also insufficient unless the user still has the master password or a matching PRF-capable credential.

Keys rely on browser-local Web Crypto. Temporary extractability and clearing JavaScript buffers provide no guarantee of hardware-backed
protection or browser memory erasure. Same-origin script execution during an unlocked session can compromise the vault.

PRF is optional in WebAuthn and support varies by browser, operating system, authenticator, and credential. The service reports unsupported PRF,
missing PRF results, unavailable or unexpected credentials, user cancellation/timeouts, and damaged encrypted records without falling back to an
insecure unlock. Password initialization and unlocking do not require WebAuthn.

This design is local encryption, not server-verified authentication. XShell does not validate assertion signatures against a server-side public
key or make claims about the user's remote identity. WebAuthn origin and relying-party restrictions are enforced by the browser.

Remembered sessions are weaker than fresh password or passkey authentication. A non-extractable `CryptoKey` cannot be exported through Web Crypto,
but same-origin JavaScript can still ask it to decrypt; this mechanism does not protect against script execution in the application origin. Expiry
is application logic based on the local clock, not hardware-backed cryptographic expiry. `sessionStorage` is tab-scoped by browser policy, but tab
duplication, browser session restoration, and browser closing behavior vary and must not be treated as guaranteed deletion. Storage restrictions,
missing Web Crypto, malformed metadata, policy changes, missing keys, and authentication failures leave the vault locked.

## Release validation

The client test suite deterministically covers vault initialization, password and mocked-PRF passkey unlock, optional automatic enrollment,
registration failure and retry, remembered restoration and expiration, explicit locking, secret CRUD and rename behavior, encrypted metadata,
revision tracking, concurrent writes, in-flight locking, authentication dialog closure, editor cancellation, and management refreshes.
Key tests additionally validate the public contract and Pages, verify native signing and verification against test-only decrypted storage material,
and exercise the version 1 layout, metadata editing, name collisions, concurrent mutations, and session invalidation. Run these checks.

```sh
node --test test/DProjects.XShell.Client.Test/secrets.test.mjs
node --test test/DProjects.XShell.Client.Test/secrets-page.test.mjs
node --test test/DProjects.XShell.Client.Test/secrets-secret-page.test.mjs
node --test test/DProjects.XShell.Client.Test/secrets-passkey-page.test.mjs
node --test test/DProjects.XShell.Client.Test/secrets-key-page.test.mjs
node --test test/DProjects.XShell.Client.Test/secrets-unlock-page.test.mjs
dotnet test test/DProjects.XShell.Test/DProjects.XShell.Test.csproj --filter FullyQualifiedName~SecretsPageTemplatesCompile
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
  `sessionExpiresAt`. Verify expiration and explicit Lock require authentication again in that tab.
- Create text and structured secrets; edit values, labels, and descriptions; rename and delete them; and verify revision and `modifiedAt` changes
  while immutable ids and `createdAt` remain stable.
- Add a passkey with a unique ID through the Manager, edit its label and description, and remove it by ID. Verify the list refreshes after each change.
- In each supported browser, create Keys with all three ECDSA curves, Ed25519, RSA-PSS, and RSASSA-PKCS1-v1_5. Exercise the RSA defaults and
  alternate sizes and hashes. Verify the form shows only applicable parameters and reports any browser generation error for the requested
  algorithm without adding a list entry. Record supported combinations for each browser version.
- Reopen the mixed Keys list after locking and unlocking. Inspect the public key and fingerprint, edit the label or description, and rename
  a Key without changing its public identity or algorithm parameters. Delete a Key and verify the list refreshes.
- Complete and cancel each stacked editor and verify it returns to the management Page. Confirm that a cancelled edit leaves the list unchanged.
- Reload the application and verify vault discovery, remembered restoration when eligible, and locked password/passkey authentication otherwise.
- Inspect IndexedDB and `sessionStorage`. Confirm they contain the documented records and wrapping material. Passwords, plaintext Secret values,
  plaintext private keys, raw DEKs, KEKs, and PRF outputs must be absent.

Record the browser version, operating system, authenticator, whether automatic enrollment retained user activation, PRF registration result, and
password/passkey unlock outcome. Chromium, Firefox, and WebKit/Safari may differ in WebAuthn PRF and user-activation behavior; a successful check in
one does not validate the others. Environments without credential creation, PRF support, a secure context, or an eligible authenticator remain
password-only and must not be reported as passkey-validated.
