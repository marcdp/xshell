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
- HTTP Bearer sends the access token in the Authorization header. Expiring credentials can renew on demand through a separately trusted HTTPS endpoint.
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

## LoginEndpoint client

`x-login` is an optional module for the [LoginEndpoint HTTP protocol](65-server-authentication.md#login-http-endpoint). An application
that uses the client declares its own dependency on `module:x-login:latest`. The module depends on `x` and uses the conventional ESM
resolver. `x-login` handles native LoginEndpoint authentication, and [`x-login-oidc`](../40-extensions/x-oidc.md) handles OpenID Connect.
Each module depends on `x`. Applications can select either module, both, or neither.

```js
const LoginClient = await loader.load("esm:x-login:/utils/login-client.js");
const client = new LoginClient({endpoint: "https://server.example/api/login"});
const {signal} = new AbortController();
const providers = await client.listProviders({signal});
const first = await client.exchange("local", {}, {signal});
```

`listProviders({signal} = {})` issues `GET /providers` and preserves discovery order and the exact spelling of each provider ID.
Labels and descriptions are untrusted display text. A caller chooses the provider and calls `exchange(providerId, request = {}, {signal} = {})`
to post one interaction to `/providers/{id}`. An empty envelope starts an exchange. Subsequent exchanges can carry an opaque `transaction`
string and a `data` object. The caller owns provider selection and transaction state, and can use one client for independent simultaneous exchanges.

The configured HTTPS URL fixes the origin and mount for both operations. The client rejects credentials in the URL, queries, fragments,
empty or relative path segments, and encoded path separators or escapes that could be decoded again. Provider IDs follow the server's
case-sensitive ASCII rule, with up to 128 letters, digits, dots, underscores or hyphens. The client excludes the standalone URL segments
`.` and `..`. Fetch uses `credentials: "omit"`, `redirect: "error"`, `cache: "no-store"`, and `referrerPolicy: "no-referrer"`.
Cross-origin exchanges require the destination's normal browser CORS permissions.

HTTP 200 may carry a challenge, success, or ordinary authentication failure. Only a challenge can carry a continuation. A form challenge
must pass admission before the client returns it. Other challenge types and their permitted JSON stay inert. Success can omit credentials,
as it does when the server has no Token Issuer. A credential set contains an access credential and can include a refresh credential.
The client preserves each opaque value and UTC expiration as returned, checks expiration order at the server's fractional-second precision,
and leaves ownership and retention to the trusted caller. The caller also owns display of untrusted server messages and release of its
references to submitted values, transactions and returned credentials.

| Limit | Value |
| --- | --- |
| Request body | 64 KiB of serialized UTF-8 JSON. The endpoint can enforce a lower limit. |
| Responses | 256 KiB for discovery and 1 MiB for exchange. The client bounds the bytes read from Fetch before parsing JSON. |
| Provider metadata | 128 providers, 256 UTF-16 code units per label, and 2,048 per description. |
| Exchange metadata | 8,192 UTF-16 code units per transaction, 4,096 per message, 256 per challenge type, and 131,072 per credential value. |
| JSON complexity | At most 32 levels of container nesting and 16,384 JSON values per request or response. Form challenges also have the limits below. |

The response media type is `application/json` with an optional UTF-8 charset. Invalid UTF-8, malformed JSON, inconsistent outcomes and
unexpected envelope fields are rejected. The default request timeout is 15 seconds and covers Fetch and body reading. Set `timeoutMs` on
the constructor to an integer from 1 through 60,000 milliseconds. Each method accepts a caller's AbortSignal. Cancellation retires the
operation, including pending body reads. A transport failure or timeout can occur after the server advances a transaction. The caller decides
how to recover, with no automatic replay by the client.

`LoginClientError.code` distinguishes `invalid-endpoint`, `invalid-options`, `invalid-request`, `request-too-large`,
`invalid-response`, `response-too-large`, `unsupported-challenge`, `http`, `network`, `timeout`, and `cancelled`.
An `http` error adds the numeric `status`. Client diagnostics use fixed messages. Request and response data stays in memory for the
operation and returned result. The [Login Identity Provider](#login-identity-provider) uses the validated result to discover the account and
provision Vault resources. The server's renewal response uses the same opaque credential set shape as a successful exchange.

### Interactive login service

The optional `x-login` module registers the `login` singleton. Use [ordinary service injection](../10-architecture/100-services.md)
to call `authenticate({endpoint, label, signal})` from trusted application code. The required `endpoint` is the application's
configured HTTPS LoginEndpoint mount. `label` is optional plain text, and `signal` is an optional live `AbortSignal` owned by the caller.

```js
const result = await login.authenticate({
    endpoint: "https://server.example/api/login",
    label: "Example service",
    signal
});

if (result !== undefined) {
    // The trusted caller owns the authentication result.
}
```

The service opens the generic login Page as a stacked workflow. The Page handles interactive challenges and uses LoginClient for HTTP
transport and protocol validation. On acknowledgment, the service returns `{providerId, response}` directly to the trusted caller.
`response` is the validated terminal success and can include opaque access and refresh credentials, optional protocol data, or a
success without credentials. Navigation carries only the boolean success indicator.

Each call owns its own cancellation and result references. An already-aborted caller signal prevents the Page from opening.
User cancellation, caller cancellation, and closure without acknowledgment resolve to `undefined`. A malformed argument rejects with a
`TypeError` before navigation. A Navigation rejection while the caller remains active or a success acknowledgment without a captured
result rejects with the fixed error message `The sign-in workflow could not be completed.` The Page handles ordinary server
authentication failures interactively and lets the user restart or cancel.

The service accepts the first callback delivery while the caller and Page delivery signals are active. Page disposal ends the delivery
signal during normal completion too. The caller signal remains authoritative until the service returns. Unacknowledged, cancelled,
and failed calls release their captured result. Navigation governs presentation when calls overlap.

Use the programmatic API so the endpoint and confidential result stay in the trusted workflow. The generic Invoke Page can read URL
arguments and hold returned values in Tasks and its result view. Login's option-name schema is outside that Page's supported form
schema and blocks invocation there. The trusted caller owns the returned credentials. Use the [Login Identity Provider](#login-identity-provider)
when the account should become a local Identity with Vault resources.

### Generic login Page

The Page's in-memory context is the lower-level workflow contract used by the login service.

A trusted caller opens `page:x-login:/pages/login.js` as a stacked workflow and supplies the configured HTTPS `endpoint` and an
`onAuthenticated` callback in navigation context. `signal` and a plain-text presentation `label` are optional. An invocation without
that trusted context shows a local error. The endpoint comes exclusively from context. Query parameters and restored history carry
navigation state only.

```js
const controller = new AbortController();
let authentication;
const completed = await navigation.navigate({
    href: "page:x-login:/pages/login.js",
    open: "stack",
    waitForClose: true,
    context: {
        endpoint: "https://server.example/api/login",
        label: "Example service",
        signal: controller.signal,
        async onAuthenticated(result, {signal}) {
            signal.throwIfAborted();

            // The trusted caller may perform cancellable preparation here.

            authentication = result;
        }
    }
});
```

The callback receives `{providerId, response}` once, where `response` is the validated terminal success returned by LoginClient.
It can contain opaque credentials, or represent a success without credentials. The caller owns that object and its lifetime.
The Page retires the interactive attempt before invoking the callback. Its second argument carries a separate Page-lifetime signal,
which remains active during result delivery. Cancellation, Back navigation, stack replacement and Page disposal abort that signal.
The Page stops waiting when it retires the workflow. The trusted caller must observe the signal before subsequent operations and side
effects. Aborting cannot forcibly stop arbitrary JavaScript or undo side effects the caller has already performed.

The Page closes with the boolean `true` only after the callback completes successfully and while the Page still owns the workflow.
Cancellation and callback failure close without a success indicator. A callback exception or rejection triggers neither a callback retry
nor authentication replay. The trusted caller handles application-specific completion errors and can retain its own sanitized outcome
if it needs to distinguish failure from cancellation. The normal Page result setter publishes a global Page-change event, so the callback
receives confidential data directly in memory. Credentials never enter Page result, presentation state or history.

The Page discovers the catalog and preselects a sole provider. Multiple providers require a selection, and every initial exchange
requires an explicit sign-in action. Provider labels and descriptions are plain text. The catalog order is preserved and IDs are matched
case-sensitively. A failed discovery can be retried explicitly.

Each admitted form challenge gets a keyed editor and a fresh model, even when two consecutive schemas are identical. Continue and
Enter use the same Page handler. Enter commits the current native input through its change binding before validation. The handler
requires the current editor's public readiness and matching model, calls `x-form.validate()`, and clears the form's raw diagnostic
state before the next render. The Page displays a fixed local message for invalid input. Submitted JSON follows the model's normal
serialization semantics, which omit undefined placeholders and preserve empty strings.

An in-flight exchange retires the editable form and shows the form's loading state. Cancellation remains available. The attempt owns
its selected provider and opaque continuation outside reactive state. Each challenge replaces that continuation, and omission clears
it. Failure, an unsupported challenge, or a transport error ends the attempt. Starting over sends an empty request, with no replay of
submitted input. Changing providers discards the current attempt and returns to the cached catalog. Local error messages distinguish
ordinary authentication failure, timeout, network or protocol errors, and HTTP admission limits.

Cancellation from the Page or caller aborts pending work and closes the Page without credentials. The Page also invalidates work on
host closure, unmount and unload, and checks stack ownership before accepting an asynchronous result. It releases its draft and
continuation when the attempt ends.

### Login Identity Provider

Select the optional `x-login` module and explicitly register its Identity Provider in the application's XShell contribution.
An application can register several independently configured providers. Each local Identity belongs to the provider that created it.

```jsonc
{
    "xshell": {
        "services": {
            "identities": {
                "options": {
                    "providers": {
                        "company-login": {
                            "label": "Company account",
                            "implementation": "esm:x-login:/providers/identity-login.js",
                            "options": {
                                "endpoint": "https://server.example/api/login",
                                "meEndpoint": "https://server.example/api/me",
                                "resource": "https://server.example/api/"
                            }
                        }
                    }
                }
            }
        }
    }
}
```

The three URLs must be unambiguous HTTPS destinations on the same origin. `resource` is the [Vault Connection realm](100-vault.md#connections).
Its origin and path restrict where the Connection can send credentials. The provider uses `login.authenticate()` and requires an access
credential before calling `MeClient.getIdentity(accessToken, {signal})` at the configured MeEndpoint. MeClient uses a bounded GET with Bearer
authentication, no redirects, and no ambient credentials. The outer Identity workflow signal covers account discovery and subsequent writes.

MeEndpoint supplies the authoritative issuer and subject. Both must be nonblank and are stored and compared exactly, including case and
whitespace. The provider projects selected informational name and email claims. Local Identity names are independently generated. Local
metadata does not establish authorization at the remote service.

Creation uses the [pending Identity provisioning lifecycle](70-identity.md#provisioning-and-recovery). The Identity owns a `login-bearer`
Connection using the existing `httpBearer` provider. Its encrypted `authInfo` contains the access value and expiration and, when issued,
the refresh value, expiration, and trusted endpoint. The provider derives that endpoint by appending `/refresh` to its configured LoginEndpoint
mount. It can sit outside the Connection resource path and must share the resource realm's HTTPS origin. Passwords, challenge inputs,
and transaction references stay in memory during the login workflow.
Vault provisioning starts after successful authentication and account verification. Vault prompts for local authentication when needed.
Sign-in cancellation ends creation, and failed provisioning keeps the pending Identity hidden while the existing rollback or recovery removes its resources.

To reauthenticate, manage the Identity in Preferences and sign in with the original account. A different issuer or subject leaves its
resources and metadata intact. One revision-checked Connection update replaces the complete credential set in the original Vault session.
If Vault locks during sign-in, retry the management workflow. An interruption at the point of commit can leave the outcome unknown to the caller,
while the stored configuration contains one complete set. Informational metadata updates follow the credential write and can be retried on a
later sign-in. A metadata conflict leaves the committed credentials usable.

Identities created with an earlier version can reauthenticate through their existing Connection. Any older details Secrets remain encrypted
and Identity-owned until explicitly removed or included in Identity cascade deletion. The provider uses the Connection's confidential configuration.

Use the existing [Identity-scoped Connection API](70-identity.md#scoped-vault-resources) for authenticated requests. At the access expiration,
the Vault worker can [renew the Bearer credentials](100-vault.md#bearer-expiration-and-renewal) before dispatching the requested operation.
It commits the complete replacement in the same Connection without changing Identity metadata. Dispatched requests can finish after routine
renewal. Interactive reauthentication still replaces the credentials explicitly and cancels admitted Connection operations.
Reauthenticate when the refresh credential is missing, expired or rejected, or when an older Connection lacks a configured refresh endpoint.
After a temporary renewal failure, a different request may attempt renewal. If a server invalidates the old refresh credential when rotating it
and Vault cannot commit the replacement, interactive reauthentication may be required. An HTTP 401 or 403 from the protected resource is returned
to the caller without replay. Connection tests check the saved or draft access credential without attempting renewal.

The [server's stateless refresh limitations](65-server-authentication.md#stateless-refresh-credentials) still apply. The server provides no per-session revocation
or refresh replay detection. A stolen refresh credential remains usable until expiration, subject to server eligibility and key checks.

### Form challenges

The [server login endpoint](65-server-authentication.md#login-http-endpoint) passes through the Login Provider's challenge. The built-in
Password Login Provider declares a required username and password with length limits of 1–256 and 1–512 respectively. XShell interprets
`writeOnly: true` on a string as a password-style field. The JSON Schema annotation describes write access, and masking is an XShell
presentation convention.

LoginClient admits form schemas before returning them from `exchange()`. The local browser fixture exercises the same method and binds
admitted schemas to `x-schema.schema`. The existing `x-schema` generates an XTemplate, and `x-template` renders it
with `x-datafields` and `x-datafield`.
The fixture uses `x-form` to validate and signal submission, and reads the JSON input from the bound Page model. The real server password schema
and a separate six-character verification fixture exercise this pipeline. Code values remain strings and preserve leading zeroes.

#### Schema admission

The policy admits a single object with explicit `properties`, `additionalProperties: false`, and an optional `required` list of unique
declared names. It accepts one to eight string fields with the following vocabulary.

| Field keyword | Admission rule |
| --- | --- |
| `type` | `string` |
| `maxLength` | Required integer from 1 to 512 |
| `minLength` | Optional integer from zero through `maxLength` |
| `title`, `description` | Optional display text of up to 80 and 240 UTF-16 code units respectively. Template and markup punctuation, control characters, and invisible formatting characters are rejected. |
| `writeOnly` | Optional boolean. `true` selects the password control. |
| `autocomplete` | `off` for any field, `username` for plain text, or `current-password`, `new-password`, and `one-time-code` for password controls. If omitted, the password control defaults to `off`. |

Field names start with an ASCII letter and contain up to 48 ASCII letters, digits, or underscores. Prototype members are reserved.
The admitted schema's JSON serialization is capped at 2,048 UTF-16 code units. Admission returns a detached copy and rejects any other
keyword or field type. This excludes schema references, defaults, examples, patterns, enums, nested objects, arrays, numbers, booleans,
format validation, and schema composition. The flat shape and field limit bound the generated markup. The verification fixture
exercises exact length only. The server owns credential validation.

#### Confidential input and readiness

The interaction owner supplies a fresh model for each challenge, reads values only from the current model, and releases its own references on
completion, rejection, or cancellation. Keep model contents out of logs, URLs, and persistent storage. The browser fixture checks exact password
and code submissions, uses existing disabled and loading bindings, and keeps only the current synthetic submission for assertions.

The login Page reads `x-schema.ready` and listens for `readychange` to enable submission when the current challenge editor is
operational. `x-schema.ready` follows the current schema editor. Its nested `x-template` exposes the same event and readiness for the
current renderer after its first successful render. Validation rejects unavailable editors, and replacement immediately retires the
previous controls and their event handlers. These public contracts cover readiness without requiring access to the editor's Shadow DOM.
See [Dynamic template and schema editors](../20-components/80-forms.md#dynamic-template-and-schema-editors).

`x-template` keeps a prior-model snapshot for change events while the renderer is active. It releases that snapshot when the renderer is
replaced, fails, unmounts, or unloads. Application code can release its own model references. Reclamation of JavaScript strings remains
under the runtime's control, and releasing references gives no guarantee of memory erasure.

| Foundation | Impact | Separate correction |
| --- | --- | --- |
| `x-schema.validate()` diagnostic forwarding | **Low for the admitted constraints.** The tested length errors omit the entered string while revealing its length. Unexpected exceptions pass through as raw messages. | Return stable field and constraint messages and omit input details and arbitrary exception text before displaying authentication errors. |
| `x-schema` enum rendering and `x-datafield` resource domains | Enum text flows through a domain format whose prefixes can select a Query or DataSet. The admission policy excludes enums. | If enum challenges are needed, investigate passing literal option data to the existing selection control before expanding admission. |

To verify renderer readiness, set `XSHELL_TEST_BROWSER` to a Chromium executable and run the test named
**authentication form validation refuses an unavailable editor** in `test/DProjects.XShell.Client.Test/authentication-challenge.browser.test.mjs`.
It holds the local renderer's component dependency, waits for the editor placeholder, and requires validation to reject the unavailable renderer.
The Chromium regression passes with the current lifecycle implementation.

## Related documentation

- [Server authentication and authorization](65-server-authentication.md)
- [Identity](70-identity.md)
- [Vault](100-vault.md)
- [Subsystems](index.md)
- [ADR-0013: First-class Identities and Vault resource ownership](../60-adr/0013-first-class-identities-and-vault-ownership.md)
