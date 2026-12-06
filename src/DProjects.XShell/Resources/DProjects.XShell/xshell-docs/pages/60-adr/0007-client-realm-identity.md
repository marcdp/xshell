# ADR-0007: Client-side Realm Identity

## Status

Superseded by [ADR-0010](0010-vault-identities.md). The optional `x-identity` module and its Principal Service have been retired.
The following sections describe the historical implementation, not supported APIs.

## Context

Statically hosted XShell applications can use multiple HTTP destinations and credentials. Each destination can scope a credential to an origin
and path. A previous documentation draft described server-driven sign-in and cookie-backed sessions without a corresponding runtime module.

## Decision

Principal registers one local Identity per normalized realm and resolves the longest registered scope before restoring its Identity. An unavailable
Identity or pending removal reserves its realm and fails authentication there. Authentication against unrelated realms proceeds independently.

Each Identity provider applies common realm and transport checks and prepares a native Request with its own credential and header policy.
Callers explicitly pass that Request to Fetch. Request preparation rejects redirects. All built-in providers omit ambient credentials.

Principal discovers provider options and credentials schemas independently of the providers' credential lifecycles. Creation validates non-secret
options and caller-supplied credentials separately. The Preferences editor uses these schemas.

Built-in provider IDs name their HTTP mechanisms: `httpBasic`, `httpBearer`, and `httpSignature`. Protocol-specific modules use
`identity-{protocol}-{mechanism}.js`, while broader flows use `identity-{mechanism}.js`. References to owned Vault secrets use the provider ID in their namespace.

Principal uses application-scoped Preferences for definitions and native Web Locks to coordinate registry operations. Bearer can reference a shared
Vault secret or create an owned entry. Basic uses an owned Vault secret and sends UTF-8 credentials under RFC 7617. The public-key provider
owns its IndexedDB key pairs and uses non-extractable private CryptoKeys with
RFC 9421 HTTP Message Signatures, RFC 9530 Content-Digest and RFC 7638 thumbprints. Registry modifications read stored realm definitions, and
authentication restores only the selected Identity when needed. Principal persists initial claims. Providers may replace their read-only claims snapshots.

The optional module contributes Identities to Preferences. Management uses exact realms and compares a stored record ID and revision before
saving or confirming removal. The optional removal token preserves exact-realm removal for callers that omit it. Provider projections expose
editable options and public material without credential values. Updates stage replacement credentials,
commit the definition and cleanup journal, and retire old credentials afterward. The registry lock also coordinates legacy provider-ID migration.

Principal exposes Identity handles bound to the persisted realm, registration ID, revision and authentication type. It reads Preferences before
delegating authentication and again before returning the prepared Request, including across tabs. Provider restoration and credential preparation
run outside the registry lock. Any revision change, including claims edits and cleanup recovery, invalidates older handles. Consumers resolve the
current Identity again after a mutation.

## Consequences

Applications opt in through module dependency metadata. Existing resource providers control their own transport. Client claims carry
informational metadata, and the destination owns credential trust, replay protection, and authorization. Local invalidation blocks obsolete
Identity handles. Remote revocation, already prepared or transmitted Requests, and compromised same-origin JavaScript with direct storage access
remain outside that boundary. The browser profile owns local credential storage, with key loss possible when site data is removed.
V0 bounds body buffering and leaves sessions, credential backup and streaming signatures for separate designs.

## Related documentation

- [Identity](../30-subsystems/70-identity.md)
- [Authentication](../30-subsystems/60-authentication.md)
