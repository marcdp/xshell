# Components

XShell V0 loads native Web Component classes or definition objects. For definitions, `component-js` validates the default implementation and its
inline `contract`, selects engines, loads dependencies, and constructs and registers an `HTMLElement` subclass.

The contract supplies public-property defaults and accessors, state-backed properties, observed attributes, reflection, public method exposure,
and validation of engine-reported slots. Descriptive metadata does not enforce values or emit events.
Pages reuse the contract and state model with Page-specific query/context initialization and lifecycle; their public API has some
[implementation differences](../10-architecture/70-pages.md).

## Documents

- [Component Contract](10-manifest.md) — Supported schema and enforcement boundaries.
- [Properties](20-properties.md) — Public values, attributes, reflection, and Page query binding.
- [State](30-state.md) — Private defaults and the `none`, `plain`, and `proxy` engines.
- [Events](40-events.md) — DOM CustomEvents, Bus events, and X Template event modifiers.
- [Slots](50-slots.md) — Public composition metadata and engine-reported slot validation.
- [Lifecycle](60-lifecycle.md) — Instance and connection lifetimes.
- [Rendering Engines](70-rendering.md) — Output ownership and engine selection.
- [Form Validation](80-forms.md) — Field validation, cross-field assertions, aggregation, and submission.
- [List View](90-listview.md) — List selection, filesystem integration, and defaults for list data fields.
- [Charts](95-charts.md) — DataSet charts with composable plots, scales, axes, and series.

See [Component Architecture](../10-architecture/60-components.md), [Pages](../10-architecture/70-pages.md), and [X Templates](../40-extensions/x-templates/index.md).

## Page keyboard shortcuts

The `x` UI module provides the `shortcuts` service and `x-button`. A standalone button can declare a keyboard shortcut in its owning Page,
including when a layout renders the button through a slot.

```html
<x-button label="Save" command="save" shortcut="Ctrl+S"></x-button>
```

Bind an array to support alternative combinations. For example, declare `state: { saveShortcuts: ["Ctrl+S", "Meta+S"] }` in the Page
definition, then bind it in the template. The button displays the first combination and uses it as the tooltip when a tooltip is absent.

```html
<x-button label="Save" command="save"
    x-prop:shortcut="state.saveShortcuts"></x-button>
```

The button registers with `shortcuts` when it mounts, replaces its registration when `shortcut` changes, and releases it on unmount or disposal.
The registration resolves the current Page through the Component controller's `getPage()` context. A successful shortcut clicks the native button,
so command buttons raise their usual bubbling, composed `command` event.

Other components can call `shortcuts.register({shortcut, host, getPage, activate})` from their mount lifecycle. The optional `getPage` callback returns
the owning Page instance. Otherwise the service looks up the Page from the host through Navigation. The `activate` callback returns `true` after
activation. The registration provides the normalized `keys` and a `dispose()` method to call when the component unmounts or is disposed.
Registering again for the same host replaces the binding.

See [Keyboard shortcuts](../30-subsystems/10-areas.md#keyboard-shortcuts) for precedence, editable-control behavior, and menu shortcuts.

## Embedded Pages in menu items

When an `x-menuitem` expands its submenu, it automatically requests focus from the first embedded Page in DOM order that implements a `focus()`
controller method. The method is optional and chooses which element in the Page receives focus. Pages within independently expandable child submenus
receive their own focus request when those submenus open.

Focus waits for lazy loading and the Page's initial render. Reopening the submenu requests focus again, and closing it discards any pending request.

The global menu in the `x` module embeds the Search Page with this menu item definition. Its `focus()` method focuses the search `x-datafield`.

```jsonc
{
    "label": "Search",
    "children": [
        {"href": "/pages/search.js", "open": "embed", "outlet": "self"}
    ]
}
```
