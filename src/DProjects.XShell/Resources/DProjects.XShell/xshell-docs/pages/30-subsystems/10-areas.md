# Areas

An Area is a navigation context with a prefix, selected menu slots, and configured routes. Several Areas can expose the same loaded resource.
Navigation owns browser URLs, history, Page stacks, and activation.

## Configuration and ownership

Configure `xshell.services.areas.options.default` and `xshell.services.areas.options.definitions` in the application manifests.
Each definition can supply `prefix`, `label`, `icon`, `description`, `order`, `menus`, and `routes`. The `menus` map assigns logical slots to named Menus definitions.
An unknown default Area, an invalid route, or an invalid menu selection fails startup. The configured default appears first, then Areas sort by `order` and `label`. With a null default, the first
sorted Area becomes the initial current Area.

```jsonc
{
    "xshell": {
        "services": {
            "areas": {
                "options": {
                    "default": "customers",
                    "definitions": {
                        "customers": {
                            "prefix": "customers",
                            "label": "Customers",
                            "menus": { "navigation": "report-navigation" },
                            "routes": { "/reports/{id}": "/pages/report.js" }
                        },
                        "inventory": {
                            "prefix": "inventory",
                            "label": "Inventory",
                            "menus": { "navigation": "report-navigation" }
                        }
                    }
                }
            },
            "menus": {
                "options": {
                    "definitions": {
                        "report-navigation": {
                            "label": "Reports",
                            "items": [{
                                "id": "reports", "label": "Reports", "path": "reports",
                                "href": "/pages/report.js", "default": true
                            }]
                        },
                        "shortcuts": {
                            "scope": "global",
                            "items": [{ "label": "About", "href": "/pages/about.js" }]
                        }
                    }
                }
            }
        }
    }
}
```

## Menus and home

Menus owns definitions under `xshell.services.menus.options.definitions.<name>`. Any selected module manifest can extend the same definition.
Bootstrap normalizes each manifest's resource references and applies the [generic configuration merge](../10-architecture/20-configuration.md#merge-and-precedence).
A matching non-empty string item ID merges in place within its sibling array, including nested `children`. Later metadata values follow ordinary
configuration precedence. Identified items can omit a label supplied by an earlier manifest. A targetless identified group with children can use
an empty effective label.

Each definition can supply `scope`, `label`, `description`, `icon`, `items`, and `sources`. The default scope is `"area"`.
Missing display metadata defaults to the definition name, an empty description, and a null icon. The optional numeric `order` is a sorting
priority within the containing menu. Lower values appear first, including negative values. The default is zero. Menus sorts each sibling
collection independently. Items from different modules can share a priority. At equal priority, items sort by effective label using
`localeCompare()`. Identical priorities and labels preserve relative order from the merged array.
Separators use their literal label `"-"`, and unlabeled groups use an empty label. Give a separator an explicit priority when it needs
to divide specific sets of items.

Menus contextualizes each selected Area menu independently. It applies the Area prefix to local `path` and `href` and leaves external URLs intact.
Use a bare relative string such as `"reports"` for an authored friendly path and `"/pages/report.js"` for a manifest-relative resource. The
example produces `/customers/reports` as the friendly path and `/customers/_assets/reports/<generation>/pages/report.js` as its canonical
Area-aware href. Menu items expose the canonical target's module id when the href uses the assets namespace. Targetless entries have a null
module. Areas can expose resources from any loaded module through their menu selections and route definitions. Module dependencies govern loading.

Areas derives `home` at startup from the selected Area-scoped `navigation` menu. The default search visits parents before children and uses
`path || href`. A targetless default ends that search in its sibling array. The first depth-first destination supplies the fallback when
the default search yields no destination. An Area without a navigation destination has a null home. Source refreshes leave the startup home fixed.

```javascript
const navigation = menus.getMenu("navigation");
const preferences = menus.getMenu("preferences");
const inventoryMenus = menus.getMenus("inventory");
```

`getMenu(name, areaId)` resolves a global definition by its canonical name or a slot in the requested or current Area. Area slots can select only
Area-scoped definitions and must use names distinct from every global menu. Invalid selections and name conflicts fail before module controllers
start. `getMenus(areaId)` lists the contextual slots in selection order, then every global definition once in configuration order. An unknown
explicit Area yields `null` or `[]`, respectively. Global definitions are available even without configured Areas. Effective definitions and
their item trees are read-only. Read `menu.items` again after a change event to obtain the latest snapshot.

