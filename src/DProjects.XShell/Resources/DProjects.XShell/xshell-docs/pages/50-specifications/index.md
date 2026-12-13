# Specifications

XShell authors configuration as JSONC. The root module uses the same `manifest.jsonc` model as other modules; there is no separate authored
application format. All descriptors use `manifest.json` or `manifest.jsonc`. A descriptor directly inside `xshell/` is an XShell framework
descriptor; a descriptor in every other directory is a module descriptor. Its extension selects the parser, and classification selects the
framework or module structure. See [Root Module and Application Metadata](application.md) for the generated `app` section and [Module](module.md)
for local definitions, repository dependency references, and asset locations.
The root also composes [Areas](../30-subsystems/10-areas.md) from module ids. Areas select named Menus definitions independently of module placement.

The validation boundary is the complete effective configuration after repository resolution, descriptor and embedded-inventory normalization,
merge, Module engine default completion, worker mapping, and resolver generation. The framework Bootstrap imports XShell, deep-freezes the object, and
calls `xshell.init(config)`.
Initialization creates Resolver and Loader and then validates against `xshell/schemas/config.schema.json` before constructing the remaining runtime
services. There is no separate host-side `xshell.validateConfig(config)` call.
The X module currently includes a `module.js` controller; configuration validation remains a separate bootstrap and initialization responsibility.

The schema defines `app`, `modules`, and `xshell`, including module `configUrl`, nested `assets`, defaults, optional service `requires`, and named
`xshell.services`. The configuration schema checks service registration shape; [Services](../10-architecture/100-services.md) checks configured
options against each implementation's static schema during registration. Instance-level checks remain lazy, including validation of Area route syntax.

Authored and published manifests may omit or partially specify [Module defaults](module.md#authored-local-definition). Bootstrap fills omitted
render and state engines with `x` and `proxy` respectively. The effective schema still requires non-empty names for both engines in both
`modules.<id>.defaults` groups (`page` and `component`). A resource's `meta` engine selection takes precedence over its Module default. The separate
**XShell defaults** object, `xshell.ui`, requires `layout`, `component`, and `dialog` groups for global UI infrastructure: layout contexts,
lazy/error/Markdown components, and standard dialog pages. It does not provide render or state engines for modules.

See [Configuration](../10-architecture/20-configuration.md) and [ADR-0002](../60-adr/0002-jsonc-specifications.md).

## Repository index schemas

The optional source repository's root `index.json` accepts the string properties `id`, `label`, `description`, `author`, `website`, and `icon`,
plus an ordered `tags` array of unique lowercase kebab-case identifiers. Pack and Development use the shared server-side validation in
`RepositoryIndexBuilder` for this authored metadata. The validator rejects generated fields such as `modules`.

Development and Production generate their catalogs using the same metadata vocabulary. The generated format is described by
`xshell/schemas/repository.schema.json`.
The generated `modules` map has a `versions` map for each Module and the framework. Each entry requires `baseUrl`, `dependencies`, and
`published`. The directory URL is relative to the catalog or absolute HTTP(S) and ends with `<version>.<hash>/` for Production or
`<version>.dev/` for Development. Artifact paths are relative to that directory. The dictionary always includes `/manifest.json` and includes
the paths declared by `package.publish`. Production entries also automatically advertise `/module.zip`, completing the set of
independently accessible artifacts. Production values are canonical SHA-256 SRI strings. The ZIP value matches the owning manifest's
`assets.integrity`. Development values are null and its directory-backed generations omit `/module.zip`.

Bootstrap and Pack apply operational checks in addition to the interchange schema. See
[Packaging](../10-architecture/50-packaging.md#production-index-documents) for examples and the local Pack layout.

## Public contract schemas

[Component Contract](../20-components/10-manifest.md) describes the shared `contract.schema.json` architecture and its Component/Page specializations.
[Services](../10-architecture/100-services.md) describes `service.schema.json` and service contract registration.
[Component Architecture](../10-architecture/60-components.md) describes the inline contract and implementation checked by `component.schema.json`.
[Pages](../10-architecture/70-pages.md) describes the inline Page contract checked by `page.schema.json`.
[Module](module.md#public-contracts) describes why Module configurations have no public contract.
[DataSet JSON](dataset.md) describes the tabular object shape in `dataset.schema.json` and its current runtime validation boundary.
