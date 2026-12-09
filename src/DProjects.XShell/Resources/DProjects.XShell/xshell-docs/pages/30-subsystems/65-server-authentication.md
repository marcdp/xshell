# Server authentication and authorization

The XShell host registers named ASP.NET Core authentication schemes and authorization policies. A scheme verifies HTTP credentials and produces a
`ClaimsPrincipal`. Policies use that principal to authorize an operation. [Vault Connections](100-vault.md#connections) and
[Authenticated Fetch](60-authentication.md) send credentials to a remote HTTP server. The server independently verifies those credentials.
Vault unlock, local Identity IDs, and local Identity claims have no role in the server’s trust decision.

## Run the localhost demo

Run the following PowerShell commands from the repository root. Supply the HTTPS discovery authority and audience for an externally issued
JWT access token. Keep that token available for the Vault Connection setup. The remaining credentials can be generated locally.

```powershell
dotnet dev-certs https --trust
$env:XSHELL_DEMO_ORIGIN = 'https://localhost:7443'
$env:ASPNETCORE_URLS = $env:XSHELL_DEMO_ORIGIN
$env:XSHELL_DEMO_JWT_AUTHORITY = Read-Host 'HTTPS JWT discovery authority'
$env:XSHELL_DEMO_JWT_AUDIENCE = Read-Host 'JWT audience'

$demoApiKey = [Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
$env:XSHELL_DEMO_API_KEY_HASH = [Convert]::ToBase64String(
    [Security.Cryptography.SHA256]::HashData([Text.Encoding]::ASCII.GetBytes($demoApiKey)))
$env:XSHELL_DEMO_HMAC_KEY = [Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))

$demoP256 = [Security.Cryptography.ECDsa]::Create([Security.Cryptography.ECCurve+NamedCurves]::nistP256)
try {
    $env:XSHELL_DEMO_P256_PUBLIC_KEY = [Convert]::ToBase64String($demoP256.ExportSubjectPublicKeyInfo())
    $demoP256PrivateKey = [Convert]::ToBase64String($demoP256.ExportPkcs8PrivateKey())
} finally {
    $demoP256.Dispose()
}

$demoServer = Start-Job -WorkingDirectory (Get-Location).Path -ScriptBlock {
    dotnet run --project src/DProjects.XShell -c Release --no-launch-profile -- server --config config/server.security-demo.jsonc
}
Receive-Job $demoServer -Keep
```

Once the server is listening, open `https://localhost:7443/` to use the Cookbook. In **Preferences → Identities**, create an Identity named
`security-demo`. Open **Vault resources → Connections** and unlock or initialize Vault. For each Connection, append its name and a trailing
slash to `https://localhost:7443/api/security-demo/` to get its realm. To test it, add `status.json` to that realm. For example, test
`api-key` at `https://localhost:7443/api/security-demo/api-key/status.json`.

| Connection name | Provider | Vault credential fields |
| --- | --- | --- |
| `api-key` | `httpApiKey` | `headerName` is `X-API-Key`. `apiKey` is the value of `$demoApiKey`. |
| `bearer` | `httpBearer` | `token` is the issued access token for the configured authority and audience. |
| `p256` | `httpSignature` | `algorithm` is `ecdsa-p256-sha256`, `keyId` is `demo-p256`, and `key` is the value of `$demoP256PrivateKey`. |
| `hmac` | `httpSignature` | `algorithm` is `hmac-sha256`, `keyId` is `demo-hmac`, and `key` is the value of `$env:XSHELL_DEMO_HMAC_KEY`. |

All four mounts serve the same document under the same authorization policy. This example uses the injected `authenticatedFetch` service
and explicitly selects each Connection.

```js
const base = "https://localhost:7443/api/security-demo/";
for (const name of ["api-key", "bearer", "p256", "hmac"]) {
    const url = `${base}${name}/status.json`;
    const response = await authenticatedFetch(url, { connection: `security-demo:${name}` });
    console.log(name, response.status, await response.text());
}
```

Each configured Connection should return `200` with the sample document. An ordinary request to the same URL without credentials should
return `401`, while the Cookbook remains publicly accessible on the local demo host. Keep issued tokens and generated client credentials in Vault.
Use `Stop-Job $demoServer` when you finish the demo.

## Private configuration

Declare `authentication.schemes`, `authorization.policies`, and optional `cors` in the private
[server JSONC file](../10-architecture/40-hosting.md#server-command). The repository’s `config/schemas/server.schema.json` describes its shape.
The host validates resolved settings and security references before listening. The CLI expands `${env:NAME}` inside string values.
When using `AddXShell` with C# objects, construct the values from the embedding host’s private configuration.

```jsonc
{
    "authentication": {
        "defaultScheme": "api",
        "schemes": {
            "api": {
                "implementation": "api-key",
                "options": {
                    "headerName": "X-API-Key",
                    "credentials": {
                        "backup-agent": {
                            "secretHash": "${env:BACKUP_API_KEY_HASH}",
                            "claims": [{ "type": "name", "value": "Backup agent" }, { "type": "role", "value": "backup" }]
                        }
                    }
                }
            },
            "signature": {
                "implementation": "http-signature",
                "options": {
                    "origin": "https://backup.example",
                    "credentials": {
                        "backup-p256": {
                            "algorithm": "ecdsa-p256-sha256",
                            "key": "${env:BACKUP_P256_PUBLIC_KEY}",
                            "claims": [{ "type": "role", "value": "backup" }]
                        }
                    }
                }
            },
            "partner": {
                "implementation": "jwt-bearer",
                "options": { "authority": "https://identity.example", "audience": "xshell-backup" }
            }
        }
    },
    "authorization": {
        "policies": {
            "backup": { "schemes": ["api", "signature", "partner"], "roles": ["backup"] }
        }
    },
    "cors": {
        "origins": ["https://app.example"],
        "methods": ["GET", "HEAD"],
        "headers": ["X-API-Key", "Signature", "Signature-Input", "Content-Digest", "Content-Type", "Authorization"]
    },
    "middlewares": [
        {
            "handler": "DProjects.XShell.Middlewares.StaticFilesMiddleware",
            "path": "/api/backup",
            "authorization": "backup",
            "options": { "directory": "./backup-files" }
        }
    ]
}
```

Scheme names are independent of their implementations. Each named scheme has its own options and credentials. Scheme references are case sensitive.
`defaultScheme` supplies native defaults. `defaultAuthenticateScheme`, `defaultChallengeScheme`, and `defaultForbidScheme` can select separate
registered schemes. ASP.NET Core can select a sole registered scheme automatically. With several schemes, specify the accepted schemes on the policy
or configure unambiguous defaults for authentication, challenge, and forbid. Embedding applications can supply schemes and policies through native
registration. Scheme names must be distinct and XShell’s configured defaults must agree with any defaults the host already set.

Policies default `requireAuthenticatedUser` to `true`. Policy names are case insensitive. An explicit `schemes` list asks ASP.NET Core to
authenticate against those schemes. Any successful scheme can establish a principal. ASP.NET Core combines identities when several schemes succeed,
so a role and a required claim can come from different accepted identities. Use separate policies or a single scheme when that distinction matters.
Every policy requirement must pass. Any one of the listed `roles` is sufficient. Each `claims` entry requires its `type` and, if `values` is
nonempty, one of those values. With `requireAuthenticatedUser: false`, a policy must still define a role or claim requirement.

For static credentials, `claims` is an ordered array of `{ "type": "...", "value": "..." }` objects and can repeat a claim type. Across
the three implementations, `name` supplies the display name and `role` supplies role membership. Include `sub` as a stable subject claim
when the application needs one. Configure the external issuer to emit the claim types required by the policy.

## API keys

The `api-key` handler accepts a single opaque value in the configured custom header and defaults to `X-API-Key`. It accepts printable ASCII
without outer spaces or commas. Use a unique random key with at least 256 bits of entropy. Compute SHA-256 over the ASCII bytes of the exact key
string, then save the digest as canonical standard Base64 in `secretHash`. Send the original key in the Connection. Keep the key and its
verifier in private provisioning channels. This verifier format relies on high-entropy keys.

```powershell
$apiKey = [Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
$env:BACKUP_API_KEY_HASH = [Convert]::ToBase64String(
    [Security.Cryptography.SHA256]::HashData([Text.Encoding]::ASCII.GetBytes($apiKey)))
```

Transfer `$apiKey` to the client through your secret manager. For rotation, add a credential ID with a new verifier and the intended claims,
restart the host, update the client credential, then remove the old verifier and restart again. Removal plus restart also revokes a credential.

## HTTP Message Signatures

The `http-signature` handler verifies the [Vault RFC 9421 profile](100-vault.md#http-message-signature) with the `xshell` label and
`xshell-v1` tag. Enroll each key under its exact case-sensitive `keyId`. Each enrollment binds one algorithm and a set of server-controlled claims.

| Algorithm | Server `key` | Vault `key` |
| --- | --- | --- |
| `ecdsa-p256-sha256` | Standard Base64 of a P-256 SPKI DER public key | Standard Base64 of the matching PKCS#8 DER private key |
| `hmac-sha256` | Standard Base64 of a randomly generated shared secret, 32 to 3,072 bytes | The same Base64-encoded shared secret |

Prefer ECDSA when the verifier only needs a public key. To rotate either type, enroll a new key ID, restart, change the Connection, then remove
the retired key ID and restart. The server rejects the Vault client’s ML-DSA algorithms. Native .NET 10 ML-DSA support depends on the platform’s
cryptographic library and is unavailable on some supported host platforms. [Platform support](https://learn.microsoft.com/dotnet/standard/security/cross-platform-cryptography)

Set `origin` to the canonical public HTTPS origin, including any nondefault port. The signature covers the method, full public target URI
including the encoded path and query, and SHA-256 `Content-Digest` including for empty bodies. The verifier also requires coverage for
`Content-Type`, `Content-Encoding`, and `Content-Range` when present. Put any additional operation-sensitive headers in `requiredHeaders` as
lowercase names and send them in the signed request. The host verifies the exact body bytes and rewinds the stream. `maxBodyBytes` defaults to
8 MiB and accepts values from zero to 8,388,608 bytes. Application and transport limits can be lower.

The verifier permits a maximum signature lifetime of 60 seconds and a creation timestamp up to five seconds ahead of server time. Nonces are
consumed after signature and content verification. Keep host clocks synchronized. The bounded replay cache is local to one process and expires
entries with their signatures. A full cache rejects new signatures. A restart loses active nonce history. Deploy this profile on a single
verifier process when replay protection is required across all requests. A multi-instance deployment needs a shared atomic nonce store.

## JWT Bearer

`jwt-bearer` uses ASP.NET Core’s native Bearer handler. Set `authority` to the issuer’s HTTPS discovery base URL and `audience` to the
intended API audience. The handler validates issuer, signature, audience, and lifetime against discovery metadata and public signing keys.
It accepts RSA PKCS#1, RSA-PSS, and ECDSA SHA-2 JWT algorithms and uses one minute of clock skew. Provision an issued access token to
Vault’s `httpBearer` provider. Token issuance and refresh are handled by your issuer and client provisioning flow.

## Protecting HTTP resources

Set a declaration’s `authorization` to a named policy. The host checks protected URL prefixes before dispatching functional middleware.
An earlier catch-all or the SPA fallback cannot serve a protected URL anonymously. Matching protected mounts are cumulative. A route within
two protected mounts must satisfy both policies. Each protected middleware receives its policy’s principal. ASP.NET Core issues a challenge
(typically HTTP 401) for missing or invalid credentials and a forbid response (typically HTTP 403) when a principal lacks permission.
Protected mount responses use `Cache-Control: private, no-store`. Use `RequireAuthorization("policy-name")` for native ASP.NET Core endpoints.

Resources outside protected mounts preserve their declared access rules, including an embedding application’s native fallback policy and
any access checks a handler already performs. Place XShell before terminal middleware that serves the same URL space. XShell checks for
overlapping built-in physical resource directories and local `file:` filesystem roots under different mount policies. Protect aliases
for custom handlers or remote filesystem providers in their own configuration. Keep the private server configuration and protected data
outside public directory trees, public module packages, bootstrap metadata, client configuration contributions, and external caches.

## HTTPS, reverse proxies, and CORS

Serve the credential-bearing host over HTTPS. All three XShell implementations reject credentials on requests that the host sees as HTTP.
If a single reverse proxy terminates TLS, set `server.trustedProxies` to its exact peer IP addresses. The XShell pipeline applies native
forwarded headers for one trusted hop and requires both `X-Forwarded-For` and `X-Forwarded-Proto`. Configure the proxy to replace incoming
forwarding headers and restrict backend access. It must preserve the public Host, raw encoded path, query, and signed header and body values.
For signature-protected routes, disable intermediary path rewrites and body transformations. An embedding host can configure trusted native
forwarding upstream of XShell instead. Automatic unrestricted forwarded headers are incompatible with XShell security configuration.

For browser clients at another origin, list exact `cors.origins`, the allowed `methods` and all relevant request `headers`. Include
`Authorization` for Bearer, the configured API key header, or `Signature`, `Signature-Input`, `Content-Digest` and any other covered request
headers for signatures. Native CORS handles preflight before XShell checks authorization. The actual request must still satisfy the policy.
If the client uses a Content Security Policy, allow the protected server’s origin in its `connect-src` directive.

## Vault Connection examples

Create a Connection owned by an existing Identity named `work`. Supply the credential selected by that provider. These examples use values
obtained from the provisioning flow and the same destination as the server example.

```js
await identity.connections.create("backup-key", {
    realm: "https://backup.example/api/backup/", authType: "httpApiKey",
    authInfo: { headerName: "X-API-Key", apiKey: provisionedApiKey }
});
await identity.connections.create("backup-signature", {
    realm: "https://backup.example/api/backup/", authType: "httpSignature",
    authInfo: { algorithm: "ecdsa-p256-sha256", keyId: "backup-p256", key: provisionedPrivateKey }
});
await identity.connections.create("backup-bearer", {
    realm: "https://backup.example/api/backup/", authType: "httpBearer",
    authInfo: { token: provisionedAccessToken }
});
const response = await authenticatedFetch("https://backup.example/api/backup/report.json", {
    connection: "work:backup-signature"
});
```

If several Connections can match the same URL, pass an explicit Connection reference or use an Identity-scoped Connections API. Vault
enforces destination realms and transport safeguards independently of the server policy.
