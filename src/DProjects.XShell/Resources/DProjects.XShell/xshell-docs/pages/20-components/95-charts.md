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
| `x-chart` | `value` object `null`, `src` string `""`, `layout` `vertical`, `gap` 12 CSS pixels. `refresh()` schedules a redraw. |
| `x-chart-plot` | `name` and `table` strings `""`, `weight` 1 (positive), `coordinate` `cartesian`, `clip` and `visible` true. |
| `x-chart-scale` | `name` required, `type` `linear`, `min`, `max`, `domain` null, `reverse` false, `nice` true, `zero` false, `padding` 0.1, `base` 10. |
| `x-chart-axis` | `scale` required, `position` `left`, `label` `""`, `visible`, `line`, `ticks`, `labels` true, `tickCount`, `tickInterval`, `format` null, `labelRotation` 0 degrees. |
| Both series | `name`, `label`, `table` strings `""`, `scaleX`, `scaleY`, `fieldX`, `fieldY` required, `visible` true. The default label comes from the value column, which is X for horizontal bars and Y otherwise. |
| `x-chart-serie-bars` | `orientation` `vertical`, `stack` `""`. For horizontal bars X is the value and Y is the position. |
| `x-chart-serie-lines` | `markers` false. Points are joined with straight segments in row order. |
| `x-chart-title` | `subtitle` string `""`, `position` string `top` (`top`, `bottom`), `align` string `center`, `visible` boolean true. |
| `x-chart-legend` | `position` string `bottom` (`top`, `bottom`, `left`, `right`), `align` string `center`, `direction` string `auto` (`auto`, `horizontal`, `vertical`), `visible` and `showHidden` booleans true, `interactive` boolean false. |
| `x-chart-grid` | `scale` string required, `dimension` string required (`x`, `y`), `tickCount` integer null, `tickInterval` number null, `visible` boolean true. |
| `x-chart-reference-line` | `scale` string required, `dimension` string required (`x`, `y`), `value` any required, `label` string `""`, `labelAlign` string `end`, `layer` string `foreground`, `visible` boolean true. |
| `x-chart-reference-area` | `scale` string required, `dimension` string required (`x`, `y`), `from` and `to` any required, `label` string `""`, `labelAlign` string `center`, `layer` string `background`, `visible` boolean true. |
| `x-chart-annotation` | `scaleX` and `scaleY` strings required, `valueX` and `valueY` any required, `offsetX` number 8, `offsetY` number -8, `align` string `start`, `leader`, `marker` and `visible` booleans true. |

`align` and `labelAlign` accept `start`, `center`, and `end`. Reference layers accept `background` and `foreground`. The six presentation Components
expose properties and attributes through their inline contracts.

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

## Titles, legends and layout

A direct chart child applies to the whole chart. A title or legend inside a plot applies to that plot. Titles read descendant Light DOM text, collapse
whitespace runs to single spaces and trim the result. Subtitles use the same normalization. For reactive text, use
`<x-chart-title x-text="state.chartTitle"></x-chart-title>`.

Legends follow series Light DOM order. Each series supplies its label and symbol, with explicit labels taking precedence over the value column's label
and name. Bars show a filled rectangle and lines show a stroke. Legend symbols use the same resolved CSS paint and chart-local palette identity as the
series. Hidden series in visible plots are muted by default. Set `show-hidden="false"` to omit them. Chart legends include series from visible plots.

On each side, axes sit closest to the plot, followed by legends and then titles. Participants of the same kind stack in Light DOM order within their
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

## Interactions

Declare interaction Components as direct children of the chart or an explicit plot. A chart-level tooltip or crosshair resolves chart scales.
A plot-level tooltip or crosshair can resolve either local or shared scales. Synchronization follows the resolved scale and dimension. Independent
scales with the same name stay independent. A chart without observation interaction or an interactive legend is presentation-only.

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

