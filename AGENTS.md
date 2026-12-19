# AGENTS.md

## Scope and source of truth

Treat this repository as the complete XShell project. The primary implementation is under `src/DProjects.XShell/`; runtime resources under
`src/DProjects.XShell/Resources/DProjects.XShell/` may be referenced dynamically and are not unused merely because static imports do not find them.

Determine current behavior in this order:

1. implementation;
2. schemas and validation performed by runtime consumers;
3. .NET and client-runtime tests plus representative `x-demo` usages;
4. canonical documentation;
5. ADRs.

Do not infer behavior from other frameworks or repositories. Treat Draft, TODO, proposed, and future-work documentation as unimplemented. If sources
disagree, investigate and document the discrepancy.

## Important paths

```text
src/DProjects.XShell/                                      # .NET host, commands, middleware, and services
src/DProjects.XShell/Resources/DProjects.XShell/xshell/    # browser runtime, loaders, engines, schemas
src/DProjects.XShell/Resources/DProjects.XShell/x/         # core UI module
src/DProjects.XShell/Resources/DProjects.XShell/x-demo/    # representative examples
src/DProjects.XShell/Resources/DProjects.XShell/xshell-docs/pages/ # canonical documentation
test/DProjects.XShell.Test/                                # .NET tests
test/DProjects.XShell.Client.Test/                         # Node client-runtime tests
```

Documentation section landing pages are named `index.md`. Use relative documentation links, preserve existing URLs and headings where practical,
and never create a second canonical documentation tree. ADRs live under `pages/60-adr/`; do not renumber them.

## Working procedure

For non-trivial work:

1. inspect the implementation and nearby analogous code;
2. search consumers and usages;
3. inspect relevant schemas, validation sites, tests, documentation, and ADRs;
4. make the smallest coherent change while preserving terminology and architectural boundaries;
5. update affected schemas, tests, demos, documentation, or ADRs only when the contract or behavior requires it;
6. run relevant validation and report only checks actually executed.

Do not change runtime behavior to make outdated documentation appear correct. Do not mass-format or refactor unrelated code.

## Architectural boundaries

Preserve these distinctions:

```text
resolver           != loader
contract           != implementation
public properties  != private state
state engine       != render engine
loader lifecycle   != engine responsibility
module definition  != module reference != runtime module instance
module defaults    != global xshell.ui configuration
module             != Area
Page               != Navigation
configuration      != runtime state
configUrl          != physical asset destination
package production != Service Worker package consumption
```

Use the canonical documentation for detailed behavior:

- [Architecture](src/DProjects.XShell/Resources/DProjects.XShell/xshell-docs/pages/10-architecture/index.md)
- [Components](src/DProjects.XShell/Resources/DProjects.XShell/xshell-docs/pages/20-components/index.md)
- [Subsystems](src/DProjects.XShell/Resources/DProjects.XShell/xshell-docs/pages/30-subsystems/index.md)
- [Specifications](src/DProjects.XShell/Resources/DProjects.XShell/xshell-docs/pages/50-specifications/index.md)
- [ADRs](src/DProjects.XShell/Resources/DProjects.XShell/xshell-docs/pages/60-adr/index.md)

In particular:

- preserve JSONC module indexes and their useful comments;
- reserve the root artifact names `/index.json`, `/index.jsonc`, `/module.zip`, `/manifest.json` and `/manifest.jsonc` for the module index, authored
  descriptor, Production archive and retired descriptors. Forbid them in `package.publish`, including case aliases and directory prefixes. Nested
  files with these names remain ordinary resources;
- identify each module by the explicit `id` at the root of its index, including XShell in its reserved `xshell` directory. Author module
  indexes as `index.json` or `index.jsonc`. Generated descriptors use strict `index.json`;
