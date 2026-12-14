# Root Module and Application Metadata

## Application startup configuration

The application mount's generated `index.js` embeds the browser startup configuration as JSON text. `AppMiddleware` renders it for server hosting.
Pack renders it for each [named Bootstrap configuration](module.md#named-bootstrap-configurations). The same deployment configuration supplies
only the repository allowlist to `sw.js`.

```json
{
  "root": "module:shop:latest",
  "environment": "Development",
  "repositories": ["/_repositories/xshell-dev/index.json"],
  "params": { "tenant": "acme" },
  "xshell": { "services": { "logger": { "options": { "provider": "console" } } } }
}
```

| Property | Contract |
| --- | --- |
| `root` | Required root module reference. Supports an exact stable version, `latest`, a full caret requirement, or a full tilde requirement. |
| `environment` | Required nonempty hosting environment string. |
| `repositories` | Required nonempty ordered array of [repository index references](#repository-index-references). |
| `params` | Optional object with string values and authored keys. Defaults to `{}`. |
| `xshell` | Optional structured deployment contribution to `config.xshell` with native JSON values. Defaults to `{}`. |

The stable script derives the mount from its own module URL. Relative repository references resolve against that mount across all SPA routes.
Repository-relative generation locations resolve against their repository index URLs. The embedded configuration declares what to start.
Repository indexes advertise available generations and physical files. Each module index owns its module definition and configuration contributions.

The root module is the host-selected entry point and the last module manifest merged into effective configuration. The application includes
the root, explicitly user-selected modules, their dependencies, the selected XShell framework, and host configuration. No `main`, `isRoot`,
or `moduleType` field marks a module.

### Repository index references

Each reference must resolve to an HTTP(S) URL whose pathname ends exactly in the case-sensitive segment `/index.json`.
Use an application-relative reference such as `index.json`, `./repository/index.json`, or `../../repository/index.json`, an origin-relative
reference such as `/repository/index.json`, or an absolute URL such as `https://repository.example.com/index.json`.
Relative references resolve against the application mount, and the configured order and duplicates are preserved. The resolved pathname
includes any prefix inherited from the mount.

Pack validates named Bootstrap mount paths before resolving their repository references. Use URL-safe path segments, for example
`/apps/demo%20shop`. Malformed or ambiguous escapes such as `%2e`, `%2f`, `%5c`, and `%25` are rejected in named Bootstrap mounts.
AppMiddleware checks the authored references at startup and checks them against the public request mount, including upstream
`PathBase`, before serving either startup script. Rooted and absolute references resolve independently of the mount path.

Use the literal filename and omit credentials, query strings, fragments, backslashes, surrounding whitespace, and control characters.
Malformed percent escapes and escapes for percent signs, dots, slashes, backslashes, or ASCII control bytes are rejected. Unambiguous
path escapes such as `%20` for a space are allowed. For example, `/repository/catalog-index.json`, `/repository/INDEX.JSON`, and
`/repository/index.json?version=1` are invalid catalog locations.

This syntax is shared by Pack, ASP.NET hosting, browser discovery, and the application worker. The selected executable worker still requires
HTTPS, with loopback HTTP permitted for Development generations. [Service Worker installation](../10-architecture/110-service-worker.md#installation-and-updates)

## Root module manifest

The root uses an ordinary module manifest:

```jsonc
{
    "type": "module",
    "id": "shop",
    "label": "Shop",
    "version": "1.0.0",
    "copyright": "",
    "icon": "",
    "dependencies": {
        "xshell": "module:xshell:^1.0.0",
        "x": "module:x:latest"
    },
    "xshell": {
        "services": {
            "areas": {
                "options": {
                    "default": "shop",
                    "definitions": {
                        "shop": { "prefix": "shop", "routes": { "/orders/{id}": "/pages/order.js" } }
                    }
                }
            }
        }
    }
}
```

The server copies direct dependencies into the root generation's repository version entry. Browser bootstrap uses those entries for
recursive discovery. It does not follow `configUrl` fields inside this manifest.

## Effective `config.app`

Bootstrap generates `config.app`; authored manifests must not use it as an application descriptor:

```json
{
  "app": {
    "id": "shop",
    "label": "Shop",
    "version": "1.0.0",
    "copyright": "",
    "icon": "",
    "basePath": "/demo",
    "baseUrl": "https://example.test/demo/",
    "params": { "tenant": "acme" },
    "installedModules": ["module:reports:1.0.0"],
    "requiredModules": ["x"],
    "safeMode": false,
    "repositories": [
      {
        "id": "xshell",
        "url": "https://example.test/demo/_repositories/xshell-dev/index.json",
        "label": "XShell",
        "tags": ["framework"]
      }
    ],
    "environment": "Development"
  }
}
```

| Property | Source and meaning |
| --- | --- |
| `id` | Selected root module id. |
| `label` | Effective root module label, or `""`. |
| `version` | Selected root module version. |
| `copyright` | Effective root copyright, or `""`. |
| `icon` | Effective root icon, or `""`. |
| `basePath` | Encoded application mount pathname from the stable Bootstrap URL, with trailing slashes removed. |
| `baseUrl` | Absolute application base-directory URL. |
| `params` | The embedded `params` also replaces the root module's effective `params`. |
| `installedModules` | Exact references explicitly selected by the user for this composition, in saved order. Empty in safe mode, where Preferences reads saved references through the Modules Service. |
| `requiredModules` | IDs of the root module's transitive dependencies, excluding XShell and the root. A required ID can also occur in an explicit reference. |
| `safeMode` | Whether `?xshell.safe=true` excluded explicit user selections for this startup. |
| `repositories` | Repository objects in configured precedence order. Each entry has an `id`, an absolute index `url`, an ordered `tags` array, and optional `label`, `description`, `author`, `website`, and `icon` strings. |
| `environment` | The embedded hosting environment. |

Bootstrap builds `repositories` from the host's ordered list of repository index URLs and the indexes already loaded for resolution. It uses the
advertised nonblank string `id` or falls back to the absolute index URL, including for unavailable repositories. Repository IDs can repeat, and
resolution uses the configured repository URLs and their precedence order.

When a repository index supplies a valid `tags` array, bootstrap copies the identifiers in their authored order. Repositories with missing or malformed
tags and unavailable repositories get `[]`. The effective configuration schema validates supplied tags with the shared contract tag rules.

Bootstrap freezes this metadata with the rest of the effective configuration. The schema accepts older projections that omit the new module
selection and safe mode fields.

`config.app` does not contain module definitions or XShell subsystem configuration. Those remain in `config.modules` and `config.xshell`.

## Hosting inputs

The stable Bootstrap validates the embedded configuration before repository discovery. The versioned framework merges `xshell` as its final authored layer and
preserves the application's resource strings. The server generates this object from its native handler contributions and `options.xshell`.
Static deployments include `xshell` in their preparation inputs and generate the stable Bootstrap and worker scripts from those inputs.
The host and framework use Bootstrap compatibility version 10.
See [Hosting](../10-architecture/40-hosting.md#static-production-hosting) and [Configuration](../10-architecture/20-configuration.md#application-contributions).

Pack publishes reusable module packages. Production application startup remains a host responsibility.

See [Module Specification](module.md), [Bootstrap](../10-architecture/10-bootstrap.md), and [Hosting](../10-architecture/40-hosting.md).
