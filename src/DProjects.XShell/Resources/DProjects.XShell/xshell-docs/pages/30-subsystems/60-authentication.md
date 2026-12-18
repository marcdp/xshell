# Authentication

## Managing credentials in Preferences

Select [x-accounts](105-accounts.md) through the application module graph to use Accounts and Auth Fetch. Open **Preferences → Accounts** to
create an Account with the built-in manual Provider or a configured Provider. Unlock Accounts Vault to manage the selected Account's
Secrets, Keys, Certificates, and Connections. A Connection has an Account-local name, a destination realm, and an authentication provider.

## Sending a request

Inject the Auth Fetch Service or resolve it through Services.

```js
const authFetch = services.resolve("authFetch");
const response = await authFetch.fetch("https://api.example.com/documents/latest", {connection:"work:documents"});
if (!response.ok) throw new Error("Request failed: " + response.status);
const document = await response.json();
```

| Connection reference | Selection |
| --- | --- |
| `"work:documents"` | Use the named Connection under Account `work` if its realm admits the request. |
| `"work"` | Select the most specific matching realm within Account `work`. Equal specificity is ambiguous. |
| Omitted, `undefined`, `null`, or `""` | Use native Fetch with the supplied request options. |

The authenticated path returns a native `Response`. Missing Accounts or Connections, malformed references, ambiguous matches, and realm
mismatches reject. Auth Fetch never retries a failed protected request through native Fetch. An Account handle can also call
`account.connections.fetch(input, {connection:"documents"})` directly. The handle fixes the Account, so its Connection name has no Account prefix.

### Declarative Connection references

