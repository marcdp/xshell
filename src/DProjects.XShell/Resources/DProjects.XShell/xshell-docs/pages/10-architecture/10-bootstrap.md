# Bootstrap

The active browser bootstrap is the host-owned `bootstrap/index.js`. The generated host `index.html` loads it directly; startup is not delegated to
a version-specific framework `bootstrap.js`.

## Host inputs

The host supplies these meta values:

```html
<meta name="xshell:app.module" content="module:x-demo:latest">
<meta name="xshell:app.basePath" content="">
<meta name="xshell:app.params" content="">
<meta name="xshell:app.environment" content="Development">
<meta name="xshell:app.repository" content="/_repositories/xshell/index.json">
<meta name="xshell:services.temp.options.providers.default.implementation" content="&quot;/providers/temp-http.js&quot;">
<meta name="xshell:services.temp.options.providers.default.options.url" content="&quot;/api/temp&quot;">
```

`xshell:app.repository` is repeatable. The order of these elements determines repository precedence. Bootstrap resolves each repository index URL
against `document.baseURI` and requires the configured URL to end in `index.json`.

The `xshell:app.*` elements are dedicated host inputs and are not generic configuration overrides. Other generated `xshell:<path>` elements use a
dotted path relative to `config.xshell`. The two Temp elements above configure the provider named `default`. See
[Configuration](20-configuration.md#host-overrides) for value parsing, precedence, and path restrictions.

## Startup sequence

```mermaid
flowchart TD
    H[Host index.html and meta values] --> P[Resolve and admit profile]
    P --> S[Read that profile's explicit module selection]
    S --> R[Ordered repository indexes]
    R --> G[Root and recursive dependency generations]
    G --> M[Selected manifests]
    M --> C[Normalized and merged config.app, config.modules, config.xshell]
    C --> E[Module engine defaults and generated resolver rules]
    E --> O[Host configuration overrides]
    O --> W[Generated Service Worker mappings]
    W --> I[Import selected XShell runtime]
    I --> F[Deep-freeze and xshell.init]
```

```text
host index.html
    -> read host metadata and ordered repository URLs
    -> validate and admit the tab's profile using the application registry
    -> remember the admitted ID in sessionStorage and read its explicit module selection
    -> load available repository indexes and resolve the root and explicit references
    -> follow the dependency requirements in the selected version entries
    -> register one generation per module ID during resolution
    -> validate and order the dependency graph and identify the root's required modules
    -> download selected manifests
    -> generate asset paths and normalize manifest values
    -> merge XShell, root dependencies, user selections and their dependencies, then the root
    -> construct config.app, complete Module engine defaults, and generate resolver rules
    -> apply host configuration overrides
    -> register generated Service Worker mappings
    -> import the selected XShell runtime entry
    -> deep-freeze config and await xshell.init(config, timings, { profileStartup, moduleSelection })
```

The implementation records a performance checkpoint after each major phase. It shows a delayed spinner while
startup is running. A failure is logged, removes the spinner, and replaces the document body with an application-startup error. Individual
repository index failures are warnings when another repository can satisfy the request. A manifest failure after selection is fatal.

## Repository and version resolution

A root or dependency reference has this form:

```text
module:<module-id>:<version-requirement>
```

The browser supports:

- an exact stable `major.minor.patch` version;
- `latest`;
- a fully specified caret requirement such as `^1.2.3`; and
- a fully specified tilde requirement such as `~1.2.3`.

It does not implement `*`, shortened ranges such as `^1.2`, prerelease selection, build-metadata selection, or general npm SemVer expressions.
For each reference, bootstrap examines repositories in configured order and selects the highest compatible stable version from the first repository
with a compatible version. Bootstrap warns about malformed module entries and uses the remaining entries in that catalog. An unavailable or
invalid catalog is excluded from resolution.

The repository's root `index.json` contains module IDs, semantic versions, and the selected generation for each version, along with optional
repository metadata. This example shows the same catalog shape used by Development and Production.

```json
{
  "id": "xshell",
  "label": "XShell",
  "tags": ["framework"],
  "modules": {
    "x": {
      "versions": {
        "1.2.3": {
          "url": "x/1.2.3.dev/manifest.json",
          "hash": "dev",
          "dependencies": { "xshell": "module:xshell:^1.0.0" }
        }
      }
    },
    "xshell": {
      "versions": {
        "1.0.0": {
          "url": "xshell/1.0.0.dev/manifest.json",
          "hash": "dev",
          "dependencies": {}
        }
      }
    }
  }
}
```

Bootstrap fetches each distinct repository URL once per startup. Module-resolution requests are deduplicated by the complete reference string.
The selected-module map uses the module ID as its key. Each resolution checks the selected version, manifest URL, generation hash, and expected digest against that map before
reusing a record. Dependency graph traversal rejects cycles and missing dependency IDs.

The same repository loader serves Modules Preferences. Catalog discovery returns the first configured catalog advertising each available ID and
reports unavailable or malformed catalogs separately. Installation preview looks up the requested module in the catalogs and identifies the
repository supplying its selected stable version.

Discovery follows the dependency map in the selected version entry. Bootstrap downloads the selected manifests for configuration composition
after resolving the graph. Authored `modules.<id>.configUrl` values describe configuration references and do not participate in discovery.

The catalog can publish full semantic versions, including prerelease and build metadata. Bootstrap selects only plain stable
`major.minor.patch` keys.

## Manifest normalization and merge

Bootstrap resolves the selected version entry's `url` against the repository index URL. The result must be an HTTP(S) URL whose path ends in `/manifest.json` and has no query or fragment. The downloaded
document must contain `xshell` for the framework or `modules.<selected-id>` for a normal module, with a version equal to the selected index version.

Bootstrap validates the selected generation hash and integrity metadata before requesting the manifest. For a production generation it passes the
selected entry's canonical padded SHA-256 digest as the native Fetch `integrity` option. The browser verifies the exact response bytes, including
bytes served from the HTTP cache. For a `dev` generation, the index and manifest omit their artifact digests and the request omits `integrity`.
The selected generation determines this policy even when the application uses both kinds of repository.

After Fetch succeeds, Bootstrap checks the HTTP status, parses the manifest, and performs the existing semantic checks before using its configuration,
resource inventory, or asset metadata. A required manifest failure stops startup. Module inspection uses the same loader and propagates failures to
its caller. Fetch rejection includes the module, version, URL, and original cause. Browser failures can arise from integrity, the network, or CORS.
Inspection keeps its cancellation signal and original cancellation error. A rejected request never triggers an unverified retry or a repository fallback.
See [Artifact integrity](50-packaging.md#artifact-integrity) and [Hosting](40-hosting.md#static-production-hosting).

For each selected generation, bootstrap adds effective metadata:

- `configUrl`: the absolute selected manifest URL;
- `assets.url`: the absolute physical directory or ZIP URL, resolved from authored `url:...` and defaulting to `url:./`;
- `assets.integrity`: the production ZIP digest from the selected owning manifest, retained through composition;
- `assets.path`: `/_assets/<id>/<version>.dev` in Development or `/_assets/<id>/<version>.<hash>` otherwise; and
- `files`: inventory paths normalized into that generation-qualified virtual namespace.

The host currently fixes the effective virtual base to `/_assets`; it does not derive a selectable base from authored configuration. Production
generations use the full 64-character lowercase hexadecimal SHA-256 hash from the selected version entry in the repository index. The published
manifest must carry the same hash.

Before normalization and composition, Bootstrap excludes descriptor `package` metadata from its configuration copy.
It then recursively [normalizes manifest values](../50-specifications/module.md#configuration-url-expressions).
`app:` resolves below the application base URL, `url:` resolves against the selected manifest URL, `/` starts at the owning generation's virtual
root, and `./` or `../` resolve from the declaring logical path within that root. Absolute URLs and ordinary strings retain their values.

Normalization depends on the authored value and its declaring module. A leading `literal:` is removed once before any URL or Resolver template
processing, so service options such as `literal:/global` arrive as `/global`. Bootstrap preserves framework display text and tags, module engine
defaults, and generated inventory resource metadata directly. Host overrides are applied later and use effective configuration values.

Merge behavior is deterministic:

| Input | Effective result |
| --- | --- |
| Object + object | Recursive property merge. |
| Array + array | Objects with the same nonempty string ID merge at the original position. Other entries append in merge order. |
| Scalar or other value | The later value replaces the earlier value. |

The dependency graph produces the ordered manifest list and the root's transitive dependency IDs. Configuration merging consumes that order.
The framework comes first, followed by the root's dependencies, the user selections and their dependencies, then the root. Bootstrap visits
independent user entries in saved selection order. Each dependency precedes its dependents and each selected generation contributes once.
The framework-first order requires a framework generation without indexed module dependencies. An installed module cannot depend on the
application root, since the root must contribute last. The framework's own
`xshell.resolver.esm.xshell` entry is restored after merging so another manifest cannot replace the selected runtime entry.

## Effective application and runtime handoff

Bootstrap constructs `config.app` from the root module and host values. `config.app` is application metadata and hosting context, not the whole
effective configuration and not a runtime module instance. It contains `id`, `label`, `version`, `copyright`, `icon`, `basePath`, `baseUrl`,
`params`, `repositories`, `environment`, `installedModules`, `requiredModules`, and `safeMode`. Each repository entry contains an `id`, its normalized absolute index `url`, and any metadata
available from that repository. When the index supplies no nonblank string ID, Bootstrap uses the URL as the ID. The entries retain the configured
order, including unavailable repositories. Bootstrap reads ordered `tags` from the downloaded indexes and uses `[]` when an index is unavailable
or its tags are missing or invalid. Host parameters replace the effective root module's `params` and are also exposed as `config.app.params`.

After filling resolver rules, bootstrap generates one `xshell.serviceWorker.mappings` entry for the framework and one for every effective module.
Production entries pair the physical `dst` URL with `integrity` from the verified owning manifest. Development directory entries omit `integrity`.
It registers `<app.basePath>/sw.js`, waits for the worker to control the page, sends `registerMappings`, and waits up to five seconds for the
acknowledgement from the controlling worker. Bootstrap requires `zipIntegrity: true` in the acknowledgement before runtime import.
A newly installed worker that does not yet control the page causes a reload. Reload after activation if an earlier worker is still controlling the tab.

Immediately before generating those mappings, bootstrap applies the non-`app.*` `xshell:<path>` metadata to `config.xshell`. This occurs after the
manifest merge and resolver generation and before runtime import, freezing, validation, and initialization. Bootstrap preserves the selected
production framework's physical asset URL, generation path, and digest through these overrides.

Finally, bootstrap resolves the runtime URL from the selected framework's `resolver.esm.xshell.src`, dynamically imports it, recursively freezes the
effective configuration, and calls:

```js
await xshell.init(config, timings, { profileStartup, moduleSelection });
```

After merging manifests, bootstrap restores each selected Module generation's own `defaults` object. Contributions from other Modules, including
the application root, cannot supply or override those defaults. Bootstrap then fills omissions with `x` for rendering and `proxy` for state for
both Components and Pages, leaving explicit invalid values for runtime validation. This keeps runtime engine selection aligned with compilation,
which reads the owning manifest.

There is no separate `xshell.validateConfig(config)` call in the host bootstrap. `XShell.init()` creates Resolver and Loader, then calls its own
`validateConfig()` before constructing the remaining runtime subsystems.

Before consulting repositories, the host uses a small allowlisted bootstrap copy of the shared profile registry and persistence code,
including `xshell/utils/storage-names.js`. This does not depend on package availability.
It admits the remembered tab profile (`xshell-profile` in Session Storage), the last active profile (`xshell-profile-last-active` in Local
Storage), or Default, in that order. Both keys are scoped to the normalized mount. Unavailable profiles are skipped; a registry or
required Session Storage failure does not trigger fallback. Bootstrap remembers the admitted ID in Session Storage before composing modules.
Bootstrap checks the selected framework supports the profile handoff before starting it; older framework packages must be republished or replaced.
After registering Services, the runtime initializes [Profiles](../30-subsystems/170-profiles.md) before Logger, module controllers and Navigation.
Profiles adopts the host's admitted ID instead of selecting again. The profile context is not authored configuration and is not placed inside
the frozen effective configuration. Repository configuration and package mappings are not scoped to a profile.

## User selection and recovery

The host reads the admitted profile's module selection before dependency discovery. Bootstrap uses the pending selection when present and commits it
only after `xshell.init(config)` resolves. A reload to obtain a controlling Service Worker keeps the pending selection. A failed candidate is
discarded before one reload of that tab's profile and its last successful selection. A startup notice reports the rollback, and a failure of the restored startup
uses the bootstrap error page.

The runtime registers the host's optional `moduleSelection` capability as a named constructor dependency of the Modules Service.
Preferences and startup share the host's storage and repository rules. The capability is bound to the admitted profile, not to the preference.

The bootstrap error page offers safe mode on the current route and at the application base URL with navigation state cleared. Safe mode composes
the framework, root and root dependencies using normal host overrides and preserves the selected profile and its saved module selections during startup. Navigation checks the
resolved Page path against its owning file inventory when available, including HTML routes backed by JavaScript files. It trims invalid stack
entries and falls back to the effective default Area home when the root destination is unavailable. The
status notice provides an exit link. Preferences can stage the removal of saved selections, including a version that conflicts with an active
required module, and the next normal startup applies those changes.

See [Configuration](20-configuration.md), [Modules](30-modules.md), [Hosting](40-hosting.md), [Service Worker](110-service-worker.md), and
[Browser-local module selections](../60-adr/0008-user-installed-modules.md).
