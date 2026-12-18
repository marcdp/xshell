# Legacy authentication removal audit

This working removal plan uses commit `516bdc32e1bef9081296f0eb81b146b60ff2a50a` as its Phase J baseline.

## A. Executive summary

Phase K can retire the three browser Services in one coordinated change. The legacy Preferences entries, the Cookbook Vault Page, the native server
HTTPS interoperability fixture, and the real Development and Production startup tests still depend on them. The shipped LoginEndpoint, OIDC,
Filesystems and XVault paths already use Accounts or independent APIs.

Three dependencies need attention before deleting files.

1. Remove the reachable legacy UI and configuration roots. The framework eagerly resolves Identities for notification setup. The core `x` module
   advertises both legacy Preferences entries and the manual Identity Provider. The Cookbook discovers the legacy Vault Page from its generated
   file inventory.
2. Keep the shared Connection reference parser and the shared Profile storage machinery. The Accounts Vault reset passes its **writer lock**
   through the existing `maintainStorage` option named `vault`. Removing that priority slot would break active reset behavior. Old-generation
   Profile deletion coordination has a separate cutover decision.
3. Replace legacy entry points in tests that exercise active behavior. In particular, keep the real HTTPS API key, Bearer and HTTP Message
   Signature interoperability assertions when replacing the server test's browser-client fixture.

The service changes are intentionally breaking for external modules and deployment overrides. `authFetch.fetch()` uses native Fetch for omitted,
`undefined`, `null`, or empty Connection references. The legacy callable `authenticatedFetch()` automatically routed across identities when callers
omitted the reference. A mechanical rename can send an unauthenticated request. Accounts and legacy storage are independent. Phase K should leave
existing databases untouched at startup and preserve the ordinary, explicit Profile deletion policy.

## B. Dependency inventory

Runtime paths in this section are relative to [browser resources](../src/DProjects.XShell/Resources/DProjects.XShell/). Test filenames refer to
the [client test project](../test/DProjects.XShell.Client.Test/) unless the repository path is given. Line numbers refer to the baseline above.
Risk marks what Phase K could break if it removes a dependency without the listed action.

### Runtime registrations, consumers, and dynamic resources

| File or component | Legacy dependency | Classification | Required action | Risk |
| --- | --- | --- | --- | --- |
| `xshell/index.jsonc:104–108,158–171` | Registers the `identities`, `vault`, and `authenticatedFetch` singleton IDs with their contracts and ESM implementations. The Vault unlock and manager defaults are null at the framework level. | Reachable in the framework even when an application omits `x-accounts`. | Remove all three registrations with the implementations and contracts. Keep the framework-owned `auth-fetch` **contract** and the optional Accounts module's `authFetch` registration. Update `accounts-contract`, `services-contracts`, `workspace-page` and the production harness. | High |
| `xshell/xshell.js:77–106`, `xshell/services/identities/identities.js:91–130` | Startup resolves Identities after Profile admission for its change subscription. Construction binds the Profile and channel. The registry opens on demand. | Active startup hook. | Delete the explicit Identities resolution. Retain the Profiles, Logger, and ordinary Services startup/disposal order. Accounts has its own lifecycle in `x-accounts/services/accounts/client.js:57–69,128–161`. Keep it optional at framework startup. Check Cookbook startup, Profile admission and `accounts-service.browser`. | High |
| `xshell/services/identities/identities.js:133–280`, `providers.js:3–54`, `resources.js:1–55`, `registry.js:8–19`, `metadata.js`, `generation.js`, `replacement.js:1–35` in the same directory | Metadata CRUD, provider selection, generation-bound read and management handles, pending resource creation, owner removal and restricted/cascade checks. The provider implementation is resolved and loaded at runtime. Resource handles delegate to Vault. `replacement.js` reaches the old registry and coordinator. Its in-tree callers are test fixtures. | Legacy Service reachable via core registration and the manual provider. Replacement helper has test-only consumers. | Remove as one directory after callers and fixtures are replaced. Use Accounts CRUD, worker Providers and scoped resources where equivalent behavior remains required. Do not port legacy storage replacement. See `identities*`, `identity-preferences`, `identity-providers` and Profile tests in section D. | High |
| `xshell/services/vault/vault.js:128–181,210–249,285–313,491–507,607–627`, `worker.js:89–119,169–279`, `core.js`, `protocol.js:8–26,183–274` | Profile-bound client and SharedWorker, dynamic worker URL, encrypted persistent data, unlock/session/settings, record validation, resource CRUD, orphan administration, and Connection routing. Vault also implements the lazy calls from Identity handles and coordinates native storage shutdown. | Reachable through old UI, Identity resources and Authenticated Fetch. Separate from Accounts Vault. | Remove old proxy, worker and internals together. Keep the Accounts counterparts, their protocol and the shared Profile helpers. Replace mixed tests listed in D before dropping the legacy worker fixtures. | High |
| `xshell/services/authenticated-fetch.js:1–31`, `xshell/contracts/authenticated-fetch.json:1–13`, `xshell/services.js:6,134–137` | Exposes a callable DI capability via `serviceForConsumer`. Explicit lookup returns an object. Both delegate to the old `vault.connections.fetch`. | Registered and callable. In-tree executable consumers outside legacy code are tests. The Cookbook call at `10-vault.js:82–86` is a code example. | Remove the adapter and instance contract. Use `authFetch.fetch(input, {connection: ...})` where authenticated routing is intended. Keep `serviceForConsumer` for `xshell/services/logger.js:1,64` and generic Services behavior. | High |
| `x/index.jsonc:55–59,91–108`, `x/providers/identity-manual.js:1–63` | Preferences menu items, manual provider contribution, and legacy Vault unlock/manager Page references. The manual provider opens Identity editing and Connection setup through dynamically resolved Pages. | Reachable through core module composition and Preferences. | Remove both menu entries, both service contributions, and the manual provider. Keep Accounts' built-in manual provider and its Preferences entry. Update `identity-preferences`, `accounts-contract`, `workspace-page` and browser scenarios. | High |
| `x/pages/preferences/identities.js:52–129`, `identities-detail.js:218–237,350–380,460–498`, `identities-remove.js:1–28`, `x/utils/identity.js:1–9,29–36` | List listens for `identities:changed` and invokes providers. Detail lazily resolves Vault, listens for Vault and Identity events, and builds editor URLs dynamically. Removal confirms explicit cascade. Helpers provide manual-scope editing, identity URLs and messages. | Reachable through Preferences and provider navigation. | Remove all three Pages and Identity UI helper. Retain Accounts list/detail/removal and provider ownership behavior. Do not discard equivalent stale-editor, read-only and cascade coverage in Accounts. | High |
| `x/pages/preferences/vault.js:134–145,173–213,237–282`, `vault-unlock.js:67–139`, `vault-password.js`, `vault-passkey.js` | Vault manager subscribes to legacy events, inventories resources/passkeys and opens editors by name. Unlock, password and passkey Pages use the old singleton. | Reachable via menu, configured unlock, and dynamic editor links. | Remove these Pages when deleting old service options and links. Keep Accounts Vault, its Pages, and `x/utils/format.js` for the shared session-duration formatting. See `vault-page`, `vault-unlock-page`, `vault-password-page`, `vault-passkey-page` and Accounts browser coverage. | High |
| `x/pages/preferences/vault-{secret,key,certificate,connection}.js` imports and controllers plus `x/utils/vault.js:1–44` | Editors resolve legacy owners and call legacy resource APIs through manual management, Vault and Identity generation checks, revision preconditions and Connection diagnostics. | Reachable through manager and owner detail even without literal imports from the manager. | Remove the four Pages and helper after production/UI tests are switched. Preserve Accounts editors and corresponding protected workflows. Test filenames mirror the old Page names. | High |
| `x-demo/pages/90-advanced/10-vault.js:17–107,123–251`, `x-demo/index.jsonc:17–29,36–60`, `xshell/services/menus.js:326–340,422–502` | A runnable sample reads Secrets from legacy Identity handles, shows Vault status and opens/locks the legacy Vault. Embedded code mentions the legacy callable Fetch. `cookbook` uses `sources: [{source:"/pages"}]`, so the sample appears from generated metadata. | Reachable in Development and packaged Cookbook. | Remove the legacy sample. Keep `pages/90-advanced/11-accounts.js:10–22,45–68` as the existing Accounts example and `10-queries.js` as a separate sample. Confirm the generated Advanced menu contains Accounts and Queries without the old Vault item. | High |
| `x/pages/preferences/profiles.js:8,165`, `x/pages/preferences/storage.js:142–159` | Profile display text mentions Vault. Storage dynamically invokes the shared Profile-specific IndexedDB inspection, which has an old Identity barrier. | Active shared UI. | Clarify Accounts Vault text where relevant. Keep Profile and Storage Pages, exact owner grouping, readonly inspection, and cancellation. Handle the historical branch in the next table. | High |

