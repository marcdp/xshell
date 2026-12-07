# ADR-0012: Declarative charts with native SVG

## Status

Implemented.

## Context

Cookbook charts need Cartesian series, circular distributions, grouping and stacking, and independent plotting areas that can share a timeline.
Applications already use DataSets and compose XShell Components in Light DOM. The rendering path must work under XShell's enforced CSP.

## Decision

Use definition-based Light DOM Components from the `x-chart` module for chart composition. A plot owns a weighted graphical region. A Cartesian
plot projects positional scales into its local range. A plot with `coordinate="none"` supplies its rectangle to one independent-layout series
such as pie, doughnut, treemap, sunburst, tree, Sankey or network. Its private layout derives geometry from that rectangle without positional
scales. An implicit plot infers its coordinate system from the series requirements.
A shared chart scale supplies one domain across participating Cartesian plots. An axis shows a named scale at a local edge or an aligned chart
range. Axes have no domain of their own.

An explicit polar plot defines a mathematical angle and radius in a circular or sector-shaped frame. The chart builds one
private coordinate context per plot. Its final projections, inversion and clip geometry are shared by the series, polar axes,
grids, reference graphics and interaction overlays. Pie and doughnut continue to use coordinate-independent geometry. Shared
positioning roles are validated by scale identity. Cartesian viewport navigation remains independent of polar plots.

Separate a scale's full mathematical domain, its effective viewport domain and its final graphical projection. Contributions and authored
scale bounds determine the full domain before viewport reconciliation. A declarative viewport owns the visible range for one scale identity.
Navigators consume that range, reserve space with existing layout participants and draw a range track in the same SVG.

Use the existing DataSet contract and resource loading path. Coordinate bar grouping, signed bar and area stacking, and domain contributions before layout. Build one SVG
per chart with native DOM APIs. The chart owns layout, clipping and SVG layer order. Axes, titles and legends share layout reservations. Decorative
graphics consume finalized projections and can use the same tick values as axes. Each drawing Component owns the contents of its own group.
Series provide legend symbols with the same resolved presentation as their plot. Keep coordination and drawing inputs private. Resolve styles
through XShell CSS and bridge selected computed values to SVG attributes.

Series can contribute private observations with source row identity, mathematical coordinates and optional hit geometry. A chart-local
coordinator consumes the current drawing snapshot and synchronizes interaction through resolved scale identities and mathematical values.
Multi-field series bind independent source fields to each positioning scale and retain their original and normalized values. A representative
coordinate per resolved dimension drives matching. Compound primitives and clipping endpoints remain private drawing geometry. One authored
financial observation, range, summary or bin keeps a single source identity. Temporal marks and bars merge positional accommodation
in the shared projection while preserving their own interval geometry.
A series can bind a numerical field to a non-positional encoding. A heatmap owns its full-series color domain and resolved
mapping. Its cells, tooltip symbols and numerical color legend consume that snapshot. Only X/Y or angle/radius enter positional
matching. Chart layout allocates the color legend as an ordinary participant.

Relationships connect original DataSet observations. Hierarchies resolve parent IDs from the node table; networks and Sankey diagrams resolve
edges from a second table in the same DataSet. Validation and traversal operate on private Maps with type-preserving IDs. Layout calculation is
part of the existing draw lifecycle and is separate from row identity and tooltip presentation. A series can contribute observations from
different tables. Identity includes the owning series, actual source table and original row index; a relational descriptor adds a node or edge kind.
Synthetic roots, derived connectors, graph objects and aggregate magnitudes are not published as source observations. Relational series have
no coordinates in shared-scale indexes but use the same point tooltips, keyboard, selection and outlines as other series.

Declarative interaction Components draw into passive SVG overlay layers above the ordinary content. Shared-scale indexes include only
observations with resolved positional scales. Exact sector hits and data-only observations use the same private protocol as Cartesian marks.
Legends share series presentation and use public visibility properties for series and radial categories.
The same coordinator owns viewport gestures and delegates to mathematical navigation operations. Graphical clipping can hide a selection
indicator while the source identity stays valid. Scale matching uses the effective domain and supports valid source values with clipped geometry.

## Consequences

A series can extend the rendered output by registering a private drawing implementation. Plot-local and shared scales support Cartesian combinations and
aligned timelines without a separate Chart Definition object. Composition size and label measurement determine layout. Chart redraws rebuild the
SVG groups, while pointer and keyboard activity updates only the overlays. Cartesian, polar and coordinate-independent plots share chart layout, selection and the same SVG.
Viewport input coalesces range changes before normal chart redraws. Source data, full-domain series calculations and authored bounds stay
independent of the current view.
The stable SVG is named and described from the chart contract and authored context. It exposes image semantics for static charts and group
semantics when it contains interactive controls. Source-ordered keyboard navigation, focus and announcements use the same observation
snapshot and graphical eligibility as pointer input. Tabular alternatives are authored separately with the existing DataSet.

Export assembles a detached, allowlisted snapshot of the committed SVG and the effective presentation. It remaps only used internal clip
definitions and drops transient overlays, interactive semantics and unpublished source data. PNG rasterizes that same standalone SVG with browser
image decoding and a bounded Canvas, under the existing CSP. Canvas does not participate in live chart rendering or mathematical layout.

See [Charts](../20-components/95-charts.md) for the supported contracts
and policies.
