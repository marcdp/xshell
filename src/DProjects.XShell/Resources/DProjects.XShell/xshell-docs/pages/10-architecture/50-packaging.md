# Packaging

A **Module Repository** makes modules and their versions available through one repository index. Pack builds reusable module
packages from authored source files and incrementally publishes them with their catalog to a local production repository. The developer hosts or
uploads the resulting repository. When a module declares named application Bootstraps, Pack also publishes their deployable ZIP archives.

## Implemented development representation

`DevRepositoryMiddleware` [serves development repositories](40-hosting.md#development-repository-endpoints) in the format consumed by bootstrap:

- one repository index at `index.json` relative to the configured mount, with versions and dependencies for each discoverable module;
- generation URLs such as `/<module-id>/<version>.dev/index.json`; and
- strict-JSON descriptors with generated physical file inventories.

`FilesIndexer` produces sorted package-relative entries containing `path`, `size`, and a lowercase SHA-256 content hash. A separate
`ResourceMetadataBuilder` enriches recognized Pages, Components, Commands, Queries, contracts, and JSON Schemas with optional `resource` metadata.
Development descriptor generation replaces stale inventory on the owning local module or framework definition without editing the authored JSONC
file. Bootstrap then normalizes each file path into `/_assets/<id>/<generation>/...` while retaining descriptive resource metadata literally.
Generated descriptors retain the owner's `package.publish` and `package.bootstraps` declarations. Development serves authored resources through
its existing generation URLs and advertises the authored publication paths. It does not generate or advertise application Bootstrap ZIPs.

JavaScript metadata is extracted statically from default-exported definition objects and is never executed. Development inventories retain authored
HTML SFC paths and inspect their embedded definitions through the existing HTML section parser. Pack compiles HTML to JavaScript first and enriches
the resulting staged `.js` entry. Static `contract.tags` arrays are validated and copied in declaration order to `file.resource.tags`; dynamic
expressions are rejected. Standalone JSON contracts receive the same projection. Module tags remain authored module metadata and are not propagated
to resources. Markdown Pages may use their first ATX heading as a title; other Markdown metadata is not inferred.

## Implemented reusable package mechanisms

Run Pack with a source directory and a destination local package repository. Serve the resulting files with
`StaticFilesMiddleware` or another static host, and point `AppMiddleware`’s `options.repositories` at the published index.

```bash
xshell pack ./resources/x-demo ./repository
xshell pack ./resources ./repository
xshell pack ./resources ./repository --keep-generations
```

Pack uses the declared root `type` to classify the source. An owning `index.json` or `index.jsonc` with `type: "module"` selects one module.
A strict `index.json` with `type: "repository"`, or a source root without an index, selects a repository. Pack checks its immediate children
for owning module indexes and skips directories without one. Pack rejects incompatible types,
competing filenames, invalid definitions, duplicate module IDs, and empty sources. The framework uses the reserved `xshell` identifier and source directory.

The root reserves `/index.json` for the automatic module index and `/module.zip` for the automatic Production archive. The authored name
`/index.jsonc` and the obsolete names `/manifest.json` and `/manifest.jsonc` are also reserved. `package.publish` cannot declare any of these names
or use them as a root directory prefix, regardless of case. Nested paths such as `/data/index.json` and `/data/manifest.jsonc` are ordinary resources.

The `PackageBuilder` service stages each source, compiles normal-module JavaScript, HTML and CSS, and preserves framework resources as authored.
It generates the named Bootstrap ZIPs before enriching the owning descriptor's inventory and hashing the sorted canonical paths and bytes with SHA-256.
The deterministic module ZIP contains the
canonical module index and every packaged resource. The repository root holds the discovery index.

The optional [`package.publish` declaration](../50-specifications/module.md#package-publication) selects files to publish individually alongside
`index.json` and `module.zip`. Pack uses the same contract for ordinary modules and XShell. Each selected file retains its exact path relative
to the generation directory and contains the same canonical bytes as its ZIP entry. When compilation turns an HTML resource into JavaScript,
declare the generated `.js` path. Without authored publications or named Bootstraps, the immutable generation contains exactly the module index and ZIP.

Each [named Bootstrap configuration](../50-specifications/module.md#named-bootstrap-configurations) adds a generated `bootstrap.<name>.zip`
at the generation root. Pack derives these publications directly from the dictionary and preserves both authored declarations.
The reserved module-root namespace includes case aliases and directory prefixes. Pack rejects collisions with authored files, directories, or
`package.publish` paths. Files with the same names below a different root segment remain ordinary resources.

The XShell descriptor declares `package.publish: ["/bootstrap/index.js", "/bootstrap/sw.js"]` at its root.
Both files remain in the ZIP and their individual copies are published under `xshell/<version>.<hash>/bootstrap/`.
Development advertises both files with null sizes and hashes and serves them under `xshell/<version>.dev/bootstrap/`.
The host loads the page Bootstrap, which preflights the worker from the same pinned catalog entry.
The application templates under `xshell/bootstrap/templates/` are canonical framework resources. Their paths and bytes contribute to the framework
generation hash and are included in `module.zip`. Pack renders named application archives from the installed distribution's bundled templates.

```text
repository/
├── index.json
└── orders/
    └── 1.2.3.<hash>/
        ├── index.json
        ├── module.zip
        ├── bootstrap.default.zip
        ├── bootstrap.enterprise.zip
        ├── initialize.js
        └── images/
            └── logo.svg
```

The repository inventory records the physical module index, module ZIP, and separately published artifacts. Each module index keeps its authored dependency requirements
and configuration contributions. Pack builds only the discovered sources, so including XShell requires an explicit XShell source. Pack manages
staging and reports each resulting module index path. The destination-independent builder produces complete staged packages, and the repository
publisher installs packages and commits the catalog.

### Temporary storage and recovery

The publisher holds the repository's `.<repository>.pack.lock` sibling lock from catalog validation through retention and temporary cleanup.
After reading the catalog, it recovers the reserved `.<repository>.pack.tmp` sibling and creates a unique workspace under
`<system-temp>/xshell/pack/<execution-id>`. Source staging, compilation, inventory generation, hashing, and ZIP creation run in that workspace.
The workspace location leaves canonical generation hashes and artifact integrity unchanged.

After resolving immutable generation reuse and validating the catalog's selections, Pack copies completed packages for new generations into
the sibling staging directory. File copying works across filesystems and drives. Pack verifies the module index and ZIP integrity digests and
compares each separately published file with its ZIP entry before installing any new generation. It then moves the validated directories
into the repository on the same filesystem and atomically publishes the catalog. Use an ordinary repository directory on the same filesystem
as its reserved sibling. Reused generations keep their original bytes.

The next publication recovers partial package copies and a temporary `index.json` in the reserved sibling. Pack finishes copying the module index
before copying separately published files, so recovery can derive their paths, including named Bootstrap ZIPs, even if a copy is incomplete.
A partial module index is recoverable when only base artifact paths exist. Pack rejects redirected paths and unexpected entries so they can be
inspected safely. Earlier GUID-based temporary files and directories require manual handling. On success,
failure, or cooperative cancellation, Pack attempts
to remove its own temporary directories before releasing the lock. Cleanup errors are warnings and preserve the original publication outcome.
After forced termination, an abandoned system-temp workspace can remain until an operating system or administrator cleanup policy removes it.
Each Pack execution owns only its current workspace.

### Artifact integrity

The generation `hash` encodes the complete SHA-256 digest as 64 lowercase hexadecimal characters. The hashing inputs remain the sorted canonical
package-relative paths and file contents, including the canonical module index, with their lengths encoded before their bytes. Archive compression
and timestamps can change ZIP bytes independently of the generation identity. Changes to `package.publish` affect the hash through the
canonical module index. Resource content changes affect it through the canonical files. External copies add no extra hashing inputs.
Each `files[].hash` still describes a single resource.

Pack renders application Bootstrap files from bundled templates and the owning module's named configuration. Ordinal ZIP entry order,
a fixed entry timestamp, and the same compression setting make the generated Bootstrap archives reproducible on the supported build environment.
The ZIP bytes enter the module inventory and generation hash. Changes to a Bootstrap configuration or its templates therefore affect the generation
when the resulting content changes. The embedded startup reference selects the owning module's exact semantic version, keeping the final generation
hash out of the input archive. Pack does not resolve application dependencies or contact the configured repositories while rendering the files.

Pack stages and compiles the resources, writes the canonical module index and inventory, computes the generation hash, then creates the ZIP and validates
its canonical content. It records the exact sizes and hashes of the physical ZIP and external module index in the root catalog. The module index describes
configuration and canonical resources. It carries no physical package URL or digest.

All XShell-owned SHA-256 fields use 64 lowercase hexadecimal characters. Browser consumers convert the digest bytes to padded Base64 with the
`sha256-` prefix only when calling native integrity APIs.

A trusted catalog anchors verification of the published module index and ZIP. Bootstrap verifies the external production module index with native Fetch before
parsing it. It passes the selected ZIP URL and expected digest to the Service Worker, which verifies network ZIP responses with Fetch and cached
ZIP bytes with Web Crypto before applying its ZIP format checks. Successful verification establishes consistency with the trusted index. The index,
repository operator, package publisher, host bootstrap scripts and arbitrary same-origin code are outside that verification.
See [Service Worker package verification](110-service-worker.md#zip-package-verification).

Pack checks individually published copies against their ZIP entries and uses the canonical inventory's path, size, and hash for each copy.
Production Bootstrap module preloading checks the advertised script digest before evaluation.
The page Bootstrap uses native Fetch to check the advertised Production worker digest and size before registration.
The application worker's separate classic `importScripts()` request relies on the trusted, immutable executable repository.
See [Bootstrap](10-bootstrap.md#host-to-framework-handoff) and [Service Worker](110-service-worker.md#installation-and-updates).

Both environments publish dependencies in declaration order. Bootstrap traverses that order when composing configuration, so the owning
dependency map retains its declaration order in canonical and published module indexes and in the metadata returned by the package builder. Other JSON
object keys are still sorted for canonical hashing. A package produced by an earlier Pack that sorted its dependency map can now have a new hash
for the same authored source. Use `--keep-generations` to keep the earlier generation available.

## Source repository metadata

The optional `index.json` in the source repository root requires `type: "repository"` and accepts the strings `id`, `label`, `description`, `author`, `website`, and `icon`,
and the ordered `tags` array. Use strict JSON with unique properties and unique lowercase tag identifiers such as `ui` or `file-management`.
The authored file permits only metadata fields. Development middleware and Pack generate the `modules` dictionary from module indexes.

Development reads that file on each catalog request and uses empty defaults for any omitted field. When Pack publishes a repository with an
authored index, it replaces the destination's complete metadata. Omitted strings become `""`, omitted tags become `[]`, and `{"type":"repository"}` clears all descriptive fields.
Invalid authored metadata stops Pack before publication.

When the source repository has no authored index, Pack preserves the destination metadata. Publishing an individual module also preserves
destination metadata and reads neither the module's own index nor its parent's index as repository metadata. In either case a new destination
starts with empty metadata.

## Production index documents

The [repository index schema](../50-specifications/index.md#repository-index-schemas) describes the shared Development and Production format.
The root `index.json` declares `type: "repository"` and maps module IDs to `versions` objects. Each version entry contains exactly `baseUrl`, `dependencies`, and `files`.
For example, a Production framework entry can look like this:

```json
{
    "baseUrl": "xshell/1.0.0.89b18906079d0e203c080ac57e5bc8eb0c0b4f2cdd7532772c74e1e1d339fabd/",
    "dependencies": {},
    "files": [
        {"path": "/bootstrap/index.js", "size": 83106, "hash": "1ae6f090a24aec367ca3e8a98cd95671a3cc9a85e198e43b6713924e97506ce2"},
        {"path": "/index.json", "size": 123456, "hash": "ca10d532fbf7501215a8275914c87104e55fc70b55028819717a625ca7d3b21b"},
        {"path": "/module.zip", "size": 9876543, "hash": "e1fb7698b597ad80ecbc350ed63cbd4380f938a2b1a8180e883cc503d797b1b4"}
    ]
}
```

Production advertises every independently accessible artifact in the generation directory. The catalog automatically includes
`/index.json`, `/module.zip`, authored `package.publish` paths, and archives derived from `package.bootstraps`. Pack checks the installed bytes
before reusing a generation or retaining a selection in a new catalog. Browser Bootstrap checks that the advertised paths and metadata match
the owning module index. The normal startup path fetches neither the named Bootstrap archives nor their local icon copies from the repository.
Administrators extract the named archive to deploy the application. The Service Worker uses `module.zip` to serve runtime resources.

The same Development entry uses `"baseUrl": "xshell/1.0.0.dev/"` and lists the module index and Bootstrap with null sizes and hashes.
Its directory-backed generation omits `module.zip` and named Bootstrap archives. Canonical artifact paths
start with `/` and resolve within the generation directory. Use decoded path names with their exact case. The validator rejects
percent-encoded octets, traversal, and ambiguous path names.

Browser Bootstrap accepts a relative generation directory resolved against the catalog or an absolute HTTP(S) directory. Its URL must end
in a slash and have no credentials, query, or fragment. The final segment starts with the complete version key followed by a dot and
either `dev` or a 64-character lowercase hexadecimal hash. Pack validates the exact local layout
`<module-id>/<version>.<hash>/`. The Production module index's hash must match the directory hash. The selected generation also qualifies the
virtual path as `/_assets/<module-id>/<version>.<hash>` for a Production package or `/_assets/<module-id>/<version>.dev` for a Development directory,
independently of the application's environment. Each Production file, including the ZIP, records its exact byte size and physical hash.
The catalog sorts the files by ordinal path.

Generated indexes include the `id`, `label`, `description`, `author`, `website`, and `icon` strings, which default to empty strings.
The optional `tags` field defaults to `[]` and preserves the order of unique lowercase kebab-case identifiers. It follows the
[shared tag rules](../20-components/10-manifest.md#shared-contract-model) and has no effect on resolution.

`RepositoryIndexBuilder` generates the Development catalog from authored descriptors and merges built package metadata into the Production
catalog. It serializes module and version keys in ordinal order and preserves dependency declaration order for bootstrap composition.

Published version keys support full SemVer, including prerelease and build metadata. Browser bootstrap selects stable `major.minor.patch`
versions. Pack and the Development and Production catalog paths reject dependency requirements outside the supported forms of an exact
stable version, `latest`, or a full stable version prefixed with `^` or `~`. Pack validates syntax without resolving dependencies.
The schema checks the complete reference syntax. Producers and both Bootstraps also check that the dependency key matches the reference ID.

## Incremental publication and recovery

The root index is authoritative for the last successfully published generation of each module and semantic version. Pack adds new modules and
versions and replaces the selection when a published version gets a new hash. Repacking identical content preserves the selection and skips
the catalog write when the serialized contents match. Pack rejects duplicate incoming selections and conflicting metadata for an identical hash.

Pack holds an exclusive lock on a stable sibling file such as `.repository.pack.lock` from catalog read through cleanup. It validates the existing
index and builds incoming packages. For an incoming generation already on disk, Pack checks the published module index against any indexed digest
for that generation and compares its logical metadata with the staged module index. It checks indexed ZIP bytes and the canonical archive identity.
For unindexed generations it validates the layout, module index, archive, and individual copies before adopting their physical sizes and hashes. The merged
catalog uses the metadata of the artifacts that stay on disk, preserving their bytes and the module index build timestamp.

Before installation, Pack checks previously indexed module indexes and ZIPs against the catalog sizes and hashes. It verifies the canonical archive
identity independently and compares separately published bytes for any selected generation that declares external files.
Pack rejects missing or undeclared artifacts, unexpected directories, redirections, and mismatched copies. It leaves damaged generations in place.

After installing every required generation directory, Pack writes the new catalog to `.<repository>.pack.tmp/index.json` and atomically publishes
it as the repository's `index.json`. Metadata-only publications use the same path, including publications that reuse all incoming generations.
A failure before the catalog commit preserves the previous catalog. Installed but unindexed generations remain on disk and
can be validated and reused by retrying the same Pack command. Restore a lost catalog from backup to recover its selections. Generation directory
names alone cannot identify which hash was last published.

### Generation retention

By default, Pack reads the selected hash from the committed catalog and removes the other recognized `<version>.<hash>` directories for each
module and exact semantic version included in the run. Publishing a new semantic version keeps all existing version selections and their packages.
Only publication of the same version can prune its generation history. Other modules and their generation history stay available until packed.

Cleanup runs after catalog replacement or validation of an unchanged catalog, while Pack still holds the publication lock. It skips unrelated
directory names, including legacy 16-character generations, as well as files beside the generation directories and paths or generation contents
with symbolic links, junctions, or other reparse points.
If cleanup cannot remove an eligible directory, Pack reports a warning and continues where possible. The catalog and its selected packages are
already published. Retry the same Pack command to finish cleanup, including after an interruption. An identical repack can clean superseded
generations without rewriting the index.

Use `--keep-generations` on any run that should preserve superseded files. The flag affects disk storage and applies only to that invocation.
An existing browser session can retain a Service Worker mapping to a superseded generation. Once Pack removes the directory, uncached requests
through that mapping may fail. Cached ZIPs may still serve requests, but continued availability depends on the browser cache. Use
`--keep-generations` for deployments that need uninterrupted existing sessions, access to old generations, or manual rollback.

### Migrating an existing repository

Add the required `type` to each authored index. For older nested framework indexes, also move the former inner `xshell` members to the descriptor root.
Repack all required versions into a fresh Production repository and preserve existing immutable generations for existing deployments. Adding the
discriminator changes the canonical module index bytes, which produces a new generation hash with the existing algorithm. Deploy the matching host
and framework Bootstraps at compatibility version 10 with the application worker delegator. Server-hosted applications receive their typed index
and worker automatically. Static applications must prepare their own deployment files. See [Hosting](40-hosting.md#static-production-hosting).

For migrations from older descriptor contracts, move each module's owning fields to the root and add its explicit `id`. Rename the source file to `index.json` or `index.jsonc` and keep shared
ordinary module contributions under `xshell`. Rebuild all required versions into a fresh repository and deploy it alongside the matching host and framework
Bootstrap. See [Hosting](40-hosting.md#static-production-hosting) for the current version and application startup files.
The canonical rename and new bytes produce new generation identities using the same hashing algorithm. Published legacy generations
stay immutable. Repository catalogs advertising `/manifest.json` require regeneration.


Module indexes that embed physical asset URLs or ZIP digests are incompatible with repository-owned physical assets. Repack from the original sources into a
fresh destination. Remove authored physical asset overrides and deploy the new repository at a fresh URL or mount. An unchanged canonical package can
keep the same generation name while its external module index bytes and catalog digest change. Reusing the old immutable URL can therefore return stale
module index bytes from browser or intermediary caches. Deploy the matching host and framework together and reload after the new worker activates.

Repositories with the legacy `published` dictionary or older `url`, `hash`, or `integrity` version-entry properties require a new catalog. Pack rejects incompatible catalogs
and preserves their selections and artifacts. Build into a fresh destination and pack every required version from its corresponding source
revision. For source that already produces a complete package, the format change leaves the canonical generation hashing algorithm intact. To preserve repository metadata, copy the previous catalog's metadata fields into the
[authored source index](#source-repository-metadata), keeping tags in their published order. Move metadata from existing Pack scripts into
the same file and remove the metadata arguments.

Deploy the stable host Bootstrap with a catalog selecting framework generations that publish the compatible versioned Bootstrap. Republish
older framework generations before deploying them with this host. Legacy 16-character generation directories acquire a different name when
regenerated with full digests. Reload existing tabs after an incompatible Service Worker update.
See [Service Worker mappings](110-service-worker.md).

## Production startup validation

The Cookbook runs from the generated production repository and the host bootstrap files on a static HTTP server. The Chromium integration test
packs the bundled modules, reads the actual ZIPs through the Service Worker extractor, and launches the Cookbook with the real bootstrap and
worker. It exercises same-origin startup at `/` and `/apps/demo/`, cross-origin package hosting, friendly routes, a compiled HTML Page,
and incremental generation selection in the same profile. See [Static production hosting](40-hosting.md#static-production-hosting).

Use a current Chromium executable by setting `XSHELL_TEST_BROWSER` before running the .NET tests. To run just the integration test after building:

```bash
dotnet test/DProjects.XShell.Test/bin/Release/net10.0/DProjects.XShell.Test.dll --filter-class DProjects.XShell.Test.ProductionRuntimeTests
```

The developer supplies the static host and uploads the repository when needed. Features that call backend services still require the appropriate
endpoints, including Temp uploads and hosted filesystems.

## Authoring rules that remain valid

Modules and the framework may be authored as `index.json` or `index.jsonc`. The host or Pack supplies the generated `files`, `hash`,
`builtAt`, `configUrl`, and `assets.path` fields as applicable. Physical module indexes reserve the entire `assets` object for Bootstrap.
Bootstrap uses the selected repository inventory for physical worker mappings and the pinned Modules service inspection snapshot.
The owning module index carries its inventory at the root, including for XShell.

See [Bootstrap](10-bootstrap.md), [Hosting](40-hosting.md), [Modules](30-modules.md), and [Service Worker](110-service-worker.md).
