# ADR-0001: Asset URL Namespace

This record describes the architectural role of a stable URL namespace for assets managed by the XShell service worker.

## Status

Implemented; the checked-in namespace is a compatibility boundary.

## Context

Framework and module resources can originate from different directories or URLs. Stable application-visible paths let imports, pages, styles, components, and icons refer to a consistent namespace while the service worker maps requests to their actual source directories.

## Current implementation

[ADR-0026](0026-virtual-runtime-asset-addressing.md) supersedes the authored setting described below. Bootstrap now generates the same fixed namespace.

The original checked-in XShell configuration authored `xshell.assets.basePath` as `app:/_assets`. The versioned framework Bootstrap initializes the effective
base explicitly as `/_assets`, then derives paths such as `/_assets/xshell/0.9.0.dev` and `/_assets/<module-id>/<generation>`. It sends corresponding
rules to the service worker. Dynamic selection of another virtual base is not currently implemented by the host.

The `/_assets` namespace must remain stable unless a separate compatibility decision changes it.

## Implemented V0 generation identity contract

Development generations are named `<version>.dev`; they do not require a package content hash and are not content-addressed snapshots. Published
generations are immutable and named `<version>.<hash>`, where `hash` is the generated package-level identity. The runtime asset URL form is
`/_assets/<module-id>/<generation>/...`, including `xshell` as a module id for framework assets.

Bootstrap uses `.dev` when the selected repository entry declares `dev`. A production generation uses the selected entry's full SHA-256 generation
hash. The selected generation determines the virtual path regardless of the application's environment. Production applications reject Development
generations in both the root graph and Profile extensions. Service Worker rule sources use the resulting generation-qualified paths.

The Service Worker owns one persistent application-scope registry. Registration is additive and serialized. Canonical `src` identifies an
immutable mapping. ZIP registrations require both `dst` and the expected digest from initial registration. Changing either rejects the
complete batch.
Different generation paths coexist across tabs and worker restarts. V0 has no per-tab mapping state and does not expire or garbage-collect old
generations. A development mapping remains immutable while the files at its physical destination may change; same-version tabs share that mutable
source, and different `.dev` versions may coexist. Reload, not HMR, is the V0 boundary for loading current development configuration, inventories,
and resources. See [Service Worker](../10-architecture/110-service-worker.md#development-generations) for the canonical details.

## Consequences

The base affects resolver definitions, module paths, service-worker scope behavior, and bookmarked or cached resource URLs. Changing it may be
breaking.

Development applications that previously loaded ZIP packages can retain their old `.dev` mapping records. Startup with the corrected framework
Bootstrap registers hashed paths additively. See [Existing mappings](../10-architecture/110-service-worker.md#existing-mappings).

## Implementation boundaries

App base paths and generated worker mappings are implemented. Bootstrap does not create an import map.
Prefix validation/collision policy and inventory-hash-based cache versioning are not established V0 guarantees. The worker serves expanded
directories and ZIP-backed destinations. A destination pathname ending in `.zip` selects runtime ZIP loading. The worker verifies the complete
immutable ZIP against its physical artifact digest from the repository inventory before parsing. Cache Storage and the worker's in-memory
package index use the physical URL and expected digest as package identity within the deployment scope.
See [ZIP package verification](../10-architecture/110-service-worker.md#zip-package-verification).

## Related documentation

- [Service Worker](../10-architecture/110-service-worker.md)
- [Modules](../10-architecture/30-modules.md)
- [Resolvers](../10-architecture/80-resolvers.md)
