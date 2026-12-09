# Filesystems

The `filesystems` Service opens Filesystem instances. Modules contribute four kinds of configuration under `xshell.services.filesystems.options`.

- `providers` supply raw storage implementations.
- `commands` expose explicit filesystem actions.
- `editors` select the Page that presents a file.
- `filters` transform content as an editor session loads and saves it.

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
new Implementation(injectedServices, options, credentials)
~~~

The first constructor argument is a lazy proxy over the owning Services context. The second contains only validated provider options; it never contains `url`.
The optional third argument is the provider `credentials` object and defaults to `null` for raw URL opening. Each provider derives its diagnostic `filesystem.url`
from the same options projection used by Filesystems. The domain URL identifies the current raw-open request; no synthetic `filesystem:` Loader identity is created.

The resulting Filesystem is a runtime provider instance, not an individually registered XShell Service. Filesystems owns result caching,
in-flight promise sharing, and failed-creation eviction. Provider construction does not create Loader registry diagnostics or Bus events.

Use `getUrl(provider, options)` to compute a canonical URL from non-secret options. The method overlays the supplied options on configured defaults,
validates them, and requires the resulting scheme to match the provider ID. It leaves the supplied options untouched and runs without opening a
Filesystem, accessing credentials, or writing to storage.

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

Use `filesystems.test(provider, options, credentials, {signal})` to check basic access with the current configuration. Filesystems overlays the supplied
options on the provider defaults, validates options and credentials, and derives the canonical URL. It opens a temporary instance, checks that
`getEntry("/")` returns the root directory, and disposes of the instance on success or failure. The test leaves both runtime caches, Preferences, and
Vault credentials untouched, and performs no filesystem writes or definition changes.

The result is `{success: true, url, duration}` or `{success: false, error, duration}`, with elapsed time in milliseconds and a sanitized failure message.
Credentials are optional for providers that allow access without them. The optional final `{signal}` supports cancellation where the provider honors it.
The root lookup has a 10-second timeout. For `file:`, call from a user gesture so the browser can open the directory picker in the provider's configured
access mode. The timeout starts after the picker returns, and the returned handle is used only for that attempt. The native picker must be dismissed separately.
`opfs:` checks the current profile's logical root, and a memory test checks a fresh instance. Success verifies access to root metadata only.

## Named Filesystem definitions

Filesystems persists non-secret named definitions through Preferences and keeps the private storage-key convention inside the Service. Callers use only the
Filesystems domain API:

~~~js
await filesystems.listProviders();
await filesystems.listDefinitions();
await filesystems.getDefinition("work");
await filesystems.saveDefinition({
    name: "work",
    label: "Work Files",
    description: "Company documents and shared project files.",
    provider: "https",
    options: {
        scheme: "https",
        host: "files.example.com",
        path: "/documents"
    }
});
const filesystem = await filesystems.openNamed("work");
const sameFilesystem = await filesystems.open("named:work");
await filesystems.removeDefinition("work");
~~~

Each persisted definition contains `name`, `label`, `description`, `provider`, and the definition's own `options`. Filesystems merges configured provider defaults,
validates the effective options through `Implementation.optionsDefinition.schema`, and derives the canonical URL with
`Implementation.optionsDefinition.getUrl()`. The selected provider ID must agree with the derived URL scheme; the URL itself is not persisted.

The `name` is the stable programmatic registration identity: it is chosen when the definition is created and is read-only during ordinary editing. The
`label` is an optional editable display name. An omitted or blank label is stored as an empty string. Navigation displays the registration name
when the label is empty. The optional `description` provides explanatory metadata. `provider` selects the implementation and
`options` contains its declarative configuration. Label and description do not affect provider options, credentials, the provider URL, or runtime cache identity.
Changing a registration name would require an explicit rename operation across its persisted definition, credentials, named runtime cache identity, and callers
of `openNamed(name)`; the current management Page does not support that operation.

Named runtime instances cache by registration name in a map separate from raw provider URL caching. `open("named:" + name)` and `openNamed(name)` share that
same identity and in-flight creation, while different names remain different identities even when their derived URLs match. Saving or removing a definition
invalidates that name's cache entry. Callers should retain the original `named:<name>` reference when navigating so the registration identity and its credentials
are not replaced by the provider's canonical URL.

