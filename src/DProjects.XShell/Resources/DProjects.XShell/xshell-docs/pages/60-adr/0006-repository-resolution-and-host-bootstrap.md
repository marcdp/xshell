# ADR-0006: Repository Resolution and Host-Owned Bootstrap

## Status

Implemented for development hosting, browser bootstrap, and incremental publication of local production repositories. Chromium integration verifies static Cookbook startup from production ZIPs.

[ADR-0016](0016-versioned-framework-bootstrap.md) supersedes host ownership of application startup. The stable host continues to own
ordered repository discovery, framework selection and the application Service Worker script.

[ADR-0017](0017-repository-published-artifacts.md) supersedes the version-entry representation and host manifest discovery described below.

[ADR-0021](0021-application-root-startup-configuration.md) supersedes the HTML startup inputs described below.

## Context

The previous browser bootstrap loaded a framework `bootstrap.js`, started from a root manifest URL, and recursively discovered module documents from
authored `modules.<id>.configUrl` entries. That coupled package discovery to configuration composition and made the selected framework generation
responsible for host startup.

The current host needs ordered repository precedence, version selection before manifest download, dependency metadata independent of manifest
composition, and one stable startup pipeline that can select the XShell runtime like any other module generation.

## Decision

> See [Bootstrap](../10-architecture/10-bootstrap.md) for the current application template location and startup URL.

The host owns browser bootstrap through `bootstrap/index.js` and supplies:

- a root `module:<id>:<requirement>` reference;
- an application base path and parameters;
- an application environment;
- ordered repository index URLs through repeatable `xshell:app.repository` metadata; and
- the Temp service URL.

Each repository index lists an ordered generation history for each module. Each generation's composite version identifies its physical directory,
with its own direct dependencies and artifact inventory. Bootstrap selects the highest compatible stable version from the first suitable repository,
then uses that semantic version's last entry to resolve its dependencies.
It registers one generation per module ID, rejecting a conflict in version, manifest URL, generation hash, or expected digest as soon as the second reference resolves.
Graph traversal rejects cycles and orders the selected manifests for the separate configuration merge with the root last.

The selected root module is the host's entry point for dependency resolution. [ADR-0008](0008-user-installed-modules.md) adds explicit browser-local
selections as entry points using the same ordered repositories and version resolver. Bootstrap preserves the selected root's identity and hosting
context in `config.app`.

Downloaded manifests do not introduce packages through authored `configUrl` entries. `configUrl` remains valid generated metadata identifying each
selected manifest. `assets.url` remains the physical resource-container URL, and generated `assets.path` remains the virtual generation namespace.

Under the original decision, the host generated resolver rules and Service Worker mappings, imported the selected framework runtime entry,
deep-froze configuration, and called `xshell.init(config)`. ADR-0016 moves those responsibilities into a version-specific Bootstrap.

## Version contract

The browser supports exact stable `major.minor.patch`, `latest`, and fully specified caret and tilde requirements. It does not support `*`, shortened
ranges, prerelease selection, build-metadata selection, or general npm SemVer expressions. Repository/index builders may accept a wider manifest
version syntax; index production and browser selectability are intentionally documented separately.

## Consequences

Repository order is an application host policy. Unavailable repositories can be skipped when later repositories satisfy resolution.
`config.app.repositories` retains all configured repositories in order. Each entry contains the index URL, an ID that defaults to that URL,
and any metadata available from that index.
Each repository version entry includes its dependency map in declaration order.

The virtual resource namespace remains `/_assets`. The current host sets it explicitly. The Service Worker registry can retain multiple selected
generations without changing effective application configuration.

Development middleware generates the root catalog on demand. Both Development and repository-wide Pack read metadata from the optional
[authored source index](../10-architecture/50-packaging.md#source-repository-metadata). Pack holds a local publication lock, installs immutable packages, then atomically
replaces the root catalog. The catalog is the publication boundary for every selection in the batch. The developer supplies hosting and
application startup files.

Production generation identities use the full SHA-256 digest of canonical package content in lowercase hexadecimal. The production catalog records
separate SHA-256 integrity for each selected published manifest. The external manifest carries the digest of its ZIP.
The canonical manifest embedded in the ZIP omits publication integrity, preserving the existing generation hashing algorithm. Bootstrap and
module inspection use native Fetch to verify production manifest bytes against the selected trusted repository index before parsing and applying
semantic checks. The Service Worker uses the manifest's ZIP digest to verify network and cached ZIP bytes before parsing the archive. Development
manifests and directory mappings omit artifact integrity.
See [Artifact integrity](../10-architecture/50-packaging.md#artifact-integrity).

Pack appends new generations and moves reselected historical entries to the end of the array. By default the commit removes superseded entries
for the exact module and semantic version pairs in the batch, then Pack cleans up their directories under the lock.
`--keep-generations` preserves history entries and directories.

## Superseded indexing decisions

The original repository-driven design used a root catalog of module index URLs. Per-module indexes selected generations and were committed
individually before Pack updated the root catalog. That layout and its individual publication boundaries were superseded by the single
repository index. The earlier `latest` catalog field and semantic-version-keyed generation maps are retired. See the [migration instructions](../10-architecture/50-packaging.md#migrating-an-existing-repository).

The initial single-index publisher kept all superseded generation directories. This behavior is now available through the
[retention option](../10-architecture/50-packaging.md#generation-retention).

Earlier generation addresses used only the first 16 hexadecimal characters of the canonical hash. Production now uses all 64 characters, preserving
the hashing inputs and giving regenerated packages distinct URLs. Regenerate catalogs that use the old representation, lack artifact integrity,
or use the older two-level layout. Retention leaves legacy generation directories untouched.

## Related documentation

- [Bootstrap](../10-architecture/10-bootstrap.md)
- [Configuration](../10-architecture/20-configuration.md)
- [Modules](../10-architecture/30-modules.md)
- [Hosting](../10-architecture/40-hosting.md)
- [Packaging](../10-architecture/50-packaging.md)
