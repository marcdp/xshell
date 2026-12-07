# Charts

Add `"x-chart": "module:x-chart:latest"` to the consuming module's dependencies. Cookbook examples are under **Charts** in `x-demo`.
XShell resolves `x-chart` and `x-chart-*` Components from the `x-chart` module's `components/` directory using the standard module rules.
The chart's direct Light DOM children define the composition. The chart owns its data, plot layout and one native SVG in its Shadow DOM. Plots
provide graphical regions, scales map values, axes show those mappings, and series draw the observations. Titles and legends reserve layout space.
Grids, references and annotations use plot projections.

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

Visible series contribute observations to the referenced scale domains. Every plot projects the resulting domain into its own range. Vertical layouts
align left and right plot boundaries, using the largest local reservation on each side. Horizontal layouts align top and bottom boundaries the
same way. A chart-level axis along the aligned dimension can sit outside the plots and represent the common range. Across multiple plots, a chart-level
axis in the other dimension needs exactly one participating plot. In that case it draws with that plot's axes. A plot can use any compatible set of
available scales. Hidden plots consume no space and contribute no observations.

Use `coordinate="none"` for a pie, doughnut, or relational plot. Each receives the common weighted layout rectangle and calculates geometry
without positional scales. Use at most one independent-layout series per plot. Do not put local scales, axes, grids, references, coordinate
annotations, crosshairs, navigators, viewports or scale-mode tooltips in a coordinate-independent plot. Shared scale graphics apply only to
participating scale-based plots. Titles, legends, point tooltips and selection work across coordinate systems.

An implicit plot infers `none` from its series. A simple independent chart can contain one series, a tooltip and a legend directly.
Use separate explicit plots to mix Cartesian, polar and independent layouts in one chart.

## Public Component properties

Use the same `scale-x`, `scale-y`, `field-x`, and `field-y` attributes in HTML and X Templates. Use camelCase in JavaScript, for example
`series.fieldY = "profit"`, or bind a reactive field in an X Template with `x-prop:field-y="state.field"`.
Use presence, `true`, `false` or `0` for boolean attributes.
An omitted boolean starts at its declared default. Removing an observed boolean attribute sets the property to `false` under XShell's Component
conventions. `domain` and `format` accept JSON attribute values or object/array property bindings.
The chart's DataSet `value` is property-only. Reference and annotation values accept JSON primitives or plain strings in attributes, as with scale
bounds. For a string category that looks like a number or boolean, use a quoted JSON string, such as `value='"42"'`, or assign the string property.

| Component | Properties and defaults |
| --- | --- |
| `x-chart` | `value` object `null`, `src` string `""`, `layout` `vertical` or `horizontal` (default `vertical`), `gap` 12 CSS pixels. `accessibleLabel` and `accessibleDescription` are strings defaulting to `""`. Methods: `refresh()`, `exportSvg(options?)`, `exportPng(options?)`. |
| `x-chart-plot` | `name` and `table` strings `""`, `weight` 1 (positive), `coordinate` `cartesian`, `polar` or `none` (default `cartesian`), `startAngle` -90 degrees, `sweepAngle` 360 degrees, `clockwise`, `clip` and `visible` true. |
| `x-chart-scale` | `name` required, `type` `linear`, `min`, `max`, `domain` null, `reverse` false, `nice` true, `zero` false, `padding` 0.1, `base` 10. |
| `x-chart-axis` | `scale` required, `position` `left`, `label` `""`, `visible`, `line`, `ticks`, `labels` true, `tickCount`, `tickInterval`, `format` null, `labelRotation` 0 degrees. |
| Bars, lines, areas, scatter and bubbles | `name`, `label`, `table` strings `""`, `scaleX`, `scaleY`, `fieldX`, `fieldY` required, `visible` true. The default label comes from the value column, which is X for horizontal bars and Y otherwise. |
| `x-chart-serie-bars` | `orientation` `vertical`, `stack` `""`. For horizontal bars X is the value and Y is the position. |
| `x-chart-serie-lines` | `markers` false. Points are joined with straight segments in row order. |
| `x-chart-serie-area` | `baseline` number 0, `stack` string `""`, `line` true, `markers` false. |
| `x-chart-serie-scatter` | Uses the common Cartesian series properties. |
| `x-chart-serie-bubble` | `fieldSize` string required, `sizeMin` and `sizeMax` numbers `null`. Attributes are `field-size`, `size-min` and `size-max`. |
| Financial and statistical series | `name`, `label`, `table` strings default to `""`. `scaleX` and `scaleY` are required strings. `visible` defaults to true. |
| `x-chart-serie-candlestick` | Required column names `fieldX`, `fieldOpen`, `fieldHigh`, `fieldLow`, `fieldClose`. The default label comes from the close column. |
| `x-chart-serie-ohlc` | Same field bindings as candlesticks. |
| `x-chart-serie-range-area` | Required column names `fieldX`, `fieldLow`, `fieldHigh`. `line` defaults to true and `markers` to false. The default label comes from the high column. |
| `x-chart-serie-boxplot` | Required column names `fieldX`, `fieldLow`, `fieldQ1`, `fieldMedian`, `fieldQ3`, `fieldHigh`. The default label comes from the median column. |
| `x-chart-serie-histogram` | Required column names `fieldFrom`, `fieldTo`, `fieldValue`. The default label comes from the magnitude column. |
| Radial series | `name`, `label`, `table` strings `""`, `fieldCategory` and `fieldValue` strings required, `startAngle` number -90°, `clockwise` and `visible` true, `hiddenCategories` array `[]`. Attributes include `field-category`, `field-value`, `start-angle`, and `hidden-categories`. |
| `x-chart-serie-pie` | Uses the common radial series properties. |
| `x-chart-serie-doughnut` | Adds `innerRadius` (`inner-radius`), number 0.6 in `[0, 1)`. Zero draws pie geometry. |
| `x-chart-title` | `subtitle` string `""`, `position` string `top` (`top`, `bottom`), `align` string `center`, `visible` boolean true. |
| `x-chart-legend` | `position` string `bottom` (`top`, `bottom`, `left`, `right`), `align` string `center`, `direction` string `auto` (`auto`, `horizontal`, `vertical`), `visible` and `showHidden` booleans true, `interactive` boolean false. |
| `x-chart-grid` | `scale` string required, `dimension` string required (`x`, `y`), `tickCount` integer null, `tickInterval` number null, `visible` boolean true. |
| `x-chart-reference-line` | `scale` string required, `dimension` string required (`x`, `y`), `value` any required, `label` string `""`, `labelAlign` string `end`, `layer` string `foreground`, `visible` boolean true. |
| `x-chart-reference-area` | `scale` string required, `dimension` string required (`x`, `y`), `from` and `to` any required, `label` string `""`, `labelAlign` string `center`, `layer` string `background`, `visible` boolean true. |
| `x-chart-annotation` | `scaleX` and `scaleY` strings required, `valueX` and `valueY` any required, `offsetX` number 8, `offsetY` number -8, `align` string `start`, `leader`, `marker` and `visible` booleans true. |

`align` and `labelAlign` accept `start`, `center`, and `end`. Reference layers accept `background` and `foreground`. The six presentation Components
expose properties and attributes through their inline contracts.

### Component inventory and compatibility

The `x-chart` module supplies 40 Components. In addition to the 22 series listed below, the public inventory is:

| Scope | Components | Compatibility |
| --- | --- | --- |
| Composition | `x-chart`, `x-chart-plot`, `x-chart-scale` | Cartesian is the default explicit plot. Polar needs an explicit plot. An independent plot has one independent series and no positional scales. |
| Cartesian positioning | `x-chart-axis`, `x-chart-grid`, `x-chart-reference-line`, `x-chart-reference-area`, `x-chart-annotation` | Use local or compatible shared scales. Annotations belong to their plot (or to an implicit plot). |
| Polar positioning | `x-chart-polar-axis`, `x-chart-polar-grid` | Polar plots only. Use `angle` or `radius`; a gauge has an angle only. Polar reference lines and areas use the ordinary reference Components with `angle` or `radius`. |
| Navigation | `x-chart-viewport`, `x-chart-navigator` | Cartesian only. One viewport per scale identity, at most one navigable viewport per dimension per plot. A navigator must reference a viewport on the same scale and dimension. |
| Presentation | `x-chart-title`, `x-chart-legend`, `x-chart-color-legend` | Chart or plot. Numerical color legends target an unambiguously named heatmap, not a positioning scale. |
| Interaction | `x-chart-tooltip`, `x-chart-crosshair`, `x-chart-selection` | Point tooltips and selection apply across families. Scale tooltips and crosshairs require a compatible positional scale and dimension. A plot's tooltip overrides the chart tooltip locally; chart and plot selections cannot be combined. |

Chart-level scales can serve multiple compatible plots, but a scale cannot be both Cartesian and polar, or both angle and radius. A shared
Cartesian axis has to align across the participants or belong to one participating plot. Independent plots can still participate in shared
chart-level point interaction, selection, legend, and export.

### Series scales and capabilities

Each name is the suffix of `x-chart-serie-…`. “Positional interaction” means scale tooltips and crosshairs, subject to the representative
coordinate, scale match policy and effective domain. “Graphical interaction” includes point tooltips, selection and keyboard traversal when
enabled and when an observation has eligible geometry. All 22 series support graphical interaction, interactive legends and both export
formats. Pie and doughnut legends toggle categories; other series legends toggle the series. Only Cartesian series participate in viewports.

