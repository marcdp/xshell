# ADR-0010: Vault Identities and owned Connections

## Status

Historical. [ADR-0013](0013-first-class-identities-and-vault-ownership.md) supersedes this record's Vault Identity storage, ownership, and API.
This decision originally superseded [ADR-0007](0007-client-realm-identity.md).

## Context

One account can authenticate to several destinations through different mechanisms. Several accounts can also authenticate to the same destination.
The former [optional Principal module](0007-client-realm-identity.md) registered one provider-backed Identity per normalized realm and returned
a prepared Request to the caller. Vault already executed authenticated Fetch and managed its authentication lifecycle in a SharedWorker.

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

The previous Vault storage and backup layouts remain preserved and require a separate migration. The retired backup module could restore the
new layout with the original Vault master password.

The optional `x-identity` module, Principal Service, and standalone Identities Preferences contribution are retired. Vault Identities and owned
Connections are the single supported local Identity model. Authenticated execution stays in the worker; there is no prepared Request API or
automatic anonymous fallback.

There is intentionally no automatic migration or cleanup of legacy registrations, Secrets, journals, or key databases. Users recreate their
Identities and Connections in Vault and re-enroll or revoke old remote signing credentials as appropriate. Non-extractable private keys cannot
be transferred. Explicit profile removal retains the historical database in its exact storage inventory.
See [Legacy registrations](../30-subsystems/70-identity.md#legacy-registrations).

## Related documentation

- [Vault](../30-subsystems/100-vault.md)
