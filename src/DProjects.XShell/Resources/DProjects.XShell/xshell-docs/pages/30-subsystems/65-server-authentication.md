# Server authentication and authorization

The XShell host registers named ASP.NET Core authentication schemes and authorization policies. A scheme verifies HTTP credentials and produces a
`ClaimsPrincipal`. Policies use that principal to authorize an operation. [Vault Connections](100-vault.md#connections) and
[Authenticated Fetch](60-authentication.md) send credentials to a remote HTTP server. The server independently verifies those credentials.
Vault unlock, local Identity IDs, and local Identity claims have no role in the server’s trust decision.

## Run the localhost demo

Run the following PowerShell commands from the repository root. `server.demo.jsonc` contains the verifier for the fixed demo key.
Use this key only for the localhost demo. At the hidden prompts, choose a password just for this demo. `XSHELL_DEMO_ORIGIN` sets the
demo issuer and HTTPS address. To try HTTP Message Signatures with freshly generated signing material, run through the key generation step
and then copy `$demoSigningPublicKeyPem` to the demo ECDSA credential's `publicKeyPem` and `$env:XSHELL_DEMO_SIGNATURE_HMAC_KEY` to the HMAC
credential's `secretKey` in your local configuration before starting the server.

```powershell
dotnet dev-certs https --trust
$env:XSHELL_DEMO_ORIGIN = 'https://localhost:7443'
$env:ASPNETCORE_URLS = $env:XSHELL_DEMO_ORIGIN
$demoApiKey = 'xshell-security-demo-key'
dotnet build src/DProjects.XShell -c Release
$env:TEST_USER_PASSWORD_HASH = dotnet run --project src/DProjects.XShell -c Release --no-build --no-launch-profile -- hash-password
if ($LASTEXITCODE -ne 0) { throw 'Password provisioning failed.' }
$env:XSHELL_DEMO_SIGNATURE_HMAC_KEY = [Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
$demoSigningKey = [Security.Cryptography.ECDsa]::Create([Security.Cryptography.ECCurve+NamedCurves]::nistP256)
try {
    $demoSigningPublicKeyPem = $demoSigningKey.ExportSubjectPublicKeyInfoPem()
    $demoSigningPrivateKey = [Convert]::ToBase64String($demoSigningKey.ExportPkcs8PrivateKey())
} finally {
    $demoSigningKey.Dispose()
}

$demoServer = Start-Job -WorkingDirectory (Get-Location).Path -ScriptBlock {
    dotnet run --project src/DProjects.XShell -c Release --no-launch-profile -- server --config config/server.demo.jsonc
}
Receive-Job $demoServer -Keep
```

Once the server is listening, request the caller’s Identity. The Cookbook is publicly accessible at
`https://localhost:7443/`.

```powershell
$headers = @{ 'X-API-Key' = $demoApiKey }
Invoke-RestMethod "$env:XSHELL_DEMO_ORIGIN/api/auth/me" -Headers $headers | ConvertTo-Json -Depth 4
curl.exe --user test-user "$env:XSHELL_DEMO_ORIGIN/api/auth/basic/me"
```

The API key and Basic requests to `/me` return the same `test-user` subject, issuer, `name` and `role` claims, and null expiration. Curl prompts for
the demo password. For the signature variant, use a Vault `httpSignature` Connection scoped to `/api/auth/signature/me` on the same origin.
The three demo policies also protect their own OpenAPI documents. Request `/api/auth/me/openapi.json`,
`/api/auth/basic/me/openapi.json`, or `/api/auth/signature/me/openapi.json` with the corresponding credentials.
Provision `demo-p256` with algorithm `ecdsa-p256-sha256` and `$demoSigningPrivateKey`, or `demo-hmac` with algorithm `hmac-sha256` and
`XSHELL_DEMO_SIGNATURE_HMAC_KEY`. Authenticated Fetch returns the same identity with either signing key. Keep the signing material private.
The protected URLs return `401` to anonymous requests. Use `Stop-Job $demoServer` when you finish.

## Private configuration

Declare request schemes, policies, an Identity Store, and [Login Providers](#login-providers) as needed in the private
[server JSONC file](../10-architecture/40-hosting.md#server-command). Configure CORS in the optional top-level `cors` section. The repository’s
`config/schemas/server.schema.json` describes the file. The host rejects top-level `authentication` and `authorization`
and validates resolved settings and security references before listening. The CLI expands `${env:NAME}` inside string values.
When using `AddXShell` with C# objects, construct the values from the embedding host’s private configuration.

| Credential material | Server property | Representation |
| --- | --- | --- |
| HTTP Signature ECDSA public key | `publicKeyPem` | Complete P-256 SubjectPublicKeyInfo PEM |
| HTTP Signature HMAC shared key | `secretKey` | Canonical standard Base64 of 32 to 3,072 key bytes |
| JWT public key | `publicKeyPem` | Complete PEM |
| JWT private key | `privateKeyPem` | Complete PEM |
| API key verifier | `hash` | SHA-256 digest as 64 lowercase hexadecimal characters |
| Password verifier | `hash` | ASP.NET Core Identity V3 password hash |

```jsonc
{
    "auth": {
        "authentication": {
            "defaultScheme": "api",
            "schemes": {
                "api": {
                    "handler": "DProjects.XShell.Services.Auth.Authentication.ApiKeyAuthentication",
                    "options": {
                        "headerName": "X-API-Key",
                        "credentials": {
                            "backup-agent": {
                                "hash": "${env:BACKUP_API_KEY_HASH}",
                                "claims": [{ "type": "name", "value": "Backup agent" }, { "type": "role", "value": "backup" }]
                            }
                        }
                    }
                },
                "signature": {
                    "handler": "DProjects.XShell.Services.Auth.Authentication.HttpSignatureAuthentication",
                    "options": {
                        "origin": "https://backup.example",
                        "credentials": {
                            "backup-p256": {
                                "algorithm": "ecdsa-p256-sha256",
                                "publicKeyPem": "${env:BACKUP_P256_PUBLIC_KEY_PEM}",
                                "claims": [{ "type": "role", "value": "backup" }]
                            }
                        }
                    }
                },
                "partner": {
                    "handler": "DProjects.XShell.Services.Auth.Authentication.JwtBearerAuthentication",
                    "options": { "authority": "https://identity.example", "audience": "xshell-backup" }
                }
            }
        },
        "authorization": {
            "policies": {
                "backup": { "schemes": ["api", "signature", "partner"], "roles": ["backup"] }
            }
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

Scheme names are independent of their `handler` class references. Each named scheme has its own options and credentials. Scheme references are
case sensitive. Use `handler` and `options` for every declared scheme. The host rejects the former `implementation` property.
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
the built-in handlers, `name` supplies the display name and `role` supplies role membership. Include `sub` as a stable subject claim
when the application needs one. Configure the external issuer to emit the claim types required by the policy.

### Custom scheme registration

An authentication `handler` identifies a startup registrar. Use a fully qualified class name for a registrar in XShell's assembly and an
assembly-qualified name for a registrar in another assembly that the host's .NET loader can resolve. The class must be public and concrete,
implement `DProjects.XShell.Services.Auth.Authentication.IAuthenticationRegistrar`, and have a public parameterless constructor.

Implement `void Register(AuthenticationBuilder builder, string scheme, RegistrarOptions options)` using `DProjects.XShell.Configuration.RegistrarOptions`.
Use `options.Bind<T>()` with a typed options model to apply the server's strict binding rules and `${env:NAME}` expansion. Binding diagnostics can
include the invalid option's property path. Validate any additional constraints and register the native ASP.NET Core handler and its dependencies
under the configured scheme name. Deploy trusted registrar assemblies and keep their options in private server configuration.

## Login Providers

Login Providers let server code invoke an interactive authentication workflow as a sequence of request and response exchanges. HTTP authentication
schemes independently validate credentials on incoming requests and establish the principal used by authorization policies. Each Login Provider
declares its own dependencies. The generic provider infrastructure runs independently of the Identity Store and password validator.

The optional `auth.login` section can declare `providers`, `tokenIssuer`, or both. `auth.login.providers` replaces `auth.loginProviders`.
The server rejects the former property. The `providers` object maps case-sensitive instance IDs to declarations. IDs contain 1 to 128 ASCII letters, digits, dots,
underscores, or hyphens. Each declaration requires a nonblank `label` and `description`, a `handler` class reference, and an `options` object.
Several IDs can select the same registrar with independent options.

### Username and password

`PasswordLoginProviderRegistrar` registers the built-in username/password provider as a scoped service. It accepts an empty `options` object.
Configure an Identity Store with a password credential source. XShell validates the store, source, and shared password validator at startup.
This example uses the JSON Identity Store and a verifier generated by `xshell hash-password`. It also opts into HTTP delivery under `/api/login`.

```jsonc
{
    "auth": {
        "identityStore": {
            "handler": "DProjects.XShell.Services.Auth.IdentityStore.JsonIdentityStoreRegistrar",
            "options": {
                "issuer": "https://identity.example",
                "identities": {
                    "test-user": {
                        "enabled": true,
                        "claims": [{ "type": "role", "value": "member" }],
                        "credentials": { "password": { "hash": "${env:TEST_USER_PASSWORD_HASH}" } }
                    }
                }
            }
        },
        "login": {
            "providers": {
                "local": {
                    "label": "Username and password",
                    "description": "Sign in using your local account",
                    "handler": "DProjects.XShell.Services.Auth.Login.PasswordLoginProviderRegistrar",
                    "options": {}
                }
            }
        }
    },
    "endpoints": [
        {
            "path": "/api/login",
            "handler": "DProjects.XShell.Endpoints.LoginEndpoint",
            "openApi": true,
            "options": { "maxRequestBodyBytes": 65536 }
        }
    ]
}
```

Server code resolves `LoginProviders` from its DI scope and calls `Get("local")`. Use the same `RequestAsync` method to obtain the challenge
and submit credentials. A submission can be processed in a fresh scope without first requesting a challenge. The provider issues no transaction
reference and rejects submissions that supply one.

The provider requires exactly two JSON string properties, `username` and `password`, and checks their contents on the server. It submits the
exact values to the same `IPasswordValidator` and host-wide verification budget used by HTTP Basic. The username is the case-sensitive
Identity Store subject. A username allows 1 to 256 UTF-16 code units and excludes colons, surrounding whitespace, and control characters.
A password allows 1 to 512 UTF-16 code units and excludes control characters. The form schema describes the fields and their length limits.

On success, the server-side result carries the authoritative store issuer, subject, and ordered identity claims, including repeated values.
The principal uses the configured Login Provider ID as its authentication type and the standard `name` and `role` claim conventions. All failed
submissions receive the same `Sign-in failed.` message, including invalid credentials, unavailable identity data, and verification saturation.

Interactive login is available without a configured HTTP authentication scheme. HTTP Basic separately authenticates incoming requests from their
headers. Add the [Login HTTP endpoint](#login-http-endpoint) when callers need to discover or invoke providers over HTTPS.

### Register a Login Provider

Implement `ILoginProvider` and a public, concrete `ILoginProviderRegistrar` with a public parameterless constructor. Both interfaces are in
`DProjects.XShell.Services.Auth.Login`. The `handler` selects the registrar. Use a fully qualified class name for a class in XShell's assembly
or an assembly-qualified name for another assembly that the host's .NET loader can resolve.

In `Register(IServiceCollection services, string id, RegistrarOptions options)`, bind and validate an independent options object with
`options.Bind<T>()` and register exactly one keyed `ILoginProvider` using the exact `id`. Choose the provider's native DI lifetime. A keyed
factory can capture the bound options and resolve the provider's dependencies from DI. `UseXShell` checks the final registrations for each
configured key and resolves the provider in a startup validation scope. Put required dependencies in the constructor or factory so startup can
check them.

### Discover and invoke providers

Resolve the scoped `LoginProviders` service from a DI scope. Its `Providers` collection contains the configured `Id`, `Label`, and `Description`
and is empty when there are no declarations. Reading it does not activate providers. `Get(id)` returns the provider in the same scope or `null`
for an unknown ID.

### Interactive authentication protocol

Server code calls `RequestAsync(LoginRequest, CancellationToken)` on the selected provider for every exchange. An empty `LoginRequest` starts
a workflow. Pass the caller's cancellation token through each exchange. The provider controls the requested fields, number of interactions,
and final outcome.

| Request property | Meaning |
| --- | --- |
| `Transaction` | Optional opaque reference from the provider. Pass it back unchanged when responding to a challenge that includes one. |
| `Data` | Optional JSON object with provider-specific input. The provider interprets and validates its contents. |

| Response property | Meaning |
| --- | --- |
| `Status` | `Challenge`, `Success`, or `Failure`. |
| `Transaction` | Optional opaque continuation reference, available only with `Challenge`. |
| `Message` | Optional user-facing information. |
| `Challenge` | Required with `Challenge`. Describes the requested client interaction. |
| `Data` | Optional JSON object with provider-specific information. |
| `Result` | Required with `Success`. Contains the authoritative server-side `LoginResult`. |

`Challenge` requests another interaction and carries no result. A provider can return another challenge after a recoverable validation failure.
`Success` ends the workflow with a result. `Failure` ends it without a result. Both terminal statuses prohibit challenges and continuation
references. Constructors reject inconsistent responses and clone JSON payloads so callers can dispose their source `JsonDocument`.

### Challenges and form schemas

`LoginChallenge.Type` is a nonblank string. The built-in `form` type requires a JSON Schema object in `Schema` with a root `"type": "object"`.
The contract checks this structure and preserves keywords and annotations such as `properties`, `required`, `writeOnly`, and
`additionalProperties`. The provider validates submitted values and decides whether they satisfy the workflow. Optional challenge `Data` can
carry any JSON value. Other challenge types may omit `Schema` or supply a JSON Schema object or boolean.

Additional challenge types can use the same provider interface. A future client interprets recognized challenge types, gathers the requested
input, and executes only actions it implements. Provider-supplied executable code has no role in the protocol. Client presentation conventions,
including password input rendering, will be defined with client integration.

### Transactions and authentication results

A stateless provider can omit `Transaction`. A stateful provider owns its transaction references and state. Bound transaction lifetimes,
correlate each submission with the originating workflow, verify ownership within the selected provider, and keep progress authoritative on the
server. Handle concurrent submissions and cancellation so a transaction advances consistently, and prevent reuse after completion. Scoped and
transient provider instances can differ between exchanges, so put cross-request state wherever the provider can reliably retrieve it.

`LoginResult.Principal` must have at least one authenticated `ClaimsIdentity`. The result preserves the native `ClaimsPrincipal` and its claims
as supplied by the provider. Resolve the authoritative identity and claims from trusted server-side sources after verifying the submitted input.
`LoginResponse` excludes `Result` from JSON serialization. The Login Endpoint explicitly constructs its public HTTP response and keeps the
internal principal server-side. Token issuance, refresh, and HTTP request authentication have separate responsibilities.

### Example exchanges

These sequences show protocol values as JSON. In both examples, server code receives an authenticated principal when the final response succeeds.
The HTTP projection exposes the status and optional public fields, including tokens after successful issuance. Client presentation remains
a future integration.

For the built-in password provider, an empty request `{}` or an empty input object `{"data":{}}` receives this challenge:

```json
{
    "status": "challenge",
    "challenge": {
        "type": "form",
        "schema": {
            "type": "object",
            "properties": {
                "username": { "type": "string", "title": "Username", "minLength": 1, "maxLength": 256 },
                "password": { "type": "string", "title": "Password", "writeOnly": true, "minLength": 1, "maxLength": 512 }
            },
            "required": ["username", "password"],
            "additionalProperties": false
        }
    }
}
```

The next request is `{"data":{"username":"test-user","password":"<user input>"}}`. The provider verifies the credentials and returns
`Success` with its server-side result, whose principal is available as `Result.Principal`. A failed submission returns the following outcome:

```json
{ "status": "failure", "message": "Sign-in failed." }
```

In a multi-stage workflow, an empty request `{}` receives a form and an opaque reference:

```json
{
    "status": "challenge",
    "transaction": "opaque-example",
    "challenge": {
        "type": "form",
        "schema": { "type": "object", "properties": { "alias": { "type": "string" } }, "required": ["alias"] }
    }
}
```

The next request is `{"transaction":"opaque-example","data":{"alias":"example"}}`. If the workflow proceeds, the provider can ask
for a different input using the same transaction:

```json
{
    "status": "challenge",
    "transaction": "opaque-example",
    "challenge": {
        "type": "form",
        "schema": { "type": "object", "properties": { "response": { "type": "string" } }, "required": ["response"] }
    }
}
```

After `{"transaction":"opaque-example","data":{"response":"<user input>"}}`, the provider can return another challenge or end the
workflow. On success, it returns `Success` with the authenticated principal and closes the transaction.

## Login HTTP endpoint

Declare `DProjects.XShell.Endpoints.LoginEndpoint` under `endpoints` to expose all configured Login Providers at a literal mount. With no Login
Providers the catalog is empty. Each mount has independent options and admission limits. The endpoint resolves providers from the request scope
and leaves interaction types, credential interpretation, and transaction state to the selected provider.

| Method and relative path | Public contract |
| --- | --- |
| `GET /providers` | Ordered array of `{ "id", "label", "description" }` metadata. Discovery does not activate providers. |
| `POST /providers/{id}` | A generic interaction with the exact, case-sensitive provider ID. Submit a UTF-8 JSON object containing optional string `transaction` and optional object `data`. Send `{}` to begin. |
| `POST /refresh` | Renew credentials with a UTF-8 JSON object containing one opaque `refreshToken` string. |
| `GET /openapi.json` | OpenAPI 3.0 document, available when `openApi: true`. Paths are relative to the endpoint mount. |

Discovery, exchanges and renewal allow anonymous access over HTTPS. The endpoint uses the effective request scheme after trusted-proxy processing and
rejects HTTP requests without redirecting them. A configured endpoint `authorization` policy protects the OpenAPI document. When exposure is
enabled without a policy, the document can be public. Separately configured middleware and host security still apply to their normal scopes.
See [declarative endpoint hosting](../10-architecture/40-hosting.md#declarative-endpoints).

The public exchange response contains `status` and may include `transaction`, `message`, `challenge`, object-valued `data`, or `tokens`. A challenge has
a string `type`, optional JSON Schema object or boolean `schema`, and optional `data` of any JSON type. Absent properties are omitted. Send a
continuation reference back unchanged. The OpenAPI document describes this envelope, and each dynamic schema describes the interaction requested
by the selected provider.

| HTTP status | Meaning |
| --- | --- |
| `200` | A valid `challenge`, `success`, or `failure` outcome. Rejected credentials are a protocol `failure`. |
| `400` | Malformed JSON, duplicate properties, or an invalid request envelope. |
| `403` | HTTPS is required. |
| `404` | Unknown provider ID. |
| `413` | The request body exceeds the allowed size. |
| `415` | The request requires a JSON media type and UTF-8 encoding. |
| `429` | The mount's admission limit has been reached. |
| `500` | An unexpected internal failure. |

`options.maxRequestBodyBytes` defaults to 65,536 bytes and accepts 1 through 1,048,576 bytes. The limit covers declared and streamed bodies.
JSON nesting is capped at 32 levels. `application/json` and media types with the `+json` suffix are supported, with UTF-8 as the default encoding.
Malformed and oversized requests are rejected before invoking a provider or issuer. Each mount shares a limit of eight concurrent operations
between exchanges and renewal, with a burst of 32 POST requests and 16 admissions replenished each second. A slot covers the full operation,
including issuance or renewal. Excess requests are rejected immediately. These limits apply per mount and host process, alongside the
independent password verification budget. Configure upstream controls for deployment-wide abuse protection.

All three operations send `Cache-Control: no-store`, including errors. Embedding hosts and reverse proxies must exclude login and refresh
request and response bodies from logs. Send credentials in the documented envelopes over HTTPS and keep them out of URLs. Unexpected failures
return an empty error response. The endpoint does not serialize the server-side result or create a cookie or HTTP session.

At the `/api/login` mount in the [example configuration](#username-and-password), discovery returns:

```http
GET /api/login/providers HTTP/1.1
Host: auth.example

HTTP/1.1 200 OK
Content-Type: application/json
Cache-Control: no-store

[{"id":"local","label":"Username and password","description":"Sign in using your local account"}]
```

An initial `POST /api/login/providers/local` with `{}` returns the [password form challenge](#example-exchanges). Submitting valid credentials
to the same route returns the following when no Token Issuer is configured.

```http
POST /api/login/providers/local HTTP/1.1
Host: auth.example
Content-Type: application/json

{"data":{"username":"test-user","password":"<user input>"}}

HTTP/1.1 200 OK
Content-Type: application/json
Cache-Control: no-store

{"status":"success"}
```

When a Token Issuer is configured, only a successful provider result triggers `ITokenIssuer.IssueAsync` in the current request scope. The response
adds `tokens` beside `status`. Access-only issuance omits `refresh`. A failed issuer activation or issuance returns an empty HTTP 500 response.

```json
{
    "status": "success",
    "tokens": {
        "access": { "value": "...", "expiresAt": "2026-12-14T20:30:00Z" },
        "refresh": { "value": "...", "expiresAt": "2026-12-21T20:15:00Z" }
    }
}
```

### HTTP refresh

Send `{"refreshToken":"..."}` in a POST to `/refresh` relative to the mount. The envelope requires exactly one nonblank string, with no
additional or duplicate properties. The opaque value passes unchanged to `ITokenIssuer.RefreshAsync`. No provider ID, password or access
token is needed. A Token Issuer can renew credentials even when discovery lists no providers.

```json
{
    "tokens": {
        "access": { "value": "...", "expiresAt": "2026-12-14T20:45:00Z" },
        "refresh": { "value": "...", "expiresAt": "2026-12-21T20:15:00Z" }
    }
}
```

Both operations return the same token format. Each credential has an opaque `value` and a UTC ISO 8601 `expiresAt`. Renewal returns the issuer's
complete current set. The built-in stateless issuer returns the original refresh credential and caps the new access expiration at its absolute
deadline. Clients should use the returned set, since a different issuer can return a replacement or omit `refresh`.
[Stateless refresh credentials](#stateless-refresh-credentials)

| HTTP status | Meaning |
| --- | --- |
| `200` | The credentials were renewed. |
| `400` | Malformed JSON or an invalid request envelope. |
| `401` | The issuer rejected the credential or does not support renewal. The response carries no authentication challenge or rejection details. |
| `403` | HTTPS is required. |
| `404` | No Token Issuer is configured. |
| `413` | The declared or streamed body exceeds the allowed size. |
| `415` | The request requires a JSON media type and UTF-8 encoding. |
| `429` | The shared admission limit has been reached. |
| `500` | An unexpected internal failure. |

### Complete local HTTP configuration

Provision two independent ES256 key pairs with [`generate-key-pair`](90-commands.md#server-cli-key-generation) and a password verifier with
[`hash-password`](#username-and-password). Set the environment values referenced below from those outputs. Only the access public key is
needed at a separate verifying host. This example hosts both sides and protects the `MeEndpoint` with the named JWT Bearer scheme.

```jsonc
{
    "auth": {
        "identityStore": {
            "handler": "DProjects.XShell.Services.Auth.IdentityStore.JsonIdentityStoreRegistrar",
            "options": {
                "issuer": "https://auth.example",
                "identities": {
                    "test-user": {
                        "enabled": true,
                        "claims": [{ "type": "role", "value": "member" }],
                        "credentials": { "password": { "hash": "${env:TEST_USER_PASSWORD_HASH}" } }
                    }
                }
            }
        },
        "login": {
            "providers": {
                "local": {
                    "label": "Username and password",
                    "description": "Sign in using your local account",
                    "handler": "DProjects.XShell.Services.Auth.Login.PasswordLoginProviderRegistrar",
                    "options": {}
                }
            },
            "tokenIssuer": {
                "handler": "DProjects.XShell.Services.Auth.Tokens.JwtTokenIssuerRegistrar",
                "options": {
                    "issuer": "https://auth.example",
                    "audience": "xshell-api",
                    "signing": {
                        "algorithm": "ES256",
                        "keyId": "access-2026",
                        "privateKeyPem": "${env:XSHELL_ACCESS_PRIVATE_KEY}"
                    },
                    "refresh": {
                        "audience": "xshell-refresh",
                        "signing": {
                            "algorithm": "ES256",
                            "keyId": "refresh-2026",
                            "privateKeyPem": "${env:XSHELL_REFRESH_PRIVATE_KEY}"
                        }
                    }
                }
            }
        },
        "authentication": {
            "schemes": {
                "local-jwt": {
                    "handler": "DProjects.XShell.Services.Auth.Authentication.JwtBearerAuthentication",
                    "options": {
                        "issuer": "https://auth.example",
                        "audience": "xshell-api",
                        "verification": {
                            "algorithm": "ES256",
                            "keyId": "access-2026",
                            "publicKeyPem": "${env:XSHELL_ACCESS_PUBLIC_KEY}"
                        }
                    }
                }
            }
        },
        "authorization": {
            "policies": {
                "member": { "schemes": ["local-jwt"], "roles": ["member"] }
            }
        }
    },
    "endpoints": [
        { "path": "/api/login", "handler": "DProjects.XShell.Endpoints.LoginEndpoint", "openApi": true, "options": { "maxRequestBodyBytes": 65536 } },
        { "path": "/api/me", "handler": "DProjects.XShell.Endpoints.MeEndpoint", "authorization": "member" }
    ]
}
```

After login, send the access credential as `Authorization: Bearer <access value>` to `GET /api/me`. Send only the refresh credential
in the JSON body to `POST /api/login/refresh`. Client login services and Vault integration remain future work.

### Run the authentication lifecycle example

The repository includes `config/server.auth.jsonc` for direct use on localhost. It has a JSON Identity Store for `test-user`,
`LoginEndpoint` at `/api/login`, `MeEndpoint` at `/api/me`, and the existing status file under `/protected`.
The member account can access `/protected/status.json` and receives HTTP 403 at `/api/admin/me`. The Me endpoint reports the principal from the
JWT Bearer authentication ticket, including its access expiration, and projects only `name` and repeated `scope` claims.
The server authentication workflow runs this example over real HTTPS with ephemeral signing keys and a certificate trusted by its test client.

Run these commands from the repository root in PowerShell 7. Enter and confirm a demo password at the hidden prompts.

```powershell
dotnet dev-certs https --trust
dotnet build src/DProjects.XShell -c Release
if ($LASTEXITCODE -ne 0) { throw 'XShell build failed.' }
$assembly = './src/DProjects.XShell/bin/Release/net10.0/DProjects.XShell.dll'
$env:XSHELL_AUTH_PASSWORD_HASH = dotnet $assembly hash-password
if ($LASTEXITCODE -ne 0) { throw 'Password provisioning failed.' }

$accessJson = dotnet $assembly generate-key-pair --algorithm ES256 --format json
if ($LASTEXITCODE -ne 0) { throw 'Access key provisioning failed.' }
$refreshJson = dotnet $assembly generate-key-pair --algorithm ES256 --format json
if ($LASTEXITCODE -ne 0) { throw 'Refresh key provisioning failed.' }

$accessKey = $accessJson | ConvertFrom-Json
$refreshKey = $refreshJson | ConvertFrom-Json
$env:XSHELL_AUTH_ACCESS_PRIVATE_KEY = $accessKey.privateKeyPem
$env:XSHELL_AUTH_ACCESS_PUBLIC_KEY = $accessKey.publicKeyPem
$env:XSHELL_AUTH_REFRESH_PRIVATE_KEY = $refreshKey.privateKeyPem
Remove-Variable accessJson, refreshJson, accessKey, refreshKey
$env:ASPNETCORE_URLS = 'https://localhost:7443'
dotnet $assembly server --config config/server.auth.jsonc
```

In another PowerShell terminal, use the same test password. The login and renewal responses are assigned to variables to keep token values
out of routine terminal output.

```powershell
$origin = 'https://localhost:7443'
Invoke-RestMethod "$origin/api/login/providers"
Invoke-RestMethod "$origin/api/login/providers/local" -Method Post -ContentType 'application/json' -Body '{}'
$password = Read-Host 'Demo password' -MaskInput
try {
    $login = Invoke-RestMethod "$origin/api/login/providers/local" -Method Post -ContentType 'application/json' -Body (
        @{ data = @{ username = 'test-user'; password = $password } } | ConvertTo-Json
    )
} finally {
    Remove-Variable password
}
$headers = @{ Authorization = "Bearer $($login.tokens.access.value)" }
Invoke-RestMethod "$origin/api/me" -Headers $headers
Invoke-RestMethod "$origin/protected/status.json" -Headers $headers
(Invoke-WebRequest "$origin/api/admin/me" -Headers $headers -SkipHttpErrorCheck).StatusCode

$renewal = Invoke-RestMethod "$origin/api/login/refresh" -Method Post -ContentType 'application/json' -Body (
    @{ refreshToken = $login.tokens.refresh.value } | ConvertTo-Json
)
$renewal.tokens.refresh.expiresAt -eq $login.tokens.refresh.expiresAt
$headers = @{ Authorization = "Bearer $($renewal.tokens.access.value)" }
Invoke-RestMethod "$origin/api/me" -Headers $headers
Invoke-RestMethod "$origin/protected/status.json" -Headers $headers
```

For inline configuration, use the complete unencrypted PEM strings from `generate-key-pair` in the same `privateKeyPem` and `publicKeyPem` fields.
Keep private configuration out of source control. Environment variables and managed strings are readable by processes or diagnostics
with sufficient access. Removing a variable releases the reference and gives no guarantee of memory erasure.
[Signing and verification key provisioning](#provision-signing-and-verification-keys)

## Token Issuer

The optional `auth.login.tokenIssuer` declaration selects one Token Issuer per server. It can be configured independently of Login Providers,
HTTP authentication schemes, authorization policies, and the Identity Store. An issuer implementation can declare its own trusted dependencies.
Select the [built-in JWT issuer](#built-in-jwt-token-issuer) for local access tokens, or supply an application-specific registrar.

```jsonc
{
    "auth": {
        "login": {
            "tokenIssuer": {
                "handler": "Example.TokenIssuerRegistrar, Example",
                "options": {}
            }
        }
    }
}
```

In this example, `Example.TokenIssuerRegistrar` stands for an installed application type. Implement the public
`DProjects.XShell.Services.Auth.Tokens.ITokenIssuerRegistrar` with a public parameterless constructor. In
`Register(IServiceCollection services, RegistrarOptions options)`, use `options.Bind<T>()` to bind private settings, validate issuer-specific
constraints, and register exactly one unkeyed `ITokenIssuer`. The registrar chooses the native DI lifetime. Put required dependencies in the
issuer constructor or factory. `UseXShell` checks the final registration, including host additions, and resolves it in the startup validation
scope before listening. Binding diagnostics use `auth.login.tokenIssuer.options` to protect private option names and values.

Resolve `ITokenIssuer` from the caller's DI scope or inject it into a service with a compatible lifetime. Pass an authoritative `LoginResult`
from a successful server-side authentication exchange, or pass an opaque refresh credential to request renewal.

```csharp
ValueTask<TokenResult> IssueAsync(LoginResult result, CancellationToken cancellationToken = default);
ValueTask<TokenResult?> RefreshAsync(string refreshToken, CancellationToken cancellationToken = default);
```

Both operations support caller cancellation. Successful issuance and renewal return a complete immutable `TokenResult` with required
`Access` and optional `Refresh`. Each `Token` holds an unchanged nonblank `Value` and an explicit `DateTimeOffset ExpiresAt`.
Construction rejects access expiration beyond the absolute refresh expiration. The issuer enforces policies that depend on the clock, identity
or credential. Invalid, expired, or ineligible refresh credentials return `null`. Unexpected operational failures propagate to the caller.

For example, after a trusted successful exchange, call
`await scope.ServiceProvider.GetRequiredService<ITokenIssuer>().IssueAsync(result, cancellationToken)`.
The [Login HTTP endpoint](#login-http-endpoint) uses the same service contract from the request scope.

### Built-in JWT Token Issuer

`JwtTokenIssuerRegistrar` signs access tokens with ES256 using an unencrypted P-256 private key in PKCS#8 or SEC1 PEM format.
Set `issuer` to the exact issuer identifier of the configured Identity Store and `audience` to the intended API identifier. Both are required.
`accessTokenLifetime` defaults to `00:15:00` and accepts whole seconds in `hh:mm:ss` from `00:00:01` to `01:00:00`. The required
`signing.keyId` becomes the JWT header's `kid`. Use 1 to 128 ASCII letters, digits, dots, underscores or hyphens.

```jsonc
{
    "auth": {
        "identityStore": {
            "handler": "DProjects.XShell.Services.Auth.IdentityStore.JsonIdentityStoreRegistrar",
            "options": { "issuer": "https://auth.example", "identities": {} }
        },
        "login": {
            "tokenIssuer": {
                "handler": "DProjects.XShell.Services.Auth.Tokens.JwtTokenIssuerRegistrar",
                "options": {
                    "issuer": "https://auth.example",
                    "audience": "xshell-api",
                    "accessTokenLifetime": "00:15:00",
                    "signing": {
                        "algorithm": "ES256",
                        "keyId": "access-2026",
                        "privateKeyPem": "${env:XSHELL_ACCESS_PRIVATE_KEY}"
                    }
                }
            }
        }
    }
}
```

Configure local identities and an authentication workflow, such as the [password Login Provider](#username-and-password), for callers that need
to obtain a trusted `LoginResult`. The issuer accepts exactly one authenticated identity with one matching local `iss` claim and one authoritative
`sub` claim. The claim issuer metadata must also identify the local store. The issuer reloads that exact subject and requires an enabled record.
An external Login Provider's principal cannot be exchanged directly based on its external subject. A future external integration needs an
explicit trusted mapping to a local account or an issuer with a different trust policy.

The JWT carries `typ: at+jwt` in its header and `iss`, `sub`, `aud`, `iat`, `nbf`, `exp` and a unique `jti` in its payload. The expiration
matches `Token.ExpiresAt` at UTC whole-second precision. The issuer projects current Identity Store claims, preserving `name`, repeated `role`
values and repeated authorization claims. Claims from the login principal supply only the authoritative identity metadata. The projection
omits reserved JWT metadata, assurance and client binding fields such as `acr`, `amr`, `auth_time`, `client_id` and `cnf`, and reserved
credential fields such as `password`, `passwordVerifier`, `apiKeys`, `credentials`, `privateKeyPem` and `transaction`. Credential records and
authentication input are outside the projection. JWT payloads are readable by credential holders because these tokens are signed and unencrypted.
Keep secrets and private profile details out of the store's projected claims.

Supply the private key only to the issuing process, for example through a deployment secret exposed as the environment variable above.
Distribute only its matching public key to the [verifiers](#explicit-local-trust). Startup validates the store issuer and key. The host owns and
disposes one imported signing key, and serializes access to it across issuer scopes. Administrators provision keys and coordinate deployment
of replacement keys and key IDs.

With the access-only configuration above, `IssueAsync` returns an access-only `TokenResult` and `RefreshAsync` returns `null`.
The HTTP endpoint delivers the access token after successful login and responds to renewal with HTTP 401.
OAuth 2.0 and OpenID Connect authorization-server functions are outside this issuer's scope.

### Provision signing and verification keys

Generate the access signing key pair and its ID with the [`generate-key-pair` CLI command](90-commands.md#server-cli-key-generation).

```bash
xshell generate-key-pair --algorithm ES256 --format json
```

Copy the generated `algorithm`, `keyId`, and `privateKeyPem` into `auth.login.tokenIssuer.options.signing` on the issuing host. On the verifying
host, copy the same `algorithm` and `keyId` and the matching `publicKeyPem` into the JWT Bearer scheme's `options.verification`.
These are fragments for the existing issuer and [explicit local trust](#explicit-local-trust) configuration examples.

```jsonc
"signing": {
    "algorithm": "ES256",
    "keyId": "<generated keyId>",
    "privateKeyPem": "<generated privateKeyPem>"
}
```

```jsonc
"verification": {
    "algorithm": "ES256",
    "keyId": "<same generated keyId>",
    "publicKeyPem": "<matching generated publicKeyPem>"
}
```

For inline configuration, copy the JSON string values with their escaped `\n` newlines. For environment-variable substitution, set the PEM
fields to references such as `"${env:XSHELL_ACCESS_PRIVATE_KEY}"` and `"${env:XSHELL_ACCESS_PUBLIC_KEY}"`, as in the full examples.
Set each environment variable to the decoded PEM with actual line breaks. Capture the generated JSON from stdout and copy the relevant values
into private server configuration or the corresponding environment variables. Protect the unencrypted private key wherever it is stored.

### Stateless refresh credentials

Add the optional `refresh` object to the built-in issuer's `options` to enable stateless renewal. Here is a complete issuer declaration with
refresh enabled. Configure an Identity Store with the same issuer as in the access-only example above.

```jsonc
{
    "auth": {
        "login": {
            "tokenIssuer": {
                "handler": "DProjects.XShell.Services.Auth.Tokens.JwtTokenIssuerRegistrar",
                "options": {
                    "issuer": "https://auth.example",
                    "audience": "xshell-api",
                    "accessTokenLifetime": "00:15:00",
                    "signing": {
                        "algorithm": "ES256",
                        "keyId": "access-2026",
                        "privateKeyPem": "${env:XSHELL_ACCESS_PRIVATE_KEY}"
                    },
                    "refresh": {
                        "audience": "xshell-refresh",
                        "lifetime": "7.00:00:00",
                        "signing": {
                            "algorithm": "ES256",
                            "keyId": "refresh-2026",
                            "privateKeyPem": "${env:XSHELL_REFRESH_PRIVATE_KEY}"
                        }
                    }
                }
            }
        }
    }
}
```

`refresh.lifetime` defaults to seven days. It uses .NET's constant TimeSpan format restricted to whole seconds, `[d.]hh:mm:ss`.
Use an unpadded day count when specifying days. The duration must be at least the access lifetime and at most `30.00:00:00`.
Startup requires different audiences, key IDs, and P-256 key pairs for access and refresh. Re-encoding the same key as PKCS#8 or SEC1
does not create a different key pair. Both private keys accept inline unencrypted PEM or an environment-variable reference in private
server configuration. Install only the access public key on an independent JWT Bearer verifier.

Run `xshell generate-key-pair --algorithm ES256 --format json` again for a second independent pair.
Use its `algorithm`, `keyId`, and `privateKeyPem` in `options.refresh.signing`.

When enabled, `IssueAsync` returns both credentials. The XShell-specific refresh JWT has type `xshell-refresh+jwt`, a dedicated signing
key and audience, and only `iss`, `sub`, `aud`, `iat`, `nbf`, `exp` and `jti` in its payload. Access JWTs use `at+jwt` and carry current
permitted authorization claims. Each purpose has its own validator.

Call `await issuer.RefreshAsync(refresh.Value, cancellationToken)` to renew programmatically. The issuer verifies the refresh JWT and then
reads the exact subject from the trusted Identity Store. It returns `null` for invalid, expired or oversized credentials, or when the
identity is missing, disabled or outside the current issuer trust. The input limit is 4,096 bytes for the ASCII compact JWT. Cancellation
and operational failures propagate to the caller. Renewal uses the current permitted claims and confers no additional authentication
assurance. It needs neither a password nor an access token.

Successful renewal returns the original refresh credential and its exact original expiration. The new access expiration is the earlier of
the current issuance time plus the access lifetime and that fixed deadline. Both timestamps use UTC whole seconds. The refresh profile
uses zero clock skew and rejects renewal at the deadline, including when a lookup reaches the deadline before issuance.

A stolen refresh credential stays reusable until its absolute expiration while the account remains eligible and the signing key remains
trusted. Reissuing an access token leaves the refresh credential valid. The built-in profile uses stateless refresh without rotation,
replay detection, individual session revocation or server-side logout. Password changes alone do not invalidate existing refresh
credentials. Previously issued access tokens continue to follow their own expiration and request validation policies. The shared
`ITokenIssuer` contract stays independent of token encoding and session persistence.

## API keys

`ApiKeyAuthentication` accepts a single opaque value in the configured custom header, which defaults to `X-API-Key`. The key must use printable
ASCII without outer spaces or commas. Provision a unique secret with [`generate-api-key`](90-commands.md#server-cli-api-key-generation).
Use the default 32 random bytes for ordinary provisioning. The server stores its SHA-256 digest in `hash` as exactly 64 lowercase hexadecimal
characters. Both inline credentials and
Identity Store credentials use this format. A `${env:NAME}` reference must resolve to a digest in the same format. Keep the secret and its
verifier in private provisioning channels. Password credentials use the separate password hashing format described under [HTTP Basic](#http-basic).

```csharp
using System.Security.Cryptography;
using System.Text;

string hash = Convert.ToHexStringLower(
    SHA256.HashData(Encoding.UTF8.GetBytes(secret))
);
```

```bash
xshell generate-api-key
```

Copy the JSON `hash` to the Identity Store enrollment or inline credential. Transfer `secret` to the client through your secret manager or
save it in a Vault Connection. With the default header, the client sends the original secret as the entire field value over HTTPS.

```http
X-API-Key: <generated-secret>
```

For rotation, add a credential ID with a new verifier and the intended claims, restart the host, update the client credential, then remove the
old verifier and restart again. Removal plus restart also revokes a credential.

### Identity Store

Use the optional `auth.identityStore` to keep local identities, account status and claims together when several API keys belong to the same
account. An API key scheme uses the Identity Store when its `options` omit `credentials`. With `options: {}`, the scheme also uses the default
`X-API-Key` header. For independently managed keys, supply a nonempty inline `credentials` object as in the
[private configuration example](#private-configuration). An inline scheme uses only its own credentials, even when the server has an Identity Store.
The host selects the source at startup. It rejects null, empty, or malformed `credentials` and the obsolete `credentialSource` property.
If a scheme needs the Identity Store, both the store and its API key source must resolve before the server starts listening.

```jsonc
{
    "auth": {
        "identityStore": {
            "handler": "DProjects.XShell.Services.Auth.IdentityStore.JsonIdentityStoreRegistrar",
            "options": {
                "issuer": "https://identity.example",
                "identities": {
                    "test-user": {
                        "enabled": true,
                        "claims": [{ "type": "name", "value": "Test User" }, { "type": "role", "value": "admin" }],
                        "credentials": {
                            "apiKeys": [{ "id": "test-key", "scheme": "api-key", "hash": "${env:TEST_API_KEY_HASH}" }]
                        }
                    }
                }
            }
        },
        "authentication": {
            "schemes": {
                "api-key": {
                    "handler": "DProjects.XShell.Services.Auth.Authentication.ApiKeyAuthentication",
                    "options": { "headerName": "X-API-Key" }
                }
            }
        },
        "authorization": {
            "policies": { "admin-only": { "schemes": ["api-key"], "roles": ["admin"] } }
        }
    }
}
```

The store’s configured issuer and each `identities` key form the stable principal identifier. Each identity requires an explicit `enabled` value.
Claims are optional and preserve order and repeated types. The handler supplies `iss` and `sub` from the issuer and identity key. Claim types
`iss`, `sub`, and ASP.NET Core `NameIdentifier` are reserved, including case variants. Identity records contain subject, status and claims.

Each API key enrollment names the exact case-sensitive API key scheme that uses the store. A scheme can have up to 1,024 enrollments. Credential IDs
are unique within each scheme and verifier values are unique across the JSON store. The handler verifies the key over HTTPS, then resolves the
current identity and rejects the request if the identity is missing, disabled, or unavailable. Roles and claims go through native authorization.
To rotate a key in the JSON store, add a new enrollment to the same identity, restart, switch the client, remove the old enrollment, and restart again.
Changes to JSON-backed accounts also take effect on restart. The server keeps store configuration and verifiers private.

### Custom Identity Store registration

An Identity Store `handler` identifies a public concrete `DProjects.XShell.Services.Auth.IdentityStore.IIdentityStoreRegistrar` with a public
parameterless constructor. Use an assembly-qualified name for a registrar outside XShell. Implement
`void Register(IServiceCollection services, RegistrarOptions options)` using the same options type as an authentication registrar.
The Identity Store registrar runs before scheme registration and can bind typed options with `options.Bind<T>()`. Binding diagnostics use
`auth.identityStore.options` as the location to protect private identity subjects in nested JSON keys.
Register `IIdentityStore` with the native `IServiceCollection`. To support API keys, register a
keyed `ICredentialSource<ApiKeyCredential>` with `ApiKeyAuthentication.IdentityStoreCredentialSource` as the key. Sources return only credentials
for the requested scheme, and each `ApiKeyCredential` associates its verifier with an identity subject. The store and source can be scoped to the
request and perform asynchronous lookups. XShell validates the required registrations and issuer before listening.

## HTTP Basic

Declare an `HttpBasicAuthentication` scheme to enable HTTP Basic using the Identity Store. Each identity can have one
`credentials.password` object alongside its API key enrollments. Use the case-sensitive identity subject as the username. A password-enabled
subject can have up to 256 UTF-16 code units and cannot contain a colon. Passwords can have 1 to 512 UTF-16 code units, including colons.
Subjects and passwords exclude control characters. Store and send the same UTF-8 characters in Unicode NFC.

```jsonc
{
    "auth": {
        "identityStore": {
            "handler": "DProjects.XShell.Services.Auth.IdentityStore.JsonIdentityStoreRegistrar",
            "options": {
                "issuer": "https://identity.example",
                "identities": {
                    "test-user": {
                        "enabled": true,
                        "claims": [{ "type": "role", "value": "admin" }],
                        "credentials": { "password": { "hash": "${env:TEST_USER_PASSWORD_HASH}" } }
                    }
                }
            }
        },
        "authentication": {
            "schemes": {
                "http-basic": {
                    "handler": "DProjects.XShell.Services.Auth.Authentication.HttpBasicAuthentication",
                    "options": { "realm": "XShell" }
                }
            }
        },
        "authorization": {
            "policies": { "basic-admin": { "schemes": ["http-basic"], "roles": ["admin"] } }
        }
    }
}
```

Run `xshell hash-password` from an interactive terminal to generate a compatible salted verifier. Enter and confirm the password at the hidden
prompts. The command writes the verifier to stdout. Capture it directly into a private setting as in the localhost demo. The supported format is
canonical Base64 for ASP.NET Core Identity V3 with PBKDF2-HMAC-SHA512, 100,000 iterations, a 16-byte salt, and a 32-byte subkey. Updating a JSON
verifier requires a configuration change and restart. [ASP.NET Core PasswordHasher implementation](https://github.com/dotnet/aspnetcore/blob/v10.0.0/src/Identity/Extensions.Core/src/PasswordHasher.cs)

Each Basic scheme has its own `realm` and policy references. `realm` defaults to `XShell` and accepts 1 to 128 printable ASCII characters without
outer spaces. The HTTPS challenge advertises `charset="UTF-8"`. Missing or rejected credentials receive `401`, and authenticated callers that
fail policy receive `403`. On HTTP the handler returns `401` without a Basic challenge. Basic sends the password on every authenticated request.
[HTTP Basic specification](https://www.rfc-editor.org/rfc/rfc7617)

Password validation shares one per-host budget across Basic schemes and password Login Providers. It admits up to four concurrent attempts,
with a burst of 16 attempts and eight tokens replenished per second. It has no waiting queue or state keyed by accounts, IP addresses, or forwarding
headers. Known and unknown subjects with well-formed credentials both incur the same hash work when admitted. Lookup timing can still vary with the
backing store. In HTTP Basic, saturation returns the same `401` as invalid credentials and can temporarily affect other callers. Limits are local
to each host process and deployment-wide limits require upstream enforcement.

Custom registrars can register a scoped `DProjects.XShell.Services.Auth.Passwords.IPasswordCredentialSource` alongside `IIdentityStore`.
The shared `IPasswordValidator` retrieves the current identity and checks its status. The HTTP handler establishes the principal and native
authorization evaluates it. Server code can also invoke the [password Login Provider](#username-and-password) through the interactive protocol.

## HTTP Message Signatures

`HttpSignatureAuthentication` registers a handler that verifies the [Vault RFC 9421 profile](100-vault.md#http-message-signature) with the `xshell` label and
`xshell-v1` tag. Each enrollment binds an exact case-sensitive `keyId` and one algorithm to its verification key. A scheme uses its inline
`credentials` when provided and uses the Identity Store when omitted. Inline credentials can carry their own claims. Store enrollments take
claims from the current identity and reject a missing, disabled, or unavailable identity.

| Algorithm | Server enrollment | Vault Connection `key` |
| --- | --- | --- |
| `ecdsa-p256-sha256` | `publicKeyPem` with one complete P-256 `PUBLIC KEY` PEM block | Standard Base64 of the matching PKCS#8 DER private key |
| `hmac-sha256` | `secretKey` with canonical standard Base64 of a 32- to 3,072-byte shared key | The same Base64-encoded shared key |

Use the one server property required by the selected algorithm. For ECDSA, copy the complete JSON `publicKeyPem` from
[`generate-key-pair`](90-commands.md#server-cli-key-generation) directly into the server credential. The public key can be shared openly.
Keep the matching private key with the signing client. For HMAC, run
[`xshell generate-secret-key`](90-commands.md#server-cli-secret-key-generation) and copy the JSON `secretKey` directly into the server
credential and the signing client's key configuration. The command defaults to 32 random bytes, which meets XShell's minimum of 32 decoded
bytes for HMAC-SHA256. Lengths of 16 to 31 bytes are available for other cryptographic uses. Keep the shared key confidential on both sides.
HMAC signs and verifies with the decoded key bytes directly. API key enrollment uses a separate SHA-256 verifier.

```jsonc
{
    "keyId": "demo-hmac",
    "scheme": "http-signature",
    "algorithm": "hmac-sha256",
    "secretKey": "<generated-base64-key>"
}
```

Prefer ECDSA when the verifier only needs a public key. To rotate either type, enroll a new key ID, restart, change the Connection, then remove
the retired key ID and restart. The server rejects the Vault client’s ML-DSA algorithms. Native .NET 10 ML-DSA support depends on the platform’s
cryptographic library and is unavailable on some supported host platforms. [Platform support](https://learn.microsoft.com/dotnet/standard/security/cross-platform-cryptography)

To enroll keys in the Identity Store, put `httpSignatures` under an identity’s `credentials`. Each key specifies the exact named signature
scheme that uses the store. Key IDs are unique per scheme and equivalent verification keys are rejected across the JSON store. The
secured demo enrolls both algorithms on `admin-user` alongside its API key and password. Its signature scheme configures `origin` and omits
inline `credentials`. Custom registrars can register a keyed `ICredentialSource<HttpSignatureCredential>` with
`HttpSignatureAuthentication.IdentityStoreCredentialSource` and return subject-bound credentials for the requested scheme.

Set `origin` to the canonical public HTTPS origin, including any nondefault port. The signature covers the method, full public target URI
including the encoded path and query, and SHA-256 `Content-Digest` including for empty bodies. The verifier also requires coverage for
`Content-Type`, `Content-Encoding`, and `Content-Range` when present. Put any additional operation-sensitive headers in `requiredHeaders` as
lowercase names and send them in the signed request. The host verifies the exact body bytes and rewinds the stream. `maxBodyBytes` defaults to
8 MiB and accepts values from zero to 8,388,608 bytes. Application and transport limits can be lower.

The verifier permits a maximum signature lifetime of 60 seconds and a creation timestamp up to five seconds ahead of server time. Nonces are
consumed after signature and content verification, before any store identity lookup. A retry after a store failure needs a fresh signature.
Keep host clocks synchronized. The bounded replay cache is local to one process and expires
entries with their signatures. A full cache rejects new signatures. A restart loses active nonce history. Deploy this profile on a single
verifier process when replay protection is required across all requests. A multi-instance deployment needs a shared atomic nonce store.

## JWT Bearer

`JwtBearerAuthentication` registers ASP.NET Core’s native Bearer handler for HTTPS requests. Each named scheme chooses either discovery or
explicit trust. Authorization policies refer to the scheme by name.

### External authority discovery

Set `authority` to the issuer’s HTTPS discovery base URL and `audience` to the intended API audience. For example, use the options
`{ "authority": "https://identity.example", "audience": "xshell-api" }`. The handler validates issuer, signature, audience and lifetime
with discovered metadata and signing keys. It accepts RSA PKCS#1, RSA-PSS and ECDSA SHA-2 JWT algorithms and uses one minute of clock skew.

### Explicit local trust

Set `issuer`, `audience` and `verification` and omit `authority`. Install the matching P-256 SubjectPublicKeyInfo public key in PEM format,
with the same key ID as the issuer. The scheme validates the exact issuer, audience and key ID, ES256 signature, access token type `at+jwt`,
subject and lifetime with zero clock skew. The token is invalid at its exact expiration instant. Synchronize issuer and verifier clocks
across hosts. This mode operates without metadata discovery and can run on a host with only public material.
Map existing authorization requirements to the named scheme. Claims retain their JWT names, including `name` and `role`.
[RFC 8725, JWT Best Current Practices](https://www.rfc-editor.org/rfc/rfc8725.html#section-3)

```jsonc
{
    "auth": {
        "authentication": {
            "schemes": {
                "local-jwt": {
                    "handler": "DProjects.XShell.Services.Auth.Authentication.JwtBearerAuthentication",
                    "options": {
                        "issuer": "https://auth.example",
                        "audience": "xshell-api",
                        "verification": {
                            "algorithm": "ES256",
                            "keyId": "access-2026",
                            "publicKeyPem": "${env:XSHELL_ACCESS_PUBLIC_KEY}"
                        }
                    }
                }
            }
        },
        "authorization": {
            "policies": {
                "authenticated": { "schemes": ["local-jwt"], "requireAuthenticatedUser": true }
            }
        }
    }
}
```

## Protecting HTTP resources

Set a middleware declaration’s `authorization` to a named policy to protect the entire URL mount. The host checks protected URL prefixes before
dispatching functional middleware.
An earlier catch-all or the SPA fallback cannot serve a protected URL anonymously. Matching protected mounts are cumulative. A route within
two protected mounts must satisfy both policies. Each protected middleware receives its policy’s principal. ASP.NET Core issues a challenge
(typically HTTP 401) for missing or invalid credentials and a forbid response (typically HTTP 403) when a principal lacks permission.

Set an endpoint declaration’s `authorization` to protect the operations registered by that service, including its OpenAPI document, through native
ASP.NET Core route-group authorization. Independent services must declare their own authorization requirements, even at nested URLs. Endpoints
mapped by the embedding host can use `RequireAuthorization("policy-name")`. XShell uses `Cache-Control: private, no-store` on protected middleware
mounts and configured route groups.

For a [hosted filesystem](../10-architecture/40-hosting.md#hosted-filesystems), set the policy on the `FilesystemEndpoint` declaration. It applies
to all six filesystem operations and the reserved OpenAPI URL when enabled. The demo filesystem omits a policy by setting `authorization` to `null`.
Migrated configurations should remove the former filesystem options `allowAnonymous` and `authorizationPolicy`.

Resources outside protected mounts preserve their declared access rules, including an embedding application’s native fallback policy and
any access checks a handler already performs. Place XShell before terminal middleware that serves the same URL space. XShell checks for
overlapping built-in physical resource directories, Temp storage, and local `file:` filesystem roots under different policies. Protect aliases
for custom handlers or remote filesystem providers in their own configuration. Keep the private server configuration and protected data
outside public directory trees, public module packages, generated application scripts, handler configuration contributions, and external caches.

## Describe the authenticated Identity

`MeEndpoint` serves the current authenticated Identity as JSON over HTTPS. API key, HTTP Basic, HTTP Message Signature, JWT Bearer, and authentication
schemes registered by an embedding ASP.NET Core application can all establish the principal. The endpoint reads the Identity from
`HttpContext.User`. The declared policy controls access to the route group and issues the configured challenges and forbids.

Set `authorization` to a named policy with `requireAuthenticatedUser: true`. Use a single authentication scheme in that policy so the endpoint
receives one authenticated Identity. This example uses the `api` scheme from the [private configuration example](#private-configuration).

```jsonc
{
    "auth": {
        "authorization": {
            "policies": { "me": { "schemes": ["api"], "requireAuthenticatedUser": true } }
        }
    },
    "endpoints": [
        {
            "path": "/api/auth/me",
            "handler": "DProjects.XShell.Endpoints.MeEndpoint",
            "openApi": true,
            "authorization": "me",
            "options": { "claims": ["name", "role"] }
        }
    ]
}
```

GET matches the configured mount and its trailing-slash form through ASP.NET Core routing. Unmatched methods at that URL return `405` with
`Allow: GET` after the service policy succeeds. The configured policy also protects the OpenAPI document when enabled.
A GET without an authenticated Identity returns `401` even when the policy is omitted. More than one authenticated Identity or conflicting issuer
or subject values returns `403` without Identity data. Unauthenticated identities contribute no claims.

Me previously applied its policy across the entire URL mount. Unregistered descendants now follow the host's normal routing and authorization rules.
When upgrading, declare a policy on each independently registered descendant resource that relied on the former prefix protection.
Apply the appropriate cache controls to any host-mapped descendant that previously inherited `Cache-Control: private, no-store` from that prefix.

```json
{
    "issuer": "https://localhost:7443",
    "subject": "test-user",
    "expiresAt": null,
    "claims": [
        { "type": "name", "value": "Test User" },
        { "type": "role", "value": "admin" }
    ]
}
```

| Field | Source |
| --- | --- |
| `issuer` | The authenticated `iss` claim or the issuer attached to the authenticated subject claim. The .NET `LOCAL AUTHORITY` placeholder is ignored. Returns `null` when unavailable. |
| `subject` | The authenticated `sub` or ASP.NET Core `NameIdentifier` claim. Returns `null` when unavailable. |
| `expiresAt` | The authentication ticket’s `ExpiresUtc` for the current principal, as a UTC timestamp. JWT Bearer supplies the validated token expiration. API keys, HTTP Basic and HTTP Message Signature credentials return `null`. The signature request’s validity window and arbitrary `exp` claims have no effect on this field. |
| `claims` | Only types listed in `options.claims`, compared case-sensitively. The array preserves the Identity’s claim order and repeated types. Omit `claims` or set `[]` for an empty array. |

Inline credential definitions can supply explicit `iss` and `sub` claims in private configuration. Identical metadata values may repeat. The
Identity Store handlers derive these values from the store issuer and identity key. Claim selection applies only to the `claims` array.
Use the allowlist for claims you intend to disclose to the caller and keep
credentials, tokens and verifiers out of claim values. The response exposes only the documented fields and carries `Cache-Control: private, no-store`.

## HTTPS, reverse proxies, and CORS

Serve the credential-bearing host over HTTPS. The built-in authentication handlers reject credentials on requests that the host sees as HTTP.
If a single reverse proxy terminates TLS, set `server.trustedProxies` to its exact peer IP addresses. The XShell pipeline applies native
forwarded headers for one trusted hop and requires both `X-Forwarded-For` and `X-Forwarded-Proto`. Configure the proxy to replace incoming
forwarding headers and restrict backend access. It must preserve the public Host, raw encoded path, query, and signed header and body values.
For signature-protected routes, disable intermediary path rewrites and body transformations. An embedding host can configure trusted native
forwarding upstream of XShell instead. Automatic unrestricted forwarded headers are incompatible with XShell security configuration.

For browser clients at another origin, list exact `cors.origins`, the allowed `methods` and all relevant request `headers`. Include
`Authorization` for Basic or Bearer, the configured API key header, or `Signature`, `Signature-Input`, `Content-Digest` and any other covered request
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
