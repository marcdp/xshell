# Form Validation

XShell separates single-field validation, form-level assertions, and form coordination:

- `x-datafield` validates one field or value, including required, minimum, maximum, pattern, and type constraints.
- `x-form-assert` validates relationships between values or other business rules that do not naturally belong to one field.
- `x-form` aggregates errors from both components and controls submission.

## Slug fields

Use `type="slug"` for a text field that accepts lowercase ASCII letters, digits and hyphens. As users type or paste, the field lowercases
ASCII uppercase letters, converts spaces to hyphens and removes unsupported characters. The field collapses repeated hyphens and trims them
from both ends of the value. For example, `-API  KEY--123-` becomes `api-key-123`. A separator typed at the end stays visible while editing
so the next word can follow it. Spell checking and automatic capitalization are disabled.

```html
<x-datafield type="slug" label="Name" required x-model="state.name"></x-datafield>
```

Empty values are valid unless `required` is set. `minlength`, `maxlength` and `pattern` can further constrain nonempty values.
`validate()` reports invalid programmatically assigned values and leaves them as assigned.

## Rating fields

Use `type="rating"` to edit a star rating. The default maximum is five stars. Set `max` to a positive whole number and use
`step="0.5"` for half-star editing. Arrow keys move by one step, Home clears the rating, and End selects the maximum.

```html
<x-datafield type="rating" label="Quality" max="10" step="0.5" required x-model="state.quality"></x-datafield>
```

A required rating rejects zero. Validation also checks the configured minimum, maximum, and increment. A readonly rating
can display half stars with the default step. Use `x-rating` directly when the surrounding content provides the layout.

## Date range fields

Use `type="daterange"` to edit two dates as one field. Bind an object such as `{from: "2026-12-01", to: "2026-12-31"}`.
Each date is a `YYYY-MM-DD` string with no time or timezone. Use `null` for an unspecified endpoint.

```html
<x-datafield type="daterange" label="Period" x-model="state.period"></x-datafield>
```

`required` requires both dates; otherwise empty and open-ended ranges are valid. The same `min` and `max` apply to both dates.
The start must not be later than the end, but the dates may be equal. Editing one date replaces the range object without changing the other date.

## Native selects with rich options

Add `class="rich-options"` to a single-selection `x-datafield` with `type="select"`. Domain items can supply an optional `icon` and
`description` alongside their `value` and `label`.

```js
state.resourceType = "folder";
state.resourceTypes = [
    { value: "folder", label: "Folder", icon: "x-folder", description: "Groups related resources" },
    { value: "file", label: "File", icon: "x-file", description: "Stores a document or other file" },
    { value: "image", label: "Image", icon: "x-image", description: "Stores a picture or graphic" }
];
```

```html
<x-datafield type="select" class="rich-options" label="Resource type"
    x-prop:domain="state.resourceTypes" x-model="state.resourceType"></x-datafield>
```

In browsers that support native customizable selects, the open picker shows each description below its label. The closed select shows
the selected icon and label, followed by the gray description in parentheses. When space is limited, only the description is shortened
with an ellipsis. Browsers without customizable-select support and fields with `multiple` use the native text-only select with option labels.

## Searchable domains

Use `type="picker"` to search a domain and commit a selection through the field's `value` property or `x-model`.

| Domain source | Form | Search |
|---|---|---|
| Array | `x-prop:domain="state.options"` | Local substring matching on value, label, description, and category. |
| Key/value text | `domain="A=Active\|I=Inactive"` | Local substring matching. |
| Materialized DataSet | `x-prop:domain="state.statuses"` | Searches locally without loading another resource. |
| DataSet resource | `domain="dataset:x-demo:statuses?select=label,code+as+value"` | Loads the DataSet with the current `search` and `limit`, preserving other parameters. |
| Query | `domain="query:x.icons"` | Runs the Query with the current `search` and `limit`. |

