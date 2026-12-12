# ADR-0015: Server Auth subsystem

## Status

Configuration consolidation and class-based authentication registration implemented. The Login Provider, challenge protocol and token lifecycle remain proposed.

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

The example includes the proposed `loginProvider` field. Phase one accepts `auth.authentication` and `auth.authorization` and preserves the
existing authentication defaults and authorization policy semantics.

- **Authentication** validates incoming HTTP credentials using native ASP.NET Core schemes where applicable and establishes a standard `ClaimsPrincipal`.
- **Authorization** evaluates named access policies against authenticated claims, roles and other requirements.
- **Login Provider** is an optional service, represented by the proposed `ILoginProvider`, that orchestrates interactive authentication and issues and refreshes tokens. HTTP middleware exposes the service without owning its workflows.

Request authentication and interactive login remain independent. API-key and external JWT deployments need no local Login Provider. A local issuer and JWT Bearer handler share explicit trust settings but do not depend directly on each other. Share smaller capabilities where needed, such as password validation between a future HTTP Basic handler and interactive password login. Avoid a universal credential or membership interface.

Functional middleware continues to consume `HttpContext.User` and existing authorization boundaries. Browser-local Identity metadata and Vault unlock do not establish server trust.

Each declared authentication scheme names a `handler` class and its `options`. XShell resolves `IAuthenticationRegistrar` implementations at
startup using the same class resolution as middleware. Each registrar binds and validates its options and registers a native ASP.NET Core
handler under the configured scheme name. Authorization policies continue to refer to scheme names.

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

The `auth` nesting is a breaking configuration change. The schema and host reject the former top-level sections. Existing host integration and
middleware policy references retain their semantics.

The optional Login Provider permits standalone deployments and future authentication mechanisms without coupling functional middleware to credential issuance. Local password validation, token issuance and challenge integrity are security-sensitive responsibilities.

Stateless refresh lacks individual session revocation and replay detection; issued access tokens normally remain valid until expiry. This is a scoped trade-off, not a security guarantee for public production deployments.

Membership administration, registration, account recovery, MFA, passkeys, federation and persistent sessions are not initial goals.

## Implementation and validation

1. Implemented the server configuration consolidation while preserving existing behavior.
2. Define the optional Login Provider and challenge protocol with HTTP exposure.
3. Implement the local password provider and shared validation capabilities where needed.
4. Implement token issuance, independent validation, bounded renewal and Vault integration.
5. Extend existing security, configuration and middleware tests. Add tests for login failure, rate limiting, challenge integrity, token purpose and expiry, claim changes during refresh, optional-provider deployments and Vault locking.

Review the remaining proposal as later phases are implemented and validated.

## Related documentation

- [Server authentication and authorization](../30-subsystems/65-server-authentication.md)
- [Authentication](../30-subsystems/60-authentication.md)
- [Vault](../30-subsystems/100-vault.md)
- [ADR-0013: First-class Identities and Vault resource ownership](0013-first-class-identities-and-vault-ownership.md)
- [ADR-0014: Identity Providers](0014-identity-providers.md)
