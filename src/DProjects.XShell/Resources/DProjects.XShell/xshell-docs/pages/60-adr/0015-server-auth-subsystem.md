# ADR-0015: Server Auth subsystem

## Status

Configuration consolidation, class-based authentication registration, and the optional JSON Identity Store with API key, HTTP Basic, and
HTTP Message Signature integration are implemented. Login Provider registration, the shared interactive protocol, the built-in username/password
provider, HTTPS credential delivery and renewal with OpenAPI, programmatic issuance and stateless renewal, and explicit local JWT Bearer
trust are implemented. Client presentation and Vault integration remain proposed.

## Context

XShell already registered named ASP.NET Core HTTP authentication schemes and authorization policies from private server configuration. Middleware consumes the authenticated `HttpContext.User`. Before phase one, authentication and authorization had separate top-level configuration sections.

Small standalone deployments should optionally authenticate local users without external infrastructure. Enterprise deployments should retain support for external authorities and host-provided authentication. Interactive authentication should accommodate new methods without requiring a dedicated login interface for every provider.

The design prioritizes simplicity, maintainability, security, capability and extensibility. Implement the smallest useful version without limiting future security improvements. This server-side decision is distinct from browser-local Identity Providers and Vault resource ownership (ADR-0013 and ADR-0014).

## Decision

### Configuration and responsibilities

Group private server security configuration under an optional `auth` section:

```jsonc
{
    "auth": {
        "identityStore": {
            "handler": "DProjects.XShell.Services.Auth.IdentityStore.JsonIdentityStoreRegistrar",
            "options": { "issuer": "https://identity.example", "identities": {} }
        },
        "login": {
            "providers": {
                // Named interactive Login Providers.
            },
            "tokenIssuer": {
                "handler": "Example.TokenIssuerRegistrar, Example",
                "options": {}
            }
        },
        "authentication": {
            "schemes": {
                // Named HTTP request authentication schemes.
            }
        },
        "authorization": {
            "policies": {
                // Named authorization policies.
            }
        }
    }
}
```

All four sections are optional. Within `login`, `providers` and `tokenIssuer` are independently optional. The issuer handler shown is illustrative.
Authentication defaults and authorization policy semantics follow native ASP.NET Core registration.

- **Identity Store** persists and retrieves local identities, their status, ordered claims and associated credentials. An issuer and subject identify
  a principal. `IIdentityStore` exposes read-only identity metadata, and specialized credential sources retrieve verifiers for authentication.
- **Authentication** validates incoming HTTP credentials using native ASP.NET Core schemes where applicable and establishes a standard `ClaimsPrincipal`.
- **Authorization** evaluates named access policies against authenticated claims, roles and other requirements.
- **Login Provider** controls an interactive authentication workflow through the `ILoginProvider.RequestAsync` request and response contract.
  The provider infrastructure is optional and available to server code through DI.
- **Token Issuer** issues credentials from a successful server-side `LoginResult` and renews them through an opaque refresh credential.
  The service is optional and available directly through native DI.

Request authentication and interactive login remain independent. Request schemes establish their principals directly. The local JWT issuer and
JWT Bearer verifier can be deployed separately using matching trust settings. HTTP Basic and interactive password login share the
transport-independent password validator.

Functional middleware continues to consume `HttpContext.User` and existing authorization boundaries. Browser-local Identity metadata and Vault unlock do not establish server trust.

Each declared authentication scheme names a `handler` class and its `options`. XShell resolves `IAuthenticationRegistrar` implementations at
startup using the same class resolution as middleware. Each registrar receives `DProjects.XShell.Configuration.RegistrarOptions`, binds and
validates its options, and registers a native ASP.NET Core handler under the configured scheme name. Authorization policies continue to refer
to scheme names.

### Local identities and API keys

XShell resolves the optional `IIdentityStoreRegistrar` from trusted private configuration and installed assemblies at startup, before registering
authentication schemes. It receives the shared `RegistrarOptions`, configured to report binding errors at the options section to protect
private identity keys. The registrar owns its options and registers the store and supported credential sources through native DI. The built-in
JSON registrar validates enrollments and holds an immutable snapshot. The final host validates the runtime registrations and named scheme references
before listening.

