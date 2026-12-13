# Service Worker

Bootstrap always installs the XShell Service Worker. It provides resource virtualization: a stable client-facing namespace for module files regardless
of where their source files reside.

## Installation and updates

The application hosts a small classic `sw.js`. The selected XShell framework generation publishes the full implementation at
`<repository>/xshell/<version>.<hash>/bootstrap/sw.js` or `<repository>/xshell/<version>.dev/bootstrap/sw.js`. The page Bootstrap uses
the repository file inventory from the pinned root graph. It fetches the exact artifact with redirects disabled. Production uses native Fetch
integrity and a response size check. Development requires a successful readable response and permits local loopback HTTP.

The page registers `<app-base>/sw.js?src=<encoded-artifact-url>&hash=<physical-sha256>` with application scope and `updateViaCache: "none"`.
Development omits the `hash` parameter. The application worker authorizes the canonical origin and artifact path against its embedded
repository index locations, then synchronously calls `importScripts()`. Production executable repositories require HTTPS and must serve those
URLs directly under the selected catalog's directory. The worker response's CSP restricts script sources to the configured origins.

Fetch preflight and classic worker execution are separate requests. Preflight verifies the currently selected Production response. The installed
registration's declared digest identifies the expected artifact. The bytes loaded by the classic import depend on trusted repositories
serving immutable content directly, without redirects. Browser-managed updates can run without a page preflight.

The generation directory identifies the framework build. The worker's physical digest identifies its executable artifact independently of that
generation. Bootstrap can reuse an active Production worker from an earlier generation when it controls the application scope through the
canonical `sw.js` registration, its installed source is a conventional Production worker URL under a currently configured trusted repository,
and its declared worker digest matches the preflighted artifact. Bootstrap verifies communication compatibility separately by requiring the
mapping protocol 2 acknowledgement of the durable mapping write before loading the runtime. A different digest or an unauthorized identity
requires replacement. A protocol mismatch blocks startup.

The browser keeps replacement workers waiting while the previous worker controls clients. An existing tab can continue loading its own
generation's assets. A new tab that selects a different generation displays an update-required diagnostic while an incompatible worker controls
it. Close all tabs at the mount and reopen the application to let the waiting replacement activate. First activation claims clients and
Bootstrap allows one reload if the first page remains uncontrolled. A worker update that blocks startup leaves the pending Profile selection intact.

Bootstrap requires an exact installed registration URL for a Development worker. On reuse it explicitly calls the native registration's
`update()` once the active worker has finished activating and there is no installing or waiting replacement. The registration checks the
mutable import with `updateViaCache: "none"`, even when the import URL is unchanged. If the check fails, Bootstrap logs a diagnostic and can
continue with the compatible controller. The browser continues to manage waiting and activation. The selected framework generation determines
this update policy in every application environment.

On restart, the installed application script revalidates the installed source URL and imports the browser's stored classic script resource.
The framework then restores mappings from IndexedDB and verifies cached ZIPs as needed. An active page and the current application index
are unnecessary for restart.

For migration, deploy the delegator at the existing application `sw.js` URL and publish a matching framework generation. Keep the scope
and close existing application tabs when prompted. The current IndexedDB registry and verified ZIP cache remain at their existing names.
Keep old package generations available during the rollout when existing tabs may still need them.

## Virtual asset routing

The module index contains this authored value, while the active host explicitly initializes the effective value:

```text
authored:
    xshell.assets.basePath = "app:/_assets"

effective:
    xshell.assets.basePath = "/_assets"
```

The active host currently fixes the effective virtual base to `/_assets`; it does not select it dynamically from the authored manifest. This produces
effective application Paths such as
`/_assets/x/1.4.0.dev/components/x-button.js` (served under `/myapp/_assets/...` when the application base is `/myapp/`). It sends a mapping for each
selected module definition and the XShell framework files. Each rule maps the virtual prefix to `assets.url` and carries `configUrl` in an
`exceptions` field. The current worker does not apply that field;
configuration discovery still fetches the original document URL before worker setup. The worker rewrites matching requests and fetches the physical
resource. Repeated
references to a definition share one mapping; they do not create additional live module instances.

