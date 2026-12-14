# ADR-0016: Versioned framework Bootstrap

## Status

Implemented. Supersedes the application startup ownership in [ADR-0006](0006-repository-resolution-and-host-bootstrap.md).

[ADR-0017](0017-repository-published-artifacts.md) supersedes host-side manifest verification, the version 1 handoff, and direct script loading in Production.

[ADR-0021](0021-application-root-startup-configuration.md) supersedes the HTML-based startup contract.

The [current host-to-framework handoff](../10-architecture/10-bootstrap.md#host-to-framework-handoff) specifies the active compatibility version and
context fields.

## Context

The stable host selected the framework package and also performed application startup with code tied to the host deployment. Profile admission
required an allowlist of framework support modules published by the host. Changes to startup and Profile persistence required coordinating the
host script and the selected package.

## Decision

The stable host reads application metadata, loads ordered repository catalogs, and resolves the application root's dependency graph. It verifies
the selected framework manifest with the production catalog digest and resolves `bootstrap/index.js` beside that manifest. The framework's owning
descriptor declares this file using the existing `package.publish` mechanism. The host imports the physical file and requires
`bootstrapVersion = 1` and `start(context)`.

The handoff carries the root graph and verified framework manifest, a resolver bound to the initial catalog snapshot, ordered repository metadata,
host inputs, and timings. The selected framework admits the Profile and extends the pinned graph with the Profile's installed modules. It downloads
remaining manifests, composes effective configuration, applies host overrides, registers worker mappings, and initializes the runtime. It commits
pending module selections only after initialization. The runtime declares `profileStartupVersion` for its separate Profile handoff.

Framework Bootstrap files are self-contained execution units. The page Bootstrap inlines the operations needed before runtime initialization and
imports the runtime only after mapping registration. Profile admission mirrors the runtime's registry schema and validation, storage names,
tab selection, and lifecycle locking. Module selection follows the same key and compare-and-write lock protocol. Preserve compatibility and cover
these shared persistence rules with regression tests.

## Consequences

Ordinary static hosting serves both the stable host files and repository generations. The host requires a framework generation that
publishes a compatible, self-contained Bootstrap.

Publication installs the same canonical script bytes beside the ZIP and inside it. Fetch integrity protects the selected production manifest,
and the worker verifies the entire ZIP. The browser's direct Bootstrap import relies on trusted repository hosting and its CSP and CORS
policies. The publication declaration and ZIP digest do not independently verify the directly served bytes.

The host still serves `sw.js` at the application mount. The framework page Bootstrap uses the existing registration and mapping protocol.
[ADR-0025](0025-versioned-service-worker.md) extends this handoff to the Service Worker implementation.
A versioned Service Worker needs a separate lifecycle decision.

See [Bootstrap](../10-architecture/10-bootstrap.md), [Hosting](../10-architecture/40-hosting.md), and
[Packaging](../10-architecture/50-packaging.md).
