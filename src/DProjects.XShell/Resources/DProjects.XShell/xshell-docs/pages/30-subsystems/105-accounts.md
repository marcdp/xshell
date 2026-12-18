# Accounts worker and Provider workflows

Add `"x-accounts": "module:x-accounts:latest"` to the application's module dependencies to register the `accounts` singleton. Resolve it through
XShell Services. The service keeps one browser-local Accounts database per application mount and Profile. Its SharedWorker holds the normal
writer lease and the authenticated Vault key.

```javascript
const accounts = services.resolve("accounts");
const account = await accounts.getByName("work") ?? await accounts.create({name: "work", label: "Work"});
const info = await account.getInfo();
```

`list()`, `has()`, `get()`, `getByName()`, and `getInfo()` read Account metadata through IndexedDB. They work before the Vault is initialized and
while it is locked. Service resolution and `services.initialize("accounts")` start no SharedWorker and create no database. XShell owns the
instance's `init()` and `dispose()` lifecycle hooks. Disposal also retires its handles and the document cannot resume them after BFCache restoration.

An Account handle binds `secrets`, `keys`, `certificates`, and `connections` to its UUID. Ordinary handles can read resources, sign or verify,
and fetch or test Connections within the Account. Resource changes go through the owning Account Provider. `listConnectionProviders()` describes
the available Connection authentication schemes. The Cookbook **Accounts** page demonstrates manual creation and readonly metadata.

## Auth Fetch Service

Selecting `x-accounts` registers the `authFetch` singleton. Its `auth-fetch` contract ships with XShell. Use `init.connection` to select how each
request runs.

| `init.connection` | Behavior |
| --- | --- |
| Omitted, `undefined`, `null`, or `""` | Use native Fetch with the supplied Request options. |
| `"work"` | Select the most specific Connection whose realm matches the URL within Account `work`. |
| `"work:api"` | Use Connection `api` in Account `work` if its realm matches the URL. |

```javascript
const authFetch = services.resolve("authFetch");
const response = await authFetch.fetch("https://api.example.com/data", {connection: "work:api"});
```

Each name is a lowercase ASCII slug with letters or digits separated by single hyphens. Empty segments, multiple colons, and other malformed
references reject. For a reference, the Service resolves the Account by name for each request and delegates to `account.connections.fetch()`.
The authenticated path follows Accounts Connection Fetch for supported Request options, Vault interaction, realm checks, and cancellation.
A missing Account rejects with `account-not-found`. An equally specific match rejects with `connection-ambiguous`. The Service returns a native
`Response` and propagates authentication and routing errors without retrying as ordinary Fetch.

## Accounts Preferences

Selecting `x-accounts` adds one **Accounts** entry to Preferences, with Account management at the top and Accounts Vault management below.
The legacy **Identities** and **Vault** entries continue to use their own services and storage.

**Accounts** lists published metadata even while Accounts Vault is locked. Use **Add Account** to select a manual or configured Provider. The name and UUID
are fixed at creation. Labels can be edited and shared by multiple Accounts. The detail page shows the Provider, dates, description, issuer,
subject, and ordered claims. Accounts from configured Providers remain available for read-only inspection, including Accounts whose Provider
registration has been removed. Choose **Manage Account** to start the configured Provider’s workflow.

After you unlock Accounts Vault, the detail page lists the selected Account's Connections, Secrets, Keys, and Certificates. Manual Accounts
can create, edit, and remove their resources through the manual Provider. Connections have Account-local names. The Connection editor shows
the Provider and realm, accepts complete credential replacements, and can test a saved Connection or a draft. Saved credentials stay in
the Vault. Secret values appear only in the Secret editor. The Key editor displays public-key information. Certificates retain their original
filename and import metadata. The Account removal dialog offers restricted removal or explicit cascade deletion of owned resources.
When another tab changes, removes, or replaces the selected record, the editor asks you to close it and reopen the current record to edit again.
The Secret editor clears the decrypted value, and the Connection editor discards any credential draft.

The embedded **Accounts Vault** Page loads independently of the Account inventory and has its own controller, state, and lifecycle.
It initializes, unlocks, and locks the Vault, manages the session duration, and shows the expiration of the active session.
The master password remains available when the unlock dialog cannot load registered Passkeys. Use Accounts Vault to enroll, edit, or remove
passkeys and change the master password. Choosing **Reset vault** clears confidential resources and
authentication registrations while preserving published Account metadata. Vault reset requires explicit confirmation.

## Service configuration

Configure `xshell.services.accounts.options` on the application or in a module contribution. The optional `providers` object maps IDs to a
`label`, an ESM `implementation` and optional `description`, `icon`, document-side `page`, and Provider `options`. The built-in Provider ID `manual` is reserved.
Implementation paths resolve through the selected module generation using the same conventions as other configured services.

```json
{
  "providers": {
    "office": {
      "label": "Office",
      "implementation": "esm:office:/providers/account.js",
      "page": "page:office:/pages/account.js",
      "options": {}
    }
  },
  "vault": {
    "pageUnlock": "page:office:/pages/accounts-unlock.js",
    "pageManager": null
  }
}
```

