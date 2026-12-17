# Accounts worker and Provider workflows

The internal `x-accounts` client keeps one Accounts database per application mount and Profile. Its SharedWorker holds the normal writer
lease and the authenticated Vault key. This milestone leaves public Service registration and consumer cutover for later.

## Trust boundary

Accounts trusts the application code and configured Provider modules served by the same origin. Browser origin isolation controls access to the
SharedWorker, Web Locks, and IndexedDB. JavaScript already executing on that origin can access its browser storage and run its own code. The worker
protocol protects workflow authority within that trust boundary.

The worker loads configured Account Providers from same-origin generation-qualified module URLs resolved from the application's effective
configuration. Each Provider is a worker-compatible ES module with a default-exported class, a static `optionsSchema`, and `create` and
`manage` methods. The constructor receives a worker service resolver and validated options. The worker currently supplies the JSON Validator
through that resolver. `create({input, providerId, signal})` may return `{metadata, provision}`. A provisioning callback receives the pending Account
handle and `{signal}`. `manage(account, {input, providerId, signal})` receives the handle for the Provider recorded on the Account.

The worker creates privileged handles inside these callbacks. Each handle is scoped to the originating port and workflow, Account UUID, Provider,
worker generation, and Vault epoch. Cancellation, workflow settlement, and context invalidation retire the handle. Resource writes verify the
Account and workflow within the transaction that changes the resource. An initially locked workflow can request the configured authentication
Page through its originating document. Once bound to an authenticated session, the workflow expires with that session. The manual Provider
accepts explicit metadata at creation and supports programmatic edits through the same worker workflow.

## Provisioning and deletion

Provisioning reserves an Account UUID and name before the callback runs. The reservation stays hidden from ordinary lookups and routing.
Publication waits for the callback and every admitted operation to succeed. The worker then publishes the Account and forwards change notifications.
On failure, the worker removes the reservation and its resources in one transaction when Vault admission permits. Later admission recovers
retired reservations. The writer lease and the worker's active workflows protect live reservations during recovery.

Account deletion checks the current Account and its resource indexes in one transaction. When requested, cascade deletion removes the owned
Secrets, Keys, Certificates, and Connections in that transaction. Vault-only reset clears the resources and pending reservations while preserving
published Account metadata.

## Profile admission and Connection outcomes

The worker and document check the Profile incarnation at admission. Shared Profile locks cover native Accounts opens and transactions through
commit or rollback. The worker also takes short shared admission when dispatching authenticated requests. Provider callbacks, cryptography,
authentication prompts, remote responses, and response bodies use generation and session cancellation across their asynchronous waits.

Profile removal takes exclusive Profile admission, marks the Profile deleting, and drains the Accounts database generation before deleting its
storage. The deleting state retires workflows and streams. A reused Profile ID has a new incarnation. Tabs with normal document-level Profile
admission and active native transactions remain subject to the existing Profile removal rules.

When a submitted Connection Fetch loses its reply, the caller receives `connection-outcome-indeterminate`. The server may already have processed
the request. Each request is submitted once. Worker-reported errors and errors on a delivered response body retain their original semantics.
