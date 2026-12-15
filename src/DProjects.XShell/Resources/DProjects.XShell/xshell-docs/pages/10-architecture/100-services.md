# Services

XShell services are named runtime capabilities. A contract is the stable public abstraction for a capability, while an implementation is the
concrete ES module class selected by `xshell.services`.

```jsonc
"xshell": {
    "services": {
        "audit": {
            "contract": "audit",
            "implementation": "/services/audit.js",
            "lifetime": "transient",
            "options": {
                "endpoint": "/api/audit"
            }
        }
    }
}
```

These are three separate objects:

- the **service contract** is a JSON document discovered from an inventoried `contracts/*.json` resource;
- the **service registration** is the `xshell.services.<name>` entry that selects a contract id and implementation resource; and
- the **service implementation** is the default-exported constructible implementation loaded from that resource, typically a class.

During startup, XShell discovers and validates contracts, registers its core/runtime service instances, and calls `Services.init()`. That method
validates configured contract references and loads implementations concurrently. As each load completes, it checks that the export is
constructible, validates the effective configured options against its required static `optionsSchema` object, and then registers it without
constructing an instance. An invalid configured service fails startup even if no startup code would have resolved it.

After registry initialization, XShell explicitly initializes [Profiles](../30-subsystems/170-profiles.md) to establish storage admission,
resolves Identities when registered to set up notifications, then initializes [Logger](../30-subsystems/150-logging.md) before module controllers run.
It resolves Areas and Menus to prepare routing and expose global menus, then initializes Modules and starts their controllers. After Modules,
Menus contextualizes the registered definitions and `areas.init({ menus })` derives Area homes. XShell registers the XPage element, initializes
Navigation, then initializes Shortcuts if registered. This sequence is explicit; Services does not initialize every registered service.

