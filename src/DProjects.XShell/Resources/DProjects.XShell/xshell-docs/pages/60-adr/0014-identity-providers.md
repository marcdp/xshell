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

Schema 3 migrates v2 records to `manual` and preserves their UUIDs, metadata, revisions, and Vault associations. Worker protocol 31 requires an Identity UUID for every operational resource and carries the
management scope and pending-owner state. Both remain compatible with the original Identity Provider implementation's stored data and wire format.

## Consequences

Local inspection, removal, and valid resource consumption remain available when a provider is missing. A replacement implementation keeps
ownership under its existing registration identifier. Local metadata and claims remain informational and unencrypted.

Interactive sign-in, authentication factors, protocol state, token handling, and remote sessions belong to external authorities and standard
clients. The optional [OpenID Connect module](../40-extensions/x-oidc.md) uses those clients and maps selected validated claims into a local
draft. Its implementation can serve multiple independently configured authorities. The core `x` module supplies the Manual provider.

See [Identity](../30-subsystems/70-identity.md) for the contract, configuration, and lifecycle.
