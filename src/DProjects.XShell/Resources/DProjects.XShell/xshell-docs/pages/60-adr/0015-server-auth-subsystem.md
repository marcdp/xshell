# ADR-0014: Identity Providers

## Status

Accepted and implemented.

## Decision

Every Identity records an immutable local provider identifier. Ordinary modules configure providers through Identities service options.
A provider implements `create({input, signal})` and `manage(identity, {input, signal})`. Creation returns a local metadata draft and may
include a callback for associated Vault writes. The Manual provider uses the stacked Identity and Vault editors. Existing editors load by UUID
and submit their own changes when the user saves.

The Identities Service validates and publishes local records, dispatches management to the recorded provider, and coordinates local deletion
with Vault. Workflow handles bind writes to the original generation, UUID, and provider. The Vault proxy and worker verify that scope and enforce
session and record preconditions. These are cooperative ownership checks for trusted, installed same-origin application code. Vault stores
confidential resources and performs cryptography. Each Connection selects its own HTTP authentication provider.

Metadata-only creation commits directly. Creation with resources reserves a pending UUID and name, provisions through that scope, and publishes
the Identity after the Vault operations complete. Pending records remain unavailable to ordinary consumers. An authenticated cascade cleans up
failure or abandonment. The application retries interrupted cleanup when the Vault worker next admits an unlocked session or document.

