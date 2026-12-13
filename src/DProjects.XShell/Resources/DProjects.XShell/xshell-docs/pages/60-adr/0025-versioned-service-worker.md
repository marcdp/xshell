# ADR-0025: Versioned Service Worker delegation

Status: Accepted and implemented

## Context

The stable host selects a framework generation for page startup. Serving the full worker with the host couples package routing and worker
behavior to the application's startup files even when its configuration selects another framework generation.

## Decision

The framework publishes its self-contained page Bootstrap and classic worker as `/bootstrap/index.js` and `/bootstrap/sw.js` in the physical
repository inventory and canonical ZIP. The page Bootstrap, compatibility version 9, takes the worker from the pinned framework generation.
Production uses native Fetch integrity and checks byte length before registration. Development requires a readable response. Fetch rejects redirects.

The application keeps its existing `sw.js` name and scope. The static deployment or ASP.NET host embeds the application repository index
locations. The worker authorizes a canonical `src` under a configured repository's conventional framework generation path and synchronously
imports it. Production executable paths require HTTPS. Trust the repository operators to serve immutable Production bytes without redirects.
Worker CSP restricts executable origins. Fetch preflight and classic execution are separate requests, and browser-managed updates can run
independently of page startup.

The installed registration URL identifies the generation directory, source URL and declared Production artifact digest.
Bootstrap verifies the controller identity and mapping protocol 2 acknowledgement before importing the runtime. Replacements use the browser's
waiting lifecycle and first activation claims clients. On restart the browser loads the installed classic scripts and the framework reopens
the same scope-specific mapping store and verified ZIP cache.

## Consequences

Static sites prepare the allowlist when deploying the trusted repositories. A production repository must keep older generations reachable
when running tabs may still need them. Migration replaces the old worker implementation at the same scope and leaves current storage names
intact. See [Hosting](../10-architecture/40-hosting.md#static-production-hosting) and [Service Worker](../10-architecture/110-service-worker.md).
