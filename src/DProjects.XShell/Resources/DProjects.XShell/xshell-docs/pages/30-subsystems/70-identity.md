# Identity

Select the optional `x-identity` module through the root module's repository dependencies.

```jsonc
"dependencies": {
    "x-identity": "module:x-identity:latest"
}
```

The module registers the singleton `principal` Service. Principal owns the persistent registry and chooses an Identity for a URL. Each Identity
owns authentication for one realm and exposes `realm`, `authenticationType`, read-only `claims`, and asynchronous `authenticate(request)`.
The module uses browser-local storage and works with static hosting.

## Identities in Preferences

Open **Preferences → Identities** in an application that includes `x-identity`. The list shows each registered realm, its provider, and its local
availability. Open a row or choose **Edit** to inspect it. Use **Add identity** to select a provider and enter a realm. An existing registration
keeps its original realm and provider. Create a separate Identity when either changes.

The editor uses the provider schemas for configuration and credentials. It edits configured claims, including repeated claim types. For Basic
or Bearer credentials, choose a replacement explicitly. For Bearer, you can also switch to an independently managed Vault secret. A shared
Vault secret survives replacement and removal of the Identity. Opening the editor works with the vault locked and leaves stored credential
values in the vault. When Vault locks or resets while the editor is open, it clears pending credential input and keeps provider settings and claims.

For HTTP Message Signature, copy the public key as PEM or JWK and use the fingerprint to identify it at the destination. Ordinary edits preserve
the key pair. Removing the Identity deletes its local private key, and revoking the enrolled public key remains a separate server action.
The removal confirmation applies to the revision displayed when it opens. If the registration changes, refresh the list and confirm the current
registration. The local availability status describes browser storage. The remote server makes its own authentication and authorization decisions.

## Principal

| Member | Behavior |
| --- | --- |
| `await principal.ready()` | Loads registered realms, retries pending removals, and independently attempts to restore each Identity. |
| `principal.identities` | Returns a frozen snapshot of registrations with valid common metadata, including unavailable Identities. |
| `principal.getIdentity(url)` | Returns the Identity for the most specific registered realm. Returns `null` when no realm matches. |
| `await principal.listProviders()` | Lists provider identifiers, labels, descriptions, schemas, and configured defaults in provider ID order. |
| `await principal.listDefinitions()` | Lists safe registration summaries with revision tokens, including unavailable, invalid, and pending-removal states. |
| `await principal.getDefinition(realm)` | Reads the exact registration and returns editable options, configured claims, a revision, and public-key information when available. |
| `await principal.addIdentity(definition, credentials?)` | Creates one Identity from non-secret options and an optional separate credential payload. Duplicate normalized realms throw. |
| `await principal.updateIdentity(realm, definition, credentials?)` | Updates the exact registration using the revision from `getDefinition()`. Omitted fields retain their committed values. |
| `await principal.removeIdentity(realm, {revision}?)` | Removes the exact normalized realm and returns whether it existed. A supplied revision must match the registration ID and revision. |
| `await principal.authenticate(request, options)` | Refreshes registered realms, resolves only the selected Identity, and delegates request preparation. |

Call `ready()` before synchronous reads to attempt restoration across the registry. A registration whose provider has yet to restore exposes its
common metadata and can retry exact-realm restoration when authenticated. Call `ready()` again to refresh the snapshot or retry restoration
after recovering a provider or a credential.

An unavailable Identity still reserves its realm. A request matching it fails even when authentication is optional. A broader realm or an
anonymous Request can only be selected when it is the actual result of registry matching. Records with a known realm and invalid common metadata
are omitted from enumeration and cause lookup and authentication to throw when selected. A registry refresh invalidates the snapshot when
storage is unreadable or realm boundaries conflict. Authentication fails if its registration check cannot read storage.

```js
const principal = services.resolve("principal");
const realm = "https://api.example.com/";
const current = await principal.getDefinition(realm);
const result = await principal.updateIdentity(realm, {
    revision: current.revision,
    claims: [{type: "label", value: "API access"}]
});
```