Tooltips use DataSet column labels and original observations, including the input amount for each stacked bar segment. Dates display in UTC using
the application locale. Titles and rows use measured SVG text, with ellipses for long labels or a count when the chart is too short to show all rows.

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
| `x-chart-legend` | `interactive` | `false` | Exposes focusable entries that toggle each series' `visible` property. |
| `x-chart-legend` | `showHidden` | `true` | Includes hidden entries so users can activate them again. If false, applications must restore omitted entries through the series' visibility binding or property. |

Use one chart-level selection or independent plot-level selections. A chart-level selection cannot coexist with plot-level selections.
Activating a selected observation again clears it in either mode. A visible bar selection outlines the segment. Zero bars and line points
use a ring, including on markerless lines. The legend communicates hidden state through pressed state, strikethrough and opacity.
Series keep their palette assignments when hidden. Visibility changes also recompute domain contributions, grouping and stack totals.

Each descriptor has `plot`, `series`, `table`, `rowIndex`, `row`, `values` and `normalizedValues`. The row index is zero-based in the original
table. For programmatic selection, the first four fields are sufficient. An optional `row` must match the current JSON row. The chart fills in the
rest. Read `value` as an immutable snapshot and assign a new array to change it.

The chart uses authored names and generates chart-local IDs for unnamed Components. The implicit plot has ID `@plot-0`, and unnamed explicit
plots and series use IDs in the forms `@plot-N` and `@series-N`. Generated IDs follow the same Component within the chart, with a suffix if
needed to avoid an authored name collision. Read generated IDs from a point or selection event. IDs belong to a chart instance and are unsuitable
as persistent application keys.

Selections survive geometry redraws while the same series, table and row remain eligible. The chart reconciles its value after hiding or removing
the series or plot, removing the observation, or replacing the DataSet. Row indices apply to one DataSet snapshot. A replacement clears existing
selection even when the new rows have the same values. After changing a DataSet in place, call `chart.refresh()`. A selected source row must
remain the same object with the same serialized contents at the original index. A change to that row clears its selection.

### Events and input

| Event | Emitted by | Detail |
| --- | --- | --- |
| `pointhover` | Chart | `{observation}` on a logical mark transition. `observation: null` clears the previous mark. |
| `pointclick` | Chart | `{observation}` after a pointer hit is clicked or a focused observation is activated through the keyboard. |
| `selectionchange` | Selection | `{value}` with the full selection after a user action changes it. |
| `legendchange` | Legend | `{plot, series, visible}` after a user toggles a legend entry. |

Selection and legend events bubble through the root chart once. Setting properties, calling `clear()` or reconciling after a redraw emits no
user selection or legend event. All observation details are defensive JSON snapshots with the descriptor fields above.

The chart tests visible marks inside the current plot. Exact hits win, with overlapping marks resolved by drawing order. Line points can be
hit by proximity with or without markers. Pointer movement in a plot gap or outside the chart clears hover. Pointer cancellation clears
pointer activity. Touch can activate marks and legend entries through taps while retaining native scrolling and gestures.

Scale-only activation over the background can keep a tooltip and crosshair visible while clearing the previous point hover. A background click
still follows `clearOnBackground`. Point-click events and pointer selection require a graphical hit.

Bars with a zero amount preserve the original zero and can match on a scale. A zero bar within the plot can be selected by descriptor or
keyboard. Its ring appears at the baseline or stack boundary, while the bar itself has zero area and cannot be hit by the pointer. Null or missing
values, excluded categories, hidden series and hidden plots have no eligible observations. Fully clipped marks are unavailable, and partially
visible marks retain pointer hits on their visible intersection. For scale matching, the requested coordinate must belong to its mathematical domain.

Use Tab to enter the chart once for observation navigation. Arrow keys move through eligible observations in plot, series and source row order.
Home and End move to the first and last observation. Enter or Space activates the focused observation, and Escape clears the active interaction
and its selection scope. The chart outlines or rings the focused observation and announces its description. On redraw it keeps the same source
row when eligible, then tries the closest surviving observation in the old navigation order (successor first on a tie), then the first eligible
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
Presentation Components support the following CSS custom properties.

