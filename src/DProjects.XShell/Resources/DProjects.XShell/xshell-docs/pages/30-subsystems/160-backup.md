# Backup & Restore

The `x-backup` module has been retired. Its planned replacement, `x-sync`, is not implemented. There is no remote synchronization, archive
format, import or export UI, or public restore operation.

Historical encrypted archives belonged to the retired browser Identities and Vault services. The current [Accounts](105-accounts.md) storage
contract does not import these archives and does not expose a backup or restore API. See [ADR-0013](../60-adr/0013-first-class-identities-and-vault-ownership.md)
for the earlier architecture.