| Suffix | Plots | Allowed positioning scales | Positional interaction | Cartesian viewport | Additional encoding or source |
| --- | --- | --- | --- | --- | --- |
| `bars` | Cartesian | Position: point, band, time; value: linear | X and Y | Yes | Group/stack lanes; horizontal swaps position and value |
| `lines` | Cartesian | Any compatible X/Y scale | X and Y | Yes | Optional markers |
| `area` | Cartesian | X: linear, time, point, band; Y: linear | X and Y | Yes | Ordinary or signed stack |
| `scatter` | Cartesian | Any compatible X/Y scale | X and Y | Yes | — |
| `bubble` | Cartesian | Any compatible X/Y scale | X and Y | Yes | Numerical marker size (not a color scale) |
| `candlestick` | Cartesian | X: time, point, band; Y: linear, logarithmic | X and close | Yes | Open, high, low, close; direction paint |
| `ohlc` | Cartesian | X: time, point, band; Y: linear, logarithmic | X and close | Yes | Open, high, low, close; direction paint |
| `range-area` | Cartesian | X: linear, time, point, band; Y: linear, logarithmic | X and interval midpoint | Yes | Authored low/high |
| `boxplot` | Cartesian | X: time, point, band; Y: linear, logarithmic | X and median | Yes | Authored quartiles and whiskers |
| `histogram` | Cartesian | X/Y: linear | Bin midpoint and magnitude | Yes | Authored intervals |
| `heatmap` | Cartesian | X/Y: band | X and Y | Yes | Numerical color field and color legend |
| `radar` | Polar | Angle: point, band; radius: linear, logarithmic | Angle and radius | No | Optional markers and area fill |
| `polar-bars` | Polar | Angle: band; radius: linear | Angle and radius | No | — |
| `polar-scatter` | Polar | Angle: linear, time, point, band; radius: linear, logarithmic | Angle and radius | No | — |
| `gauge` | Polar | Angle: explicit bounded linear or logarithmic | Angle only | No | One valid observation; partial sweep |
| `pie` | Independent | None | No | No | One category field and magnitude |
| `doughnut` | Independent | None | No | No | One category field and magnitude |
| `treemap` | Independent | None | No | No | Weighted hierarchy, one source table |
| `sunburst` | Independent | None | No | No | Weighted hierarchy, one source table |
| `tree` | Independent | None | No | No | Unweighted hierarchy, one source table |
| `sankey` | Independent | None | No | No | Weighted directed acyclic graph; node and edge tables |
| `network` | Independent | None | No | No | Node and edge tables; circular or fixed layout |

“Any compatible X/Y scale” means linear, logarithmic, time, point or band; the bound source values still have to match the scale's rules.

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
On a full-domain plot, a non-finite projection produces a chart error. Restricted viewports clip geometry before projecting extreme coordinates.

Axis positions are `top`, `bottom`, `left`, and `right`. An axis uses its referenced scale's domain. Its `tickCount` is a preference from 1 to 100.
`tickInterval` is a positive step in raw linear units or whole milliseconds on a time scale. Interval ticks use multiples measured from zero, and
requests producing more than 200 ticks are rejected. Automatic time ticks select a UTC interval based on the visible domain and preferred count.
They align to millisecond or clock boundaries for short spans, to midnight or Mondays for days and weeks, and to the first day of calendar
months, quarters, or years for longer spans. Calendar steps follow actual month lengths and leap years. The time domain represents instants.
`format` takes `Intl.NumberFormat` or `Intl.DateTimeFormat` options for labels. The app supplies the language. The `timeZone` option changes
the display of labels, while the tick positions continue to follow the UTC calendar. By default, numerical axes choose precision from the tick spacing
and increase it when labels would repeat. Extremely large or small ticks and very fine spacing use locale-aware scientific notation. Explicit
`Intl.NumberFormat` options take precedence, including when rounding yields repeated labels. Axis labels and titles are inserted as text.

## Grouping and stacking

Bars use a band, point or time position scale and a linear value scale. A plot allocates one lane for each unstacked series or compatible stack
sharing a position scale and orientation. Lanes follow first appearance in the DOM. An identical stack name, orientation and pair of scales share
one lane. Other stacks have separate lanes, even if they reuse an identifier with incompatible scales.

Stacks align by category or normalized timestamp. Positive and negative totals accumulate separately, and the final endpoints contribute to the value
scale. Missing keys or observations leave empty space in their existing lanes. Each bar series must have at most one row per non-null key,
including rows with null amounts. Multiple series can use the same key. Lines retain source order and repeated rows. A null or unmapped observation ends
the current segment. A segment with one projectable observation draws a normal point marker even when `markers` is off.

An observation excluded by either explicit categorical domain contributes to neither scale. An incomplete observation can contribute an available
category, preserving its position. Numerical and temporal coordinates contribute only from paired observations. Complete observations beyond explicit
continuous bounds still participate in the other scale's automatic domain. Those points can define a line segment that crosses into the plot.
The mathematical domains are independent of graphical clipping, and observations remain in their original DataSet and row order.

Time bars use 80% of the smallest positive spacing between keys in the group, capped at 80% of the usable range. A lone time key starts with
20% of that range. Point bars use 80% of the space between category positions, or 80% of the range for a single category. Band bars use the
scale's existing bandwidth. Groups are centered on their positions and divide their width or height among lanes.

The chart reserves graphical room at automatic time boundaries and at point-scale edges when bars need it. It combines the requests from all
participating plots for each direction of a shared scale. Aligned plots use the same range for bars, lines and axis ticks even when the plots
use different tables or groups. Explicit time boundaries remain at the plot edge. The default plot clip can cut through a bar at that edge.
Set `clip="false"` on an explicit plot to let geometry extend beyond it.

### Areas

Areas support linear, time, point and band X scales with a linear Y scale. An ordinary area fills between its upper boundary and a finite
`baseline`, which contributes to automatic Y bounds. Explicit bounds remain exact, and the plot clips the fill at its edges by default.
Straight segments follow source order. A null value or excluded category ends the segment. An isolated observation draws a marker
even with `markers="false"`. Set `line="false"` to hide the upper boundary, or enable `markers` for all observations.

Stacked areas use a zero baseline. Visible members with the same stack name and resolved X and Y scales within a plot accumulate in series
order. The coordinator matches parsed positional values, including equivalent time instants across tables, and rejects duplicate non-null
positions within a member. Positive and negative amounts accumulate independently. The cumulative
endpoints contribute to automatic Y bounds.
Bar stacks and area stacks have independent totals.

A stack has a drawable boundary at a key only when every visible member has a valid observation there. A null amount or a key absent from
another member's table leaves a gap for the entire stack. Stacks draw in common numeric, temporal or categorical order, with breaks at incomplete
keys and empty explicit categories. A row with no X has no stack key. Source order still determines keyboard order and row indexes. Sign crossings
split the fill using graphical breakpoints. Tooltips, events and selection report the original contribution.

An area stack places zero observations on the rendered boundary of the preceding nonzero contribution in the same complete run.
At the start of a run it uses the next nonzero contribution's sign. An isolated zero or an all-zero run uses the positive boundary.
Consecutive zeros follow the same rule, and incomplete positions break the lookup. Markers, proximity hits, focus and selection
use that boundary while the source observation remains zero. Bars keep their zero contributions on the positive boundary.

### Scatter and bubbles

Scatter and bubble series support linear, logarithmic, time, point and band scales on either axis. Each valid row remains independent, including
coincident points. Later rows draw above earlier rows. Missing or excluded coordinates produce no circle. Scatter supports exact and nearest-point
hits. Bubbles use exact circle hits. Both participate in shared-scale tooltips, crosshairs and keyboard navigation.

A bubble's `fieldSize` binds to finite nonnegative numbers. Null sizes omit the observation. The size domain is local to the series,
with an automatic lower bound of zero and an automatic upper bound equal to the largest eligible magnitude or the explicit lower bound,
whichever is larger. Both authored bounds must be finite and nonnegative, with `sizeMax >= sizeMin`. Equal positive bounds use the maximum
graphical radius. An all-zero domain uses the minimum graphical radius.

The radius is the square root of the interpolated squared minimum and maximum graphical radii. Size is clamped to the domain for sizing,
while tooltips and events retain the original value. A zero-radius observation can match a positional scale and has no pointer hit, keyboard
position or selection indicator. Magnitudes never extend the positional domains. Extend explicit X or Y bounds to leave room for bubbles.
Use the same authored size bounds and CSS radii to compare sizes across series.

### Pie and doughnut

Categories are strings, finite numbers or booleans. Primitive type is part of the identity, so `1` and `"1"` are distinct. Rows with a null
category or value produce no sector or legend item. Duplicate non-null categories and negative or non-finite values are errors. Positive
visible values divide the circle proportionally in source row order. Zero values can have legend entries and have no hit area, keyboard
position or selection indicator. A wholly empty, zero-valued or hidden distribution draws no sectors.

Angles use degrees with zero pointing right. The default -90 starts at the top. Set `clockwise="false"` to reverse the sweep. The smaller
plot dimension, minus padding on both sides, determines the diameter. Doughnut sectors use their inner and outer arcs to preserve the hole,
including on full rings. Point hits must lie within the circular or annular sector. The starting edge belongs to each sector and the ending edge
belongs to the next sector. The center of a pie belongs to the first drawable sector. A doughnut hole and positions outside the radius clear
point activity. A focused or selected sector uses an outline. Its tooltip shows the category, original amount and locale-formatted share of
the current visible distribution.

Set `hidden-categories='["Other"]'`, assign `series.hiddenCategories = ["Other"]`, or bind `x-prop:hidden-categories="state.hidden"`.
Replace the array to update it. An interactive category entry changes this property and recomputes the remaining proportions. The series'
`visible` property controls the whole distribution. When it is false, category entries are disabled and can be omitted with `show-hidden="false"`.

### Financial and statistical series

These series bind several source fields to a positioning scale. Use kebab-case attributes such as `field-open`, `field-q1` and `field-from`.
Their contracts use the column names above. All required fields must be present and non-null for a row to yield an observation. A non-null
numerical field must be finite and compatible with declared column metadata, including integer declarations. Invalid values or relationships
report the offending row. Categories excluded by an explicit positional domain contribute no geometry or extrema.

| Series | X scales | Y scales | Source requirements |
| --- | --- | --- | --- |
| Candlestick and OHLC | Time, point, band | Linear, logarithmic | `low <= high`. Open and close lie within those bounds. Each normalized position is unique within the series. |
| Range area | Linear, time, point, band | Linear, logarithmic | `low <= high`. Repeated positions are allowed. |
| Boxplot | Time, point, band | Linear, logarithmic | `low <= q1 <= median <= q3 <= high`. Each normalized position is unique within the series. |
| Histogram | Linear | Linear | `from < to`, `value >= 0`. Bins within a series may touch or have gaps. Overlap is allowed across distinct series. |

