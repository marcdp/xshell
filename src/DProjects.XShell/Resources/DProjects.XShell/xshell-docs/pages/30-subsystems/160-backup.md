# Backup & Restore

The `x-backup` module has been retired. Its planned replacement, `x-sync`, is not implemented. There is no remote synchronization, archive
format, import or export UI, or public restore operation.

The current runtime has no Vault or independent Identity archive import or export. Vault schema 4 and Connection format 5 are incompatible
with historical archives of encrypted Vault Identities. Independent Identity UUIDs are part of the encrypted Connection's authenticated data.
A future restore can preserve those UUIDs and the encrypted bytes. If an owner's UUID is absent, a structurally valid record remains
ineligible until its authenticated ownership is verified and the exact owner exists again. Layout inspection alone cannot authenticate ownership.

The internal Identity snapshot replacement foundation is described in
[ADR-0013](../60-adr/0013-first-class-identities-and-vault-ownership.md#profiles-storage-lifecycle-and-synchronization-readiness).
A future consumer must authorize the exact destination mount and Profile, validate complete data, and ensure the participating runtimes
support coordinated replacement. Identity metadata is locally cleartext but may contain personal or organizational information; a remote
design must provide confidentiality, integrity, authorization, and destination protection. This phase defines no transport or encryption format.

A future Vault replacement must preserve its supported encrypted bytes, immutable resource IDs, authenticated owner UUIDs and associated
data, and the required authentication wrappers. Do not decrypt Vault data just to move it. Identities and Vault may be replaced independently;
a combined workflow must coordinate both and report partial completion. IndexedDB does not provide atomicity across the two databases.
See [Vault storage](100-vault.md#vault-storage).
