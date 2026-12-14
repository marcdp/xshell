# ADR-0024: Explicit index document types

## Status

Implemented for repository and module indexes. The historical application document and its discriminator were superseded by
[configuration embedded in the application scripts](../50-specifications/application.md#application-startup-configuration).

## Context

Application startup documents, repository catalogs, and owning module definitions share the filename `index.json`. Source repository metadata shares
the name as well. Pack previously used the presence or absence of module fields to distinguish source indexes, so a malformed document could be routed
to the validator for a different contract.

## Decision

Every XShell index declares a case-sensitive root `type`. Application startup uses `application`, authored repository metadata and generated catalogs
use `repository`, and owning definitions use `module`. The framework uses the module contract with the reserved `xshell` identity. Readers verify the
declared type against the operation and location before validating the remaining fields.

Pack uses the type to select an individual module or a source repository. A repository root may omit its authored metadata index. Discovery remains
limited to immediate module directories, and ordinary nested resources such as `/data/index.json` have no discriminator requirement.

The type belongs to the physical document. The stable host validates application and repository indexes. The versioned framework validates the module
index after physical verification and validates catalogs it opens independently. Effective configuration and runtime repository metadata omit the discriminator.

## Consequences

Add the correct type to authored indexes and rebuild Production repositories in a fresh destination. Existing immutable generations keep their original
bytes. The new canonical module index bytes produce a new generation hash with the existing algorithm. Deploy the host and framework Bootstraps at
compatibility version 8 together so older framework readers cannot consume the new index contract. Server-hosted applications receive the new application
index automatically. Static hosts update their authored startup files. The Service Worker mapping protocol remains at version 2.

This supplements [ADR-0020](0020-unified-module-indexes.md), [ADR-0021](0021-application-root-startup-configuration.md), and
[ADR-0023](0023-flattened-framework-index.md) with the explicit classification and supersedes their earlier index examples and compatibility requirements.