Prices, boundaries and summaries on logarithmic scales must be positive. Linear scales accept negative prices, ranges and summaries.
Financial, range and boxplot series contribute their low/high extrema without requesting a zero baseline. They respect authored scale
boundaries and scale rounding. A boxplot's low and high fields are the whisker endpoints supplied by the DataSet. Use an independent
scatter series for authored outliers.

A candlestick uses a wick and a body. Rising bodies have a hollow outline, falling bodies have a filled body, and equal opening and
closing prices produce a horizontal doji. OHLC uses a high-to-low stem and opening and closing ticks, always drawn to the graphical
left and right respectively. Direction is determined by comparing close with open, so reversing Y preserves the direction paint.
Constant-price rows retain a horizontal indication. A boxplot uses whiskers and caps, a Q1�Q3 box, and a median stroke. A collapsed
box is indicated by its median stroke.

Financial marks and boxplots on band and point scales use the available band or point spacing multiplied by the configured width
ratio. On time scales the ratio multiplies the smallest adjacent spacing between distinct eligible positions, capped at the full
domain span. For a single position the starting width is one quarter of that span. Time marks keep this mathematical width as
the viewport changes. The chart merges accommodation requests from these marks and bars in the same resolved scale and dimension.
Full time projections can accommodate automatic edges. Restricted time windows retain the exact viewport edges and clip crossing
marks. The widths are independent of bar lanes, and financial series or boxplots using the same positions can overlay in drawing order.

Range areas draw a band between lower and upper boundaries in source order. Null or missing rows split the band into runs. A repeated X
or a change in X direction starts a new fill contour. Boundary lines can follow both limits and markers indicate the source endpoints,
including a single marker for equal endpoints. A lone unequal range has a vertical indication when lines are enabled. Clipping follows the
final projection, including logarithmic interpolation and categorical filtering.

Histograms use the actual interval boundaries for the horizontal extent and the authored magnitude above zero for the height.
Automatic domains include all bin boundaries and zero on Y. A partially visible bin retains its source bounds and original height.
Zero bins remain available for scale matching and receive no positive-height rectangle. Counts are directly comparable for equal-width
bins. Supply precomputed frequency density for unequal-width bins when area should represent frequency. The DataSet supplies the bins
and their magnitudes, with no binning, aggregation or normalization performed by the chart.

```html
<x-chart src="dataset:x-demo:chart-market">
    <x-chart-scale name="timeline" type="time"></x-chart-scale>
    <x-chart-scale name="price"></x-chart-scale>
    <x-chart-axis scale="timeline" position="bottom"></x-chart-axis>
    <x-chart-axis scale="price" label="EUR"></x-chart-axis>
    <x-chart-serie-candlestick scale-x="timeline" scale-y="price"
        field-x="date" field-open="open" field-high="high" field-low="low" field-close="close"></x-chart-serie-candlestick>
    <x-chart-tooltip></x-chart-tooltip>
    <x-chart-selection></x-chart-selection>
</x-chart>
```

## Polar plots

Use an explicit `<x-chart-plot coordinate="polar">` to position source data by angle and radius. Cartesian plots use X and Y.
Pie and doughnut plots use `coordinate="none"` and divide a circle into proportions. One chart can host all three coordinate systems.

A polar plot accepts finite `start-angle` and a `sweep-angle` in `(0, 360]`, in degrees. Graphical right is zero and the default
start of -90 degrees faces up. `clockwise="false"` reverses graphical progression independently of a scale's `reverse` property.
The circle stays centered in the allocated rectangle and reserves space for measured labels and polar padding.

The regular `x-chart-scale` supplies shared or local mathematical domains. Angular point positions are distinct and evenly spaced
around a full circle. For a partial sweep, they span the interval, with one category centered. Band scales divide the sweep into
equal slots and retain band padding. Linear and time scales map continuously across the sweep. The full-circle seam inverts to
the directed origin, the upper boundary for a reversed scale. A direct hit retains the original coordinate at either boundary.
The center has no pointer-derived angle. Radius supports nonnegative linear scales and strictly positive logarithmic scales.
A shared scale can serve Cartesian positioning, angle, or radius. Its participating plots can have different graphical frames.

| Component | Properties and semantics |
| --- | --- |
| `x-chart-polar-axis` | `scale` and `dimension` (`angle` or `radius`) required. `label` defaults to empty. `visible`, `line`, `ticks`, and `labels` default to true. `tickCount`, `tickInterval`, and Intl `format` default to null. A radial `angle` defaults to zero relative to the directed origin. Directions outside a partial sweep are omitted. |
| `x-chart-polar-grid` | `scale` and `dimension` required. `shape` defaults to `circle`. A radial `polygon` grid requires a complete sweep and an `angleScale` with at least three categories. `tickCount` and `tickInterval` default to null. `visible` defaults to true. |
| Polar series | `name`, `label`, `table` are optional strings, `visible` defaults to true. Radar, polar bars and polar scatter require `scaleAngle`, `scaleRadius`, `fieldAngle` and `fieldRadius`. |
| `x-chart-serie-radar` | Point or band angle and linear or logarithmic radius. `fill` and `line` default to true and `markers` to false. |
| `x-chart-serie-polar-bars` | Band angle and linear radius. Bars use angular slots and contribute a radial zero baseline subject to explicit boundaries. |
| `x-chart-serie-polar-scatter` | Point, band, linear or time angle and linear or logarithmic radius. Coincident observations retain their source identities. |
| `x-chart-serie-gauge` | Requires `scaleAngle` and `fieldValue`. `track`, `needle` and `showValue` default to true. The scale must have explicit linear or logarithmic bounds. |

Shared polar axes draw inside each participating plot. Cartesian and polar grids both use explicit ticks first, then visible matching local axes,
visible matching shared axes, or default ticks. Matching means the same resolved scale and dimension. At the winning scope, incompatible tick
settings are an error; an explicit grid setting resolves the ambiguity. Compatible inheritance reuses the axis's exact tick values. Angular grids draw spokes. Radial grids draw circles, arcs or polygons. Reference lines and areas accept
`angle` and `radius` and draw spokes, rings, sectors or annuli. Categorical angular areas include the selected category slots.
Continuous intervals are clipped in ascending mathematical order. Reference graphics contribute no domain values.

Radar connects vertices in category-domain order and reports observations in source order. A fill requires a full circle,
three or more categories, and a valid vertex for each. Missing categories break runs. Partial sweeps use open runs. An isolated
observation needs a visible marker for graphical hits. Polar bars use sectors or annuli and retain zero magnitudes for scale
matching. Out-of-domain scatter points retain their records for matching in another eligible dimension.

A gauge occupies its own partial-sweep plot and has no radial consumers. It accepts at most one valid value. Progress follows
the mathematical minimum through the value. The optional track is decorative. Missing and out-of-domain values leave the track
available. Progress and the needle can activate the source row. Value text uses the chart locale.

Polar series use the authored `clip` setting and circle or sector clips. Guides and interaction overlays use the same frame.
Point events keep the existing descriptor envelope and source values, with `angle` and `radius` for two-dimensional series and
`value` for a gauge. Tooltips and crosshairs accept `angle` and `radius`. Non-snapped crosshairs invert the pointer, and
shared crosshairs draw independent spokes or rings from the synchronized mathematical value. Viewports, navigators and
coordinate annotations remain Cartesian. Continuous angular snapping and default nearest matching compare CSS-pixel distances. Uniform scale,
rotation and reflection can use angular neighbors; skew or non-uniform transforms scan all eligible indexed angular coordinates. An explicit
matching tolerance stays in mathematical units. Exact hits, canonical seam inversion and partial-sweep restrictions are unchanged.
General polar navigation and explicit seam-crossing intervals are deferred.

## Hierarchical and network series

These series use ordinary named DataSet tables. They occupy `coordinate="none"` plots, including sunburst: its angles are calculated proportions,
not an angular scale. Put at most one independent-layout series in each plot. All five accept optional string `name`, `label`, `table` and
`fieldLabel` (defaults: empty), required string `fieldId`, and booleans `visible` and `labels` (both default to true).
The table defaults to the plot's table or the DataSet's first table. When a label binding or value is missing or null, the identifier supplies the
plain-text graphical label. HTML attributes use kebab-case.

| Component | Additional properties |
| --- | --- |
| `x-chart-serie-treemap` | Required string `fieldParent` and `fieldValue`; nullable integer `maxDepth` (default null, no limit). |
| `x-chart-serie-sunburst` | Required string `fieldParent` and `fieldValue`; `maxDepth` as above; finite `startAngle` (default −90°), boolean `clockwise` (true), numeric `innerRadius` in [0, 1) (0.15). |
| `x-chart-serie-tree` | Required string `fieldParent`; `maxDepth` as above; `orientation` is `vertical` (default) or `horizontal`. No magnitude field. |
| `x-chart-serie-sankey` | Required strings `edgeTable`, `fieldSource`, `fieldTarget`, `fieldValue`; `orientation` is `horizontal` (default) or `vertical`. |
| `x-chart-serie-network` | Required strings `edgeTable`, `fieldSource`, `fieldTarget`; boolean `directed` (false); `layout` is `circle` (default) or `fixed`. Strings `fieldX` and `fieldY` default to empty and are required for fixed positioning. |

### Hierarchical source rows

One row describes a node and, except at a root, its parent. IDs must be unique nonempty strings or finite numbers. ID comparisons preserve
primitive type: the number `1` and string `"1"` identify different nodes. Null or missing parents create authored roots at depth zero,
including in a forest with several roots. A non-null parent must exist in the table. Self-parenting and cycles are errors. Deep trees are
traversed iteratively; no synthetic root participates in focus, selection or publication.

```json
{"tables":[{"name":"organization","rows":[
    {"id":"company","name":"Company"},
    {"id":"platform","parent":"company","name":"Platform","amount":45},
    {"id":"operations","parent":"company","name":"Operations","amount":20}
]}]}
```

```html
<x-chart src="dataset:x-demo:chart-hierarchy">
    <x-chart-serie-treemap table="organization" field-id="id" field-parent="parent" field-label="name"
        field-value="amount"></x-chart-serie-treemap>
    <x-chart-tooltip></x-chart-tooltip>
</x-chart>
```

