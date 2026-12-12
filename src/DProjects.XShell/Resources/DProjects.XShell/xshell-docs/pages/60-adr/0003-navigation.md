# ADR-0003: Navigation

## Status

Hash/path modes and route translation are implemented; declarative intent dispatch is outside V0.

## Context

XShell maps browser location to Pages. One Navigation subsystem serves hash and path URL modes through the same Page and stack infrastructure.

## Decision

Hash mode uses XShell's fixed #! fragment prefix, and needs no server path fallback. Path mode uses browser paths, History API updates, and `popstate`; it
requires server fallback for direct deep links. `XShellExtensions.UseXShell()` supplies that fallback within the application base path. The checked-in
framework configuration currently selects path mode. Both modes decode the same Page stack representation.

Application-wide navigation reserves a configurable application-relative URL prefix (`/global` by default). The logical Page URL carries that prefix
through both browser modes and the existing stack. Areas preserves its current selection when the main Page uses the reserved prefix.

Areas own the route mappings under `xshell.services.areas.options.definitions.<area-id>.routes`. Navigation uses the owning Area's routes after
checking its menu aliases. Distinct overlapping patterns keep first-match precedence. Navigation emits a reverse-generated route only when it
belongs to the intended Area and forward resolution reproduces the intended destination. Otherwise it can try another route or keep the
canonical Area-aware href.

Public navigation intents should let modules request capabilities such as `customer.detail` without depending on another module's page URL or menu
configuration. Intent registration and dispatch are not implemented yet.

## Open work

The legacy `x-page` `replace`/`navigate` event listeners are commented out, not active hash-specific paths.
V0 uses the mode-neutral Navigation API, routes, Page stacks, query replacement, and dialog/embed presentation.
Intent mapping and dispatch remain outside V0. Layout presentation is separate from route resolution.

See [Navigation](../10-architecture/120-navigation.md) and [Pages](../10-architecture/70-pages.md).
