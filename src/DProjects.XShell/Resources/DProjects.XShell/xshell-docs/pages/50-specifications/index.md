# Specifications

Each XShell index requires a case-sensitive root-level `type` that agrees with its location and intended use. The application mount uses
`application`, repository catalogs and authored repository metadata use `repository`, and owning definitions use `module`, including the framework
with ID `xshell`. Readers still validate the document structure. Effective runtime configuration excludes these discriminators.

Each module has one owning index with a root-level `id` and `version`. Author it as strict `index.json` or JSONC `index.jsonc`. Development
and Production expose the module's strict `index.json` beneath its generation directory. Repository and module indexes are separate documents.
The selected application root uses the ordinary module contract. The framework index defines its base configuration directly alongside its metadata.
The generated application script embeds the [startup configuration](application.md#application-startup-configuration).
See [Module configuration](module.md) for the generation-level contract.

## Repository index schemas

The root reserves `/index.json` for the automatic module index and `/module.zip` for the automatic Production archive. The authored name
`/index.jsonc` and the obsolete names `/manifest.json` and `/manifest.jsonc` are also reserved. `package.publish` cannot declare any of these names
or use them as a root directory prefix, regardless of case. Nested paths such as `/data/index.json` and `/data/manifest.jsonc` are ordinary resources.

The optional source repository's root `index.json` requires `type: "repository"` and accepts the string properties `id`, `label`, `description`, `author`, `website`, and `icon`,
plus an ordered `tags` array of unique lowercase kebab-case identifiers. Pack and Development use the shared server-side validation in
`RepositoryIndexBuilder` for this authored metadata. The validator rejects generated fields such as `modules`.

Development and Production generate their catalogs with `type: "repository"` using the same metadata vocabulary. The generated format is described by
`xshell/schemas/repository.schema.json`.
The generated `modules` map has an ordered `versions` array for each Module and the framework. Each entry requires `version`, `dependencies`,
and `files`. The composite `version` is a full SemVer followed by `.<hash>` in Production or `.dev` in Development. Bootstrap resolves
`<module-id>/<version>/` relative to the repository index URL. Composite identities are unique within each module. Array order selects the
last entry for each semantic version. For example, an array containing two generations of `0.9.0` with a generation of `0.9.1` between them
selects the second `0.9.0` for an exact request and the `0.9.1` for `latest`.
Entries in `files[]` contain exactly `path`, `size`, and `hash`, sorted by ordinal path.
Production sizes are non-negative safe integers and hashes are complete lowercase hexadecimal SHA-256. Development uses null for both
metadata values. Paths are unique and resolve within the selected generation directory.

Every entry lists `/index.json` and the files declared by the owning module index's `package.publish`. Production also lists
`/module.zip`, whose location, size, and hash are supplied by the catalog. The repository inventory describes directly
accessible files. The [module index inventory](module.md) describes canonical resources. Browser consumers convert individual file hashes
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