`menus.resolvePath(path)` asks Areas which Area owns the path and searches only that Area's contextual menus for an exact friendly alias with an
`href`. It returns `null` if the path has no owner or no matching alias. Menus checks all slots and descendants during startup and source refresh.
Every navigable alias must belong to the Area exposing it. Aliases in another Area, in the reserved global navigation namespace, or outside all
Areas fail validation. Targetless groups can keep organizational paths and are exempt from this check. Repeated aliases may share a destination,
including its default query parameters and fragment. Conflicting destinations fail with the Area, path, and contributing slots.

`menus.resolveHref(href, areaId)` matches canonical identity
without query parameters or fragments. A supplied Area ID or a recognized non-empty href prefix limits the lookup to that Area. For an unqualified
href, Menus searches effective destinations in the current Area, then the other Areas in their configured sort order. `menus.getMenuitemBreadcrumb(href, areaId)` returns the matching Area's depth-first ancestor
chain for the canonical Area-aware href. Breadcrumb entries carry `path` and `href` for navigation.

### Embedded Pages

Set `open: "embed"` and `outlet: "self"` to host a Page inside a menu item. The optional `loading` property controls when that Page loads.
The default, `"lazy"`, loads the Page as it comes into view. Use `"eager"` to start loading when the embedded Page host connects, even
while its parent menu is collapsed. The global Search Page uses the lazy default.

### Sources

Set `sources` to an ordered array of objects with a `source` string and optional merge `id`. Menus applies each source's root items in array
order after the static definitions, merging identified siblings. Use `childrenSource` on a visible item to merge a registered source into
its children. Use an inline `source` placeholder in `items` or `children` to place a registered source's items together at a specific position.

```jsonc
"items": [
    { "source": "profiles", "order": -10 },
    { "label": "-" },
    { "id": "appearance", "label": "Appearance", "href": "/pages/preferences/appearance.js" }
]
```

A placeholder accepts a nonempty source name and optional numeric `order`. The sibling sort positions the entire block. Within the same
priority, placeholders retain their positions while visible items sort alphabetically around them. The items inside each block sort by
their own priorities and labels. An empty source contributes zero items.
Generated items can contain nested placeholders and `childrenSource`. References back to an active source in the same expansion branch
cause a circular-source error. Independent uses of the same source share its resolved items within a menu projection.

Use registered sources in global and Area menus. Area root `sources` also accept inventory directories. A root source starting with `/`
names an inventory directory relative to the manifest.

```jsonc
{
    "management": {
        "items": [{ "label": "Customers", "childrenSource": "customer-pages" }],
        "sources": [
            { "id": "customers", "source": "/pages/customers", "path": "customers", "default": true },
            { "id": "inventory", "source": "/pages/inventory", "path": "inventory", "default": false },
            { "id": "tools", "source": "report-tools" }
        ]
    }
}
```

An inventory source accepts an optional Area-relative `path` prefix and boolean `default` for its generated root. In the `/main` Area, the
example generates roots at `/main/customers` and `/main/inventory`, and descendants such as `/main/customers/help` and `/main/inventory/help`.
Leading and trailing slashes on the prefix are optional. Use `"literal:/customers"` to author a leading slash in a manifest. The `source` resource
path resolves against its module. An omitted or empty prefix uses the Area root. An omitted `default` keeps the root eligible for home selection,
with the first eligible destination winning in menu order. Generated inventory roots retain their positions at priority zero, including
their relative order from the `sources` array. Set `default: false` to skip the default search for that root. It remains
eligible for the ordinary home fallback. Registered source references accept `id` and `source`.

An inventory source selects its module inventory by the normalized asset path. Menus generates entries for JavaScript, HTML, and Markdown
Pages. HTML Page hrefs use `.js`, and Markdown keeps `.md`. Directory index Pages provide directory destinations. Numeric file and directory
prefixes determine generated priority and are removed from labels and friendly path segments. Entries without numeric prefixes follow
numbered entries. Equal priorities sort by effective label, including titles supplied by Page metadata. Page metadata can also supply a
description and icon. The module label names the generated root item.

Module controllers call `menus.registerSource(name, source)` during initialization. The source's synchronous `resolve()` returns an array
of menu definitions. A source can list Bus events in `dependsOn`, or call its installed `source.refresh()` after asynchronously preparing new
data. Static global snapshots are available to module controllers. After the controllers start, Menus completes the global and Area snapshots
and reports any unregistered source references.

A refresh reprojects every menu using that source and reuses other source results. Menus checks affected Area aliases before publishing any
snapshots. An invalid projection throws and preserves the previous snapshots. On an effective change, Menus replaces the affected
read-only item snapshots and emits `xshell:menus:change`. Global menu objects retain their identity. A removed root or child source override exposes
the original static entry again.