For treemap and sunburst, leaf values are required finite nonnegative numbers. Internal values must be missing or null: their graphical
weights come only from descendants. Zero-valued leaves get no area or sector. Empty tables and all-zero hierarchies draw no magnitude
geometry. Subtree sums use weights scaled by their largest magnitude, avoiding overflow in proportional geometry. At extreme ratios,
positive shares can be too small to represent graphically. Derived totals that overflow display **Outside the numerical range** rather than
Infinity or a clamped finite value. Derived totals, parent shares and hierarchy shares stay out of public source values.
Depth limits are nonnegative; they do not change totals. The last visible internal mark keeps its original source identity.

- **Treemap** uses deterministic slice-and-dice: subdivide the longer side in source order, in proportion to each sibling's subtree weight.
  Multiple roots divide the outer rectangle. Padding, gaps and the parent header are cosmetic and reduce drawable space after proportional
  division. Child rectangles paint above their parents; exposed parent areas can be hit, but visible descendants win where they cover a parent.
- **Sunburst** places roots in the innermost ring, divides angles in proportion to subtree weights and uses equal radial thickness per visible
  depth. Each child span stays inside its parent's span. The hole is not a hit target. The origin and direction affect geometry only.
- **Tree** lays out roots at the top or left, places visible leaves in ordered slots, and centers each internal node between its first and last
  child positions. Circles shrink in dense layouts. Connectors meet node boundaries and are not separate observations.

### Node and edge tables

For Sankey and network, `table` and `edgeTable` must resolve to two different tables in the same DataSet. Node IDs follow the same rules as
hierarchy IDs. The source and target bindings independently resolve typed IDs. Each edge row remains a distinct observation, including
parallel and reciprocal rows; neither series supports self-links. There is no separate DataSet load or graph schema.

```json
{"tables":[
    {"name":"nodes","rows":[{"id":"api","name":"API"},{"id":"store","name":"Store"}]},
    {"name":"flows","rows":[{"source":"api","target":"store","amount":25}]}
]}
```

**Sankey** requires a directed acyclic graph and a finite nonnegative magnitude per edge. A node is assigned its longest predecessor
depth; nodes within each stage follow source-table order. Its size represents the greater of its incoming and outgoing totals; unequal
flows leave unused attachment space. One normalized ratio controls thickness throughout the diagram. Parallel flows keep separate
attachment offsets and filled cubic ribbons. Zero-width flows and nodes without positive drawable flow have no hit target. There are no
invented balancing flows, and crossings are not optimized.

**Network** accepts cycles, disconnected groups and isolated nodes. Circle layout follows source-node order and centers a single node.
Fixed layout maps finite coordinates in [0, 1] into the available graphical rectangle without mathematical scales. Coincident authored
positions are permitted. Parallel and reciprocal edges use separate quadratic offsets where room permits; arrowheads follow the target
tangent in directed mode, with no external SVG resources. Edges have no weight binding.

### Interaction and presentation

Point tooltips, events, selection, focus and legends reuse the chart controls. A relational observation adds optional `kind: "node"` or
`kind: "edge"` to the ordinary descriptor. Its `table` and `rowIndex` refer to the authentic source table and index, so a node and edge at index
zero can both be selected in one series. Programmatic selection still uses `plot`, `series`, `table` and `rowIndex`. Source replacement and
reordering follow the ordinary invalidation rules; hiding a mark or limiting its depth can clear its selection. Keyboard navigation follows source
node order, then source edge order, omitting marks without visible anchors. No new keyboard widget or relationship-selection state is introduced.

Tooltips use source values and clearly labeled derived rows: hierarchy parent, bounded path, total and shares; incoming and outgoing Sankey
totals; and labeled edge endpoints. Private link references, derived metadata and geometry are never published in descriptor snapshots.
Rectangles and sectors use exact hits, circles take precedence over edges, and filled ribbons use the native SVG fill test. The painted ribbon
wins an overlapping hit according to draw order. Network edges test painted strokes and arrow fills directly, then use an 8 CSS-pixel proximity tolerance and bounded quadratic subdivision
(normally within 0.25 CSS px; depth is capped for extreme transforms). All hits are limited to the plot.

Default hierarchy colors follow the authored roots in a forest, or the children of a single root (and the root itself). Descendants inherit
their branch's color. Networks assign a stable category slot per node ID; Sankey ribbons use source-node color and network edges are neutral.
Surviving IDs keep their slots through data, theme and depth changes. The per-Component map retains only the latest prepared IDs, reusing
the existing weak registry; the finite palette repeats if necessary. Series-color overrides and ordinary interactive series legends still
apply. Dense or small marks omit labels when text cannot fit. Labels and IDs are data only; no authored link or resource attributes are emitted.

The Cookbook **Hierarchies** and **Flows and networks** examples show the five series, depth and layout changes, and source event snapshots.
**Operational dashboard** combines scale-limited activity, heatmap color encoding, polar plots, a doughnut and a treemap in one SVG. Cartesian
viewport changes do not change the relational geometry. Drill-down, graph editing, force simulation, automatic adjacent-node highlighting and
large-graph virtualization are not supported.

## Heatmaps and color legends

`x-chart-serie-heatmap` uses the ordinary Cartesian series properties and adds required `fieldValue` and optional
`colorMin` and `colorMax` (both null by default). Both positional scales must be band scales. Category pairs are unique within
the series. Missing values leave gaps and valid zero or negative values receive colors. The observation envelope includes
`x`, `y` and `value`. Only the positional fields contribute to those domains or enter scale matching.

The series derives bounds from all eligible values or explicit limits. With just one explicit limit, the other uses the
eligible extrema, subject to the supplied bound. Values outside the color domain use endpoint colors. A constant domain uses
the midpoint color. Category viewports filter cells while retaining the full-series color domain. Validated colors are
resolved in the browser and interpolated as sRGB channels with alpha. Tooltip symbols carry the actual color of the cell.

`x-chart-color-legend` requires `series`, a named color-encoded series in the owning plot or an unambiguous series in the chart.
`position` defaults to `right` and accepts the four Cartesian sides. `label` defaults to empty, `tickCount` and Intl `format` to null,
and `visible` to true. It consumes the resolved mapping and displays numerical swatches. Constant domains use one swatch and one
value. Hidden and empty series reserve no space. Outward layout order is axis, navigator, color legend, ordinary legend, title.
Continuous interval heatmaps, shared public color scales and interactive color filtering remain deferred.

The Cookbook includes **Radar comparison**, **Polar charts**, **Gauges**, **Heatmaps**, and the mixed-coordinate **Operational
dashboard**. They use authored synthetic DataSets.

## Titles, legends and layout

A direct chart child applies to the whole chart. A title or legend inside a plot applies to that plot. Titles read descendant Light DOM text, collapse
whitespace runs to single spaces and trim the result. Subtitles use the same normalization. For reactive text, use
`<x-chart-title x-text="state.chartTitle"></x-chart-title>`.

Legends follow series Light DOM order. Cartesian series supply a label and symbol, with explicit labels taking precedence over the value column's
label and name. Radial series have one entry per eligible category in source order. Symbols share resolved paint with their marks. Hidden series
and categories in visible plots are muted by default. Set `show-hidden="false"` to omit them. Chart legends include entries from visible plots.

On each side, axes sit closest to the plot, followed by navigators, legends and titles. Participants of the same kind stack in Light DOM order within their
scope. Chart reservations surround plot reservations. Chart titles remain available when all explicit plots are hidden. Hidden and empty participants
reserve zero space. With `direction="auto"`, top and bottom
legends wrap horizontally and side legends arrange entries vertically. Alignment runs left to right on horizontal sides and top to bottom on
vertical sides. Local reservations in the aligned dimension use the largest inset across plots, so shared scales keep identical pixel mappings.

The layout measures axes, then side legends, then horizontal participants with the remaining width. Plot weights divide the plotting space left
after reservations and gaps. Long title and legend text uses an ellipsis where it fits. A side legend can use up to 40% of its available width.
A top or bottom legend measures within 40% of its available height. Trailing legend rows that exceed available height are omitted. A container
with insufficient plotting space leaves the SVG geometry empty. Axis labels and dense annotations may still need shorter text or more space.

## Grids, references and annotations

These graphics consume finalized scale domains and projections. Only visible series and scale configuration set domains. Grid and reference
dimensions describe the scale, so `x` draws a vertical guide and `y` a horizontal guide. Plot-level graphics can use scales local to their plot
or shared by the chart. Chart-level grids and references must use chart-level scales. In a chart with explicit plots, they render wherever a visible
series or axis uses that scale in the requested dimension. When a single plot is visible, a matching chart axis can also establish participation.
An implicit plot already owns its chart-level graphics. Each copy uses the plot's actual projection and clip, including when the series clip is
disabled. Shared graphics leave gaps clear and shared reference labels repeat in each applicable plot.

- **Grid.** Explicit tick settings take precedence and use the same rules as axis ticks, including calendar-aware defaults for time. Otherwise the grid
  reuses the calculated tick values of a matching visible plot axis, then a matching visible chart axis. Without a match it uses default scale ticks.
  Matching axes use the same scale and dimension. Conflicting tick settings at the selected scope require explicit grid settings.
- **Reference line.** The value follows the named scale's numerical, time or categorical rules. A valid value outside its mathematical domain or
  an absent category draws nothing, even when the projection has extra room for bars. Labels align along the line from left to right or top to bottom.
- **Reference area.** Linear, time and logarithmic intervals use the intersection with the mathematical domain. Either endpoint order is supported.
  Categories must both exist in the domain. Band intervals extend to the outer padded edges of the two bands and include intervening positions.
  Equal band endpoints highlight one band. Point intervals run between category centers. Empty and zero-width intervals draw nothing.
- **Annotation.** An annotation uses two scale values as an anchor. It can be a child of a plot or of a chart with an implicit plot. The Light DOM
  text uses the same whitespace normalization as titles. Positive offsets move right or down in CSS pixels. The leader joins the anchor to the
  text alignment point, and the marker indicates the anchor. An anchor outside either domain draws nothing. Annotation text can be clipped at a plot edge.