`accounts.vault.options` exposes the two effective Page references as a readonly snapshot. Both default to `null`. `pageUnlock` identifies the
optional authentication dialog for protected operations. `pageManager` is an optional manager Page reference for application code.
The `x-accounts` module sets these options to `page:x-accounts:/pages/preferences/accounts-vault-unlock.js` and
`page:x-accounts:/pages/preferences/accounts.js`, respectively.

`accounts.listProviders()` returns detached registration details. `accounts.create()` uses the manual Provider. To edit a manual Account, call
`accounts.manage(id, {edit:{method:"update", args:[{label:"New label"}]}})`. To perform a resource mutation through that workflow, supply the
`collection`, such as `"secrets"`, alongside its method and arguments. Use `createWithProvider(providerId, input, {signal})` for a configured
Provider. The signal is optional.

Accounts Preferences offers manual creation and the configured Providers. When a registration declares a Page, Preferences opens that Page
as a dialog with the `provider` parameter and document context `{providerId, signal}`. For an existing Account it also includes `accountId`.
The Page initiates the Provider operation. Providers without a Page are invoked directly from Preferences with no input. Provider-owned
Accounts can be inspected and removed in Preferences. Management uses the owning Provider.

The [Login Account Provider](60-authentication.md#login-account-provider) uses this flow for sign-in and reauthentication. It provisions the
`login-bearer` Connection for authenticated requests through `authFetch`.
The [OpenID Connect Account Provider](../40-extensions/x-oidc.md) opens a popup in the document and verifies the signed ID token in the worker.
It can provision Secrets and Connections at enrollment. Reauthentication updates the existing Account's display metadata.

## Trust boundary

Accounts trusts the application code and configured Provider modules served by the same origin. Browser origin isolation controls access to the
SharedWorker, Web Locks, and IndexedDB. JavaScript already executing on that origin can access its browser storage and run its own code. The worker
protocol protects workflow authority within that trust boundary.

The worker loads configured Account Providers from same-origin generation-qualified module URLs resolved from the application's effective
configuration. Each Provider is a worker-compatible ES module with a default-exported class, a static `optionsSchema`, and `create` and
`manage` methods. The constructor receives a worker service resolver and validated options. The resolver exposes the JSON Validator
and the Accounts Connection realm normalizer as `jsonValidator` and `normalizeRealm`. The readonly `deployment` dependency exposes the application
mount URL as `baseUrl` and the worker's generation mode as `development`. The Accounts worker, framework, and Account Provider assets must all use
Development generations or all use packaged generations. Provider Page references stay in the document.
`create({input, providerId, signal})` may return `{metadata, provision}`. A provisioning callback receives the pending Account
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

## Vault and events

Use `accounts.vault.ready()` to learn the Vault status. Call `initialize({password})` once with a user-supplied password. Subsequent sessions use
`unlock({password})` or `unlockWithPasskey({id})`. An unlocked Vault can enroll a Passkey with `vault.passkeys.add({id, password})`. The passkey
collection also supports listing, editing the registration metadata, and removal. `lock()` revokes the Vault session and cancels protected work.
Storage, Vault worker, and authenticated session signals describe separate lifetimes.

When the last admitted connection closes, the Accounts worker starts a five-second reconnect window. A reload within that window can resume the
unlocked session if the browser retains the same SharedWorker and the Profile and storage generation are still current. The session keeps its
original expiration, and the key stays in worker memory. When the window expires, the worker revokes the session and lets native transactions
settle before releasing the writer lease. A retired or terminated worker requires authentication again.
Explicit locking, Profile invalidation, storage maintenance, and uncaught worker errors still revoke access immediately.

`accounts.vault.reset({confirm:true})` clears the Vault and resources, preserving published Account metadata.

Subscribe through the XShell Bus. `accounts:changed` reports committed Account changes. `accounts:resources-changed` includes `accountId` for
Account-owned resources. Passkey events belong to the Vault and omit it. Use `accounts:vault-status-changed` and `accounts:vault-settings-changed`
to refresh Vault state. `accounts:generation-invalidated` and `accounts:vault-generation-invalidated` retire the respective snapshots.
`accounts:reset-changed` reports Vault reset progress and follows native completion. Event payloads contain descriptive metadata and confer no authority.

## Profile admission and Connection outcomes

The worker and document check the Profile incarnation at admission. Shared Profile locks cover native Accounts opens and transactions through
commit or rollback. The worker also takes short shared admission when dispatching authenticated requests. Provider callbacks, cryptography,
authentication prompts, remote responses, and response bodies use generation and session cancellation across their asynchronous waits.

Profile removal takes exclusive Profile admission, marks the Profile deleting, and drains the Accounts database generation before deleting its
storage. The deleting state retires workflows and streams. A reused Profile ID has a new incarnation. Tabs with normal document-level Profile
admission and active native transactions remain subject to the existing Profile removal rules.

When a submitted Connection Fetch loses its reply, the caller receives `connection-outcome-indeterminate`. The server may already have processed
the request. Each request is submitted once. Worker-reported errors and errors on a delivered response body retain their original semantics.

## Legacy coexistence

Legacy `identities`, `vault`, and `authenticatedFetch` continue to resolve independently and use their existing storage. Selecting
`x-accounts` creates a separate store when the first Accounts write needs it. Existing data remains in its original subsystem.