- keep identity, metadata, packaging and generated inventories at the owning index root. The framework index declares its base configuration
  directly and rejects an inner `xshell` object. Ordinary module indexes and embedded application configuration contribute shared configuration through their `xshell`
  objects. Module indexes reject top-level `modules` and `app`. Bootstrap assigns each ordinary definition independently and composes the selected
  framework settings and later contributions into the effective `app`, `modules` and `xshell` configuration;
- require a case-sensitive root-level `type` on every XShell index. Use `repository` or `module`. The framework uses `module`
  with the reserved `xshell` identity. Classify by declared type and owning context, and keep the discriminator out of effective configuration.
  Ordinary resource files named `index.json` are outside this contract;
- embed browser startup configuration in the application's `index.js` as serialized JSON text. It declares `root` (the root module reference), environment,
  ordered repository URLs, application parameters, and a deployment-specific `xshell` contribution. Embed only the repository allowlist from the same
  deployment configuration in `sw.js`. The stable host derives the mount from its own script URL and resolves relative
  repositories against it, independent of HTML metadata and current SPA routes. Keep application source templates in
  `xshell/bootstrap/templates/`. AppMiddleware uses the source tree in Development and bundled resources otherwise. Pack renders from bundled resources.
  Templates are canonical framework resources. Only the executable framework files `/bootstrap/index.js` and `/bootstrap/sw.js` are published individually.
  The host resolves and verifies the selected framework Bootstrap,
  which owns module index loading and effective configuration composition;
- use the same structured `xshell` contribution vocabulary in application settings and ordinary module indexes. Native server handlers publish structured fragments. Compose
  independent handler settings with conflict detection, then apply explicit application settings. Bootstrap uses the generic object and array merge
  for the application contribution as the final authored layer. Preserve deployment resource strings and protect generated framework and repository
  metadata and the selected runtime entry point;
- keep the selected root module distinct from `config.app` and from the composed application;
- keep the generated `/_assets` namespace and effective `xshell.assets.basePath` aligned with ADR-0001 and ADR-0026;
- derive virtual asset paths exclusively from the selected repository generation. Development directories use `<version>.dev` and immutable
  Production packages use `<version>.<canonical-generation-hash>` in any application environment. Production applications reject Development
  generations, including Profile selections and their dependencies;
- complete conventional resolver rules after authored configuration composition by filling omitted fields. Explicit authored values take precedence.
  Preserve the selected framework runtime entry and the ownership and collision checks for exact inventory-derived declarations;
- do not describe authored `configUrl` values as browser dependency discovery in the active repository-driven bootstrap;
- keep module `defaults.component` and `defaults.page` separate from global `xshell.ui` infrastructure;
- treat Areas as navigation contexts composed from module contributions, not as module instances;
- keep friendly navigation paths distinct from canonical Page/resource hrefs;
- repository generation inventories and module index inventories share the path, size, and hash vocabulary. Repository files are directly
  accessible physical artifacts. Manifest files are canonical module resources. File hashes are complete lowercase hexadecimal SHA-256.
  Browser consumers encode those digest bytes as SRI for native loading APIs. Development repository file sizes and hashes are null.
- repository indexes advertise an ordered `versions` array per module, with a unique composite `version`, dependencies, and individually published
  artifacts per generation. Derive the generation directory from the module ID and composite version. Use the last entry for each semantic version. The stable host resolves the root graph and loads the advertised framework Bootstrap without interpreting module indexes.
  Bootstrap compatibility version 10 hands off the application base URL, startup settings, ordered repository metadata, the dependency-first
  root selections, a resolver bound to the same catalog snapshot, and timings. Keep XShell first and the application root last. Derive the
  mount path and physical module index URLs in the framework from the application and generation base URLs.
  The selected framework owns all module index loading, Profile admission, configuration composition, and runtime initialization. Framework Bootstrap
  files are self-contained execution units without supporting module imports or pre-initialization dependencies on runtime infrastructure. Inline
  small helpers where needed.
  Keep duplicated persistence protocols compatible with the runtime and cover them with regression tests. The host serves the application `sw.js`
  delegator with a deployment-owned executable repository allowlist. It synchronously imports the selected framework's self-contained
  `bootstrap/sw.js`. Bootstrap preflights that published artifact through native Fetch before registration. Production executable worker
  URLs use HTTPS, the selected catalog's conventional framework generation path, and immutable bytes. The browser manages waiting and
  activation. Preserve the application scope, mapping protocol 2, and scope-specific storage. Treat preflight and classic execution as
  separate requests and keep the worker's fetch handler within the application `/_assets/` namespace.
