# OpenID Connect

`x-accounts-login-oidc` adds an OpenID Connect Account Provider to [Preferences → Accounts](../30-subsystems/105-accounts.md). The external
authority hosts sign-in in a popup. The Accounts SharedWorker verifies the signed ID token and owns Account publication and resource writes.

## Installation and registration

Publish `x-accounts-login-oidc` in an XShell repository. Add it as an application module dependency, or install it in the active Profile. The
module depends on `x` and `x-accounts`. Contribute one Accounts Provider registration for each configured public client. The registration's
`page` opens the sign-in dialog from **Add Account** and **Manage Account**.

For example, include this configuration in the application root module's index. Replace the example authority and client ID with the
values from your client registration.

```jsonc
{
    "type": "module",
    "id": "your-app",
    "version": "1.0.0",
    "label": "Your application",
    "copyright": "",
    "icon": "",
    "dependencies": {"x-accounts-login-oidc": "module:x-accounts-login-oidc:0.9.0"},
    "xshell": {
        "services": {
            "accounts": {
                "options": {
                    "providers": {
                        "corporate": {
                            "label": "Corporate sign-in",
                            "icon": "x-profile",
                            "implementation": "esm:x-accounts-login-oidc:/providers/account-oidc.js",
                            "page": "page:x-accounts-login-oidc:/pages/account-oidc.js",
                            "options": {
                                "authority": "https://identity.example.com/issuer",
                                "clientId": "xshell-public",
                                "scope": "openid profile email"
                            }
                        }
                    }
                }
            }
        }
    }
}
```

Additional provider IDs can use the same implementation with different issuers, clients, scopes, and API resources. Keep an existing
registration ID bound to its original account namespace. The ID owns local records created through that registration.

| Option | Requirement |
| --- | --- |
| `authority` | Required. Exact issuer URL as advertised by discovery, including any trailing slash. No URL credentials, query, or fragment. |
| `clientId` | Required. The registered public client ID, without whitespace. |
| `scope` | Defaults to `openid profile`. Supply space-separated scopes including `openid`. `offline_access` is excluded. |
| `redirectUri` | Optional. Absolute same-origin callback URL inside this application mount, without query or fragment. See below. |
| `provisioningUrl` | Optional. Exact resource provisioning endpoint. Requires `provisioningResource`. |
| `provisioningResource` | Optional. Absolute HTTP(S) OAuth resource identifier accepted by the issuer for this API. Requires `provisioningUrl`. |

Use HTTPS for the application, authority, protocol endpoints, and provisioning. Explicit XShell Development hosting also allows HTTP on
`localhost` and `127.0.0.1` for local tests. Options are public configuration. Register a browser-based public client with token endpoint
authentication method `none`.

## Authority and callback setup

When upgrading from `x-login-oidc`, replace the application dependency and register the Provider under Accounts as shown above. Register the new
callback URL with the authority before switching. Deployments with a stable explicit `redirectUri` can reuse that URL and update the files it serves.
Enroll Accounts through Preferences after upgrading from the retired browser authentication services.

- Enable Authorization Code Flow, PKCE with `S256`, and `response_mode=fragment` for the public client. The callback fragment keeps the
  authorization code out of the callback HTTP request. The authority must issue a signed ID token carrying the request nonce and publish
  public verification keys in its discovery document's JWKS endpoint.
- Register the exact redirect URI for the deployment. The packaged default is
  `https://<app-host>/<mount>/_assets/x-accounts-login-oidc/<generation>/callback/return.htm`. Use the actual host, mount, and selected module asset
  generation. Omit the mount segment for an application at the origin root. A Development directory uses `0.9.0.dev`. An immutable package uses
  the version and complete generation digest listed in the repository index. Register the new URI before switching virtual paths. The `.htm` callback
  is published as a browser document. XShell package compilation reserves `.html` for component and Page definitions.
- A deployment with stable callback hosting can set `redirectUri` to an HTTPS URL inside its mount. Serve the packaged `callback/return.htm`,
  its sibling `return.js`, and the local OIDC bundle at the same relative `../vendor/oidc-client-ts/oidc-client-ts.js` URL.
