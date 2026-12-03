# Root Module and Application Metadata

The host selects a **root module reference** through `xshell:app.module`:

```html
<meta name="xshell:app.module" content="module:shop:latest">
```

The root module is the host-selected entry point and the last module manifest merged into effective configuration. The application includes
the root, explicitly user-selected modules, their dependencies, the selected XShell framework, and host configuration. No `main`, `isRoot`,
or `moduleType` field marks a module.

## Root module manifest

The root uses an ordinary module manifest:

```jsonc
{
    "modules": {
        "shop": {
            "label": "Shop",
            "version": "1.0.0",
            "copyright": "",
            "icon": "",
            "defaults": {
                "page": { "renderEngine": "x", "stateEngine": "proxy" },
                "component": { "renderEngine": "x", "stateEngine": "proxy" }
            },
            "dependencies": {
                "xshell": "module:xshell:^1.0.0",
                "x": "module:x:latest"
            }
        }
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

The server copies direct dependencies into the root generation's module index entry. Browser bootstrap uses those entries for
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
        "id": "xshell-dev",
        "url": "https://example.test/demo/_resources/DProjects.XShell/index.json",
        "label": "XShell Development",
        "tags": ["development", "local"]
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
| `basePath` | Host application request-path prefix with trailing slashes removed. |
| `baseUrl` | Absolute application base-directory URL. |
| `params` | Parsed `xshell:app.params`; also replaces the root module's effective `params`. |
| `installedModules` | Exact references explicitly selected by the user for this composition, in saved order. Empty in safe mode, where Preferences reads saved references through the Modules Service. |
| `requiredModules` | IDs of the root module's transitive dependencies, excluding XShell and the root. A required ID can also occur in an explicit reference. |
| `safeMode` | Whether `?xshell.safe=true` excluded explicit user selections for this startup. |
| `repositories` | Repository objects in configured precedence order. Each entry has an `id`, an absolute index `url`, an ordered `tags` array, and optional `label`, `description`, `author`, `website`, and `icon` strings. |
| `environment` | Value of `xshell:app.environment`. |

Bootstrap builds `repositories` from the host's ordered list of repository index URLs and the indexes already loaded for resolution. It uses the
advertised nonblank string `id` or falls back to the absolute index URL, including for unavailable repositories. Repository IDs can repeat, and
resolution uses the configured repository URLs and their precedence order.

When a repository index supplies a valid `tags` array, bootstrap copies the identifiers in their authored order. Repositories with missing or malformed
tags and unavailable repositories get `[]`. The effective configuration schema validates supplied tags with the shared contract tag rules.

Bootstrap freezes this metadata with the rest of the effective configuration. The schema accepts older projections that omit the new module
selection and safe mode fields.

`config.app` does not contain module definitions or XShell subsystem configuration. Those remain in `config.modules` and `config.xshell`.

## Hosting inputs

The current application host inputs are `xshell:app.module`, `xshell:app.basePath`, `xshell:app.params`, `xshell:app.environment`, and repeatable
`xshell:app.repository` values. `xshell:app.configPath`, `xshell:source`, and `xshell:xshell.environment` belong to the superseded bootstrap model.

Pack publishes reusable module packages. Production application startup remains a host responsibility.

See [Module Specification](module.md), [Bootstrap](../10-architecture/10-bootstrap.md), and [Hosting](../10-architecture/40-hosting.md).
