# ADR-0009: Cooperative IndexedDB Maintenance

## Status

Implemented for core storage consumers, [Profile removal](../30-subsystems/170-profiles.md#removing-a-profile),
[Vault reset](../30-subsystems/100-vault.md#resetting-the-vault), and internal Identity snapshot replacement.
The [backup module](../30-subsystems/160-backup.md) is retired; there is no public replacement workflow.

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

### Identity generation and maintenance order

The Identities Service holds a shared `xshell:identity-generation:<identity database name>` lock for its generation. Short transactions
separately take shared admission on the physical Identity database name. The lifetime lock proves that even an idle handle without an
IndexedDB connection cannot access replacement data. It grants no ownership or Vault session rights and is not held on behalf of an
authentication prompt. Generation admission is installed before metadata reads and handles are issued, independently of Vault.

Identity replacement takes these locks in order, deriving all names from the originally admitted application mount and Profile:

1. Shared non-default Profile admission, `xshell:profile-lifecycle:<encoded normalized mount>:<profile id>`; skip for Default.
2. Exclusive non-queueing maintenance intent, `xshell:vault-reset:<vault database name>`, shared with Vault reset.
3. Exclusive physical Vault database name, for worker shutdown and restart exclusion.
4. Exclusive `xshell:identity-generation:<identity database name>`, for draining obsolete document generations.
5. Exclusive `xshell:identity-lifecycle:<identity database name>`, for short owner lifecycle operations.
6. Exclusive physical Identity database name, through the authorized replacement transaction.

Vault reset stops at the Vault barrier. Profile removal starts with exclusive Profile admission, marks the Profile deleting, and discovers
owned databases from the catalog. The shared storage coordinator derives the Vault and Identity barriers from the admitted Profile even
when their databases are absent. It takes those barriers in the same order, then locks the remaining discovered databases in stable name order. Acquiring
Vault first allows worker shutdown to cancel and drain ownership, usage, and protected network work without a circular wait. Document
invalidation aborts protected callers without waiting for interactive UI. Existing non-default Profile lifetime admission is unchanged.

Maintenance broadcasts `prepare` on `xshell:storage-maintenance:<lock name>`; owners act only after Web Locks reports the exclusive
request queued. Grant of the exclusive lock, not the notification, establishes that participating owners released admission. A document
marks its generation permanently invalid, cancels queued work, drains admitted storage, and then releases the lock. A document entering
the back-forward cache invalidates on `pagehide`. If a suspended member cannot cooperate, the bounded preparation fails without writing.
Some participants may already be invalidated when an attempt fails; they must reload.

Validate replacement inventory before preparation; recheck the admitted destination before submission. No destructive operation queues
behind another intent. Preparation is bounded to five seconds once the barriers are requested. After submission, retain barriers until
native completion or confirmed abort; a settled commit is not undone by a late cancellation. An open request canceled or blocked before
an upgrade cannot initialize storage in a late callback. A blocked native deletion cannot be canceled; its owner retains the locks while
it remains alive. Do not retry an uncertain operation automatically.

The Identity registry bypasses its usual shared database admission only with an internal permit for the same database, issued while the
coordinator holds the exclusive barriers. An in-flight worker usage write keeps its admission until the native transaction settles.

## Consequences

There is no general maintenance Service, persistent generation database, or portable maintenance state. Browser locks provide cooperation,
not origin-wide exclusivity. Historical document builds without Identity generation admission are not detectable through the lock; close
or reload every such affected document before using internal replacement. Unrelated or hostile same-origin code can bypass the protocol.
A historical Vault worker that holds the physical lock but cannot cooperate blocks preparation while alive. Reconnecting Vault clients
must authenticate against the new worker; a document reload by itself is not a worker shutdown. No schema or worker protocol bump is
needed for this coordination.

See [Vault](../30-subsystems/100-vault.md).
