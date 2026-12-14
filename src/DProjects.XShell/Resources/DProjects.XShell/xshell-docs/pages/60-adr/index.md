# Architecture Decision Records

This section records significant XShell design decisions, their context, and implementation status.

## Records

- [ADR-0001: Asset URL Namespace](0001-asset-url-namespace.md) — Providing stable application URLs for service-worker-managed assets.
- [ADR-0002: JSONC Specifications](0002-jsonc-specifications.md) — JSONC authoring, nested composition, and effective-config validation.
- [ADR-0003: Navigation](0003-navigation.md) — Implemented hash/path modes and intents outside V0.
- [ADR-0004: Properties and State](0004-properties-and-state.md) — Separating public component properties from internal reactive state.
- [ADR-0005: Area and Menu Composition](0005-area-menu-composition.md) — Application-owned Areas and reusable module menu slots.
- [ADR-0006: Repository Resolution and Host-Owned Bootstrap](0006-repository-resolution-and-host-bootstrap.md) — Repository version selection
  and the root-module/application distinction. ADR-0016 supersedes host ownership of application startup.
- [ADR-0007: Client-side Realm Identity](0007-client-realm-identity.md) — Superseded by ADR-0010; historical browser-local Principal architecture.
- [ADR-0008: User-installed Modules](0008-user-installed-modules.md) — Browser-local selections, bootstrap composition, and recovery.
- [ADR-0009: Cooperative IndexedDB Maintenance](0009-cooperative-indexeddb-maintenance.md) — Coordinating storage generations, reset, and removal.
- [ADR-0010: Vault Identities and owned Connections](0010-vault-identities.md) — Historical Vault Identity architecture. ADR-0013 supersedes its Identity storage,
  Connection ownership and public Identity API.
- [ADR-0011: Application Profiles](0011-profiles.md) — Immutable startup identity, legacy-compatible storage namespaces, and cooperative removal.
- [ADR-0012: Declarative charts with native SVG](0012-native-svg-charts.md) — Plot composition, shared scales, and distributed SVG drawing.
- [ADR-0013: First-class Identities and Vault resource ownership](0013-first-class-identities-and-vault-ownership.md) — Accepted and implemented.
  Independent Identities own Vault resources. Profile-scoped generations protect internal replacement.
- [ADR-0014: Identity Providers](0014-identity-providers.md) — Provider registration, scoped workflows, and recoverable provisioning.
- [ADR-0015: Server Auth subsystem](0015-server-auth-subsystem.md) — Server Auth configuration and Login Provider infrastructure implemented. Shared challenge protocol and HTTP exposure proposed.
- [ADR-0016: Versioned framework Bootstrap](0016-versioned-framework-bootstrap.md) � Stable host selection and self-contained framework startup.
- [ADR-0017: Repository published artifacts](0017-repository-published-artifacts.md) records catalog-based Bootstrap discovery and native script integrity.
- [ADR-0018: Repository file inventories](0018-repository-file-inventories.md) records shared file metadata and integrity conversion.
- [ADR-0019: Repository-owned physical assets](0019-repository-owned-physical-assets.md) records artifact ownership and hexadecimal worker hashes.
- [ADR-0020: Unified module indexes](0020-unified-module-indexes.md) records the descriptor and exclusive configuration ownership.
- [ADR-0021: Application-root startup configuration](0021-application-root-startup-configuration.md) records the superseded startup document and Bootstrap version 6.
- [ADR-0022: Structured application configuration](0022-structured-application-configuration.md) records structured handler and application contributions.
- [ADR-0023: Flattened framework index](0023-flattened-framework-index.md) records root-level framework configuration.
- [ADR-0024: Explicit index document types](0024-explicit-index-document-types.md) records the required physical document discriminator.
- [ADR-0025: Versioned Service Worker delegation](0025-versioned-service-worker.md) records executable repository authorization, preflight, and activation.
- [ADR-0026: Virtual runtime asset addressing](0026-virtual-runtime-asset-addressing.md) records effective assets, worker mappings, and active inspection.
- [ADR-0027: Named application Bootstrap archives](0027-named-application-bootstrap-archives.md) records static deployment artifacts produced by Pack.

## Conventions

New ADRs receive the next sequential number. ADR numbers are permanent: they are never reused, and accepted or superseded ADRs are not renumbered.
Filenames use `NNNN-short-description.md`.

Each record states its decision status explicitly; a draft record must not be treated as a final architectural decision.

## Related documentation

- [XShell documentation](../)
- [Architecture](../10-architecture/)
