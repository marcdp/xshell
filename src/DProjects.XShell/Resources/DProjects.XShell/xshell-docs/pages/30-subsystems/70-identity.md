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

## Principal

| Member | Behavior |
| --- | --- |
| `await principal.ready()` | Loads registered realms, retries pending removals, and independently attempts to restore each Identity. |
| `principal.identities` | Returns a frozen snapshot of registrations with valid common metadata, including unavailable Identities. |
| `principal.getIdentity(url)` | Returns the Identity for the most specific registered realm. Returns `null` when no realm matches. |
| `await principal.listProviders()` | Lists provider identifiers, labels, descriptions, schemas, and configured defaults in provider ID order. |
| `await principal.addIdentity(definition, credentials?)` | Creates one Identity from non-secret options and an optional separate credential payload. Duplicate normalized realms throw. |
| `await principal.removeIdentity(realm)` | Removes the exact normalized realm and returns whether it existed. |
| `await principal.authenticate(request, options)` | Refreshes registered realms, resolves only the selected Identity, and delegates request preparation. |

Call `ready()` before synchronous reads to attempt restoration across the registry. A registration whose provider has yet to restore exposes its
common metadata and can retry exact-realm restoration when authenticated. Call `ready()` again to refresh the snapshot or retry restoration
after recovering a provider or a credential.

An unavailable Identity still reserves its realm. A request matching it fails even when authentication is optional. A broader realm or an
anonymous Request can only be selected when it is the actual result of registry matching. Records with a known realm and invalid common metadata
are omitted from enumeration and cause lookup and authentication to throw when selected. An unreadable registry or conflicting realm boundaries
invalidate the snapshot and block authentication until the registry can be loaded safely.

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

Reference an existing [Secrets](100-secrets.md) entry that contains a bearer token, or supply a token when creating the Identity.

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

A token supplied directly is stored in a dedicated Secrets entry owned by that Identity. A reference, including one in configured provider
defaults, and a directly supplied token are mutually exclusive. Replacing a token in Secrets takes effect on the next request.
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

The provider stores the username and password together in an owned Secrets entry. It reads the current values when preparing a request.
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
encrypted Secrets vault under `x-identity:credentials:httpBasic:` and `x-identity:credentials:httpBearer:`. Their providers can check whether
an entry exists during restoration while the vault is locked. Creation and authentication use
the vault's existing unlock flow. Removing an owned Secrets entry requires an unlocked vault when the entry exists. The public-key provider
keeps native CryptoKeys in the `keypairs` store of the application-scoped `x-identity` IndexedDB database. The private key is non-extractable
and usable only for signing. Web Locks serialize registry operations across tabs. The module requires a secure context and browser storage.

Adding an Identity commits its credential before publishing its definition. A failed definition write triggers cleanup of newly owned credentials.
Preferences and credential stores commit separately. An abrupt shutdown between writes or a failed rollback can leave an unused vault entry or
key pair. Interrupted removals preserve the provider configuration and reserve the
realm until cleanup and deletion commit. Retry through `ready()` or `removeIdentity(realm)`. Exact removal uses the stored definition even if
its credential is missing. If the provider cannot safely clean up, removal reports an error and preserves the credential reference.
A missing private key requires recovery of the original credential or removal of the registration.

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
Future Identity management Pages can use the separate schemas and defaults to build their forms.

Each provider must declare static `optionsDefinition.schema` as a JSON Schema object for its non-secret options. Use an empty, closed object
schema when there are no options. Static `credentialsDefinition.schema` is optional and describes caller-supplied credentials. Providers with
automatically generated credentials, such as `httpSignature`, return `credentialsSchema: null` in discovery. Use the existing `writeOnly` annotation
for masked inputs such as passwords and tokens. Schema `default` values describe form defaults. Principal merges the configured provider
defaults with the explicitly supplied options and validates the result separately from any supplied credentials.

A provider module default-exports a class constructed with `{services, allowInsecureLocalhost}`. Its `create(metadata, options, credentials)`
enforces provider-specific rules, commits credentials and returns `{identity, config}`. Principal persists `config` as non-secret provider
settings and credential references. `restore(metadata, config)` validates that persisted representation and returns
a ready Identity. `remove(metadata, config)` performs idempotent cleanup and can run after a partial removal. Return a frozen Identity with
`realm` and `authenticationType` as fixed data properties. Claims may be exposed through a getter. Use `createClaimsSnapshot()` from
`x-identity/utils/identity.js` to validate and freeze each new snapshot. Principal validates claims during creation and restoration, and providers
keep each later snapshot conformant. See the [request preparation rules](60-authentication.md#preparing-and-sending-a-request).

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
- [Secrets](100-secrets.md)
- [ADR-0007](../60-adr/0007-client-realm-identity.md)