### Shared code, configuration, Profiles, and packaging

| File or component | Legacy dependency | Classification | Required action | Risk |
| --- | --- | --- | --- | --- |
| `xshell/utils/connection.js:1–20`, `xshell/services/vault/connections/transport.js:1`, `x-accounts/services/auth-fetch.js:24–42`, `x-filesystem/utils/connection-reference.js:1–9` | One file exports both `parseConnectionReference` for Identity routing and `parseAccountConnectionReference` for Accounts. Accounts and Filesystems use generated framework ESM references. | Shared, with one removable export. | Remove only the legacy export after its consumers disappear. Keep the path and Account parser, lowercase-slug validation, and resolver-based imports. Keep `xshell/utils/slugs.js`. Verify `auth-fetch`, `x-filesystem`, and real packed filesystem authentication. | High |
| `xshell/utils/storage-maintenance.js:4–37,39–109`, `xshell/utils/identity.js:1–23`, `xshell/services/identities/{generation,registry,replacement}.js` | Identity replacement uses `requireIdentityMaintenance`, `maintainIdentityStorage`, and legacy transaction/lifecycle/provisioning locks. Profile delete uses `profileStorageBarriers` and additionally admits an Accounts database lock. Generic maintenance sends `prepare`, verifies an exclusive pending lock, waits for draining and awaits native deletion. | Mixed ownership. Legacy Identity-only replacement can go. Old-generation admission during Profile deletion is conditional. | Remove Identity-only replacement and its admission map/helper. Keep `useStorage`, used by `xshell/services/preferences/preferences.js:98–101`, as well as discovery, deletion and cooperative maintenance. Apply the cutover decision in H before removing old Vault/Identity Profile lock priorities and `utils/identity.js`. Keep the Accounts lock. | High |
| `x-accounts/services/accounts/vault/reset.js:40–69`, `x-accounts/services/accounts/generation.js:7–58,125–154`, `x-accounts/services/accounts/worker.js:191–247` | Accounts reset passes `{vault:writerLockName(name)}` to generic `maintainStorage`. Accounts peers and the worker also watch the database or writer lock for maintenance. | Active, despite the option's legacy spelling. | Preserve explicit writer-lock priority and the worker drain before storage is cleared. If Phase K renames the generic lock argument, update the Accounts reset call in the same change. A blind deletion of the `vault` option or a change to lock order is unsafe. Keep `accounts-storage.browser` and `accounts-vault.browser`. | High |
| `xshell/services/profiles/profiles.js:111–121,184–229`, `xshell/utils/storage-discovery.js:1–26`, `xshell/utils/storage-names.js:8–39` | Profile removal discovers databases by exact namespace, including existing Identity/Vault names. It verifies the catalog again and removes the Profile's OPFS folder, selections and owned stores under maintenance admission. | Active, generic ownership. | Keep catalog discovery, Profile-incarnation checks, pending-removal/retry and exact namespace handling. Existing legacy databases may still be discovered and removed by an explicit deletion of their owning Profile. They need no schema migration, startup delete, or name-based exclusion. Keep cross-mount, Default, absent and blocked-store tests. | High |
| `xshell/utils/storage-estimation.js:135–166,198–209`, `xshell/services/profiles/storage.js:1–19`, `x/pages/preferences/storage.js:151` | Storage estimation and diagnostics use a special readonly barrier for legacy Identities. The measured data remains readonly and generic. `estimateIndexedDBSize` has the `identityDatabase` option. Current runtime uses `estimateProfileIndexedDBSize`. | Mixed ownership. Identity-only coordination is conditional. General inspection remains active. | Retain exact discovery, size estimation, bounded readonly scans, maintenance cancellation and unknown database reporting. Drop only the legacy-specific inspection branch and parameter when old generations no longer require them. Preserve Accounts confidentiality and avoid presenting raw record contents. | Medium |
| `xshell/bootstrap/index.js:1248–1304`, `AGENTS.md:98–101` | Tracks authored Identity Provider IDs, rejects duplicate owners, and admits deployment options-only changes to existing owners. This is separate from generic module composition, protected metadata and mount/resource string normalization. | Active logic dedicated to the old registry. | Remove the legacy checks and update the corresponding AGENTS.md instruction. Keep the generated metadata/resolver/worker mapping checks and ordinary merge semantics. Accounts has separate provider validation in `x-accounts/services/accounts/providers/registry.js:8–69`. There is no equivalent bootstrap-level Accounts ownership rule at this baseline. Apply any new Accounts ownership policy separately. | High |
| `src/DProjects.XShell/Services/XShellConfigurationContributions.cs:66–77,163–178`, `Services/BootstrapFilesBuilder.cs:70–84`, `Middlewares/AppMiddleware.cs`, `Services/Modules/NamedBootstrap.cs:41–45` | Native contribution composition protects the legacy provider path `services.identities.options.providers` for handler-published registrations. The same application startup validation is used for AppMiddleware and named Bootstrap rendering. | Active validation hook. No shipped auth handler publishes a legacy browser provider. | Remove only `ProtectIdentityProviders`, its invocation and its legacy-specific test. Retain native handler contributions, generic conflict detection, explicit settings precedence, and generated metadata protection. The host need not interpret client Provider options. | High |
| `xshell/schemas/config.schema.json`, `service.schema.json:1–7`, `contract.schema.json`, `xshell/services.js:93–184,514–551`, `xshell/services/contracts.js` | Configuration and contract schemas are generic. The legacy Identity Provider option schema lives in its implementation. Contract inventory is derived from module files. | Generic infrastructure and a removable implementation schema. | Keep schemas/loader/diagnostics. Remove the three old contract files and verify discovery in newly generated inventory. Service setup validates configured implementations before construction, so remove provider and Vault contributions as well as root registrations to avoid dangling configuration. | High |
| `src/DProjects.XShell/Middlewares/DevRepositoryMiddleware.cs:85–98`, `Services/Modules/DescriptorInventory.cs:14–25`, `Services/Packaging/PackageBuilder.cs:59–126,520–542`, `xshell/bootstrap/index.js:1436–1479`, `xshell/bootstrap/sw.js` | Dev catalogs and Pack enumerate files. Generated contracts, resolver rules, physical inventories and immutable archive identity reflect the selected files. | Active, generic. The framework ships the legacy resources inside its module archive. Individual publication is used for framework Bootstrap files. | Keep Pack, descriptors, loader/Resolver, Bootstrap and Service Worker mapping logic. Remove source files and repack framework, `x`, demo and affected docs into new immutable generations. Verify emitted inventories, archives and imports. Preserve hashes, SRI, `/_assets`, framework Bootstraps and existing publication behavior. | High |
| `config/server.demo.jsonc:72–77,219–248`, `config/server.auth.jsonc:4–10`, `config/schemas/server.schema.json:66,270–292`, `src/DProjects.XShell/Services/Auth/IdentityStore/` and `Endpoints/MeEndpoint.cs:65–75` | `auth.identityStore.options.identities` names server principals. The demo's authored browser provider is `xshell.services.accounts.options.providers` using `x-accounts-login`. | Independent server auth and current demo setup. | Keep server identities, schemas, credentials, server ports, login/refresh, Me, Auth and endpoint authorization. Client fixture references in server tests must move. Keep production server code and wire formats. | High |

