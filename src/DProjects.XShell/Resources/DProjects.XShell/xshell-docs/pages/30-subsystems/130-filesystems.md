# Filesystems

The `filesystems` Service opens Filesystem instances. Configure it under `xshell.services.filesystems.options`.

- `providers` supply raw storage implementations.
- `commands` expose explicit filesystem actions.
- `editors` select the Page that presents a file.
- `filters` transform content as an editor session loads and saves it.
- `definitions` register named Filesystems from configuration.

## Opening a Filesystem

Pages, Components, and Commands obtain a Filesystem through the injected `filesystems` Service:

~~~js
controller({filesystems}) {
    return {
        async load() {
            const filesystem = await filesystems.open("mem:workspace");
        }
    };
}
~~~

`filesystems.open(src)` accepts either a raw provider URL or a `named:<name>` reference. The `named` scheme is reserved by Filesystems and delegates to
`openNamed(name)`; it cannot be registered as a provider. All other schemes select a provider from the Service's configured `options.providers` table.
Filesystem references are not global Resolver resources: ordinary `resolver.resolve("filesystem:...")` and `loader.load("filesystem:...")` calls cannot open
them. After local provider matching, Filesystems directly imports the implementation and applies the provider-owned configuration round trip:

~~~text
raw URL
    ↓ Implementation.optionsDefinition.parseUrl(url)
provider options
    ↓ merge cloned provider defaults
Implementation.optionsDefinition.schema validation
    ↓ Implementation.optionsDefinition.getUrl(options)
canonical URL
    ↓
new Implementation(injectedServices, options, transport)
~~~

The first constructor argument is a lazy proxy over the owning Services context. The second contains only validated provider options; it never contains `url`.
The third argument supplies the request transport, which uses ordinary Fetch for raw URL opening. Each provider derives its diagnostic
`filesystem.url` from the same options projection used by Filesystems. The domain URL identifies the current raw-open request.

The resulting Filesystem is a runtime provider instance, not an individually registered XShell Service. Filesystems owns result caching,
in-flight promise sharing, and failed-creation eviction. Provider construction does not create Loader registry diagnostics or Bus events.

Use `getUrl(provider, options)` to compute a canonical URL from non-secret options. The method overlays the supplied options on configured defaults,
validates them, and requires the resulting scheme to match the provider ID. It leaves the supplied options untouched and runs without opening a
Filesystem, accessing Vault, or writing to storage.

~~~js
const url = await filesystems.getUrl("https", {
    host: "files.example.com",
    path: "/documents"
});
~~~

The matching provider definition determines whether Filesystems retains an instance. The current memory definitions give anonymous and named identities different
semantics:

| Provider URL | Behavior |
| --- | --- |
| `mem:` | Uncached; each call opens a fresh isolated Filesystem. |
| `mem:<identity>` | Cached by the complete logical resource identity. Reopening the same identity returns the same Filesystem and state. |

Different named identities, such as `mem:workspace` and `mem:preview`, remain different instances. This is application resource-cache behavior,
not a singleton, scoped, or transient Services lifetime. Other provider URLs follow their own provider definitions; `open()` does not imply that
every provider is cached.

## Testing a Filesystem connection

Use `filesystems.test(provider, options, connection, {signal})` to check basic access with the current configuration. Filesystems overlays the supplied
options on the provider defaults, validates the configuration, and derives the canonical URL. It opens a temporary instance, checks that
`getEntry("/")` returns the root directory, and disposes of the instance on success or failure. Test uses the same request transport as a named Filesystem.
It leaves registrations and runtime caches intact. Success verifies access to root metadata.

The result is `{success: true, url, duration}` or `{success: false, error, duration}`, with elapsed time in milliseconds and a sanitized failure message.
The optional final `{signal}` supports cancellation. The root lookup has a 10-second timeout. For `file:`, call from a user gesture so the browser can
open the directory picker in the provider's configured access mode. The timeout starts after the picker returns, and the native picker must be
dismissed separately. `opfs:` checks the current Profile's logical root, and a memory test checks a fresh instance.

