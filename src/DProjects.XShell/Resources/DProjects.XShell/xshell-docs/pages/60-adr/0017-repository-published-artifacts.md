# ADR-0017: Repository published artifacts

## Status

Implemented. Supersedes the catalog representation in [ADR-0006](0006-repository-resolution-and-host-bootstrap.md) and host manifest
handling in [ADR-0016](0016-versioned-framework-bootstrap.md).

[ADR-0018](0018-repository-file-inventories.md) supersedes the catalog dictionary and version 2 Bootstrap handoff described below.

## Decision

Repository version entries contain a generation directory URL, dependencies, and a dictionary of published artifacts. The directory
identifies the version and generation. Production catalogs advertise every independently accessible artifact. Pack automatically includes
`/manifest.json` and `/module.zip` and adds the owning descriptor's `package.publish` files. It reuses the computed ZIP digest and encodes
the canonical inventory hashes for the declared files. Development advertises the manifest and declared paths with null digests.

The stable host selects the root graph and resolves the framework Bootstrap from the selected catalog's `published` dictionary. The version
2 handoff passes the pinned graph, the catalog resolver, host inputs, ordered repository metadata, and timings. The selected framework admits
the Profile, extends the graph, and verifies all selected manifests before configuration composition and runtime initialization.

Production uses an integrity-aware module preload followed by import of the same JavaScript module-map URL. The physical HTTP request is
shared with regular caching. A private URL fragment prevents a previous module-map entry for the physical URL from satisfying the preload.
An error stops startup before evaluation. The framework checks that the catalog ZIP digest matches `assets.integrity` in the
verified manifest. The worker continues obtaining the ZIP digest from the verified manifest.

## Consequences

The catalog is the trust anchor for the external Bootstrap and manifest. Production startup requires native module preload support and
applicable CSP and CORS permissions. Pack rejects old catalogs. Regenerate the new format in a fresh destination. The generation hashing
algorithm and existing package layout still apply.

See [Bootstrap](../10-architecture/10-bootstrap.md) and [Packaging](../10-architecture/50-packaging.md).

[ADR-0027](0027-named-application-bootstrap-archives.md) adds named application Bootstrap ZIPs to the same physical artifact inventory.