Reopen the editor if another Page or tab modifies or recreates the registration. `result.cleanupPending` indicates that the update committed and
cleanup of replaced credentials is still pending. Principal emits `identity:definitions-changed` after a persistent mutation, with the realm and
action. The Preferences list uses this event to refresh.

To protect a removal confirmation, capture the `revision` token (an object containing `id` and `revision`) from `listDefinitions()` or
`getDefinition()` before opening the dialog. Passing that token to `removeIdentity(realm, {revision})` rejects if the registration changed,
was removed, or was recreated. Calling `removeIdentity(realm)` without a token applies to the current registration for the exact realm.

### Registration-bound authentication

Every Identity obtained from Principal represents one version of a persisted registration. Its normalized realm, registration ID, revision,
and authentication type must still match when authentication starts and when request preparation finishes. These checks read Preferences
across tabs. Credential acquisition and request preparation run outside the registry lock. A stale selection rejects without returning a
prepared Request or trying another Identity. The same rules apply to `principal.authenticate(request)`.

Any persisted revision change invalidates earlier handles, including claims-only edits and cleanup recovery. Resolve the Identity again after
a change. Call `ready()` to refresh synchronous lookup and enumeration after changes made in another tab.

```js
await principal.ready();
let identity = principal.getIdentity(url);

const definition = await principal.getDefinition(identity.realm);
await principal.updateIdentity(identity.realm, {revision: definition.revision, claims: []});

identity = principal.getIdentity(url);
const response = await fetch(await identity.authenticate(new Request(url)));
```

Unavailable Identities can still recover for the same registration revision once their provider or credential becomes available. Claims snapshots
and public-key information remain readable. Local invalidation applies to future authentication through an obsolete handle. Remote credentials
require separate revocation. Requests already prepared and returned or already transmitted remain outside its reach. Same-origin JavaScript
with direct storage access can bypass these checks.

## Realm URLs

A realm is an absolute HTTPS URL with no user information, query or fragment. Origin comparison includes the effective port. A missing trailing
slash in a realm is normalized to one slash. The path is case-sensitive and compares complete segments. For example, `https://example.com/files/`
matches `/files`, `/files/`, and `/files/report.json` on that origin. If several scopes match, the longest path wins.

Queries are ignored for lookup and preserved for request signing. Each provider enforces the same realm rules when called directly. The module
rejects fragments, embedded credentials, and ambiguous paths, including backslashes, consecutive slashes, semicolons, encoded separators,
encoded percent signs, encoded URL delimiters, and malformed path encodings. For local development, set
`xshell.services.principal.options.allowInsecureLocalhost` to `true` to allow HTTP for `localhost`, `127.0.0.1`, and `[::1]`.

## Claims and credentials

Claims are local informational data and default to an empty array. Each entry has string `type` and `value` fields. Multiple entries may have
the same type. Principal persists the initial configured claims in Preferences. Providers can maintain their own claims and replace the
read-only snapshot exposed by `identity.claims`. Previously returned snapshots stay unchanged. Persistence of dynamic claims belongs to the provider.
The destination server makes authorization decisions based on its own policy and verified credentials.

### HTTP Bearer Identity

Reference an existing secret in [Vault](100-vault.md) that contains a bearer token, or supply a token when creating the Identity.

```js
const principal = services.resolve("principal");
await principal.addIdentity({
    realm: "https://api.example.com/",
    authenticationType: "httpBearer",
    options: {secret: "my-api-token"}
});

await principal.addIdentity({
    realm: "https://api.example.com/reports/",
    authenticationType: "httpBearer",
    options: {}
}, {token: "example-token"});

const request = new Request("https://api.example.com/reports/today");
const response = await fetch(await principal.authenticate(request, {required: true}));
```

A token supplied directly is stored in a dedicated Vault secret owned by that Identity. A reference, including one in configured provider
defaults, and a directly supplied token are mutually exclusive. Replacing a token in Vault takes effect on the next request.
Removing the Identity deletes its owned entry and preserves independently owned entries. Creation with `httpBearer` accepts `secret` either under
`options` or as a flat field in the definition.

