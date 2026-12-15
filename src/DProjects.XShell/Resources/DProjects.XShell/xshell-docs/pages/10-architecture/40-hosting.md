# ASP.NET Hosting

An XShell server runs its middleware declarations in order and maps endpoint declarations through ASP.NET Core routing.
`AppMiddleware` hosts an XShell browser application and can use repositories hosted separately. `DevRepositoryMiddleware` serves a dynamic development
repository, while `StaticFilesMiddleware` serves static files and prebuilt repositories. Endpoint declarations expose independent HTTP APIs
with optional per-service OpenAPI documents.

```csharp
using DProjects.XShell;
using DProjects.XShell.Configuration;

var configuration = new ServerConfiguration {
    Server = new ServerConfiguration.ServerOptions { Environment = "Development" },
    Middlewares = [
        new ServerConfiguration.Middleware {
            Handler = "DProjects.XShell.Middlewares.DevRepositoryMiddleware",
            Path = "/repository",
            Options = System.Text.Json.JsonSerializer.SerializeToElement(new { directory = "./resources" })
        },
        new ServerConfiguration.Middleware {
            Handler = "DProjects.XShell.Middlewares.AppMiddleware",
            Path = "/prefix",
            Options = System.Text.Json.JsonSerializer.SerializeToElement(new {
                root = "module:x-demo:latest", repositories = new[] { "/repository/index.json" }
            })
        }
    ]
};
var builder = WebApplication.CreateBuilder(new WebApplicationOptions { EnvironmentName = configuration.Server.Environment });
builder.AddXShell(configuration);
var app = builder.Build();
app.UseXShell();
app.Run();
```

`AddXShell` prepares declarations and snapshots XShell configuration contributions before the host is built. `UseXShell` installs the middleware and maps the endpoints.
The application handler uses its public request path base, including any upstream path base, for bootstrap URLs and the Service Worker scope.

## Generated startup files

The application handler serves the startup files at its mount.

