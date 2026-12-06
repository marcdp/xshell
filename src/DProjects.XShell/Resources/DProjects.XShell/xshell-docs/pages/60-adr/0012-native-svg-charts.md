# ADR-0012: Declarative charts with native SVG

## Status

Implemented.

## Context

Cookbook charts need bar and line series, grouping and stacking, and independent plotting areas that share a timeline. Applications already use
DataSets and compose XShell Components in Light DOM. The rendering path must work under XShell's enforced CSP.

## Decision

Use definition-based Light DOM Components from the `x-chart` module for chart composition. An explicit plot owns a local Cartesian range and may declare its own scales.
A shared chart scale supplies a single domain across the participating plots. Each axis uses a named scale and can draw at a local edge or across an
aligned chart range. Axes have no domain of their own.

Use the existing DataSet contract and resource loading path. Coordinate grouping, stacking and domain contributions before layout. Build one SVG
per chart with native DOM APIs. The chart owns layout, clipping and SVG layer order. Axes, titles and legends share layout reservations. Decorative
graphics consume finalized projections and can use the same tick values as axes. Each drawing Component owns the contents of its own group.
Series provide legend symbols with the same resolved presentation as their plot. Keep coordination and drawing inputs private. Resolve styles
through XShell CSS and bridge selected computed values to SVG attributes.

## Consequences

A series can extend the rendered output by registering a private drawing implementation. Plot-local and shared scales support mixed charts and
aligned timelines without a separate Chart Definition object. Composition size and label measurement determine layout, and each re-render rebuilds
the SVG groups. See [Charts](../20-components/95-charts.md) for the supported contracts and policies.