- keep Bootstrap module index normalization independent of service contracts, implementations, and providers. Preserve the implicit module-relative URL
  conventions and use `literal:` for authored strings that must remain unchanged. New services and providers use the same normalization rules.
- keep reusable package generation, local repository publication, and Service Worker ZIP consumption distinct. Pack installs immutable production
  packages incrementally and atomically commits their selections in the root repository index. The commit drops superseded entries for the published module and version pairs and Pack cleans their directories under the lock after commit.
  The `--keep-generations` flag preserves history entries and directories. Reselecting an indexed historical generation moves it to the end of its array.
  Build under the system temporary directory in `xshell/pack/<execution-id>`. Under the publication lock, recover the reserved sibling
  `.<repository>.pack.tmp`, copy and validate only completed package artifacts there, and install with same-filesystem directory moves.
  Prepare the catalog at `.<repository>.pack.tmp/index.json` and atomically publish it as the root `index.json` under the lock.
  Production generation names use the complete SHA-256 digest of canonical content as 64 lowercase hexadecimal characters. Development uses
  `<version>.dev`. Pack leaves legacy 16-character directories alone. Keep generation identity independent of physical artifact verification.
  Repository generation inventories own physical artifact locations, sizes and hashes. Module and framework indexes describe configuration and
  canonical resources. Effective module and framework assets contain virtual addressing only. Bootstrap builds worker mappings directly from
  selected generations and retains a minimal immutable snapshot for active Modules service inspection. Physical retrieval metadata and generated
  mappings stay outside effective configuration. All XShell-owned SHA-256 fields
  use complete lowercase hexadecimal strings. Convert digest bytes to SRI only for native browser integrity APIs. Bootstrap and module inspection
  verify selected module indexes through native Fetch. The worker verifies ZIP network responses through Fetch and cached bytes through Web Crypto,
  then runs the existing ZIP checks. Worker package keys use deployment scope, physical URL and ZIP hash. ZIP mappings require the hash from initial
  registration. Development directory mappings omit it. Preserve Chromium and Firefox executable Bootstrap integrity and Cookbook startup coverage.
- modules and the XShell framework may declare individually published resources through the same `package.publish` contract. Published files
  remain part of the complete canonical ZIP and must be identical to their corresponding ZIP entries. Packaging metadata belongs exclusively
  to the owning descriptor and does not participate in effective runtime configuration.
- use the optional owning `package.bootstraps` dictionary for named application Bootstrap ZIP configurations. Require stable exact module
  versions and derive the startup root reference from the module identity. Share application validation and rendering with AppMiddleware.
  Reserve the module-root `bootstrap.<name>.zip` namespace, including case aliases and directory prefixes. Generate deterministic archives
  before hashing the canonical module, and publish their exact canonical bytes through the existing production file inventory and publication
  lifecycle. Development preserves the declarations without generating or advertising the archives. Administrators extract Bootstrap ZIPs,
  while the Service Worker consumes `module.zip`. Never discover native handler settings or fetch repositories during Pack.

## Components, Pages, and contracts

A Component module default-exports either a Web Component class or a definition object. A definition-based Component or Page declares its public
contract inline as the optional `contract` property of that default-exported definition:

```js
export default {
    contract: { properties: {}, events: {}, methods: {}, slots: {} },
    state: {},
    controller() { return {}; }
};
```