- `index.html` holds the description, CSP, favicon link, and stable module script. The favicon and script URLs include the application mount.
- `index.js` embeds the [application startup configuration](../50-specifications/application.md#application-startup-configuration) and selects and verifies the framework Bootstrap.
- `sw.js` authorizes and imports the worker published by the selected framework.
- `favicon.svg` is the default application icon.
- `manifest.webmanifest` is available when `options.manifest` is configured. The HTML then links to the manifest at the public mount.
  Relative manifest icons can be served from the application template directory.

The distribution stores application templates under `Resources/DProjects.XShell/xshell/bootstrap/templates/`. AppMiddleware reads the project
resource tree in Development and its bundled build output otherwise. Pack uses the bundled templates to generate named Bootstrap archives.

`AppMiddleware` generates `index.js` from its existing options, host environment, and composed XShell configuration.
GET and HEAD use a JavaScript MIME type and `Cache-Control: no-cache` in Production. Development rereads the script template for each request
and sends `Cache-Control: no-store`. Registered ASP.NET Core endpoints take precedence. Keep private server configuration outside published
directories and put only browser-facing values in `params` and `xshell`.

`AppMiddleware` embeds only the repositories from the same configuration in the worker script. Relative entries resolve against the worker URL at
the public mount. GET and HEAD use JavaScript MIME type, `Cache-Control: no-cache`, and a worker-specific CSP. Its `script-src` lists the
configured repository origins and its `connect-src` permits physical HTTP and HTTPS asset URLs from the catalogs.

The stable script derives the application root from its own URL, independently of navigation. The repository serves the selected self-contained
framework Bootstrap, which admits the Profile, composes effective configuration, registers the worker, and initializes the runtime.

## Static production hosting

For the repository-owned physical asset contract, regenerate legacy packages into a fresh destination and publish them at a new repository URL.
Deploy the stable host and framework Bootstrap together with compatibility version 10. Deploy the application worker alongside the stable entry.
See [repository migration](50-packaging.md#migrating-an-existing-repository) and [mapping persistence](110-service-worker.md#mapping-persistence).

Declare a [named Bootstrap configuration](../50-specifications/module.md#named-bootstrap-configurations) in the root module's index.
The bundled Cookbook declares `default` for an application at the origin root with the repository mounted at `/repository`.
Use the source directory that contains the root module, XShell, and the other modules you intend to publish.

```bash
xshell pack ./resources ./repository --keep-generations
```

1. Select the root module's version in the published repository's `index.json` and open its generation directory.
2. Select `bootstrap.<name>.zip` and extract its contents directly into the directory that serves the configured `basePath`.
3. Serve the repository at the locations declared in that configuration and apply the HTTP settings below.

The archive contains `index.html`, `index.js`, `sw.js`, and `favicon.svg` at its root. If configured, it also contains `manifest.webmanifest`
and any local manifest icons at their application-relative paths. The browser reads the startup settings embedded in `index.js`.
The generated worker embeds only the ordered repository allowlist. Settings changes outside that list leave `sw.js` bytes identical for the same
worker template. Rerun Pack after updating the declaration and deploy the new Bootstrap ZIP. The [Service Worker](110-service-worker.md#zip-package-verification)
consumes the generation's separate `module.zip`, while the administrator extracts the named Bootstrap ZIP.

Set any browser-facing endpoint URLs explicitly in the named `xshell` contribution. Static hosting and Pack do not discover private server options
or invoke native handler contributions. See [Application contributions](20-configuration.md#application-contributions).

Serve the Production application and executable repository over HTTPS. Configure the static server to fall back to HTML for navigation and
reloads at friendly app URLs. Serve startup files and repository artifacts at their exact paths with their own content types. Serve `index.js`
with `Cache-Control: no-cache` or `Cache-Control: no-store`. Serve the application worker and both published Bootstrap scripts as JavaScript.
Use `Cache-Control: no-cache` for the application worker and send its own CSP response header, for example
`default-src 'none'; script-src 'self'; connect-src 'self'` for same-origin executable and physical resources.

For a base path such as `/apps/demo`, host the extracted contents under exactly that mount and apply the SPA fallback there.
Bootstrap registers `/apps/demo/sw.js?src=…&hash=…` with scope `/apps/demo/`. The effective
`/_assets` namespace is app-relative, so browser requests for it start with `/apps/demo/_assets/` under that scope. The repository may be
outside the application mount. Use an application-relative, origin-relative, or absolute HTTP(S) URL to reach it.

For a separate repository origin, use its absolute catalog URL and allow the catalog and module index origins in the application CSP's
`connect-src`. Allow the framework Bootstrap origin in `script-src` (or its applicable script-element directive). The module import requires
a JavaScript response with CORS permission for the application origin. The catalogs, module indexes and ZIPs also require CORS permission when
fetched across origins. The application and its delegator stay on the application origin. Add the executable repository origin to the
delegator response's `script-src` and the physical asset origins to its `connect-src`.
The worker preflight requires CORS permission. Its separate classic import must be permitted by the CDN's resource policy.
An explicit `Cross-Origin-Resource-Policy: cross-origin` permits that use. Serve the worker directly over HTTPS under the conventional path
`<repository>/xshell/<generation>/bootstrap/sw.js`. See [Worker installation](110-service-worker.md#installation-and-updates).

Production Bootstrap scripts use a native integrity-aware module preload. Production module indexes require a same-origin or CORS-readable Fetch response for integrity verification. Serve their published bytes unchanged.
Revalidate mutable indexes so reloads can see new selections. Generation-qualified module indexes, ZIPs and the published Bootstrap can use immutable HTTP caching.
The browser verifies cached production module index bytes against the digest from the currently selected catalog entry.
Production ZIPs also require a same-origin or CORS-readable response for integrity verification. The worker downloads the exact published ZIP URL with
Fetch integrity and checks Cache Storage bytes again when it starts a new worker lifetime. Serve the published archive bytes and allow any separate
package origin in the worker's CSP, including when a module index and its ZIP use different origins.

The Chromium and Firefox production tests exercise extracted Pack archives at same-origin and cross-origin repositories and root and prefixed mounts.
The static host still needs
separate endpoints for backend-dependent features such as Temp uploads and hosted filesystems.

## Development repository endpoints

Declare `DProjects.XShell.Middlewares.DevRepositoryMiddleware` to expose a repository. Each registration has its own HTTP mount and physical directory.

```jsonc
{
    "handler": "DProjects.XShell.Middlewares.DevRepositoryMiddleware",
    "path": "/_repositories/xshell-dev",
    "options": {
        "directory": "../src/DProjects.XShell/Resources/DProjects.XShell"
    }
}
```

`directory` must be an existing, readable physical directory. Relative paths resolve beside the server configuration file or, for programmatic
hosting, from the host content root. Keep the private server configuration outside every resource directory. Both modes reject resource paths
that traverse outside the root, including through symbolic links. Mount additional repositories by adding declarations with their own paths
and directories. Add each repository index URL you want the application to use to the application middleware’s `options.repositories`.

Place optional repository metadata in `index.json` at the root of `directory`. The middleware reads it on each catalog request and combines it
with discovered module versions. Missing metadata fields default to empty strings and an empty tag list. For existing server configurations,
move repository metadata from the middleware's `options` into that file. Pack uses the same [authored index](50-packaging.md#source-repository-metadata).

The dynamic handler generates:

- the repository index at `index.json` relative to the mount;
- strict-JSON module `index.json` responses enriched with generated file inventories; and
- versioned resource URLs under `<module-id>/<version>.dev/...`, translated to the current physical module directory.

The repository index lists each discoverable module's authored version and direct dependencies. Its version entry uses the hash value
`dev` and the relative URL `<module-id>/<version>.dev/index.json`. Middleware generates that strict JSON response from the immediate module source directory. Nested resource indexes are served as files.

Development requests reject traversal, ambiguous `index.json`/`index.jsonc` sources, version mismatches, and links that escape the configured
resource root. `DevRepositoryMiddleware` delegates ordinary files internally to the shared ASP.NET Core static file pipeline and applies no-cache
headers to served and generated resources. One middleware declaration serves the entire development repository.

Declare `DProjects.XShell.Middlewares.StaticFilesMiddleware` for prebuilt repositories, ordinary static websites, or assets:

```jsonc
{
    "handler": "DProjects.XShell.Middlewares.StaticFilesMiddleware",
    "path": "/repository",
    "options": { "directory": "../dist/repository" }
}
```

The static handler serves files as authored and uses ASP.NET Core static file caching and conditional requests. Both handlers support default
documents and share the same directory resolution and containment checks. For a prebuilt repository, include `/repository/index.json` in the
application's `options.repositories` in this example. XShell continues to generate its application bootstrap from bundled files.

Change the former `ResourcesMiddleware` handler to `DevRepositoryMiddleware` for development repositories. Keep the existing mount and directory.
Use `StaticFilesMiddleware` for prebuilt files. Both handlers reject the obsolete `options.development` flag.

In Development, bootstrap scripts are read from disk on each request and served with `Cache-Control: no-store`. Reload the application to use edited
scripts together with the current module indexes.

## Request routing

Generated startup files answer GET and HEAD. HEAD has the same representation headers and no body. A request at a nonempty application mount
redirects to the trailing-slash URL with its query string intact. Requests outside the mount continue through the surrounding pipeline.
Within the mount, unhandled GET and HEAD requests fall back to `index.html`. Selected ASP.NET Core endpoints, the virtual `/_assets` namespace,
and URLs matching `options.unhandledPrefixes` bypass the fallback.

For a root application, use `/` for application hosting and navigation. The host fixes `/_assets` as the virtual module asset namespace.
The demo uses `/_repositories/` for physical module repositories, including the versioned Bootstrap, and `/api/` for backend HTTP capabilities.
Repository middleware can mount at any valid path, independent of the authored repository ID. For a backend outside `/api`, add its path
relative to the application mount to `options.unhandledPrefixes` if requests that reach the application handler should bypass the fallback.
An explicit list replaces the defaults.
Exclusions match the beginning of the path case-insensitively. The reserved `/_assets` namespace is excluded even with a custom list.

In CLI hosting, `server.environment` sets the ASP.NET Core host environment at construction, including environment-specific ASP.NET Core
settings and defaults. When omitted, ASP.NET Core selects the environment as usual. The application handler uses this effective environment
for the bundled files. Development reads bundles from the source tree and refreshes bootstrap scripts on request.
Other environments use the files deployed beside the assembly. The application HTML uses the current request base without a path-keyed cache.
The CLI registers standalone filesystem providers. The `fs:` wrapper requires an injected base filesystem from a programmatic host.

## Server command

Set the demo's environment variables using the [localhost setup](../30-subsystems/65-server-authentication.md#run-the-localhost-demo).

```bash
xshell server --config config/server.demo.jsonc
```

The demo serves the application at `/`, the development repository at `/_repositories/xshell-dev`, temporary files at `/api/temp`, and an in-memory
filesystem at `/api/filesystems/documents` with an OpenAPI document at `/api/filesystems/documents/openapi.json`.
The Temp endpoint publishes its configured URL to the browser.

Existing demo deployments that change the repository mount may need the one-time
[Development repository migration](110-service-worker.md#development-repository-mount-migration).

The `server` section can set the host `environment` and trusted proxy addresses. `middlewares` lists handlers in declaration order.
`endpoints` lists native HTTP route groups. Both arrays default to empty. Include `AppMiddleware` when the server hosts a browser application. The optional `auth` section groups
`auth.identityStore`, `auth.login`, `auth.authentication`, and `auth.authorization`. Configure CORS separately in the top-level `cors` section.

`auth.login` can contain the named `providers` map and a single `tokenIssuer` declaration with a `handler` and `options` object. Either can
be omitted. The server rejects the former `auth.loginProviders` property. `UseXShell` validates configured issuer dependencies before the host
starts listening. [Server authentication and access policies](../30-subsystems/65-server-authentication.md)
[Programmatic Login Providers](../30-subsystems/65-server-authentication.md#login-providers)
[Token Issuer registration](../30-subsystems/65-server-authentication.md#token-issuer)

The built-in JWT issuer under `auth.login.tokenIssuer` uses the Identity Store and private P-256 signing material. A JWT Bearer scheme under
`auth.authentication.schemes` can verify those access tokens using explicit issuer, audience and public key settings. The issuer and verifier
can run on separate hosts. Keep signing keys in private deployment secrets and configure the public key independently on each verifier.
[JWT issuer configuration](../30-subsystems/65-server-authentication.md#built-in-jwt-token-issuer)
[JWT Bearer trust configuration](../30-subsystems/65-server-authentication.md#jwt-bearer)

To enable stateless renewal, give the issuer's optional `refresh` settings a distinct audience, key ID and private P-256 key.
Renewal preserves the original absolute expiration. Request authentication uses the access public key even on hosts that validate renewed
access tokens. [Stateless refresh configuration](../30-subsystems/65-server-authentication.md#stateless-refresh-credentials)

Mount `LoginEndpoint` to expose anonymous HTTPS provider discovery, interactive login, and `POST /refresh`. Successful login delivers tokens
when a Token Issuer is configured. The two POST operations share the mount's body and admission limits, and responses use `no-store`. Keep
credential payloads out of host and proxy logs. An endpoint authorization policy still protects the optional OpenAPI document, and existing
middleware authorization applies independently. [Complete HTTP configuration](../30-subsystems/65-server-authentication.md#complete-local-http-configuration)

Set `server.trustedProxies` explicitly when proxy TLS determines the request scheme. The host rejects ASP.NET Core implicit forwarding for
LoginEndpoint and MeEndpoint even when no request authentication scheme or authorization policy is configured. Synchronize issuer and
verifier clocks for explicit local JWT trust, since expiration has zero skew. Admission limits apply per mount and process.
[Run the authentication lifecycle example](../30-subsystems/65-server-authentication.md#run-the-authentication-lifecycle-example)

```jsonc
{
    "server": { "environment": "Development" },
    "middlewares": [
        {
            "handler": "DProjects.XShell.Middlewares.DevRepositoryMiddleware",
            "path": "/repository",
            "options": { "directory": "./resources" }
        },
        {
            "handler": "DProjects.XShell.Middlewares.AppMiddleware",
            "path": "/prefix",
            "options": {
                "root": "module:x-demo:0.9.0",
                "repositories": ["/repository/index.json"],
                "params": { "tenant": "acme" },
                "xshell": { "services": { "navigation": { "options": { "mode": "hash" } } } }
            }
        }
    ]
}
```

### Application options

| Option | Meaning |
| --- | --- |
| `root` | Required root module reference. |
| `repositories` | Required ordered [repository index references](../50-specifications/application.md#repository-index-references). The resolved HTTP(S) pathname must end in `/index.json`. |
| `description` | Optional HTML description, empty by default. |
| `params` | String map of application parameters, empty by default. |
| `xshell` | Structured application contribution to `config.xshell`, empty by default. |
| `contentSecurityPolicy` | HTML CSP meta value. The default allows same-origin resources, data and blob images, and same-origin and blob frames. |
| `manifest` | Optional native Web App Manifest object. The manifest identity, start URL and scope default to the public mount. |
| `unhandledPrefixes` | SPA exclusions. Defaults to `["/_", "/api"]`. |

For multiple applications, declare a handler per mount with its own options. Put resource and API middleware before a root application
whose fallback could otherwise handle their URLs. Registered ASP.NET Core routes bypass the SPA fallback. A standalone server can declare only `StaticFilesMiddleware` at `/` with a `directory` such as
`./wwwroot`, or only `DevRepositoryMiddleware` at `/repository` with its source directory. These servers start without bundled bootstrap resources.

Use a nested `xshell` object in server application declarations and static deployment settings.
Convert each former dotted path into successive object members. Update custom publishers to `GetXShellConfiguration` and return a structured
fragment. The server renders the application startup scripts for the configured mount. Static deployments can extract the same files from a
named Bootstrap ZIP produced by Pack.

To migrate the former server file, move `app.module` to `options.root` and move `app.description` and `app.params` into the application handler’s options. Move the former
`app.sources` list to `options.repositories`.
Use the declaration’s `path` for the former `app.basePath`. Convert root-level `overrides` into a structured object under `options.xshell`. Move
`server.contentSecurityPolicy` and `server.unhandledPrefixes` into the handler’s options. The strict loader rejects the old fields.

JSONC supports comments and trailing commas. Repository URLs, request paths
and filesystem provider references retain their own resolution rules. String values can include `${env:NAME}` references. Startup fails if
the variable is missing. References are expanded once as text after JSON parsing. Numbers, booleans, filesystem access modes and Temp durations use their
literal configuration types.

Store the configuration outside directories exposed by resources, hosted filesystems, or external static hosts. Use private fields such as
`options.filesystemUrl` on a hosted filesystem for credentials. The application HTML exposes the description and CSP. The generated `index.js` exposes
startup inputs and composed browser-facing XShell configuration.

## Declarative middleware

The host resolves and binds all declarations before starting the HTTP pipeline. It registers them in array order, including any application handlers. Each registration binds its own options, so the same middleware type can appear multiple times. Middleware
can handle a request or call the next delegate using the native ASP.NET Core pipeline.

Set `authorization` on a declaration to enforce a [named policy](../30-subsystems/65-server-authentication.md#protecting-http-resources)
on the entire URL mount before functional middleware runs. Requests within overlapping protected middleware mounts must satisfy every matching policy.

Set the optional `path` to an HTTP mount such as `/uploads` or `/filesystems/documents`. Omit it or use `""` for global middleware.
A root mount (`"/"`) also leaves the request path intact. Other mounts match complete segments, so `/uploads` matches `/uploads/file.txt`
and skips `/uploads-other`. Use a rooted path without whitespace, backslashes, query strings, fragments, empty segments, dot segments,
or a trailing slash. The root mount is the exception to the trailing-slash rule.

On a match, ASP.NET Core's path handling moves the matched segments from `Request.Path` to the end of `Request.PathBase`. The query is preserved.
When middleware delegates, subsequent registrations see the original path and base. When control returns, the calling middleware sees its
local path again. The host restores the original values when the mounted middleware finishes or throws. Multiple declarations may use the same
path. Matching handlers run in declaration order, and each handler must pass the request downstream for a later handler to run.

```jsonc
"middlewares": [
    {
        "handler": "DProjects.XShell.Middlewares.StaticFilesMiddleware",
        "path": "/downloads",
        "options": {
            "directory": "./downloads"
        }
    }
]
```

Use the full type name for a middleware type in the XShell assembly, or a .NET assembly-qualified type name for trusted assemblies available
to the host. Resolution uses assembly names through the runtime loader.

Each declaration uses `handler` for the middleware type, `path` for its HTTP mount, and `options` for its configuration. Rename the former
`implementation` property to `handler` in server configuration files. The loader rejects the old property.

A configurable handler is a public, concrete class with a single public constructor taking a `RequestDelegate` and exactly one public
nested `Options` class parameter when that convention is used. It exposes one public `Invoke` or `InvokeAsync` method returning `Task` and taking
`HttpContext` first. Native ASP.NET Core DI supplies other constructor and invocation dependencies from the host's registrations.
`IMiddleware` factory activation requires a different convention and is unsupported.

The optional `options` object defaults to `{}`. The host binds it using camelCase property names and the option class's defaults. Unknown
properties, duplicate keys, and invalid types fail startup. Typed string properties support `${env:NAME}` references. Strings inside opaque JSON
values such as `options.xshell` are kept as authored. Enum options use .NET string enum binding with
camelCase names. Names are case-insensitive, and unknown names and numbers are rejected. A top-level enum option takes one name unless its type
has `[Flags]`, which allows comma-separated names. Implementations validate their own option values and resolve physical paths according to their
own rules. Middleware without a nested `Options` class accepts only empty options.

Treat declarations as trusted host configuration. The host resolves assemblies by name from its runtime dependencies. Startup errors identify
the failing declaration by array index and report the property when available. Bound options remain private to the host.

## Declarative endpoints

Each entry in `endpoints` has the same `path`, `handler`, `options`, and `authorization` fields as a middleware declaration, plus optional `openApi`.
Use a literal mount such as `/api/files`. An empty path or `/` maps a group at the host root. Use the full type name for an XShell endpoint
and an assembly-qualified name for endpoint types in the host's runtime dependencies.

The handler implements `DProjects.XShell.Endpoints.IEndpoint` and has one public constructor. Its optional public nested `Options` class
is bound using the same rules as middleware options and passed to that constructor. ASP.NET Core DI supplies other constructor dependencies.
XShell activates one instance per declaration, calls `Map(IEndpointRouteBuilder endpoints)` with its route group, and disposes owned
instances when the host is disposed. Resolve request-scoped dependencies in the route handler.

A declaration's `authorization` names a native ASP.NET Core policy for the operations registered by that service, including its OpenAPI document.
Independent services must declare their own authorization requirements, even when their paths are nested under another service. Unregistered URLs
follow the host's normal routing and access rules. The host resolves named policies at startup and marks responses from protected declarations
`private, no-store`.

Me previously applied its policy across the entire URL mount. When upgrading, give any independent resource that relied on that protection
its own policy. See [the Me endpoint contract](../30-subsystems/65-server-authentication.md#describe-the-authenticated-identity).

If an embedding host rewrites the request path or sets a path base, place that middleware before an explicit `UseRouting()` call.

`DProjects.XShell.Endpoints.LoginEndpoint` is an opt-in route group. Its discovery and exchange operations explicitly allow anonymous HTTPS requests.
The declaration's `authorization` policy still applies to its OpenAPI document. Independent middleware authorization still applies to requests
within its own mount. [Login endpoint configuration and limits](../30-subsystems/65-server-authentication.md#login-http-endpoint)

### OpenAPI

Set `"openApi": true` on an endpoint declaration to expose its OpenAPI 3.0 JSON at its mount followed by `/openapi.json`. For example,
a service at `/api/temp` serves its document at `/api/temp/openapi.json`, while an empty or root mount serves it at `/openapi.json`.
Exposure defaults to disabled in every environment. Enabling it reserves the document route for every HTTP method and rejects conflicting
literal routes at startup. The document is served by GET. Other methods receive `405 Method Not Allowed` with `Allow: GET` after any access checks.

The document route is a native ASP.NET Core endpoint owned by the service declaration. A selected document takes precedence over XShell's
configured functional middleware, including static resources and the SPA fallback. Trusted proxy processing, CORS, authentication, and both
mount and endpoint authorization still apply where configured. Middleware registered independently by the embedding host runs in its usual
pipeline order and can short-circuit a document request.

Each document describes the operations from its declaration. Operation paths are relative to the service mount, and the server URL includes the
ASP.NET Core request path base. The document derives security requirements from the operations' native authorization metadata.
For authentication handlers with no known OpenAPI representation, the operation description gives the registered scheme name.
Additional middleware access checks are outside the document.

An endpoint class can declare its document metadata with the optional `OpenApiMetadata` attribute in `DProjects.XShell.Endpoints`.
For example, `[OpenApiMetadata("Catalog API", "2.0.0", Description = "Browse the catalog.")]` supplies the title, API version, and description
for every mount of that class. By default XShell uses the class name, API version `1.0.0`, and no description. The API version populates
`info.version` independently of the OpenAPI 3.0 specification version.

## Hosted filesystems

Declare `DProjects.XShell.Endpoints.FilesystemEndpoint` under `endpoints` once per hosted filesystem. Set `path` to the full HTTP mount, including
any XShell application prefix that should be part of the filesystem URL. When migrating from `FilesystemHttpMiddleware`, keep that mount and move
the policy to the endpoint's `authorization` field. Remove `allowAnonymous` and `authorizationPolicy` from `options`.

```jsonc
"endpoints": [
    {
        "handler": "DProjects.XShell.Endpoints.FilesystemEndpoint",
        "path": "/api/filesystems/documents",
        "authorization": null,
        "openApi": true,
        "options": {
            "filesystemUrl": "file:///data/documents",
            "filesystemPath": "/public",
            "mode": "readOnly"
        }
    }
]
```

The endpoint addresses entries relative to its mount. The `X-DPROJECTS-FS-PATH-PREFIX` header and default-document redirects include any upstream
ASP.NET Core path base. Redirects preserve the query string. Copy, move and sync source paths use the complete public HTTP path within the same mount.

Each mount binds its own options. `filesystemUrl` is a required provider reference such as `mem:` or `file:///data/documents`.
`filesystemPath` is a rooted path within the provider and defaults to `/`. `mode` accepts `readOnly` (the default), `readWrite` and `writeOnly`.
`readOnly` rejects mutations, and `writeOnly` rejects GET and HEAD. A read-only provider also prevents mutations in `readWrite` and `writeOnly`.
Denied operations return `405`. OPTIONS reports the available methods for an existing entry. ASP.NET Core handles unregistered methods through
its normal routing rules. `allowIfNotModifiedHeader` defaults to `true` and `allowDefaultDocument` defaults to `false`.

A named `authorization` policy covers all six filesystem operations and the OpenAPI document. Set `authorization` to `null` or omit it for the
demo's anonymous access. With OpenAPI disabled, `/openapi.json` remains available as an ordinary filesystem path. See the
[HTTP filesystem protocol](../30-subsystems/130-filesystems.md#hosted-http-filesystems).

The server registers filesystem factories through native DI and disposes each endpoint's provider when it disposes the endpoint. Hosted filesystems
publish no XShell configuration. Keep the private config outside
all shared folders and any storage reachable through symbolic links, hard links, or composite providers. Filesystem providers control how links
are followed during file operations.

## Temporary storage

Temporary storage is optional. Configure the .NET Temp endpoint independently under `endpoints` with its mount and authorization policy.
For an application hosted at `/demo`, configure the full HTTP endpoint. Each endpoint publishes its own named HTTP provider registration.

```jsonc
"endpoints": [
    {
        "handler": "DProjects.XShell.Endpoints.TempEndpoint",
        "path": "/demo/api/temp",
        "options": { "name": "default", "directory": "./temp" }
    },
    {
        "handler": "DProjects.XShell.Endpoints.TempEndpoint",
        "path": "/demo/api/temp-large",
        "openApi": true,
        "options": { "name": "large", "directory": "./temp-large", "fileSizeLimit": 5368709120 }
    }
]
```

`options.directory` is a required writable physical directory. Relative directories resolve against the configuration file's directory through the
DI-provided `ServerConfigurationContext.DirectoryPath`. Programmatic hosting uses the host content root as the fallback.
`path` controls the HTTP mount independently of the application handler’s mount. `expirationTime` defaults to `"01:00:00"` and must be positive
and at most 3,650 days. `fileSizeLimit` defaults to 1 GiB and `partSizeLimit` to 4 MiB. Both must be positive. The maximum file size must
fit within 10,000 parts at the configured part limit. The part limit can exceed the file limit.

Temp applies native request-size metadata before request bodies are read. Initialization accepts up to 8 KiB of JSON. The binary request ceiling
uses the greater of `partSizeLimit` and the size negotiated by any pending session recovered at startup. It adds 4 KiB or one sixty-fourth of
that size, whichever is greater, for HTTP/1.1 chunk framing. The endpoint enforces the exact decoded part length while streaming.
Discovery, status, completion, and cancellation are bodyless.
The default 4 MiB parts fit within the 8 MiB maximum for HTTP Message Signature authentication. Host policies and external proxies can impose
stricter limits. The per-endpoint `GET /capabilities` response reports configured limits and the protocol version, using the same native
authorization policy as other Temp routes.

Serve production Temp traffic over HTTPS. For cross-origin use, configure CORS to permit the application's origin, the upload methods, and the
`Content-Type` and `X-Upload-Id` request headers. Clients use the upload ID as a sensitive session capability. Exclude that header and initialization
responses from HTTP and proxy logs.

An empty or root mount publishes `/`, relative to the origin. A root-mounted Temp can take precedence over XShell's bootstrap and SPA fallback.
`options.name` defaults to `default`. Distinct provider names compose within `services.temp.options.providers`. Each endpoint contributes
`esm:x-temp:/providers/temp-http.js` and the mount URL for its own name. Browser applications receiving this contribution must also select
`x-temp` to supply the complete service registration. The module graph is selected independently of the endpoint configuration.
An application can add provider options or set `services.temp.options.default` to select the default provider.

Temp endpoints require separate, non-overlapping physical roots, including aliases through symbolic links. Keep each root separate from the
private server configuration and keep its `.uploads` directory outside published filesystem and static resource trees, including storage
reachable through links or composite providers. See
[Temporary Files](../30-subsystems/50-temp.md) for client migration and provider configuration.

## Handler configuration contributions

Middleware and endpoints may expose browser-facing configuration through one public static `GetXShellConfiguration` method. The method takes
the configured mount path and, when declared, the same nested `Options` instance used to activate the handler. Handlers without options use
`GetXShellConfiguration(string path)`. The host calls the method once per declaration and snapshots the returned `Dictionary<string, object?>`
as JSON. Return the structured members of `config.xshell` directly.

```csharp
public static Dictionary<string, object?> GetXShellConfiguration(string path, Options options) {
    // Publish the mount and browser settings used by the example service.
    return new() {
        ["services"] = new { example = new { options = new { url = path, enabled = true } } }
    };
}
```

Contribute public settings only. Values can be strings, numbers, booleans, null, arrays, dictionaries, serializable objects, or JSON elements.
Independent fragments compose recursively when their object properties are disjoint or equal. Arrays are complete values at this stage. Different
values, including incompatible types or unequal arrays, fail with both declaration locations and the conflicting member.

## Application settings

The server applies `options.xshell` after combining handler fragments. Objects merge recursively, scalar and null values take precedence, and
arrays merge objects by nonempty string ID and append other entries in order. The server embeds the result as the application configuration's `xshell`
object. The versioned Bootstrap uses those same generic merge rules for the final authored layer.
See [Configuration](20-configuration.md#application-contributions).

See [Bootstrap](10-bootstrap.md), [Packaging](50-packaging.md), [Service Worker](110-service-worker.md), and [Temp](../30-subsystems/50-temp.md).
