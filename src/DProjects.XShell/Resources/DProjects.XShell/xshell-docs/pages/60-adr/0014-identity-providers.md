# ADR-0014: Identity Providers

## Status

Accepted and implemented.

## Decision

Every Identity records an immutable provider identifier. Ordinary modules contribute providers through Identities service options. A provider
implements a creation workflow and a management workflow, with optional cleanup after local removal. The built-in Manual provider uses
the stacked Identity and Vault Preferences editors. Each editor loads by UUID and submits its changes to the provider when the user saves.
Connection authentication mechanisms remain independently selectable.

The Identities service validates creation plans and issues short-lived handles that bind management authority to an Identity UUID and its
authoritative provider. The Vault proxy and worker require that scope for associated resource mutations. The worker preserves authenticated
ownership, Vault session admission, and exact-record preconditions. Ordinary handles retain consumption. The application ownership rules
assume trusted installed modules and cooperative same-origin code.

Metadata-only creation commits directly. Creation with resources reserves a pending UUID and name, provisions through that scope, and publishes
the Identity after the Vault operations complete. Pending records remain unavailable to ordinary consumers. An authenticated cascade cleans up
failure or abandonment. The application retries interrupted cleanup when the Vault worker next admits an unlocked session or document.

Identity schema 3 adds the stable provider identifier to v2 records using `manual` and preserves their UUIDs, names, timestamps, revisions, and
Vault associations. Exclusive Identity lifecycle admission drains older ownership operations before migration. Worker protocol 30 introduces
provider management scope while retaining the existing Vault storage and encryption formats.

## Consequences

Provider-controlled edits now use the management workflow. Local removal and valid resource consumption remain available when a provider
is missing. A module replacing its implementation keeps the ownership of its existing registration identifier.

See [Identity](../30-subsystems/70-identity.md) for the contract, configuration, and lifecycle.