Invalid scale references, scale values and enumeration settings produce descriptive configuration errors. Reference line and area labels use plain
text and are kept within the plot when they fit. Layers draw from back to front as background references, grids, series, foreground references,
axes and annotations. Within a layer, drawings follow Light DOM order, including shared and plot-local graphics. Titles and legends draw outside
the plot clips.

## Viewports and navigators

A scale's **full domain** comes from authored boundaries and the contributions of its visible series across the original DataSets.
The **viewport domain** is the visible part of that full domain. The chart projects the viewport into its plot rectangle, then applies
any graphical range accommodation. Zooming or panning preserves the authored scale bounds, source rows, orthogonal domains, stack totals,
and bubble size domains. Axis and grid ticks use the viewport domain, with existing calendar and numerical formatting. References and
annotations are visible only where their scale coordinates or intervals intersect the viewport.

| Component | Properties and methods |
| --- | --- |
| `x-chart-viewport` | `scale` string required, `dimension` required (`x` or `y`), `value` array or `null`, `zoom` and `pan` true, `wheel` false, `minSpan` number or `null`, `enabled` true. `reset()` sets `value` to `null`. |
| `x-chart-navigator` | `scale` string and `dimension` required. `position` defaults to `bottom`. X navigators use `top` or `bottom`, and Y navigators use `left` or `right`. `visible` defaults to true. |

Use `value` in JavaScript, a JSON attribute, or an `x-prop:value` binding. Null follows the complete full domain.
Continuous bounds use ascending scale units. Time accepts the same inputs as a time scale and publishes epoch milliseconds.
Linear minimum span uses the scale's units, time uses whole milliseconds with a minimum of one, and logarithmic minimum span is
a multiplicative ratio greater than one. Logarithmic navigation translates and zooms in log space. An omitted continuous minimum uses
the smallest representable interval. Requests translate against full-domain edges to preserve span where possible, and use the full domain
if it is smaller than the minimum span.

Point and band values are pairs of inclusive category identities in full-domain order. They can name the same category, and numbers
represent category values. Their minimum span is a positive category count, defaulting to one. A new request must name existing
categories once data is available. If a previously valid endpoint disappears, the chart first looks for the nearest surviving neighbor
in the old domain, preferring the earlier category on a tie. With no surviving neighbor, it uses the closest available ordinal position.
An empty category domain leaves the authored request available for reconciliation when data returns.

Chart-level owners resolve shared scales. Plot-level owners resolve local or shared scales. Each resolved scale can have one owner,
and all plots using that scale share the same viewport. A navigator must reference the owner in the same navigation dimension.
If hiding a plot makes an automatic domain unavailable, the chart retains the last accepted or newly assigned request and reconciles
it when the domain returns. A shared viewport remains operational while visible plots supply its scale. Fully authored domains remain
available independently of series contributions. Automatic reconciliation emits no navigation event.
The viewport projects consistently in both dimensions when a scale is used for X and Y. Plot gestures target the declared dimension,
and a plot can have one gesture target in each dimension. Radial plots use graphical rectangles and do not accept local viewports or navigators.

Wheel zoom is opt-in. Scroll up or left to zoom in at the pointer, and down or right to zoom out. The wheel's dominant direction
chooses the viewport when both dimensions accept wheel input. Wheel anchoring inverts the current graphical projection, including
accommodation and reversal, and computes the next window for the prospective range. When a full temporal window becomes restricted,
the new projection uses the entire plot range. Point and band zoom keeps the nearest category and chooses a window that best
retains its projected center. Repeated inputs at the same pointer before redraw retain the anchor. Browser zoom modifiers and wheel input at a navigation limit retain their
normal behavior. Drag a plot with a mouse or pen to pan enabled dimensions. The navigator supports mouse, pen and touch. Drag its
range to pan, drag a handle to zoom, or press the track outside the selected range to center it there. Escape and pointer cancellation
release the gesture and retain the last committed range. A resize also ends an active drag.

Tab to either handle or the selected range. Arrow keys move a handle or pan the range by one category or one percent of a continuous
full domain. Shift takes five steps, and time arrows always move at least one millisecond when room permits. Home and End move a
handle toward the corresponding full-domain bound. Reversal changes the direction of graphical movement while values stay in domain order.
The chart preserves the focused handle or range across redraws. Set `enabled="false"` to disable gestures and navigator controls
while continuing to accept programmatic requests. `zoom`, `pan`, and `wheel` independently control user operations.

Ordinary plots with `clip="false"` render financial and statistical marks with their full projected geometry. Ordinary
`clip="true"` uses the plot's SVG clip while interaction stays plot-scoped. Restricted viewports enforce clipping with either setting. Continuous paths still reach
the edges they cross. The chart clips their geometry without creating source observations at the edges. Categorical marks are limited to
visible categories. Temporal bar widths use full-domain spacing so panning does not recompute the lanes from the visible subset.

```html
<x-chart src="dataset:x-demo:chart-navigation">
    <x-chart-scale name="timeline" type="time"></x-chart-scale>
    <x-chart-scale name="amount" zero></x-chart-scale>
    <x-chart-axis scale="timeline" position="bottom"></x-chart-axis>
    <x-chart-axis scale="amount"></x-chart-axis>
    <x-chart-serie-lines scale-x="timeline" scale-y="amount" field-x="date" field-y="hardware"></x-chart-serie-lines>
    <x-chart-viewport scale="timeline" dimension="x" value='["2026-04-01","2026-06-30"]' wheel></x-chart-viewport>
    <x-chart-navigator scale="timeline" dimension="x"></x-chart-navigator>
    <x-chart-tooltip mode="scale" scale="timeline"></x-chart-tooltip>
    <x-chart-selection mode="multiple"></x-chart-selection>
</x-chart>
```

See **Financial navigation** in the Cookbook for a shared timeline, bound selection, and programmatic assignment and reset.
**Viewport scales** combines independent logarithmic and linear viewports with a categorical plot beside a doughnut.

## Interactions

Declare interaction Components as direct children of the chart or an explicit plot. A chart-level tooltip or crosshair resolves chart scales.
A plot-level tooltip or crosshair can resolve either local or shared scales. Synchronization follows the resolved scale and dimension. Independent
scales with the same name stay independent. A chart without observation interaction or an interactive legend is presentation-only.

Each financial or statistical row contributes one logical observation. A compound mark can contain rectangles, thin strokes and
markers. Exact hits take precedence over proximity, which is measured in screen CSS pixels. A filled range area can be hit along the vertical span of a source sample.
Marker-only ranges use their visible markers. Unpainted isolated samples and degenerate runs remain eligible for scale matching
without graphical focus or selection indicators. Continuous clipping adds graphical endpoints without creating public observations. When the main
anchor is clipped, an observation can use the nearest visible part of its geometry. Existing selections keep their source identity
when navigation moves them outside the viewport, and outlines return with the visible geometry.

| Series | Public source keys in `values` and `normalizedValues` | Private X / Y matching coordinates |
| --- | --- | --- |
| Candlestick and OHLC | `x`, `open`, `high`, `low`, `close` | Position / close |
| Range area | `x`, `low`, `high` | Position / graphical midpoint |
| Boxplot | `x`, `low`, `q1`, `median`, `q3`, `high` | Position / median |
| Histogram | `from`, `to`, `value` | Bin midpoint / magnitude |

The normal event envelope includes `plot`, `series`, `table`, `rowIndex`, `row`, `values` and `normalizedValues`. Original values
retain the source data representation. Normalized time positions use epoch milliseconds. Matching and snapped crosshairs use the
position and specified representative value on the actual resolved scale. The range midpoint is geometric on a logarithmic scale.
These private coordinates and graphical primitives are excluded from public descriptors. Shared-scale exact or nearest matching
compares one representative coordinate per dimension, while pointer hits can span the visible geometry of the whole mark.

Structured tooltips show original fields using DataSet labels and locale formatting. Histogram point headings show the bin interval.
In a small chart, field labels can shorten and the tooltip summarizes rows that do not fit. Legend symbols depict a wick and body,
an OHLC stem and ticks, a range band, a box with whiskers and median, or an interval rectangle. Financial symbols use the neutral
direction. An interactive legend toggles each whole series through its existing visibility property.

### Tooltip

| Property | Default | Behavior |
| --- | --- | --- |
| `mode` | `point` | `point` inspects the active mark. `scale` reports observations associated with a configured scale. |
| `scale` | `""` | Scale name, required in scale mode. |
| `dimension` | `x` | `x` or `y`. Point mode prefers a categorical or temporal field for the heading when present. |
| `match` | `exact` | `exact` or `nearest` in scale mode. |
| `tolerance` | `null` | CSS pixels for point proximity. Domain units for continuous nearest matching, including milliseconds for time. |
| `position` | `auto` | `auto`, `top`, `bottom`, `left` or `right`. The tooltip can switch sides and clamps within the SVG. |
| `offset` | `12` | Nonnegative distance from the anchor. |
| `visible` | `true` | Enables the tooltip when visible. |

Use one visible tooltip per scope. The visible plot-local tooltip takes precedence when its plot is active. A chart tooltip can include
observations in all participating plots, including plots using different DataSet tables. A plot tooltip uses observations within its plot.

Scale activation happens before matching. A hit observation supplies its coordinate when it uses the requested scale and dimension and the
coordinate is in the domain. Otherwise, linear, logarithmic and time scales activate the nearest observed coordinate within **12 CSS pixels**
along that dimension in the active plot's final projection. The smaller normalized value wins a tie. Pointer distance in the other dimension
does not affect activation. Time coordinates are epoch milliseconds. Large gaps can have no active coordinate.

Point and band scales invert to the nearest category center, including within padding and reversed ranges. Midpoint ties follow domain order.
A category can activate with no matching observations. An empty categorical domain has no inverse.

- Exact matching compares normalized values. The tooltip omits missing observations, including null points on a timeline.
- Continuous nearest matching chooses the closest available value **per series** within tolerance. Ties take the smaller value. Without an explicit
  tolerance, a candidate must be at most 12 CSS pixels from the active coordinate in its own plot's projected range. Tooltip rows identify
  the actual coordinate when it differs from the active value. Missing values are never interpolated.
- Both matching policies use the activated category on point and band scales. The tooltip's matching tolerance is independent of scale activation.

