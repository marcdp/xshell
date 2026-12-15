# Temporary Files

The optional `x-temp` module supplies the `temp` service, which uploads files through named storage providers and returns logical temporary
references. Its HTTP provider uses the independently configured ASP.NET Core [Temp endpoint](../10-architecture/40-hosting.md#temporary-storage).

Select `x-temp` in the application's module graph to use the service. For example, add this dependency to the root module index.

```jsonc
"dependencies": {
    "x-temp": "module:x-temp:latest"
}
```

`x-temp` registers its singleton under `xshell.services.temp`. Bootstrap resolves the implementation in the selected module's
`/services/temp.js` and discovers its public contract in the module's `/contracts/temp.json` inventory as `contract:temp`.
The `x` UI module has no Temp dependency. Its `x-datafield` file controls require an available Temp service to upload files and resolve download
links. Saved references can still display their filename and size without the service.

The implementation class and contract are loaded and options are validated during service registration. On first resolution, the singleton receives
its constructor dependencies through the normal service proxy and is validated against the `temp` contract. Consumers use standard controller injection:

```js
controller({ temp }) {
    // Await temp.upload(...) or temp.getAbsoluteUrl(...).
}
```

Applications can replace the service implementation through `xshell.services.temp.implementation` using ordinary service configuration.
Selecting `x-temp` with an empty provider registry permits startup. Uploads then return an error for each file, and URL resolution rejects.

## Providers

Each registration in `xshell.services.temp.options.providers` declares an implementation and its private options. HTTP registrations can be
published by named [Temp endpoints](../10-architecture/40-hosting.md#temporary-storage) or configured directly. For example, the effective
service options can contain these registrations.

```jsonc
{
    "default": "default",
    "providers": {
        "default": { "implementation": "esm:x-temp:/providers/temp-http.js", "options": { "url": "/api/temp" } },
        "large": {
            "implementation": "esm:x-temp:/providers/temp-http.js",
            "options": { "url": "/api/temp-large", "preferredPartSize": 8388608 }
        }
    }
}
```

Provider names are case-sensitive and use 1–128 ASCII letters, digits, underscores, or hyphens. The names `__proto__`, `prototype`, and `constructor`
are reserved. A nonempty registry must contain the configured default. Choose a provider per upload with the optional `provider` argument.
An unknown provider produces an error for each requested file.

Temp resolves implementations through the ESM Resolver and Loader. The module-qualified HTTP provider reference resolves against the selected
`x-temp` assets. Use `"literal:/api/temp"` for an origin-relative endpoint URL in an authored module index. Use the values shown above in the
application's structured `xshell` contribution. Each configured Temp endpoint publishes the implementation and mount for its provider in that same
structure. The application selects `x-temp` separately and can add provider options through normal configuration composition.
Custom implementations can use module-relative asset references in an authored manifest or an `esm:` locator registered with the Resolver.
They default-export a class with a static `optionsSchema`, a constructor receiving the service dependencies and validated options,
and asynchronous `upload(file, onProgress)` and `getAbsoluteUrl(reference)` methods. The provider returns an unqualified logical reference.

A provider loads and constructs on its first upload or URL lookup. Registrations have independent instances even when they share an implementation.
Concurrent callers share the pending construction for that registration. A failed load or construction allows a later call to retry.

The HTTP provider discovers server capabilities on its first upload. Startup, construction, and URL resolution perform no capabilities request.
Concurrent uploads share the request. Successful responses are cached per provider for one minute, refreshed before the next validation after
expiration, and discarded on failed discovery so a later upload can retry. Before initialization the provider checks the file size and part count
and caps its preferred part size at the advertised limit. The initialization response determines the actual part size and count.
The HTTP provider's `preferredPartSize` defaults to 4 MiB. Its endpoint URL can be HTTP(S), application-relative, or origin-relative.

## Browser API

```js
const results = await temp.upload(file, progress => {
    console.log(progress.loaded, progress.total, progress.percent);
});
const resource = results[0];
if (!resource.startsWith("error: ")) {
    const downloadUrl = await temp.getAbsoluteUrl(resource);
}

const largeResults = await temp.upload(files, onProgress, { provider: "large" });
```

`upload(files, onProgress, options?)` accepts a File or an iterable file collection such as an array or FileList. It resolves to an array in input
order. Files upload concurrently and the HTTP provider sends each file's parts sequentially. Temp appends `provider=<name>` to every successful
reference. Individual failures become `"error: " + message`.

Progress receives `{ name, loaded, total, percent }` independently for each file. `loaded` counts cumulative file bytes without counting a
retried part twice, `total` is the original file size, and `percent` reaches 100 only after successful consolidation. Empty files report
`{ name, loaded: 0, total: 0, percent: 100 }` after completion.

`await temp.getAbsoluteUrl(resource)` resolves the originating provider and removes the routing query parameter. It preserves the escaped filename
and the rest of the query. A legacy unqualified reference always routes to the provider named `default`, even if new uploads use another provider.
Renaming or removing a provider can invalidate its previously issued references.

When migrating from the single `services.temp.options.url` option, place the URL in `services.temp.options.providers.default.options.url` and set
that registration's implementation to `esm:x-temp:/providers/temp-http.js`. An unnamed server Temp endpoint publishes the `default` provider automatically.
Keep existing two-argument uploads and update callers and replacement implementations to use asynchronous URL resolution.
HTTP providers require a server version that offers `GET /capabilities`.

## HTTP contract

Enable `openApi` on the Temp endpoint declaration to serve the [service document](../10-architecture/40-hosting.md#openapi)
at the Temp mount followed by `/openapi.json`. Paths below are relative to that mount.

| Method and path | Request | Success |
| --- | --- | --- |
| `GET /capabilities` | Native service authorization | **200** with the upload protocol version and configured limits |
| `POST /uploads` | JSON with `filename`, `size` in bytes, and the preferred `partSize` in bytes | **201** with JSON `{ id, partSize, partCount, expiration }` |
| `GET /uploads` | Capability header | **200** with JSON `{ filename, size, partSize, partCount, acceptedParts, acceptedBytes, expiration, state }` |
| `PUT /uploads/parts/{number}` | Capability header and raw `application/octet-stream` bytes | **204** once the part has been committed |
| `POST /uploads/complete` | Capability header | **201** with the logical `temp:/` URI as `text/plain` |
| `DELETE /uploads` | Capability header | **204** after removing the pending session |
| `GET /{id}/{filename}` | Finalized file GUID and escaped filename | **200** with the file |

`GET /capabilities` does not require an upload ID. It inherits the endpoint policy and returns `Cache-Control: no-store`. The response contains
`protocolVersion` (`"2.0.0"`), `fileSizeLimit` and `partSizeLimit` in bytes, `expirationTime` in seconds, and `maxParts`. Host authentication policies
and proxies may impose stricter limits.

The server chooses the smaller of the client's proposed part size and the configured maximum. The negotiated size stays fixed for the session
across restarts and configuration changes. All parts except the final one must have exactly the negotiated length. The final part contains the
remaining bytes, which may be a full part. Numbering starts at 1. Empty files use zero parts and can be completed immediately. The old
`POST /` with `multipart/form-data` has been removed. Direct HTTP clients must use the session protocol for every file size.

Send the ID returned by initialization in `X-Upload-Id` for status, part, completion, and cancellation requests. It is a sensitive capability
encoded as 64 lowercase hexadecimal characters. Anyone who possesses it and satisfies the native service authorization policy can manage the
session. Session access is capability-based, without identity ownership. Keep the ID out of URLs, logs, and diagnostics. Session responses use
`Cache-Control: no-store`, and protected responses use `private, no-store`. Serve production traffic over HTTPS. For cross-origin clients, configure
CORS to permit the application's origin, `GET`, `POST`, `PUT`, `DELETE`, and request headers `Content-Type` and `X-Upload-Id`, plus any headers required by
the host policy. Use the endpoint's direct URL, including for binary part uploads, and configure proxies and request logging to redact the capability.

Status reports the original filename, declared size, negotiated part size and count, accepted part numbers and bytes, and expiration as UTC Unix
seconds. The state is `pending` or `completed`. An accepted part can be retried or replaced. An invalid replacement leaves the accepted part intact.
Completion verifies all part lengths and the total size, streams the parts in order, and calculates SHA-256. A repeated completion returns the
same URI during finalized file retention. Cancellation removes only the pending session. Repeating it after removal returns **404**.

Invalid input or a missing, malformed, or repeated ID returns **400**. Unknown, canceled, or expired sessions and invalid download paths return
**404**. Incomplete completion and attempts to write or cancel a completed session return **409**. Oversized files or bodies return **413**,
unsupported request media types return **415**, and unavailable storage or exhausted admission limits return **503**. Unsupported methods may
return **405**. The host policy can challenge or forbid access to any operation, including the OpenAPI document.

The HTTP provider uses up to three attempts for parts and completion on transient transport or HTTP failures. When a
part response is ambiguous, it checks status for acceptance before resending. Initialization runs once because a lost response may have already
created a session. If a known session fails, the client attempts cancellation and preserves the original error. An abandoned session expires
automatically. Applications cannot pause or resume a default-client upload across reloads. Direct HTTP clients can recover with a saved capability.

Capabilities discovery, initialization, status, cancellation, and individual part uploads each have a 60-second timeout. Each completion attempt
has a 10-minute timeout to allow for waiting, consolidation, hashing, and publication. Completion retries reuse the same upload ID. External
proxies or hosting infrastructure may impose shorter limits.

HTTP completion returns a plain-text URI with an independent file GUID. The client adds provider qualification after receiving it.

```text
temp:/<guid-N>/<escaped-file-name>?size=<bytes>&type=<extension-mime-type>&hash=<lowercase-sha256>&expiration=<unix-seconds>
```

Downloads ignore the query parameters. The endpoint validates the GUID, normalizes filenames to their base name, checks path containment and
rejects links. It streams the file with content length and extension-based content type, falling back to `application/octet-stream`.
`image/png`, `image/jpeg`, `image/gif`, `image/webp`, `image/avif`, `text/plain`, and `application/pdf` use `Content-Disposition: inline`. Other types use
`Content-Disposition: attachment` with the filename. Every successful download includes `X-Content-Type-Options: nosniff`.

## Storage and expiration

| Host setting | Default |
| --- | --- |
| `directory` | Required physical storage directory |
| `expirationTime` | One hour |
| `fileSizeLimit` | `1073741824` bytes (1 GiB) |
| `partSizeLimit` | `4194304` bytes (4 MiB) |

One host manages the storage root. Pending sessions live in `.uploads/<upload-id>/` with an atomic `index.json` and numbered part files.
Completion stages a private directory, writes the completion receipt, and atomically moves the directory into the root under the file GUID.
The file lives in `<guid>/content/<filename>` and retention is stored alongside the content directory. Legacy `<guid>/<filename>` downloads continue
to work. The download route serves neither staging files nor metadata. Keep the storage directory private and outside any separately served
file tree. On restart, published files keep their receipts and unused parts are removed. A consolidation interrupted before publication is
discarded while accepted parts remain available for retry.

A store admits up to 128 pending sessions, 1,024 session records including completion receipts, and 10,000 parts per file. Active sessions
reserve their declared sizes up to the larger of 1 GiB and the configured file limit. Reservations do not preallocate disk space. Budget disk
space for accepted parts, a staged replacement per session, and consolidation. The endpoint admits up to 32 session requests at once and
runs one consolidation at a time. Finalized files remain on disk until their retention expires.

Pending retention starts at initialization. Finalized file and receipt retention starts at publication. Cleanup runs at startup and every five
minutes. It removes expired sessions, receipts and abandoned staging, and moves expired finalized directories out of the download namespace
before deleting them. A download can remain available until cleanup runs.

See [Hosting](../10-architecture/40-hosting.md#temporary-storage) for host and proxy request limits.