Bootstrap generates the mappings in `config.xshell.serviceWorker.mappings` after resolving the effective XShell and module configuration and
finalizing each `assets.path`, `assets.url`, and `configUrl`. The array contains one XShell rule followed by one rule per effective module. Each rule has
an absolute virtual `src` URL under the application base URL, a normalized physical `dst` URL, and `version`, `name`, and `exceptions` metadata.
ZIP destinations require a lowercase hexadecimal SHA-256 `hash` from the ZIP entry in the selected repository generation. Directory destinations
omit `hash`. Bootstrap sends the rules with `registerMappings` and `mappingVersion: 2` to the matching controller. The worker validates
the whole batch and persists its routing fields in IndexedDB. Bootstrap requires the same protocol version in the controlling worker's `registered`
acknowledgement before importing the runtime. `xshell.serviceWorker` is normal
authored configuration and participates in the ordinary merge
order, allowing framework defaults and module/root contributions. Its `mappings` property is different: bootstrap replaces any merged authored
value with the generated mappings for this effective application generation, so authored mappings are not runtime mapping inputs.

```text
client: /_assets/<module-id>/<generation>/<resource>
    → Service Worker mapping
    → assets.url (expanded directory or immutable ZIP package)
    → resource response
```

`configUrl` identifies the selected module index document. `assets.url` identifies the physical directory or package holding its assets. Normal clients
must use `/_assets/<module-id>/<generation>/...` and remain independent of whether storage is expanded or packaged. A destination whose URL pathname
ends in `.zip` is ZIP-backed. The worker verifies the full archive, indexes its central directory, and serves the matched package-relative entry.
Other destinations retain expanded-directory URL rewriting. The ZIP reader accepts single-disk classic ZIP archives
with stored or DEFLATE entries, UTF-8-compatible filenames, and a 256 MiB extracted-size limit per entry. It checks safe relative
names, duplicate names, local and central header consistency, sizes, and CRC32. Encrypted entries and ZIP64 are rejected. Pack enforces the entry
size limit, the classic ZIP entry count limit, and the classic ZIP archive size limit before publication.

## ZIP package verification