Tooltips use DataSet column labels and original observations, including stacked bar and area contributions and bubble magnitudes. Dates display
in UTC using the application locale. Titles and rows use measured SVG text, with ellipses for long labels or a count when the chart is too short
to show all rows.

### Crosshair

| Property | Default | Behavior |
| --- | --- | --- |
| `scale` | required | Resolved scale name. |
| `dimension` | required | `x` draws a vertical line. `y` draws a horizontal line. |
| `snap` | `observation` | `observation` uses the same activation as a scale tooltip on that scale and dimension. `none` uses scale inversion. |
| `visible` | `true` | Enables the crosshair when visible. |

An observation crosshair clears when there is no active coordinate. It shares the active tooltip's observation scope when the tooltip uses the
same scale and dimension. Otherwise, it can use observations across plots that share that scale and dimension. A chart-level crosshair is
projected separately inside each participating plot. A plot-level crosshair draws only in its owning plot and can receive activity from another
plot on a shared scale. Each line is clipped to its plot, leaving gaps clear. With `snap="none"`, continuous inversion follows the pointer,
clamped to the mathematical bounds, and can display a different coordinate from a snapped tooltip.

### Selection and legend

| Component | Property or method | Default | Behavior |
| --- | --- | --- | --- |
| `x-chart-selection` | `mode` | `single` | `single` replaces the selection when a different mark is activated. `multiple` toggles each mark independently. |
| `x-chart-selection` | `value` | `[]` | Writable array of observation descriptors. Assign in JavaScript or bind with `x-prop:value`. |
| `x-chart-selection` | `clearOnBackground` | `true` | Activating background inside the owning plot clears selection. |
| `x-chart-selection` | `visible` | `true` | Enables selection input and draws its indicators. |
| `x-chart-selection` | `clear()` | | Clears the value programmatically. |
| `x-chart-legend` | `interactive` | `false` | Exposes focusable entries that toggle series `visible` or pie and doughnut `hiddenCategories`. |
| `x-chart-legend` | `showHidden` | `true` | Includes hidden entries so users can activate them again. If false, applications must restore omitted entries through the series' visibility binding or property. |

Use one chart-level selection or independent plot-level selections. A chart-level selection cannot coexist with plot-level selections.
Activating a selected observation again clears it in either mode. A visible bar selection outlines the segment. Zero bars and line points
use a ring, including on markerless lines. The legend communicates hidden state through pressed state, strikethrough and opacity.
Series keep their palette assignments when hidden. Visibility changes also recompute domain contributions, grouping and stack totals.

Each descriptor has `plot`, `series`, `table`, `rowIndex`, `row`, `values` and `normalizedValues`. The row index is zero-based in the original
table. For programmatic selection, the first four fields are sufficient. An optional `row` must match the current JSON row. The chart fills in the
rest. Read `value` as an immutable snapshot and assign a new array to change it.

Cartesian descriptors contain `values.x` and `values.y`. Bubbles add `values.size`. Radial descriptors contain `values.category` and
`values.value`, with the same keys in `normalizedValues`. Radial percentages and geometry stay private. The index always refers to
the original source row.

The chart uses authored names and generates chart-local IDs for unnamed Components. The implicit plot has ID `@plot-0`, and unnamed explicit
plots and series use IDs in the forms `@plot-N` and `@series-N`. Generated IDs follow the same Component within the chart, with a suffix if
needed to avoid an authored name collision. Read generated IDs from a point or selection event. IDs belong to a chart instance and are unsuitable
as persistent application keys.

Selections survive geometry redraws while the same series, table and row remain eligible. The chart reconciles its value after hiding or removing
the series or plot, removing the observation, or replacing the DataSet. Row indices apply to one DataSet snapshot. A replacement clears existing
selection even when the new rows have the same values. After changing a DataSet in place, call `chart.refresh()`. A selected source row must
remain the same object with the same serialized contents at the original index. A change to that row clears its selection.
An existing selection stays valid while a viewport moves its source observation offscreen. Its indicator returns when the observation
has visible geometry again. Programmatic selection of a new source still requires an eligible graphical anchor.

### Events and input

| Event | Emitted by | Detail |
| --- | --- | --- |
| `pointhover` | Chart | `{observation}` on a logical mark transition. `observation: null` clears the previous mark. |
| `pointclick` | Chart | `{observation}` after a pointer hit is clicked or a focused observation is activated through the keyboard. |
| `selectionchange` | Selection | `{value}` with the full selection after a user action changes it. |
| `legendchange` | Legend | `{plot, series, visible}` after a user toggles a series. Pie and doughnut category toggles add `category` with its original primitive type. |
| `viewportchange` | Viewport | `{plot, scale, dimension, value, domain}` after a user changes the effective range. `plot` is null for a chart-level owner. `domain` is the full domain. |

Selection and legend events bubble through the root chart once. Setting properties, calling `clear()` or reconciling after a redraw emits no
user selection or legend event. All observation details are defensive JSON snapshots with the descriptor fields above.
Viewport events bubble once per coalesced effective user change and contain copies of both ranges. Programmatic assignment, `reset()`,
and automatic reconciliation do not emit viewport events.

The chart tests visible marks inside the current plot. Exact hits win, with overlapping marks resolved by drawing order. Line and area points
can be hit by proximity with or without markers. Area fills support interaction at source observations. Pointer movement in a plot gap or
outside the chart clears hover. Pointer cancellation clears pointer activity. Touch can activate marks and legend entries through taps
while retaining native scrolling and gestures.

Scale-only activation over the background can keep a tooltip and crosshair visible while clearing the previous point hover. A background click
still follows `clearOnBackground`. Point-click events and pointer selection require a graphical hit.

Bars with a zero amount can match on a scale independently of the lane's geometry. The requested coordinate must belong to that scale's
mathematical domain. A zero bar can be selected by descriptor or keyboard when its baseline or stack boundary intersects the plot, including
touching its edge. Its ring appears at the midpoint of the visible intersection. The bar itself has no pointer hit. Fully clipped marks have
no graphical anchor, and partially clipped marks can receive exact hits within their visible intersection. Scale matching can still include
valid data-only observations. Null or missing values, excluded categories, hidden series and hidden plots supply no eligible observations.
All Cartesian series retain valid source observations independently of graphical geometry. An X-scale tooltip can report a
source observation whose X is visible and whose mark is fully clipped in Y. Adjusting the X viewport to exclude its coordinate also
excludes it from X matching. Data-only observations have no pointer hit or keyboard position, and incomplete stack positions have
no cumulative observation.

Use Tab to enter the chart once for observation navigation. Arrow keys move through eligible observations in plot, series and source row order.
Home and End move to the first and last observation. Enter or Space activates the focused observation, and Escape clears the active interaction
and its selection scope. Escape leaves the SVG focused and dismissal survives redraws, including temporary loss of geometry. An explicit navigation
or activation key can start keyboard activity again. The chart outlines or rings the focused observation and announces its description. During
active keyboard navigation a redraw keeps the same source row when eligible, then tries the closest surviving observation in the old navigation
order (successor first on a tie), then the first eligible
observation while the chart is focused. With no eligible observations it clears the indicator and announcement. Reconciliation emits no click or
selection event. Interactive legend entries are additional tab stops and support Enter or Space. A legend redraw restores focus to the same
entry when present or moves it to a remaining entry.

### Point tooltip and selection example

```html
<x-chart src="dataset:x-demo:chart-financials">
    <x-chart-scale name="month" type="band"></x-chart-scale>
    <x-chart-scale name="amount" zero></x-chart-scale>
    <x-chart-axis scale="month" position="bottom"></x-chart-axis>
    <x-chart-axis scale="amount"></x-chart-axis>
    <x-chart-serie-bars name="hardware" scale-x="month" scale-y="amount" field-x="month" field-y="hardware"></x-chart-serie-bars>
    <x-chart-serie-lines name="profit" scale-x="month" scale-y="amount" field-x="month" field-y="profit"></x-chart-serie-lines>
    <x-chart-crosshair scale="amount" dimension="y" snap="none"></x-chart-crosshair>
    <x-chart-tooltip position="top"></x-chart-tooltip>
    <x-chart-selection></x-chart-selection>
    <x-chart-legend interactive></x-chart-legend>
</x-chart>
```

### Financial dashboard

```html
<x-chart src="dataset:x-demo:chart-financials">
    <x-chart-title subtitle="Fiscal year 2026">Financial dashboard</x-chart-title>
    <x-chart-scale name="timeline" type="time"></x-chart-scale>
    <x-chart-plot name="sales" weight="2">
        <x-chart-title align="start">Revenue</x-chart-title>
        <x-chart-scale name="amount" zero></x-chart-scale>
        <x-chart-axis scale="amount" label="EUR"></x-chart-axis>
        <x-chart-grid scale="amount" dimension="y"></x-chart-grid>
        <x-chart-reference-area scale="amount" dimension="y" from="100" to="150"></x-chart-reference-area>
        <x-chart-serie-bars name="hardware" scale-x="timeline" scale-y="amount" field-x="date" field-y="hardware" stack="sales"></x-chart-serie-bars>
        <x-chart-serie-bars name="software" scale-x="timeline" scale-y="amount" field-x="date" field-y="software" stack="sales"></x-chart-serie-bars>
        <x-chart-reference-line scale="amount" dimension="y" value="180" label="Target"></x-chart-reference-line>
    </x-chart-plot>
    <x-chart-plot name="profit" table="profit">
        <x-chart-title align="start">Profit</x-chart-title>
        <x-chart-scale name="amount" zero></x-chart-scale>
        <x-chart-axis scale="amount"></x-chart-axis>
        <x-chart-grid scale="amount" dimension="y"></x-chart-grid>
        <x-chart-serie-lines name="profit" scale-x="timeline" scale-y="amount" field-x="date" field-y="profit"></x-chart-serie-lines>
        <x-chart-annotation scale-x="timeline" scale-y="amount" value-x="2026-04-04" value-y="52"
            offset-x="-20" offset-y="14" align="end">New product</x-chart-annotation>
    </x-chart-plot>
    <x-chart-axis scale="timeline" position="bottom" tick-count="4" format='{"month":"short","day":"numeric"}'></x-chart-axis>
    <x-chart-grid scale="timeline" dimension="x"></x-chart-grid>
    <x-chart-crosshair scale="timeline" dimension="x"></x-chart-crosshair>
    <x-chart-tooltip mode="scale" scale="timeline" dimension="x"></x-chart-tooltip>
    <x-chart-selection mode="multiple"></x-chart-selection>
    <x-chart-legend interactive></x-chart-legend>
</x-chart>
```

