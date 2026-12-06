# List View Selection

`x-listview` manages direct `x-listview-item` children of its `x-listview-body`. Each item's `selected` property holds its selection state.
Changing between list, details, icons, and tiles views preserves the selection.

An item can use `value` for its generic application-defined identity and `path` for an optional path/location identity. The properties are independent:
an item may set either, both, or neither, and XShell does not copy one to the other. Use `x-prop:value` for numbers, objects, and other arbitrary
JavaScript values so the binding preserves the original value and type; a plain `value` attribute uses normal attribute semantics.

A plain click selects one item. With `multiple` enabled, **Ctrl+click** toggles the clicked item and **Shift+click** adds the range from the pointer
selection anchor to the clicked item. Without an anchor, Shift+click adds just the clicked item. Ctrl takes precedence when both keys are held.
Right-click preserves the selection if the clicked item is already selected. Right-clicking an unselected item selects it alone.

## Keyboard shortcuts

When focus enters a list with no selection, the list attempts to select and focus its first item.

| Key | Action |
| --- | --- |
| `ArrowUp` / `ArrowDown` | Select the item before the first selected item or after the last selected item, respectively. |
| `PageUp` / `PageDown` | Move up from the first selected item or down from the last selected item by up to ten items. |
| `Shift` with an arrow or page key above | Keep the current selection and add the destination item. A page jump adds just its destination. |
| `Enter` without `Alt` | Activate the first selected item in list order. |

## Hidden items

The `hidden` attribute hides an item visually. While the item remains in the list body, it still participates in selection, keyboard navigation,
indexing, and category grouping. It can remain selected and appear in event details. With `auto-scroll` enabled, a growing list can target a hidden
last item. To exclude an item from these operations, leave it out of the rendered list.

## Selection methods and events

`select(path)` sets the selection to items whose `path` exactly matches the argument. `clear()` clears the selection. These methods update the items
directly. User interactions emit a bubbling `select` event whose `value` and `path` identify the item involved and whose `values` and `paths` describe
the resulting selection. For example, on a Ctrl+click that deselects an item, the singular fields identify that item while the arrays reflect the
remaining selection.

`moveSelection(offset, extend)` moves the selection and emits `select` while keeping focus in the calling control. `activateSelection()` uses
the same activation behavior as Enter. Set `activate-on-click` to activate items with one click. Rows marked `aria-disabled="true"` are skipped
by selection and activation. For rows with `role="option"`, the list updates `aria-selected` when it changes the selection.

A double-click emits a bubbling `activate` event with the clicked item as its only entry in `values` and `paths`. `Enter` on a selected item with an
`href` invokes its link. For an item without an `href`, `Enter` emits `activate` with the first selected item in `value` and `path`, and the current
selection in `values` and `paths`. The separate `contextmenuitem` event carries `item`, `path`, `index`, and the pointer coordinates `x` and `y`.

## Filesystem list

`x-filesystem-list` enables multiple selection. Its `select` event carries `path` and `entry`, and its `activate` event also carries `paths` and
`entries`. `refresh({ selectedPath })` clears the list selection and selects the requested path if it exists. The `selectedPath` option is optional.

In the filesystem explorer, `Alt+Enter` opens properties, `F2` renames the selected entry, and `Backspace` goes to the parent directory. `Delete`
passes the selected paths to the explorer, which asks for one confirmation before deleting them.

## Pagination

`x-pager` takes a zero-based `index` and a page `size`. Supply `total` to show the result count and current range. For a source with an unknown
total, bind `hasMore` as a Boolean property with `x-prop:has-more`. The pager shows the current page number and enables Next when `hasMore` is
true. Omit the property or set it to null to use totals.

The `change` event provides the requested `index` and `size` in both modes. The consumer loads the requested page and updates the pager. With a
cursor-based source, the consumer keeps the cursors and supplies the current result's `hasMore` value.

## List data-field item defaults

`x-datafield type="list"` accepts the optional `itemDefault` property. Bind an object with `x-prop:item-default`; each Add action deep-clones that
value before appending it. When the value is absent or `null`, the Component appends `{}`. Nested objects and arrays are cloned so added items do not
share mutable values.

```html
<x-datafield type="list" add x-model="state.customer.addresses" x-prop:item-default="state.addressDefault">
    <x-datafields x-for="address in state.customer.addresses" move remove>
        <x-datafield label="Street" x-model="address.street"></x-datafield>
        <x-datafield label="City" x-model="address.city"></x-datafield>
    </x-datafields>
</x-datafield>
```

Define every property used by an item-level `x-model` binding on the default object. XShell's strict assignment semantics do not create missing
members automatically.