Visible items can declare `selected` and `suffix`. An omitted `selected` allows
presenters to derive selection from Navigation where applicable.

## Routes

Declare Area-relative patterns and non-empty Page target strings under `xshell.services.areas.options.definitions.<area-id>.routes`. Multiple
manifests can extend the same Area. Bootstrap normalizes targets against their declaring manifests before applying the
[generic configuration merge](../10-architecture/20-configuration.md#merge-and-precedence). Pattern keys stay literal. Distinct keys keep their
merge order, and a later value for the same key replaces the earlier value in place.

The Areas service validates patterns before module controllers execute. The effective `area.routes` array and its descriptors are read-only:

```jsonc
[
    { "path": "/reports/{id}", "href": "/_assets/reports/<generation>/pages/report.js", "module": "reports" }
]
```

The `module` field identifies the owner of the canonical resource, or is null when no module owns the target path. An Area without route
declarations exposes an empty array. [Navigation](../10-architecture/120-navigation.md#menus-routes-and-canonical-targets) matches routes within
the owning Area and generates public URLs. Menu aliases take precedence, followed by the first matching pattern in effective declaration order.

## Navigation context

An Area prefix marks a navigation context; `/_assets/<module-id>/...` marks resource ownership. Effective menu `path` and `href` values are Area-aware
after composition; neither should be described as an unprefixed physical resource URL. Route descriptors remain Area-relative until Navigation
resolves them. A configured `"inventory"` or
`"/inventory/"` normalizes to `"/inventory"`. Empty or root prefixes normalize to `""`. Overlapping Area prefixes are supported. Areas uses the
longest prefix that matches on a segment boundary to determine which Area owns the path. An empty-prefix Area can own paths outside more specific
Areas. Navigation resolves a friendly path through `menus.resolvePath(path)` to its canonical Area-aware href. At page load,
`x-page` removes the matched Area prefix before module resource resolution while retaining the prefixed canonical URL for navigation and
breadcrumbs.

When Navigation emits `xshell:navigation:end`, Areas resolves the current Area from the URL. A change emits `xshell:area:change`.
The Main sidebar reads the Area associated with its owning Page and refreshes on Area and dynamic menu changes.

`areas.globalPrefix` exposes the effective [global navigation prefix](../10-architecture/120-navigation.md#global-navigation).
`areas.resolveAreaId(href)` returns `null` for this namespace before testing any Area, including an empty-prefix Area. A global Page therefore
leaves the active Area intact and has no Area menu or Area-derived breadcrumb. `areas.getAreas()` lists the configured Areas only.

## Global menus

Set `scope: "global"` for menus available throughout the application. Global lookups use their definition names. Their hrefs keep the normalized
resource paths. Global definitions support static items and registered runtime sources. Area home, alias, and breadcrumb lookup use the Area-scoped menu projections.

## Keyboard shortcuts

The `x` UI module registers the `shortcuts` singleton. It resolves shortcuts in three scopes. Global menu shortcuts apply throughout the application.
Area menu shortcuts apply to the current Area. [Page shortcuts](../20-components/index.md#page-keyboard-shortcuts) belong to individual mounted Pages.

Declare `shortcut` on a root or nested menu item as a string or a non-empty array of strings. Each entry is an independent combination, and the
menu displays the first entry as its hint. For example, `"shortcut": ["Ctrl+K", "Meta+K"]` gives one item both combinations. Shortcut arrays concatenate under the ordinary manifest merge. An incoming string or array of a different type replaces the previous value.

XShell activates the effective item through its mounted menu control when available. Commands
raise the usual bubbling UI `command` event. Links use their friendly `path` or canonical `href` and retain their Page presentation mode or browser
`target`. When a command or link has no mounted control, XShell dispatches the command in the current Page or uses Navigation with that Page's
context. A group with children and no direct action needs a mounted menu control to toggle its submenu.

The bundled global Search item opens its submenu with `Ctrl+K`. The submenu loads the embedded Search Page and uses its existing focus behavior.
Pressing the shortcut again closes the submenu.

```jsonc
{
    "scope": "global",
    "items": [{
        "id": "search",
        "label": "Search",
        "icon": "x-search",
        "shortcut": "Ctrl+K",
        "children": [{ "label": "Search Options", "href": "/pages/search.js", "open": "embed", "outlet": "self" }]
    }]
}
```

Use one or more distinct modifiers (`Ctrl`, `Shift`, `Alt`, `Meta`), followed by one logical key. Parsing ignores case, modifier order, and
whitespace around each token. The pressed modifiers must match exactly. `Ctrl` is Control on every platform. The key is matched using
`KeyboardEvent.key`, so printable characters follow the active keyboard layout. Supported keys are ASCII letters, digits, punctuation
(including `,` and `Plus`), `Space`, `F1` through `F24`, the four `Arrow` keys, `Enter`, `Escape`, `Tab`, `Backspace`, `Delete`, `Insert`,
`Home`, `End`, `PageUp`, and `PageDown`. For example, `Ctrl+Shift+P`, `Alt+F`, `Meta+K`, and `Ctrl+,` each describe one combination.

XShell checks the focused Page first, then its enclosing Pages up to the foreground navigation root, and then the Area and global menus together.
When focus is outside the foreground Page tree, Navigation selects the latest dialog, the top stack entry, or the main Page. XShell skips
disconnected, disabled, and hidden Page controls. If multiple eligible controls on the same Page claim the same combination, XShell logs an
ambiguity and stops resolving that combination. Different Pages can use the same shortcut independently.

If several enabled menu items across the current Area and global menus claim the same normalized combination, XShell disables that binding and
logs the conflicting items. Other combinations on those items remain active.
Repeated declarations of the same combination on one item count as one binding. Invalid combinations are ignored with a diagnostic.
Area changes and effective menu updates refresh menu bindings independently of Page registrations. Disabled menu items and their descendants are
skipped. A collapsed app sidebar hides shortcut hints while its bindings remain active. Buttons rendered by menu presenters use the menu
registration and display its hint.

In inputs, textareas, and editable content, XShell accepts registered printable shortcuts with `Ctrl` or `Meta` and without `Alt`. This includes
`Ctrl+K` for Search, `Ctrl+S` or `Meta+S` for Save, and `Ctrl+P` or `Meta+P` for Print. Space, navigation and deletion keys, and the usual select,
copy, paste, cut, undo, redo, and rich-text editing chords stay with the editor. XShell ignores repeated, composing, AltGraph, and already-canceled
key events. A successful activation prevents the browser's default action. Browsers and operating systems can reserve combinations before the
application receives them.

### Viewing registered shortcuts

Open **Preferences → Keyboard shortcuts** for a read-only overview of Global, Area, and Page bindings. Search by combination, action, description,
context, or scope, or show only conflicts. The Page refreshes when the Area, effective menus, or navigation changes. Use **Refresh** to capture
other changes, such as a control registering a shortcut or becoming disabled.

The synchronous `shortcuts.list()` method returns a detached diagnostic snapshot without changing bindings or activating any action. Each row
contains `key`, `scope` (`global`, `area`, or `page`), `context`, `label`, `description`, `icon`, `available`, and `conflict`. Valid alternatives
appear separately; equivalent combinations on one action appear only once. Global and Area rows come from the effective menus. Page rows are limited
to registered controls with a resolvable Page owner; the service does not discover shortcuts in unmounted Pages.

`available` describes eligibility before conflict suppression and focus checks. A Page control outside the foreground navigation tree is unavailable;
even within that tree, embedded Page shortcuts depend on focus. `conflict` identifies competing effective menu items or eligible controls in the same
Page instance. Page precedence over menus and reuse across separate Page instances are not conflicts. The snapshot cannot detect browser or operating
system reservations and does not guarantee that an eligible shortcut will fire.

## Workspace

The `x` module's Workspace Page takes the menu identifier in its `menuName` property (`menu-name` in the URL) and the selected menu item ID
in `item`. It uses the effective menu's label, description, and icon for Page metadata and displays the menu tree in its sidebar.

Give each navigable Workspace item a stable, non-empty `id` that is unique throughout the effective menu tree. Contributions with the same ID
in one sibling array still merge under the generic manifest merge. Separators, command items, and groups without a Page target do not need IDs.

Workspace uses `item` to restore an enabled section that opens in its `content` outlet. Menu items default to `open: "embed"` and
`outlet: "content"`. If the requested ID is missing or ineligible, Workspace selects the first eligible item in depth-first menu order.
A missing menu or a menu with no eligible items leaves the content empty.

Workspace reflects the selected section ID by replacing the current URL. Activating a menu item honors its configured `open` and `outlet`.
Opening another Page or navigating within the embedded Page preserves the section selection. Navigation restores stacked Pages from the browser URL.
Use `show-title=false` to hide the embedded Page heading. The former `src` query parameter has been removed.

See [Preferences](110-preferences.md) for links to individual sections.

## Working example

When the host application registers the optional `x-demo` module, `page:x-demo:/pages/03-navigation/02-areas.js` provides a live Area and composed-menu
inspector. The locator identifies the cookbook Page through Resolver → Loader; it is not a browser-facing navigation URL.