Move horizontally near February 1 in the background of either plot to align both crosshairs and report Software as zero. In March the tooltip
omits Profit because that table has a null amount. Tab to the chart and use the arrow keys to reach February Software, then press Enter to
select it at the top of the Hardware stack. **Chart interactions** compares the March 11 plan with the March 12 result on a reversed shared
Y timeline. Exact matching shows only the plan. Nearest matching includes the result within two days and identifies its actual date.

The Cookbook **Financial dashboard** switches between candlesticks and OHLC over separate synthetic price and volume tables.
It shares an axis, navigator, crosshair and tooltip across plots. **Financial marks** shows point positions with a logarithmic price scale.
**Statistical dashboard** shows quartiles and independent outliers, counts and densities on a shared interval scale, and confidence ranges.

## CSS, responsiveness and CSP

Use CSS for the chart dimensions. Each chart defaults to full available width and a height of `20rem`. The `gap` separates successive plots,
and their weights divide the available plotting space after margins and gaps. Size changes schedule a redraw. Containers with zero area draw no
geometry, and containers too small for the measured participants and gaps leave the plotting area empty. Axis labels are measured using the chart font
and their configured rotation. Parallel axes stack outward and cross-axis label overhang can share the space already reserved at a chart edge.
Long titles and densely spaced labels can still need more room, a shorter format, or fewer ticks.

Variables on the chart inherit through Light DOM. Set them on individual chart Components for local overrides.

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
Relational lengths accept bounded nonnegative numbers or px, and paints accept validated CSS colors, not URLs or paint servers. Prefix the
following suffixes with `--x-chart-` and the series type (for example `--x-chart-treemap-padding`). All five use `label-color` and
`label-font-size` in addition to the entries below. Use the common `--x-chart-serie-color` and `--x-chart-serie-opacity` for uniform paint.

| Type | Additional CSS suffixes |
| --- | --- |
| `treemap` | `padding`, `gap`, `header-size`, `stroke`, `stroke-width` |
| `sunburst` | `padding`, `stroke`, `stroke-width` |
| `tree` | `node-radius`, `node-stroke`, `node-stroke-width`, `edge-color`, `edge-width`, `edge-opacity`, `label-gap` |
| `sankey` | `node-size`, `node-gap`, `node-stroke`, `node-stroke-width`, `link-opacity`, `label-gap` |
| `network` | `node-radius`, `node-stroke`, `node-stroke-width`, `edge-color`, `edge-width`, `edge-opacity`, `arrow-size`, `label-gap`, `parallel-gap` |

Presentation Components support the following CSS custom properties.

| Component | Custom properties |
| --- | --- |
| Area | `--x-chart-area-opacity` (0.26), `--x-chart-area-line-width` (2px), `--x-chart-area-marker-radius` (3px) |
| Polar plot | `--x-chart-polar-padding` |
| Polar axis | `--x-chart-polar-axis-color`, `--x-chart-polar-axis-width`, `--x-chart-polar-axis-font-size`, `--x-chart-polar-axis-tick-size`, `--x-chart-polar-axis-label-gap` |
| Polar grid | `--x-chart-polar-grid-color`, `--x-chart-polar-grid-width`, `--x-chart-polar-grid-opacity`, `--x-chart-polar-grid-dasharray` |
| Radar | `--x-chart-radar-opacity`, `--x-chart-radar-line-width`, `--x-chart-radar-marker-radius` |
| Polar bars | `--x-chart-polar-bars-width-ratio`, `--x-chart-polar-bars-opacity`, `--x-chart-polar-bars-stroke`, `--x-chart-polar-bars-stroke-width` |
| Polar scatter | `--x-chart-polar-scatter-radius`, `--x-chart-polar-scatter-stroke`, `--x-chart-polar-scatter-stroke-width` |
| Gauge | `--x-chart-gauge-track-color`, `--x-chart-gauge-track-opacity`, `--x-chart-gauge-thickness`, `--x-chart-gauge-value-color`, `--x-chart-gauge-value-font-size`, `--x-chart-gauge-needle-color`, `--x-chart-gauge-needle-width`, `--x-chart-gauge-hub-radius` |
| Heatmap | `--x-chart-heatmap-low-color`, `--x-chart-heatmap-high-color`, `--x-chart-heatmap-opacity`, `--x-chart-heatmap-stroke`, `--x-chart-heatmap-stroke-width`, `--x-chart-heatmap-inset` |
| Color legend | `--x-chart-color-legend-size`, `--x-chart-color-legend-length`, `--x-chart-color-legend-padding`, `--x-chart-color-legend-color`, `--x-chart-color-legend-font-size`, `--x-chart-color-legend-border-color`, `--x-chart-color-legend-border-width` |
| Financial | `--x-chart-financial-up-color`, `--x-chart-financial-down-color`, `--x-chart-financial-neutral-color`, `--x-chart-financial-width-ratio` (0.7) |
| Candlestick | `--x-chart-candlestick-wick-width` (1px), `--x-chart-candlestick-body-stroke-width` (1px), `--x-chart-candlestick-body-opacity` (0.8 for filled bodies) |
| OHLC | `--x-chart-ohlc-line-width` (1.5px) |
| Range area | `--x-chart-range-area-opacity` (0.25), `--x-chart-range-area-line-width` (1.5px), `--x-chart-range-area-marker-radius` (3px) |
| Boxplot | `--x-chart-boxplot-width-ratio` (0.7), `--x-chart-boxplot-opacity` (0.25), `--x-chart-boxplot-line-width` (1px), `--x-chart-boxplot-median-width` (2px), `--x-chart-boxplot-cap-ratio` (0.5 of the box width) |
| Histogram | `--x-chart-histogram-opacity`, `--x-chart-histogram-stroke`, `--x-chart-histogram-stroke-width` (1px), `--x-chart-histogram-inset` (0px per edge) |
| Scatter | `--x-chart-scatter-radius` (4px), `--x-chart-scatter-stroke`, `--x-chart-scatter-stroke-width` (1px) |
| Bubble | `--x-chart-bubble-min-radius` (0px), `--x-chart-bubble-max-radius` (24px), `--x-chart-bubble-stroke`, `--x-chart-bubble-stroke-width` (1px) |
| Pie and doughnut | `--x-chart-pie-padding` (4px), `--x-chart-pie-stroke`, `--x-chart-pie-stroke-width` (1px) |
| Title | `--x-chart-title-color`, `--x-chart-title-font-size`, `--x-chart-title-font-weight`, `--x-chart-subtitle-color`, `--x-chart-subtitle-font-size`, `--x-chart-title-gap`, `--x-chart-title-padding` |
| Legend | `--x-chart-legend-color`, `--x-chart-legend-font-size`, `--x-chart-legend-symbol-size`, `--x-chart-legend-item-gap`, `--x-chart-legend-symbol-gap`, `--x-chart-legend-padding`, `--x-chart-legend-hidden-opacity`, `--x-chart-legend-focus-color` |
| Grid | `--x-chart-grid-color`, `--x-chart-grid-width`, `--x-chart-grid-opacity`, `--x-chart-grid-dasharray` |
| Reference line | `--x-chart-reference-line-color`, `--x-chart-reference-line-width`, `--x-chart-reference-line-opacity`, `--x-chart-reference-line-dasharray`, `--x-chart-reference-line-label-color`, `--x-chart-reference-line-label-font-size` |
| Reference area | `--x-chart-reference-area-color`, `--x-chart-reference-area-opacity`, `--x-chart-reference-area-border-color`, `--x-chart-reference-area-border-width`, `--x-chart-reference-area-label-color`, `--x-chart-reference-area-label-font-size` |
| Annotation | `--x-chart-annotation-color`, `--x-chart-annotation-font-size`, `--x-chart-annotation-font-weight`, `--x-chart-annotation-marker-size` (radius), `--x-chart-annotation-marker-color`, `--x-chart-annotation-leader-color`, `--x-chart-annotation-leader-width` |
| Tooltip | `--x-chart-tooltip-background`, `--x-chart-tooltip-color`, `--x-chart-tooltip-border-color`, `--x-chart-tooltip-border-width`, `--x-chart-tooltip-border-radius`, `--x-chart-tooltip-font-size`, `--x-chart-tooltip-padding`, `--x-chart-tooltip-row-gap`, `--x-chart-tooltip-symbol-size`, `--x-chart-tooltip-opacity` |
| Crosshair | `--x-chart-crosshair-color`, `--x-chart-crosshair-width`, `--x-chart-crosshair-opacity`, `--x-chart-crosshair-dasharray` |
| Selection | `--x-chart-selection-color`, `--x-chart-selection-width`, `--x-chart-selection-opacity`, `--x-chart-selection-marker-size` (radius) |
| Observation focus | `--x-chart-focus-color`, `--x-chart-focus-width` |
| Navigator | `--x-chart-navigator-size`, `--x-chart-navigator-padding`, `--x-chart-navigator-track-color`, `--x-chart-navigator-track-opacity`, `--x-chart-navigator-selection-color`, `--x-chart-navigator-selection-opacity`, `--x-chart-navigator-selection-border-color`, `--x-chart-navigator-selection-border-width`, `--x-chart-navigator-handle-color`, `--x-chart-navigator-handle-size`, `--x-chart-navigator-label-color`, `--x-chart-navigator-label-font-size`, `--x-chart-navigator-focus-color` |