At startup, an API key scheme uses its inline `credentials` when provided and uses the Identity Store when `credentials` is omitted.
Both credential sources use `hash` for the complete SHA-256 digest, encoded as 64 lowercase hexadecimal characters.
The host rejects invalid inline credentials and requires the Identity Store and its API key source to resolve for store-backed schemes.
The obsolete `credentialSource` option is rejected. Each stored credential references a subject and an exact scheme name.
After key verification, the handler reads the identity’s current status and claims from the store, derives the issuer and subject
claims from authoritative metadata, and establishes the principal. Authorization and `MeMiddleware` consume that principal through the existing
pipeline. External JWT Bearer schemes retain their own trust configuration.

### HTTP Message Signatures

The signature registrar uses inline `credentials` when provided and the Identity Store when omitted. A local identity can own multiple keys,
each enrolled with a case-sensitive key ID, a named scheme, an algorithm, and verification material. The JSON registrar rejects equivalent
key reuse across enrollments and validates scheme references before listening. The specialized credential source resolves keys per scheme.
Both server enrollment paths require `publicKeyPem` for ECDSA P-256 or `secretKey` for HMAC-SHA256. ECDSA accepts a complete SPKI PEM public key.
HMAC uses the original shared key bytes encoded as canonical standard Base64.

The handler uses the existing wire profile, cryptographic verification, and replay cache. It admits the nonce after signature and body
verification, then reads the current identity and checks its status. API keys and HTTP Message Signatures use the same authoritative
principal construction for store identities. Inline signature schemes retain their standalone configuration and claims.

### Local passwords and HTTP Basic

A local identity can have one salted password verifier alongside its API keys. `IPasswordCredentialSource` retrieves verifiers by subject, and
`IPasswordValidator` checks the password and current identity through the store. Verification uses a bounded ASP.NET Core Identity V3 format with
fixed hash work for admitted attempts. A host-wide rate and concurrency budget uses constant-size state and generic rejection on saturation.

`HttpBasicAuthentication` is opt-in. It parses Basic credentials and challenges over HTTPS, delegates password validation, and establishes the
same authoritative principal as the store-backed API key handler. A named scheme owns its realm and policy references. Password enrollment and
changes in the JSON store take effect on restart. The `hash-password` command provisions hashes from a hidden terminal prompt.

### Interactive authentication

The Login Provider owns the authentication workflow. Each configured ID selects a registrar and private options. Registrars publish keyed
`ILoginProvider` instances with native DI lifetimes. `LoginProviders` lists display metadata and resolves instances in the caller's scope.
Startup requires exactly one keyed registration for each configured ID and validates activation.

`RequestAsync` handles every exchange. An empty `LoginRequest` starts the workflow. Requests optionally carry an opaque `Transaction` and an
object-valued `Data` payload. A `LoginResponse` can carry a user-facing `Message` and object-valued `Data`. `Challenge` requires an interaction and
can include a continuation reference. `Success` requires a `LoginResult` with the provider's authenticated `ClaimsPrincipal`. `Failure` carries
neither a challenge nor a result. Both terminal statuses exclude continuation references. The exchange owns its JSON payloads.

A challenge has a string `Type` and can carry a `Schema` and challenge-specific `Data`. The implemented `form` type requires a JSON Schema object
with root `"type": "object"` and preserves standard keywords and annotations. Providers validate submissions, can send different forms at each
stage, and can request another interaction after recoverable input errors. Future challenge types can use the same exchange contract. The client
implements presentation and only executes recognized actions.

Transaction management belongs to the provider. Stateless providers can omit references. Stateful providers correlate and bound the lifetime of
their transactions, validate ownership, handle concurrency and cancellation, and prevent reuse after completion. Authentication progress and
identity come from the server. Providers must account for separate DI instances across exchanges.