### HTTP Basic Identity

```js
const principal = services.resolve("principal");
await principal.addIdentity({
    realm: "https://admin.example.com/reports/",
    authenticationType: "httpBasic",
    options: {}
}, {username: "admin", password: "example-password"});

const request = new Request("https://admin.example.com/reports/today");
const response = await fetch(await principal.authenticate(request, {required: true}));
```

The provider stores the username and password together in an owned Vault secret. It reads the current values when preparing a request.
The [HTTP Basic request profile](60-authentication.md#http-basic-requests) describes encoding and protection of credentials in transit.

### HTTP Message Signature Identity

```js
const principal = services.resolve("principal");
const identity = await principal.addIdentity({
    realm: "https://storage.example.com/files/",
    authenticationType: "httpSignature",
    options: {}
});

const fingerprint = identity.fingerprint;
const jwk = await identity.exportPublicKey("jwk");
const pem = await identity.exportPublicKey("pem");

// Use the destination's enrollment process before sending signed requests.
const request = new Request("https://storage.example.com/files/report.json");
const response = await fetch(await principal.authenticate(request, {required: true}));
```

Each Identity generates an independent ECDSA P-256 key pair. The export methods return the public key as JWK or a PEM-encoded SPKI. Enroll the
public key and its fingerprint with the destination through that server's trust process. Local removal deletes the owned key pair. Remote key
revocation is a separate server operation.

## Persistence

Definitions and credential references live in the `x-identity:` Preferences namespace. Owned HTTP Basic and HTTP Bearer credentials live in the
encrypted vault under `x-identity:credentials:httpBasic:` and `x-identity:credentials:httpBearer:`. Their providers use `vault.secrets.has()` to check whether
an entry exists during restoration while the vault is locked. Credential reads use `vault.secrets.get()` and its unlock flow. Creation and removal
use `vault.secrets.set()` and `vault.secrets.remove()` after establishing access. The public-key provider
keeps native CryptoKeys in the `keypairs` store of the `x-identity` IndexedDB database for the active [profile](170-profiles.md). The private key
is non-extractable and usable only for signing. Web Locks serialize registry operations across tabs in the same profile. The module requires
a secure context and browser storage.

Adding an Identity commits its credential before publishing its definition. A failed definition write triggers cleanup of newly owned credentials.
If the write succeeds and the registration cannot be read back, Principal reports that it was saved. Call `ready()` to resolve its handle once
storage is available.
Preferences and credential stores commit separately. An abrupt shutdown between writes or a failed rollback can leave an unused vault entry or
key pair. An update stages replacement credentials before committing the definition and records retired credentials for cleanup after the commit.
`ready()` retries pending credential cleanup. An update can succeed before cleanup completes. Interrupted removals preserve configuration and reserve the
realm until cleanup and deletion commit. Retry through `ready()` or `removeIdentity(realm)`. Exact removal uses the stored definition even if
its credential is missing. If the provider cannot safely clean up, removal reports an error and preserves the credential reference.
A missing private key requires recovery of the original credential or removal of the registration.

Principal migrates saved `basic`, `bearer`, and `publicKey` identifiers under the registry lock. It preserves realms, claims, configuration,
credential references, key fingerprints, and pending removals. The migrated Basic and Bearer providers accept owned references in their exact
earlier namespaces. New references use the current provider IDs. A failed migration keeps the realm reserved and is retried on the next read.

Non-extractable CryptoKeys prevent ordinary export. Malicious JavaScript executing in the same browser origin can still use the key for signing.
Browser storage is scoped to the origin and application path. Site-data clearing, storage eviction or browser profile changes can remove local
definitions and credentials. Recovery across profiles and synchronization are outside V0.

## Provider registration

Configure providers by authentication type under `xshell.services.principal.options.providers`. Each entry has an `implementation` URL and optional
`label`, `description`, and non-secret `options` defaults, using the same module-relative asset conventions as other service-owned providers.

```js
const providers = await services.resolve("principal").listProviders();
const {optionsSchema, credentialsSchema, defaults} = providers.find(provider => provider.id === "httpBasic");
```

The result contains `id`, `label`, `description`, `optionsSchema`, `credentialsSchema`, and `defaults`. It returns detached copies and falls back to the provider
ID for the label. Discovery imports provider modules to read their descriptions while leaving providers and credential stores untouched.
An invalid or unavailable provider makes discovery fail explicitly, while registered identities in other realms can still authenticate.
The Preferences editor uses `listProviders({availableOnly: true})` to skip unavailable implementations when building the provider selector.

Each provider must declare static `optionsDefinition.schema` as a JSON Schema object for its non-secret options. Use an empty, closed object
schema when there are no options. Static `credentialsDefinition.schema` is optional and describes caller-supplied credentials. Providers with
automatically generated credentials, such as `httpSignature`, return `credentialsSchema: null` in discovery. Use the existing `writeOnly` annotation
for masked inputs such as passwords and tokens. Schema `default` values describe form defaults. Principal merges the configured provider
defaults with the explicitly supplied options and validates the result separately from any supplied credentials.
Set an option explicitly to `undefined` during creation to clear its configured default. This is useful when supplying a bearer token in an
application with a default reference to a Vault secret.

A provider module default-exports a class constructed with `{services, allowInsecureLocalhost}`. Its `create(metadata, options, credentials)`
enforces provider-specific rules, commits credentials and returns `{identity, config}`. Principal persists `config` as non-secret provider
settings and credential references. `restore(metadata, config)` validates that persisted representation and returns
a ready Identity. `remove(metadata, config)` performs idempotent cleanup and can run after a partial removal. Return a frozen Identity with
`realm` and `authenticationType` as fixed data properties. Claims may be exposed through a getter. Use `createClaimsSnapshot()` from
`x-identity/utils/identity.js` to validate and freeze each new snapshot. Principal validates claims during creation and restoration, and providers
keep each later snapshot conformant. See the [request preparation rules](60-authentication.md#preparing-and-sending-a-request).
Principal forwards public capabilities such as key export to the provider Identity. Keep credential references and private material internal,
and use the public `authenticate(request)` entry point for credential-backed request preparation.

Optional provider method `describe(config, detail)` returns a safe projection with `options`, `credentialSource`, and local `available` status.
When `detail` is true the projection can include public-key formats. It may inspect metadata and availability without decrypting credentials.
Set `optionsDefinition.generatesPublicKey` to describe a key generated on creation, or `credentialsDefinition.referenceOption` to identify a
non-secret option that selects an alternate credential source.

Optional method `prepareUpdate(metadata, config, options, credentials)` stages new configuration and returns `{config, replacesCredential}`.
Set `replacesCredential` when the staged and previous credential references have independent cleanup. During rollback or cleanup, Principal
passes the still-committed provider configuration as `retainedConfig` in the third argument to `remove()`. Providers preserve its credential
and perform idempotent cleanup of the supplied retired reference.

### Provider naming

Use `identity-{protocol}-{mechanism}.js` for protocol-specific authentication. XShell provides the following HTTP providers.

| Authentication type | Display label | Implementation |
| --- | --- | --- |
| `httpBasic` | HTTP Basic | `identity-http-basic.js` |
| `httpBearer` | HTTP Bearer | `identity-http-bearer.js` |
| `httpSignature` | HTTP Message Signature | `identity-http-signature.js` |

Future HTTP mechanisms could use names such as `identity-http-digest.js` or `identity-http-api-key.js`. For broader authentication or
authorization flows, use `identity-{mechanism}.js`. Possible future names include `identity-oauth.js` and `identity-oidc.js`.

## Related documentation

- [Authentication](60-authentication.md)
- [Preferences](110-preferences.md)
- [Vault](100-vault.md)
- [ADR-0007](../60-adr/0007-client-realm-identity.md)
