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
| `await principal.ready()` | Restores the persistent registry for synchronous reads. |
| `principal.identities` | Returns a frozen snapshot of the restored Identity instances. |
| `principal.getIdentity(url)` | Returns the most specific matching Identity in the snapshot, or `null`. |
| `await principal.addIdentity(options)` | Creates and persists one Identity. Duplicate normalized realms throw. |
| `await principal.removeIdentity(realm)` | Removes the exact normalized realm and returns whether it existed. |
| `await principal.authenticate(request, options)` | Refreshes the registry, resolves the realm and delegates request preparation. |

Call `ready()` before synchronous reads. Authentication and changes already await restoration and propagate restoration failures. Call `ready()` again
to refresh the snapshot after edits elsewhere. For client operations that require an authenticated request, pass `{required: true}`. See
[Authentication](60-authentication.md) for request behavior and server interoperability.

## Realm URLs

A realm is an absolute HTTPS URL with no user information, query or fragment. Origin comparison includes the effective port. A missing trailing
slash in a realm is normalized to one slash. The path is case-sensitive and compares complete segments. For example, `https://example.com/files/`
matches `/files`, `/files/`, and `/files/report.json` on that origin. If several scopes match, the longest path wins.

Queries are ignored for lookup and preserved for request signing. Both providers enforce the same realm rules when called directly. The module
rejects fragments, embedded credentials, and ambiguous paths, including backslashes, consecutive slashes, semicolons, encoded separators,
encoded percent signs, encoded URL delimiters, and malformed path encodings. For local development, set
`xshell.services.principal.options.allowInsecureLocalhost` to `true` to allow HTTP for `localhost`, `127.0.0.1`, and `[::1]`.

## Claims and credentials

Claims are local informational data and default to an empty array. Each entry has string `type` and `value` fields. Multiple entries may have
the same type. Claims survive reloads and should contain only metadata that is safe to store in Preferences. The destination server makes
authorization decisions based on its own policy and verified credentials.

### Bearer Identity

Store a bearer token in a named [Secrets](100-secrets.md) entry. Principal uses the vault's existing credential retrieval and unlocking behavior
when creating the Identity and when preparing a request. Restoration checks that the name exists without unlocking the vault.

```js
const principal = services.resolve("principal");
await principal.addIdentity({
    realm: "https://api.example.com/",
    authenticationType: "bearer",
    secret: "my-api-token",
    claims: [{type: "label", value: "API access"}]
});
```

Replacing a token in Secrets takes effect on the next authentication. Removing the Identity preserves the named Secrets entry for other consumers.

### Public-key Identity

```js
const identity = await principal.addIdentity({
    realm: "https://storage.example.com/files/",
    authenticationType: "publicKey"
});

const fingerprint = identity.fingerprint;
const jwk = await identity.exportPublicKey("jwk");
const pem = await identity.exportPublicKey("pem");
```

Each Identity generates an independent ECDSA P-256 key pair. The export methods return the public key as JWK or a PEM-encoded SPKI. Enroll the
public key and its fingerprint with the destination through that server's trust process. Local removal deletes the owned key pair. Remote key
revocation is a separate server operation.

## Persistence

Definitions and credential references live in the `x-identity:` Preferences namespace. The public-key provider keeps native CryptoKeys in the
`keypairs` store of the application-scoped `x-identity` IndexedDB database. The private key is non-extractable and usable only for signing.
Web Locks serialize registry operations across tabs. The module requires a secure context and working browser storage.

Adding an Identity commits its credential before publishing its definition. A failed definition write triggers credential cleanup. An abrupt
browser shutdown between those two commits can leave an unused key. Interrupted removals keep a marker so the next registry operation can
finish cleanup. A missing key produces an error and requires explicit removal or recovery of the original credential.

Non-extractable CryptoKeys prevent ordinary export. Malicious JavaScript executing in the same browser origin can still use the key for signing.
Browser storage is scoped to the origin and application path. Site-data clearing, storage eviction or browser profile changes can remove local
definitions and credentials. Recovery across profiles and synchronization are outside V0.

## Provider registration

Configure providers by authentication type under `xshell.services.principal.options.providers`. Each entry has an `implementation` URL and optional
`options` defaults, using the same module-relative asset conventions as other service-owned providers.

A provider module default-exports a class constructed with `{services, allowInsecureLocalhost}`. Its `create(metadata, options)` validates the
options, commits credentials and returns `{identity, config}`. Principal merges configured defaults with creation options and persists `config`
as non-secret provider settings and credential references. `restore(metadata, config)` reads and validates the persisted configuration and returns
a ready Identity. `remove(metadata, config)` performs idempotent cleanup and can run after a partial removal. Each provider returns a frozen
Identity with the supplied common metadata and enforces the realm boundary when preparing a request.

## Related documentation

- [Authentication](60-authentication.md)
- [Preferences](110-preferences.md)
- [Secrets](100-secrets.md)
- [ADR-0007](../60-adr/0007-client-realm-identity.md)