The worker uses native Fetch `integrity` for network ZIP requests, including responses supplied by the browser HTTP cache. It checks HTTP status
and parses the ZIP structure before writing a successful download to Cache Storage. Cross-origin ZIP fetches require a readable CORS response and
compatible CSP. See [Static production hosting](40-hosting.md#static-production-hosting).

The worker verifies Cache Storage response bytes with Web Crypto SHA-256 before parsing. It keys stored responses, in-memory indexes, and concurrent
loading promises by the normalized physical URL and expected digest in the deployment scope. A matching in-memory package is reused for individual
entries. A restarted worker verifies stored bytes again. Cache keys leave the physical network URL intact.

If a cached response fails verification or ZIP structure checks, the worker attempts to remove that exact key and makes one integrity-protected
Fetch. If the replacement fails, the worker responds with HTTP 502 and releases the failed in-memory promise so a later request can retry. Cache
Storage failures are logged. A download that passes Fetch verification and ZIP parsing can serve resources from memory even if cache writes fail.
Fetch failures may reflect integrity, network or CORS errors.

The worker reads only the integrity-aware cache. On activation it removes the obsolete URL-only cache for a standard root mount or a standard
single-segment mount without hyphens. The previous naming scheme flattened slashes into hyphens, so names such as
`xshell-sw-packages-apps-demo` could belong to either `/apps/demo/` or `/apps-demo/`. Ambiguous names and nonstandard script locations are left alone.

The trusted repository index supplies the module index and ZIP hashes independently. Framework Bootstrap converts the module index hash to SRI for native Fetch
and passes the ZIP hash to the worker in hexadecimal. The worker converts it to SRI only for network Fetch and compares cached Web Crypto digests
in hexadecimal. These checks establish artifact consistency with the index. The index, repository operator, publisher, host bootstrap scripts and other same-origin JavaScript are outside that
verification. The registry shares the origin's trust boundary with same-origin code.

## Mapping persistence

The worker owns one application-scope mapping registry and persists it in a scope-specific version-three IndexedDB database, in the fixed `state`
object store. It derives the prefix independently from the pathname of `self.registration.scope`, normalizes it to leading and trailing slashes,
and places its encoded path segments before `xshell-sw`. URL path separators become `-`, literal hyphens remain escaped, and empty segments remain
encoded so names never start with `-` or contain `--`. It does not use the worker script URL, application initialization, messages, or configuration
for the database name. For example, scope `/admin/` uses `admin-xshell-sw`, while root scope uses `xshell-sw`.

Bootstrap registers `<app.basePath>/sw.js` with scope `<app.basePath>/`, so the application Services and worker normally derive equivalent prefixes.
A host that registers the worker under a different scope intentionally selects another worker database. IndexedDB remains origin-scoped: these
names prevent accidental collisions between path-hosted XShell applications but do not create a security boundary between same-origin code. A scope
change selects a different database, with no migration from the previous name.

Bootstrap sends `registerMappings`; the worker durably merges the complete registration batch before replying with `registered`. Inventory discovery
does not require worker mappings: Development and published module indexes already contain root-level `files`.
Bootstrap normalizes those embedded package-relative paths while preparing each descriptor, before Service Worker registration, and later uses them
to generate resolver rules.

`config.xshell.serviceWorker.mappings` records only the mappings requested by this application bootstrap generation. The worker's IndexedDB registry
is the durable additive union of registrations from active and historical generations. For example, two tabs can have different effective mapping
arrays while the worker retains both generations. The worker does not read from IndexedDB into effective config or mutate that config after
registration. Authored Service Worker configuration, generated effective mappings, and this persisted worker registry are separate layers.

Every descriptor-embedded physical inventory uses package-relative paths such as `/pages/home.js`. Bootstrap exposes those entries as virtual
application resource paths such as `/_assets/x/1.4.0.dev/pages/home.js` in `config.modules.x.files` or
`/_assets/xshell/0.9.0.dev/xshell.js` in
`config.xshell.files` before validation and XShell initialization.

See [Asset URL Namespace ADR](../60-adr/0001-asset-url-namespace.md) and [Modules](30-modules.md).

## Immutable mapping registry

Mapping registration is additive. A canonical `src` identifies its immutable physical `dst` and, for ZIP packages, its immutable expected
`hash`. ZIP mappings require a valid digest from their first registration. Directory mappings omit the hash. Identical registrations are
idempotent. Changing a destination or digest rejects the complete batch. Concurrent registrations are serialized, and the worker acknowledges
success after committing the batch to IndexedDB. It validates restored mappings using the same rules as new registrations.
Mapping messages must come from the application origin. The worker accepts only generation-qualified sources under the application `/_assets/`
namespace and HTTP(S) physical destinations without credentials, queries, or fragments. Requests outside the virtual namespace bypass the worker.

The version-three upgrade clears only this deployment's previous mapping record. Reload after the updated worker activates so Bootstrap can
register its selected mappings again. The verified ZIP cache uses keys containing the physical URL and hexadecimal hash within the application scope.
Legacy SRI-keyed entries are ignored. Current mappings and verified ZIP responses survive ordinary worker restarts. Profile storage is independent of
this migration.

Mappings absent from a later registration remain stored. There is no per-tab mapping state, active generation, expiration, reference count, or
automatic garbage collection in V0. Old generations accumulate because the worker cannot determine whether a suspended or restored tab still
needs them. IndexedDB restores the complete registry after a worker restart.

For example, tabs can use distinct full hashes for different builds of the same version. Both mappings coexist and each URL continues resolving
to its own physical destination.
When Pack removes a superseded generation, a retained mapping can still point to its ZIP URL. An uncached request can then fail.
See [Generation retention](50-packaging.md#generation-retention) for the Pack option that keeps historical packages available.

### Existing mappings

A Development application that loaded a Production ZIP with an earlier Bootstrap may have a persisted `<version>.dev` mapping to that ZIP.
Publish or serve a framework generation containing the corrected Bootstrap, then reload the application to select it. Startup registers
the hashed virtual source alongside any old mapping. Existing tabs can keep using the old source while its ZIP remains available.
This change requires no worker update, storage migration, or routine cache clear.

If a later selection is an actual Development directory for the same module and version, an earlier ZIP mapping at that `.dev` source still
owns it. The worker rejects the conflicting batch. A different Development module version or application mount provides a fresh source.

## Development repository mount migration

The demo Development repository moved from `/_repositories/xshell` to `/_repositories/xshell-dev`. For an application hosted at the root,
`/_assets/xshell/0.9.0.dev` still identifies the same Development generation. Its physical destination changes from
`/_repositories/xshell/xshell/0.9.0.dev/` to `/_repositories/xshell-dev/xshell/0.9.0.dev/`. If the old mapping is persisted, the worker rejects
the entire registration batch with an `already registered … cannot be remapped` error, even after a reload.

To keep the existing application mount, perform this one-time reset in each affected browser profile:

1. Close all tabs and windows running the application at that mount. Open a same-origin URL that does not start XShell, such as the demo's
   `/_repositories/xshell-dev/index.json`.
2. In the browser's IndexedDB inspector, select the [worker database for the affected scope](#mapping-persistence), such as `xshell-sw` for
   `/` or `admin-xshell-sw` for `/admin/`. In its `state` object store, delete only the row whose key is `state`. That row holds the entire
   mapping registry for this mount. [Delete a single IndexedDB row in Chrome DevTools](https://developer.chrome.com/docs/devtools/storage/indexeddb#deletekvp).
3. Fully quit and reopen the browser to discard the worker's in-memory mappings. Reopen the application with the new repository URL configured.
   Bootstrap registers the selected mappings again. This procedure preserves other mounts' mappings, Profiles, preferences, and the ZIP cache.

Alternatively, deploy the application at a fresh mount, such as `/demo-next/`, using `/_repositories/xshell-dev/index.json` in
`options.repositories`. That application mount gets its own worker scope and mapping database. The original mount's mappings and application data
remain at their original scope.

## Development generations

Development generation identity is `<version>.dev`, for example `/_assets/orders/1.4.0.dev/...`. Its directory mapping omits the package hash and
loads current resource bytes through URL rewriting. Published `<version>.<hash>` generations use verified ZIP packages with immutable contents.
The selected generation determines the path in both application environments. Different ZIP generations of the same version can coexist
because their canonical generation hashes give them distinct mapping sources.

A development mapping is immutable once registered, but the files behind its physical development destination are mutable. For example,
`/_assets/orders/1.4.0.dev` may stably map to `/_repositories/.../orders/` while a developer changes files in that directory. The mapping remains the
same `src → dst` relationship: registering the same source and destination is idempotent, and registering the same source with another destination
is an immutable mapping conflict. Development mappings are never remapped to reflect source edits.

Tabs using the same module id and version intentionally share that one live development mapping. Two tabs loading
`/_assets/orders/1.4.0.dev/...` therefore use the same mutable source location; the first tab is not promised the bytes that existed when it loaded.
Changing the module version produces a different virtual mapping. Thus `/_assets/orders/1.4.0.dev/...` and
`/_assets/orders/1.5.0.dev/...` may coexist in the application-scope registry. If both map to the same physical development directory, both can
serve that directory's current files. V0 does not snapshot source trees, replace or remove old development mappings, or keep per-tab, client,
window, or session mapping state. Garbage collection remains outside V0.

The same contract applies to framework assets: `/_assets/xshell/0.9.0.dev/...` is a stable mapping to mutable development resources, and
`/_assets/xshell/0.10.0.dev/...` may coexist after an XShell version change.

Development does not provide Hot Module Replacement (HMR) or automatically replace already-imported ES modules, initialized application state,
effective configuration, or its descriptor-provided file inventory. Source edits can affect future network requests, but reload is the normal V0
refresh boundary:

```text
edit source
    ↓
reload page
    ↓
bootstrap again
    ↓
load current development configuration, inventories, and resources
```

A development tab uses the effective configuration and file inventory loaded during its bootstrap. Changes on disk do not mutate that already
loaded configuration or inventory; after reload, bootstrap can load the current development inventory again.

For requests matching multiple persisted rules, the worker selects the longest `src` path whose origin matches and whose path matches at a complete
namespace boundary. The worker preserves the incoming query, method, and headers, fetches the rewritten destination, and removes
Location/Content-Location from the returned response.

IndexedDB stores mappings, not resource bytes. ZIP-backed destinations use Cache Storage for the fetched immutable package; expanded-directory
responses are not cached by this worker. Rule version/name/exceptions and inventory hashes are not used for cache versioning or exclusion. ZIP entry
size and CRC are verified against the package central directory when an entry is served.

See [Hosting](40-hosting.md) and [Packaging](50-packaging.md).
