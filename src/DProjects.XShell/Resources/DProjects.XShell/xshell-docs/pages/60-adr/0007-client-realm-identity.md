# ADR-0007: Client-side Realm Identity

## Status

Implemented in the optional `x-identity` module.

## Context

Statically hosted XShell applications can use multiple HTTP destinations and credentials. Each destination can scope a credential to an origin
and path. A previous documentation draft described server-driven sign-in and cookie-backed sessions without a corresponding runtime module.

## Decision

Principal registers one local Identity per normalized realm and resolves the longest matching scope. Each Identity provider enforces the realm
boundary and prepares a native Request. Callers explicitly pass that Request to Fetch. Authenticated requests omit ambient credentials and reject
redirects.

Principal uses application-scoped Preferences for definitions and native Web Locks to coordinate registry operations. The bearer provider
references shared Secrets entries. The public-key provider owns its IndexedDB key pairs and uses non-extractable private CryptoKeys with
RFC 9421 HTTP Message Signatures, RFC 9530 Content-Digest and RFC 7638 thumbprints. Authentication and modification await restoration.

## Consequences

Applications opt in through module dependency metadata. Existing resource providers control their own transport. Client claims carry
informational metadata, and the destination owns credential trust, replay protection, and authorization. The browser profile owns local
credential storage, with key loss possible when site data is removed. V0 bounds body buffering and leaves sessions, management UI,
credential backup and streaming signatures for separate designs.

## Related documentation

- [Identity](../30-subsystems/70-identity.md)
- [Authentication](../30-subsystems/60-authentication.md)