Domain items have a `value` and `label`. Optional properties are `icon`, `description`, `category`, and the boolean `disabled`.
Both kinds of DataSet domain use the first table. When both `value` and `label` columns exist, the field uses them regardless of order.
Otherwise it uses the first two columns. Declared columns take precedence over names inferred from all rows in first-seen order.
Use [column aliases](../50-specifications/dataset.md#resource-parameters) to name the columns in a projection. Optional metadata comes from
same-named row properties.

Local matching ignores case and accents. The field requests up to 50 results per search. Local domains omit empty values, and Query results
with missing, null, or empty-string values are invalid. Zero and false are valid selectable values.

```html
<x-datafield type="picker" label="Icon" domain="query:x.icons" x-model="state.icon" required></x-datafield>
```

Load a DataSet once and bind it to a picker, a native selection field, and a table. Replacing the bound DataSet refreshes each consumer.

```js
state.statuses = await loader.load("dataset:x-demo:statuses?select=label,code+as+value");
```

```html
<x-datafield type="picker" x-prop:domain="state.statuses" x-model="state.status"></x-datafield>
<x-datafield type="select" x-prop:domain="state.statuses" x-model="state.status"></x-datafield>
<x-dataset x-prop:value="state.statuses"></x-dataset>
```

A searchable Query declares `search` as a string and `limit` as an integer, and returns an array of domain items with string labels.
The Query handles matching and limiting. Any additional required arguments need defaults for the picker to call it.
The built-in `x.icons` Query searches icon IDs and module metadata from the effective inventory.

Typing changes the search text. Selecting an enabled item commits its value with the normal change events. The field keeps the committed
label and icon through subsequent searches. For an assigned value, it looks for an exact match. A Query lookup checks its first 50 results
and then tries the selected value as search text. A match must have the same value and type. Unresolved values display as text, and a later
search can resolve their labels. Optional fields can clear their value to `null`. Pickers commit the item's original value type.
Native select, radio, and checkbox controls continue to use HTML string values.

Type to open and search, or open with the dropdown button, Arrow Down, Arrow Up, or Enter. Arrow keys move the highlight among enabled
items and Enter selects the highlighted item. Escape closes and restores the committed label. Tab closes and advances focus.
Delete clears an optional field while the popup is closed. Readonly fields display the selection. Disabled fields are unavailable for interaction.
A collapsed picker closes and hides its input. The popup uses CSS anchor positioning and the browser's top layer where supported.
Browsers without those features may clip options inside a confined container.

See the [picker Page API](../10-architecture/70-pages.md#domain-picker-page) for embedding the option list or presenting it on its own.

## Form assertions

`x-form-assert` receives a boolean result through its `test` property. Expression evaluation and reactive property binding belong to
[X Templates](../40-extensions/x-templates/40-bindings.md); the assertion itself only validates the resulting boolean.

```text
test = true   assertion passes; no validation error
test = false  assertion fails; one validation error
```

Use an assertion for cross-field constraints such as a minimum that must not exceed a maximum:

```html
<x-form>
    <x-datafield type="number" label="Minimum" x-model="state.min"></x-datafield>
    <x-datafield type="number" label="Maximum" x-model="state.max"></x-datafield>

    <x-form-assert
        x-prop:test="state.min <= state.max"
        label="Range">
        Minimum must be less than or equal to maximum.
    </x-form-assert>
</x-form>
```

The `message` property can supply the validation text instead of default-slot content:

```html
<x-form-assert
    x-prop:test="state.start <= state.end"
    label="Dates"
    path="Schedule"
    message="End must be greater than or equal to start.">
</x-form-assert>
```

## Validation lifecycle

An assertion does not initially show an error. Calling `validate()` marks it as validated. A failed assertion then returns one error and may show
its lightweight inline error; a passing assertion returns an empty array and does not show the inline error. `x-form` includes assertion errors in
its form-level error summary.

An `assert:change` event does not force validation before the form has been validated. After the first form validation, the same event causes
`x-form` to validate again so its summary and submission state stay current. Wizard forms aggregate only fields and assertions in the current
wizard panel.

Submission proceeds only when the combined `x-datafield` and `x-form-assert` result contains no errors.

## Public API

### Properties

| Property | Type | Default | Purpose |
| --- | --- | --- | --- |
| `test` | boolean | `true` | Condition that must be true for the assertion to pass. |
| `label` | string | `""` | Optional label included in the validation error. |
| `path` | string | `""` | Optional path included in the validation error. |
| `message` | string | `""` | Validation text; when empty, trimmed default-slot text is used. |

### Method

`validate()` marks the assertion as validated and returns either `[]` or an array containing one error with `type`, `label`, `path`, and `message`.

### Event

`assert:change` is emitted when `test` changes semantically. It bubbles, is not composed across shadow boundaries, and has this detail:

```js
{
    oldValue: boolean,
    newValue: boolean
}
```

### Slot

The default slot supplies fallback validation text when `message` is empty.
