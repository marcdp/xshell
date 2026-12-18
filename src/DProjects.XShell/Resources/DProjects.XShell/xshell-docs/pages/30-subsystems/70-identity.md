# Identity

XShell retired its browser Identities Service and Preferences Pages. [Accounts](105-accounts.md) owns browser Account metadata and scoped resources.

## Legacy registrations

Replace authored browser Identity Provider registrations with supported [Account Providers](105-accounts.md#service-configuration). The built-in manual Account Provider is available when the application selects `x-accounts`.

## Identities in Preferences

Create and manage local Accounts in [Preferences → Accounts](105-accounts.md#accounts-preferences).

## Scoped Vault resources

The retired Identity handles scoped Secrets, Keys, Certificates, and Connections to a browser Identity UUID. Current [Account handles](105-accounts.md) scope those resources to Account UUIDs.

## Storage and privacy

The former Identity registry stored metadata separately from the browser Vault, using `xshell-identities` in the Default Profile at the root mount. Current Accounts opens its own store. XShell does not migrate retired records. See [Profiles](170-profiles.md#removing-a-profile) for cleanup.