### Public behavior and events

The old contracts are separate from implementation option schemas. `identities.json:927–1085` describes generation admission, Provider discovery,
CRUD and immutable UUID handles. Its earlier type definitions describe scoped Secrets, Keys, Certificates and Connections. `vault.json:266–480`
describes singleton readiness, session, password, passkey, reset, global Connection selection/testing and orphan administration. The live
validation is in the owning JS implementations and the generic Service contract validator. Accounts defines its own handle and Vault surfaces in
`x-accounts/contracts/accounts.json:1102–1679`.

| Legacy signal and publisher | Reachable subscribers or effects | Phase K mapping |
| --- | --- | --- |
| `identities:changed` from `xshell/services/identities/registry.js:8–19` and `identities.js:107–113,307–314`, including the scoped cross-tab channel | `x/pages/preferences/identities.js:56`, `identities-detail.js:228`, `vault.js:144`and several native Profile and Identity tests | Retire the channel and Bus event with the Service. Keep `accounts:changed` and existing Accounts cross-document refresh. Its IDs refer to Account UUIDs. |
| `vault:changed` from `xshell/services/vault/protocol.js:23`, forwarded in `vault.js:491–507` | `x/pages/preferences/vault.js:142`, `identities-detail.js:229–232`and old resource and Connection tests | Keep `accounts:resources-changed` for current resources and passkeys. Its ownership and payload belong to the Accounts contract. |
| `vault:status-changed`, `vault:settings-changed` from `protocol.js:22–24` and `vault.js:607–627` | Legacy Vault manager, Identity detail and demo at `10-vault.js:182–203`. The current Filesystem editor subscribes to `accounts:vault-status-changed` at `filesystems-detail.js:140`. | Remove old signals with their UI. Keep Accounts status/settings signals, unlock and fixed session deadline behavior. |
| `vault:generation-invalidated`, `vault:reset-changed` from `protocol.js:25–26` and `vault.js:203–282,343–354`, plus generation/session AbortSignals in old resource editors | Old Vault Page reset/reauth flows and legacy tests. Editors bind to their owning generation. | Retire with the legacy proxy. Preserve `accounts:vault-generation-invalidated`, `accounts:reset-changed`, `accounts:generation-invalidated` and active session signals. Keep tests for closing stale editors, canceled writes and uncertain mutation outcomes. |

Avoid carrying over legacy-only behavior as an implicit Accounts requirement. In particular, global auto-routing across owners, callable
injection, orphan administration, and Identity-only storage replacement have no like-for-like Accounts public API. The supported equivalents are
an explicit Account or Account/Connection route, the instance method `authFetch.fetch`, Accounts pending-resource rollback, and normal Profile
lifecycle. For manual resource writes use `accounts.manage(id, {edit:{collection, method, args}}, {provider:"manual", signal})`. An ordinary
Account handle is a read/use capability. An Accounts Vault reset clears supported Vault resources and authentication registrations while
preserving published Account metadata.

## C. Deletion inventory

### Confirmed removals in the coordinated Phase K change

Paths below are relative to the browser resources root. Remove their tests or change dependent fixtures in the same commit, as specified in D.

| Files or registrations | Confirmed removal |
| --- | --- |
| `xshell/index.jsonc` and `xshell/xshell.js` | Three legacy registrations and the eager Identities resolution. Keep `xshell/contracts/auth-fetch.json`. |
| `xshell/contracts/{identities,vault,authenticated-fetch}.json` and `xshell/services/authenticated-fetch.js` | Old registry/resource schema, Vault/admin schema and callable adapter. The generic contract validator and generic DI adapter remain. |
| `xshell/services/identities/` | `identities.js`, `generation.js`, `metadata.js`, `providers.js`, `registry.js`, `replacement.js`, `resources.js`. |
| `xshell/services/vault/` | `authentication.js`, `core.js`, `crypto.js`, `ml-dsa.js`, `password-kdf.js`, `protocol.js`, `reset.js`, `storage-schema.js`, `storage.js`, `vault.js`, `worker.js`. Under `connections/`, remove `options.js`, `realm.js`, `registry.js`, `signature.js`, `transport.js`, and `providers/http-{api-key,authorization,basic,bearer,digest,signature}.js`. Crypto, KDF, passkey and transport implementations under `x-accounts` are separate copies in active use. |
| `x/index.jsonc`, `x/providers/identity-manual.js`, `x/utils/{identity,vault}.js` | Remove the two Preferences items, the two legacy service contributions, the manual Identity Provider and the two UI-only helpers. Keep shared icons and formatting. |
| `x/pages/preferences/` | `identities.js`, `identities-detail.js`, `identities-remove.js`, `vault.js`, `vault-unlock.js`, `vault-password.js`, `vault-passkey.js`, `vault-secret.js`, `vault-key.js`, `vault-certificate.js`, `vault-connection.js`. Keep Accounts-owned Pages under their separate module. |
| `x-demo/pages/90-advanced/10-vault.js` | Retire the legacy example and keep the existing Accounts demo. File-derived navigation drops the entry after regeneration. |
| `xshell/bootstrap/index.js`, `src/DProjects.XShell/Services/XShellConfigurationContributions.cs` | Remove the old provider-ownership branches after the registered provider is gone. Keep generic configuration validation and composition. |
| `xshell/utils/connection.js` | Remove `parseConnectionReference` only. Keep the module path and current Account export. |
| `xshell/utils/storage-maintenance.js` | Remove the Identity snapshot replacement admission helper/map. Keep `useStorage` for Preferences, generic maintenance, the Accounts writer lock priority, and Profile deletion. |