HTTP Filesystem definitions use the same `account-name` or `account-name:connection-name` syntax. See
[Named filesystems](130-filesystems.md#named-filesystem-definitions) for required and optional authentication.

## Authentication protocols

Accounts Connections support HTTP Basic, HTTP Bearer, HTTP API Key, custom HTTP Authorization, HTTP Digest, and HTTP Message Signature.
See [Accounts Preferences](105-accounts.md#accounts-preferences) for setup. Basic uses NFC-normalized UTF-8 credentials and Base64 encoding
in the Authorization header. An expiring Bearer credential can renew on demand through its configured endpoint. The worker validates the
refresh response before updating the credential.

A Connection realm binds the request to an origin and a whole path prefix. Accounts uses HTTPS and permits HTTP loopback in Development,
including for the separately configured Bearer renewal endpoint. Cross-origin servers must authorize the application's origin, method, and
headers in CORS. Allow `Authorization` explicitly where used. For signatures, allow `Content-Digest`, `Signature-Input`, and `Signature`.
The server must answer preflight before checking request authentication.

Authorized requests omit ambient credentials and referrers, disallow redirects, and bypass cache. Cancellation covers request and response
streaming, and Vault locking cancels protected work. If the worker loses the result of a submitted request, the server may already have
processed it. See [Connection outcomes](105-accounts.md#profile-admission-and-connection-outcomes).

### HTTP Digest

The worker handles an RFC 7616 SHA-256 challenge with `qop=auth` on bodyless GET and HEAD requests. It uses the origin-form request target
with the actual escaped path and query and does not fall back to another Digest algorithm.

### HTTP Message Signature

The worker signs the final request using the RFC 9421 `xshell` profile. It covers the method, target URI, covered headers, and a
SHA-256 digest of the body bytes, including when those bytes are empty. Signed bodies are limited to 8 MiB. The server verifies key trust, digest and coverage requirements,
replay protection, and authorization. See [Server authentication and authorization](65-server-authentication.md#http-message-signatures).

## Post-quantum HTTP Message Signatures

Use `ml-dsa-44`, `ml-dsa-65`, or `ml-dsa-87` when both ends support the selected algorithm. Provide the Connection with a canonical standard
Base64 encoding of a 32-byte private seed. Enroll the corresponding public key and key ID on the server. RFC 9421 verification uses pure
ML-DSA with an empty context, and the worker reports an error if native Web Crypto does not support the algorithm. Check the header limits
of the server and its intermediaries, particularly for ML-DSA-87.

## Unlocking Vault

Use **Preferences → Accounts → Vault** to initialize or unlock Accounts Vault. Applications can use the Accounts Vault facade for explicit
unlock with a master password or Passkey. Protected Account operations ordinarily allow interaction and can join a shared unlock prompt.
Use `interactive:false` on a Connection request where prompting is inappropriate. See [Vault and events](105-accounts.md#vault-and-events).

### Protected Account operations

Metadata remains readable while locked. Reads of protected records and authenticated requests use the current Vault session. Applications
manage protected resources through the owning Account Provider. Callers hold an Account handle bound to the Account UUID.

## LoginEndpoint client

`x-accounts-login-native` is the optional Accounts integration for XShell's native
[LoginEndpoint HTTP protocol](65-server-authentication.md#login-http-endpoint).
Declare a dependency on `module:x-accounts-login-native:latest` to use the client and the Login Account Provider. The module depends on `x` and
`x-accounts`. For popup sign-in with an external OpenID Connect authority, see the [OIDC Account Provider](../40-extensions/x-oidc.md).

```js
const LoginClient = await loader.load("esm:x-accounts-login-native:/utils/login-client.js");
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
operation and returned result. The server's renewal response uses the same opaque credential set shape as a successful exchange.

### Login dialog

In **Preferences → Accounts**, choose **Add Account** and select a configured Login Account Provider. To sign in again, open the existing
Account and choose **Manage Account**. The account detail view displays metadata and keeps manual editing disabled for Provider-owned Accounts.

The dialog opens the registration's `page:x-accounts-login-native:/pages/login.js` Page. The `provider` query parameter and the document-side
context both identify the Account Provider registration. The context carries the caller's lifetime and, for reauthentication, the Account UUID.
The Page reads the label and HTTPS endpoint from the selected registration. Direct navigation displays instructions for opening the dialog.
A server Login Provider ID such as `local` comes from LoginClient discovery and identifies the server-side sign-in method.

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

Cancel, Escape, the dialog's Close control, and structural navigation abort pending work. The Page checks that its dialog host still owns it
before accepting asynchronous results. Closing, unmounting, or unloading releases the Page's editor model and continuation.

### Login Account Provider

Register the provider and its Page in the application's XShell contribution. Each Account belongs to its creating Provider registration.

```jsonc
{
    "xshell": {
        "services": {
            "accounts": {
                "options": {
                    "providers": {
                        "company-login": {
                            "label": "Company sign-in",
                            "implementation": "esm:x-accounts-login-native:/providers/account-login.js",
                            "page": "page:x-accounts-login-native:/pages/login.js",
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

All three destinations must share one HTTPS origin. `resource` is the Connection realm. The Accounts worker uses the access credential
to request MeEndpoint, requires a stable issuer and subject, and derives the label and display claims from that verified response.

The document Page handles the interactive exchange. It submits the issued tokens directly through `accounts.createWithProvider()` or
`accounts.manage()` and closes with a boolean success result after the workflow completes. The Page passes its cancellation signal to
Accounts. Tokens stay out of Page results, navigation, application configuration, and events.

The worker reserves a unique `login-` Account name and provisions a confidential `login-bearer` Connection of type `httpBearer`.
Accounts Vault stores the access token and expiration, plus the optional refresh credential with the LoginEndpoint's `/refresh` URL.
Accounts publishes the Account after provisioning succeeds. The existing Vault unlock or initialization dialog applies when required.

During reauthentication, the Page captures the Account and Connection revisions before sign-in. The worker checks those preconditions,
verifies the exact original issuer and subject through MeEndpoint, and replaces the Connection credentials against the observed UUID and
revision. Once credentials are replaced, sign-in succeeds even if changed display metadata cannot be saved.
If credential replacement is uncertain, check the current Account in Preferences before signing in again.
Use the normal Account removal action and select cascade removal to delete its Connection.

Use the generated Account name in the Connection selector for [Accounts Auth Fetch](105-accounts.md#auth-fetch-service).

```js
const response = await authFetch.fetch("https://server.example/api/me", {
    connection: accountName + ":login-bearer"
});
```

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
- [Accounts and Accounts Vault](105-accounts.md)
- [OpenID Connect](../40-extensions/x-oidc.md)
- [Subsystems](index.md)