| Component | Custom properties |
| --- | --- |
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

Length overrides accept nonnegative numbers or `px`. Label sizes are capped at 64px, title and subtitle sizes at 96px, and most other lengths
at 100px. Font weights accept `normal`, `bold`, or integers from 1 to 1000. Opacity ranges from 0 to 1. Dash arrays accept `none` or comma- or
space-separated sequences of up to 32 lengths, each at most 1000px, with up to 256 input characters. An invalid override falls back to the default.
SVG uses XShell theme colors and the chart font. The CSS bridge copies validated presentation values as SVG attributes. All authored labels are
inserted using `textContent`, and clip references use generated IDs. Tooltips use built-in text formatting. The CSS bridge accepts valid paint
colors and bounded numeric presentation values and excludes URL paint servers. The stylesheet and SVG DOM methods work under XShell's enforced CSP.

Each chart assigns eight theme-aware palette slots in discovery order and repeats the palette for additional series. The same Component keeps
its slot when hidden, reordered, moved to another plot in the same chart, or removed and reinserted. A new Component gets a new assignment,
even if it reuses a name. Moving a series to another chart uses that chart's assignments. The registry uses weak element references.
`--x-chart-serie-color` overrides the default slot color.

Property assignment, `src` changes, composition edits, Light DOM text changes, resizing, font loads, ancestor attribute changes, the XShell theme
event and system color-scheme changes
schedule a redraw. Use `refresh()` after mutating a DataSet or an options object in place, or after a stylesheet edit without a corresponding
DOM or theme change. The chart disposes observers, scheduled work and SVG on disconnect.

## Rendering and internal extension

The chart discovers mounted Components among the direct children of the chart and its plots, validates their placement and resolves table and
scale scope. It runs series preparation and coordination, finalizes domains and bar range accommodation, then measures axes and allocates plot
rectangles. The chart owns the SVG, clip rectangles and layer order. Each Component draws into its own group.

Graphical Components register internally with `configuration()` in `chart-context.js`. A series can implement `prepare(serie, context)` to bind
columns, validate its mapping and contribute scale values or request bar coordination. The standard Cartesian binding is reusable. The bars
coordinator owns the lanes, stack totals and positional extents. A series draws into its own group via `draw(serie, context)`, with access to
its plot rectangle, projections and computed styles. Its optional `legend` function supplies an array of labels and symbol callbacks. Axes, titles
and legends provide their own measurement and drawing implementations. Decorative graphics resolve named scales and select a private layer.
An interactive series can contribute observations through its drawing context. Each observation records source row identity, original values,
normalized coordinates and an interaction anchor. The series supplies an indicator operation and can supply exact-hit or proximity operations.
The bar coordinator keeps stack boundaries separate from original values. Line points contribute independently of visible markers.

The chart owns the private drawing snapshot and one interaction coordinator. The coordinator uses SVG screen transforms for input and indexes
scale observations by resolved identity and dimension when needed. It resolves snapped activation once per scale and dimension in each overlay
update. The snapshot reuses resolved series paint, symbol entries and locale formatters for tooltips and announcements. It coalesces pointer work
with animation frames and redraws only the passive crosshair, focus and tooltip layers during hover. A normal chart draw rebuilds the snapshot
and its presentation metadata. Call `refresh()` after in-place DataSet edits or external stylesheet edits that do not trigger a chart redraw.
Disconnection releases geometry, listeners and scheduled work.

### Current limits

The tooltip presents built-in label, value and symbol rows. Crowded charts can truncate rows or omit the tooltip when even its heading and a row
cannot fit. The line's observations are its source points. Point hover on a line is limited to the exact-hit or proximity region of those
points. Selection identity has the lifetime of the chart and its source snapshot.

See [ADR-0012](../60-adr/0012-native-svg-charts.md) for the architecture decision.