### Conditional removals and retained history

- `xshell/utils/identity.js` is legacy by purpose but still imported by shared Profile maintenance for old-generation lock names. Remove it with
  the legacy Profile lock branch only after the cutover condition in H is satisfied. Keep any generic disposal or storage code it shares with
  active callers.
- In `xshell/utils/storage-estimation.js`, remove Identity-specific coordination only when the older client case is out of scope. Keep generic
  storage diagnostics and exact database discovery. The `identityDatabase` option on `estimateIndexedDBSize` has no shipped caller that enables
  it. Recheck internal test and external consumer scope before deleting the option.
- Keep the URL of each retired canonical Identity and Vault page, with the anchors used by ADRs, as explicitly historical/retirement
  documentation. Remove active instructions for the old APIs. No ADR decision changes are needed.
- Package regeneration removes the files from the **new** selected inventories. It does not imply a source-time purge of historic archives,
  caches, or browser databases. Existing artifact retention and Profile deletion policies own those lifetimes.

## D. Required updates

### Active consumers and configuration

- Remove all three framework Service IDs and core-only contributions together. Core-only applications should still start with `xshell` and `x`
  without being forced to install Accounts. Applications using account workflows must select `x-accounts` or another module that depends on it.
- Replace legacy external browser overrides of `xshell.services.identities.options.providers` with the Accounts Provider contract and
  registrations under `xshell.services.accounts.options.providers`. Document this as a deployment breaking change. The document/SharedWorker
  boundary and provider `page` option differ, so renaming keys alone cannot adapt a third-party provider. A stale deployment that reintroduces an
  old service configuration can fail Service loading when its contract or implementation has been removed. No legacy browser provider override
  appears in checked-in runnable server configurations.
- Leave the Accounts registration, the demo's **Accounts Login** contribution, OIDC deployment registration and LoginEndpoint/MeEndpoint host
  contracts intact. On the Filesystem side update only stale wording, such as `x-filesystem/contracts/filesystems.json:95` referring to
  “Referenced Identities”. Review `services/filesystems.js:8–12,315–316,413,639` for accurate Accounts Vault messages. The `vault-` error prefix
  remains in the current Accounts contract and is used by Filesystems error sanitization.
- Keep `x/pages/preferences/profiles.js` and `storage.js` active. For navigation smoke tests, choose a surviving unrelated Preferences Page, such
  as Appearance, when moving away from Accounts. This preserves lifecycle coverage without substituting a legacy URL alias.

### Client tests and fixtures

Paths here are relative to the client test project. **Replace** means a supported behavior needs its equivalent test before removing the old
harness. **Update** means retain the unaffected assertions and change only the fixture or expectations. **Remove** means the legacy API itself is
the subject.

| Test or fixture | Classification | Phase K action and coverage to preserve |
| --- | --- | --- |
| `identities.test.mjs:18–187`, `identity-preferences.test.mjs:115–555`, `identity-providers.test.mjs:10–69`, `identities.browser.test.mjs:90–1310` | Remove legacy cases, replace retained behavior | Retire Identity-only generation/replacement/owner access, former provider options and legacy UI tests. Preserve cross-tab changes, revision conflicts, pending publication/rollback, removed Profile rejection, same-name isolation, and restricted/cascade deletion through `accounts-storage.browser`, `accounts-service.browser`, `accounts-vault.browser`, `accounts-preferences-providers` and the packed Accounts UI. The Firefox Identity test currently contributes native multi-tab and lifecycle coverage. Preserve its relevant behavior with Accounts before retiring it as described below. |
| `vault-page.test.mjs`, `vault-unlock-page.test.mjs`, `vault-password-page.test.mjs`, `vault-passkey-page.test.mjs`, `vault-secret-page.test.mjs`, `vault-key-page.test.mjs`, `vault-certificate-page.test.mjs`, `vault-connection-page.test.mjs` | Remove legacy Page tests | Keep equivalent Accounts UI coverage for password/passkey fallback, session settings, cancellation and stale confirmed writes, hidden credentials after lock, read-only Provider-owned records, and Connection test diagnostics. `helpers/production-runtime.mjs:2053–2550` already exercises the Accounts pages, including reset, partial inventory/read failure and editor lifecycle. |
| `vault.test.mjs`, `vault.browser.test.mjs`, `vault-protocol.test.mjs`, `vault-password-kdf.test.mjs` | Remove legacy protocol/persistence tests, replace retained security behavior | Drop wire-format/version, old record schema, verified-orphan UI, and reset-by-deleting-legacy-database cases. Audit KDF metadata/work bounds and finite legacy-format fixtures for vectors still matching the Accounts KDF, without promising migration of old records. Use current Accounts tests for native password/Passkey PRF, DEK preservation on password change, pending reset, generation retirement, no replay, protected resources and worker lock/drain. Move a still-relevant vector to the Accounts implementation if its coverage would otherwise be lost. |
| `vault-connections.test.mjs:85–2940` | Replace retained transport/security coverage, remove retired global routing cases | Port reusable vectors and assertions to the actual Accounts providers/transport. Inventory includes exact request target and realm rules, credential formats, HTTP Digest RFC vector (2251–2380), C2SP RFC 9421 vectors (1958 onward), ML-DSA and ECDSA/HMAC, guarded streaming and cancellation, replay/redirect protection, test-result revision and credential/last-used behavior, and Bearer refresh. Keep present `auth-fetch.test.mjs`, Accounts Vault Connection tests and real LoginEndpoint refresh. Digest and Signature still need equivalent vector tests. Discard tests specific to global legacy owner selection and old persistence. |
| `benchmark-vault-routing.mjs:4–38,74–161`, `fixtures/identity-provider.mjs:1–44`, `fixtures/vault.mjs:389–445` | Remove after consumer updates | Benchmark exercises old owner maps and deletion. The Identity Provider adapter uses old wire options and the Vault fixture imports both removed Services, including `accessIdentityResource`. Detach production, Profile and server helpers first. Preserve a reusable fixture capability only if an active test still calls it after the switch. Update retired benchmark references in historical-facing docs. |
| `accounts-contract.test.mjs:74–168`, `accounts-service.browser.test.mjs:69–240`, `accounts-vault.browser.test.mjs:621–716` | Update assertions, keep suites | Remove coexistence requirements in the contract fixture and assert the former service/contract/menu entries are absent. Keep the framework-owned current `auth-fetch` contract order and Accounts' optional module behavior. Keep the worker assertions that deny out-of-scope writes. Preserve seeded legacy-db untouched-by-Accounts-reset checks as storage isolation tests, without importing legacy Service implementations. |
| `bootstrap-composition.test.mjs:210–249`, `config-cache-mode.test.mjs:20–25,83–98` | Remove legacy rule cases, update generic schema fixture | Drop the Identity Provider ownership test pair, including its module duplicate check near `identity-providers.test.mjs:10`. Keep generated-field protection, independent module contributions, ordinary merge order and URL normalization tests. Swap the Vault service sample in the cache-mode/config test for a current service while retaining permissive generic service options and rejection of obsolete service declarations. |
| `services-contracts.test.mjs:6–7,438–477`, `page-component-scopes.test.mjs:4,97–108,161–244`, `command-scopes.test.mjs:10,86` | Update mixed-purpose tests | Remove legacy Authenticated Fetch contract/facade-specific assertions. Preserve option/instance validation, contextual lookup and Page/Component independent scope/disposal. Use an existing Logger consumer-adaptation path or the suite's generic contextual fixture for callable adapter coverage. Keep the current Auth Fetch contract and tests and the generic `serviceForConsumer` symbol. |
| `dynamic-editors.browser.test.mjs:8,186–207`, `contract-detail.test.mjs:11,224–250`, `me-client.test.mjs:4,12–34` | Update imports and fixtures, keep tests | Swap the old Connection registry schema for the Accounts one in the dynamic editor test. Use `accounts.json` and its nested Vault facade to exercise contract inspection, or keep a small synthetic contract for the generic UI shape. Compare the Me client with the Accounts Bearer provider's token schema. Preserve dynamic readiness/keyboard, generic service diagnostics and Me response validation. |
| `areas-navigation.test.mjs:137–168`, `workspace-page.test.mjs:140–200`, `urls.test.mjs:23–61`, `profiles.test.mjs:300–359` | Update legacy routes, keep generic tests | Swap old Vault Page route samples for Accounts or another live Page, and keep both exact route and unresolved-page assertions. Remove assertions that Workspace exposes the old menu and Service. Storage-name samples can remain as historical namespace/escapes fixtures, or use Accounts where the name itself is immaterial. Preserve mount collision and historical log ownership tests. |
| `profiles.browser.test.mjs:11–69,211–503,694–709,1324–1369,1724–1815` | Replace legacy fixture entry points, keep Profile coverage | Switch mounted fixture data to Accounts for worker/credential isolation, late admission, concurrent tab cleanup and protected-resource scenarios. Retire the Identity-only replacement/browser handshake portions. Retain the old Default Preferences/log checks at 694–709 separately from opening an old Vault. Preserve exact measurement/ownership tests by seeding Accounts and, where useful, inert old databases. Keep unrelated Profile failures, registry reuse/estimates, BFCache/select, OPFS and background storage scenarios. |
| `auth-fetch.test.mjs`, `login-{module,page,account-provider}.test.mjs`, `login-{page,accounts}.browser.test.mjs`, `authentication-challenge-{schema.test,browser.test}.mjs`, `oidc-identity.test.mjs` | Keep | These tests exercise current Accounts or generic login forms. The OIDC filename and references to server identity claims are not legacy client dependencies. Keep worker transport admission in Development and packaged Production, verified token/provisioning, and LoginEndpoint password/refresh/reauth and mutation outcomes. |
| `x-filesystem.test.mjs`, `x-filesystem-preferences-page.test.mjs`, `filesystem-editor-session.test.mjs`, `xvault*.test.mjs`, `fixtures/xvault/`, `pack-descriptors.test.mjs:335–381` | Keep | Existing Accounts-bound HTTP provider/registration tests, filtered editor lifecycle and encryption tests, real Python/JS interoperability, and both login package fixtures remain applicable. Names such as `/vault.json.aes` identify encrypted documents. Keep `documentation.test.mjs` and all generic schema/contract coverage. |