The independent [Identity registry](../30-subsystems/70-identity.md#storage-and-privacy) supports only schema 3. Valid records keep their UUIDs,
metadata, and revisions. Vault ownership references use those same UUIDs. Incompatible Identity databases remain untouched.

Vault supports only database schema 6 and worker protocol 32. The protocol requires an Identity UUID for every operational resource and carries
the management scope and pending-owner state. Incompatible Vault databases remain untouched until an explicit
[Vault reset](../30-subsystems/100-vault.md#resetting-the-vault), which deletes Vault resources and authentication registrations and preserves
the independent Identity registry. The encrypted record formats remain unchanged.

## Consequences

Local inspection, removal, and valid resource consumption remain available when a provider is missing. A replacement implementation keeps
ownership under its existing registration identifier. Local metadata and claims remain informational and unencrypted.

Interactive sign-in, authentication factors, protocol state, token handling, and remote sessions belong to external authorities and standard
clients. The optional [OpenID Connect module](../40-extensions/x-oidc.md) uses those clients and maps selected validated claims into a local
draft. Its implementation can serve multiple independently configured authorities. The core `x` module supplies the Manual provider.

See [Identity](../30-subsystems/70-identity.md) for the contract, configuration, and lifecycle.
# ADR-0015: Server Auth subsystem

## Status

Proposed — 2026-12-12. The configuration changes, Login Provider and token lifecycle described here are not yet implemented.

## Context

XShell already registers named ASP.NET Core HTTP authentication schemes and authorization policies from private server configuration. Middleware consumes the authenticated `HttpContext.User`. Authentication and authorization currently have separate top-level configuration sections.

Small standalone deployments should optionally authenticate local users without external infrastructure. Enterprise deployments should retain support for external authorities and host-provided authentication. Interactive authentication should accommodate new methods without requiring a dedicated login interface for every provider.

The design prioritizes simplicity, maintainability, security, capability and extensibility. Implement the smallest useful version without limiting future security improvements. This server-side decision is distinct from browser-local Identity Providers and Vault resource ownership (ADR-0013 and ADR-0014).

## Decision

### Configuration and responsibilities

Group private server security configuration under an optional `auth` section:

```jsonc
{
    "auth": {
        "authentication": {
            "schemes": {
                // Named HTTP request authentication schemes.
            }
        },
        "authorization": {
            "policies": {
                // Named authorization policies.
            }
        },
        "loginProvider": {
            "implementation": "json",
            "options": {
                // Private local users and token settings.
            }
        }
    }
}
```

This proposed configuration is illustrative. Preserve existing authentication defaults and authorization policy semantics.

- **Authentication** validates incoming HTTP credentials using native ASP.NET Core schemes where applicable and establishes a standard `ClaimsPrincipal`.
- **Authorization** evaluates named access policies against authenticated claims, roles and other requirements.
- **Login Provider** is an optional service, represented by the proposed `ILoginProvider`, that orchestrates interactive authentication and issues and refreshes tokens. HTTP middleware exposes the service without owning its workflows.

Request authentication and interactive login remain independent. API-key and external JWT deployments need no local Login Provider. A local issuer and JWT Bearer handler share explicit trust settings but do not depend directly on each other. Share smaller capabilities where needed, such as password validation between a future HTTP Basic handler and interactive password login. Avoid a universal credential or membership interface.

Functional middleware continues to consume `HttpContext.User` and existing authorization boundaries. Browser-local Identity metadata and Vault unlock do not establish server trust.

### Interactive authentication

The Login Provider owns the authentication workflow; the client owns presentation. The proposed protocol supports:

1. **Discover:** Return available login methods and safe display metadata.
2. **Begin:** Select an eligible method and obtain its first challenge.
3. **Continue:** Submit requested data and receive another challenge, failure, or tokens on success.
4. **Refresh:** Renew the access token independently of interactive login.

Start with dynamic form challenges containing field names, types, labels and required flags. Preserve extension points for WebAuthn operations, browser redirects and additional factors. The server enforces allowed methods, sequencing, challenge expiration and single-use behavior where required. Never trust client claims, progress or retry counts. Clients execute only recognized actions, not provider-supplied code. Novel action types may require client support.

### Initial implementation

Provide a private JSON-configured Login Provider for small controlled deployments. Define local users, stable subjects, salted password hashes and server-assigned claims. Use established password hashing and cryptographic libraries, HTTPS, rate limiting, generic failures and protected signing keys. Do not log credentials or tokens.

Issue a short-lived signed JWT access token (for example, 15 minutes) and a separately scoped signed refresh token with fixed expiration (for example, seven days). Lifetimes are configurable. Enforce separate validation rules for token purpose, signature, trusted algorithm, issuer, audience and expiration. Explicit local JWT trust must not require an OIDC discovery server.

Initially, refresh is stateless: validate the refresh credential, recheck the account and current claims, and issue a new access token without extending the original refresh expiration or exceeding the absolute session deadline. A stolen bearer refresh token can be reused until expiration. Individual revocation, one-time rotation with replay detection and persistent sessions are deferred. Keep the public contract independent of refresh encoding and session storage. Future challenge methods may require transaction state.

Login and refresh endpoints validate their respective credentials without requiring an existing access token. Protected endpoints continue to use the standard authentication and authorization pipeline. This provider is not a complete OAuth or OIDC server.

Client token handling belongs behind the Vault Connection and authenticated request boundary. Protect both credentials, renew on demand, coordinate concurrent renewals, and never retain the user's password for renewal. Vault unlock and remote login have independent lifetimes; renewal cannot bypass Vault locking or destination restrictions. Expired or rejected refresh sessions require reauthentication.

## Alternatives considered

- **Combine request authentication and interactive login:** Rejected because it couples independent workflows and makes login an unnecessary dependency.
- **Require an external authority:** Retain as an option, not a requirement for standalone deployments.
- **Implement complete local identity management or OIDC:** Defer until justified by actual requirements.
- **Use only a fixed password endpoint:** Rejected because additional authentication factors would require changes to client workflows.
- **Implement stateful refresh rotation immediately:** Defer for the initial controlled deployment; use established authorities where these guarantees are required now.

## Consequences

The proposed `auth` nesting is a breaking configuration change. Update schemas, consumers, validation, tests, examples and canonical documentation together. Existing host integration and policy references should retain their semantics.

The optional Login Provider permits standalone deployments and future authentication mechanisms without coupling functional middleware to credential issuance. Local password validation, token issuance and challenge integrity are security-sensitive responsibilities.

Stateless refresh lacks individual session revocation and replay detection; issued access tokens normally remain valid until expiry. This is a scoped trade-off, not a security guarantee for public production deployments.

Membership administration, registration, account recovery, MFA, passkeys, federation and persistent sessions are not initial goals.

## Implementation and validation

1. Consolidate server configuration while preserving existing behavior.
2. Define the optional Login Provider and challenge protocol with HTTP exposure.
3. Implement the local password provider and shared validation capabilities where needed.
4. Implement token issuance, independent validation, bounded renewal and Vault integration.
5. Extend existing security, configuration and middleware tests. Add tests for login failure, rate limiting, challenge integrity, token purpose and expiry, claim changes during refresh, optional-provider deployments and Vault locking.

Review this proposal after implementation and validation. Do not treat it as evidence of implemented behavior.

## Related documentation

- [Server authentication and authorization](../30-subsystems/65-server-authentication.md)
- [Authentication](../30-subsystems/60-authentication.md)
- [Vault](../30-subsystems/100-vault.md)
- [ADR-0013: First-class Identities and Vault resource ownership](0013-first-class-identities-and-vault-ownership.md)
- [ADR-0014: Identity Providers](0014-identity-providers.md)
