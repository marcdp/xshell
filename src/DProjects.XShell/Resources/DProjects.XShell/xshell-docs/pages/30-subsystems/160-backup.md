# Backup & Restore

The `x-backup` module has been retired. Its planned replacement is `x-sync`.

The current runtime has no Vault or independent Identity archive import or export. Vault schema 4 and Connection format 5 are incompatible
with historical archives of encrypted Vault Identities. Independent Identity UUIDs are part of the encrypted Connection's authenticated data.
A future restore can preserve those UUIDs and the encrypted bytes. If an owner's UUID is absent, a structurally valid record remains
ineligible until its authenticated ownership is verified and the exact owner exists again. Layout inspection alone cannot authenticate ownership.

See [Vault storage](100-vault.md#vault-storage) and [ADR-0013](../60-adr/0013-first-class-identities-and-vault-ownership.md#profiles-and-backup).