There is no separate named `export const contract` input to the current loaders. The shared vocabulary is defined by
`xshell/schemas/contract.schema.json`; complete Component and Page definitions are validated against `component.schema.json` and `page.schema.json`
at their loader validation sites. Service contracts are validated by `xshell/contracts.js`. Effective configuration schema validation is performed
by `xshell/xshell.js`; there is no general `xshell/validation/` directory for Component, Page, or configuration definitions.

Properties are public API and state is private reactive data. A property joins state only through `state: true`. Controller methods are private by
default; only methods declared in `contract.methods` become public element methods. Slot metadata documents and validates composition but does not
create `<slot>` elements. Definition dependencies use the ordinary Resolver -> Loader pipeline. A Page reuses the general definition model and adds
navigation responsibilities; do not move those responsibilities into generic Component infrastructure.

The loader orchestrates contracts, controllers, public API, lifecycle, and engines. A state engine owns reactive state; a render engine owns output.
Do not introduce a parallel Component model or infer X Template behavior from other template languages. The normative X Template specification is
`xshell-docs/pages/40-extensions/x-templates/10-specification.md`.

## Schemas, configuration, and compatibility

When changing a contract or configuration model, inspect the schema, its actual validation caller, runtime consumers, tests, and documentation.
Do not use documentation alone as proof that a field is supported, and do not assume descriptive fields are runtime-enforced.

Treat module/configuration fields and ids, custom-element names, public contracts, JavaScript exports, engine and loader names, resolver resource
types, X Template syntax, asset URLs, navigation semantics, and documentation URLs as potentially public. Intentional breaking changes require
updates to known consumers, schemas, tests/demo code, documentation, and relevant ADRs.

Generated file inventories belong to the owning module or framework descriptor. Do not manually maintain generated `files` metadata in authored
module indexes, put `files` on references, or contribute framework inventory through shared `xshell` configuration.

## Server-side project and service organization

- Keep the application entry point, assembly declarations, project definition, and `XShellExtensions.cs` at the project root.
- Organize cohesive subsystems into responsibility-based directories. Keep supporting types alongside their owning subsystem.
- Keep server configuration contracts, loading, context, and configured-type resolution together under `Configuration/`.
- Keep independent, single-file services directly under `Services/`. Keep shared physical filesystem and HTTP request path operations separate.
- Delegate structured XShell configuration publication and composition to the dedicated configuration contribution implementation.
- Middleware authorization protects a URL mount. Endpoint authorization protects the operations registered by a service, including its OpenAPI
  document. Independent services must declare their own authorization requirements. Keep generic endpoint hosting independent of endpoint implementations.
- Align namespaces with their corresponding directories, including for public types.
- Keep shared implementation outside public extension classes when it falls outside their primary responsibility.
- Split files or add directory levels only when justified by subsystem complexity.
- Use generic directories such as `Helpers`, `Utilities`, `Models`, or `Interfaces` only with a clear architectural justification.
- Preserve architectural boundaries. Avoid introducing abstractions solely to simplify directory dependencies.

## Client-side service organization

- Keep single-file service implementations directly under `xshell/services/`.
- Give each multi-file service a subdirectory named after the service and keep the service name as the main implementation filename.
- Omit redundant service-name prefixes from supporting filenames. Use nested directories where the service's internal complexity warrants them.
- Keep service-independent utilities in `xshell/utils/` and service contracts in `xshell/contracts/`.
- Supporting modules may be imported by other services when architecturally appropriate.

## Coding and validation

Follow the style already used by the edited file and nearby implementation. The repository has no checked-in `.editorconfig`; do not claim one is
authoritative. For C#, preserve the existing block-scoped namespaces, four-space indentation, interface naming, nullable settings, and the local
section-comment convention where present. Existing code uses opening braces on the same line. For JavaScript, prefer native ES modules, browser APIs,
existing utilities, explicit APIs, minimal dependencies, and CSP-compatible code. Do not introduce TypeScript unless requested.

