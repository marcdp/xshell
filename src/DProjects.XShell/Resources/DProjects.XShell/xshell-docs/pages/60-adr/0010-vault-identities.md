# ADR-0010: Vault Identities and owned Connections

## Status

Implemented in the core Vault.

## Context

One account can authenticate to several destinations through different mechanisms. Several accounts can also authenticate to the same destination.
The [optional Principal module](0007-client-realm-identity.md) registers one provider-backed Identity per normalized realm and returns a prepared
Request to the caller. Vault already executes authenticated Fetch and manages its authentication lifecycle in a SharedWorker.

## Decision

An Identity represents who is authenticating. A Connection represents where and how that Identity authenticates. An immutable UUID identifies
each Vault Identity. Its realm, issuer, and subject describe a logical identity. Labels, descriptions, and informational claims are editable.

Each Connection belongs to one Identity and scopes a complete provider configuration to a normalized HTTP or HTTPS realm. Names and realms are
unique within that Identity. The destination and optional Identity UUID determine eligible Connections for each request. The most specific
realm wins if it has exactly one match. A tie rejects before credential decryption or upload handoff.

The Vault SharedWorker verifies the fresh Identity and Connection inventory at request admission and immediately before dispatch. Connection
ciphertexts authenticate the owner UUID, provider, and realm. The IndexedDB stores remain separate. Coordinated transactions revalidate the
owner for writes and delete an Identity and its Connections together. All Identities share the Vault DEK and session.

## Consequences

The previous Vault storage and backup layouts remain preserved and require a separate migration. A supported backup can restore the new layout
with the original Vault master password.

Principal remains available through `x-identity`. Its Preferences screens and the demo's module dependency still use that model. Retirement
requires migrating stored realm registrations with user-supplied identity definitions, deciding how to transfer owned and shared Vault secret
references and the signature provider's non-extractable keys, and moving any application consumers of Principal's prepared Request and
provider or Identity contracts to supported replacements. The Vault Connection signature provider uses imported key material, so existing
non-extractable browser keys need a signing or re-enrollment strategy. Removing the old module also requires a plan for its cleanup journal,
registered credentials, optional Preferences contributions, and compatibility tests.

## Related documentation

- [Vault](../30-subsystems/100-vault.md)
- [Backup](../30-subsystems/160-backup.md)
