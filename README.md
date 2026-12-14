# XShell

XShell is a pre-1.0, browser-native runtime for modular enterprise web applications. It builds on ES modules, Web Components, Service Workers, URLs,
CSS, `fetch`, and ASP.NET Core development hosting. Its main concepts are Modules, resources, Contracts, Pages, Services, Areas, and Navigation.

An application is composed from a host-selected root module, its recursively resolved dependencies, the selected XShell framework, and host values.
The root module starts dependency resolution; it is not the complete application. Browser bootstrap resolves repository indexes, normalizes module
descriptors, creates Service Worker mappings for the fixed `/_assets` virtual namespace, and initializes one effective configuration.

Important boundaries are deliberately explicit:

```text
Resolver       -> interprets a logical resource and selects its URL and loader
Loader         -> obtains or constructs the concrete resource
Contract       -> describes public API
Implementation -> provides behavior
Property       -> public API
State          -> private reactive data
State engine   -> owns reactive state
Render engine  -> owns rendered output
Module         -> reusable package
Area           -> navigation context composed from module contributions
```

Components may be native custom-element classes or definition objects. Definition-based Components and Pages declare an optional public `contract`
inline in the default-exported implementation object. Pages reuse the Component model and add navigation context and Page lifecycle.

## Prerequisites and repository layout

- .NET SDK `10.0.400` with the latest patch in that feature band, as selected by [`global.json`](global.json).
- Node.js 24.5 or later for client-runtime tests and .NET tests that launch the client interoperability harness.
  Add Node.js to `PATH` or set `XSHELL_NODE_EXE` to its executable for .NET tests.
- A sibling checkout of `marcdp/libs`, because the XShell project references projects under `../libs/src/`.

The expected layout is:

```text
parent/
├── libs/
│   └── src/DProjects.*/
└── xshell/
    ├── src/DProjects.XShell/
    ├── test/DProjects.XShell.Test/
    └── test/DProjects.XShell.Client.Test/
```

No npm install is required for the current client test package; it uses Node's built-in test runner and has no package dependencies.

## Start the development server

