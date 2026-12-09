# Packaging

A **Module Repository** makes modules and their versions available through one repository index. Pack builds reusable module
packages from authored source files and incrementally publishes them with their catalog to a local production repository. The developer hosts or
uploads the resulting repository. Host-owned application startup is a separate step.

## Implemented development representation

`DevelopmentMiddleware` [serves development repositories](40-hosting.md#development-repository-endpoints) in the format consumed by bootstrap:

- one repository index at `index.json` relative to the configured mount, with versions and dependencies for each discoverable module;
- generation URLs such as `/<module-id>/<version>.dev/manifest.json`; and
- strict-JSON descriptors with generated physical file inventories.

`FilesIndexer` produces sorted package-relative entries containing `path`, `size`, and a lowercase SHA-256 content hash. A separate
`ResourceMetadataBuilder` enriches recognized Pages, Components, Commands, Queries, contracts, and JSON Schemas with optional `resource` metadata.
Development descriptor generation replaces stale inventory on the owning local module or framework definition without editing the authored JSONC
file. Bootstrap then normalizes each file path into `/_assets/<id>/<generation>/...` while retaining descriptive resource metadata literally.

JavaScript metadata is extracted statically from default-exported definition objects and is never executed. Development inventories retain authored
HTML SFC paths and inspect their embedded definitions through the existing HTML section parser. Pack compiles HTML to JavaScript first and enriches
the resulting staged `.js` entry. Static `contract.tags` arrays are validated and copied in declaration order to `file.resource.tags`; dynamic
expressions are rejected. Standalone JSON contracts receive the same projection. Module tags remain authored module metadata and are not propagated
to resources. Markdown Pages may use their first ATX heading as a title; other Markdown metadata is not inferred.

## Implemented reusable package mechanisms

Run Pack with a source directory and a destination local package repository. Serve the resulting files with
`StaticFilesMiddleware` or another static host, and point `XShellWebMiddleware`’s `options.repositories` at the published index.

```bash
xshell pack ./resources/x-demo ./repository
xshell pack ./resources ./repository --keep-generations
xshell pack ./resources ./repository --id xshell-official --label "XShell Official" --description "Official XShell modules."
xshell pack ./resources ./repository --author "XShell Team" --website "https://example.test" --icon "x-module"
xshell pack ./resources ./repository --tags framework --tags ui --tags utilities
```

The optional `--id`, `--label`, `--description`, `--author`, `--website`, and `--icon` flags set repository metadata independently. Omitting a flag
preserves its field on incremental publication and defaults it to an empty string in a new repository. Use an empty value, such as `--id=`, to clear it.
Repeat `--tags` once per tag to replace the entire ordered collection. Omit `--tags` to preserve the published tags or to use `[]` for a new repository.
Use `--tags=` by itself to clear all tags. Pack rejects invalid identifiers and duplicates.
If stored tags are invalid, supply valid replacement tags or clear them explicitly to publish. Pack uses the default empty string for an
omitted flag whose stored descriptive value is missing or has a different type.

When the source has a `manifest.json` or `manifest.jsonc`, Pack builds that module. Otherwise, Pack checks the source directory's immediate children
for manifests and skips directories without one, such as `bootstrap`. Pack rejects ambiguous or invalid manifests, duplicate module IDs, and empty
sources. A manifest in a directory named `xshell` is classified as the framework descriptor.

The `PackageBuilder` service stages each source, compiles normal-module JavaScript, HTML and CSS, and preserves framework resources as authored.
It enriches the owning descriptor's inventory and derives a 16-character content hash from the sorted canonical paths and bytes. The deterministic
archive contains the canonical manifest and packaged resources. Each published generation has the same two-file layout, including XShell. The repository root holds the discovery index.

```text
repository/
├── index.json
└── <id>/
    └── <version>.<hash>/
        ├── manifest.json
        └── module.zip
```

The published descriptor sets the owning definition's `assets.url` to `url:./module.zip`. Each module keeps its authored dependency requirements
and configuration contributions. Pack builds only the discovered sources, so including XShell requires an explicit XShell source. Pack manages
staging and reports each resulting manifest path. The destination-independent builder produces complete staged packages, and the repository
publisher installs packages and commits the catalog.

Both environments publish dependencies in declaration order. Bootstrap traverses that order when composing configuration, so the owning
dependency map retains its declaration order in canonical and published manifests and in the metadata returned by the package builder. Other JSON
object keys are still sorted for canonical hashing. A package produced by an earlier Pack that sorted its dependency map can now have a new hash
for the same authored source. Use `--keep-generations` to keep the earlier generation available.

## Production index documents

The [repository index schema](../50-specifications/index.md#repository-index-schemas) describes the shared Development and Production format.
The root `index.json` maps module IDs to `versions` objects. Each semantic version selects one generation with a manifest URL, hash, and direct
dependency map.

```json
{
    "id": "xshell-official",
    "label": "XShell Official",
    "tags": ["framework", "ui", "utilities"],
    "modules": {
        "x": {
            "versions": {
                "0.9.0": {
                    "url": "x/0.9.0.b72e491ac91f283b/manifest.json",
                    "hash": "b72e491ac91f283b",
                    "dependencies": { "xshell": "module:xshell:latest" }
                }
            }
        },
        "xshell": {
            "versions": {
                "0.9.0": {
                    "url": "xshell/0.9.0.1a2b3c4d5e6f7890/manifest.json",
                    "hash": "1a2b3c4d5e6f7890",
                    "dependencies": {}
                }
            }
        }
    }
}
```

Bootstrap accepts relative manifest URLs resolved against the root index and absolute HTTP(S) URLs. Pack writes and validates the canonical
local URL `<module-id>/<version>.<hash>/manifest.json`, with a 16-character lowercase hexadecimal hash. Development uses
`<module-id>/<version>.dev/manifest.json` and the hash value `dev`. Each entry includes a dependency map, including an empty object when the
owning definition declares no dependencies.

Generated indexes include the `id`, `label`, `description`, `author`, `website`, and `icon` strings, which default to empty strings.
The optional `tags` field defaults to `[]` and preserves the order of unique lowercase kebab-case identifiers. It follows the
[shared tag rules](../20-components/10-manifest.md#shared-contract-model) and has no effect on resolution.

`RepositoryIndexBuilder` generates the Development catalog from authored descriptors and merges built package metadata into the Production
catalog. It serializes module and version keys in ordinal order and preserves dependency declaration order for bootstrap composition.

Published version keys support full SemVer, including prerelease and build metadata. Browser bootstrap selects plain `major.minor.patch`
versions and supports exact versions, `latest`, and caret and tilde requirements with a full plain version. The schema checks the
`module:<id>:<requirement>` shape and bootstrap checks that dependency IDs match their references when traversing the graph.

## Incremental publication and recovery

The root index is authoritative for the last successfully published generation of each module and semantic version. Pack adds new modules and
versions and replaces the selection when a published version gets a new hash. Repacking identical content preserves the selection and skips
the catalog write when the serialized contents match. Pack rejects duplicate incoming selections and conflicting metadata for an identical hash.

Pack holds an exclusive lock on a stable sibling file such as `.repository.pack.lock` from catalog read through commit. It parses and validates the
existing index, builds the incoming packages, and prepares the merged catalog in memory. Before installation it validates the previously
selected manifests and archive files. When reusing an existing incoming generation, it verifies the archive contents and the published
manifest against the staged package.

After installing every required generation directory, Pack writes the new catalog to a temporary file beside the old catalog and atomically
renames it to `index.json`. A failure before that rename preserves the previous catalog. Installed but unindexed generations remain on disk and
can be validated and reused by retrying the same Pack command. Restore a lost catalog from backup to recover its selections. Generation directory
names alone cannot identify which hash was last published.

### Generation retention

By default, Pack reads the selected hash from the committed catalog and removes the other recognized `<version>.<hash>` directories for each
module and exact semantic version included in the run. Publishing a new semantic version keeps all existing version selections and their packages.
Only publication of the same version can prune its generation history. Other modules and their generation history stay available until packed.

Cleanup runs after catalog replacement or validation of an unchanged catalog, while Pack still holds the publication lock. It skips unrelated
directory names, files beside the generation directories, and paths or generation contents with symbolic links, junctions, or other reparse points.
If cleanup cannot remove an eligible directory, Pack reports a warning and continues where possible. The catalog and its selected packages are
already published. Retry the same Pack command to finish cleanup, including after an interruption. An identical repack can clean superseded
generations without rewriting the index.

Use `--keep-generations` on any run that should preserve superseded files. The flag affects disk storage and applies only to that invocation.
An existing browser session can retain a Service Worker mapping to a superseded generation. Once Pack removes the directory, uncached requests
through that mapping may fail. Cached ZIPs may still serve requests, but continued availability depends on the browser cache. Use
`--keep-generations` for deployments that need uninterrupted existing sessions, access to old generations, or manual rollback.

### Migrating an existing repository

The single-index format is a breaking change. Upgrade the host bootstrap and publish the converted repository together. Pack rejects legacy or
malformed catalogs before writing packages. Existing generation directories and ZIPs use the same format.

- **Regenerate** into a new directory when the sources for all required module versions are available. Pack each required semantic version and
  verify the new catalog before switching the host to it.
- **Migrate in place** during a publication pause. Back up the root catalog and all per-module indexes. Copy each module's complete `versions`
  map from its old index into `modules.<id>.versions` in the new root catalog. Rebase each manifest URL against the root by prefixing
  `<id>/` for standard Pack output. Keep the selected hashes, dependency order, and root metadata. Check that each entry points to its
  existing manifest and ZIP. Publish the new root index atomically, then remove the obsolete per-module index files from the served repository.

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

Modules and the framework may be authored as `manifest.json` or `manifest.jsonc`. Generated `files`, `hash`, `builtAt`, `configUrl`, and
`assets.path` are effective or publication metadata and should not be manually maintained in normal source manifests. This includes generated
`file.resource` values. A module inventory belongs to its local `modules.<id>` definition; framework inventory belongs to `xshell.files`.

See [Bootstrap](10-bootstrap.md), [Hosting](40-hosting.md), [Modules](30-modules.md), and [Service Worker](110-service-worker.md).
