# Authentication

The optional [`x-identity` module](70-identity.md) prepares native Requests for explicit Fetch calls. Each Identity authenticates requests for its own
realm. The destination server decides whether to trust the credential and authorize the operation.

## Preparing and sending a request

```js
const principal = services.resolve("principal");
const request = new Request("https://storage.example.com/files?limit=20");
const prepared = await principal.authenticate(request, {required: true});
const response = await fetch(prepared);
```

Use the returned Request directly. Authentication can consume the original body. Overriding its headers, method, target, body, or credentials and
redirect options can invalidate authentication. A matching Identity prepares the Request with `credentials: "omit"` and `redirect: "error"`. It
preserves the cancellation signal and rejects `no-cors` and navigation Requests, unavailable credentials, and existing authentication fields.
Requests with `Authorization`, `Proxy-Authorization`, `Cookie`, `Cookie2`, `Signature`, `Signature-Input`, `Content-Digest` or `Digest` conflict.

If no realm matches, optional authentication returns the same Request object. Use `required: true` when you intend only authenticated access.
Preparation failures propagate to the caller. Filesystem, Store, Temp and Loader retain their existing transport behavior.

## Bearer requests

The provider reads the current token from its named [Secrets](100-secrets.md) entry and sets `Authorization: Bearer <token>`. The token must use
[RFC 6750 bearer syntax](https://www.rfc-editor.org/rfc/rfc6750.html#section-2.1). HTTPS protects the bearer token in transit.

## HTTP Message Signature profile

The `publicKey` provider uses [RFC 9421](https://www.rfc-editor.org/rfc/rfc9421.html) HTTP Message Signatures and
[RFC 9530](https://www.rfc-editor.org/rfc/rfc9530.html) Content-Digest.

| Field or parameter | Value |
| --- | --- |
| Signature label | `xshell` |
| `alg` | `ecdsa-p256-sha256` |
| `tag` | `xshell-v1` |
| `keyid` | SHA-256 [RFC 7638](https://www.rfc-editor.org/rfc/rfc7638.html) JWK thumbprint, unpadded Base64url |
| `created` | Current Unix timestamp in seconds |
| `expires` | `created + 60` |
| `nonce` | Fresh 128 cryptographically random bits, unpadded Base64url |
| Signature | 64-byte ECDSA `r \|\| s` concatenation, encoded as a Structured Fields byte sequence |

Coverage order is `@method`, `@target-uri`, `content-digest`, `content-type` when present, then all other supported application-supplied headers
in ascending order by lowercase name. This includes Range, conditional fields, Content-Encoding, and operation-specific fields. The target URI
comes from the final native Request URL with its percent encoding, query order and repeated query keys intact. Header values use the native
Fetch Headers representation, which strips outer whitespace and joins repeated values with comma and space. V0 supports printable ASCII and
horizontal tab in field values and rejects unsupported values. Use one field value for headers whose HTTP semantics do not allow lists.

Browser-generated fields added during transport are outside coverage. If any of these fields is visible on the input Request, signing rejects
it because its value cannot be reliably controlled or preserved:

```text
accept-charset, accept-encoding, access-control-request-headers, access-control-request-method,
connection, content-length, date, dnt, expect, host, keep-alive, origin, priority, referer,
set-cookie, te, trailer, transfer-encoding, upgrade, user-agent, via, sec-*, proxy-*
```

Fetch may already discard a forbidden field while constructing the input Request. Set referrer behavior using Fetch's Request options.

The signature base uses RFC 9421 quoted component identifiers, a colon and space before each component value, and LF between lines.
The final line is `"@signature-params"` and contains the serialized inner list followed by `created`, `expires`, `nonce`, `alg`, `keyid`, and
`tag` in that order. `Signature-Input` carries the inner list and parameters under `xshell`, and `Signature` carries the signature byte sequence
under the same label. Web Crypto performs ECDSA's SHA-256 hashing over the signature base. Each authentication creates a fresh signature and nonce.

### Content integrity

`Content-Digest` has the form `sha-256=:BASE64_DIGEST:`. The digest covers the exact serialized body, including encoded text, binary data and any
multipart boundaries. Requests without a body carry the SHA-256 digest of empty content. Both the digest and signature byte sequences use standard
Base64. The provider reads and buffers up to 8 MiB, checks the bound as it reads, and rejects oversized, unreadable, locked or consumed bodies.
The prepared Request carries the buffered bytes and the original Content-Type, including the boundary generated for FormData.

## Cross-origin and server verification

A cross-origin server must allow the application's origin, the request method, and the relevant request headers in CORS. Allow `Authorization`
explicitly for bearer authentication. Allow `Content-Digest`, `Signature-Input`, `Signature` and the applicable application headers for signed requests.
The browser sends preflight requests without an Identity. The destination must handle preflight before checking request authentication.

Successful verification demonstrates possession of the signing credential. The server must determine key trust, validate the content digest
against the received bytes, enforce its required signature coverage, check the profile and validity window, prevent replay with nonce tracking,
and authorize the operation. Agree on the target URI and header representation across proxies and gateways before verifying signatures.

Server handlers, key trust and revocation management, signed URLs, streaming signatures, WebSocket authentication, OAuth, OpenID Connect,
DPoP, X.509, and credential synchronization are outside V0.

## Related documentation

- [Identity](70-identity.md)
- [Subsystems](index.md)
- [ADR-0007](../60-adr/0007-client-realm-identity.md)