### Native tests, browser harness, and CI

| Entry point | Classification | Required action |
| --- | --- | --- |
| `test/DProjects.XShell.Test/ServerSecurityTests.cs:427–503` and `helpers/server-security.mjs:1–102` | Replace client fixture, keep native interoperability | The test starts the native host over TLS for both direct credentials and configured identity-store credentials. The Node helper provisions through the old Identities and mock worker/storage fixture and sends requests through old Authenticated Fetch. Use the existing real Accounts browser host pattern or an Accounts worker-aware fixture with the same native server, then create a manual Account, provision scoped Connections, and use explicit Account references. Preserve API key, Bearer, ECDSA/HMAC HTTP Message Signature, wrong route/realm, body integrity, server principal and authorization checks. Do not retain the legacy worker to support this test. Keep all other native auth tests, including identity-store, LoginEndpoint, MeEndpoint, JWT and policy tests. |
| `test/DProjects.XShell.Test/MiddlewareXShellConfigurationTests.cs:303–321` | Remove legacy test case | Remove only the test for the legacy handler-published provider path. Keep application precedence, array merge, conflict/rejection and handler fragment tests. |
| `test/DProjects.XShell.Test/ProductionRuntimeTests.cs:18–95`, `helpers/production-runtime.mjs:275–288,665–758,786–799,871–889,1090–1519,1620–1799` | Replace runtime probes, update harness | Remove old asset assertions and Identity/Vault-specific setup from the shared harness. Rehome saved resource/protected editor and authentication flows in existing Accounts scenarios. `identity-preferences` and `identity-preferences-firefox` are dispatched at 4414–4417. Retire the legacy cases. Keep Firefox packed executable integrity and its separate Bootstrap scenario. For Firefox Accounts smoke, see H. |
| `helpers/production-runtime.mjs:1906–1989,2053–2550,2628–2889` | Update supported Accounts and hosted Development flows | Remove `verifyAccountsCookbook`'s legacy parallel owner/worker and the checks for old menu entries/reset isolation against a live old Vault. Keep Accounts authentication, scoped fetching, reset-to-same-inventory, recoverable load errors, protected editor generation, and standalone Accounts Vault Page. Change old Page navigation used to unload Accounts to a still-supported Page. Replace `verifyVault`, `verifyVaultPreferences`, `verifyConnectionPreferences` and the `authenticated-fetch.js` response assertion in hosted Development with current Accounts coverage where still required. |
| `helpers/production-runtime.mjs:4149–4262,4378–4446,4495–4702` | Update Production startup and Profile scenarios | `runSite` asserts old config and virtual assets, then exercises the legacy worker. Substitute current `authFetch` and an Accounts worker probe where an authenticated workload is part of the scenario. Keep first-load, mount, integrity, catalog and ZIP/cache assertions. `verifyConcurrentProfiles` counts legacy workers and asserts old DB names and restrictions. Use Accounts worker URLs, Account databases/handles and current restricted-removal results, while keeping independent Profile composition, different catalogs, and one Service Worker. The already migrated `verifyPackedFilesystemAuthentication` (971–1088) stays. The native method name at `ProductionRuntimeTests.cs:91–95` can describe Accounts Connection references once its active behavior is confirmed. |
| `test/DProjects.XShell.Test/PackTests.cs`, `AppMiddlewareTests.cs`, `DevRepositoryMiddlewareTests.cs`, `BootstrapFilesBuilderTests.cs`, plus `pack-descriptors.test.mjs` | Keep, add absence checks to an existing artifact fixture | Do not remove generic package identity cases because they use the word “identity.” Verify selected framework/core/demo inventories and archives exclude removed files and retain Accounts contracts, worker assets, Authentication Pages, OIDC callback/vendor assets and XVault filter assets. |
| `.github/workflows/server-authentication.yml:35–60`, `.github/workflows/xvault-interop.yml:16–36`, `.github/workflows/ci.yml.old` | Keep active workflows, update server client test execution if needed | The Windows/Linux server workflow invokes `ServerSecurityTests` and the Node config tests. If the replacement interoperability fixture needs Chromium, provision it on both runners or add the equivalent fixture to a required native browser job. Require the replacement interoperability cases to execute. The separate XVault workflow pins the Python checkout and runs all XVault tests. `ci.yml.old` is inactive. |

