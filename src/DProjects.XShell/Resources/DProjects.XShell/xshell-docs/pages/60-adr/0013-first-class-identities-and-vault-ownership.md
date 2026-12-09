# ADR-0013: First-class Identities and Vault resource ownership

## Status

Accepted — Implemented.

## Implementation summary

- The independent Identities Service owns the single registry, public metadata, ordered informational claims, and best-effort operational usage.
  The Service exposes metadata and revision-based edits independently of Vault. Frozen handles scope confidential operations to one owner and generation.
- The Vault Service owns Secrets, Keys, Certificates, Connections, and verified orphan administration. Ownership is optional for the first three
  collections and required for Connections. The worker authenticates ownership and names, coordinates Identity removal, and verifies the
  authoritative route before each outbound Fetch dispatch. Authenticated Fetch delegates to Vault Connections.
- A master password or Passkey opens the same Profile-local Vault session and DEK. Protected operations resume only after the worker issues a
  definitive, single-use pre-execution challenge. Passkey updates and removal can require the exact enrollment and revision.
- At original implementation, Identity schema 1, Vault schema 4, authentication format 2, named resource format 4, and Connection format 5
  were in use. Worker protocol 22 added exact Passkey operation signatures. See [Vault](../30-subsystems/100-vault.md) for current compatibility.
- Preferences exposes independent Identity management and shared ownership-aware Vault editors. Exact-record preconditions and generation
  and session signals protect delayed UI operations. Reset targets Vault alone. Internal atomic Identity replacement drains Vault and the
  participating Identity generation while preserving the encrypted Vault database.
- Public restoration, archives, synchronization, and Filesystem authentication integration remain separate work.

The browser-local boundary is cooperative. Arbitrary hostile same-origin code can bypass application coordination, invoke unlocked
Vault operations, or read public Identity metadata. Ownership adds organizational and lifecycle guarantees within a shared session.
Database rollback, physical erasure, and historical documents outside the generation protocol remain outside these guarantees.