Keep documentation lines reasonably readable (approximately 150 characters where practical). Add comments only for non-obvious behavior. Preserve
public APIs unless the task explicitly changes them. Never claim a test or validation passed unless it was executed.

### Code Generation Style

When generating, modifying, or refactoring code for XShell, follow these conventions:

1. **Comments:** Add a short, single-line `//` comment before each meaningful block of functionality, explaining its purpose. Avoid comments on individual statements or obvious operations. Do not use multiline comments unless necessary. The comments for the function should be declared after the header of the function, not before.

2. **Compact formatting:** Prefer compact, readable code. Avoid unnecessary line breaks, especially in object literals, function parameters, conditions, and short expressions. Assume a screen width of at least 120 characters. Do not artificially wrap lines at 80 characters.

3. **Controller structure:** In XShell Components and Pages, define controller methods inside the returned object (`return { ... }`) whenever practical. Avoid defining helper functions before `return { ... }`; instead, implement the functionality as named controller methods and call them through `this.methodName()`.

4. **Exceptions:** Use functions outside `return { ... }` only when justified by reusable logic, closures, callbacks, or architectural requirements. Prefer clarity and correctness over strict adherence to formatting rules.

5. **Consistency:** Preserve existing XShell naming conventions, indentation, lifecycle methods, and architectural patterns. Do not introduce unnecessary abstractions or refactor unrelated code.

6. **Simplicity and defensive programming:** Prefer straightforward implementations that directly express the required behavior. Do not introduce lifecycle flags, generation counters, cancellation tokens, concurrency guards, intermediate state, or defensive abstractions without a concrete justification. Rely on existing XShell lifecycle mechanisms, Services, and utilities wherever possible. Avoid speculative complexity intended to address hypothetical scenarios. Preserve necessary safeguards where correctness, security, or data integrity requires them.

7. **JavaScript class sections:** Place `// class` immediately before each class declaration. Use the applicable labels immediately before each
   section in this order: `// static` for general static members, `// options schema`, `// options definition`, `// credentials definition`, `// inner classes`,
   `// fields`, `// ctor`, `// props`, `// methods`, and `// methods private`. Omit empty sections. Include private fields under `// fields` and
   place private methods after public methods where practical. Keep meaningful single-line comments inside methods for functional blocks.

8. **C# class sections:** Organize class members into sections using the following exact single-line comments, in this order:

   - `// inner classes` (just before the inner classes or records definition)
   - `// fields` (just before the fields definition)
   - `// ctor` (just before the constructor)
   - `// props` (just before the properties definition)
   - `// methods` (just before the public methods definition)
   - `// methods private` (just before the private methods definition)

  Place nested classes and records at the top of their containing class, before fields and other members.

  Nested classes and records must not contain structural section comments such as // fields, // ctor, // props, // methods, or // methods private. Preserve the same logical member ordering without introducing section comments inside nested types.

  Section comments are mandatory for all applicable non-empty sections in existing, newly created, and modified non-nested classes. Omit empty sections and avoid duplicate section comments. Place each section comment immediately before the first member of the section, including any associated XML documentation or attributes.

  Do not leave blank lines between consecutive methods or properties within the same section. Use a single blank line to separate sections, immediately before the corresponding section comment. Preserve meaningful blank lines inside method bodies.

  Keep meaningful single-line comments inside methods to explain functional blocks. Structural section comments are required regardless of whether the corresponding members are self-explanatory, except inside nested classes and records.

  Apply these conventions consistently to all authored C# implementation and test code. Exclude generated and third-party code.

  Preserve member initialization order, functionality, accessibility, public APIs, attributes, XML documentation, and preprocessor directives when reorganizing members. When strict section ordering would change behavior, prioritize correctness and preserve the original ordering.

   Do not leave a blank line immediately after the opening brace or immediately before the closing brace of nested classes and records. Place the first member directly after the opening brace. Keep nested type declarations compact and preserve meaningful blank lines inside method bodies.

