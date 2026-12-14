# ADR-0025: Versioned Service Worker delegation

Status: Accepted and implemented

## Context

The stable host selects a framework generation for page startup. Serving the full worker with the host couples package routing and worker
behavior to the application's startup files even when its configuration selects another framework generation.

## Decision

The framework publishes its self-contained page Bootstrap and classic worker as `/bootstrap/index.js` and `/bootstrap/sw.js` in the physical
repository inventory and canonical ZIP. The page Bootstrap takes the worker from the pinned framework generation.
This started with compatibility version 9. See [the current Bootstrap handoff](../10-architecture/10-bootstrap.md#host-to-framework-handoff).
Production uses native Fetch integrity and checks byte length before registration. Development requires a readable response. Fetch rejects redirects.

The application keeps its existing `sw.js` name and scope. The static deployment or ASP.NET host embeds the application repository index
locations. The worker authorizes a canonical `src` under a configured repository's conventional framework generation path and synchronously
imports it. Production executable paths require HTTPS. Trust the repository operators to serve immutable Production bytes without redirects.
Worker CSP restricts executable origins. Fetch preflight and classic execution are separate requests, and browser-managed updates can run
independently of page startup.

The framework generation identifies a build, and the worker digest identifies one physical artifact. Bootstrap checks the controller's scope
and canonical application registration. It may reuse a Production worker from a different generation when its installed executable URL
remains authorized by a current repository and its declared digest matches the selected, preflighted worker artifact. The digest is deployment
identity information. The trusted, immutable repository supplies the bytes for classic execution. Bootstrap requires a durable mapping
protocol 2 acknowledgement before importing the runtime.

A Development worker must have the exact expected registration URL. When reusing an idle matching registration, Bootstrap calls its native
`update()` with the registration's `updateViaCache: "none"` policy. A failed check is reported and the compatible controller can keep serving.
Replacements use the browser's waiting lifecycle and first activation claims clients. Worker updates leave pending Profile selections intact.
On restart the browser loads the installed classic scripts and the framework reopens the same scope-specific mapping store and verified ZIP cache.

[ADR-0026](0026-virtual-runtime-asset-addressing.md) records how Bootstrap derives the local mapping batch and exposes active asset inspection.

## Consequences

Static sites prepare the allowlist when deploying the trusted repositories. A production repository must keep older generations reachable
when running tabs may still need them. Migration replaces the old worker implementation at the same scope and leaves current storage names
intact. See [Hosting](../10-architecture/40-hosting.md#static-production-hosting) and [Service Worker](../10-architecture/110-service-worker.md).
