# Packaging

XShell builds reusable module packages in a local filesystem repository. Production repository indexes and integration with host-owned startup
remain to be implemented.

## Implemented development representation

In Development, `ResourcesMiddleware` provides the representation consumed by the active bootstrap:

- a repository index at `/_resources/DProjects.XShell/index.json`;
- one module version index at `/<module-id>/index.json`;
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

Run Pack with a source directory and a destination local package repository.

```bash
xshell pack ./resources/x-demo ./repository
xshell pack ./resources ./repository
```

When the source has a `manifest.json` or `manifest.jsonc`, Pack builds that module. Otherwise, Pack checks the source directory's immediate children
for manifests and skips directories without one, such as `bootstrap`. Pack rejects ambiguous or invalid manifests, duplicate module IDs, and empty
sources. A manifest in a directory named `xshell` is classified as the framework descriptor.

The `PackageBuilder` service stages each source, compiles normal-module JavaScript, HTML and CSS, and preserves framework resources as authored.
It enriches the owning descriptor's inventory and derives a 16-character content hash from the sorted canonical paths and bytes. The deterministic
archive contains the canonical manifest and packaged resources. Each published generation has the same layout, including XShell.

```text
<id>/<version>.<hash>/
├── manifest.json
└── module.zip
```

The published descriptor sets the owning definition's `assets.url` to `url:./module.zip`. Each module keeps its authored dependency requirements
and configuration contributions. Pack builds only the discovered sources, so including XShell requires an explicit XShell source. Pack manages
staging and publication, calls the builder to validate existing generations under the publication lock, and reports each resulting manifest path.

Development version indexes emit dependencies in declaration order. Bootstrap traverses that order when composing configuration, so the owning
dependency map retains its declaration order in canonical and published manifests and in the metadata returned by the package builder. Other JSON
object keys are still sorted for canonical hashing. A package produced by an earlier Pack that sorted its dependency map can now have a new hash
for the same authored source. The earlier generation stays in the repository.

## Current production boundary

Pack produces package files for a local repository. Production repository and version indexes, remote publication, and host-owned application
startup are separate steps. Existing distribution files such as `release.json` are left in place.

The following runtime behavior is already implemented.

- bootstrap accepts HTTP(S) repository, module-index, manifest, expanded-directory, and ZIP asset URLs subject to browser fetch/CORS and CSP;
- non-Development generations require an index-provided hash and use `<version>.<hash>` virtual paths;
- descriptor inventories are self-contained and require no separate inventory request; and
- the Service Worker supports expanded-directory and ZIP-backed mapping destinations.

The Service Worker fetches and caches a ZIP package, parses the supported ZIP subset, and serves individual virtual resource requests.

## Authoring rules that remain valid

Modules and the framework may be authored as `manifest.json` or `manifest.jsonc`. Generated `files`, `hash`, `builtAt`, `configUrl`, and
`assets.path` are effective or publication metadata and should not be manually maintained in normal source manifests. This includes generated
`file.resource` values. A module inventory belongs to its local `modules.<id>` definition; framework inventory belongs to `xshell.files`.

See [Bootstrap](10-bootstrap.md), [Hosting](40-hosting.md), [Modules](30-modules.md), and [Service Worker](110-service-worker.md).
