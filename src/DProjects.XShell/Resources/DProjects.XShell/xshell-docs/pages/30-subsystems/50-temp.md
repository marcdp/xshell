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

`upload(files, onProgress)` accepts a File or an iterable file collection such as an array/FileList. It always resolves to an array in input order,
including single
uploads. Each file uses its own XMLHttpRequest POST with a FormData field `file`; requests run concurrently through `Promise.all`.
Success entries contain unchanged response text. Each rejected upload becomes `"error: " + message` rather than rejecting the whole batch.

Progress receives `{ name, loaded, total, percent }` only for length-computable events. `name` is the input file name; each concurrent request
reports independently. There is no cancellation argument.

`getAbsoluteUrl(resource)` replaces leading `temp:/` with `xshell.services.temp.options.url`, preserving path/query. It performs string conversion
rather than validation or Resolver/Loader processing; call it only on a successful identifier. The optional
[TempEndpoint](../10-architecture/40-hosting.md#temporary-storage) publishes its mount as `services.temp.options.url`.
Registrations with different endpoints conflict at startup. An explicit host override can replace the published URL after contributions compose.

## HTTP contract

Enable `openApi` on the Temp endpoint declaration to serve the [service document](../10-architecture/40-hosting.md#openapi)
at the Temp mount followed by `/openapi.json`.

POST is accepted at the configured mount, with or without a trailing slash, with form content and exactly one file.
No particular field name is required by the server.
Success creates a GUID directory and returns **201**, `text/plain`, without a JSON wrapper or Location header:

```text
temp:/<guid-N>/<escaped-file-name>?size=<bytes>&type=<extension-mime-type>&hash=<lowercase-sha256>&expiration=<unix-seconds>
```

`size` is stored length, `type` is inferred from the filename extension, `hash` covers stored bytes, and `expiration` is a UTC Unix timestamp.

GET uses the endpoint declaration's `path` followed by `/<guid>/<escaped-file-name>`. The server does not check metadata query parameters.
The endpoint validates the GUID, normalizes filenames to their basename, rejects empty/`.`/`..` names, and checks containment inside the root.
It streams the stored file with content length and extension-based content type, falling back to `application/octet-stream`.
Only `image/png`, `image/jpeg`, `image/gif`, `image/webp`, `image/avif`, `text/plain`, and `application/pdf` are served with
`Content-Disposition: inline`. All other content types are served with `Content-Disposition: attachment` and the sanitized filename;
`image/svg+xml` is intentionally not inline. Every successful GET includes `X-Content-Type-Options: nosniff`.
The `type` metadata in a `temp:/...` identifier does not control the HTTP content type or disposition.

Non-form uploads return **415**, malformed forms and invalid file counts or names return **400**, and oversized files return **413**.
Invalid or missing GET paths or files return **404**.
Unsupported methods, including HEAD/DELETE, and POST to child paths return **405**. There is no delete API.

## Storage and expiration

| Host setting | Default |
| --- | --- |
| `directory` | Required physical storage directory |
| `expirationTime` | One hour |
| `fileSizeLimit` | `104857600` bytes (100 MiB) |

The storage root is created when XShell activates the endpoint. Cleanup first runs after five minutes and then every five minutes until the host stops.
It deletes GUID directories whose creation time plus retention has passed; errors are swallowed.
Expiration is eventual cleanup, not a hard GET deadline: GET does not check expiration. Response expiration and directory creation-based
cleanup timestamps can differ slightly.

Configure a named policy with the endpoint declaration's `authorization` field to control access to uploads and downloads.
Access is granted at the mount level and applies to all files served there. The endpoint accepts ordinary multipart requests without an
antiforgery token, so configure an appropriate host policy if the browser supplies credentials automatically.
MIME and hash metadata are not content trust checks.

See [Hosting](../10-architecture/40-hosting.md) and [Components](../20-components/index.md).