- Allow the application's origin through CORS on discovery, token, JWKS and optional provisioning endpoints. The host's CSP
  `connect-src` must allow those exact origins in addition to `'self'`. Apply the corresponding policy to the Accounts SharedWorker if the host
  serves it with a CSP. Serve direct discovery and token URLs from the trusted deployment. Both libraries load as local ES modules.
- Allow the application to open a popup. The opener and callback must remain in a browsing context group that lets the callback reach its
  opener. Authority or application COOP policies that sever that relationship are incompatible with this popup workflow.

The browser opens the popup from the Sign in button. The library retrieves discovery data, creates the PKCE challenge and state, uses a
transaction nonce, and exchanges the returned code. The same-origin callback clears its fragment and uses the library to notify its opener.
The library correlates the message with the popup and transaction. Each attempt has its own popup target and in-memory state store.
The active Profile and mount stay attached to the Accounts workflow. Closing the Page cancels the attempt.

`oidc-client-ts` checks the transaction state and nonce during callback processing. The Page submits the issued ID token and its attempt nonce
through Accounts. The worker independently discovers the registered issuer, loads its JWKS, and uses `jose` to verify the signature against the
advertised supported algorithms. It checks the exact issuer, client audience, nonblank subject, issue and expiration times, and the nonce against
the submitted attempt context. Multiple audiences require an authorized party matching the client ID. The nonce comparison complements the
browser's PKCE and state checks. The workflow uses verified ID-token claims and skips UserInfo.
[OpenID Connect Core](https://openid.net/specs/openid-connect-core-1_0-errata2.html) and
[OAuth 2.0 Security Best Current Practice](https://www.rfc-editor.org/rfc/rfc9700.html) describe the protocol.

## Local Account and management

The signed `iss` and `sub` become `issuer` and `subject`. XShell generates a unique local slug with an `oidc-` prefix. The display label
uses the name or preferred username when present. Cleartext informational claims are limited to `name`, `preferred_username`, `given_name`,
`family_name`, `email` and an explicitly supplied Boolean `email_verified`. Display strings must be nonblank. Local identity uses the issuer
and subject. Email and other display claims are informational.

Select an Account to inspect its metadata and resource inventories. Choose **Manage Account**, then **Reauthenticate**, to sign in again
with `prompt=login`. The new token must carry the original issuer and subject before the worker applies a revision-checked metadata update.
If the worker loses the mutation acknowledgment, return to Preferences and check the current Account before starting another sign-in.
Sign-in tokens and the library's user object live in memory during the attempt. XShell discards them after use, including any unsolicited
refresh token. Silent renewal and background session monitoring are disabled. Same-origin application code can
access in-memory state when it already holds equivalent privileges.

Removing the Account is a local operation and can cascade to its Accounts Vault resources. Remote credential revocation and ending the
authority's browser session are separate operations at the authority or issuing API.

## Optional provisioning API

For metadata-only enrollment, omit both provisioning options. To issue resources during enrollment, configure an authority that supports
[OAuth resource indicators](https://www.rfc-editor.org/rfc/rfc8707.html) and register the permissions and resource identifier for the exact
provisioning API. XShell requests that resource in the authorization and token requests. Register any necessary API scopes alongside
`openid`. The API is responsible for authenticating the access token, checking its issuer, audience and permissions, authorizing its
subject, and returning only that account's resources. Some authorities require vendor-specific client or API settings to issue such a token.

The worker sends the bearer **access token** as `Authorization` on a GET to the configured endpoint, with a 15-second timeout, no cookies,
and redirects disabled.
Its integration contract accepts `application/json` with `version: 1` and optional arrays named `secrets` and `connections`. Each Secret
has a slug `name` and a string `value`. Each Connection has a slug `name`, explicit `realm`, `authType`, and provider-specific `authInfo`.
Optional Connection `label` and `description` are informational. Each array accepts up to 100 uniquely named entries. Use
`{"version":1}` for an account with no resources. The deployment supplies this endpoint. XShell ships the client integration.

The Accounts worker reserves a pending owner, validates and encrypts the supplied resources, and publishes the Account after every write succeeds.
Failed writes trigger pending-owner cleanup. Each returned Connection uses its configured HTTP authentication provider and realm. An expired
token issued for provisioning requires a new enrollment attempt. Reauthentication refreshes Account metadata and preserves its resources.
If a provisioned Connection credential expires, renew it
through the issuing service and the deployment's resource management workflow.

## Vendored libraries

The browser bundles use [oidc-client-ts 3.5.0](https://github.com/authts/oidc-client-ts/releases/tag/v3.5.0) (Apache-2.0),
[jwt-decode 4.0.0](https://github.com/auth0/jwt-decode/releases/tag/v4.0.0) (MIT), and
[jose 6.3.1](https://github.com/panva/jose/releases/tag/v6.3.1) (MIT). `jwt-decode` is bundled into the official OIDC ESM distribution.
The JOSE bundle exports `createRemoteJWKSet` and `jwtVerify` for the worker. The Page and worker load their respective bundles from the
selected module generation when a workflow needs them.

| File in `x-accounts-login-oidc/vendor/` | SHA-256 |
| --- | --- |
| `oidc-client-ts/oidc-client-ts.js` | `c291b5d41f5ec79bb2860c8235adeb6c9aa60a6f49e367b5ffa3bea3a840f302` |
| `oidc-client-ts/LICENSE` | `24ac7cd1e3c72b3f1c3b6d6d2d1c54ad6192facac96537fb004fcf3a995a319f` |
| `oidc-client-ts/LICENSE.jwt-decode` | `2144eb6894cb440fde6b2b3aaae3b617c8f1dc9bb19813079dcf62ec6c517042` |
| `jose/jose.js` | `d74fe64b362ded8880686d5ba244b01a5f43a655dea77185045f3dacbc0557ce` |
| `jose/LICENSE.md` | `8078b0829d6c3e9ecde2f003e1966e4cad3efc6e7a640efbab0313cc166b1af1` |

To reproduce the bundles, use an empty build directory. Fetch the exact upstream archives with `npm pack oidc-client-ts@3.5.0`,
`npm pack jwt-decode@4.0.0`, and `npm pack jose@6.3.1`. Verify their archive hashes against the registry metadata.

| Package archive | npm integrity |
| --- | --- |
| `oidc-client-ts@3.5.0` | `sha512-l2q8l9CTCTOlbX+AnK4p3M+4CEpKpyQhle6blQkdFhm0IsBqsxm15bYaSa11G7pWdsYr6epdsRZxJpCyCRbT8A==` |
| `jwt-decode@4.0.0` | `sha512-+KJGIyHgkGuIq3IEBNftfhW/LfWhXUIY6OmyVWjliu5KH1y0fw7VQ8YndE2O4qZdMSd9SqbnC8GOcZEy0Om7sA==` |
| `jose@6.3.1` | `sha512-mk93iX+xGxYGLrE4ClUZQ7ejfBIr6BO8ZZJ0/sFHlMAA1lJJRkVTN1eOOf+OWHvX6d0yEAixxyPOE7P6oZhOEg==` |

Extract each archive into `node_modules/<package-name>`, dropping the leading `package/` directory. Create `jose-entry.js` with
`export {createRemoteJWKSet, jwtVerify} from "jose";`. Run esbuild 0.27.0 from the build directory with these flags.

```sh
esbuild node_modules/oidc-client-ts/dist/esm/oidc-client-ts.js --bundle --format=esm --platform=browser --target=es2022 --minify --legal-comments=inline --outfile=oidc-client-ts.js
esbuild jose-entry.js --bundle --format=esm --platform=browser --target=es2022 --minify --legal-comments=inline --outfile=jose.js
```

Copy the bundles and the three upstream license files into the module. For an update, review the release notes, advisory databases,
upstream validation behavior, and dependencies. Update the documented digests and packaging assertions, and rerun the Chromium protocol
and package tests.