Length overrides accept nonnegative numbers or `px`. Label sizes are capped at 64px, title and subtitle sizes at 96px, and most other lengths
at 100px. Font weights accept `normal`, `bold`, or integers from 1 to 1000. Opacity ranges from 0 to 1. Dash arrays accept `none` or comma- or
space-separated sequences of up to 32 lengths, each at most 1000px, with up to 256 input characters. Width and cap ratios are unitless
and greater than zero up to one. The histogram inset is capped at half its projected bin width. An invalid override falls back to the default.
SVG uses XShell theme colors and the chart font. The CSS bridge copies validated presentation values as SVG attributes. All authored labels are
inserted using `textContent`, and clip references use generated IDs. Tooltips use built-in text formatting. The CSS bridge accepts valid paint
colors and bounded numeric presentation values and excludes URL paint servers. The stylesheet and SVG DOM methods work under XShell's enforced CSP.

Each chart assigns eight theme-aware palette slots in discovery order and repeats the palette for additional series. The same Component keeps
its slot when hidden, reordered, moved to another plot in the same chart, or removed and reinserted. A new Component gets a new assignment,
even if it reuses a name. Moving a series to another chart uses that chart's assignments. The registry uses weak element references.
`--x-chart-serie-color` overrides the default slot color, including a uniform override for radial categories. The validated bubble minimum
radius is capped at the maximum radius when the configured CSS lengths conflict.

Each radial series assigns slots from the same theme palette to its categories. A present category keeps its slot through hiding, reordering,
value changes and replacement DataSets that still contain it. Removing a category in a rendered DataSet releases its assignment. An
asynchronous gap with no DataSet preserves the current assignments. Slots repeat when the series has more categories than palette colors.

Property assignment, `src` changes, composition edits, Light DOM text changes, resizing, font loads, ancestor attribute changes, the XShell theme
event and system color-scheme changes
schedule a redraw. Use `refresh()` after mutating a DataSet or an options object in place, or after a stylesheet edit without a corresponding
DOM or theme change. The chart disposes observers, scheduled work and SVG on disconnect.

## Rendering and internal extension

The chart discovers mounted Components among the direct children of the chart and its plots, validates their placement and resolves table and
scale scope. It runs series preparation and coordination, finalizes domains and positional range accommodation, then measures axes and allocates plot
rectangles. The chart owns the SVG, clip rectangles and layer order. Each Component draws into its own group.

Graphical Components register internally with `configuration()` in `chart-context.js`. A series can implement `prepare(serie, context)` to bind
columns, validate its mapping and contribute scale values or request coordination. Cartesian bindings are shared. Bars coordinate lanes
and range extents, while areas coordinate complete positional keys. Both use the same signed accumulation. Radial series declare their
coordinate requirement and derive sectors directly from the allotted rectangle. A series draws into its own group via `draw(serie, context)`, with access to
its plot rectangle, projections and computed styles. Its optional `legend` function supplies an array of labels and symbol callbacks. Axes, titles
and legends provide their own measurement and drawing implementations. Decorative graphics resolve named scales and select a private layer.
An interactive series can contribute observations through its drawing context. Each observation records source row identity, original values,
normalized source values and optional compound geometry. A separate private coordinate associates each representative value with its
resolved scale and dimension for indexing. An anchor determines graphical focus and
selection eligibility, and geometry can supply exact-hit, proximity and indicator operations. Stack boundaries stay separate from original values.

The chart owns the private drawing snapshot and one interaction coordinator. The coordinator uses SVG screen transforms for input and indexes
scale observations by resolved identity and dimension when needed. It resolves snapped activation once per scale and dimension in each overlay
update. The snapshot reuses resolved series paint, symbol entries and locale formatters for tooltips and announcements. It coalesces pointer work
with animation frames and redraws only the passive crosshair, focus and tooltip layers during hover. A normal chart draw rebuilds the snapshot
and its presentation metadata. Call `refresh()` after in-place DataSet edits or external stylesheet edits that do not trigger a chart redraw.
Disconnection releases geometry, listeners and scheduled work.

## Accessibility

Set `accessible-label` and `accessible-description` for context that is not clear from the visible title. The name falls back to the chart
host's `aria-labelledby` (IDs in the same document or shadow tree), then `aria-label`, then the first visible chart-level title, then localized
“Chart.” A description can fall back to `aria-describedby`, `aria-description` or a chart-level subtitle. Observation controls add a short
keyboard hint to the live SVG's description. If labels referenced elsewhere change independently, call `refresh()`.

A presentation-only SVG has image semantics. An interactive SVG is a named group so that legend buttons and navigator controls remain exposed.
Charts do not use application mode. A polite live region announces source labels and formatted values while browsing and indicates when the mark
is selected. A separate status region distinguishes loading, empty data, configuration or load errors, and unavailable layout. Redrawing the
same status does not re-announce it. Use both text and a visible shape or outline rather than color alone to convey meanings.

| Focus | Keys |
| --- | --- |
| Chart observation entry | `Tab` to the SVG; arrows move by source order across plots/series, `Home`/`End` go to the ends, `Enter`/`Space` activate, `Escape` dismisses and clears applicable selection. |
| Interactive legend entry | `Enter`/`Space` toggle the pressed state. Hidden entries are struck through when shown. |
| Navigator endpoint slider | Arrows resize; `Home`/`End` apply the relevant bounds. Temporal and categorical endpoints have readable values in addition to numeric ARIA positions. |
| Navigator range control | Arrows translate the current range; `Home`/`End` move it to a boundary. `Escape` cancels an active drag. Disabled controls do not enter the tab order. |

Observation focus is drawn in the existing overlay without creating a tab stop for each row. A relational series visits its node table in source
order before its edge table. Focus follows surviving row identities, with a deterministic fallback after changes. A temporary lack of geometry
does not undo an explicit Escape dismissal. A treemap parent is traversable and selectable only at an exposed header, padding or gap, or if it is
itself the last drawable representative of the subtree. A whole series painted at zero opacity has no graphical target, but valid positional
values can still contribute to scale matching. Neither case rewrites source data or emits a user selection event during reconciliation.

For applications where users need the exact underlying values or a nonvisual alternative, present a visible semantic table with a caption and
row/column headers. Bind it to the same DataSet and use `selectionchange` to show the selected source values separately. The Cookbook's
**Chart accessibility** example does this. Page or filter large tables separately; XShell does not silently duplicate chart data in the DOM.

## Export

`await chart.exportSvg(options?)` and `await chart.exportPng(options?)` return standard Blobs with MIME types `image/svg+xml` and `image/png`.
The methods do not save, download, open or upload anything. The Cookbook's **Operational dashboard** shows an explicit local download action.

| Option | Default | Behavior |
| --- | --- | --- |
| `background` | `null` | Transparent, or a supported opaque CSS color such as `"#ffffff"`. Alpha, URLs, CSS substitutions and indirect color expressions are rejected. |
| `includeSelection` | `false` | Include current visible selection outlines. Off-viewport selections remain omitted. |
| `pixelRatio` (PNG only) | `1` | Finite positive multiplier, including fractions. Both output dimensions are rounded to the nearest pixel without re-laying out the chart. |

```js
const svg = await chart.exportSvg({includeSelection: true});
const png = await chart.exportPng({pixelRatio: 2, background: "#ffffff"});
```

Export waits for an already scheduled redraw. Disconnected charts and charts with pending source loads, invalid configuration or unusable
dimensions reject instead of exporting stale output. A valid empty chart can export. PNG is bounded to 8192 pixels on either side and
16,777,216 total pixels; each rounded dimension must be at least one pixel. Unsupported decoding, allocation or encoding rejects.

The detached snapshot uses the current committed dimensions, theme, geometry, visibility and viewport. It retains a standalone title and
description, visible legend labels and static navigator geometry, and remaps only referenced chart clip paths. It does not carry the tooltip,
crosshair, keyboard focus, transient gestures, interactive ARIA or unpublished DataSet values. The supported SVG shapes carry a bounded set
of resolved paint and font attributes; original fonts are not embedded, so metrics can differ where the viewer lacks those fonts.
`display: none` and zero opacity exclude entire graphical subtrees. Hidden shapes and text are omitted. An explicitly visible descendant
of a hidden group retains its inherited presentation, transforms and clipping. Partial opacity is preserved. A zero-opacity SVG surface
yields the accessible title, any description and the requested background without the chart geometry.
In both SVG and PNG exports, an explicit background stays fully opaque independently of the live chart's opacity, visibility and inherited
paint (including fill opacity and stroke). This does not change the resolved presentation of the chart content.
Use a DataSet containing only information intended for disclosure when preparing a redacted export. Visible axes, legends and derived
values can still reflect the underlying data.
Arbitrary SVG, CSS, external resources and executable content are not exported. PNG decodes that same SVG through a temporary Blob image URL
under the host's existing `img-src` policy and releases it after encoding; it does not draw a second chart on Canvas.

### Large datasets

Ordinary hover does not rebuild static chart groups. Data, theme, viewport and size changes rebuild the committed drawing; SVG and PNG export
also have a cost proportional to visible output. Use markers only when useful, keep the visible domain relevant, and consider application-side
aggregation or a paginated data alternative for dense data. Large datasets are not a promise of interactive frame rates on every machine.
Charts introduce no animations or transitions; XShell's reduced-animation setting does not need a separate chart preference.

### Current limits

The tooltip presents built-in label, value and symbol rows. Crowded charts can truncate rows or omit the tooltip when even its heading and a row
cannot fit. Lines and areas use source positions for point interaction. Area interpolation is limited to graphical boundaries.
Bubble sizing is series-local, and radial plots support one distribution each. Sectors with a sweep below representable angular precision
can have a legend entry without a visible mark. Selection identity has the lifetime of the chart and its source snapshot.
Viewport navigation uses a range track without a miniature chart. Plot touch input retains normal scrolling and point activation.
Pinch zoom, follow-latest, animated transitions, and viewport-dependent orthogonal autoscaling are deferred. Financial and statistical
marks use Cartesian vertical composition. Grouped financial marks and grouped boxplots, logarithmic histogram axes, raw-sample binning,
automatic summaries and financial indicators remain deferred. Time scales preserve elapsed time rather than compressing trading sessions.
There is no general polar navigation, public renderer or coordinate provider, shared public color scale, force-directed simulation, graph editing,
hierarchical drill-down, automatic relationship highlighting, streaming-specific optimization, user-editing UI, arbitrary tooltip templates,
Canvas/WebGL live renderer, PDF/print layout or server-side chart rendering.

See [ADR-0012](../60-adr/0012-native-svg-charts.md) for the architecture decision.