9. **C# method implementation style:** Always use block-bodied methods with opening and closing braces. Do not use expression-bodied methods (`=>`), even for trivial implementations or single-expression methods.

   Place the opening brace on the same line as the method declaration, following the existing XShell brace convention.

   The first line inside every method body must be a short, meaningful single-line `//` comment explaining the purpose of the method. Place this comment immediately after the opening brace, without an intervening blank line. The constructors must not have that one line comment.

   Add additional single-line comments before meaningful functional blocks when necessary. Avoid redundant comments that merely describe individual statements or repeat the method name.

   Apply these rules to all implemented methods, operators, and local functions, regardless of their accessibility, complexity, or containing class. This includes methods declared inside nested classes and records.

   Do not introduce method bodies for abstract, extern, or interface method declarations that do not provide an implementation.

   Preserve functionality, signatures, accessibility, and public APIs when converting expression-bodied methods to block-bodied methods.

10. **C# class documentation:** Place a short, meaningful single-line `//` comment before each top-level class or interface declaration, describing its purpose and primary responsibility.

    Do not prefix the comment with `class:` or repeat the class name unnecessarily. Focus on what the class does and why it exists rather than how it implements its functionality.

    When a class has attributes, place the comment immediately before the first attribute. Otherwise, place it immediately before the class declaration. Do not leave blank lines between the comment, attributes, and class declaration.

    Preserve existing XML documentation. When an existing XML documentation summary adequately describes the class's purpose, do not introduce a redundant single-line comment.

    Nested classes and records do not require a descriptive class comment unless their purpose is not immediately apparent.



### UI Composition and CSS
When generating or modifying XShell Pages, prioritize reusing existing XShell UI Components instead of implementing custom HTML/CSS presentation structures.

1. **Component reuse:** Inspect existing Components in `x/components/` and their public contracts before creating custom UI. Prefer composing existing Components such as `x-card`, `x-chip`, `x-datafields`, `x-details`, `x-tabs`, `x-code`, and `x-object`.
2. **Minimal CSS:** Generate only the CSS strictly necessary for Page-specific layout, spacing, responsiveness, or behavior that existing Components do not provide. Avoid duplicating borders, backgrounds, colors, typography, padding, or other styling already managed by Components.
3. **Framework consistency:** Reuse existing Component properties, slots, CSS variables, and layout conventions. Do not create Page-specific visual systems or introduce new UI Components when existing ones adequately cover the requirement.
4. **Semantic HTML:** Use standard HTML elements for simple structure and content. Do not replace semantic HTML with Components unnecessarily.
5. **Layout ownership:** Respect the responsibilities of XShell layouts (`main`, `stack`, `dialog`, etc.). Do not duplicate their width, scrolling, headers, or positioning behavior inside Pages.
6. **Simplicity:** Prefer declarative Component composition over custom CSS and JavaScript. Keep Page templates concise, maintainable, and visually consistent with the rest of XShell.
7. **Page actions:** Right-align Page and dialog actions in left-to-right interfaces. Place the primary action last, with Cancel immediately before it
   and other secondary actions earlier. Right-align a lone Close action. Use the `x-form` footer slot to author grouped actions in keyboard order.
   Use the form's cancel slot in wizards to separate cancellation on the left from Previous and Next or Finish on the right. Keep independent
   destructive editor actions on the left. When confirming a destructive action, place it on the right and keep initial focus on a safe control.

**Principle:** XShell Pages should primarily compose existing UI Components, not implement their own visual design systems. Custom CSS should be the exception, not the default.

## Avoid

Do not merge the boundaries listed above; invent contract fields or X Template syntax; convert JSONC to JSON; rename `/_assets` casually; call the
inline Component/Page contract a manifest; treat menus as module references; classify dynamic runtime resources as dead code; introduce unnecessary
dependencies; create documentation `README.md` indexes; or document future work as implemented behavior.