### Canonical documentation and repository guidance

Paths below are relative to [canonical documentation](../src/DProjects.XShell/Resources/DProjects.XShell/xshell-docs/pages/), except for
AGENTS.md. Keep the existing tree and section indexes.

| File and baseline lines | Classification | Phase K action |
| --- | --- | --- |
| `index.md:28–29`, `30-subsystems/index.md:12–16` | Replace current entry points | Lead with Accounts, Accounts Vault and Auth Fetch. Keep links for any retained historical siblings. |
| `30-subsystems/70-identity.md` and `100-vault.md` | Retire active references, keep historical URLs | Replace active legacy Service instructions with a retirement summary and links to `105-accounts.md` plus current authentication guidance. Keep the headings/anchors referenced by surviving ADRs, including `legacy-registrations`, `storage-and-privacy`, `scoped-vault-resources`, `release-validation`, `providers-and-realms`, `browser-local-boundary`, `vault-storage` and `resetting-the-vault`. Preserve frequently linked anchors such as `connections` and `vault-pages` where practical. The historical reset anchor should describe its retired semantics and point to Accounts Vault reset. |
| `30-subsystems/60-authentication.md:3–129,323–329` | Replace legacy examples and policy claims | Update callable examples and automatic routing table to use explicit `authFetch.fetch` and named Account references. Explain explicit unlock and Account-scoped operations, supported provider types and current error/transport semantics against Accounts. Preserve the active LoginEndpoint, Login Account Provider, challenge validation and form sections at 130–322 and the OIDC link. Move applicable Signature/Digest guidance into the active model or link to its existing current home. |
| `30-subsystems/65-server-authentication.md:4–5,53,983,1196` | Update client-side links and request example | Keep native IdentityStore data models, protocol definitions and endpoint examples. Point Connection guidance, signature-profile anchors and signed requests at the retained Accounts API. Keep client/server authentication responsibilities separate. |
| `30-subsystems/105-accounts.md:43–48,175–end`, `110-preferences.md:3–4,116–117` | Update coexistence and UI | Remove coexistence claims after runtime removal. Direct credentials and resources to Accounts Preferences and Accounts Vault. Keep the worker's generation agreement, lock/reset, Provider ownership and Auth Fetch guidance. |
| `30-subsystems/170-profiles.md:3–6,121–155,168–188,199–201,239–282` | Update storage and lifecycle | Describe the `xshell-accounts` namespace, Accounts Vault reset retaining Account metadata, protected resource/session boundaries, and exact Profile deletion. Distinguish discoverable historical databases from live Accounts stores. Match the retained cutover coordination. |
| `30-subsystems/160-backup.md:6–20` | Mark old format guidance historical | Keep the distinction between historical encrypted archives and the current storage contract. Remove active instructions that rely on the internal Identity replacement capability. Avoid implying that Accounts import/export, migration, or synchronization exists. |
| `30-subsystems/130-filesystems.md:109–112,161–174,315–327`, `140-search.md:166`, `150-logging.md:138,296`, `30-dialogs.md:7–8` | Mostly current or generic | Qualify stale consumer wording as Accounts Vault and replace the old Dialog/Vault startup description with the current Accounts unlock workflow. Keep current Filesystem `authFetch` examples, secret-avoidance guidance, generic dialog semantics and Logger consumer adaptation. Keep ordinary storage/search identity terminology and category labels. |
| `10-architecture/100-services.md:33,183–217,268,533–546`, `20-configuration.md:215–217`, `AGENTS.md:98–101` | Update startup, DI and policy | Remove eager Identities setup, the old singleton list and callable Authenticated Fetch examples. Document current Accounts and ordinary service resolution while retaining Logger-backed consumer adaptation. Remove the retired ownership rule from active configuration guidance after both validators change. Keep generic merge and protected framework/repository metadata. |
| `40-extensions/x-oidc.md:66–68,113`, `40-extensions/xvault.md` | Keep current functionality | Update the OIDC upgrade note to reflect retirement and new enrollment if needed. Keep registration, actual callback assets, worker verification and optional provisioning. XVault documentation and its Python interoperability description remain in scope for preservation. |
| `60-adr/0007`, `0009`, `0010`, `0011`, `0013`, `0014`, `0015`, `0022`, and the ADR index | Keep historical decisions | Retain numbers and decisions. Keep existing linked paths/anchors valid. Examples include ADR-0009:5–6, ADR-0010:39, ADR-0013:32,141,159,234,302,362–364 and ADR-0014:23–28. The other broad hits in ADR-0006, -0012 and -0019 concern repository, chart and packaging identities. |

## E. Preservation list

- `x-accounts`, its worker, Profile admission, built-in manual Account Provider, Account/Accounts Vault Pages and all scoped Secrets, Keys,
  Certificates, Connections and Passkeys. Keep independent database ownership, pending reservation recovery, restricted/cascade deletion, session
  revocation and indeterminate-operation behavior. Accounts reset retains published Account metadata.
- `x-accounts-login`, `x-accounts-login-oidc`, their Providers and Pages, and OIDC callback/vendor resources. Preserve real
  LoginEndpoint/MeEndpoint authorization and refresh, OIDC discovery and verification, popup/state/nonce/PKCE, and provisioning behavior. OIDC
  worker HTTPS/Development generation checks remain as implemented.
- `authFetch` and `xshell/contracts/auth-fetch.json`. Preserve native Fetch for absent references and explicit scoped selection for authenticated
  transport. Preserve `xshell/utils/connection.js` and current Account reference parsing, plus `xshell/services.js` generic scopes,
  `serviceForConsumer`, Logger, contracts, DI and diagnostic views.
- `x-filesystem` and all providers, editor and filter infrastructure. Its module depends on `x-accounts` at `x-filesystem/index.jsonc:10–12`.
  Named HTTP transport uses `authFetch` at `services/filesystems.js:552–564`. Direct HTTP provider transport uses it at
  `providers/filesystem-http.js:84`. The detail Page uses `accounts.vault`, current events, and current Account and Connection editors at
  `pages/preferences/filesystems-detail.js:97–98,139–145,231–325`. Keep required/optional/none routing rules and the authenticated HTTP
  prohibition on native read URLs.
