# Authentication

Use the `authenticatedFetch` Service to execute authenticated HTTP requests. An [independent Identity](70-identity.md) owns the [Connections](100-vault.md#connections)
that specify the destination scope, provider, and encrypted credentials. The destination server decides whether to trust the credential and authorize
the operation.

## Managing credentials in Preferences

Use **Preferences → Identities** to edit principal metadata and ordered claims without Vault authentication. Use an existing Identity's
**Vault resources → Connections** section or **Preferences → Vault → Connections** to administer credentials after explicitly unlocking the
same Profile-local Vault. Connections require an existing owner. The stacked editor keeps owner, name, realm, and provider fixed for a saved
Connection and supports writing a complete replacement configuration without retrieving the old one. Testing uses a saved or draft configuration
within its realm and does not require a successful test before saving.

Vault authentication (the master password or Passkey) is independent of Identity selection and is not authentication with the destination server.
Lock or reset invalidates protected management state and pending tests without removing independent public Identity metadata. See
[Vault Pages](100-vault.md#vault-pages) for ownership, reset, and verified orphan management.

## Sending a request

Inject `authenticatedFetch` as a callable Service, or resolve the Service and call its `fetch` method:

```js
const url = "https://api.example.com/files?limit=20";
const response = await authenticatedFetch(url);
const workResponse = await authenticatedFetch(url, {connection:"work"});
const companyFiles = await authenticatedFetch(url, {connection:"work:company-files"});
```

```js
const response = await services.resolve("authenticatedFetch").fetch(url);
```

The Service delegates unchanged to `vault.connections.fetch(input, init)`. Both use one optional `connection` reference:

| Reference | Selection |
| --- | --- |
| Omitted or `undefined` | Automatically route across eligible Identities. |
| `"work"` | Automatically route only within Identity `work`. |
| `"work:company-files"` | Use exactly the Connection `company-files` owned by `work`. |

Automatic routing chooses the most specific matching realm; equally specific matches reject. Explicit selection must match the selected
Connection's realm and never falls back, even if another Connection matches. Missing owners are ineligible, and integrity failures stop routing.

Both names are immutable lowercase slugs: ASCII lowercase letters or digits, with single hyphens between groups. Whitespace, empty segments,
additional colons, `null`, and empty or malformed references reject. A UUID-shaped segment is still a name. The old `identity`, `identityId`,
and `connectionId` Fetch options are no longer supported.

Names may be reused after deletion. A new request resolves the current names in its mount and Profile, but an admitted request retains its
original Identity UUID, Connection UUID and credential snapshot. Use a [scoped Identity handle](70-identity.md#scoped-vault-resources) when the
operation must stay with a particular Identity UUID even if that Identity's name is reused.

The Vault SharedWorker selects the Connection, reads its encrypted credentials, and executes the request. The caller receives a native Response,
not a prepared Request containing confidential credentials. Authenticated Fetch omits ambient credentials, disallows redirects, and does not
fall back to unauthenticated Fetch when no Connection matches or authentication fails. Use ordinary Fetch directly when anonymous transport is
the intended behavior. See [request and cancellation rules](100-vault.md#requests-responses-and-cancellation).

### Declarative Connection references

`identity-name` and `identity-name:connection-name` are the common XShell convention for authenticated HTTP consumers. A Service that supports
optional Vault authentication can treat a missing or null configuration value as “no Vault authentication requested” and call ordinary Fetch
itself. When a reference is configured, pass it unchanged as `{...init, connection: definition.connection}` to Authenticated Fetch.
Named Filesystems use this convention. See [Named Filesystem definitions](130-filesystems.md#named-filesystem-definitions).

## Authentication protocols

[Vault provider configuration](100-vault.md#providers-and-realms) lists the supported mechanisms and their credential options.

- HTTP Basic sends a UTF-8, NFC-normalized username and password as Base64 in the Authorization header. This encoding is not encryption.
  The Connection realm limits where XShell sends the credential and is not the server's advertised Basic realm.
- HTTP Bearer sends the configured token in the Authorization header. HTTPS protects the credential in transit.
- [HTTP Message Signature](100-vault.md#http-message-signature) signs the final request and its content digest using the configured signing key.
- [HTTP Digest](100-vault.md#http-digest) answers a supported challenge for a bodyless GET or HEAD.
- HTTP API Key and HTTP Authorization send a configured credential through the provider's allowed header or scheme.

A cross-origin server must allow the application's origin, method, and relevant request headers in CORS. Allow `Authorization` explicitly when
the provider uses it, and allow `Content-Digest`, `Signature-Input`, and `Signature` for signed requests. The browser sends preflight without
the Connection credential; the server must handle preflight before checking request authentication. For signatures, the server also establishes
key trust, verifies the digest and required coverage, enforces replay protection, and authorizes the operation.

## Post-quantum HTTP Message Signatures

Select the exact identifier `ml-dsa-44`, `ml-dsa-65`, or `ml-dsa-87` when the service supports it. For general-purpose post-quantum signing,
choose `ml-dsa-65`. Provision a private seed externally and enroll the corresponding public key and key ID through the server's existing
trust mechanism. The server must bind the enrolled key ID to the selected algorithm and verify the RFC 9421 signature base using pure ML-DSA
with an empty context. Check the header limits of the server and its intermediaries, especially for ML-DSA-87.

```js
try {
    const work = await identities.getByName("work");
    await work.connections.create("documents", {
        realm:"https://api.example.com/documents/",
        authType:"httpSignature",
        authInfo:{algorithm:"ml-dsa-65", keyId:"documents-signing-key", key:privateSeedBase64}
    });
    const response = await work.connections.fetch("https://api.example.com/documents/latest", {connection:"work:documents"});
    showDocumentResponse(response);
} catch (error) {
    showAuthenticationError(error.message);
}
```

Here `privateSeedBase64` is the canonical standard Base64 encoding of a 32-byte seed. Keep it confidential. The worker uses native Web Crypto
and reports an explicit error if the required ML-DSA operation is unavailable. Each Connection stores its own credential. See
[Vault HTTP Message Signature configuration](100-vault.md#http-message-signature).

## Unlocking Vault

Vault unlock is separate from authentication to an HTTP destination. The Vault SharedWorker derives the password wrapping key from the exact
validated configuration stored with the encrypted DEK. New Vaults use PBKDF2-HMAC-SHA-256 with 600,000 iterations and a random 16-byte salt.
Existing wrappers can use 600,000–5,000,000 iterations; unlocking does not rewrite them, and password replacement keeps a stronger count.
Passkeys derive their independent wrapping key from WebAuthn PRF output using HKDF-SHA-256. The worker rechecks the enrollment before
installing the session. Removal, replacement, or cancellation can make an in-flight result ineligible even after native cryptography succeeds. See
[Vault password key derivation](100-vault.md#password-key-derivation).

### Protected Identity operations

An [Identity handle](70-identity.md#scoped-vault-resources) does not authenticate when created. Its protected calls ordinarily allow interaction
and use the same Vault authentication Page as direct Secret retrieval and authenticated Fetch. Pass `interactive:false` to fail while locked
or uninitialized without opening or waiting for the dialog. Direct Vault management operations, Connection tests, orphan administration, and
restricted Identity removal do not prompt.

The worker can challenge a call only before confidential execution, lifecycle admission, storage mutation, or upload handoff. Concurrent
interactive calls in one document share a dialog. The proxy retains each call's original arguments. The worker grants one resume for the
originating port, worker generation, method, owner, submitted Fetch reference, and first eligible session transition. Grants expire and can be
revoked independently of the dialog. The worker checks the authoritative owner on resume. This is a cooperative same-origin protocol. The grant carries admission
state, while the supported proxy carries the arguments. User interaction and remote network I/O run outside Identity lifecycle admission.
Disposal prevents resume. If a commit or dispatch outcome is uncertain, the proxy reports failure without replaying the operation.

## Related documentation

- [Server authentication and authorization](65-server-authentication.md)
- [Identity](70-identity.md)
- [Vault](100-vault.md)
- [Subsystems](index.md)
- [ADR-0013: First-class Identities and Vault resource ownership](../60-adr/0013-first-class-identities-and-vault-ownership.md)
