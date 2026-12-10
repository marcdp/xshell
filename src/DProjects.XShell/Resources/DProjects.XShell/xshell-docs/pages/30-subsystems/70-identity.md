# Identity

The core `identities` Service is the sole registry for local principals and their informational metadata. Inject it into a controller or another Service through
ordinary [dependency injection](../10-architecture/100-services.md). Each instance binds to the Profile admitted at startup. Consumers can select
an Identity UUID for their own application context while Vault is locked, uninitialized, or unavailable for confidential operations.

Every Identity belongs to one XShell Identity Provider. That provider supplies local creation and management workflows. The Identities Service owns
the registry, validation, and deletion. An Identity carries informational metadata and claims. [Vault](100-vault.md) protects confidential
resources and performs cryptographic operations. A Connection configures authenticated HTTP communication, and its Connection Provider
authenticates individual requests independently of the Identity Provider.

An external OpenID Connect (OIDC) provider authenticates users and identifies their remote accounts. A future XShell provider can integrate
that account into a local Identity. External authorities and standard OIDC clients own sign-in, authentication factors, protocol state,
sessions, token handling, and remote sign-out. The built-in Manual provider manages Identities entirely within XShell.

## Provider registration

Ordinary module manifests can contribute registrations under `xshell.services.identities.options.providers`. Each identifier is a lowercase
XShell slug. Composition rejects two contributions that register the same identifier. Different identifiers can reuse one implementation with
independent options and ownership. The core `x` module registers `manual`.

```jsonc
{
    "xshell": {
        "services": {
            "identities": {
                "options": {
                    "providers": {
                        "manual": {
                            "label": "Manual",
                            "description": "Create an Identity and manage its details and Vault resources.",
                            "icon": "x-profile",
                            "implementation": "/providers/identity-manual.js"
                        }
                    }
                }
            }
        }
    }
}
```

`label` and `implementation` are required. `description`, `icon`, and the implementation-specific `options` object are optional.
The loader resolves the implementation as an ESM resource. Module-relative URLs belong to the module that contributes the registration.
The Service validates each registration's options against the implementation's static `optionsSchema` before construction. Discovery returns
detached metadata for available registrations. Selecting a missing or invalid implementation fails without writing an Identity. Treat
registrations and options as public configuration, and keep confidential values in Vault.

### Provider implementation

A provider module default-exports a constructible implementation with a static JSON Schema object named `optionsSchema`.
The constructor receives the owning Services container and a private copy of that registration's options.

| Member | Behavior |
| --- | --- |
| `create({signal, input})` | Return `{metadata}` or `{metadata, provision}` for local creation. Return `undefined` or `null` to cancel. |
| `manage(identity, {signal, input})` | Manages the supplied Identity and may return a workflow result. Keep the workflow pending while it uses the handle. |

The Service validates and copies the returned metadata and sets the UUID and provider. An optional async `provision(identity, {signal})`
callback uses the usual Vault resource APIs on the pending Identity. Await each operation before returning. During provisioning, Connection
execution and tests are unavailable, and the Identity remains hidden from ordinary consumers. Local removal runs entirely through the
Identities Service and Vault, including when a registration is unavailable.

The management handle extends the ordinary consumption handle with `update(changes, {expectedRevision}?)` and resource writes.
Its authority is bound to the exact UUID, provider registration, and original Identity generation. Vault verifies the provider of the
authoritative owner and preserves its own session, generation, and exact-record checks. Workflow handles expire when their workflow settles.

These are cooperative application-level ownership rules. Installed same-origin JavaScript providers are trusted application code and run
with the application's privileges. The management scope guards against accidental cross-owner and stale writes.

### Future OpenID Connect integration

