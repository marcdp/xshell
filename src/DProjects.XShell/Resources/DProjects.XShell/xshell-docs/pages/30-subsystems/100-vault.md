# Vault

XShell retired the global browser Vault Service and its Preferences Pages. The optional [Accounts subsystem](105-accounts.md) provides Accounts Vault. For encrypted files, see [XVault](../40-extensions/xvault.md).

## Vault Pages

Use [Preferences → Accounts → Vault](105-accounts.md#accounts-preferences) for master password, passkeys, session duration, lock, and reset.

## Connections

The retired Vault selected Connections across its Identity registry. [Auth Fetch](60-authentication.md#sending-a-request) selects Connections within an explicit Account.

## Providers and realms

Current [authentication protocols](60-authentication.md#authentication-protocols) describe destination checks and supported Connection providers.

## HTTP Message Signature

See the current [HTTP Message Signature profile](60-authentication.md#http-message-signature).

## HTTP Digest

See current [HTTP Digest support](60-authentication.md#http-digest).

## Vault storage

The retired Vault used a separate `xshell-vault` database at the root mount in Default. Accounts Vault uses the Accounts database. [Profile removal](170-profiles.md#removing-a-profile) can clean up exactly owned historical databases.

## Resetting the Vault

The retired reset deleted its Vault database and preserved the independent Identities registry. [Accounts Vault reset](105-accounts.md#vault-and-events) clears protected resources and authentication registrations while preserving published Account metadata.

## Browser-local boundary

Encryption protects stored confidential records. The browser's same-origin trust boundary still applies. See [Accounts trust boundary](105-accounts.md#trust-boundary).

## Release validation

Current release checks cover Accounts, the Accounts Vault worker, scoped Connections, and native server authentication. The retired Vault had its own validation suites and routing benchmark.