`LoginResponse` excludes the internal result from JSON serialization. The Login Endpoint uses an explicitly mapped public response for interaction
over HTTPS. Credential issuance and renewal are independent of the provider contract. See the
[single-stage and multi-stage examples](../30-subsystems/65-server-authentication.md#example-exchanges).

### Local username and password login

`PasswordLoginProviderRegistrar` registers a scoped provider with empty options under `auth.login.providers`. It requires an Identity Store,
an `IPasswordCredentialSource`, and the shared `IPasswordValidator`. Interactive login and HTTP Basic share the same verification work and
host-wide budget. Only HTTP Basic authenticates incoming HTTP requests by their credentials. [Example configuration](../30-subsystems/65-server-authentication.md#username-and-password)

The provider returns a `form` challenge describing an exact username and password. A credential submission stands on its own and uses no
transaction state. The provider rejects malformed submissions before verification and returns one generic failure for rejected credentials,
unavailable identity data, or saturation. Success returns the authoritative issuer, subject, and ordered claims through the same principal
construction used by the store-backed HTTP schemes. The configured Login Provider ID is the authentication type.

### HTTP login and OpenAPI

`LoginEndpoint` is an optional ASP.NET Core endpoint declaration. Anonymous `GET /providers`, `POST /providers/{id}` and `POST /refresh`
require HTTPS. The native route group protects its optional `/openapi.json` with the configured policy. Separately configured middleware
security applies to its own mount.

The HTTP adapter validates bounded UTF-8 JSON envelopes, shares concurrency and admission limits across both POST operations, and sets
`no-store` on operation responses. Providers control their challenges and transactions. After a successful exchange, the optional
request-scoped Token Issuer receives the authoritative server-side result. Success includes its nested credential set when issuance is
configured. Issuer failures return sanitized HTTP 500 responses. Authentication outcomes continue to use HTTP 200.

`POST /refresh` passes an opaque credential to the request-scoped issuer without invoking any Login Provider. Successful renewal returns the
same token set shape as a login success, without the interactive status. Credential rejection returns HTTP 401 without a challenge. If no
issuer is configured the route returns HTTP 404. The adapter creates no cookie or HTTP session and leaves the HTTP principal unchanged.
[Login HTTP contract](../30-subsystems/65-server-authentication.md#login-http-endpoint)

### Programmatic credential issuance and renewal

The configured `ITokenIssuerRegistrar` binds private settings through `RegistrarOptions` and supplies one unkeyed `ITokenIssuer` with its
chosen DI lifetime. Startup validates the final DI registration and activates the issuer in the existing validation scope. Its implementation
can require an Identity Store or other trusted services. The common infrastructure is independent of request authentication, Login Providers,
the Identity Store, HTTP transport and the Vault.

Server code resolves `ITokenIssuer` from DI and calls `IssueAsync` with a trusted login result or `RefreshAsync` with an opaque credential.
In both cases success returns an immutable `TokenResult` containing an access token and optional refresh token. Each token contains its
opaque value and absolute expiration. Access expiration cannot exceed refresh expiration. Rejected renewal returns `null`. Cancellation and
operational errors propagate separately. [Token Issuer contract](../30-subsystems/65-server-authentication.md#token-issuer)

### Local access-token issuance and explicit trust

The built-in issuer uses a host-owned ES256 P-256 private key, scoped issuer instances, and the current local Identity Store record.
Issuance admits one authenticated local identity, requires an exact match to the store issuer and enabled subject, and projects current
authorization claims. The issuer controls JWT metadata and excludes authentication assurance and credential material from the projection.
Access tokens use type `at+jwt` and expire at the whole-second UTC time returned to the caller. The private key is imported at startup
and signing is serialized across scopes.

The existing JWT Bearer registrar supports explicit trust with a separately configured ES256 public key, key ID, issuer and audience.
It requires the access-token type and validates lifetime with zero clock skew. Discovery remains available as a separate trust mode. No
issuer or Identity Store is required by the verifier. The HTTP adapter depends on the token contracts independently of JWT configuration.
[JWT issuer and trust configuration](../30-subsystems/65-server-authentication.md#built-in-jwt-token-issuer)

### Stateless refresh and absolute expiration

The optional refresh profile uses ES256 with an independent P-256 key and distinct key ID, audience and type `xshell-refresh+jwt`.
The issuer validates refresh credentials with a pinned public key and zero clock skew. This profile contains only local subject and token
metadata. The native JWT Bearer scheme retains the access profile and can validate renewed access tokens with the access public key alone.

Renewal rechecks the local store issuer, enabled subject and current claims. It returns the original refresh credential unchanged with its
original expiration and caps new access validity at that deadline. Access claim projection continues to reserve unsupported assurance
claims. Password changes alone do not invalidate refresh credentials. A stolen accepted refresh credential is reusable while the account and
key remain eligible and until its absolute expiration. Persistent sessions, rotation, replay detection and individual revocation remain
deferred. [Stateless refresh configuration](../30-subsystems/65-server-authentication.md#stateless-refresh-credentials)

### Proposed client credential lifecycle

Client token handling belongs behind the Vault Connection and authenticated request boundary. Protect both credentials, renew on demand, coordinate concurrent renewals, and never retain the user's password for renewal. Vault unlock and remote login have independent lifetimes; renewal cannot bypass Vault locking or destination restrictions. Expired or rejected refresh sessions require reauthentication.

## Alternatives considered

- **Combine request authentication and interactive login:** Rejected because it couples independent workflows and makes login an unnecessary dependency.
- **Require an external authority:** Retain as an option, not a requirement for standalone deployments.
- **Implement complete local identity management or OIDC:** Defer until justified by actual requirements.
- **Use only a fixed password endpoint:** Rejected because additional authentication factors would require changes to client workflows.
- **Implement stateful refresh rotation immediately:** Defer for the initial controlled deployment; use established authorities where these guarantees are required now.

## Consequences

The `auth` nesting is a breaking configuration change. The schema and host reject the former top-level sections. Existing host integration and
middleware policy references retain their semantics.

The schema and host reject the former `auth.loginProviders` property. Configure named providers under `auth.login.providers`.

The optional Identity Store gives standalone deployments a shared source of local identities for API key, HTTP Basic, HTTP Message Signature,
and interactive password authentication. The JSON implementation applies account and credential changes on restart. Interactive providers can
share persistence and credential services while remaining independent of request authentication handlers.

The controlled-alpha profile allows repeated stateless refresh until the absolute deadline while the account and signing key remain eligible.
Password changes alone leave an existing refresh credential valid. Issued access credentials remain valid until their own expiration.
Individual revocation, rotation, replay detection and server-side logout are deferred. Signed JWT payloads are readable by credential holders.
Deployment operators must protect provisioned PEM and environment values, synchronize hosts under zero-skew validation, and apply any required
deployment-wide abuse controls and log redaction.

Membership administration, registration, account recovery, MFA, passkeys, federation and persistent sessions are not initial goals.

## Implementation and validation

1. Implemented the server configuration consolidation while preserving existing behavior.
2. Implemented the optional Identity Store, JSON persistence, and scheme-scoped API key authentication. Added coverage for custom registration,
   identity lookup, configuration validation, credential isolation, authorization and privacy.
3. Implemented the shared password source and validator, opt-in HTTP Basic, and interactive password hash provisioning.
4. Implemented named Login Provider registration, scope-aware discovery and resolution, and startup validation of keyed registrations.
5. Implemented the shared interactive protocol with form challenges, provider-managed transactions and server-side authentication results.
   A synthetic multi-stage provider exercises repeated challenges, cancellation and successful completion.
6. Implemented the stateless, built-in password Login Provider. Regression tests verify the authoritative principal, cancellation, input validation,
   and the shared verification budget with HTTP Basic.
7. Implemented the optional HTTPS Login Endpoint and per-mount OpenAPI exposure. Integration tests exercise password and multi-stage workflows,
   transport limits, authorization, and public response projection.
8. Implemented the `auth.login` configuration and the programmatic Token Issuer contract, immutable credential models and startup validation.
   Synthetic issuers exercise dependency resolution, native lifetimes, issuance, renewal, cancellation and credential rejection.
9. Implemented ES256 access-token issuance and explicit JWT Bearer trust. Tests cover local identity revalidation, repeated claims,
   independent public-key verification, HTTPS, named authorization and preservation of the LoginEndpoint response.
10. Implemented optional stateless refresh with separate signing material, an absolute deadline and authoritative claim revalidation.
11. Implemented HTTP credential delivery and renewal, including shared admission limits, explicit credential projections and OpenAPI.
12. Validated the combined server-side login, identity projection, authorization and concurrent renewal lifecycle. Fixed the exclusive access
    expiration boundary, trusted HTTPS startup checks and credential-bearing diagnostic representations. Added an authentication CI workflow
    for Linux and Windows. [Local lifecycle example](../30-subsystems/65-server-authentication.md#run-the-authentication-lifecycle-example)
13. Extended executable-host coverage of the standalone HTTPS example, MeEndpoint coverage for Basic and HTTP Message Signature, and
    cancellation and failed-write cleanup during private key provisioning. The authentication matrix selects Node.js 24 before running
    .NET interoperability tests, which need native Web Locks and BroadcastChannel.
14. Proposed client login, renewal coordination and Vault integration.

Review the remaining proposal as later phases are implemented and validated.

## Related documentation

- [Server authentication and authorization](../30-subsystems/65-server-authentication.md)
- [Authentication](../30-subsystems/60-authentication.md)
- [Vault](../30-subsystems/100-vault.md)
- [ADR-0013: First-class Identities and Vault resource ownership](0013-first-class-identities-and-vault-ownership.md)
- [ADR-0014: Identity Providers](0014-identity-providers.md)
