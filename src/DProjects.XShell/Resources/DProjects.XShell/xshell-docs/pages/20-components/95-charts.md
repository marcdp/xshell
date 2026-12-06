# Charts

Add `"x-charts": "module:x-charts:latest"` to the consuming module's dependencies. Cookbook examples are under **Charts** in `x-demo`.
The chart's direct Light DOM children define the composition. The chart owns its data, plot layout and one native SVG in its Shadow DOM. Plots
provide graphical regions, scales map values, axes show those mappings, and series draw the observations.

## DataSet and composition

Bind a [DataSet](../50-specifications/dataset.md) with `x-prop:value="state.dataset"`, assign `chart.value`, or set `src` to a DataSet resource.
`src` uses the ordinary Resolver and Loader. The latest source change or direct `value` assignment wins. A successful load populates `value`.
Clearing `src` clears a value supplied by that source. An unfinished load resumes when the chart reconnects.

The first table is the default. `x-chart-plot table` selects a different default for its series. A series' `table` overrides that selection.
Series bind to column names. Declared metadata supplies the label and checks types. With no declared columns, field names are inferred from the rows.
Missing values and `null` are permitted. A named table with no rows produces an empty chart. A DataSet with no tables is invalid under the DataSet
schema. An invalid structure, unknown reference, or incompatible row produces a message within the chart.

This implicit plot shows bars and lines on the same band centers.

```html
<x-chart src="dataset:x-demo:chart-financials">
    <x-chart-scale name="month" type="band"></x-chart-scale>
    <x-chart-scale name="amount" zero></x-chart-scale>
    <x-chart-axis scale="month" position="bottom"></x-chart-axis>
    <x-chart-axis scale="amount" label="Amount"></x-chart-axis>
    <x-chart-serie-bars scale-x="month" scale-y="amount" field-x="month" field-y="hardware"></x-chart-serie-bars>
    <x-chart-serie-lines scale-x="month" scale-y="amount" field-x="month" field-y="profit" markers></x-chart-serie-lines>
</x-chart>
```

Place all series inside `x-chart-plot` children when using explicit plots. Scales directly inside `x-chart` are shared; a scale directly inside a
plot is private to that plot. Local axes and series can reference local or shared scales. Chart-level axes reference shared scales. Names are unique
within each scope and a local scale may not shadow a shared scale. Different plots may reuse local names.

Visible series contribute to the domain of each referenced scale. Every plot projects the resulting domain into its own range. Vertical layouts
align left and right plot boundaries, reserving room for the widest Y axes. Horizontal layouts align top and bottom boundaries, reserving room for
X axes. A chart-level axis along the aligned dimension can sit outside the plots and represent the common range. Across multiple plots, a chart-level
axis in the other dimension needs exactly one participating plot. In that case it draws with that plot's axes. A plot can use any compatible set of
available scales. Hidden plots consume no space and contribute no observations.

## Public Component properties

Use the same `scale-x`, `scale-y`, `field-x`, and `field-y` attributes in HTML and X Templates. Use camelCase in JavaScript, for example
`series.fieldY = "profit"`, or bind a reactive field in an X Template with `x-prop:field-y="state.field"`.
Use presence, `true`, `false` or `0` for boolean attributes.
An omitted boolean starts at its declared default. Removing an observed boolean attribute sets the property to `false` under XShell's Component
conventions. `domain` and `format` accept JSON attribute values or object/array property bindings. `value` is a property binding.

| Component | Properties and defaults |
| --- | --- |
| `x-chart` | `value` object `null`, `src` string `""`, `layout` `vertical`, `gap` 12 CSS pixels. `refresh()` schedules a redraw. |
| `x-chart-plot` | `name` and `table` strings `""`, `weight` 1 (positive), `coordinate` `cartesian`, `clip` and `visible` true. |
| `x-chart-scale` | `name` required, `type` `linear`, `min`, `max`, `domain` null, `reverse` false, `nice` true, `zero` false, `padding` 0.1, `base` 10. |
| `x-chart-axis` | `scale` required, `position` `left`, `label` `""`, `visible`, `line`, `ticks`, `labels` true, `tickCount`, `tickInterval`, `format` null, `labelRotation` 0 degrees. |
| Both series | `name`, `label`, `table` strings `""`, `scaleX`, `scaleY`, `fieldX`, `fieldY` required, `visible` true. The default label comes from the value column, which is X for horizontal bars and Y otherwise. |
| `x-chart-serie-bars` | `orientation` `vertical`, `stack` `""`. For horizontal bars X is the value and Y is the position. |
| `x-chart-serie-lines` | `markers` false. Points are joined with straight segments in row order. |