The current runtime supplies the Manual provider. A future module can register a single OIDC implementation under multiple provider
identifiers, with an independent authority, client ID, and scope per registration. That implementation can use a standard OIDC client for
Authorization Code Flow with PKCE and validate the response against the selected authority before submitting local metadata.
[OpenID Connect Core](https://openid.net/specs/openid-connect-core-1_0-errata2.html) and
[OAuth 2.0 Security Best Current Practice](https://www.rfc-editor.org/rfc/rfc9700.html) define the protocol requirements.

A full-page redirect ends the original XShell workflow. The integration can let the OIDC client finish the callback in the new runtime and
start a fresh local creation or management call for the intended mount, Profile, and provider registration.

Map selected nonconfidential claims into local metadata. Use validated issuer and subject together when referring to a remote account.
Local UUIDs continue to identify Identities and Vault ownership. Email addresses alone carry no account-linking authority, and remote claims
carry no local authorization. Keep tokens out of Identity metadata and public configuration. Store credentials locally only when needed and
use Vault for that storage.

If a concrete provider needs extra Vault resources, it can read its authenticated provisioning endpoint and write through the scoped Vault APIs.
Such a response is an application provisioning document separate from OIDC claims and tokens.

## Metadata and handles

| Field | Behavior |
| --- | --- |
| `id` | Immutable, authoritative persistence UUID generated by the Service using `crypto.randomUUID()`. |
| `name` | Required immutable programmatic name, unique within the admitted application mount and Profile. Use lowercase ASCII letters or digits separated by single hyphens, such as `company-admin`. |
| `provider` | Required immutable identifier of the configured Identity Provider selected during creation. Stored independently of its executable URL. |
| `label` | Optional display label. Defaults to an empty string. Surrounding whitespace is trimmed. Labels may repeat. |
| `description` | Text. Defaults to an empty string. |
| `issuer`, `subject` | Optional external identifiers. Default to `null`. Nonempty strings are preserved exactly. Repeated issuer and subject pairs are allowed. |
| `claims` | Ordered array of `{type, value}` text entries. Defaults to an empty array. Types must be nonblank and may repeat. Values may be empty. |
| `createdAt` | Immutable UTC creation timestamp in ISO format. |
| `modifiedAt` | UTC timestamp of creation or the last descriptive change. It advances on changes even when the clock has the same millisecond or moves back. |
| `lastUsedAt` | Approximate nullable UTC timestamp of qualifying Vault usage. Starts at `null` and has no authentication or authorization effect. |
| `revision` | Positive safe integer starting at 1. Increases once per committed descriptive change. |

```js
const identity = await identities.create({
    name:"work",
    issuer:"https://accounts.example.com",
    subject:"employee-12345",
    claims:[{type:"department", value:"Engineering"}]
});
const info = await identity.getInfo();
console.log(info.claims);

await identities.manage(identity.id);
```

- `listProviders()` returns detached snapshots with `id`, `label`, optional `description`, and optional `icon`.
- `createWithProvider(providerId, input?)` returns the created handle or `undefined` when the provider cancels. `create(options)` submits
  explicit metadata to the configured manual provider.
- `get(id)` and successful creation return a frozen handle with `id`, `getInfo()`, and frozen `secrets`, `keys`, `certificates`, and `connections` facades.
  The handle reads live metadata from its original Service and Profile.
- `getInfo(id)` and `list()` return detached metadata, including detached claim entries. `list()` sorts by name.
- `get(id)`, `getInfo(id)`, and a handle's `getInfo()` resolve to `undefined` for a missing UUID. `has(id)` returns a boolean. Invalid UUIDs reject.
- `getByName(name)` uses the unique name index and returns the same kind of UUID-bound handle, or `undefined` if absent. Invalid names reject.
- `manage(id, input?, {provider, signal}?)` dispatches to the provider recorded on the Identity and returns the workflow result. The optional
  expected provider must match the record, and the optional signal cancels the workflow. The handle's `update(options, preconditions?)` applies the supplied
  editable fields to the latest record and returns its snapshot. The UUID, name, and provider are immutable. An empty label clears it and a supplied
  claims array replaces the whole collection. A no-op keeps `revision` and `modifiedAt` and emits no event.
- `remove(id, {cascade, expectedRevision}?)` deletes the local record after the Vault worker checks ownership. With `cascade:true`, the worker
  also removes its associated resources. Metadata updates and deletion reject missing records and check the supplied revision. Refresh on
  `identity-conflict`.

The Service accepts enumerable own data fields and dense claim arrays. It rejects accessors, hidden or unknown fields, and caller-supplied
UUIDs, timestamps, or revisions. The local Bus emits `identities:changed` after a
committed mutation with only `{id, action}`, where the action is `created`, `updated`, or `removed`. A BroadcastChannel keyed by the exact
database name sends the same refresh hint to listening documents at that mount and Profile. Consumers refresh from IndexedDB.

Names are stored exactly as supplied; creation rejects invalid names and reports duplicates as `identity-name-conflict`.
Labels are presentation metadata and never affect lookup, ownership, or routing.
A name can be reused after deletion, but a new Identity has a new UUID. Old handles, UUID references, and Vault resources never retarget by name.

## Scoped Vault resources

The handle delegates to the existing Vault Service. Creating or looking up a handle, reading its properties, or calling `getInfo()` does not
resolve or initialize Vault. The first protected call resolves Vault for the original Profile. The handle caches no confidential values or
resource metadata. The worker validates the immutable UUID against the authoritative Identity registry, including after authentication.

```js
const identity = await identities.getByName("work");
const info = await identity.getInfo();
const token = await identity.secrets.get("api-token");
const signature = await identity.keys.sign("signing-key", data);
const response = await identity.connections.fetch(url, {interactive:false});
const files = await identity.connections.fetch(url, {connection:"work:company-files"});
```

| Facade | Consumption methods | Additional provider methods |
| --- | --- | --- |
| `secrets` | `has`, `get`, `getInfo`, `list` | `set`, `remove` |
| `keys` | `has`, `getInfo`, `list`, `sign`, `verify` | `create`, `update`, `remove` |
| `certificates` | `has`, `getInfo`, `list` | `import`, `update`, `remove` |
| `connections` | `has`, `getInfo`, `list`, `fetch`, `test` | `create`, `update`, `remove` |

Secrets, Keys, Certificates, and Connections require immutable lowercase slug names, unique per collection within this Identity.
Edit the optional Label to change the display name.

Scoped Fetch routes automatically within the handle's Identity UUID when `connection` is omitted or `undefined`. It accepts the same
[Connection reference](60-authentication.md#sending-a-request) as global Fetch: `work` for automatic routing or `work:company-files` for
explicit selection. The Identity segment must name the bound Identity. The worker checks the selected Connection's ownership and destination
realm without falling back. Even if the handle was obtained by name, reusing that name cannot retarget its UUID. Management methods such as
`identity.connections.getInfo("company-files")` still use unqualified names in the handle's already established scope.

The final resource options accept `signal` for caller cancellation and `interactive:false` to prevent automatic authentication. Otherwise these protected methods can open the
configured Vault initialization or unlock Page. They do not open it if Vault is already unlocked. With interaction allowed, a missing Page or
cancelled dialog rejects the operation. Key and Certificate edits keep editable metadata separate from access options. For conditional
Connection edits or removal, supply `expectedId` and `expectedRevision` together in the final argument; it can also carry `interactive`.

Saved Connection tests accept `{name, expectedId?, expectedRevision?, url?}`. Draft tests accept `{realm, authType, authInfo, url?}`.
Pass `{signal, interactive:false}` in the test's second argument to enable cancellation without prompting. Fetch accepts the normal supported
request options and can only route to this Identity. Provider discovery remains `vault.connections.listProviders()`.

Owner selectors such as `identityId`, `identity`, `ownerScope`, and `all` are rejected, even when they match the handle. Hidden fields, symbols,
accessors, and unsupported options are not accepted. The facade uses the same [Vault resource semantics](100-vault.md#resource-ownership), such
as Secret upsert, write-only Connection configuration, and authenticated metadata. An absent owner rejects with `identity-not-found`.
Disposing or replacing the Identity runtime's storage generation invalidates the handle, even if its UUID, revision, and timestamps are
unchanged in the incoming inventory. This includes facades that have never resolved Vault. A changed Vault worker generation alone invalidates the handle's previously admitted
protected access, but does not prevent independent metadata reads from a still-active Identity runtime. Obtain a fresh handle rather than
retrying an obsolete operation. Disposal cannot undo a confirmed commit.

[Resetting Vault](100-vault.md#resetting-the-vault) removes its resources and authentication registrations while preserving the independent
Identity registry. UUIDs, metadata, claims, revisions, and all timestamps, including historical `lastUsedAt`, remain intact. A handle that
has never been admitted for protected access can bind lazily to the current Vault generation while its Identity generation is still active.
An abandoned authentication challenge is
revoked for its original request while other waiters can still use the same dialog.

## Operational usage

Vault records Identity usage after successful associated Secret retrieval (including stored JSON `null`), Key signing, Key verification that returns
`true`, a qualifying authenticated HTTP response, or a qualifying saved Connection test. Missing Secrets, failed verification, draft tests,
Certificate management, resource and metadata management, and unlocking Vault do not qualify. An HTTP error can qualify; this is not evidence that
remote authentication succeeded. Unassociated resources have no Identity to update.

The first use in a newer UTC calendar minute may update only `lastUsedAt`. The worker updates the latest existing Identity in a separate,
bounded, best-effort transaction. It will not recreate an absent owner, move usage backward, bump `revision`, change `modifiedAt`, or emit
an Identity mutation notification. Resource and Identity timestamps are throttled independently and not committed atomically. An optional write
failure does not invalidate a valid result, but cancellation or an obsolete session still does.

## Storage and privacy

The Service stores cleartext metadata in the Profile's `xshell-identities` IndexedDB database, scoped by mount and Profile through
`indexedDBName("identities", basePath, profileId)`. Schema version 3 has one `identities` store keyed by `id` and a unique, non-multiEntry index
on `name`. IndexedDB enforces uniqueness across tabs. The v2 upgrade adds `provider:"manual"` in one versionchange transaction and preserves every
other field. Exclusive Identity lifecycle admission drains old ownership operations before the upgrade. Old contexts cannot reopen the upgraded
registry. Vault protocol 30 coordinates the worker and document changes while keeping the existing encrypted records and storage formats.
Incompatible schemas, including v1, and damaged records reject without repair.
Explicit [Profile removal](170-profiles.md#removing-a-profile) includes the exact owned database.

Same-origin code with browser storage access can read names, labels, subjects, claims, and timestamps even while Vault is locked. Those fields can
disclose personal or organizational information and activity. Keep credentials and other confidential material in Vault. Treat claims, issuer,
and subject as descriptive only. They provide no proof of identity, authorization, or trusted access-control assertions.

### Provisioning and recovery

Creation without resources writes a complete Identity directly. Resource provisioning first reserves its UUID and name in a pending registry
record. Only the provisioning handle can operate in that Vault scope. Ordinary lists, reads, and Connection routing exclude it.
After the provisioning callback and its admitted operations succeed, the Service publishes the Identity under exclusive lifecycle admission.
The Vault operations and publication are separate database commits.

Failure revokes the handle and attempts the same authenticated Vault cascade used for Identity removal. If rollback cannot finish, the pending
record remains hidden. When a Vault session opens or an unlocked worker accepts a new document, the worker can retry cleanup for abandoned
records. The provisioning workflow holds a per-UUID Web Lock to distinguish live workflows from abandoned records. A pending name stays
reserved until publication or cleanup.

## Lifecycle coordination

An independent Identity can own Secrets, Keys, Certificates, and Connections by UUID within its Profile. Use the
[scoped Vault APIs](100-vault.md#resource-ownership) to set or inspect ownership. Ownership is immutable.

| Lock | Owner and mode |
| --- | --- |
| `xshell:profile-lifecycle:<encoded normalized mount>:<profile id>` | A non-default document holds shared admission for its lifetime. Explicit Profile removal requires exclusive admission. |
| `xshell:vault-reset:<vault database name>` | Vault reset and Identity-only replacement share an exclusive, non-queueing maintenance intent. |
| Vault database name | The Vault SharedWorker holds this exclusive lock for its generation. Maintenance takes it to stop and exclude workers. |
| `xshell:identity-generation:<identity database name>` | The document Identities Service holds a shared generation lock. Replacement takes it exclusively. |
| `xshell:identity-lifecycle:<identity database name>` | The worker takes shared admission for owner-scoped operations and inventories across all owners. Identity deletion, verified orphan removal, and coordinated maintenance take exclusive admission. |
| Identity database name | Registry transactions take shared admission. Maintenance takes exclusive admission. |

The worker derives the Identity database name from its admitted application mount and Profile. It validates stored metadata under shared
database admission and closes the connection after each transaction. It retains lifecycle admission until the protected Vault work commits,
aborts, or returns its result. Authentication prompts run before lifecycle admission. A missing owner returns `identity-not-found`.
Unreadable or malformed owner records cause the operation to fail.

### Identity storage generations

The Service admits lazily before exposing a metadata observation or handle. `await identities.ready()` can acquire admission without opening
IndexedDB, resolving Vault, or authenticating. Observe the read-only `identities.generationSignal` when retaining a draft, selection, or
confirmation. The signal never binds to a second generation. It aborts on disposal, `pagehide` (including back-forward cache entry),
an observed database version change, or a verified preparation request for its generation lock. A restored document must reload XShell
to use Identities again; its old handles stay invalid. A document that cannot cooperate keeps its lock and can prevent maintenance.

Identity-only replacement is internal maintenance, not a public reset or restore API. It validates and snapshots the complete incoming
inventory, including required names and uniqueness of both UUIDs and names, then drains Vault and the document generation before taking
Identity lifecycle and physical database admission. It preserves the supplied names and UUIDs exactly and commits
the replacement atomically using the supported schema. It does not emit per-record `identities:changed` events, or report a failed attempt
as a commit. See [ADR-0009](../60-adr/0009-cooperative-indexeddb-maintenance.md) for admission, ordering, and compatibility.

An admitted operational usage write must commit or abort before the Vault worker releases its generation. Even when replacement preserves the
UUID, revision, and creation timestamp, obsolete operations cannot change the replacement's supplied `lastUsedAt`. Fresh qualifying operations
can advance usage independently of descriptive revisions.

### Restricted removal

Restricted deletion is the default for `identities.remove(id, options?)`. Pass `{cascade:true}` explicitly to remove associated resources.
Both modes accept an optional positive safe integer `expectedRevision`. An initialized Vault must be unlocked. Removing an Identity from
an uninitialized Vault requires proving its stores are empty and does not initialize it. Unavailable, incompatible, or damaged storage prevents removal.

The Vault worker holds exclusive lifecycle admission from the authoritative Identity lookup through registry deletion. It reads the primary
Secret, Key, Certificate, and Connection stores and authenticates resource names and ownership before classifying them by Identity UUID.
Restricted removal rejects when the Identity owns resources. Cascade deletes the associated resources together in one Vault transaction.
The Identity registry deletion follows that commit and rechecks the Identity revision. Other Identities, their resources, unassociated
resources, and Passkeys are preserved.

If the Vault transaction aborts, both the resources and the Identity remain. If it commits and the registry deletion fails,
`identity-removal-partial` reports that the associated resources were removed. Refresh Identities and explicitly retry removal.
The worker publishes notifications for each committed resource collection and publishes the Identity removal after the registry commit.

Ordinary Identity reads, creation, and metadata edits use only the Identity registry.

Profile removal takes locks in the order documented in [Removing a Profile](170-profiles.md#removing-a-profile). Both removal and
replacement drain Vault before acquiring any Identity barriers, and hold the Vault barrier until maintenance settles. IndexedDB commits
remain per database. A committed result does not imply a reference from that generation is still active.

## Connections and missing owners

Every Connection needs an existing owner at creation. [Vault](100-vault.md#connections) authenticates the Connection's ownership and checks the
independent registry during routing and immediately before each outbound Fetch. Descriptive Identity fields can change without altering a
Connection's ownership or credentials. Authenticated orphans remain persisted and ineligible while the exact UUID is absent.

Use `identity.connections.fetch()` or [Authenticated Fetch](60-authentication.md) to execute requests. For resources whose authenticated owners
are absent, see [verified orphan administration](100-vault.md#verified-orphan-administration).

## Identities in Preferences

Open **Preferences → Identities** and select **Add Identity** to choose a provider. The list shows each Identity's provider. Activating a
row opens its provider's management workflow. An unavailable provider is shown by identifier. The Identity remains available for public
metadata inspection, local removal, and resource consumption where otherwise valid.

In the Manual workflow, enter a unique **Name** at creation. The name becomes read-only after saving.
Add or clear the optional **Label** under **Advanced**.
Metadata and informational claims are available even when Vault is locked, uninitialized, or incompatible. Claims preserve order, repeated types,
and empty string values. Issuer and subject are informational strings, not validated URLs. Keep credentials and other confidential material out of these
unencrypted fields. Last used is approximate operational usage, not proof of successful external authentication.

After creation, select the Identity to manage its **Connections**, **Secrets**, **Keys**, and **Certificates**. The Manual provider opens
the Identity and shared resource editors as stacked Pages. The Pages load by UUID from the URL, including after a browser reload.
The Page that owns the form submits its change to the Manual provider, which applies it with a short-lived management handle.
The Identity detail Page refreshes its inventories on Vault events and shows resources for other providers when Vault is unlocked.
Manual creation accepts an optional `{initialName}` suggestion. The Filesystem editor can ask the provider to add a Connection with
`{resource:"connection", initialName, initialRealm}`. Manual opens the scoped Connection editor with these suggestions.

Resource inventories require an unlocked Vault. Use **Unlock vault** or **Create vault** from the detail Page when prompted by its status.
Locking Vault hides the resource inventories and preserves the metadata and claims draft.
[Preferences → Vault](100-vault.md#vault-pages) shows associated resources and routes their changes through the owning Identity's provider.
Manage unassociated resources directly in Vault.

Removal requires confirmation. Select **Remove all associated Vault resources** to authorize cascade deletion. The checkbox starts unchecked.
If Vault is locked, unlock it in Vault Preferences before retrying removal. Remote sign-out, credential revocation, and account disconnection
belong to the concrete provider's management workflow.

The inventory refreshes after committed changes from another tab. The detail Page loads metadata on open and closes after a successful save of an existing Identity.
Saving a draft based on an older revision or a missing record reports an error and keeps the draft. Reopen the detail Page to load the current version.
Locking or resetting Vault does not discard public drafts or delete independent Identities. Operations in an obsolete Identity generation
report errors through the usual inventory or editor notice. Reload the browser tab to start a new generation.

## Legacy registrations

Registrations from the retired `x-identity` module are no longer operational. XShell does not migrate them or infer new Identity metadata or
Connection ownership. Create independent Identities and configure Connections in Vault using the original credentials or the remote service's enrollment process.
Legacy custom providers and references to separately stored Secrets are not carried forward. Use a supported Vault Connection provider and
configure its credentials on the Connection.

Retirement does not automatically delete old Preferences entries, pending cleanup journals, owned or independently managed Vault Secrets,
or legacy key databases. [Explicit profile removal](170-profiles.md#removing-a-profile) still deletes databases owned by the selected inactive
profile, including a historical Identity key database if present.

The old signature provider stored non-extractable native private keys. XShell does not export or transfer them. Previously enrolled credentials
may require generating a new key, re-enrolling, or revoking the old credential at the remote service. Local module removal does not revoke
credentials trusted by remote servers.

## Related documentation

- [Subsystems](index.md)
- [ADR-0010: Vault Identities and owned Connections](../60-adr/0010-vault-identities.md)
- [ADR-0013: First-class Identities and Vault resource ownership](../60-adr/0013-first-class-identities-and-vault-ownership.md)
