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
    <x-chart-serie-bars x-attr:x-scale="'month'" y-scale="amount" x-attr:x-field="'month'" y-field="hardware"></x-chart-serie-bars>
    <x-chart-serie-lines x-attr:x-scale="'month'" y-scale="amount" x-attr:x-field="'month'" y-field="profit" markers></x-chart-serie-lines>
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

Use kebab-case for HTML attributes and camelCase for JavaScript or `x-prop:` bindings. Use presence, `true`, `false` or `0` for boolean attributes.
In X Templates, bind the series' `x-scale` and `x-field` through `x-attr:x-scale` and `x-attr:x-field`, as shown above. The compiler reserves the
`x-` prefix for directives. In plain HTML you can set these two attributes directly.
An omitted boolean starts at its declared default. Removing an observed boolean attribute sets the property to `false` under XShell's Component
conventions. `domain` and `format` accept JSON attribute values or object/array property bindings. `value` is a property binding.

| Component | Properties and defaults |
| --- | --- |
| `x-chart` | `value` object `null`, `src` string `""`, `layout` `vertical`, `gap` 12 CSS pixels. `refresh()` schedules a redraw. |
| `x-chart-plot` | `name` and `table` strings `""`, `weight` 1 (positive), `coordinate` `cartesian`, `clip` and `visible` true. |
| `x-chart-scale` | `name` required, `type` `linear`, `min`, `max`, `domain` null, `reverse` false, `nice` true, `zero` false, `padding` 0.1, `base` 10. |
| `x-chart-axis` | `scale` required, `position` `left`, `label` `""`, `visible`, `line`, `ticks`, `labels` true, `tickCount`, `tickInterval`, `format` null, `labelRotation` 0 degrees. |
| Both series | `name`, `label`, `table` strings `""`, `xScale`, `yScale`, `xField`, `yField` required, `visible` true. The default label comes from the value column, which is X for horizontal bars and Y otherwise. |
| `x-chart-serie-bars` | `orientation` `vertical`, `stack` `""`. For horizontal bars X is the value and Y is the position. |
| `x-chart-serie-lines` | `markers` false. Points are joined with straight segments in row order. |

## Scale domains and axes

- **Linear.** Values and bounds must be finite numbers. `zero` includes zero in automatic bounds. `nice` rounds automatic bounds only. Bars
  also contribute their zero baselines. The empty fallback domain is `[0, 1]`, or `[0, 0]` when `zero` supplies the only value.
- **Point and band.** Categories can be strings, finite numbers or booleans. Observations establish the order by first occurrence across visible
  series. An explicit `domain` fixes order and membership and must contain unique entries. Values outside it have no position. Band padding is a
  fraction in `[0, 1)` of each category's allotted width. Bars and lines use band centers. Point scales place categories from edge to edge, or at
  the middle for a single category. A categorical scale with no categories produces no ticks.
- **Time.** Values and bounds accept `YYYY-MM-DD` interpreted at midnight UTC, ISO date-times with `Z` or a numeric UTC offset, or whole epoch
  milliseconds in JavaScript's Date range. Locale-dependent strings and date-times without an offset are invalid. Equivalent instants share a key.
  The empty fallback domain is the first UTC day of 1970.
- **Logarithmic.** Values and bounds must be finite and strictly positive. `base` must be finite and greater than 1. Automatic ticks use powers
  of the base. The empty fallback is `[1, base]`.

Continuous `domain` takes two ascending boundaries, with equality allowed. Use either `domain` or `min` and/or `max`. When one side is explicit,
the other comes from observations and cannot cross it. Explicit bounds remain exact. A constant continuous domain maps to the range midpoint.
`reverse` swaps the range ends without changing the domain. `nice` and `zero` apply to linear scales. `min` and `max` are for continuous scales.

Axis positions are `top`, `bottom`, `left`, and `right`. An axis uses its referenced scale's domain. Its `tickCount` is a preference from 1 to 100.
`tickInterval` is a positive step in raw linear units or whole milliseconds on a time scale. Interval ticks use multiples measured from zero, and
requests producing more than 200 ticks are rejected. Categories and logarithmic scales use automatic ticks. `format` takes `Intl.NumberFormat`
or `Intl.DateTimeFormat` options for numerical or time labels. The app supplies the language. Time labels default to UTC and accept the Intl
`timeZone` option. Axis labels and titles are inserted as text.

## Grouping and stacking

Bars use a band, point or time position scale and a linear value scale. A plot allocates one lane for each unstacked series or compatible stack
sharing a position scale and orientation. Lanes follow first appearance in the DOM. An identical stack name, orientation and pair of scales share
one lane. Other stacks have separate lanes, even if they reuse an identifier with incompatible scales.

Stacks align by category or normalized timestamp. Positive and negative totals accumulate separately, and the final endpoints contribute to the value
scale. Missing keys or observations leave empty space in their existing lanes. Each bar series must have at most one row per non-null key, including
rows with null amounts. Multiple series can use the same key. Lines retain repeated rows and restart after a missing or unmapped point.

Time bars use 80% of the smallest positive spacing between keys in the group, capped by the plot span. A lone key uses 20% of the plot span.
Bars remain centered on their positions. The plot clip cuts off the portion that extends beyond the bounds, including bars at the first and last
instant of an automatic time domain. To show both bars in full, extend the time domain. `clip="false"` permits series geometry beyond the plot.
A point bar uses 80% of the space between point positions, or 80% of the plot span for a single category.

## CSS, responsiveness and CSP

Use CSS for the chart dimensions. Each chart defaults to full available width and a height of `20rem`. The `gap` separates successive plots,
and their weights divide the available plotting space after margins and gaps. Size changes schedule a redraw. Containers with zero area draw no
geometry. Axis labels are measured using the chart font. Long labels can need more space, fewer ticks or a rotation.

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

Property assignment, `src` changes, composition edits, resizing, ancestor attribute changes, the XShell theme event and system color-scheme changes
schedule a redraw. Use `refresh()` after mutating a DataSet or an options object in place, or after a stylesheet edit without a corresponding
DOM or theme change. The chart disposes observers, scheduled work and SVG on disconnect.

## Rendering and internal extension

The chart reads mounted configuration Components, resolves table and field references, prepares and coordinates series, finalizes scale domains,
measures axes, allocates plot rectangles, projects values and draws the SVG. Each plot's series center around projected coordinates and share an
optional clip rectangle. Axes draw above the data. A later render rebuilds the private groups from current inputs.

Internal graphical Components register a drawing implementation for their host through `configuration()` in `chart-context.js`. A series can
implement `prepare(serie)` for type-specific validation and coordination inputs, then `draw(serie, context)` for its own group. Axes use
`measure(axis, context)` and `draw(axis, context)`. The drawing context includes the group and rectangle, scale projections and relevant
presentation inputs. The chart owns these objects and each draw pass. Registration is removed on unmount. An additional series can use the
existing series contracts and scope rules, provide its own drawing function, and extend the coordinator only if it needs new domain contributions.

See [ADR-0012](../60-adr/0012-native-svg-charts.md) for the architecture decision.
