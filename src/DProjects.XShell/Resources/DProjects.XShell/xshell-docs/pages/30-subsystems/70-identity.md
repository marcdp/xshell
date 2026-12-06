# Identity

Vault is the only supported mechanism for managing local authentication Identities. An Identity represents **who** authenticates; a Connection
owned by that Identity defines **where** and **how** it authenticates. An Identity can exist without Connections, or own several that use different
providers. It has an immutable Vault-generated UUID, a logical realm, an optional issuer, a subject, informational claims, and display metadata.
The Identity's logical realm is not the URL scope of any of its Connections. Claims and issuer values do not establish trust or grant permissions.

See [Vault Identities](100-vault.md#identities) and [Connections](100-vault.md#connections) for the API, ownership, and routing rules.
Use [Authenticated Fetch](60-authentication.md) to send requests without handling confidential provider credentials in the document.

## Identities in Preferences

Open **Preferences → Vault → Identities**. Open an Identity to manage its owned Connections. There is no separate Identities item in the
Preferences workspace.

## Legacy registrations

Registrations from the retired `x-identity` module are no longer operational. XShell does not migrate them or infer new Identity metadata or
Connection ownership. Recreate Identities and Connections in Vault using the original credentials or the remote service's enrollment process.
Legacy custom providers and references to separately stored Secrets are not carried forward. Use a supported Vault Connection provider and
configure its credentials on the Connection.

Retirement does not automatically delete old Preferences entries, pending cleanup journals, owned or independently managed Vault Secrets,
or legacy key databases. Compatible [backups](160-backup.md#vault-and-authentication-portability) can still preserve Preferences and Vault
records without reactivating the retired runtime. [Explicit profile removal](170-profiles.md#removing-a-profile) still deletes databases owned
by the selected inactive profile, including a historical Identity key database if present.

The old signature provider stored non-extractable native private keys. XShell does not export or transfer them. Previously enrolled credentials
may require generating a new key, re-enrolling, or revoking the old credential at the remote service. Local module removal does not revoke
credentials trusted by remote servers.

## Related documentation

- [Subsystems](index.md)
- [ADR-0010: Vault Identities and owned Connections](../60-adr/0010-vault-identities.md)