[Shortcuts](../30-subsystems/10-areas.md#keyboard-shortcuts) is a singleton registered by the `x` UI module. Its contract is discovered from
the module inventory.

[Search](../30-subsystems/140-search.md) is a singleton registered by the `x` UI module. Its contract is discovered from the module inventory,
and modules can contribute providers through `xshell.services.search.options.providers`. Framework startup is independent of Search.

The X module controller declares `theme` as a constructor dependency, so normal service
injection resolves it while modules initialize. The service starts with System mode, the Blue accent, and Default animations, then restores each
preference independently through Preferences. It uses `data-theme`, `data-accent`, and `data-animations` on the document root to apply selections.
System, Blue, and Default animations use the default CSS declarations and omit their respective attributes. Native CSS `color-scheme` and
`light-dark()` resolve the visual palette. The service emits `x:theme:changed` with `{ mode, accent, animations }` on the Bus when a selection or
restoration changes any of these values.
A newer selection takes precedence over an unfinished restore for the same preference.

This startup integration does not run until asynchronous configuration, contract, and implementation discovery reaches `XShell.init()`. A saved forced
mode or accent may take effect after the initial UI render because the preference reads are asynchronous. Preventing an earlier host-document flash would require
integration before the current asynchronous bootstrap boundary.

The root Services instance owns the registry. The registry starts in the `created` state, when XShell can register preconstructed core and
runtime services. The first call to `Services.init()` moves it to `initializing`, when configured services are registered. Successful completion
moves it to `initialized` and makes the registration topology immutable. Additional calls to `Services.init()` reject, including calls made
while the first attempt is still running.

A validation, implementation-loading, or registration error moves the registry to the terminal `failed` state. `Services.init()` rejects with
the original error and startup exits through the bootstrap error handling. Registrations completed before the failure stay in the registry.
Once the registry has failed, new registrations and initialization attempts are rejected, and pending loads cannot add registrations.
Recovery through the existing bootstrap and reload flow creates a fresh Services instance.

Registry initialization records configured implementations for lazy construction. Individual service initialization and scope disposal have
their own lifecycles, and service instances can still change their runtime state after the registry is finalized.

## Lifetimes, scopes, and resource ownership

The application creates one root `Services` instance. `Services.beginScope()` creates another `Services` instance with the caller as its direct
parent. Scopes can be nested, and each parent tracks its immediate children. All scopes share the application's root registration records; a child
does not copy registrations and cannot call `register()` or initialize the registry with `init()`.

Each `xshell.services.<name>` registration must set `lifetime` to `singleton`, `scoped`, or `transient`. There is no configured-service default;
omitting the field, using `null`, an empty string, or any other value fails final merged-configuration validation. This is an intentional
configuration-contract change. Options-only module contributions remain valid inputs to composition when the final merged definition supplies the
required contract, implementation, and lifetime.

- A **singleton** is lazily constructed and cached by the root. Root, sibling, and nested scope resolutions return the same instance.
- A **scoped** service is lazily constructed and cached by the explicit child scope that resolves it. Sibling and nested scopes own different
  instances. Root resolution throws instead of creating an application-wide scoped instance.
- A **transient** is constructed on every resolution. A child scope owns disposable transients it creates; a transient resolved through the root is
  owned by the root until explicit root disposal.

Programmatically registered preconstructed core instances are separate from declarative configuration. `Services.register(name, instance)` keeps
those instances as application singletons without requiring an artificial configuration lifetime.

Scope creation does not construct or initialize services, and there is no ambient current scope. For example, a scope can combine application
singletons with scope-specific services:

```js
const scope = services.beginScope();

try {
    const preferences = scope.resolve("preferences");
    const editorSession = scope.resolve("editorSession");
    // preferences is shared; editorSession belongs to this scope.
} finally {
    await scope.dispose();
}
```

After successful construction and contract validation, the container automatically takes ownership of a service instance with a callable
`dispose()` method, whether synchronous or asynchronous. The root owns singletons even when a child resolves them, the scope that caches a scoped
service owns it, and the resolving scope owns a transient. Disposable services do not register themselves. Services without disposable resources
do not need a `dispose()` method, and non-disposable transients are not retained. The framework registers `events` and `timer` as disposable
transient services, so every resolution creates a new scope-owned helper.

Preconstructed instances registered with `register(name, instance)` remain externally owned. Use `scope.addDisposable(resource)` to explicitly
transfer ownership of an external instance or another disposable resource. Each object is registered at most once per scope.

Disposal immediately closes the scope to new child scopes, resolutions, initialization requests, and disposable registrations. Descendants also
reject those operations as soon as an ancestor begins disposal. Cleanup recursively disposes immediate children in reverse creation order, then
directly owned resources in reverse registration order. It awaits asynchronous cleanup and continues after failures. One failure is rethrown; two
or more are reported with `AggregateError` after all cleanup attempts. Concurrent `dispose()` calls share one operation, later calls do not repeat
cleanup, and a completed child detaches from its parent. Disposing a child leaves its parent, siblings, and root-owned singletons active. Explicit
root disposal follows the same hierarchy and cleans up constructed disposable singletons alongside other root-owned resources without constructing
unresolved services. Services disposal is not application shutdown: XShell's lifetime is bound to the browser document, and XShell does not
automatically invoke root disposal on navigation, reload, or other document lifecycle events.

Module controllers, definition-based Pages and Components, and Command and Query invocations automatically receive independent owner scopes.
Every automatic owner scope is a direct child of the application root, regardless of Module ownership, DOM, Page composition, or initiating UI. A
Module controller does not inherit a UI scope, a Component inside a Page does not inherit the Page scope, nested or sibling Components do not
inherit one another's scopes, and Commands and Queries do not inherit UI scopes. This intentionally avoids DOM lookup, scope reparenting,
invocation-supplied ownership, and ambient current-scope state. A Module with no `/module.js` controller creates no owner scope.

Their controller providers keep the existing special injections and resolve ordinary service names through the owner scope. The special
`controller({ services })` injection returns that same owner scope, so controller code can explicitly resolve or initialize additional services or
create nested scopes. Global `xshell.services` still returns the root container. Page and Component owner scopes survive temporary Page
unmount/remount and Component disconnect/reconnect cycles, then are awaited and disposed after controller unload and existing non-service cleanup
during final unload. A Command retains its scope until execution settles, and `Command.dispose()` then disposes it and clears Command-owned
references. The Modules service privately retains one scope for each Module controller: `start()` and `stop()` run while it is active, and Modules
disposes it after `stop()` completes. Consequently, repeated scoped resolution within one Module controller returns one instance, while different
Module controllers receive different scoped instances; application singletons remain shared and transients remain per-resolution.

`beginScope({ context })` optionally supplies explicit owner-specific construction context. It is not a registered service and is available only as
the reserved `scopeContext` constructor dependency while that scope constructs scoped or transient instances. Singleton construction always uses
the root context and cannot capture child owner state. Disposal releases the scope's context reference.

Module, Page, and Component scopes provide an `invokeController` context callback. The transient `events` and `timer` services use it for string
listeners, preserving constructor/controller injection and controller `this` binding without ambient state. Function listeners work in any scope,
including Command scopes with no owner callback; a string listener in such a scope reports a clear error. Module shutdown, final Page unload, and
final Component unload dispose their scopes, remove listeners, cancel timers, and release callback references exactly once.

Command controller providers similarly resolve ordinary services through the Command-owned scope, while `controller({ services })` returns that
scope and `controller({ task })` retains the Task execution context. The high-level Commands service and direct framework construction paths await
`Command.dispose()` after execution, so Task completion waits for scope cleanup. Cancellation remains cooperative: aborting the Task does not
dispose a scope while Command code is still running. Foreground and background Commands use the same independent ownership model.

The Queries service creates an owner scope for each invocation and awaits its disposal after execution and return validation. Query controllers
resolve ordinary services through that scope and receive it through `controller({ services })`.

Class-based Page and Component exports remain unchanged and do not receive definition-loader integration.

## Lookup and construction

`Services.has(name)` reports whether a runtime or configured service name is registered. It only checks root registry membership and never
constructs a service. `Services.resolve(name)` remains synchronous and selects the instance owner from the registration lifetime. Singleton and
scoped instances are cached by their root or child owner; transient instances are not cached. Every newly constructed instance is validated against
the contract's declared methods and properties.

### Consumer-aware resolution

The Service constructor and Module, Page, Component, Command, and Query controller dependency proxies pass a descriptor of the form
`{type: "service", id: "preferences"}` as the optional second argument to `Services.resolve(name, consumer)`. The descriptor identifies the
immediate consumer and is reused by its dependency proxy.

| Consumer `type` | Logical `id` |
| --- | --- |
| `service` | Registered Service name, such as `preferences` |
| `module` | Module ID, such as `x-demo` |
| `page` | Module-qualified resource path, such as `x-demo:/pages/index.js`. Custom sources can fall back to the definition ID. |
| `component` | Custom-element name, such as `x-listview` |
| `command`, `query` | Module-qualified operation name, such as `x-demo:demo.inventory.count` |

A Service may implement a synchronous internal method keyed by the `serviceForConsumer` symbol exported by `xshell/services.js`.
The container calls the method with the descriptor after lifetime resolution and returns the hook's result to the consumer. A Service without
the hook is returned directly. Ordinary `resolve(name)` calls, including explicit lookups through an injected Services scope, return the actual
Service. Initialization and inspection use the actual Service. Its existing owner handles caching and disposal. The hook result has no
container-managed lifecycle and can be created again on each resolution.

#### Identities and Vault

`identities` and `vault` are peer Services. The public Identity registry works without Vault; protected resource methods on the frozen
[Identity handle](../30-subsystems/70-identity.md#scoped-vault-resources) lazily resolve the existing Vault singleton, never a parallel store
or session. Vault owns confidential operations, authentication, and [orphan administration](../30-subsystems/100-vault.md#verified-orphan-administration).
The worker derives ownership from the admitted Profile and authenticates it before using the resource.

#### Authenticated Fetch

The framework registers `authenticatedFetch` as a lazy singleton. It delegates to [`vault.connections.fetch()`](../30-subsystems/100-vault.md#connections)
using the existing Vault singleton. Use `{connection:"work"}` to restrict routing to an Identity or `{connection:"work:company-files"}` to
choose one of its Connections. Consumers can inject the callable capability without depending on Vault.
The `authenticated-fetch` instance contract declares `fetch(input, init?)`; Service validation checks
that instance, not the facade.

```js
controller({state, authenticatedFetch}) {
    return {
        async load() {
            const response = await authenticatedFetch("https://storage.example/items");
            if (!response.ok) throw new Error(`Request failed: ${response.status}`);
            state.items = await response.json();
        }
    };
}
```

Services can likewise use `constructor({authenticatedFetch})`. Module, Command, and Query controllers receive the same stable callable facade.
Explicit resolution returns the instance: `await services.resolve("authenticatedFetch").fetch(url, init)`.
The facade passes arguments, results, errors, and cancellation through unchanged. It neither intercepts global Fetch nor falls back to it.

An application can replace the implementation through `xshell.services.authenticatedFetch` at configuration time. A replacement must satisfy
the instance contract and provide the `serviceForConsumer` hook for clients that inject a callable. Unit tests can supply a function such as
`async () => Response.json({items: []})` without initializing Vault. The facade exposes no credential-management operations, but does not confer
a new security boundary: the consumer descriptor is context, not authorization, and same-origin code can still resolve Vault.

### Initialization

Registration, construction, and asynchronous initialization are separate operations:

```js
await services.init();                 // Register configured implementations and freeze the topology
const scope = services.beginScope();
const service = scope.resolve(id);      // Synchronously resolve according to the configured lifetime
await scope.initialize(id);             // Explicitly initialize a singleton or this scope's scoped instance
```

`Services.resolve()` never invokes `init()`. `Services.initialize(name)` requires a callable `init()` and supports synchronous or asynchronous
implementations. Singleton initialization runs once per application and remains shared across scopes. Scoped initialization runs once per owning
scope; sibling scopes retain independent success, failure, and in-flight operations. Concurrent callers for the same owned instance share one
operation, and a failure is retained without automatic retry or reconstruction. Scope disposal waits for its in-flight scoped initialization to
settle before disposing that instance. It does not wait for singleton initialization owned by the root.

Name-based transient initialization is intentionally unsupported because no cached instance corresponds to the registration name.
`scope.initialize("formatter")` throws for a transient; callers explicitly resolve and initialize the particular instance they own. Neither
registration nor the mere presence of `init()` triggers initialization.

#### Declared initialization dependencies

An implementation can optionally declare `static initializationDependencies = ["profiles"]`, using exact, case-sensitive service
registration names without surrounding whitespace. Registration captures and checks the declaration without resolving any dependencies.
It is not a public service contract, module index field, or substitute for constructor injection: declare constructor dependencies separately
when the consumer needs their instances.

An explicit `initialize(name)` checks the reachable declared graph before starting initialization, then waits for the named dependencies
to finish before invoking the consumer's no-argument `init()`. A singleton can initialize only other singletons. A scoped service can
initialize a root-owned singleton or another scoped service in the same child scope. A transient cannot be an initialization dependency
because it has no cached instance; dependencies must implement a callable no-argument `init()`. Shared dependencies initialize once per
owner, even when requested concurrently. A failed dependency prevents the consumer's `init()` from running.

Missing names and invalid lifetimes report the dependency chain. Direct, indirect and self-cycles produce an error such as
`Circular service initialization dependency detected: serviceA -> serviceB -> serviceA`. This check only covers declared edges.
Arbitrary nested calls to `services.initialize()` in asynchronous code cannot be reliably attributed to a caller and can still deadlock.
Use the declaration or explicit external startup orchestration when one service needs another to finish initializing first.

#### Implementation lifecycle conventions

| Method | Responsibility |
|---|---|
| `constructor()` | Capture dependencies, validated configuration, and necessary synchronous state. Prefer lightweight constructors where practical. |
| `init()` | Optional no-argument runtime initialization, synchronous or asynchronous, explicitly requested through Services. |
| `dispose()` | Optional release of owned runtime resources. |
| Other public methods | Implement the service's business contract. |

Keep construction, initialization, and disposal separate. Parameterized business or setup calls are not the container lifecycle:
continue calling methods such as `areas.init({ menus })` and Vault initialization directly with their required arguments.

## Constructor dependency lifetimes

The implementation constructor still receives a lazy service provider and validated options:

```js
constructor({ preferences, documentState }, options) {
    this.preferences = preferences;
    this.documentState = documentState;
}
```

Dependencies resolve through the context that owns the constructed instance. Singleton constructors use the root context. Scoped constructors use
their child scope. Transients use the context in which that transient was requested. This explicit propagation lets a scoped service and its
transient dependencies share the same scoped dependency without global current-scope state.

The reserved `constructor({ services })` dependency returns that same construction context rather than resolving the registered root `services`
singleton. A singleton therefore receives root Services, while scoped and transient instances receive the scope that owns their construction.
This constructor-only behavior does not change `scope.resolve("services")`, which continues to return the registered root singleton.

A singleton may depend on other singletons and on transients whose complete constructor graph is scope-free. It cannot capture a scoped service
directly or through one or more transients. Scoped services may depend on singletons, same-scope scoped services, and transients. A transient may
depend on a scoped service only when created in an active child scope and outside a singleton construction graph. Violations report the constructor
dependency chain and never promote the scoped instance to application lifetime.

One construction stack detects cycles across every lifetime combination, including singleton-to-singleton, scoped-to-transient-to-scoped, and
transient-to-singleton-to-transient paths. Failed options validation, construction, contract validation, lifetime validation, or cycle detection
does not leave an invalid cached instance.

Each configured service may declare an optional `options` object. Every configured implementation class must declare a static `optionsSchema`
JSON Schema object describing that private constructor configuration. XShell passes the existing lazy service-injection proxy as the first
constructor argument and the validated `options` object as the second:

```js
export default class Audit {
    static optionsSchema = {
        type: "object",
        properties: {
            endpoint: { type: "string", minLength: 1 }
        },
        required: ["endpoint"],
        additionalProperties: false
    };

    constructor({ bus, loader }, options = {}) {
        this._bus = bus;
        this._loader = loader;
        this._endpoint = options.endpoint;
    }
}
```

An implementation with no configurable settings still declares a restrictive schema:

```js
static optionsSchema = {
    type: "object",
    additionalProperties: false
};
```

`optionsSchema` uses JSON Schema Draft 2020-12 syntax and belongs to the implementation class, not the public service contract. Injected services,
implementation configuration, and the public contract remain distinct: dependencies resolve by name through the first constructor argument,
`options` is private implementation configuration, and the contract describes the public runtime API.

`Services.init()` validates the effective options against a private snapshot of the implementation schema. Omitted options are validated as
an empty object. Validation does not mutate authored options or the static schema. Deeply immutable configured options are validated once;
if Services is used directly with mutable options, those options are checked again against the registered schema before each construction.
Programmatically registered implementations validate their options against their static schema at construction. Preconstructed instances need no
options schema. Options are not included in registry or service information snapshots.

`Services` owns its mutable runtime service records internally. `services.registry` returns a read-only snapshot of application registration metadata:
each entry has `id`, `lifetime`, construction `state`, `initializationState`, `contractId`, `contractUrl`, `description`, `icon`, `moduleId`,
`implementationName`, `url`, `size`, and `time`. Initialization state is `not-initialized`, `initializing`, `initialized`, or `failed`.
Unavailable values are `null`. The returned array and entries are frozen, contain no live instances or implementation classes, and may become
stale as singleton services are resolved. `services.getServiceInfo(name)` returns the same projected metadata for one service, or `undefined` if
absent. Because the registry is global, scoped and transient entries remain `registered` and `not-initialized`; per-scope instances and initialization
state are deliberately not exposed. Live services are obtained only through `resolve(name)`. The topology remains immutable after `Services.init()`.

For a configured implementation, the diagnostic link uses the URL returned by Resolver for the `esm:` reference. The size comes from the
owning framework or module inventory at the resolved virtual path. Absolute sources and implementations without a matching entry report zero size.

For a declared contract property, V0 validation succeeds when a descriptor with that name exists on the instance or its prototype chain. Validation
checks presence only: it does not read values, invoke getters, or validate runtime property types. `readonly: true` is contract metadata, and V0
does not require non-readonly properties to have a setter or writable descriptor; mutability semantics are not enforced.

```text
startup
    -> register core/runtime instances
    -> Services.init()
    -> check contract references
    -> load configured implementations concurrently
    -> check constructibility, schema and configured options, then register each implementation
    -> finalize registry topology

runtime
    -> Services.has(name)        existence only
    -> Services.beginScope()     explicit child ownership context
    -> Services.resolve(name)    lifetime selection, synchronous construction, instance contract validation, resource ownership
    -> Services.initialize(name) declared dependencies, then init() once per singleton or scope-owned instance
    -> Services.dispose()        hierarchical reverse-order cleanup
    -> Services.registry         read-only application registration metadata
```

## Module requirements and controller access

A module may declare `requires` as service names that must already exist in the finalized registry:

```jsonc
"orders": {
    "requires": ["toast"]
}
```

XShell checks these names with `Services.has()` before loading or starting any module controller. A requirement validates availability without
constructing the service. These concepts remain distinct:

- `module.requires` declares services the module expects the runtime to provide;
- implementation `dependencies` declares concrete resources for a Component or Page and loads them through Resolver and Loader; and
- `controller({ serviceName })` resolves and injects an existing runtime service when the controller accesses it.

See [Modules](30-modules.md), [Module Specification](../50-specifications/module.md), and [Loaders](90-loaders.md).

## Module selections

The Modules Service exposes these asynchronous methods alongside its runtime registry and lookup methods. `XShell.init()` registers
the host's optional `moduleSelection` capability for constructor injection. A runtime without that capability can still initialize the Modules
registry. Calls to the selection methods reject with a host-capability error.

| Method | Result |
| --- | --- |
| `getInstalledModules()` | Frozen exact references from browser storage. Returns the pending selection when present. |
| `getAvailableModules(options?)` | `{ modules, loadedRepositories, failedRepositories }`. Each entry has `id`, `repository`, and the `url` of its first catalog. Accepts `options.signal`. With `options.includeSizes`, each entry also has `size` in bytes or `null` if unknown. The latest stable generation in that catalog supplies the ZIP size or, for a directory, the total from its module index. |
| `getRepository(position, options?)` | Reads one catalog at a zero-based position in `config.app.repositories`. Returns the configured `id` and `position`, normalized index `url`, current metadata, and advertised `modules`. Each module has `id`, catalog `url`, the latest stable `version` or `null`, and its resolved module `indexUrl` or `null`. Reads only the catalog. Accepts `options.signal`. |
| `getRepositoryModule(id, options?)` | Returns `{ definition, dependencies, repository, repositoryPosition, assetsUrl, configUrl, assetsSize? }` after loading the selected module index and verifying its digest for production. Accepts an exact stable `options.version` (defaults to latest) and `options.signal`. A zero-based `options.repositoryPosition` scopes the selection to that repository. Omit it to use normal precedence. |
| `getActiveModuleAssets(id)` | Synchronously returns the frozen physical metadata pinned at startup. Accepts `xshell` for the framework. Returns `{ url, hash, size }` for a ZIP, `{ url }` for a directory, or `null` when unavailable. |
| `resolveInstallation(id, options?)` | Returns `{ id, reference, version, repository, configUrl, hash, indexHash? }` for the highest stable version in the first configured repository that supplies one. `indexHash` is the hexadecimal hash from the repository inventory. Development omits it. Accepts `options.signal`. |
| `install(reference, candidate?)` | Validates an exact reference and stages its addition. A confirmed candidate must still match the module, version, repository, module index URL, generation hash and expected module index hash. |
| `uninstall(id)` | Stages removal of an explicit reference by ID, including a reference to a required module. Safe mode can edit an existing pending selection. |

With `options.includeSizes`, `getAvailableModules` also returns `repositorySizes` indexed by configured repository position. Each total sums all
physical file entries advertised by that catalog across all module versions. Unavailable catalogs and catalogs with unknown file sizes report `null`.

Module inspection returns `assetsSize` in bytes for ZIP packages using the selected repository's physical file inventory. Module Details uses
that value for repository inspection and the pinned snapshot's `size` for active modules. It shows the uncompressed resource total from the module index separately.
Active inspection makes no network requests and remains independent of catalog changes. Use `getRepositoryModule()` to inspect current repository selections.

The two changes stage browser storage for the next normal startup. The caller reloads to apply a normal change or exits safe mode after making
recovery edits. The effective configuration, runtime Module registry, service registrations and active Service Worker mappings are unaffected
by staging. Repository, validation and storage failures reject the relevant method's Promise.

See the [Modules contract](../50-specifications/module.md#user-installation) and [bootstrap lifecycle](10-bootstrap.md#user-selection-and-recovery).

## Contract discovery and identity

`/contracts/*.json` resources (including nested paths) enter the XShell framework or module inventory. Bootstrap converts their relative path
without `.json` into a global id and generates an exact `contract:<id>` rule. Resolver selects `object-json`; Loader reads JSON; Contracts validates
it against `service.schema.json`, which reuses `contract.schema.json`, and records physical ownership. Duplicate global ids or conflicting exact
resolver entries fail bootstrap.
A module prefix is not required unless it is part of the chosen id. Registration names are independent: multiple services can use one contract.

For example, `x/contracts/toast.json` defines id `toast` and registration `xshell.services.toast.contract = "toast"`.
The implementation URL is imported through `esm:` and must default-export a constructible implementation.

Framework contracts use the same JSON format and validation. Bootstrap normalizes framework implementation paths into the framework asset namespace
and generates an `esm:` resolver rule with `moduleId: "xshell"`. Module-provided services use the same loading and inspection pipeline. For example,
`x-temp/contracts/temp.json` defines `contract:temp` and the optional `x-temp` module contributes the service registration. Temp lazily loads its
named providers through the Resolver and Loader. [Temporary Files](../30-subsystems/50-temp.md)

## Service contract schema

`service.schema.json` specializes the common contract by referencing `contract.schema.json` and closing the top-level object. The common
`label`, `description`, `icon`, `tags`, `types`, `properties`, `events`, `methods`, and `examples` fields are all optional. The accepted value
types are `string`, `number`, `integer`, `boolean`, `object`, `array`, `function`, `date`, and `any`; method returns additionally
accept `void`.

- `types` maps nonempty, contract-local names to reusable definitions. Each definition requires `type` and may set `description` and
  JSON Schema Draft 2020-12 `schema`. Named types with `type: "object"` may also declare `methods` using the same descriptors as top-level methods.
- Properties select exactly one of direct `type` or local `ref`, and can describe labels, defaults, required/read-only status, string enums, and
  additional JSON Schema constraints.
- Events describe labels, descriptions, and a `detail` field map. Each detail field selects exactly one of `type` or `ref`.
- Methods describe labels, parameters, and returns. Each parameter requires a nonempty `name` and selects exactly one of `type` or `ref`;
  a return does the same and may add the semantic `format` `text`, `url`, or `blob-url` when its effective type is `string`.
- Declare [usage examples](../20-components/10-manifest.md#usage-examples) in the top-level `examples` array of the Service contract JSON file.
- Declare optional lowercase kebab-case classification identifiers in the top-level `tags` array. They describe the public Service contract,
  appear in generated `file.resource.tags`, and never belong to the implementation's `optionsSchema`, constructor options, or instance state.

`type` declares an XShell value category directly. `ref` names a definition in the same contract's `types` map and cannot be combined with
`type` or `schema`. A direct type descriptor or named type definition may add a JSON Schema object or boolean in `schema`; nested object and
array constraints use standard JSON Schema keywords there.

For method returns, `type` describes the runtime value shape and optional `format` describes its semantic meaning and preferred presentation.
An omitted format uses the default presentation for the declared type. Formats do not wrap or coerce the value returned by the Service method:
for example, a method with `returns: { "type": "string", "format": "url" }` still returns the URL string itself. `blob-url` presentation does
not transfer ownership of the object URL or revoke it.

A named object type can describe the methods available on a property value or a method result. The following contract describes
`await service.tasks.get("example")`.

```json
{
    "label": "Tasks",
    "types": {
        "task": {
            "type": "object",
            "description": "A task record",
            "schema": {
                "type": "object",
                "required": ["id"],
                "properties": { "id": { "type": "string" } }
            }
        },
        "taskCollection": {
            "type": "object",
            "methods": {
                "get": {
                    "parameters": [{ "name": "id", "type": "string", "required": true }],
                    "returns": { "ref": "task" }
                }
            }
        }
    },
    "properties": {
        "selectedTask": { "ref": "task", "readonly": true },
        "tasks": { "ref": "taskCollection", "readonly": true }
    },
    "methods": {
        "save": {
            "parameters": [{ "name": "task", "ref": "task" }],
            "returns": { "ref": "task" }
        }
    },
    "events": {
        "changed": { "detail": { "task": { "ref": "task", "required": true } } }
    }
}
```

Contract registration checks the document structure, the object/boolean form of `schema`, and that every property, event-detail, parameter, and return
`ref` names a type in that same contract. This includes parameters and returns on every declared object method.
Named types, references, and their methods are descriptive metadata. They do not validate runtime property values, method arguments or returns, or
event payloads. Diagnostics displays qualified signatures such as `taskCollection.get(id)` under **Type methods**.
There is no recursive reference resolution, cross-contract type lookup, type generation, generics, inheritance, parameter checking, version
negotiation, or DOM-derived Services scope inheritance.

See [Shared contract model](../20-components/10-manifest.md#shared-contract-model) for the common descriptor grammar used by other XShell elements.

## Resolution validation and core services

Instance contract validation requires top-level methods to resolve to functions and top-level properties to have descriptors on the
instance or prototype chain, excluding `Object.prototype`. It does not evaluate property getters or check nested object methods. This validation
runs whenever a configured instance is constructed and when a directly registered built-in is associated with a contract. Defaults, enums,
readonly, and property types are descriptive, as are method parameters, returns, and events. An implementation must emit any promised events itself.

Construction receives the proxy resolving other services by name as its first argument and its implementation `options` as the second. Resolving
a service already being constructed detects a circular constructor dependency and reports the resolution chain. Options validation at construction,
constructor errors, and instance contract errors reset any singleton or scoped construction record so a later resolve can retry. An invalid
instance is never cached or registered for disposal. These are separate from configured registration errors, which close the registry.
Duplicate registrations, including collisions with core names, fail.

Successful singleton construction updates the state reported by `services.registry`. The Services diagnostics Page reads a fresh registry snapshot
on load, when its filters change, and when the user clicks Refresh.

The directly registered core names are `bus`, `config`, `loader`, `resolver`, `contracts`, and `services`; these preconstructed registrations are
singletons. `areas`, `commands`, `i18n`, `identities`,
`jsonValidator`, `modules`, `navigation`, `preferences`, `queries`, `registry`, `runtime`, `vault`, and `tasks` are framework-owned services
registered through `xshell.services`. Modules still receives `bus`, `config`, `loader`, `resolver`, and `services` through normal constructor
injection; each Module controller provider exposes its owner scope as `services`, resolves named services through that scope, and retains the
module-specific `moduleAssetsPath` and `moduleConfig` values.

The `x` UI module registers the optional `dialog` singleton. Applications receive its service and contract when they select `x` directly or
through a dependency. Core Navigation supports opening Pages in dialog mode independently of this service.

The `identities` singleton binds to the admitted Profile at startup for change notifications and opens its
[independent metadata registry](../30-subsystems/70-identity.md) on first use. It resolves Vault for restricted deletion across all four owned collections. A Diagnostics getter is not a registered service contract.

See [Bus](../30-subsystems/20-bus.md), [Dialogs](../30-subsystems/30-dialogs.md), [Temp](../30-subsystems/50-temp.md),
[Tasks](../30-subsystems/80-tasks.md), [Commands](../30-subsystems/90-commands.md), [Queries](../30-subsystems/95-queries.md), [Vault](../30-subsystems/100-vault.md), and
[Preferences](../30-subsystems/110-preferences.md).
