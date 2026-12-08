# Loaders

Loaders are responsible for loading resources after they have been resolved.

The Resolver decides **where** a resource is and may provide metadata identifying **which loader** should handle it.

The Loader coordinates the actual load.

## Responsibilities

The Loader is responsible for:

* asking the Resolver to resolve a logical resource;
* selecting the resource-specific loader;
* invoking that loader with the resolved resource location and context;
* returning the loaded runtime result.

The resource-specific loader is responsible for understanding the resource format.

Global and module-qualified references use the same loaders. Qualification is resolved before dispatch, so neither the generic Loader nor a
resource-specific loader needs a separate module-qualified code path. See [Resolvers](80-resolvers.md#resource-addressing-conventions) for the
generated locator forms and rule table.

For example:

```text
icon-svg
    → fetch SVG and return an SVG element

esm-js
    → import an ES module

component-js
    → load or build a Web Component class

page-js
    → load or build a Page component

dataset-static / dataset-url
    → return a materialized DataSet JSON object
```

See [DataSets](95-datasets.md) for the supported `dataset:` locators, module-owned assets, JSON shape, and V0 boundaries.

## Requests, results, and errors

`loader.load(locators)` accepts a single resource locator string, an array of locators, or a named object whose values are locators. It does not
accept already-resolved resources. The result is a single value, an array in request order, or an object with the original keys, respectively.
Empty arrays and named objects return `[]` and `{}`; an omitted argument, `null`, or an empty string returns `null`. A successful resource can
itself return `null` or another scalar.

Independent requests can run concurrently. A batch waits for resolution, handler setup, and materialization operations to settle. One failed request
rejects with a `ResourceError`; multiple failures reject with an `AggregateError` whose `errors` are ordered by request. A resource error identifies
the requested locator and includes the resolved URL and path when known. Dispatch errors identify the requested handler when specified and retain
the original cause. A rule that does not resolve produces `RESOURCE_NOT_FOUND`; a rule that resolves need not specify a handler unless used to load
a resource.

Loading is not atomic. A failed request does not roll back successful materialization or evict another resource's successful cache entry.
While assembling results, the Loader uses a callable `cloneNode(true)` or, otherwise, a callable `clone()` when available. This gives callers
independent DOM nodes or Responses where applicable. Other values, including cached classes, are returned unchanged. A cloning exception propagates
to the caller without turning successful materialization into a failed concrete attempt or evicting its cache entry.

## Handler initialization

The Loader resolves a built-in handler name to the framework's `loaders/<name>.js`, resolves application-relative handler references under the
application base path, and accepts scheme-qualified implementation URLs. A handler module must default-export a constructor that can be called
without arguments and yields an instance with a callable `load(url, context)` method.

Within one Loader, references to the same resolved implementation URL share pending initialization and then reuse the same instance.
An initialization failure evicts that pending entry so a later request can retry. Browser-native ESM failures may persist in the module map,
so retrying initialization does not guarantee a fresh native import. Handler-instance caching is separate from Loader resource caching,
native ESM module caching, browser HTTP caching, JSON Schema resource caching, and Service Worker archive caching.

## Absolute HTTP(S) resources

`Loader.load()` accepts an absolute `http://` or `https://` URL directly. The built-in `http:` and `https:` Resolver rules treat it as a raw
remote resource and select `response-http`, which returns the browser-native Fetch API `Response`:

```js
const response = await loader.load("https://server.example/data.json");
const data = await response.json();
```

XShell does not infer a representation from the URL path, file extension, or response `Content-Type`. The caller chooses `response.text()`,
`response.json()`, `response.arrayBuffer()`, `response.blob()`, or another `Response` API. Loading a bare URL does not execute JavaScript; a
`.js` URL is not equivalent to an `esm:` resource.

The built-in HTTP(S) rules set `cache: false`, so bare URLs are not cached by the XShell Loader. Browser HTTP caching remains independent. The
current Resolver removes query strings and fragments before matching rules, so they are not included in the URL passed to `fetch`; this is a
current limitation of bare URL loading. The browser does not send URL fragments in HTTP requests in any case.

Remote requests follow normal browser security rules. Cross-origin requests require the server to permit them through CORS, and the application's
Content Security Policy must allow the destination in `connect-src`. XShell does not bypass either restriction; the checked-in default host policy
allows same-origin connections only.

```text
loader.load("https://server.example/data")
    → raw HTTP(S) resource
    → Response

loader.load("esm:...")
    → typed XShell resource
    → ES module export
```

## Timing

Each Loader registry item's `time`, and the matching `xshell:loader:resource:loaded` or `xshell:loader:resource:error` Bus event's `time`, is the
duration in milliseconds of that individual concrete resource operation. It covers the specialized handler's `load(url, context)`, not resolution,
handler selection, import or construction, cache lookup, or result cloning. Handler setup failures do not create concrete attempt records or events.
Cache hits and callers sharing a pending resource operation do not produce additional records or events.

The Loader registry retains attempt metadata (locator, URL, path, module, status, time, and an optional Component or Page description), not the
resource payload or Resolver definition. The diagnostics page's **Clear** action advances its view offset without clearing runtime history.

## Cache identity

A resolver rule can opt into Loader caching and choose how the logical resource reference contributes to cache identity:

```js
{ cache: true, cacheMode: "full" }
{ cache: true, cacheMode: "path" }
```

`full` is the default when `cacheMode` is omitted. It uses the full logical resource reference, including its query, so `object:/data.json?page=1`
and `object:/data.json?page=2` remain separate cache entries. `path` excludes only the query from cache identity, so query variants share the same
cached value and any in-flight load promise. The logical resource scheme is preserved, and fragments remain part of identity. Failed cached
operations are evicted so a later request can retry.

`cacheMode` affects only the Loader's internal cache key. It does not rewrite the requested resource, resolved resource location, registry diagnostics, or values
such as a Page instance's `src`. Use `path` only for resource types whose implementation identity is genuinely independent of query state.
Because the key is the logical reference rather than the resolved URL, two different locators—for example a global physical locator and its
module-qualified equivalent—can resolve to the same URL and still occupy separate cache entries.

Loader caching applies only to ordinary XShell resources. Filesystem and Store provider URLs are owned by their domain Services and never become
synthetic Loader resources. `Filesystems` and `Stores` each dispatch by URL scheme, import the configured implementation, validate its authored
options, construct it with a lazy Services dependency proxy, and maintain their own provider-instance cache using the implementation's optional
static `getCacheKey(url)` policy. Consequently, provider
construction does not create Loader registry entries or emit Loader resource events.

## Flow

```text
logical resource
    ↓
Resolver
    ↓
resource location + loader metadata
    ↓
Loader
    ↓
resource-specific loader
    ↓
runtime result
```

Filesystem and Store provider materialization follows a separate domain-owned flow described in the corresponding subsystem documentation.

## Examples

Loading an icon:

```text
icon:x-file
or icon:x:x-file
    ↓
/_assets/x/<generation>/icons/x-file.svg
loader=icon-svg
    ↓
SVG element
```

Loading an ES module:

```text
esm:/_assets/module1/<generation>/module.js
or esm:module1:/module.js
    ↓
/_assets/module1/<generation>/module.js
loader=esm-js
    ↓
ES module export
```

Loading a component:

```text
component:x-button
    ↓
/_assets/x/<generation>/components/x-button.js
loader=component-js
    ↓
Web Component class
```

Loading a page:

```text
page:/_assets/module1/<generation>/pages/page1.js
or page:module1:/pages/page1.js
    ↓
/_assets/module1/<generation>/pages/page1.js
loader=page-js
    ↓
Page component
```

Generated Page resolver rules use `cacheMode: "path"`: the Page implementation is identified by its path, while each Page instance retains the full
navigation `src` and query.

Markdown Page rules preserve the `.md` URL and select `page-md` with the same Page-class cache semantics. `page-md` loads the Component selected by
`xshell.ui.components.markdown` through Resolver → Loader and returns a normal Page class. Mount creates that Component with the resolved normal URL in
`src`; the Component fetches the document and owns Markdown conversion. The adapter never fetches or parses Markdown itself. An unavailable
configured Component fails through the normal Loader error path. See [Markdown Pages](70-pages.md#markdown-pages).

## Loader vs resource-specific loader

It is useful to distinguish the two responsibilities:

```text
Loader
    coordinates loading

resource-specific loader
    knows how to load a particular resource type
```

The generic Loader does not need to know how SVG, JavaScript, Components, or Pages are implemented, nor whether their logical locator was global
or module-qualified.

It only dispatches the resolved resource to the appropriate loader.

## Declarative component and Page dependencies

A definition-based Component or Page can declare `dependencies` as an object of ordinary XShell resource references. The Loader accepts that
object, resolves and loads each value through its normal path, and returns an object with the same keys and the loaded values. The corresponding
loader exposes that result to the controller as `controller({ dependencies })`.

```text
dependencies: { fileIcon: "icon:x-file" }
    ↓
Resolver → resource location + loader metadata
    ↓
Loader → loaded icon
    ↓
controller({ dependencies }) → dependencies.fileIcon
```

This feature does not add a dependency container or a second loading model. It declares resources known when a Component or Page definition is
loaded. Controller code can still use its `loader` service and `loader.load(...)` for dynamic/runtime resource loading.

If any declared dependency fails to resolve or load, the Loader waits for the dependency batch to settle and then rejects. The enclosing Component
or Page loader cannot finish creating its class or controller in either case.

## Engines

Some resource-specific loaders use additional engines.

For example, Components and Pages can use:

```text
state engine
render engine
```

Conceptually:

```text
definition-based component or Page loader
 ├─ contract / properties / public API
 ├─ controller / lifecycle
 ├─ state engine → reactive state
 └─ render engine → rendered output
```

The loader is the orchestrator. The state engine creates, observes, and notifies reactive state and requests invalidation. The render engine creates,
mounts, updates, and unmounts rendered output. Neither engine owns contracts, public APIs, controllers, lifecycle, services, property or attribute
semantics, or navigation. Not every loader needs an engine.

When a render engine emits template commands through a handler callback, that callback is a loader-provided bridge. The loader decides how the command
is handled; the callback does not transfer controller or lifecycle ownership to the render engine.

## Diagram

```mermaid
flowchart LR
    A["Logical resource<br/>icon:x-file"]
        --> B[Resolver]

    B --> C["Resolved Path<br/>/_assets/x/&lt;generation&gt;/icons/x-file.svg<br/>loader=icon-svg"]

    C --> D[Loader]

    D --> E{Resource-specific loader}

    E --> F["icon-svg<br/>SVG element"]
    E --> G["esm-js<br/>ES module"]
    E --> H["component-js<br/>Web Component"]
    E --> I["page-js<br/>Page Component"]

    H --> J["State engine<br/>+ Render engine"]
    I --> J
```

## Related documentation

* [Resolvers](80-resolvers.md)
* [Components](60-components.md)
* [Pages](70-pages.md)
* [Configuration](20-configuration.md)

## Working examples

When the host application registers the optional `x-demo` module:

- `page:x-demo:/pages/90-advanced/05-resolver-and-loader.js` demonstrates inspection, dynamic loading, keyed resource batches, caching, and failures;
- `page:x-demo:/pages/06-modules/06-dependencies.js` demonstrates declarative dependency consumption.

These are module-qualified Loader inputs rather than browser-facing navigation URLs.
