# Component Properties

This document establishes properties as the public programmatic API of an XShell component.

## Conceptual contract

Properties are values that component consumers may read or write. They are distinct from internal state, even when a component explicitly
synchronizes a property with a state value.

`contract.properties[*].default` is the canonical default for every public property. A definition must not supply a competing public-property
default through `definition.state`.

## Attributes

`attribute: true` observes the derived kebab-case HTML attribute (converted from the camelCase property name).
`attribute: false` or an omitted `attribute` does not observe incoming HTML attributes. `reflect` separately controls outgoing attribute reflection.

Attribute conversion handles strings directly, numbers with `Number`, booleans as presence except values `"false"`/`"0"`,
and object/array text with `JSON.parse` (falling back to raw text on failure). Integer/date/function/any labels have no special conversion.
These conversions do not enforce all contract types on programmatic assignment.

An observed property may opt into `attributeParser: "json"`. That parser applies `JSON.parse` to valid incoming attribute text and falls back to
the original string when parsing fails. It is property-specific and does not change the default conversion of other `type: "any"` attributes.
Property assignment, including XTemplate `x-prop` binding, bypasses attribute parsing and preserves the supplied JavaScript value.

Empty-object state entries also enable prefixed attribute maps: for example `settings-color="red"` fills `state.settings.color`.
For public entries this needs `state: true`, `attribute: true`, and an empty-object default.
Private empty-object state gets this behavior without descriptor flags. Present map attribute values are strings; removal writes null.

Component contract property metadata combines common fields such as `label`, `description`, `type` or `ref`, `schema`, `default`,
`required`, `readonly`, and `enum` with Component-specific `state`, `attribute`, `attributeParser`, and `reflect`. The embedded contract is
validated through `component.schema.json`. Page-only `query` and `context` fields are not accepted by the Component schema.

For Components, `reflect: true` writes the derived kebab-case attribute even when incoming observation was not enabled.
False/null/undefined remove it, true writes an empty attribute, and other values use `setAttribute` coercion, not JSON serialization.
State-backed reflection needs engine notifications; non-state-backed Component setters reflect directly.
For Pages, reflection requires `query: true` as well. No HTML property/attribute bindings are installed on the generated Page class.

`required`, `readonly`, and `enum` are metadata, not runtime value/presence/mutability checks.

The Component loader installs a setter even when a property declares `readonly: true`. The two dynamic editors, `x-template` and
`x-schema`, install their own getter-only `ready` properties so assignments cannot override renderer readiness. Other components
that require runtime enforcement need their own property handling. Applying `readonly` in the generic loader would require a separate
compatibility decision for existing properties and consumers. See [Dynamic template and schema editors](80-forms.md#dynamic-template-and-schema-editors).

## Property-to-state synchronization

A contract may mark a property with `state: true`, expressing an intended explicit relationship with internal state. This must not be interpreted
to mean that every property automatically maps to state.

For a state-backed property, `definition.state` may repeat the property name only as a readability aid. The repeated value must be structurally
equal to the contract default, including nested arrays and plain objects. The loader validates that equality and always initializes runtime state
from `contract.properties[*].default`; it ignores the duplicate definition value after validation. A property without `state: true` must not appear
in `definition.state`.

The Component loader creates public accessors from the contract; the Page loader does not create those accessors. State-backed properties use the
corresponding runtime state entry; other public
properties retain their contract default independently of internal state.

## Query-string initialization

`query: true` is Page-specific metadata. It allows the initial value of a state-backed Page property to be supplied by the query string in the
Page `src`; it is not part of a Component contract.

The query parameter name is the property name converted from camelCase to kebab-case. For example, `customerId` maps to `customer-id` and
`pageIndex` maps to `page-index`. A query value overrides the contract default before the controller is created and before its `load()` handler runs.

`query: true` requires `state: true`. Without a parser it supports only `string`, `number`, `integer`, and `boolean` properties. Strings are preserved,
numbers must be finite, integers must be whole numbers, and booleans accept `true`, `1`, `false`, or `0` (case-insensitive for the words). Empty string
values are valid for strings; malformed numeric or boolean values reject Page creation. If the parameter is absent, the contract default remains
unchanged.

A Page property may instead declare `queryParser: "json"` together with `query: true` and `state: true`. This parser supports `object`, `array`, and
`any`: objects must be non-null, non-array JSON objects; arrays must be JSON arrays; and `any` accepts every valid JSON value, including scalars and
`null`. Malformed JSON and values that do not match the declared type reject Page creation. `queryParser` is Page-specific and is not accepted by the
Component schema.

```js
args: {
    type: "object",
    default: {},
    state: true,
    query: true,
    queryParser: "json",
    reflect: true
}
```

For `/page.js?args=%7B%22path%22%3A%22%2Fdocs%2Ffile.txt%22%7D`, the state value is `{ path: "/docs/file.txt" }`. When reflection is enabled,
notified state changes use `JSON.stringify`; the literal JSON value `null` is reflected as `?args=null`, while returning to the contract default removes
the parameter. Values that JSON would omit or coerce, including `undefined`, functions, non-finite numbers, sparse arrays, cycles, and non-plain
objects, are rejected instead of being serialized lossily.

For example, a reflected query-backed Page property follows this lifecycle:

```js
export default {
    contract: {
        properties: {
            pageIndex: {
                type: "integer",
                default: 0,
                state: true,
                query: true,
                reflect: true
            }
        }
    },
    template: `<p>{{ state.pageIndex }}</p>`
};
```

```text
/page.js?page-index=3  →  state.pageIndex === 3
state.pageIndex = 4    →  /page.js?page-index=4
state.pageIndex = 0    →  /page.js
```

`query: true` allows Page query initialization into state. Adding `reflect: true` also reflects later state changes to that Page's query; returning to
the contract default removes the query parameter.

Query initialization does not imply `attribute` or `reflect`. With `reflect: true`, later state changes patch the Page's own query parameters using
replacement semantics; properties without `reflect: true` remain input-only. This behavior is Page-specific.

Reflection responds to state-engine property notifications; it does not track deep mutations within an object or array. Navigation continues to
encode query strings and manage its stack. Objects passed directly through `navigation.navigate({ params })` are not automatically JSON-serialized.

## Related documentation

- [Components](index.md)
- [State](30-state.md)
- [Component Contract](10-manifest.md)
- [Properties and State ADR](../60-adr/0004-properties-and-state.md)
