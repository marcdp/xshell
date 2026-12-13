# Specifications

Each module has one owning index with a root-level `id` and `version`. Author it as strict `index.json` or JSONC `index.jsonc`. Development
and Production expose the module's strict `index.json` beneath its generation directory. Repository and module indexes are separate documents.
The selected root uses the same module contract. Application startup still comes from host inputs. See [Application metadata](application.md) and [Module configuration](module.md).

## Repository index schemas

The optional source repository's root `index.json` accepts the string properties `id`, `label`, `description`, `author`, `website`, and `icon`,
plus an ordered `tags` array of unique lowercase kebab-case identifiers. Pack and Development use the shared server-side validation in
`RepositoryIndexBuilder` for this authored metadata. The validator rejects generated fields such as `modules`.

Development and Production generate their catalogs using the same metadata vocabulary. The generated format is described by
`xshell/schemas/repository.schema.json`.
The generated `modules` map has a `versions` map for each Module and the framework. Each entry requires `baseUrl`, `dependencies`, and
`files`. The directory URL is relative to the catalog or absolute HTTP(S) and ends with `<version>.<hash>/` for Production or
`<version>.dev/` for Development. Entries in `files[]` contain exactly `path`, `size`, and `hash`, sorted by ordinal path.
Production sizes are non-negative safe integers and hashes are complete lowercase hexadecimal SHA-256. Development uses null for both
metadata values. Paths are unique and resolve within the selected generation directory.

Every entry lists `/index.json` and the files declared by the owning manifest's `package.publish`. Production also lists
`/module.zip`, whose location, size, and hash are supplied by the catalog. The repository inventory describes directly
accessible files. The [manifest inventory](module.md) describes canonical resources. Browser consumers convert individual file hashes
to padded Base64 SRI when calling native integrity APIs.

Bootstrap and Pack apply operational checks in addition to the interchange schema. See
[Packaging](../10-architecture/50-packaging.md#production-index-documents) for examples and the local Pack layout.

## Public contract schemas

[Component Contract](../20-components/10-manifest.md) describes the shared `contract.schema.json` architecture and its Component/Page specializations.
[Services](../10-architecture/100-services.md) describes `service.schema.json` and service contract registration.
[Component Architecture](../10-architecture/60-components.md) describes the inline contract and implementation checked by `component.schema.json`.
[Pages](../10-architecture/70-pages.md) describes the inline Page contract checked by `page.schema.json`.
[Module](module.md#public-contracts) describes why Module configurations have no public contract.
[DataSet JSON](dataset.md) describes the tabular object shape in `dataset.schema.json` and its current runtime validation boundary.
