# Temporary Files

The `temp` service uploads files to the ASP.NET Core Temp endpoint and returns logical temporary identifiers.

`temp` is framework-owned XShell infrastructure. The framework default configuration registers it through the standard service architecture:

```jsonc
"services": {
    "temp": {
        "contract": "temp",
        "implementation": "/services/temp.js",
        "lifetime": "singleton",
        "options": {
            "url": null
        }
    }
}
```

Bootstrap resolves the implementation path relative to the XShell framework assets, so the default implementation remains
`xshell/services/temp.js`; it does not belong to the `x` UI module. Its public contract is `xshell/contracts/temp.json`, discovered from the framework file
inventory as `contract:temp`.

The implementation class and contract are loaded and options are validated during service registration. On first resolution, the singleton receives
its constructor dependencies through the normal service proxy and is validated against the `temp` contract. Consumers use standard controller injection:

```js
controller({ temp }) {
    // use temp.upload(...) or temp.getAbsoluteUrl(...)
}
```

Applications can replace the implementation through `xshell.services.temp.implementation`; the replacement uses the same merge, loading,
dependency-injection, singleton, and contract-validation behavior as every configured service. The default implementation receives its endpoint
from `xshell.services.temp.options.url`. The framework default `null` means that no endpoint is configured and permits applications without
temporary storage to start. In that case, uploads report an error for each requested file and `getAbsoluteUrl()` throws.

## Browser API

```js
const results = await temp.upload(file, progress => {
    console.log(progress.loaded, progress.total, progress.percent);
});
const resource = results[0];
if (!resource.startsWith("error: ")) {
    const downloadUrl = temp.getAbsoluteUrl(resource);
}
```

`upload(files, onProgress)` accepts a File or an iterable file collection such as an array or FileList. It resolves to an array in input order,
including single uploads. Files upload concurrently and each file sends its parts sequentially. Successful entries contain unchanged server
response text. Individual failures become `"error: " + message`.

Progress receives `{ name, loaded, total, percent }` independently for each file. `loaded` counts cumulative file bytes without counting a
retried part twice, `total` is the original file size, and `percent` reaches 100 only after successful consolidation. Empty files report
`{ name, loaded: 0, total: 0, percent: 100 }` after completion. The public Temp service contract, registration, and client configuration are unchanged.

`getAbsoluteUrl(resource)` replaces the leading `temp:/` with the configured Temp endpoint and preserves the path and query.
[TempEndpoint](../10-architecture/40-hosting.md#temporary-storage) publishes its mount as `services.temp.options.url`. An explicit host override
can replace the published URL after contributions compose.

## HTTP contract

Enable `openApi` on the Temp endpoint declaration to serve the [service document](../10-architecture/40-hosting.md#openapi)
at the Temp mount followed by `/openapi.json`. Paths below are relative to that mount.

| Method and path | Request | Success |
| --- | --- | --- |
| `POST /uploads` | JSON with `filename`, `size` in bytes, and the preferred `partSize` in bytes | **201** with JSON `{ id, partSize, partCount, expiration }` |
| `GET /uploads` | Capability header | **200** with JSON `{ filename, size, partSize, partCount, acceptedParts, acceptedBytes, expiration, state }` |
| `PUT /uploads/parts/{number}` | Capability header and raw `application/octet-stream` bytes | **204** once the part has been committed |
| `POST /uploads/complete` | Capability header | **201** with the logical `temp:/` URI as `text/plain` |
| `DELETE /uploads` | Capability header | **204** after removing the pending session |
| `GET /{id}/{filename}` | Finalized file GUID and escaped filename | **200** with the file |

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

The default client requests 4 MiB parts. It uses up to three attempts for parts and completion on transient transport or HTTP failures. When a
part response is ambiguous, it checks status for acceptance before resending. Initialization runs once because a lost response may have already
created a session. If a known session fails, the client attempts cancellation and preserves the original error. An abandoned session expires
automatically. Applications cannot pause or resume a default-client upload across reloads. Direct HTTP clients can recover with a saved capability.

Completion returns the same URI format as before, with an independent file GUID, no JSON wrapper and no Location header.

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
| `fileSizeLimit` | `104857600` bytes (100 MiB) |
| `partSizeLimit` | `4194304` bytes (4 MiB) |

One host manages the storage root. Pending sessions live in `.uploads/<upload-id>/` with an atomic `manifest.json` and numbered part files.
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