## Named Filesystem definitions

Use the Filesystems Service to list or inspect configured and user-created definitions and to manage those saved in Preferences.

~~~js
await filesystems.listDefinitions();
await filesystems.getDefinition("documents");
await filesystems.saveDefinition({
    name: "documents",
    label: "Work Files",
    provider: "https",
    connection: "work:company-files",
    options: {host: "files.example.com", path: "/documents"}
});
const filesystem = await filesystems.openNamed("documents");
const sameFilesystem = await filesystems.open("named:documents");
await filesystems.removeDefinition("documents");
~~~

`provider` selects the implementation, `connection` selects authentication, and `options` configures the provider. The optional `label` and
`description` serve as display metadata. Filesystems merges provider defaults, validates effective options against `optionsDefinition.schema`,
and derives the canonical URL with `optionsDefinition.getUrl()`. The registration name, metadata, and Connection reference stay out of the URL.

Use a [qualified Connection reference](60-authentication.md#declarative-connection-references). `"work"` routes within Identity `work`.
`"work:company-files"` selects its exact Connection. Omission is normalized to `null`, which requests ordinary execution where supported.
Empty or malformed references reject. Structurally valid references can be saved before the referenced entities exist.

Definitions and named instances can be loaded while Vault is locked. The HTTP provider invokes Authenticated Fetch when it sends a request
using a configured reference. Vault resolves the selection and enforces the Connection's realm and transport policy on that request.
A failed selection or authentication fails the Filesystem operation. Raw provider URLs use ordinary Fetch.

Named runtime instances cache by registration name, separately from raw provider URL instances. Different named Filesystems can use the same
provider URL with different Connections. Saving or removing a registration invalidates that name's cache entry. Keep the `named:<name>`
reference in navigation so the selected definition and its authentication are applied.

A Connection can be shared by multiple Filesystems. Removing a Filesystem removes its registration only. Requests made after a referenced
Identity or Connection is removed fail until the reference can be resolved again. A new request can resolve a replacement with the same name.

### Declarative definitions

Set `xshell.services.filesystems.options.definitions` in the application manifest. The object key supplies the name. Use `literal:` to preserve a
rooted server path in the provider's options.

~~~json
{
    "xshell": {
        "services": {
            "filesystems": {
                "options": {
                    "definitions": {
                        "documents": {
                            "provider": "https",
                            "connection": "work:company-files",
                            "options": {"host": "files.example.com", "path": "literal:/documents"}
                        },
                        "local": {"provider": "opfs"}
                    }
                }
            }
        }
    }
}
~~~

Configured definitions are accessible by the same named APIs. They reserve their names and stay in application configuration.
If a name already exists in Preferences, the configured definition takes precedence and reports a conflict. The stored record is
preserved and is visible again when the configuration no longer reserves its name. `listDefinitions()` and `getDefinition()` include
`source` (`"configured"` or `"preferences"`). The Service rejects save and remove calls for configured names.

### Preferences

The inventory shows the provider and Connection reference. The inspect action indicates when a configured definition shadows a stored registration.
The **Provider** selector displays the registration's label and falls back to the provider ID when the registration omits the label.
It displays the registration's icon and description in browsers that support [rich options](../20-components/80-forms.md#native-selects-with-rich-options).
Filesystem definitions store the provider ID.
Configured definitions open read-only with **Test** and **Close**. For editable definitions, the detail Page
generates provider fields from the options schema and displays one **Connection** selector for providers that support authentication.
Optional providers offer **None**. Identity-only routing is available while Vault is locked. Use **Unlock Vault to list Connections** to load
explicit choices. Connections are listed within each Identity, so unrelated orphaned Connections do not hide healthy choices.
The current reference remains visible when metadata is unavailable or the Identity or Connection is missing.

The add action opens the owning Identity's [provider workflow](70-identity.md#provider-implementation). It suggests the Connection name from the
selected qualified reference or a slug based on the Filesystem name, and the canonical HTTP realm when available. The Manual provider opens
the scoped Vault Connection editor. If there is no suitable Identity, select an Identity Provider and create one. A missing referenced Identity
provides a suggested name for creation.
The Filesystem draft stays open underneath, and the selector refreshes after committed changes. Entities created
in either editor persist independently of the Filesystem. Changing the provider, its options, or the Connection clears the prior Test result.
The read-only **URL** and **Reference** fields show the canonical URL and the named reference. Save works without a successful Test.

### Authenticated read URLs

Authenticated HTTP Filesystems reject `getReadUrl()` because a direct URL cannot carry Vault authentication. Normal reads such as
`loadReadStream()` work. Direct image preview and printing, PDF iframe preview, and the Explorer's direct single-file download are
unavailable when they require `getReadUrl()`. Image filters that read bytes through the Filesystem API can still produce their own preview.
Ordinary HTTP Filesystems continue to provide direct URLs.
The manager opens the definition editor without waiting for a close result. After `saveDefinition()` or `removeDefinition()` commits,
Filesystems emits `filesystems:definitions-changed`; the manager refreshes from that domain event. Save and Cancel close the detail Page normally, revealing the
already refreshed Preferences manager underneath. Deletion confirmation remains a modal dialog.

Runtime-only values such as a local `FileSystemDirectoryHandle` are not persisted, so a named `file:` Filesystem may still need a handle attached through the
existing provider API.

Named references can be used anywhere a filesystem `src` is accepted, including Explorer Page URLs and Components:

~~~text
page:x-filesystem:/pages/explorer.js?src=named%3Adocuments&path=%2F
~~~

~~~html
<x-filesystem src="named:documents" path="/"></x-filesystem>
~~~

## Hosted HTTP filesystems

Open the public URL of a [hosted `FilesystemEndpoint`](../10-architecture/40-hosting.md#hosted-filesystems) with the existing HTTP or HTTPS provider.
For example, `filesystems.open("http://localhost:5000/api/filesystems/documents")` connects to that mount on a local server listening on port 5000.
For an authenticated service, use a named definition with a compatible Vault Connection.

The provider uses the filesystem vendor media types for entry and directory data, metadata, copy, move, and synchronization. It uses the
public mount in `X-DPROJECTS-FS-PATH-PREFIX` for server-side transfers, including when a proxy or embedding host supplies a path base.
Nested paths, streaming uploads and downloads, conditional and range requests, and optional default documents use the same HTTP protocol.

`writeOnly` rejects GET and HEAD with `405`, including entry lookups, listings, and metadata reads. A read-only provider also returns `405`
for mutations, even if the endpoint is configured for writes. OPTIONS remains available for existing entries and reports allowed methods.
Unregistered methods follow normal ASP.NET Core routing, which returns `405` when only filesystem routes match the path.

## Providers

`options.providers` is an object keyed by normalized URL scheme without the trailing colon. Each descriptor has a required `implementation` string
and an optional `options` object containing provider-level defaults. It also accepts optional display metadata.

- `label` is a nonempty human-readable string.
- `icon` is a logical XShell icon identifier such as `x-folder` or `contributor-storage`. Direct SVG asset paths are unsupported here.
- `description` is an explanatory string.

Module contributions use the standard module icon naming and resolution conventions. For example, `x-icon` passes `contributor-storage` to the
Loader as `icon:contributor-storage`, and the Resolver maps it to the contributing module's icon file.
See [Resource-addressing conventions](../10-architecture/80-resolvers.md#resource-addressing-conventions).

Each registration can supply its own metadata, including when registrations share an implementation. `listProviders()` returns this metadata
and defaults the label to the provider ID.

Every selected provider class must expose one static provider options definition:

- `optionsDefinition.schema` is the authoritative JSON Schema for non-secret, declarative, user-editable provider options.
- `optionsDefinition.parseUrl(url)` returns the provider options object directly.
- `optionsDefinition.getUrl(options)` projects validated options into one canonical URL.

The mapping is deliberately reversible and has no secondary name or context channel:

~~~text
URL ──parseUrl──► options
URL ◄──getUrl──── options
~~~

If a value affects the canonical Filesystem URL, it belongs in the options object and must be described by `optionsDefinition.schema`.

Filesystems clones provider defaults, overlays URL-derived options, validates the merged object against `Implementation.optionsDefinition.schema`, and only then
calls `Implementation.optionsDefinition.getUrl()`. URL-derived fields win when the URL represents them directly. The authored provider definition is never mutated.

`Filesystems.optionsSchema` remains separate: it validates the Filesystems Service configuration, including each provider definition's authored `options`.
That authored object is validated against the selected provider's `Implementation.optionsDefinition.schema` during `open()`.

~~~jsonc
"providers": {
    "https": {
        "implementation": "/providers/filesystem-http.js",
        "options": {
            "isReadonly": true
        }
    }
}
~~~

A provider declares structured configuration suitable for validation and schema-generated forms. For example, the shared HTTP implementation describes `scheme`,
`host`, `path`, and `isReadonly`, so either an HTTP or HTTPS URL can be reconstructed from options alone:

~~~js
static optionsDefinition = {
    schema: {
        type: "object",
        required: ["scheme", "host"],
        properties: {
            scheme: {type: "string", title: "Scheme", enum: ["http", "https"]},
            host: {
                type: "string",
                title: "Host",
                description: "Server hostname, optionally including a port.",
                minLength: 1
            },
            path: {type: "string", title: "Path", default: "/"},
            isReadonly: {type: "boolean", title: "Read only", default: false}
        },
        additionalProperties: false
    },

    parseUrl(url) {
        const parsed = new URL(url);
        return {scheme: parsed.protocol.slice(0, -1), host: parsed.host, path: parsed.pathname};
    },

    getUrl(options) {
        const url = new URL(`${options.scheme}://${options.host}`);
        url.pathname = options.path;
        return url.href;
    }
};
~~~

The `http` and `https` implementations reject credentials, queries, and fragments. `isReadonly` is configuration rather than URL state, so it comes from
provider defaults or the schema-described default used when configuration is authored, rather than `parseUrl()`.
The bundled `http` and `https` provider entries supply their respective `scheme` as configured defaults; raw URL parsing still overrides that default.

The memory provider represents its logical identity as the nullable string option `instance`. `mem:` parses as `{instance: null}`, while
`mem:workspace` parses as `{instance: "workspace"}`; projecting those options returns the same canonical URLs.
OPFS and local-file URLs project to the constant canonical forms `opfs:` and `file:`.

The OPFS provider binds to the current application's mount and admitted [Profile](170-profiles.md#storage-scope-and-compatibility).
The provider's logical root is always `/`: for example, `/documents/report.pdf` is stored under `xshell-opfs` in root-mounted Default
and under `xshell-opfs@work` in root-mounted Work. The physical directory name is not a provider option, part of a URL, or exposed in
entry metadata. Named registrations continue to use the same provider. Deleting logical `/` does not delete the physical directory.

The provider resolves and caches its physical directory on first use, not at bootstrap. A read-only provider presents an empty logical
root if its physical directory is missing and does not create it. The provider never falls back to the origin root. Files previously
written directly there are left untouched and no longer appear in the normal `opfs:` explorer. [**Preferences → Storage** diagnostics](170-profiles.md#storage-diagnostics)
show each OPFS root entry across the origin. Exact profile directories contribute their recursive file payload sizes to that profile's subtotal.
Legacy root files and directories without established ownership appear under **Other or unclassified storage**.

`url` is always derived and is not part of `Implementation.optionsDefinition.schema`, authored `options`, or constructor options. Runtime-only constructor values such as a
directly supplied `FileSystemDirectoryHandle` also remain outside declarative JSON configuration. Configuration UIs can therefore consume
`Implementation.optionsDefinition.schema` directly; there is no parallel `configurationSchema`.

A provider declares its Vault authentication capability with the optional static `authentication` property. The Service exposes
the capability in `listProviders()`.

| Capability | Connection reference |
| --- | --- |
| Omitted or `"none"` | Only `null` is accepted. |
| `"optional"` | Accepts a reference or `null`. The bundled HTTP and HTTPS providers use this capability. |
| `"required"` | A Connection reference is required. Open these providers by a named definition. |

The provider constructor receives `(services, options, transport)`. The HTTP provider sends all operations through
`transport.request(url, init)`. Filesystems supplies either ordinary Fetch or Authenticated Fetch with the definition's reference.
The `authenticated` flag allows the HTTP provider to disallow direct read URLs. The provider options schema and URL projection do not
receive the Connection reference. Memory, OPFS, and local-file providers use no Vault authentication.
For raw URL opening, the round trip prevents the URL from becoming an independent configuration source:

~~~text
https://example.test/files/
    ↓ parseUrl
{scheme: "https", host: "example.test", path: "/files"}
    ↓ optionsDefinition.schema validation
    ↓ getUrl
https://example.test/files
~~~

Filesystems uses the canonical result for diagnostics and as the input to the current raw-open cache policy. The provider constructor independently derives the
same URL from its validated options rather than receiving that projection as construction input.

Another module can contribute a provider through ordinary XShell configuration composition by adding a new scheme key under the same Service
options object:

~~~jsonc
{
    "xshell": {
        "services": {
            "filesystems": {
                "options": {
                    "providers": {
                        "archive": {
                            "implementation": "/providers/filesystem-archive.js"
                        }
                    }
                }
            }
        }
    }
}
~~~

Configuration composition merges provider entries by scheme; no imperative provider registry or startup callback is required.

Provider implementations decide whether instances are reused through an optional static method:

~~~js
static getCacheKey(url) {
    return url === "mem:" ? null : url;
}
~~~

A nonempty string is the provider-defined cache identity for the current raw `open(url)` flow. Filesystems calls this method with the canonical projected URL,
never the raw input. Returning `null`, or omitting the method, constructs a new instance for every `open()`. Filesystems owns concurrent sharing, completed
instances, and failed-entry eviction; the provider owns only this raw-open identity policy. The memory Filesystem therefore leaves anonymous `mem:` instances
isolated while reusing named identities such as `mem:workspace`.

## Commands

`options.commands` is an array of explicit actions shown for matching filesystem entries. A descriptor has an `id`, `label`, optional `icon`,
a `type` of `file`, `directory`, or `entry`, optional file `extensions`, and an `actions` array. Command IDs normally use the `command:`
resource prefix. The explorer continues to invoke them through the Commands invocation Page and Tasks execution path.

~~~jsonc
"commands": [
    {
        "id": "filesystem.entry.encrypt.aes",
        "label": "Encrypt",
        "icon": "x-lock",
        "type": "file",
        "extensions": ["txt", "json", "md", "png", "jpg", "jpeg", "gif", "svg"],
        "actions": []
    }
]
~~~

Editor Pages do not belong in this array.

To encrypt a supported image, choose **Encrypt** from its explorer context menu. The Command writes a sibling file with `.aes` appended to
the name, such as `photo.png.aes`. Open that file in the image viewer and enter the password.

## Editors

`options.editors` is an object keyed by a stable editor ID. The ID is configuration identity and is independent of the Page resource path. Each
descriptor declares the Page to open, its context-menu label and optional icon, and the supported extensions without a leading dot.

~~~jsonc
"editors": {
    "text": {
        "page": "page:x-filesystem:/pages/editor-text.js",
        "label": "Open",
        "icon": "x-preview",
        "extensions": ["txt", "txt.aes", "json", "jsonc", "md", "md.aes"]
    },
    "image": {
        "page": "page:x-filesystem:/pages/editor-image.js",
        "label": "Open",
        "icon": "x-preview",
        "extensions": ["png", "png.aes", "jpg", "jpg.aes"]
    }
}
~~~

`filesystems.editors` and `filesystems.commands` return defensive copies of the effective configuration. `filesystems.getEditor(path)` returns
a defensive copy of the matching editor descriptor or `null`. Matching is case-insensitive and requires a dot-delimited extension. The longest
configured extension wins, so `txt.aes` takes precedence over `aes`; ties are resolved by editor ID. This produces one editor for a file even
when multiple descriptors match.

Activating a directory navigates into it. Activating a file, including context-menu **Open**, calls `getEditor(path)` and opens the selected Page
in the existing stack with `src` and `path` parameters. Explicit Commands remain separate context-menu entries.

## Contributing an editor

Another module can contribute an editor through ordinary XShell configuration composition by adding a new key to the same options object:

~~~jsonc
{
    "xshell": {
        "services": {
            "filesystems": {
                "options": {
                    "editors": {
                        "archive": {
                            "page": "page:my-module:/pages/editor-archive.js",
                            "label": "Open",
                            "icon": "x-preview",
                            "extensions": ["zip", "tar.gz"]
                        }
                    }
                }
            }
        }
    }
}
~~~

No editor registry or imperative registration is required. Configuration composition merges editor entries by their stable keys.

## Content filters

Editor Pages invoke filters through the shared `editor-session.js` module. `filesystems.open()` exposes raw storage for reads, writes, read URLs,
downloads, copies, moves, and ZIP creation. Editor selection uses the original path.

### Contributing a filter

Add a stable filter ID under `xshell.services.filesystems.options.filters`. For example, a module that depends on `x-filesystem` could contribute
a YAML filter with the following manifest fragment.

~~~jsonc
{
    "xshell": {
        "services": {
            "filesystems": {
                "options": {
                    "filters": {
                        "yaml-transform": {
                            "implementation": "/providers/filter-filesystem-yaml.js",
                            "extensions": ["yaml", "yml"],
                            "order": 200,
                            "options": {}
                        }
                    }
                }
            }
        }
    }
}
~~~

`implementation` is required. Bootstrap resolves module-relative paths against the contributing module before merging the manifests. `options`
is an optional provider-specific object, cloned per instance. Lower numeric `order` runs first and defaults to `0`. Equal orders use ordinal
filter ID order. Omit `extensions` to consider every representation, or specify candidate extensions without leading dots. An empty array selects
none. Before importing the implementation, the session compares extensions case-insensitively against the current effective extension.
A compound extension can also match a suffix of the effective name when it ends in the effective extension.

### Provider contract

A filter module default-exports a class constructed as `new Implementation(services, options)`. It can destructure injected Services such as
`dialog` from the first argument. The session resolves these dependencies through the editor Page's Services scope. Each considered filter has
its own instance per session. Its runtime state belongs in that instance.

| Method | Contract |
| --- | --- |
| `match(context)` | Returns a boolean or a promise of one. It can inspect the current content and metadata to decide whether to apply. |
| `load(context)` | Returns a transformation result for the editable direction. |
| `save(context)` | Returns a transformation result for the stored direction. Stage state needed after persistence in the result's optional `commit` field. |
| `afterSave(commit, entry)` | Optional. Receives the exact staged value and a snapshot of the stored entry after persistence. Updates the filter's committed state. |
| `dispose()` | Optional. Releases resources and any session-specific state. |

Methods may be asynchronous. The context is a fresh read-only top-level object. `src`, `path`, and `editor` identify the original Filesystem
reference, storage path, and caller-supplied editor ID. `entry` is a defensive snapshot of the raw entry. `name`, `extension`, `contentType`, and
`content` describe the current representation. The initial name is the basename and the initial extension is its final suffix without the dot
(or `""`). Text sessions start with UTF-8 text and `text/plain;charset=utf-8`. Image sessions read the stored bytes as a `Blob` with
`application/octet-stream` metadata when a filter is a candidate. `signal` is the optional opening AbortSignal for `match()` and `load()`
and is undefined in `save()`.

A transformation result must contain `content` as a string or `Blob`. It can set `name`, `extension`, and `contentType`. In `load()`, omitted
metadata inherits the current values. In `save()`, omitted metadata restores the values that preceded this filter on load. Changing `name` derives
the extension from its final suffix unless the result gives an explicit `extension`. Extensions are normalized to lowercase. An explicit extension
can represent a compound suffix. Text sessions require a final string. Only `save()` consumes `commit`, and the session passes it to that instance's
`afterSave()` if present.

### Editor sessions

The Page imports `EditorSession` from `x-filesystem/js/editor-session.js` and passes its injected `services` scope when it opens a session.

~~~js
const session = await EditorSession.open(services, {src, path, editor: "text"});
try {
    const edited = edit(session.content, session.extension);
    await session.save(edited);
} finally {
    await session.dispose();
}
~~~

For text sessions, `session.content` is the loaded or last persisted editable text. `session.extension` and `session.contentType` describe the
representation, and `session.entry` is a snapshot of the stored entry. `EditorSession.open()` opens raw storage through the Filesystems Service,
reads the filter descriptors from the composed configuration, and applies matching filters in order.
Each candidate sees the preceding output. If none match, the text session exposes the original text directly. An opening failure or cancellation
rejects the call and disposes constructed filters. The optional `signal` lets a caller invalidate an opening while it is pending.

In a text session, `save(content)` runs the same applied instances in reverse order without matching again. It writes to the original path only after all
transformations succeed. A transform or persistence failure rejects the call, retains the last persisted editable snapshot, and skips all
post-save hooks. Keep committed provider state unchanged in `save()` so the caller can retry. Once persistence succeeds, the session records the
new editable snapshot and runs the post-save hooks in save order. If a hook or entry refresh fails, the save reports that the file was persisted
and requires a new session before another save. A successful save resolves to the stored entry snapshot.

A session rejects overlapping saves. Disposal prevents new writes, waits for an already-started write and its hooks to settle, then releases all
constructed instances, including filters whose `match()` returned false. Callers should dispose sessions on close or before replacing them.
Concurrent sessions own independent state and use the underlying provider's write semantics when saving the same path.

Image Pages open a read-only session with `editor: "image"`. The session's `getReadUrl()` returns a provider URL when no filter applies. It
returns an object URL or a legacy image data URL for filtered content. Each read URL handle belongs to its caller, which calls `dispose()` if
provided. The viewer releases its display handle and session on refresh or unload. The `transformed` flag indicates whether any filter applied.

### AES files

The built-in `aes` filter is configured with extension `aes` and order `100`. It prompts through `dialog`, decrypts with the existing AES utility,
and removes the final `.aes` suffix from the effective name. For example, `/notes.md.AES` is edited in Markdown mode and saved to the same
storage path as folded Base64 ciphertext, with a line width of 76 characters. One session reuses the password across saves and releases it on
disposal. A cancelled prompt aborts the open, and a decryption error prevents the editor session from opening. The existing AES-CBC file format
includes a verifiable salt marker but provides no authentication for the full contents.

The session uses the bundled AES filter when the loaded configuration predates its registration. A configured `aes` descriptor takes precedence.

The image viewer uses the same AES filter. It displays legacy files whose plaintext is an `image/*` data URL and files whose plaintext is raw
image bytes. For raw bytes, the filter sets the image MIME type from the suffix exposed after removing `.aes`. The viewer offers printing for
untransformed images.

### XVault documents

The `x-vault` module contributes an `xvault` filter at order `200`. It recognizes initialized documents by their format-specific metadata,
prompts for a password, and refreshes its encryption context after a successful write. It can inspect the output of the AES filter, for example
when opening `settings.json.aes`. See [Editing XVault files in XShell](../40-extensions/xvault.md#editing-files-in-xshell).