Focused Identity, Vault, and Profile regressions ran with native Chromium and Firefox. Both browsers exercised packed Preferences
and tested obsolete state after same-UUID replacement. Native history traversal reloaded the document in both runs. The tests also
exercised persisted page lifecycle events. Passkey regression coverage uses synthetic WebAuthn results with real cryptography.
The [Vault validation and benchmark commands](../30-subsystems/100-vault.md#release-validation) describe the test scope.

[ADR-0010](0010-vault-identities.md) records the superseded Vault Identity persistence, ownership, and public API. The current model preserves
UUID-based ownership, destination routing, and worker-side confidential execution. ADR-0010 superseded
[ADR-0007](0007-client-realm-identity.md), which records the retired `x-identity` module and Principal Service.

## Context

Before Phase 3, the browser-local Vault stored Secrets, Keys, Certificates, encrypted Identity definitions and claims, and authentication
Connections. Passkeys authenticated access to Vault. A Vault Identity required a realm and subject. Connections occupied a separate store in
the same Vault database. The worker authenticated their owners and could cascade deletion. Consumers used `vault.identities`, and
`authenticatedFetch` delegated to `vault.identities.fetch()`.

Encrypting Identity metadata prevented consumers from listing principals, reading informational claims, or selecting an Identity without Vault access.
Before Phase 2, Secrets, Keys, and Certificates had no Identity association. Filesystems, DataSets, Modules, Pages, and other Services need to select
principals as ordinary application context independently of the credentials they may use later. See the [current Identity model](../30-subsystems/70-identity.md)
and [Vault subsystem](../30-subsystems/100-vault.md).

## Decision

Establish `identities` and `vault` as peer core Services. An Identity represents a principal. A Connection defines where and how a principal
authenticates. The relationship uses the immutable Identity UUID within the admitted application and Profile.

```text
XShell Profile
├── Identities Service
│   └── Identities
│       ├── Metadata
│       └── Informational claims
├── Vault Service
│   ├── Authentication
│   │   ├── Master password
│   │   └── Passkeys
│   ├── Secrets          (optional Identity association)
│   ├── Keys             (optional Identity association)
│   ├── Certificates     (optional Identity association)
│   ├── Connections      (required Identity association)
│   └── Verified orphan administration
└── Authenticated Fetch Service
```

Identities owns definitions, metadata, claims, lifecycle, and selection by consumers. Its handles provide convenient access to associated Vault
resources. Vault owns confidential persistence, master password and Passkey authentication, session lifecycle, cryptographic operations, Connection
providers, and authenticated request execution. All associated confidential records remain physically and cryptographically owned by Vault.
The Vault database has no Identity collection. Vault remains directly usable without going through an Identity handle.

## Identity entity

| Property | Semantics |
| --- | --- |
| `id` | Immutable UUID and authoritative local identifier within the Profile. |
| `name` | Required immutable programmatic slug, unique within the admitted application mount and Profile. |
| `label` | Human-readable display label. Labels may repeat. |
| `description` | Optional descriptive information. |
| `issuer` | Optional identifier of an external issuer or authority. |
| `subject` | Optional external principal identifier. It is a first-class field so consumers can represent principals identified by issuer and subject. |
| `claims` | User-configured informational attributes, as an ordered list of `{type, value}` entries. Claim types may repeat. |
| `createdAt` | UTC creation timestamp. |
| `modifiedAt` | UTC timestamp of the most recent metadata modification. |
| `lastUsedAt` | Optional approximate UTC timestamp of operational Identity usage. |
| `revision` | Positive integer for optimistic concurrency on metadata changes and removal. |

An Identity can represent a human, professional or administrator account, a machine or service account, an application principal, an organization,
or a locally defined principal without any external issuer. A principal need not correspond to the current XShell user. Consumers choose an Identity
for their own configuration or operation. The Service has no active, primary, default, or preferred Identity. Destination realms belong to Connections.

Issuer and subject are descriptive and carry no local verification. Labels, issuers, subjects, and claims confer no local identity equivalence.
Matching values never trigger an automatic merge or association. Ordinary creation generates a new UUID, even when reusing a deleted name.
Internal snapshot replacement preserves UUIDs and names. Name reuse never retargets a handle, an admitted request, or an owned resource.

### Claims and privacy

```js
[
    {type:"organization", value:"Example Company"},
    {type:"department", value:"Engineering"},
    {type:"language", value:"en"}
]
```

All Identity fields are non-confidential and stored without Vault encryption. They are accessible to XShell JavaScript consumers within the current
browser Profile, including when Vault is locked or uninitialized, independently of passwords, Passkeys, and cryptographic availability. This is the
scope of “public” in this decision. The Service does not publish Identity metadata to the internet. Code with access to the Profile's browser storage
can read it. Labels, subjects, claims, and usage timestamps can disclose personal or organizational information and patterns of activity even while
Vault is locked. Profile isolation and the application's configured storage scope provide no security boundary against arbitrary hostile same-origin code.

Claims are informational. Consumers must never use them as verified assertions, trusted token claims, access-control decisions, authorization
grants, or proof of ownership of an external Identity. Passwords, private keys, access tokens, recovery codes, and other confidential material
belong in an appropriate Vault resource. The initial model has no protected claim collection, encryption flags, claim synchronization, or
automatic confidentiality classification. A concrete future requirement may justify revisiting protected claims.

## Identities Service and persistence

The metadata API is `identities.create(options)`, `get(id)`, `getByName(name)`, `getInfo(id)`, `list()`, `has(id)`,
`update(id, options, preconditions)`, and `remove(id, preconditions)`. Both lookups yield UUID-bound handles, and metadata reads yield defensive
snapshots. Creation requires a name and a label; updates cannot supply a name. Use explicit input validation,
immutable UUIDs, revision-based write preconditions checked at commit, regular Service contracts and dependency injection, and Profile admission.
Publish cross-tab mutation notifications after commit so consumers can refresh. Notifications do not replace fresh reads or concurrency checks.

Create, get, list, existence checks, selection, and ordinary metadata updates do not invoke Vault. Removal follows the ownership checks below.
The Identities Service owns no cryptographic operations, credential storage, authentication providers, or authenticated HTTP execution.
The implementation uses the ordinary [Service lifecycle and contract validation](../10-architecture/100-services.md).

Store Identity metadata in a dedicated IndexedDB database with its own schema version, independent of Vault's schema and encrypted record formats.
Use the existing `indexedDBName("identities", basePath, profileId)` convention. Examples are `xshell-identities` for root Default,
`xshell-identities@work` for root Work, and `/apps/demo:xshell-identities@work` for Work at `/apps/demo/`. Browser origins, application mounts,
and Profiles have distinct storage scopes. Vault retains its own database. See [ADR-0011](0011-profiles.md).

Schema version 2 keeps the UUID primary key and enforces name uniqueness with an IndexedDB index. Version 1 is rejected without migration
or deletion. Use a fresh Profile or mount for development initialization. The Vault worker protocol advances to 23 to reject a running worker
that only understands Identity schema 1; Vault's database schema and encrypted formats do not change.

## Vault resource ownership

| Collection | Ownership |
| --- | --- |
| Secrets | `identityId: UUID \| null` |
| Keys | `identityId: UUID \| null` |
| Certificates | `identityId: UUID \| null` |
| Connections | `identityId: UUID` |
| Passkeys | Vault-wide authentication registrations with no Identity association. |

An associated resource has exactly one owner. A name is unique within its collection and ownership scope, where the scope is an Identity UUID
or the intentionally unassociated scope. Two Identities and the unassociated scope can each have a Secret named `api-token` and a Key named
`signing-key`. Each record retains an immutable internal UUID. Ownership is immutable after creation. Normal metadata edits and supported resource
metadata changes preserve it. Any future reassignment would require an explicit operation that preserves cryptographic integrity and lifecycle guarantees.

Named resource indexes use the canonical `ownerScope` and the tuple `[ownerScope, name]`. The internal scope is an owner UUID or the empty string
for an unassociated resource. IndexedDB does not index `null` as a valid key component. A unique compound index using
nullable `identityId` alone would leave unassociated names outside the uniqueness check. The implementation must enforce uniqueness in both
scopes and keep intentionally unassociated records distinct from records whose owners cannot be resolved.

### Cryptographic integrity

Authenticate resource ownership using the encrypted record's additional authenticated data (AAD). The AAD binds the record UUID, collection or
resource type, ownership scope (the Identity UUID or an explicit unassociated scope), immutable resource identity, algorithm or provider type
where applicable, field purpose, and encrypted record format version. Preserve existing immutable field bindings, including the Connection realm.
Index entries and plaintext storage fields are lookup inputs. Vault must verify the record under the expected scope before protected use and
must reject integrity failures. Changing a plaintext owner or index must never make a resource usable under another Identity or in the
unassociated scope. Exact AAD encoding and record layout are implementation decisions.

### Direct and scoped APIs

The direct and scoped contracts use explicit per-operation option envelopes. See the [complete handle API](../30-subsystems/70-identity.md#scoped-vault-resources).

```js
await vault.secrets.set("application-secret", value);
await vault.secrets.set("api-token", token, {identityId});
await vault.keys.create("signing-key", {identityId, algorithm:"ML-DSA-65"});

const identity = await identities.get(identityId);
const info = await identity.getInfo();
console.log(info.claims);

await identity.secrets.set("api-token", token);
const storedToken = await identity.secrets.get("api-token", {interactive:false});
await identity.keys.create("signing-key", {algorithm:"ML-DSA-65"});
await identity.keys.sign("signing-key", data);
await identity.certificates.list();
await identity.connections.list();
```

Named retrieval, modification, removal, and cryptographic operations address one scope. Omitting the owner for Secrets, Keys, and Certificates
selects the unassociated scope. Administrative inventory may explicitly span all scopes. Authenticated Fetch resolution is a separate routing
operation. The direct Vault APIs validate associated ownership even when the caller uses no Identities Service handle.

Identity handles attach their immutable UUID to authoritative Vault operations. A caller cannot override that scope. A handle can exist before
Vault initialization or unlock and cannot grant protected access after its Identity is removed. Handles hold no confidential resource cache,
decrypted credentials, or authentication implementation. They persist no Vault resources in the Identity database.

### Authentication and interaction

| Operation | Vault authentication |
| --- | --- |
| List, read, select, create, or update ordinary Identity metadata and claims | No. |
| Remove an Identity | May be required to verify that an initialized Vault has no owned resources. |
| List associated resources or read their metadata, including ownership counts | Required. |
| Read a Secret, access a Certificate, execute a Key operation, or manage a Connection | Required. |
| Execute authenticated Fetch | Required. |

Protected operations invoked through an Identity handle reuse Vault's authentication workflow. When interactive access is allowed, Vault may open
its existing initialization or unlock workflow. Scoped calls allow interaction by default; `interactive:false` opts out. Only an explicit
pre-execution challenge permits one resume against the first newly admitted session. The original owner and argument snapshots must survive
interaction; interrupted operations are never replayed. Creating an Identity or reading its public metadata never opens a Vault workflow.

The worker's grant binds the client port, method, owner, session transition, barrier, and interaction policy. The document proxy retains
the original argument snapshot. The worker does not retain the full payload in a grant. When a waiter abandons a challenge, the proxy
revokes that exact request on its original port. Other waiters can still use the same dialog. Consumed and revoked grants cannot resume.

## Connections and Authenticated Fetch

Connections become a first-level Vault collection. They retain the following conceptual model. `authInfo` is confidential provider configuration
accepted on write and omitted from returned metadata.

```js
{
    id, identityId, name, realm, authType, authInfo, label, description,
    createdAt, modifiedAt, lastUsedAt, revision
}
```

Preserve immutable owner, name, normalized destination realm, and provider type. Names and normalized realms remain unique per owner. Preserve
provider schema discovery, saved and draft testing, and transport safeguards. The existing HTTP Basic, Bearer, API Key, Authorization, Digest,
and Message Signature providers, including existing ECDSA, HMAC, and ML-DSA signature algorithms, remain in Vault. Any future Connection claims
belong to protected authentication context and stay outside Identity metadata. Claims intended to be inaccessible to ordinary JavaScript must
have no supported public API that returns their values. Connection claim functionality is outside this decision's implementation scope.

Preserve the application-facing AuthenticatedFetch Service and move its delegation to Vault's Connection execution infrastructure.
A single qualified Connection reference simplifies the original Fetch selectors without changing UUID-based ownership or persistence.
Both segments are immutable lowercase slugs. The same reference applies to direct Vault Fetch, Authenticated Fetch, and scoped Fetch.

```js
await authenticatedFetch(url);
await authenticatedFetch(url, {connection:"work"});
await vault.connections.fetch(url, {connection:"work:company-files"});
```

The Vault worker authenticates the active session, validates Identity existence through the authoritative store, and authenticates persisted
Connection ownership and names before filtering the routing inventory. The most specific eligible realm wins. Equally specific matches fail
with `connection-ambiguous` before credential decryption or upload handoff. Preserve `identity-not-found` for a missing explicit Identity and
`connection-not-found` when there is no eligible matching Connection. The worker decrypts only the selected credentials and prepares and executes
the request. It revalidates session, owner, routing choice, and Connection admission after any upload handoff and before each outbound dispatch.
It cancels invalidated operations. Selection or revalidation failure never retries through another Identity, Connection, or unauthenticated
transport. No interactive Identity disambiguation is introduced.

The worker resolves names in the admitted registry and owner scope, then binds the admitted request to the exact UUIDs. An Identity handle
retains its original UUID and can only accept references naming its bound Identity.
The selected Connection must authenticate and match the destination realm. A replacement with the same name is visible to later requests, not
to one already admitted. Worker protocol 28 carries a qualified reference and, for scoped operations, the bound Identity UUID. The storage
schema and encrypted formats do not change; legacy Connection names that are not slugs are rejected without modifying records.

Match realms on exact scheme, hostname, and effective port with whole path segments. HTTPS is required except for the exact `localhost`
and `127.0.0.1` cases permitted for HTTP Basic and development generations. The worker omits ambient credentials, rejects redirects, applies
cache and referrer restrictions, and sanitizes diagnostics. The document-side Service delegates execution and receives a response. See
[Vault routing and providers](../30-subsystems/100-vault.md#providers-and-realms).

## Cross-database lifecycle

IndexedDB cannot commit one transaction across the Identity and Vault databases. Use Profile-scoped, cross-context lifecycle coordination compatible
with Web Locks, [ADR-0009](0009-cooperative-indexeddb-maintenance.md), and Profile admission. The worker must validate Identity existence from the
admitted application and Profile's authoritative Identity store. A document assertion, index hit, in-memory handle, or notification is insufficient.

- Serialize owner validation and ownership-changing commits against Identity removal and storage replacement. A normal associated-resource create
  verifies an existing owner under that coordination and holds admission through the Vault commit. Owner-scoped operations reject stale handles
  whose Identity was removed. Internal Identity replacement can leave valid unresolved owner references.
- Protect request admission and the final pre-dispatch check against concurrent Identity removal or replacement. Do not retain admission while
  waiting for user interaction or remote I/O. Revalidate after those waits when resuming protected work. Close or cancel affected worker operations
  and invalidate routing state and stale handles when storage is replaced or Profile admission is lost.
- Define lock ownership and acquisition order across Profile admission, lifecycle coordination, and database maintenance before exposing those
  operations. Cover creation and removal of ownership relationships, including administrative removal, restore, reset, and Profile removal. A
  maintenance path must never wait for the Vault generation to stop while holding a lock that the worker needs to cancel or drain admitted work.
  Preserve stable ordering for maintenance on multiple databases. Notifications prompt refresh or shutdown, while coordination establishes admission.
  Exact lock names, modes, ordering, and the worker's registry access mechanism are implementation decisions. If required coordination is unavailable,
  fail the affected operation without creating an ownership relationship or treating an inventory as empty.

### Restricted Identity removal

Restricted deletion remains the default. It rejects if an associated Secret, Key, Certificate, or Connection exists. Exclusive lifecycle
admission covers the owner and revision check, authentication of the complete primary-store inventories, and the final Identity registry commit.
An initialized Vault must be unlocked. A reliably empty uninitialized Vault can authorize removal without initialization.

Explicit `cascade:true` extends the original restricted policy. The worker deletes associated Secrets, Keys, Certificates, and Connections
in one Vault transaction, using authenticated ownership and resource UUIDs. It then deletes the Identity in a separate registry transaction.
A concurrent resource creation must commit before verification or await the outcome of removal. Other Identities, their resources,
unassociated resources, and Passkeys are preserved.

The databases commit independently. When Vault deletion commits and Identity deletion fails, the worker reports `identity-removal-partial`,
keeps the Identity, and publishes resource notifications for the committed deletions. The caller can explicitly retry Identity removal.
On successful registry deletion the worker publishes the Identity removal notification.

### Missing owners and administrative removal

Independent restore or interrupted storage operations can leave a resource with an unresolved, authenticated owner UUID. Preserve the resource
and the UUID. It remains distinct from an intentionally unassociated resource and is excluded from normal owner-scoped use and authenticated
routing. An authenticated Connection with a missing owner is an orphan. A Connection whose stored ownership fails authentication is an integrity
failure and must never be treated as an orphan, routed, or silently bypassed to make another route succeed.

Authenticated Vault administration may enumerate verified orphan records and explicitly remove one by its exact collection, resource UUID, and
original owner UUID, and observed resource revision. Recheck ownership, current owner absence, and the record in a guarded transaction under
exclusive lifecycle admission. A missing or unreadable registry cannot establish absence. Never expose
credentials through this workflow or automatically delete, reassign, or convert an orphan into an unassociated resource. Restoring the correct
Identity with its original UUID can restore normal access when the record passes Vault's integrity checks. Labels, issuers, subjects, and claims
play no role in ownership recovery.

### Operational usage

After a qualifying successful Vault operation, Vault may record best-effort usage of the owning Identity in the Identity database. This timestamp
is informational and has no authentication or authorization effect. Associated Secret retrieval (including JSON `null`), Key signing,
successful Key verification, and qualifying HTTP responses from Fetch or a saved Connection test count. The first use in a newer UTC minute can
advance usage without changing `revision` or `modifiedAt`. The transaction updates only an existing Identity in the admitted storage context.
It is independent of the resource's usage transaction, emits no mutation notification, and its failure alone never changes a valid result.

## Vault authentication and security guarantees

Passkeys and the master password authenticate access to the same Profile-local Vault session. Passkey registrations carry no `identityId`. Preserve
master password initialization, WebAuthn PRF support, HKDF Passkey derivation, independent password and Passkey DEK wrappers, Passkey enrollment
and removal, password KDF agility, the current PBKDF2 creation policy, global locking, and the existing session policy. Ownership is a resource
organization and lifecycle relationship within that Vault. Every owner shares the same Vault authentication mechanism, session policy, and DEK.

Preserve AES-256-GCM envelope encryption with a random 256-bit DEK, session epochs, protected storage transactions, confidential record integrity,
authenticated ownership, native Web Crypto execution, classical digital signatures, and ML-DSA-44, ML-DSA-65, and ML-DSA-87. Preserve operation-local
private-key handling, temporary sensitive byte clearing, request cancellation, transport restrictions, and sanitized diagnostics. Availability of
Identity metadata confers no access to the associated confidential resources. The scope is cooperative within the origin and uses the
existing Vault security model. See [Vault's browser-local boundary](../30-subsystems/100-vault.md#browser-local-boundary).

## Preferences

```text
Preferences
├── Identities
│   └── Identity
│       ├── Metadata and ordered claims
│       └── Secrets, Keys, Certificates, Connections
└── Vault
    ├── Session and Authentication
    ├── Secrets, Keys, Certificates, Connections
    ├── Verified Orphans
    └── Vault reset
```

The independent Identities contribution supports browsing and editing metadata and ordered claims without Vault authentication. Descriptive
updates require the observed revision; external changes preserve the local draft and require explicit reload before a conflicting save.
The confirmation defaults to restricted deletion and offers an unchecked cascade option. If Vault is locked, users unlock it in Vault Preferences
before retrying removal.

Associated resource sections require explicit Vault authentication. Both views reuse the same resource editors and do not show confidential
metadata or counts while locked. The global manager filters across all owners, the unassociated scope, or one Identity. Creation selects an owner
when applicable and requires one for Connections; an Identity-oriented Page fixes the scope. Editing cannot change ownership. Only the worker's
verified orphan inventory supports individual orphan removal, and normal all-owner inventories never silently omit orphans.

Status, generation, and reset invalidation clear protected lists, close out stale editor operations, and leave independent metadata intact.
Committed changes refresh the relevant authoritative state; notifications are not themselves record or ownership proof.

## Profiles, storage lifecycle and synchronization readiness

The Identity database joins Preferences, Vault, and logs as a standard Profile-owned store. Integrate its storage lifecycle with Profile creation,
admission, switching, removal, maintenance, recovery from partial removal, and storage diagnostics. Use exact database names for the authorized
mount and Profile. Profile removal retires the whole Profile and eventually removes both databases, including after interrupted cleanup. Ordinary
Identity removal applies the separate restriction described above. Preserve existing Profile admission, retirement, and isolation conventions.
See [Profiles](../30-subsystems/170-profiles.md) and [ADR-0011](0011-profiles.md).

Internal Identity snapshot replacement takes a real Identities Service as the destination scope. It validates and defensively copies a
complete, dense inventory before maintenance, rejecting duplicate UUIDs, duplicate names, and malformed records. It preserves UUIDs, names, revisions, timestamps,
and ordered claims exactly. Replacement either clears and inserts in one readwrite transaction or initializes an absent database and
populates it in one upgrade transaction. An incompatible schema is never reset implicitly. Success follows commit, not a notification.

The lifetime generation mechanism and lock order are specified by [ADR-0009](0009-cooperative-indexeddb-maintenance.md#identity-generation-and-maintenance-order).
The Vault worker drains before Identity barriers are acquired. The exclusive Identity generation grant rules out access by obsolete
participating documents even with no open IndexedDB connection, or when incoming UUIDs and revisions are unchanged. Metadata operations
and lifetime admission remain independent of Vault. Identity-only replacement does not rewrite encrypted data or revive the old session.
The internal registry write requires a permit for the same database while its exclusive barriers are held. Usage transactions from the obsolete
Vault generation settle before replacement and cannot update the new record, even when its UUID, revision, and creation timestamp are unchanged.
The verified orphan policy applies to unresolved ownership. Restoring the original UUID through internal replacement can restore eligibility.

This phase supersedes the former “Profiles and Backup” roadmap entry. `x-backup` is retired and `x-sync` remains separate planned work.
A future workflow must authorize the exact mount and Profile, revalidate destination state prepared before maintenance, exclude historical
nonparticipating documents, validate each independent resource, and protect Identity metadata as well as Vault's encrypted records. Preserve
Vault's encrypted bytes, authenticated owner UUIDs and associated data, immutable resource IDs, and required authentication wrappers.
Do not decrypt for transport. A combined workflow must apply dependency-aware maintenance and report partial completion; there is no
cross-database atomicity. Remote storage, schedules, conflict resolution, archives, and public import, export, and restore are out of scope.

## Alpha compatibility and reset

XShell accepts a clean storage reset for this alpha transition. Existing Identity and Vault data and incompatible backups need not be preserved.
New database schemas, encrypted record formats, worker protocol versions, and backup compatibility versions may be introduced as needed.
Use a clean install or a clearly explained and explicitly authorized reset of the affected application's and Profile's storage. Detect old layouts
and handle them deliberately. Ordinary startup must never silently delete databases, clear incompatible data, or reinterpret an old layout as empty.

Exclude automatic export or conversion of old Vault Identities, re-encryption of existing resources to add ownership, migration of the old Connection
layout, compatibility wrappers for `vault.identities`, long-term support for obsolete storage schemas, and migration journals or frameworks for
this transition. Preserving existing alpha data is outside the acceptance criteria for implementation.

The [Vault reset](../30-subsystems/100-vault.md#resetting-the-vault) operation explicitly deletes only the Vault database at the admitted application
mount and Profile. It is available without successful Vault authentication or a working worker handshake. The document takes shared Profile
admission where applicable, exclusive non-queueing reset intent, and the unchanged Vault generation barrier in that order. Identity storage
stays available. The operation holds the generation barrier through native deletion settlement. A blocked deletion remains pending even if
the management Page is closed. If the initiating document is destroyed, IndexedDB serializes any surviving deletion ahead of later opens
for that database. Recovery discovers storage without an automatic retry or a persisted reset marker.

Worker shutdown cancels admitted protected work and outstanding authentication grants. An Identity handle previously admitted to that worker
must be replaced for protected work. Independent metadata access and historical usage timestamps remain available.

## Consumers and subsequent Filesystem integration

Named Filesystems currently manage provider-specific credentials through dedicated Vault Secret entries. Future integration can store a
[qualified Connection reference](../30-subsystems/60-authentication.md#declarative-connection-references) as `connection` and pass it unchanged
to Authenticated Fetch. A missing or null configuration value means the Filesystems Service does not request Vault authentication.

Retiring the Filesystems-specific credential mechanism and addressing Authenticated Fetch transport limitations are separate work. The same selection
and protected execution model is reusable by DataSets, Modules, Pages, and other Services. See [Filesystems](../30-subsystems/130-filesystems.md).

## Alternatives considered

### A. Keep Identities fully inside Vault

Coordinated persistence supports authenticated ownership, atomic cascading removal, and confidential metadata. Ordinary metadata access requires
authentication, limiting independent consumers. Ownership remains limited to Connections. Rejected because an Identity has uses beyond Vault.

### B. Independent Identities with Connections in Vault

Public metadata and independent Identity lifecycle coexist with protected Connection execution. Ownership remains limited to Connections.
This is a viable intermediate architecture with narrower scope than the accepted decision.

### C. Independent Identities with general Vault resource ownership

Independent metadata and selection, consistent ownership, scoped convenience APIs, and reusable authentication selection coexist with centralized
confidential work. This requires cross-database lifecycle coordination, changes to indexes and encrypted formats, and more complex restoration. Accepted.

### D. Public Identity metadata with encrypted claims

Claim confidentiality could vary by need. This splits one entity across storage boundaries and complicates claims editing and lifecycle.
Rejected for the initial architecture. Reconsider if a concrete requirement emerges.

## Consequences

- Identities become available application-wide without Vault authentication. Other Services can select principals independently, and scoped handles
  simplify protected access using a single Vault implementation and reusable Connection providers.
- Vault manages associated and unassociated resources within the existing session. The retired Principal and provider credential architecture
  stays retired. Ownership adds organizational and lifecycle semantics within that session and grants no separate encryption or authorization boundary.
- Identity metadata is stored in cleartext. Separate databases require lifecycle coordination, and Identity deletion may require Vault authentication.
  Independent restoration can create orphans that require deliberate management.
- Resource APIs need precise scope semantics. Storage and encrypted record formats change, with no automatic preservation of existing alpha data.

## Implementation roadmap

1. **Independent Identities Service.** Register the Service and contract, define the entity and metadata operations, add independent IndexedDB
   persistence, and establish Profile admission and foundational lifecycle coordination.
2. **Vault resource ownership.** Add optional ownership of Secrets, Keys, and Certificates. Define scoped naming and indexes, authenticated record
   formats, and protected Vault APIs. Enforce restricted independent Identity deletion for all three collections and drain dependent Vault
   generations before maintenance acquires Identity locks.
3. **Connections decoupling.** Expose Connections as a first-level Vault collection owned by independent Identities. Update worker-side Identity
   validation, request admission, authenticated routing, and restricted deletion across all four resource collections.
4. **Identity convenience APIs and lifecycle.** Add scoped handles and finalize restricted deletion, cross-database coordination, orphan
   administration, and best-effort usage tracking. Phase 2 supplies the initial deletion and maintenance safeguards.
5. **Storage format transition.** Finalize storage and encrypted record versions, worker protocol and compatibility rules, and the explicitly
   authorized alpha reset workflow. No data-preserving migration is required.
6. **Preferences.** Add independent Identity management and ownership-aware Vault management using the existing UI infrastructure.
7. **Profiles, storage lifecycle and synchronization readiness.** Complete Profile lifecycle and diagnostics, invalidate obsolete Identity and
   Vault generations, and support internal, atomic Identity snapshot replacement. Public synchronization is separate work.
8. **Final consolidation and validation.** Remove obsolete APIs and transitional structures. Review repository-wide architectural boundaries,
   security invariants, and regressions.

The phases are sequential. Intermediate checkpoints need not be independently releasable. Ownership and lifecycle operations become production-ready
only once they enforce the applicable coordination and integrity guarantees. Filesystem authentication integration follows as a separate task.

## Non-goals

- Active or default Identity selection, automatic Identity provisioning, remote federation, verified external claims, OAuth, or OpenID Connect.
- Protected Identity claim collections, nested Identities or inheritance, shared resource ownership, or resource ownership reassignment.
- Per-Identity passwords, Passkeys, sessions, or DEKs, independent credential collections, or TOTP and HOTP authenticators.
- Automatic data migration, destructive startup cleanup, or cascading Identity deletion.
- ML-KEM, other new cryptographic algorithms, Argon2id, or DEK rotation.
- Filesystem authentication implementation, Authenticated Fetch transport redesign, unrelated `VaultCore` decomposition, or revival of `x-identity`.

## Related ADRs

- [ADR-0007: Client-side Realm Identity](0007-client-realm-identity.md)
- [ADR-0009: Cooperative IndexedDB Maintenance](0009-cooperative-indexeddb-maintenance.md)
- [ADR-0010: Vault Identities and owned Connections](0010-vault-identities.md)
- [ADR-0011: Application Profiles](0011-profiles.md)