Set the demo environment variables from the [localhost setup](src/DProjects.XShell/Resources/DProjects.XShell/xshell-docs/pages/30-subsystems/65-server-authentication.md#run-the-localhost-demo), then run from the `xshell` repository root:

```bash
dotnet run --project src/DProjects.XShell --no-launch-profile -- server --config config/server.demo.jsonc
```

The [demo configuration](config/server.demo.jsonc) declares an `AppMiddleware` application for `x-demo` and mounts its development repository.
The application's `options.repositories` lists repository index URLs in precedence order.
Use the URL reported by ASP.NET. From `src/DProjects.XShell`, you can also run `dotnet run --launch-profile "DProjects.XShell server --config ../../config/server.demo.jsonc"`.
The Temp service publishes its OpenAPI document at `/api/temp/openapi.json`.
See [ASP.NET Hosting](src/DProjects.XShell/Resources/DProjects.XShell/xshell-docs/pages/10-architecture/40-hosting.md#server-command)
for configuration fields, defaults, and migration from earlier server commands.

## Run the server security demo

The [development demo configuration](config/server.demo.jsonc) supports the Cookbook over HTTPS and uses API key authentication to protect
`/api/auth/me`. Follow the [localhost setup](src/DProjects.XShell/Resources/DProjects.XShell/xshell-docs/pages/30-subsystems/65-server-authentication.md#run-the-localhost-demo).

The standalone [authentication lifecycle example](config/server.auth.jsonc) exercises password login, access and refresh credentials,
`MeEndpoint`, and protected resources without starting the Cookbook. Follow the
[provisioning and lifecycle walkthrough](src/DProjects.XShell/Resources/DProjects.XShell/xshell-docs/pages/30-subsystems/65-server-authentication.md#run-the-authentication-lifecycle-example).

### Provision JWT signing keys

```bash
xshell generate-key --algorithm ES256 --format json --include-private --output access-keys.json
```

Use the generated P-256 private key to sign access tokens and distribute the matching public key and key ID to verifiers. Run the command again with
a different destination to provision a separate refresh signing key when refresh is enabled. The command defaults to public-only PEM output.
Private file output requires a new file with owner-only access. The exported private key is unencrypted and must be kept out of source control and logs.
[Command options](src/DProjects.XShell/Resources/DProjects.XShell/xshell-docs/pages/30-subsystems/90-commands.md#server-cli-key-generation) ·
[JWT configuration](src/DProjects.XShell/Resources/DProjects.XShell/xshell-docs/pages/30-subsystems/65-server-authentication.md#provision-signing-and-verification-keys)

## Pack and run the production Cookbook

From the `xshell` repository root:

```bash
dotnet run --project src/DProjects.XShell -c Release --no-launch-profile -- pack src/DProjects.XShell/Resources/DProjects.XShell dist
```

Follow the [production hosting instructions](src/DProjects.XShell/Resources/DProjects.XShell/xshell-docs/pages/10-architecture/40-hosting.md#static-production-hosting)
to serve the packed repository and start the Cookbook. Pack writes directly to the Git-ignored `dist/` directory. After publishing,
it removes superseded generations of each version packed in that run. Add `--keep-generations` if existing browser sessions or manual rollback
need those files. Production names generations with the full 64-character lowercase hexadecimal SHA-256 digest of canonical content. Pack also
publishes separate SHA-256 integrity values for the manifest and ZIP. Repositories using truncated generation hashes or missing integrity must be
regenerated into a fresh destination. [Migration instructions](src/DProjects.XShell/Resources/DProjects.XShell/xshell-docs/pages/10-architecture/50-packaging.md#migrating-an-existing-repository)
Bootstrap verifies production module indexes and preflights the selected framework worker against the repository index. The application
`sw.js` delegates to that worker, which verifies downloaded and cached ZIPs with their repository digests. Close existing application tabs
if a replacement worker is waiting to activate.
[Artifact integrity](src/DProjects.XShell/Resources/DProjects.XShell/xshell-docs/pages/10-architecture/50-packaging.md#artifact-integrity)
Pack builds under the system temporary directory and copies validated ZIP packages through a stable `.dist.pack.tmp` sibling for installation,
including when the temporary directory and repository are on different drives. Pack recovers abandoned publication staging under its lock.
[Temporary storage and recovery](src/DProjects.XShell/Resources/DProjects.XShell/xshell-docs/pages/10-architecture/50-packaging.md#temporary-storage-and-recovery)
From `src/DProjects.XShell`, you can also run `dotnet run --launch-profile "DProjects.XShell pack"`.

### Deploy a static application

Declare named Bootstrap configurations in the root module's `package.bootstraps`. The Cookbook includes a `default` configuration that uses
`/repository/index.json` and hosts the application at the origin root.

```bash
xshell pack ./resources ./repository --keep-generations
```

1. Select the root module version in the published repository catalog and open its generation directory.
2. Select `bootstrap.<name>.zip` and extract it directly into the directory that serves the configured `basePath`.
3. Configure HTTPS, SPA navigation fallback, startup and catalog revalidation, worker CSP, and repository access. [Static hosting](src/DProjects.XShell/Resources/DProjects.XShell/xshell-docs/pages/10-architecture/40-hosting.md#static-production-hosting)

The archive supplies `index.html`, `index.js`, `sw.js`, and `favicon.svg`, plus the manifest and local icons if configured. The Service Worker
consumes the separate `module.zip` from the repository. Pack renders the archives from the installed distribution's `xshell/bootstrap/templates/`.
Changes to these templates affect the framework generation and the generations of root modules whose generated archives change.

## Build and test

Restore and build the solution:

```bash
dotnet restore XShell.slnx
dotnet build XShell.slnx --configuration Release --no-restore
```

Run the .NET tests:

```bash
dotnet test --solution XShell.slnx --configuration Release --no-build --no-restore --
```

Run all client-runtime tests, including the documentation checks:

```bash
cd test/DProjects.XShell.Client.Test
npm test
```

The [server authentication workflow](.github/workflows/server-authentication.yml) builds against a pinned sibling `libs` checkout and runs
authentication, endpoint, configuration, OpenAPI and key-command .NET tests on Linux and Windows using the SDK from `global.json`.
Both runners install Node.js 24 before the .NET tests and pass that executable to child processes. The workflow runs the Node server configuration
suite on Linux. The [XVault interoperability workflow](.github/workflows/xvault-interop.yml) covers Node/Python interoperability.
The authentication matrix also exercises `config/server.auth.jsonc` through the server CLI over HTTPS using ephemeral signing keys
and a TLS certificate trusted only by the test client.
Run the full solution and client suites separately for broader runtime and packaging coverage.

## Current implementation limitations

- `xshell pack <source> <output> [--keep-generations]` builds and incrementally updates a local production module repository.
  Chromium integration verifies Cookbook startup and ZIP-backed resources under static hosting. See [Packaging](src/DProjects.XShell/Resources/DProjects.XShell/xshell-docs/pages/10-architecture/50-packaging.md).
- Static applications can use a Pack-generated Bootstrap archive. Features backed by server APIs still require explicit endpoint configuration.
- XShell is alpha software. Obsolete experimental repository formats and browser storage representations may be incompatible. Reload the
  application after an incompatible Service Worker update so bootstrap can register its mappings with the active worker.
- Declarative navigation intent mapping and dispatch remain outside V0.
- XShell targets Baseline 2026 Web Platform capabilities and secure contexts; it does not provide legacy-browser polyfills or downlevel builds.

## Documentation

Canonical documentation is runtime content under
[`src/DProjects.XShell/Resources/DProjects.XShell/xshell-docs/pages/`](src/DProjects.XShell/Resources/DProjects.XShell/xshell-docs/pages/index.md):

- [Architecture](src/DProjects.XShell/Resources/DProjects.XShell/xshell-docs/pages/10-architecture/index.md)
- [Components](src/DProjects.XShell/Resources/DProjects.XShell/xshell-docs/pages/20-components/index.md)
- [Subsystems](src/DProjects.XShell/Resources/DProjects.XShell/xshell-docs/pages/30-subsystems/index.md)
- [Extensions](src/DProjects.XShell/Resources/DProjects.XShell/xshell-docs/pages/40-extensions/index.md)
- [Specifications](src/DProjects.XShell/Resources/DProjects.XShell/xshell-docs/pages/50-specifications/index.md)
- [Architecture Decision Records](src/DProjects.XShell/Resources/DProjects.XShell/xshell-docs/pages/60-adr/index.md)

For repository-specific contribution guidance, see [`AGENTS.md`](AGENTS.md).