- **`x-vault`** in full. At `x-vault/index.jsonc:9–26` it depends on Filesystems and contributes the `xvault` Service and Filesystems content
  filter. `services/xvault.js:1–4` uses its own format handlers and V1/V2 crypto, and `js/crypto/base.js:1–2` uses its own Argon2 vendor.
  `providers/filter-filesystem-xvault.js:23–59` resolves `dialog` and `xvault` for file password prompts and holds an editing context. Keep
  filters, format handlers, vendor files, markers, documentation and Python fixture/CI workflow. A file can use both XVault editing and an
  Accounts-authenticated Filesystem transport.
- Profiles and the shared storage namespace/discovery/estimation/maintenance, Profile startup and incarnation, isolation by mount and Profile,
  active operation drain, OPFS, logs, settings and optional module data. Keep `x/pages/preferences/storage.js` and shared UI resources including
  `x/utils/format.js`, Connection icons, `x-passkey`, `x-lock` and `x-profile`.
- ASP.NET Core auth, configured IdentityStore, API key/Basic/Bearer/Message Signature handlers, JWT, host authorization, login challenges,
  endpoints and their test coverage. `Services/Auth/Authentication/ApiKeyAuthentication.cs:137` describes a wire format shared with current
  Accounts, even though its comment names Vault.
- Module packaging, resolver rules, emitted inventories, generic schemas and dynamic discovery. Keep generic uses of identity in module/package
  generation, charts, lists, search, URLs, Stores and Diagnostics. Screens and files using the word “vault” are deletable only if owned by the
  retired Service.

## F. Dependency-safe execution order

1. **Prepare the runtime verification gates.** Convert the HTTPS server interoperability client and shared browser harness to Accounts. Keep the
   current runner's active coverage, including Development and packed Production, profile isolation, and executable Bootstrap integrity in Chrome
   and Firefox. Cover Digest and signature vectors through Accounts before removing the old suites. Update the mixed fixtures and the negative
   assertions for legacy Service IDs, URLs and menus.
2. **Separate shared utilities from legacy features.** Remove the old Connection parser export only after its consumers are gone. Isolate
   Identity-only replacement maintenance from generic storage coordination. Preserve Accounts reset writer-lock priority and the Profile's exact
   database/OPFS lifecycle throughout. Apply the mixed-generation decision in H when removing old lock branches.
3. **Remove authored registrations and reachable entry points together.** Remove the framework singleton definitions, eager Identities startup
   hook, `x` provider/menu/Vault contributions and legacy browser/native provider validation. Remove the legacy UI Pages and demo, with no alias.
   Keep Accounts optional and keep `auth-fetch` contract discovery.
4. **Delete old implementations, contracts, and exclusive test infrastructure.** Apply the concrete inventory in C. Remove or replace all
   imports, runtime URL references and fixture probes identified in D. Leave external deployment data and persisted legacy stores alone at
   startup. Existing explicit Profile deletion retains its normal scope.
5. **Update canonical documentation and regenerate verification artifacts.** Keep historical ADR decisions and linked anchors, correct active
   examples and ownership guidance, and update AGENTS.md for the removed rule. Generate current Dev descriptors and coherently pack the affected
   sources. Keep only the current feature registrations in newly selected packages. Validate both the module indexes and archive entries. Publish
   through the normal catalog commit flow and existing generation-retention policy.
6. **Run G and enforce the final negative inventory.** Search live modules, server and demo settings, runtime ESM and Page paths, exact event
   IDs, tests and new artifacts for retired dependencies. Remaining references should be the audit, retirement/history material, generic
   terminology or explicit tests of old stored data/absence. Start an application without Accounts, then exercise the account-enabled Cookbook
   and optional login/OIDC deployments.

## G. Verification plan

These are Phase K gate commands and outcomes to check after the updates above. Run from the repository root unless a working directory is shown.
Set `XSHELL_TEST_BROWSER` and `XSHELL_TEST_FIREFOX` to installed executables for the corresponding browser suites. Set `XSHELL_TEST_ASSEMBLY` to
the freshly built Release server DLL for Node integration tests.

~~~powershell
dotnet build XShell.slnx --configuration Release --no-restore

$bin = 'test/DProjects.XShell.Test/bin/Release/net10.0/DProjects.XShell.Test.dll'
dotnet $bin --filter-class '*.ProductionRuntimeTests'
dotnet $bin --filter-class '*.PackTests' --filter-class '*.RepositoryPublisherTests' --filter-class '*.DevRepositoryMiddlewareTests' --filter-class '*.AppMiddlewareTests' --filter-class '*.BootstrapFilesBuilderTests' --filter-class '*.MiddlewareXShellConfigurationTests'
dotnet $bin --filter-class '*.ServerSecurityTests' --filter-class '*.LoginEndpointTests' --filter-class '*.LoginProtocolTests' --filter-class '*.MeEndpointTests'

# Run the client suites from test/DProjects.XShell.Client.Test.
node --test --test-concurrency=1 accounts-contract.test.mjs accounts-preferences-providers.test.mjs accounts-service.browser.test.mjs accounts-storage.browser.test.mjs accounts-vault.browser.test.mjs auth-fetch.test.mjs
node --test --test-concurrency=1 login-module.test.mjs login-client.test.mjs login-page.test.mjs login-page.browser.test.mjs login-account-provider.test.mjs login-accounts.browser.test.mjs me-client.test.mjs oidc-identity.test.mjs
node --test --test-concurrency=1 x-filesystem.test.mjs x-filesystem-preferences-page.test.mjs filesystem-editor-session.test.mjs
node --test --test-concurrency=1 profiles.test.mjs profiles.browser.test.mjs
node --test --test-concurrency=1 services-contracts.test.mjs page-component-scopes.test.mjs contract-detail.test.mjs bootstrap-composition.test.mjs bootstrap-config.test.mjs pack-descriptors.test.mjs documentation.test.mjs
# Set XVAULT_PYTHON_REPO and the Python dependencies as in .github/workflows/xvault-interop.yml.
node --test --test-concurrency=1 xvault*.test.mjs

# Run the full client suite with browser variables set as above.
npm test
~~~

| Gate | Expected observation |
| --- | --- |
| Framework startup and real browser runtime | Minimal `x` application starts without Accounts. Account-enabled Cookbook starts on Development and packed root, nested and cross-origin mounts. No unresolved Service/contract/controller Page loads. Chromium and Firefox still verify immutable bootstrap execution. |
| Accounts / Accounts Vault | Manual and configured Providers, password and PRF unlock, lock and reset, rollback, record revision and active Profile generation, scoped fetch, named Connection errors and no implicit cross-owner routing. Account metadata remains visible when locked. Eliminate skips that would silently remove previously required browser coverage. |
| LoginEndpoint and OIDC | Real Login Account sign-in and Bearer refresh, Me and server authorization, OIDC callback and worker checks in Development and Production. No replacement of server principal configuration with client Account data. |
| Filesystems and XVault | Read/write/list/test paths for named HTTP connections, correct realm, no ambient fallback, editor cancel/save/reopen, then encryption/decryption for XVault V1/V2 and both Python directions. Browser filter behavior remains covered independently of Node crypto interoperability. |
| Profiles | Concurrent same-mount peers, independent mount/Profiles, legacy records retained at startup, Accounts/OPFS/log ownership, explicit clean exact Profile removal, retry after blocked native operations, and stale admission after Profile reuse. Run a mixed-generation removal test if the historical lock path is retained. |
| Service contracts and package exports | Current contract IDs and nested Accounts Vault surface resolve. Removed contract IDs, ESM files and Page references are absent in fresh Development descriptors and packaged indexes/ZIPs. Required `accounts`, `auth-fetch`, login/OIDC, Filesystems and XVault functions remain in the correct module, with generated virtual paths and immutable physical descriptors aligned. |

