# ADR-0014: Identity Providers

## Status

Accepted and implemented.

## Decision

Every Identity records an immutable local provider identifier. Ordinary modules configure providers through Identities service options.
A provider implements `create({input, signal, providerId})` and `manage(identity, {input, signal, providerId})`. Creation returns a local metadata
draft and may include a callback for associated Vault writes. Providers choose their own interaction. The Manual provider uses the stacked
Identity and Vault editors. The Login Identity Provider uses a native Navigation dialog and receives credentials through a private callback.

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

Interactive sign-in, authentication factors, protocol state, token handling, and remote sessions belong to each provider and its authentication
protocol. The original OpenID Connect module used an independent client and mapped selected validated claims into a local draft. Its
implementation could serve multiple independently configured authorities. The core `x` module supplies the Manual provider.

The current [OpenID Connect module](../40-extensions/x-oidc.md) uses the Accounts Provider workflow.

See [Identity](../30-subsystems/70-identity.md) for the contract, configuration, and lifecycle.