## Scale domains and axes

- **Linear.** Values and bounds must be finite numbers. `zero` includes zero in automatic bounds. `nice` rounds automatic bounds only. Bars
  also contribute their zero baselines. The empty fallback domain is `[0, 1]`. When `zero` supplies the only value, the constant rule applies.
- **Point and band.** Categories can be strings, finite numbers or booleans. Observations establish the order by first occurrence across visible
  series. An explicit `domain` fixes order and membership and must contain unique entries. Values outside it have no position. Band padding is a
  fraction in `[0, 1)` of each category's allotted width. Bars and lines use band centers. Point scales used only by lines place categories from
  edge to edge, or at the middle for a single category. A categorical scale with no categories produces no ticks.
- **Time.** Values and bounds accept `YYYY-MM-DD` interpreted at midnight UTC, ISO date-times with `Z` or a numeric UTC offset, or whole epoch
  milliseconds in JavaScript's Date range. Locale-dependent strings and date-times without an offset are invalid. Equivalent instants share a key.
  The empty fallback domain is the first UTC day of 1970.
- **Logarithmic.** Values and bounds must be finite and strictly positive. `base` must be finite and greater than 1. Automatic ticks use powers
  of the base. The empty fallback is `[1, base]`.

Continuous `domain` takes two strictly ascending boundaries. Equal explicit boundaries produce a configuration error, whether set with `domain`
or with `min` and `max`. A categorical domain can contain one category. With one explicit continuous bound, observations determine the other
side. If there are no observations or the resulting range is constant, the chart extends the automatic side and keeps the explicit bound exact.

Constant linear values get 5% of their absolute value on each automatic side before optional `nice` rounding. Zero starts with `[-1, 1]`. Constant
time values get 12 hours on each automatic side. Constant logarithmic ranges start at half the value and end at twice the value. Expansions stay
within the representable range of the scale. An explicit boundary with no representable values on the automatic side produces a validation
error. `reverse` swaps the graphical endpoints while keeping the mathematical domain in ascending order.
An observation that would project to a non-finite coordinate produces a chart error, which can occur far outside a very narrow explicit domain.

Axis positions are `top`, `bottom`, `left`, and `right`. An axis uses its referenced scale's domain. Its `tickCount` is a preference from 1 to 100.
`tickInterval` is a positive step in raw linear units or whole milliseconds on a time scale. Interval ticks use multiples measured from zero, and
requests producing more than 200 ticks are rejected. Automatic time ticks select a UTC interval based on the visible domain and preferred count.
They align to millisecond or clock boundaries for short spans, to midnight or Mondays for days and weeks, and to the first day of calendar
months, quarters, or years for longer spans. Calendar steps follow actual month lengths and leap years. The time domain represents instants.
`format` takes `Intl.NumberFormat` or `Intl.DateTimeFormat` options for labels. The app supplies the language. The `timeZone` option changes
the display of labels, while the tick positions continue to follow the UTC calendar. Axis labels and titles are inserted as text.

## Grouping and stacking

Bars use a band, point or time position scale and a linear value scale. A plot allocates one lane for each unstacked series or compatible stack
sharing a position scale and orientation. Lanes follow first appearance in the DOM. An identical stack name, orientation and pair of scales share
one lane. Other stacks have separate lanes, even if they reuse an identifier with incompatible scales.

Stacks align by category or normalized timestamp. Positive and negative totals accumulate separately, and the final endpoints contribute to the value
scale. Missing keys or observations leave empty space in their existing lanes. Each bar series must have at most one row per non-null key, including
rows with null amounts. Multiple series can use the same key. Lines retain source order and repeated rows. A null or unmapped observation ends
the current segment. A segment with one projectable observation draws a normal point marker even when `markers` is off.

