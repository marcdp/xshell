# ADR-0006: Repository Resolution and Host-Owned Bootstrap

## Status

Implemented for development hosting, browser bootstrap, and incremental publication of local production repositories. Chromium integration verifies static Cookbook startup from production ZIPs.

## Context

The previous browser bootstrap loaded a framework `bootstrap.js`, started from a root manifest URL, and recursively discovered module documents from
authored `modules.<id>.configUrl` entries. That coupled package discovery to configuration composition and made the selected framework generation
responsible for host startup.

The current host needs ordered repository precedence, version selection before manifest download, dependency metadata independent of manifest
composition, and one stable startup pipeline that can select the XShell runtime like any other module generation.

## Decision

The host owns browser bootstrap through `bootstrap/index.js` and supplies:

- a root `module:<id>:<requirement>` reference;
- an application base path and parameters;
- an application environment;
- ordered repository index URLs through repeatable `xshell:app.repository` metadata; and
- the Temp service URL.

Repository indexes locate module indexes. Version entries locate immutable or development manifests and declare direct dependencies.
Bootstrap recursively resolves those dependencies and selects the highest compatible stable generation from the first suitable repository.
It registers one generation per module ID, rejecting a conflict in version or manifest URL as soon as the second reference resolves.
Graph traversal rejects cycles and orders the selected manifests for the separate configuration merge with the root last.

The selected root module is the host's entry point for dependency resolution. [ADR-0008](0008-user-installed-modules.md) adds explicit browser-local
selections as entry points using the same ordered repositories and version resolver. Bootstrap preserves the selected root's identity and hosting
context in `config.app`.

Downloaded manifests do not introduce packages through authored `configUrl` entries. `configUrl` remains valid generated metadata identifying each
selected manifest. `assets.url` remains the physical resource-container URL, and generated `assets.path` remains the virtual generation namespace.

The host generates resolver rules and Service Worker mappings, imports the selected framework runtime entry, deep-freezes the effective
configuration, and calls `xshell.init(config)`. There is no version-specific bootstrap script and no separate pre-init validation call.

## Version contract

The browser supports exact stable `major.minor.patch`, `latest`, and fully specified caret and tilde requirements. It does not support `*`, shortened
ranges, prerelease selection, build-metadata selection, or general npm SemVer expressions. Repository/index builders may accept a wider manifest
version syntax; index production and browser selectability are intentionally documented separately.

## Consequences

Repository order is an application host policy. Unavailable repositories can be skipped when later repositories satisfy resolution.
`config.app.repositories` retains all configured repositories in order. Each entry contains the index URL, an ID that defaults to that URL,
and any metadata available from that index.
The module index is part of the resolution contract and must contain direct dependencies in each version entry.

The virtual resource namespace remains `/_assets`. The current host sets it explicitly. The Service Worker registry can retain multiple selected
generations without changing effective application configuration.

Development middleware generates repository and module indexes on demand. Pack installs immutable packages, then atomically replaces affected
module indexes and derives the repository index from the complete set of module indexes. Dependency order is preserved. The repository index in both
environments contains each module index URL. Bootstrap selects versions directly from the module index, so the former `latest` catalog field is removed.

Repository publication uses a stable local lock and atomic replacement for individual indexes. Completed module updates can become visible before
the repository index update. The developer supplies hosting and application startup files.

## Related documentation

- [Bootstrap](../10-architecture/10-bootstrap.md)
- [Configuration](../10-architecture/20-configuration.md)
- [Modules](../10-architecture/30-modules.md)
- [Hosting](../10-architecture/40-hosting.md)
- [Packaging](../10-architecture/50-packaging.md)
