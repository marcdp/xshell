# Packaging

A **Module Repository** makes modules and their versions available through a repository index and per-module indexes. Pack builds reusable module
packages from authored source files and incrementally publishes them with their indexes to a local production repository. The developer hosts or
uploads the resulting repository. Host-owned application startup is a separate step.

## Implemented development representation

`DevelopmentMiddleware` [serves development repositories](40-hosting.md#development-repository-endpoints) in the format consumed by bootstrap:

- a repository index at `index.json` relative to the configured mount;
- one module index at `/<module-id>/index.json`;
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
xshell pack ./resources ./repository --id xshell-official --label "XShell Official" --description "Official XShell modules."
xshell pack ./resources ./repository --author "XShell Team" --website "https://example.test" --icon "x-module"
xshell pack ./resources ./repository --tags framework --tags ui --tags utilities
```

The optional `--id`, `--label`, `--description`, `--author`, `--website`, and `--icon` flags set repository metadata independently. Omitting a flag
preserves its field on incremental publication and defaults it to an empty string in a new repository. Use an empty value, such as `--id=`, to clear it.
Repeat `--tags` once per tag to replace the entire ordered collection. Omit `--tags` to preserve the published tags or to use `[]` for a new repository.
Use `--tags=` by itself to clear all tags. Pack rejects invalid identifiers and duplicates.

When the source has a `manifest.json` or `manifest.jsonc`, Pack builds that module. Otherwise, Pack checks the source directory's immediate children
for manifests and skips directories without one, such as `bootstrap`. Pack rejects ambiguous or invalid manifests, duplicate module IDs, and empty
sources. A manifest in a directory named `xshell` is classified as the framework descriptor.

The `PackageBuilder` service stages each source, compiles normal-module JavaScript, HTML and CSS, and preserves framework resources as authored.
It enriches the owning descriptor's inventory and derives a 16-character content hash from the sorted canonical paths and bytes. The deterministic
archive contains the canonical manifest and packaged resources. Each published generation has the same two-file layout, including XShell. The root and each module have their own index.

```text
repository/
├── index.json
└── <id>/
    ├── index.json
    └── <version>.<hash>/
        ├── manifest.json
        └── module.zip
```

The published descriptor sets the owning definition's `assets.url` to `url:./module.zip`. Each module keeps its authored dependency requirements
and configuration contributions. Pack builds only the discovered sources, so including XShell requires an explicit XShell source. Pack manages
staging and reports each resulting manifest path. The destination-independent builder produces complete staged packages, and the repository
publisher installs packages and indexes.

Development module indexes emit dependencies in declaration order. Bootstrap traverses that order when composing configuration, so the owning
dependency map retains its declaration order in canonical and published manifests and in the metadata returned by the package builder. Other JSON
object keys are still sorted for canonical hashing. A package produced by an earlier Pack that sorted its dependency map can now have a new hash
for the same authored source. The earlier generation stays in the repository.

## Production index documents

The [repository index schemas](../50-specifications/index.md#repository-index-schemas) describe the shared Development and Production formats.
At the repository root, `index.json` maps module IDs to module index URLs.
Generated repository indexes always include `id`, `label`, `description`, `author`, `website`, and `icon` strings, defaulting to empty strings.
`tags` is an ordered array of unique lowercase kebab-case identifiers using the [shared tag rules](../20-components/10-manifest.md#shared-contract-model).
It defaults to `[]`. Bootstrap accepts older indexes that omit metadata fields. Tags describe the repository and have no effect on identity,
precedence, or resolution.

```json
{
    "id": "xshell-official",
    "label": "XShell Official",
    "description": "Official XShell modules.",
    "author": "XShell Team",
    "website": "https://example.test",
    "icon": "x-module",
    "tags": ["framework", "ui", "utilities"],
    "modules": {
        "x": { "url": "x/index.json" }
    }
}
```

Each module, including XShell, has an `index.json` that selects one manifest per published semantic version. Relative module index URLs
resolve against the repository index, and relative manifest URLs resolve against the module index. Both links can also use absolute URLs.
Pack writes relative manifest URLs such as `0.9.0.b72e491ac91f283b/manifest.json` alongside immutable generations.
Development writes URLs such as `0.9.0.dev/manifest.json` and omits the package hash.

```json
{
    "module": "x",
    "versions": {
        "0.9.0": {
            "url": "0.9.0.b72e491ac91f283b/manifest.json",
            "hash": "b72e491ac91f283b",
            "dependencies": { "xshell": "module:xshell:latest" }
        }
    }
}
```

`ModuleIndexBuilder` generates version entries directly from built package metadata and can parse and merge strict local production indexes in memory.
An identical version and hash keep their selection when the metadata matches. A new hash replaces that version's selection, and other versions
keep their existing entries. Ambiguous selections and conflicting metadata are rejected. The merge leaves historical generation directories intact.

`RepositoryIndexBuilder` derives the catalog from the complete set of module indexes. Each catalog entry contains only `url`. Module and version
keys serialize in ordinal order, and dependencies retain their declaration order for bootstrap composition.

Published version keys support full SemVer, including prerelease and build metadata. Browser bootstrap selects plain `major.minor.patch`
versions and supports exact versions, `latest`, and caret and tilde requirements with a full plain version. The schema checks the
`module:<id>:<requirement>` shape and leaves requirement matching to bootstrap. An omitted `dependencies` field defaults to an empty map there.

The schemas describe document structure for tooling. Bootstrap uses its own checks, preserves repository precedence, and can skip malformed
catalog links while using the rest of the catalog. It checks dependency keys against their references during graph resolution and verifies
resolved URL restrictions and Production hash presence. Pack validates its local layout, requires a 16-character lowercase hexadecimal hash
and an explicit dependency map, and checks generation conflicts. The interchange schema allows other nonempty hash strings.

## Incremental publication and recovery

Immutable directories are authoritative for package content. Module indexes select the generation for each version, and the repository index is
derived from those indexes. Pack preserves unrelated indexes and historical packages. Package directories from an older repository without module
indexes stay unadvertised until their sources are explicitly packed. A later successful Pack can reconstruct a missing or stale repository index.
Legacy files such as `release.json` stay in place.

Pack exclusively opens a stable sibling file such as `.repository.pack.lock` for the complete read-modify-write operation. Concurrent writers
either acquire that lock or receive a publication-lock error. The lock file stays outside the deployable repository.

Before installing packages, the publisher validates existing module indexes and their selected manifests and archive files. When reusing an incoming
generation, it also verifies the archive contents and the published manifest against the staged package. A repeated pack of identical content keeps
the original package files and skips index writes when the serialized contents match.

The publisher installs immutable generations first. It writes each changed module index through a same-directory temporary file and atomic rename,
then updates the repository index last. Each index replacement is atomic. Readers can observe a mixture of completed module updates during publication.
If the operation fails or is cancelled, completed updates and unreferenced packages may remain. Run Pack again after resolving the error to finish
publication.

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
