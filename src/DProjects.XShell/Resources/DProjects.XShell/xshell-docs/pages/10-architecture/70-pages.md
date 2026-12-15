# Pages and layouts

```text
Page = Component + Navigation
```

A Page uses the same state/render-engine infrastructure as Components. Its JavaScript default export can be a `Page` subclass or a definition object;
`page-js` converts a definition into a `Page` subclass and orchestrates its contract, properties, public API, controller, lifecycle, and engines.
The state engine owns reactive state only, and the render engine owns rendered output only. Navigation loads and mounts a Page as a destination. State
properties marked `query: true` are initialized from query values by `page-js`, and `query: true` plus `reflect: true` enables replacement-style query
reflection for later state changes.

Definition-based Pages declare their public contract inline:

```js
export default {
    contract: {
        label: "Search",
        tags: ["navigation", "search"],
        properties: {
            queryText: {
                type: "string",
                default: "",
                state: true,
                query: true,
                context: true,
                reflect: true
            }
        },
        methods: {
            clear: { description: "Clears the search text." }
        }
    },

    template: `<p>{{ state.queryText }}</p>`,

    controller({ state }) {
        return {
            clear() {
                state.queryText = "";
            }
        };
    }
};
```

`page.schema.json` embeds the common contract from `contract.schema.json` and extends public property descriptors with Page-specific `query`,
`queryParser`, `context`, `state`, and `reflect` fields. The [shared contract model](../20-components/10-manifest.md#shared-contract-model) also defines
the Page's optional [usage examples](../20-components/10-manifest.md#usage-examples) in `contract.examples` and classification identifiers in
`contract.tags`. Page tags do not belong in presentation-oriented `meta`, and they do not affect navigation or rendering. A separate named
`contract` export is not read.

| Page property field | Runtime behavior |
| --- | --- |
| `state: true` | Adds the public property's `default` to the Page state skeleton. |
| `query: true` | Initializes that state entry from the Page `src` query. It requires `state: true`; without `queryParser`, it supports direct `string`, `number`, `integer`, and `boolean` types. |
| `queryParser: "json"` | Parses and serializes JSON query values for `object`, `array`, and `any` properties. It requires both `query: true` and `state: true`. |
| `context: true` | Copies a same-named creation-context value into state after query initialization, without type validation. The loader does not require `state: true`, though both should be declared for a public state-backed value. |
| `reflect: true` | For a `query: true` property, reflects notified state changes to the Page's query. It has no separate HTML-attribute behavior. Returning to the contract default removes the parameter. |

The loader performs these Page-specific checks and conversions in addition to JSON Schema validation. Common `required`, `readonly`, `enum`,
`ref`, and `schema` metadata does not validate Page runtime assignments.

```text
browser URL + query → Navigation → canonical Area-aware href → x-page → module resource → Loader → Page state → render engine
```

For a menu item, the browser URL may be its optional friendly `path`. Navigation resolves that path to the menu item's canonical Area-aware `href`
before it sets `x-page.src`. `x-page` then removes the Area prefix only for module resource resolution. It does not interpret menu paths, and the
Loader does not translate menu paths to hrefs. Direct navigation to the canonical href continues to work when no friendly path is used.

Navigation applies the same boundary to Area routes: an incoming Area-aware friendly route is matched before `x-page.src` is assigned, converted to
the route's canonical Page href, and supplied with extracted path parameters as query parameters. For browser-facing URLs, Navigation can reverse an
applicable canonical Page href back to its friendly route, consuming placeholder query parameters while preserving unrelated query and fragments.
Menu aliases take precedence over routes in both directions.

See [Components](60-components.md) for the contract and implementation formats. Component and Page contract DOM events are distinct from Bus events
described by Service contracts.

## Page classes

`meta.classes` is declarative Page metadata for a layout to use when it needs to vary its Page-content presentation. It is an array of strings;
when it is omitted, no Page classes are declared.

```javascript
export default {
    meta: {
        title: "Page Classes",
        classes: ["size-medium", "stack-size-wide", "stack-layout-fill"]
    },

    template: `
        <p>This Page has Stack-specific sizing and fill.</p>
    `
};
```

The active layout reads the Page's metadata when the Page loads and applies class names as declared to its own container. Main and Stack apply them
to their body wrappers, Dialog to the native dialog element, and Default and Embed to their content wrappers. A custom layout can implement the same
behavior to support Page classes.

Main, Stack, and Dialog recognize the common sizes `size-compact`, `size-narrow`, `size-medium`, `size-wide`, and `size-full`, plus `layout-fill`.
Each layout's CSS also recognizes those names with its own prefix (`main-`, `stack-`, or `dialog-`). A matching layout-specific size takes precedence
over a common size in the CSS. In the example, Stack uses `stack-size-wide` and `stack-layout-fill` at desktop widths. The Stack-prefixed classes have
no effect in Main or Dialog, where `size-medium` supplies the desktop size. Default and Embed forward the classes without adding size or fill rules.

Styles for these classes therefore belong to the layout that consumes them. The container is inside that layout's Shadow DOM, so ordinary Page
content styles do not cross the boundary to style it; layout CSS can target its own container and Page CSS can style its own rendered content.
`meta.classes` is fixed, frozen definition metadata rather than reactive Page state. On replacement, the receiving layout updates its container
from the newly loaded Page; removing or unloading a Page removes its containing layout or container with it.

## Markdown Pages

Markdown documents are also Page resources. Their browser-facing URLs keep the `.md` extension, including documentation menu destinations:

```text
page:/_assets/xshell-docs/<generation>/pages/10-architecture/100-services.md
    → Resolver (page-md, cached Page class by path)
    → page-md → normal Page → mount
    → configured xshell.ui.components.markdown Component with src="/_assets/xshell-docs/<generation>/pages/10-architecture/100-services.md"
    → fetch(src) → Markdown text → rendered DOM
```

`page-md` is a Page adapter, not a Markdown renderer. It delegates rendering to `xshell.ui.components.markdown`, loading that Component through the
normal Loader and mounting it with the resolved document URL. The configured Markdown Component owns the rendering and security policy. Unmount
detaches the component, and a later mount creates it again. Page load/unload and navigation metadata follow the normal lifecycle. The generated
file inventory may project the first suitable ATX heading as `file.resource.title` for automatic menus; `page-md` itself does not parse headings
for navigation metadata.

The current `x` module selects `x-markdown` by default. This trusted-content-only Component performs no sanitization and owns loading, Markdown
conversion, relative URL normalization, embedded-component loading, and its rendered content. A replacement Markdown Component may define a
different policy. Its `src` is a normal browser URL, without a logical resource prefix. `/_assets/...` works because the Service Worker virtualizes
that browser URL. Each Page instance retains its navigation query while the cached Page class uses the resolved Markdown resource URL.

Relative links and media resolve against `src`. For the example above, `30-modules.md` resolves to
`/_assets/xshell-docs/<generation>/pages/10-architecture/30-modules.md`. Query strings and fragments are retained. Links to other Markdown documents stay normal
`.md` links: the containing `x-page` sends ordinary internal anchors through Navigation and the Page resolver. Fragment-only links such as `#section`,
explicit protocol URLs such as `https:` or `mailto:`, and protocol-relative URLs (`//example.com/path`) retain native browser behavior. XShell's `#!`
navigation prefix remains an application link. The component does not navigate directly. See
[Markdown component inputs](60-components.md#markdown-component-inputs) for direct Markdown content and resource URL behavior.

## Declarative dependencies

Definition-based Pages use the same `dependencies` mechanism as Components. A Page implementation declares an object whose keys are exposed on
the `dependencies` object passed to `controller({ dependencies })`, and whose values are ordinary XShell resource references.

```js
export default {
    dependencies: {
        marked: "esm:x:/utils/markdown.js",
        fileIcon: "icon:x-file",
        editor: "component:x-code-editor"
    },

    template: `<main></main>`,

    controller({ dependencies }) {
        return {
            load() {
                console.log(dependencies.marked);
                console.log(dependencies.fileIcon);
                console.log(dependencies.editor);
            }
        };
    }
};
```

`page-js` resolves these declarations through the same Resolver and Loader path used by Components. All declared dependencies are resolved before
the Page class is returned and before a Page instance creates its controller. A resolution or load failure rejects the Page load before its class
or controller is created. For the common resource-reference rules and the distinction from runtime `loader.load(...)`, see
[Components](60-components.md#declarative-dependencies).

## Controller services

A definition-based Page controller receives a lazily resolved execution context through its destructured argument:

```js
controller({ state, events, query, navigation }) {
    // ...
}
```

This controller service provider is not a second general-purpose dependency-injection framework. It combines Page-specific context with named
services from XShell. It is also distinct from declarative resource `dependencies`, which the Loader resolves before controller creation and makes
available under the single `dependencies` value described in [Declarative dependencies](#declarative-dependencies).

The Page-specific values are:

* `definition` — the frozen Page definition object used to create the Page class. This is shared definition metadata/context rather than
  Page-instance state and normally is not needed by Page code. Modifying it is not supported.
* `postRender` — a function that queues a local controller method by name and optional arguments for FIFO execution after the next render. Calling it
  does not schedule a render.
* `state` — the Page-instance state object created by the configured state engine and consumed by the render engine/template. State is private
  implementation data unless a value is explicitly exposed through the Page contract; public properties and private state are not interchangeable.
* `context` — the context supplied when that Page instance is created. It is Page-instance framework context; XShell does not establish arbitrary
  context members as part of the public Page contract.
* `page` — the current Page instance. Use it only for Page-specific operations that genuinely require the Page object; prefer `state`, `query`, or
  an injected service for ordinary controller work.
* `dependencies` — the object containing resources declared by the definition's `dependencies` member. These resources are resolved before the
  Page class and its controllers are created; the loaded object belongs to that generated class rather than to one Page instance. See
  [Declarative dependencies](#declarative-dependencies).
* `query` — a newly created browser `URLSearchParams` instance on every access, populated from the query text in the Page instance's own `src`. It
  is raw Page-instance query access and performs no type conversion.

For example:

```js
export default {
    dependencies: {
        markdown: "esm:x:/utils/markdown.js"
    },

    state: {
        name: ""
    },

    controller({ state, query, dependencies, navigation, events }) {
        return {
            load() {
                state.name = query.get("name") ?? "";
            }
        };
    }
};
```

Here `dependencies` is the resolved declarative-resource object, `navigation` and `events` resolve through the Page Services scope, and `state` and
`query` are Page-specific values. Destructuring requests the values; it does not make them public Page properties.

Definition-based Pages can also request `moduleInstance` or `moduleController`. These refer to the runtime Module that owns the Page resource and
its controller, using the Module ID captured when the Page class is loaded. Navigation context is separate from resource ownership.

Names other than the Page-specific values resolve through the Page's owner Services scope. Core/runtime services are registered during XShell
initialization, and configured services are registered from `xshell.services`; code can request available services naturally, for example
`controller({ navigation, bus, loader })`. A missing name fails service resolution; Page injection does not manufacture unknown services.
`navigation` is the shared service for navigation operations; it is not the current Page's `query` object.

`events` and `timer` are registered transient services. Every access creates a different helper owned by the Page scope. That scope supplies an
explicit controller-dispatch context so string callbacks still invoke the correct controller method, while function callbacks remain ordinary
functions. Helpers survive unmount/remount and are disposed with the scope during final unload; Events removes listeners and Timer cancels pending
work.

Each definition-based Page instance creates an independent Services scope directly from the application root during construction, before its
controller factory runs. Ordinary controller service names resolve through that scope, and `controller({ services })` returns the same scope.
Singletons remain application-wide, scoped services are reused only within that Page, and transients are constructed per resolution. The scope is
preserved across unmount/remount and disposed after controller unload and existing Page cleanup during final unload. Page and Component scopes are
independent even when a Component is rendered inside the Page; no DOM-derived scope hierarchy exists. A class-based Page export bypasses
definition-based controller construction and is unchanged.

## Query reflection ownership

`page-js` owns the contract decision about which state-backed properties are query-enabled and reflected. `Page.replaceQuery(query)` is the Page-level
patch API: despite its name, it patches the Page's current query parameters; it does not replace the complete query map. It delegates to Navigation,
uses replacement semantics, removes parameters whose value is `null`, leaves parameters whose value is `undefined` unchanged, and does not reload the
Page. For example:

```js
page.replaceQuery({
    "page-index": "3", // set or replace
    filter: null         // remove
});
```

Each supplied value sets or replaces that query parameter, `null` removes it, and `undefined` leaves it unchanged; unrelated existing query parameters
are preserved. Navigation owns stack mutation and browser URL serialization. Only Pages represented in the navigation stack affect the browser URL; dialog
and embedded Pages may update their local `Page.src` query without changing the main browser navigation.

Query reflection synchronizes the active invocation's URL and preserves its Page instance, controller, and Services scope. `Page.replaceHash(hash)`
updates its fragment with the same lifecycle behavior. Explicit navigation and browser history restoration create a new invocation when the resolved
query changes, and the new Page initializes its query-bound properties from the destination. See
[Page invocations and browser history](120-navigation.md#page-invocations-and-browser-history).

Generated Page resolver rules use `cache: true` with `cacheMode: "path"`. This makes Page implementation identity path-based: Page URLs that differ
only by query reuse the same cached implementation/class. Page instance and navigation identity remain the complete path plus query. `x-page`
therefore constructs each instance with its original full `src`, and `controller({ query })`, `query: true` initialization, and query reflection all
continue to use that instance-specific query. The Resolver already removes query before producing the URL passed to `page-js`, so JavaScript Page
modules are imported by path rather than creating query-specific browser module identities.

Definition-based Pages use the same public-property and state-default rule as components and layouts: `contract.properties[*].default` is
canonical for public properties, while `definition.state` supplies private/internal defaults. A state-backed public property may be repeated in
`definition.state` only with a structurally equal value; a non-state-backed public property may not be repeated there.

## Query-string initialization

Page properties opt into query-string initialization with `query: true`. The Page loader reads the query portion of that Page's own `src`, converts
the property name from camelCase to kebab-case, and applies the value to state before creating the controller. Without `queryParser`, only `string`,
`number`, `integer`, and `boolean` properties are supported. Missing parameters leave the contract default unchanged; malformed numeric, integer, or
boolean values reject Page creation. Boolean values are `true`, `1`, `false`, and `0`, with the textual values matched case-insensitively.

`queryParser: "json"` is the Page-specific structured-value option. It requires `query: true` and `state: true`, and supports `object`, `array`, and
`any`. Object properties accept only non-null, non-array JSON objects, array properties accept only arrays, and `any` accepts every valid JSON value,
including `null` and JSON scalars. Malformed JSON and type mismatches reject Page creation. For example:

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

`/page.js?args=%7B%22path%22%3A%22%2Fdocs%2Ffile.txt%22%7D` initializes `state.args` to `{ path: "/docs/file.txt" }`.

Query binding does not imply HTML attributes or reflection. Properties without `query: true` never consume Page query parameters. When `reflect: true`
is also present, a state change is serialized back to the Page query using canonical scalar values (`true`/`false` for booleans); returning to the
contract default removes the parameter. Normal Components do not perform this Page-specific initialization or URL reflection.

JSON-reflected properties use `JSON.stringify`. JSON `null` is the query value `"null"`, distinct from the `null` patch value used internally to
remove a parameter. Values that JSON would omit or coerce are rejected rather than serialized lossily. Reflection still depends on state-property
notifications and does not observe deep object or array mutations. It does not add JSON serialization to `navigation.navigate({ params })`;
Navigation retains ownership of URL encoding and stack handling.

Injected `query` and contract-property query binding can coexist, but they serve different purposes:

```text
controller({ query })
    raw URLSearchParams access; values remain strings

contract property query: true
    declarative, typed, validated initialization of a state-backed public Page property
```

For a Page `src` ending in `?name=lucas&count=123&tag=a&tag=b`, the injected object supports ordinary browser APIs:

```js
query.get("name");  // "lucas"
query.get("count"); // "123"
query.has("debug"); // false
query.getAll("tag"); // ["a", "b"]
```

Repeated parameters are preserved and all values remain strings. In contrast, a contract property such as the following is initialized in state
before controller creation and is converted and validated as an integer:

```js
export default {
    contract: {
        properties: {
            count: {
                type: "integer",
                default: 0,
                state: true,
                query: true
            }
        }
    },
    template: `<p>{{ state.count }}</p>`
};
```

Both raw `query` access and contract-property binding read the Page instance's own `src` and exclude any trailing fragment from the query text.

## Page lifecycle

A Page instance is loaded once and can be mounted and unmounted repeatedly. `x-page` preserves the Page controller and state while its host is
temporarily disconnected, then remounts that same instance when the host reconnects. Replacing the resource, and `removePage()`, are final
destruction paths: they unmount the current Page and then unload it before the instance is discarded. Page render engines and page styles belong
to each mount; Page state, controller, and its Services scope belong to the Page instance until final unload. Scope-owned timers, event listeners,
and other disposable services share that lifetime. See the component
[Lifecycle](../20-components/60-lifecycle.md) contract for the complete sequence.

`x-page` may prepare Page loads concurrently, but it replaces Pages one at a time. When `src` changes during a load, only the most recent candidate
may begin replacement; obsolete candidates are unloaded without affecting the active Page. Once replacement begins, unmounting and unloading the
current Page, then installing and mounting the new Page, complete in order before another replacement begins, even if a newer navigation starts meanwhile.

Mounting does not recreate the controller or Services scope. Final unload disposes the scope-owned helpers and releases the controller.

A definition-based Page may provide `style` as one CSS source string. `page-js` scopes that source to the mounted Page host; arrays of CSS strings
are not supported.

Components can obtain their containing Page from the `<x-page>` host with the `getPage()` service. Their lookup and
`<x-page>` `load` event semantics are documented in [Containing Page lookup](60-components.md#containing-page-lookup).

## Layouts

Layouts are presentation containers for Pages. They do not resolve routes. Checked-in layout names are `default`, `dialog`, `main`, `stack`, and
`embed`, configured under `xshell.ui.layout`. `x-page` currently uses `embed` when no layout is supplied; Navigation assigns `main` to the
root page and `stack` to additional pages. Dialog and embed are also navigation opening modes.

`x-page` selects a layout through `xshell.ui.layout.<context>`. In `page-js`, a definition-based Page resolves each engine from Page `meta`
first, then `modules.<id>.defaults.page`, which bootstrap has already completed. The loader supplies no additional fallback. Stack rendering uses
the same encoded stack and layouts in both navigation modes; see [Navigation](120-navigation.md).

`xshell.ui.layouts.dialog` selects the layout for a Page opened in dialog context. Core Navigation supports that presentation independently of
the optional Dialog service registered by `x`. The `x` module supplies the standard Dialog Pages configured through
`xshell.services.dialog.options.confirm`, `message`, `prompt`, and `picker`.

See [Navigation](120-navigation.md), [Configuration](20-configuration.md), and [Loaders](90-loaders.md).

## Domain picker Page

The generic picker Page is available as `page:x:/pages/picker.js`. An `x-page` host uses `src="x:/pages/picker.js"` and can use
`layout="embed"`. Set the host's `context` before mounting. The Page reads `domain` and the selected `value` from context and returns
a normalized domain item in the host's `result` when it dispatches `close`.

```js
const host = document.createElement("x-page");
host.context = {domain: "query:x.icons", value: "x-folder"};
host.layout = "embed";
host.src = "x:/pages/picker.js";
host.addEventListener("close", async () => {
    const item = host.result;
    await host.removePage();
    host.remove();
    // Use item.value and item.label.
});
container.append(host);
```

The Page searches arrays, key/value text, and materialized DataSets locally. DataSet resource searches carry the current keyword and limit
to the configured loader. Query domains run through the Queries Service. Typed searches wait for a 200 ms pause before loading results.

For a custom search control, set `context.deferSearch` to `true`. When the host loads, call `host.page.search({keyword})`,
`host.page.moveSelection({direction: 1})` (or `-1`), and `host.page.acceptSelection()`. Call `cancelSearch()` when hiding a retained
Page. The `pickerhighlight` event carries the rendered listbox and highlighted option IDs. A control in the same DOM root can use them
for its combobox relationships. See [Searchable domains](../20-components/80-forms.md#searchable-domains) for source and item rules.

## V0 API boundaries

Unlike generated Web Components, generated Pages do not install public-property accessors or HTML attribute bindings.
Contract state-backed properties participate in the state skeleton, query binding, and context initialization.
`context: true` copies matching context values into state after query parsing without type checks; the loader does not require `state: true` for
that flag, so author both when context should initialize a declared public state value. Non-state-backed property defaults are not Page state.

Only declared `contract.methods` are exposed, with callable-controller/collision checks. The current Page method bridge forwards one parameter;
additional arguments are lost. Parameter/return metadata is descriptive.
Page injection supplies `definition`; it does not supply Component-only `host`, `module`, or `moduleConfig` aliases.
Use `page.host` for the mounted host and a registered service for other capabilities.

Implementation meta accepts `id`, `title`, `description`, `icon`, `classes`, `renderEngine`, `stateEngine`, and `shadowRootOptions`. When `meta.id`
is omitted, `page-js` derives it from the resource filename before creating the Page class; the Page schema therefore does not require authors to
provide it. `title`, `description`, and `icon` initialize Page presentation metadata; `classes` is consumed by layouts as described in
[Page classes](#page-classes); engine names select the implementations described above.
`shadowRootOptions` is schema-accepted metadata but is not consumed by the current Page loader.

Pages reject render-factory-reported slots. The built-in definition render engines are `html` and `x`; `html` reports no slots, so that check is not a
raw template scan.
See [Dialogs](../30-subsystems/30-dialogs.md) for standard Page helpers and result/cleanup limitations.
