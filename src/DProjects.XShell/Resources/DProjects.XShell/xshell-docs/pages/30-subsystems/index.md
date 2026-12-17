# Subsystems

Implemented V0 runtime capabilities:

- [Areas](10-areas.md) — Explicit menu selection, routes, and navigation homes.
- [Bus](20-bus.md) — Asynchronous application messages.
- [Dialogs](30-dialogs.md) — Helpers and results from dialog Pages.
- [i18n](40-i18n.md) — Language configuration, translations, and date/time formatting.
- [Temp](50-temp.md) — Upload/download identifiers and server cleanup.
- [Authentication](60-authentication.md) — Explicit Fetch request preparation with HTTP Basic, HTTP Bearer, or HTTP Message Signatures.
- [Server authentication and authorization](65-server-authentication.md) — HTTP credentials and policies for hosted resources.
- [Identity](70-identity.md) — Independent principal metadata and the current Vault authentication model.
- [Tasks](80-tasks.md) — Asynchronous execution, reporting, cancellation, ownership, and global visibility.
- [Commands](90-commands.md) — Command resolution, argument validation, and Task-backed execution.
- [Queries](95-queries.md) — Read-only operations with validated arguments and results.
- [Vault](100-vault.md) — Browser-local storage for Secrets and Keys with password and Passkey authentication.
- [Accounts worker and Provider workflows](105-accounts.md) — Internal Account-owned storage and authorization.
- [Preferences](110-preferences.md) — Browser-local structured-clone settings persisted with IndexedDB.
- [Stores](120-stores.md) — Provider-independent, schema-described JSON document collections.
- [Filesystems](130-filesystems.md) — Filesystem actions, file editor selection, and declarative editor contributions.
- [Search](140-search.md) — Lazy federated provider discovery, ranking, cancellation, and failure isolation.
- [Logging](150-logging.md) — Synchronous logging with a declaratively selected provider.
- [Backup & Restore](160-backup.md) — Retirement notice for `x-backup`.
- [Profiles](170-profiles.md) — Independent browser-local environments, selected at startup.

See [Services](../10-architecture/100-services.md) for runtime registrations and configured service contracts.