Time bars use 80% of the smallest positive spacing between keys in the group, capped at 80% of the usable range. A lone time key starts with
20% of that range. Point bars use 80% of the space between category positions, or 80% of the range for a single category. Band bars use the
scale's existing bandwidth. Groups are centered on their positions and divide their width or height among lanes.

The chart reserves graphical room at automatic time boundaries and at point-scale edges when bars need it. It combines the requests from all
participating plots for each direction of a shared scale. Aligned plots use the same range for bars, lines and axis ticks even when the plots
use different tables or groups. Explicit time boundaries remain at the plot edge. The default plot clip can cut through a bar at that edge.
Set `clip="false"` on an explicit plot to let geometry extend beyond it.

## CSS, responsiveness and CSP

Use CSS for the chart dimensions. Each chart defaults to full available width and a height of `20rem`. The `gap` separates successive plots,
and their weights divide the available plotting space after margins and gaps. Size changes schedule a redraw. Containers with zero area draw no
geometry, and containers too small for the measured axes and gaps leave the plotting area empty. Axis labels are measured using the chart font
and their configured rotation. Parallel axes stack outward and cross-axis label overhang can share the space already reserved at a chart edge.
Long titles and densely spaced labels can still need more room, a shorter format, or fewer ticks.

Variables on the chart inherit through Light DOM. Set them on individual axes or series for local overrides.

```css
.financial-chart {
    --x-chart-axis-color: #596370;
    --x-chart-axis-label-font-size: 12px;
}
.profit {
    --x-chart-serie-color: #9c4a24;
    --x-chart-line-width: 3px;
    --x-chart-marker-radius: 4px;
}
```

Other variables are `--x-chart-serie-opacity` (0 to 1), `--x-chart-bar-radius`, `--x-chart-bar-stroke`, and `--x-chart-bar-stroke-width`.
Length overrides accept nonnegative numbers or `px`. The label size is capped at 64px and other lengths at 100px. The SVG uses XShell theme
colors by default. The chart reads computed custom properties from the configuration elements and copies allowlisted colors and finite values
as SVG presentation attributes. This works under XShell's enforced CSP using the existing stylesheet loader and native SVG DOM methods. Paint
server URLs, executable formatters, and markup input are outside the contract.

Each chart assigns eight theme-aware palette slots in discovery order and repeats the palette for additional series. The same Component keeps
its slot when hidden, reordered, moved to another plot in the same chart, or removed and reinserted. A new Component gets a new assignment,
even if it reuses a name. Moving a series to another chart uses that chart's assignments. The registry uses weak element references.
`--x-chart-serie-color` overrides the default slot color.

Property assignment, `src` changes, composition edits, resizing, ancestor attribute changes, the XShell theme event and system color-scheme changes
schedule a redraw. Use `refresh()` after mutating a DataSet or an options object in place, or after a stylesheet edit without a corresponding
DOM or theme change. The chart disposes observers, scheduled work and SVG on disconnect.

## Rendering and internal extension

The chart discovers mounted Components among the direct children of the chart and its plots, validates their placement and resolves table and
scale scope. It runs series preparation and coordination, finalizes domains and bar range accommodation, then measures axes and allocates plot
rectangles. The chart owns the SVG, clip rectangles and layer order. Series draw in composition order, with axes above them.

Graphical Components register internally with `configuration()` in `chart-context.js`. A series can implement `prepare(serie, context)` to bind
columns, validate its mapping and contribute scale values or request bar coordination. The standard Cartesian binding is reusable. The bars
coordinator owns the lanes, stack totals and positional extents. A series draws into its own group via `draw(serie, context)`, with access to
its plot rectangle, projections and computed styles. Axes provide their own `measure` and `draw` implementations. The public Component contract
controls properties and bindings. The drawing protocol is internal. Mount schedules rediscovery, and unmount removes the registration. An
unregistered or misplaced child produces a composition message until the child mounts correctly or is removed. Each draw rebuilds the SVG groups.

See [ADR-0012](../60-adr/0012-native-svg-charts.md) for the architecture decision.