The Filesystems Preferences Page lists named definitions and opens a generic provider-driven detail Page as a normal Navigation stack entry for add or edit
operations. The detail Page renders non-secret options from `optionsSchema` and, when present, credentials from `credentialsSchema`.
The read-only **URL** field previews the result of `getUrl()` and is blank while the provider options are incomplete or invalid.
The **Reference** field shows `named:<name>` for a valid name. Both fields can be selected and copied. They are calculated from the form and stay out of storage.
**Test** checks the current options and credentials before saving and works with a blank name. Changing the provider, its options, or its credentials clears
the result. Saving is available after the test finishes regardless of its outcome.
Pages call only Filesystems domain methods; storage access remains inside the Service:

~~~text
Filesystems Preferences Page
    ↓
Filesystems Service
    ├── Preferences → named non-secret definitions
    └── Vault       → provider credential payload
~~~

`getDefinition(name)` returns one defensive definition plus its optional credentials for editing. `saveDefinition(definition, credentials)` preserves existing
credentials when the second argument is omitted, replaces them when it is an object, and removes them when it is `null`. Named opening through either
Credential Secret names use the reserved `x-filesystem-credentials-` prefix followed by the lowercase hexadecimal encoding of the exact
Filesystem name. Names that differ by case or punctuation use separate credentials. Older colon-delimited credential names trigger Vault's
[compatibility error](100-vault.md#vault-storage). Recover those credentials with the previous version before resetting Vault, or
configure them again in a fresh Profile.

`openNamed(name)` or `open("named:" + name)` retrieves stored credentials with `vault.secrets.get()` and validates them before passing them separately to the
provider constructor. Credential-bearing saves establish Vault access before changing either
persistence boundary, so cancelled or failed vault access leaves the definition unchanged. Removal derives the credential key from the definition name and does
not require the provider to remain installed; stale named definitions and any associated Secret therefore remain removable. Removing a definition first checks
for that deterministic Secret with `vault.secrets.has()` and requests authentication only when the Secret exists. Removing a non-secret filesystem therefore
does not require Vault authentication. Credential payloads never enter provider URLs or cache keys.

Named Filesystems do not yet accept [qualified Connection references](60-authentication.md#declarative-connection-references). The existing
provider credential handling remains in use.

Stack navigation is not a request/response dialog: the manager does not wait for a child close result. After `saveDefinition()` or `removeDefinition()` commits,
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

## Providers

`options.providers` is an object keyed by normalized URL scheme without the trailing colon. Each definition has a required `implementation` string
and optional `options` object containing provider-level defaults. Every selected provider class must expose one static provider options definition:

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

Providers that require sensitive configuration may additionally expose an optional `credentialsDefinition`:

~~~js
static credentialsDefinition = {
    schema: {
        type: "object",
        required: ["username", "password"],
        properties: {
            username: {type: "string", minLength: 1},
            password: {type: "string", writeOnly: true}
        },
        additionalProperties: false
    }
};
~~~

The provider metadata and construction responsibilities remain separate:

~~~text
Filesystem provider
├── optionsDefinition
│   ├── schema
│   ├── parseUrl(url) → options
│   └── getUrl(options) → URL
├── credentialsDefinition?
│   └── schema
├── getCacheKey(url)?
└── constructor(services, options, credentials)
~~~

`credentialsDefinition.schema` describes sensitive provider configuration passed separately as constructor argument three. Providers without credentials omit
`credentialsDefinition`; the bundled memory, HTTP, OPFS, and local-file providers all omit it. Credentials never participate in `parseUrl()`, `getUrl()`,
`filesystem.url`, or cache identity, and they must never be encoded in provider URLs. In particular, the HTTP provider continues to reject embedded usernames
and passwords.

When a provider is opened, Filesystems validates the optional descriptor and compiles `credentialsDefinition.schema` to reject malformed JSON Schema before
construction. This schema check does not validate required credential properties when no payload exists. Raw `open(url)` continues to supply `null` because
credentials belong only to named definitions. The generic detail Page uses `optionsDefinition.schema` and `credentialsDefinition.schema`; Filesystems validates
both payloads authoritatively and keeps providers unaware of persistence. Providers intended to be editable through the generic Filesystems Preferences Page
should expose schemas compatible with the supported `x-schema` form subset; this management UI capability does not restrict broader provider validation schemas.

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
| `dispose()` | Optional. Releases credentials, resources, and any session-specific state. |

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