## H. Residual risks and release checks

- **Old tabs and cached generations.** Profile maintenance currently queues the old Vault generation first, then Identity generation, lifecycle
  and database locks. An older generation can use those names even before its database appears in discovery. Removing this branch while old tabs
  remain can leave deletion blocked by an old owner or race a late open. Keep the existing barriers as cleanup-only while mixed browser
  generations are supported, or drain/reload old tabs and verify Profile deletion before removing the branch and its Identity-only helpers. Do
  not remove generic native deletion retries or purge old databases on startup.
- **External consumers.** Repository search cannot establish what downstream applications have authored in their deployment configuration or what
  they store in Profile-selected modules. The legacy contracts were selectable even without `x-accounts`. Review deployed Provider settings,
  service dependencies, and old Page links before rollout. Document the intentional API change and the need for fresh Account enrollments or
  reconfiguration. A stale qualified name can still parse while its corresponding Account is absent.
- **Transport parity.** The server HTTPS fixture currently exercises both credentials sources, API key and Bearer, ECDSA/HMAC and signed payload
  checks through the legacy imperative adapter. Focused Accounts coverage does not establish parity for the old Digest/signature vectors. Move
  those checks to the Accounts client fixture before deleting the legacy transport. Preserve native server authorization even when callers
  change.
- **Firefox and platform support.** The legacy Firefox packed Identity/Vault smoke uses old UI and a test transport. The current
  LoginEndpoint/OIDC and most Accounts worker tests use Chrome. Retain the Firefox executable-bootstrap suite and verify a packed Accounts Page,
  real worker and protected-resource path on a Firefox version supporting the Accounts primitives before claiming equivalent Firefox coverage.
  Keep the Chrome browser suites for popup, Passkeys/PRF, multi-tab and packed Accounts flows.
- **Persisted data and historical docs.** The code removal neither migrates nor authorizes reusing an old encrypted record under a new Account
  owner. Retain old canonical URL anchors as historical references and distinguish retired contracts from current APIs. Browser profile contents
  and historic repository generations cannot be inferred from tracked source assets.
- **Scope controls.** Classify Vault terminology by the owning Service, module or storage feature. Inventory entries can make legacy resources
  navigable or loadable solely by path. The final gate must verify generated artifacts and dynamic routes as well as direct imports.

## Phase J validation record

Searches covered tracked authored files, including hidden workflow files, with exact Service and contract names, dynamic module and Page
references, events,
camelCase and kebab-case variants, and broader Vault and Identity terms. The targeted `git grep` below found 70 tracked files. The count includes
historical and test matches. The broader search and direct inspection covered schemas, native handlers, utilities, package/descriptor generation
and independent uses.
The omitted vendored trees were checked separately for specific XShell service IDs and internal path references. The only Phase J deliverable is
this audit.

~~~powershell
git status --short --branch
git grep -I -l -i -E 'authenticated.?fetch|identity.?provider|identities:changed|vault:(status-changed|settings-changed|changed|generation-invalidated|reset-changed)|/services/(identities|vault)/|/pages/preferences/(identities|vault)(\.|-)' -- . ':!**/vendor/**'
git grep -I -l -E 'authenticatedFetch|/services/(identities|vault)/|page:x:/pages/preferences/(identities|vault)|vault:status-changed|identities:changed' -- ':(glob)**/vendor/**'
rg -n 'parseAccountConnectionReference|parseConnectionReference|maintainProfileStorage|requireIdentityMaintenance|serviceForConsumer|\buseStorage\b' src/DProjects.XShell/Resources/DProjects.XShell --glob '!**/vendor/**' --glob '!**/xshell-docs/**'

node --test --test-concurrency=1 test/DProjects.XShell.Client.Test/accounts-contract.test.mjs test/DProjects.XShell.Client.Test/bootstrap-composition.test.mjs test/DProjects.XShell.Client.Test/services-contracts.test.mjs test/DProjects.XShell.Client.Test/identity-providers.test.mjs test/DProjects.XShell.Client.Test/profiles.test.mjs test/DProjects.XShell.Client.Test/x-filesystem.test.mjs test/DProjects.XShell.Client.Test/xvault-contract.test.mjs
node --test test/DProjects.XShell.Client.Test/documentation.test.mjs
dotnet test/DProjects.XShell.Test/bin/Release/net10.0/DProjects.XShell.Test.dll --filter-class '*.ServerSecurityTests' --filter-class '*.MiddlewareXShellConfigurationTests'
dotnet test/DProjects.XShell.Test/bin/Release/net10.0/DProjects.XShell.Test.dll --filter-method '*.VaultAuthenticatedFetch_InteroperatesOverHttps' | Select-Object -Last 9

$env:XSHELL_TEST_BROWSER = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
$env:XSHELL_TEST_ASSEMBLY = (Resolve-Path 'src/DProjects.XShell/bin/Release/net10.0/DProjects.XShell.dll').Path
node --test --test-concurrency=1 test/DProjects.XShell.Client.Test/accounts-service.browser.test.mjs test/DProjects.XShell.Client.Test/login-accounts.browser.test.mjs test/DProjects.XShell.Client.Test/oidc-identity.test.mjs

# Run from test/DProjects.XShell.Client.Test.
$env:XVAULT_PYTHON_REPO = 'D:/Reps/xvault'
$env:PYTHONDONTWRITEBYTECODE = '1'
node --test --test-concurrency=1 xvault*.test.mjs

# Run from the repository root.
git diff --check
git diff --no-index --check -- /dev/null docs/legacy-auth-removal-audit.md
~~~

| Check | Observed baseline result |
| --- | --- |
| Focused Node contract, composition, legacy Provider, Profile, Filesystems and XVault contract suites | 128 passed. One Identity Provider browser test skipped because this invocation had no Chromium executable configured. |
| Documentation | Three passed. The working audit lives outside the canonical document tree. A separate path check verified its three relative links and 26 concrete Phase K client test paths. |
| Native server and configuration invocation | The runner reported 258 passed. Local ASP.NET Data Protection logged a sandbox key-ring write warning. The separate HTTPS interoperability method invocation passed both scenarios. |
| Chrome Accounts, LoginEndpoint and OIDC | 10 passed, including Development and packed Production LoginEndpoint and OIDC. |
| XVault | 35 passed using the local authoritative Python checkout at the CI-pinned commit `e2c6ebf7edd2c72192ca4c8f160ab435b5ba9fd0`. Both crypto versions and both interoperability directions ran. |
| Diff and scope | Whitespace checks passed. The working-tree change is the audit document. |

The full client/.NET suites and the Firefox Production scenarios were outside the Phase J baseline runs. Section G lists the wider Phase K gates.
