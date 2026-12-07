# ADR-0009: Cooperative IndexedDB Maintenance

## Status

Implemented for core storage consumers and [Profile removal](../30-subsystems/170-profiles.md#removing-a-profile).
The restore flow below records the design used by the [retired backup module](../30-subsystems/160-backup.md).

## Context

Same-version IndexedDB record replacement does not raise `versionchange`. Reloading a single tab cannot invalidate a Vault session shared
across documents or kept alive by an extended-lifetime SharedWorker. An exclusive lock taken only by backup commands cannot protect ordinary
consumer transactions. A broadcast on its own cannot prove that listeners have stopped.

## Decision

Use the IndexedDB database name as the storage-partitioned lock name, retaining the existing Vault generation lock name. Stateless consumers
such as Preferences hold a shared Web Lock from before opening storage to transaction completion or confirmed abort. A stateful owner such
as Vault retains an exclusive lock for its whole generation. A database-specific BroadcastChannel requests that the owner stop; it closes
admission, cancels or drains admitted work, disposes runtime state and closes its database connection before releasing ownership. The lock
grant, not a count of messages or tabs, proves that all participating storage owners have stopped.

A restorer takes exclusive locks on only the selected destination databases in stable order, with bounded and abortable acquisition.
It holds these locks across destination checks and all restore commits or aborts. A separate preparatory export happens outside
this barrier. Cancellation after
acquisition does not release a barrier while writes can still commit. New consumers contend at the same admission point. In browsers without
the necessary coordination capabilities, the backup module refuses any write. Restore does not gain access to arbitrary databases.

## Consequences

There is no general maintenance Service or portable maintenance state. Browser locks provide cooperation, not origin-wide exclusivity:
older Preferences builds and unrelated programs can bypass the protocol. Older Vault generations already own the same lock, but cannot
acknowledge shutdown and therefore block restore while alive. Reconnecting Vault clients must authenticate against the newly loaded
generation. A reload is for refreshing other application views and cached projections, not for disposing the Vault worker.

See [Vault](../30-subsystems/100-vault.md).
