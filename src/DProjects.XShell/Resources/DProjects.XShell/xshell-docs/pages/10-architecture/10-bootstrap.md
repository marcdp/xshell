# Bootstrap

The generated HTML loads the stable host at the application mount's `index.js`. This script selects one XShell generation from the application root's repository
dependencies and loads its published Bootstrap. The selected generation's published `/bootstrap/index.js` loads all module indexes and owns application startup. The
application's `sw.js` is a stable delegator for the selected framework's published `bootstrap/sw.js`.

Application startup files are rendered from `xshell/bootstrap/templates/` in the XShell distribution's resource tree. The published framework
scripts are separate, self-contained files under `xshell/bootstrap/`.

## Host inputs

The stable host derives the mount with `new URL("./", import.meta.url)`. It uses that directory as `appBaseUrl` and trims the trailing slash
from its encoded pathname for `appBasePath`. At the origin root, `appBasePath` is empty. This works from deep navigation routes and with any
navigation query, fragment, or document base URL.

The [configuration embedded in `index.js`](../50-specifications/application.md#application-startup-configuration) supplies the root module,
environment, ordered repository index URLs, string parameters, and a structured `xshell` contribution. The stable host validates this configuration
before loading repositories. Relative repository URLs resolve against the application mount. Bootstrap derives each generation's `baseUrl` from
the module ID and composite version, relative to its repository index. The host requires `type: "repository"` on each catalog before resolving dependencies.

## Startup sequence

```mermaid
flowchart TD
    A[Validate embedded application configuration] --> H[Load ordered repository indexes]
    H --> G[Resolve the application root dependency graph]
    G --> V[Locate and verify the published framework Bootstrap]
    V --> B[Import the physical framework Bootstrap and call start]
    B --> P[Admit the Profile and read its module selection]
    P --> M[Extend the pinned graph and fetch every module index]
    M --> C[Compose module and application contributions and generate infrastructure]
    C --> W[Register mappings with the host Service Worker]
    W --> I[Import XShell, freeze configuration, and await initialization]
    I --> F[Commit the successful module selection]
```

The stable host logs startup timings, shows a delayed spinner, and renders errors before delegation. Repository index failures are warnings when another
repository can satisfy the request. The framework Bootstrap owns startup notices and recovery for application composition and initialization.

## Host-to-framework handoff

The host requires the selected framework's catalog entry to advertise `/bootstrap/index.js` in `files[]`. It loads that file relative to
the generation's `baseUrl` and requires `bootstrapVersion = 10` and an async `start(context)` function. A missing artifact, failed load, or
incompatible interface stops startup.

The context is `{ appBaseUrl, environment, params, applicationXShell, repositories, rootOrder, resolveVersion, timings }`.
The framework derives the application mount path from `appBaseUrl`. `applicationXShell` carries the embedded `xshell` object without
URL normalization, and `repositories` contains the ordered repository metadata. `rootOrder` is the pinned dependency-first list of generations,
with XShell first and the application root last. Each generation carries `name`, `version`, `hash`, `baseUrl`, `repositoryPosition`,
`dependencies`, and the validated `files` map keyed by artifact path with size and hash as values. The framework derives physical module index
and ZIP URLs from the generation directory.

The synchronous `resolveVersion(reference)` extends the root selection using the same catalog snapshot and precedence. The framework admits
the Profile, extends the pinned graph, and reads all selected module indexes, including its own. Module inspection after startup opens fresh catalogs.
The framework validates `type: "module"` after physical module index verification and requires `type: "repository"` on freshly opened catalogs.
Both Bootstraps use these discriminators to validate documents and exclude them from effective configuration.

Deploy the version 10 stable host and framework Bootstrap together. Version 9 used a different context, and either host rejects a framework
Bootstrap with a mismatched compatibility version. The worker continues to use mapping protocol 2.

The versioned Bootstrap is self-contained. Its only JavaScript import loads the XShell runtime after Service Worker mapping registration.
The host imports a Development directory's physical Bootstrap directly. For a Production framework generation, it converts the catalog's
hexadecimal file hash to SRI, supplies it to a native `modulepreload` link, and waits for success before importing the same module-map URL.
A private fragment isolates that module-map entry while keeping the physical HTTP URL and cache key. A failed preload stops execution.
This requires browser support for integrity-aware module preload and the application's CSP and CORS
policies. See [Hosting](40-hosting.md#static-production-hosting) and [Packaging](50-packaging.md#artifact-integrity).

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

Version components use ASCII decimal digits with no leading zeros, except for `0`. Bootstrap validates the complete reference before looking
for compatible versions and checks that every dependency key in a selected generation matches the ID in its reference. Pack and repository
index builders reject unsupported dependency expressions such as `*`, shortened ranges such as `^1.2`, prerelease or build-metadata
requirements, and general npm SemVer expressions.
For each reference, bootstrap examines repositories in configured order and selects the highest compatible stable version from the first repository
with a compatible version. For that semantic version, the last entry in its generation history supplies the dependencies and artifacts.
Bootstrap warns about malformed module entries and uses the remaining entries in that catalog. An unavailable or
invalid catalog is excluded from resolution.

The repository's root `index.json` contains an ordered `versions` array for each module ID, along with optional repository metadata. This example shows the same catalog shape used by Development and Production.

```json
{
  "type": "repository",
  "id": "xshell",
  "label": "XShell",
  "tags": ["framework"],
  "modules": {
    "x": {
      "versions": [
        {
          "version": "1.2.3.dev",
          "dependencies": { "xshell": "module:xshell:^1.0.0" },
          "files": [{ "path": "/index.json", "size": null, "hash": null }]
        }
      ]
    },
    "xshell": {
      "versions": [
        {
          "version": "1.0.0.dev",
          "dependencies": {},
          "files": [{ "path": "/bootstrap/index.js", "size": null, "hash": null }, { "path": "/index.json", "size": null, "hash": null }]
        }
      ]
    }
  }
}
```

Bootstrap fetches each distinct repository URL once per startup. Module-resolution requests are deduplicated by the complete reference string.
The selected-module map uses the module ID as its key. Each resolution checks the selected version, generation directory and hash, and physical file paths, sizes, and hashes against that map before
reusing a record. Dependency graph traversal rejects cycles and missing dependency IDs.

The framework Bootstrap uses the same lookup rules for Modules Preferences. Catalog discovery returns the first configured catalog advertising each available ID and
reports unavailable or malformed catalogs separately. Installation preview looks up the requested module in the catalogs and identifies the
repository supplying its selected stable version.

Discovery follows the dependency map in the selected version entry. Bootstrap downloads the selected module indexes for configuration composition
after extending the graph. Authored `modules.<id>.configUrl` values describe configuration references and do not participate in discovery.

The catalog can publish full semantic versions, including prerelease and build metadata. Bootstrap selects only plain stable
`major.minor.patch` versions. The final dot in the composite version separates the full SemVer from the generation suffix.

## Module index normalization and merge

The framework resolves the module's `/index.json` artifact against the selected version's `baseUrl`. It validates the document's root `id`,
`version`, and Production generation hash. Production converts the repository file hash to native Fetch SRI. Fetch verifies the response, including bytes
served from the HTTP cache. Bootstrap compares the decoded response body's byte length with the catalog size before parsing. Development catalogs
advertise null sizes and hashes. The request omits the integrity option for a Development directory. The selected generation determines this policy.

After Fetch succeeds, Bootstrap checks the HTTP status, parses the module index, and verifies its dependency declaration against the selected
catalog entry. The dependency IDs, complete reference strings, and declaration order must agree exactly. For comparison, an omitted declaration
counts as an empty object. The catalog supplies the pinned graph throughout startup. A mismatch stops the startup attempt before Service Worker
registration. The diagnostic identifies the module, index URL, and disagreement, and asks the user to reload if Development sources changed
during startup or republish the inconsistent repository.

Module inspection uses the same loader with its fresh catalog selection and propagates validation failures to
its caller. Fetch rejection includes the module, version, URL, and original cause. Browser failures can arise from integrity, the network, or CORS.
Inspection keeps its cancellation signal and original cancellation error. A rejected request never triggers an unverified retry or a repository fallback.
See [Artifact integrity](50-packaging.md#artifact-integrity) and [Hosting](40-hosting.md#static-production-hosting).

For each selected generation, bootstrap adds effective metadata:

- `configUrl`: the absolute selected module index URL;
- `assets.path`: `/_assets/<id>/<version>.dev` for a Development directory or `/_assets/<id>/<version>.<hash>` for a Production package; and
- `files`: inventory paths normalized into that generation-qualified virtual namespace.

The framework Bootstrap generates the fixed virtual base `/_assets` as `config.xshell.assets.basePath`. The selected generation determines the virtual path for the
framework and each ordinary module in every application environment. Production applications reject Development generations throughout the
root and Profile dependency graphs. Production paths use the full 64-character lowercase hexadecimal SHA-256 generation hash from the selected
repository version entry. The published module index must carry the same hash. The framework checks the advertised paths against the
automatically published module index, the Production ZIP,
and the owning `package.publish` declaration. The repository is authoritative for the ZIP location and hash. Development
generations advertise a directory with no ZIP. Each individually published Production file must match its canonical inventory size and hash.

Bootstrap separates the framework's root-level configuration from its owning metadata. Ordinary module indexes separate their owning definitions
from their optional `xshell` contributions. Bootstrap excludes index identity and packaging instructions from effective configuration.
It then recursively [normalizes module index values](../50-specifications/module.md#configuration-url-expressions).
`app:` resolves below the application base URL, `url:` resolves against the selected module index URL, `/` starts at the owning generation's virtual
root, and `./` or `../` resolve from the declaring logical path within that root. Absolute URLs and ordinary strings retain their values.

Normalization depends on the authored value and its declaring module. A leading `literal:` is removed once before any URL or Resolver template
processing, so service options such as `literal:/global` arrive as `/global`. Bootstrap preserves framework display text and tags, module engine
defaults, and generated inventory resource metadata directly. Application contributions merge after the normalized module contributions.

Merge behavior is deterministic:

| Input | Effective result |
| --- | --- |
| Object + object | Recursive property merge. |
| Array + array | Objects with the same nonempty string ID merge at the original position. Other entries append in merge order. |
| Scalar or other value | The later value replaces the earlier value. |

The dependency graph produces the ordered module index list and the root's transitive dependency IDs. Configuration merging consumes that order.
The normalized framework base comes first, followed by contributions from the root's dependencies, the user selections and their dependencies, then the root. Bootstrap visits
independent user entries in saved selection order. Each dependency precedes its dependents and each selected generation contributes once.
The framework-first order requires a framework generation without indexed module dependencies. An installed module cannot depend on the
application root, since the root must contribute last. The framework's own
`xshell.resolver.esm.xshell` entry is restored after merging so another module index cannot replace the selected runtime entry.

## Effective application and runtime handoff

Bootstrap constructs `config.app` from the root module and host values. `config.app` is application metadata and hosting context, not the whole
effective configuration and not a runtime module instance. It contains `id`, `label`, `version`, `copyright`, `icon`, `basePath`, `baseUrl`,
`params`, `repositories`, `environment`, `installedModules`, `requiredModules`, and `safeMode`. Each repository entry contains an `id`, its normalized absolute index `url`, and any metadata
available from that repository. When the index supplies no nonblank string ID, Bootstrap uses the URL as the ID. The entries retain the configured
order, including unavailable repositories. Bootstrap reads ordered `tags` from the downloaded indexes and uses `[]` when an index is unavailable
or its tags are missing or invalid. Host parameters replace the effective root module's `params` and are also exposed as `config.app.params`.

After filling resolver rules, Bootstrap builds a local registration batch with one `{ src, dst, hash? }` rule per selected generation.
ZIP entries pair the physical `dst` URL with the ZIP's hexadecimal SHA-256 `hash` from the selected repository inventory. Directory entries omit `hash`.
Bootstrap retains only the selected URLs, ZIP digests and sizes for active inspection through the Modules service.
Bootstrap preflights the worker advertised by the framework already pinned in the root graph. It verifies the published Production worker with
Fetch integrity and checks the response length, then registers `<app.basePath>/sw.js?src=…&hash=…`. Development uses only `src`.
Bootstrap checks the controlling worker's installed registration and scope. Production can reuse an authorized worker whose declared artifact
digest matches the selection. Development requires an exact registration URL and explicitly checks for mutable script updates on reuse.
Bootstrap sends `registerMappings` and waits up to five seconds for the durable `mappingVersion: 2` acknowledgement before importing the runtime.
First installation allows one reload if the page remains uncontrolled.
An incompatible active worker blocks startup until the browser activates the replacement. See [Service Worker](110-service-worker.md#installation-and-updates).

Bootstrap merges the application's `xshell` contribution as the final authored layer before generating resolver rules and worker mappings. It
preserves the selected framework runtime entry, the fixed virtual assets namespace, and repository-derived metadata. Conventional resolver rules
fill omitted properties after authored composition. Exact inventory-derived declarations retain their ownership and collision checks.

Finally, bootstrap resolves the runtime URL from the selected framework's `resolver.esm.xshell.src`, dynamically imports it, recursively freezes the
effective configuration, and calls:

```js
await xshell.init(config, timings, { profileStartup, moduleSelection });
```

After merging module indexes, bootstrap restores each selected Module generation's own `defaults` object. Contributions from other Modules, including
the application root, cannot supply or override those defaults. Bootstrap then fills omissions with `x` for rendering and `proxy` for state for
both Components and Pages, leaving explicit invalid values for runtime validation. This keeps runtime engine selection aligned with compilation,
which reads the owning module index.

`XShell.init()` creates Resolver and Loader, then calls its own `validateConfig()` before constructing the remaining runtime subsystems.

After framework selection, the versioned Bootstrap admits the remembered tab Profile (`xshell-profile` in Session Storage), the last
active Profile (`xshell-profile-last-active` in Local Storage), or Default, in that order. Both keys are scoped to the normalized mount.
Unavailable Profiles are skipped. A registry or required Session Storage failure stops startup. Bootstrap remembers the admitted ID before
composing modules.

The Bootstrap intentionally inlines the runtime's Profile ID and storage naming rules, IndexedDB registry contract and record validation,
lifecycle locks, and module selection key and locking helpers. Repository and module index helpers used by runtime module inspection also live
in the Bootstrap. Keep the two implementations of shared persistence protocols compatible and cover changes with regression tests.

The framework Bootstrap requires the runtime's `profileStartupVersion` to match its Profile handoff contract. After registering Services,
the runtime initializes [Profiles](../30-subsystems/170-profiles.md) before Logger, module controllers and Navigation. Profiles adopts the
admitted ID. The Profile context is passed separately from the frozen effective configuration. Repositories and package mappings are shared
across Profiles.

## User selection and recovery

The framework Bootstrap reads the admitted Profile's selection and extends the root dependency graph with it. An incompatible generation
required by an installed module fails composition. Bootstrap uses the pending selection when present and commits it only after
`xshell.init(config)` resolves. A reload to obtain a controlling Service Worker keeps the pending selection. A failed candidate is discarded
before one reload of that tab's Profile and its last successful selection. A startup notice reports the rollback. If restored startup fails,
Bootstrap shows an error page.

The runtime registers the framework Bootstrap's Profile-bound `moduleSelection` capability as a named constructor dependency of the Modules
Service. Preferences and startup share its storage and repository rules.

The bootstrap error page offers safe mode on the current route and at the application base URL with navigation state cleared. Safe mode composes
the framework, root and root dependencies using the same application contribution and preserves the selected profile and its saved module selections during startup. Navigation checks the
resolved Page path against its owning file inventory when available, including HTML routes backed by JavaScript files. It trims invalid stack
entries and falls back to the effective default Area home when the root destination is unavailable. The
status notice provides an exit link. Preferences can stage the removal of saved selections, including a version that conflicts with an active
required module, and the next normal startup applies those changes.

See [Configuration](20-configuration.md), [Modules](30-modules.md), [Hosting](40-hosting.md), [Service Worker](110-service-worker.md), and
[Browser-local module selections](../60-adr/0008-user-installed-modules.md).
