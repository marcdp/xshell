# OpenID Connect

`x-login-oidc` adds an OpenID Connect Identity Provider to [Preferences → Identities](../30-subsystems/70-identity.md). The external authority
hosts sign-in. XShell creates the local Identity and manages its Vault resources through the existing Identity Provider lifecycle.

## Installation and registration

Publish `x-login-oidc` in the same repository catalog as other XShell modules. Add it as an application module dependency, or install it in the
active Profile. Loading the module makes `esm:x-login-oidc:identity-provider` available. A deployment contributes one provider registration for
each configured public client. Installing the module by itself leaves the list of available providers unchanged.

For example, include this configuration in the application root module's index. Replace the example authority and client ID with the
values from your client registration.

```jsonc
{
    "type": "module",
    "id": "your-app",
    "version": "1.0.0",
    "dependencies": {"x-login-oidc": "module:x-login-oidc:0.9.0"},
    "xshell": {
        "services": {
            "identities": {
                "options": {
                    "providers": {
                        "corporate": {
                            "label": "Corporate sign-in",
                            "icon": "x-profile",
                            "implementation": "esm:x-login-oidc:identity-provider",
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

The module was renamed from `x-oidc` to `x-login-oidc`. Update application dependencies and provider implementation references
to the new module ID. For the default callback, replace `/_assets/x-oidc/<generation>/callback/return.htm` in the external authority's
redirect URI registration with the exact deployed `/_assets/x-login-oidc/<generation>/callback/return.htm` URL before switching.
Deployments that use a stable explicit `redirectUri` can retain that registration while updating the callback files they serve.

- Enable Authorization Code Flow, PKCE with `S256`, and `response_mode=fragment` for the public client. The callback fragment keeps the
  authorization code out of the callback HTTP request. The authority must issue a signed ID token carrying the request nonce and publish
  public verification keys in its discovery document's JWKS endpoint.
- Register the exact redirect URI for the deployment. The packaged default is
  `https://<app-host>/<mount>/_assets/x-login-oidc/<generation>/callback/return.htm`. Use the actual host, mount, and selected module asset
  generation. Omit the mount segment for an application at the origin root. A Development directory uses `0.9.0.dev`. An immutable package uses
  the version and complete generation digest listed in the repository index. Register the new URI before switching virtual paths. The `.htm` callback
  is published as a browser document. XShell package compilation reserves `.html` for component and Page definitions.
- A deployment with stable callback hosting can set `redirectUri` to an HTTPS URL inside its mount. Serve the packaged `callback/return.htm`,
  its sibling `return.js`, and the local OIDC bundle at the same relative `../vendor/oidc-client-ts/oidc-client-ts.js` URL.
- Allow the application's origin through CORS on discovery, token, JWKS and optional provisioning endpoints. The host's CSP
  `connect-src` must allow those exact origins in addition to `'self'`. Serve direct discovery and token URLs from the trusted deployment.
  Keep `script-src 'self'`; both client libraries are local ES modules.
- Allow the application to open a popup. The opener and callback must remain in a browsing context group that lets the callback reach its
  opener. Authority or application COOP policies that sever that relationship are incompatible with this popup workflow.

The browser opens the popup from the Sign in button. The library retrieves discovery data, creates the PKCE challenge and state, uses a
transaction nonce, and exchanges the returned code. The same-origin callback clears its fragment and uses the library to notify its opener.
The library correlates the message with the popup and transaction. Each attempt has its own popup target and in-memory state store.
The active Profile and mount stay attached to the original Identities workflow. Closing the Page cancels the attempt.

`oidc-client-ts` checks the transaction state and nonce during callback processing. XShell requires the discovery issuer to exactly match
the configured authority and uses `jose` to verify the ID-token signature, issuer, audience, and timestamps against the advertised signing
keys. The token must contain a subject and be freshly issued. Multiple audiences require an authorized party matching the client ID.
The workflow uses ID-token claims and skips UserInfo. [OpenID Connect Core](https://openid.net/specs/openid-connect-core-1_0-errata2.html)
and [OAuth 2.0 Security Best Current Practice](https://www.rfc-editor.org/rfc/rfc9700.html) describe the protocol.

## Local Identity and management

The signed `iss` and `sub` become `issuer` and `subject`. XShell generates a unique local slug with an `oidc-` prefix. The display label
uses the name or preferred username when present. Cleartext informational claims are limited to `name`, `preferred_username`, `given_name`,
`family_name`, `email` and an explicitly supplied Boolean `email_verified`. Email does not link accounts and claims do not grant local
permissions.

Select an Identity to view its provider and open **Identity details**, or select **Reauthenticate** to refresh the display metadata. The
new sign-in must return the original issuer and subject before XShell applies a revision-checked update. Sign-in tokens and the library's
user object live in memory during the attempt. XShell discards them after use, including any unsolicited refresh token. It performs no
silent renewal or background session monitoring. In-memory storage is visible to trusted application code with equivalent access and
provides no isolation from malicious JavaScript on the same origin.

Removing the Identity is a local operation and can cascade to its Vault resources. Remote credential revocation and ending the
authority's browser session are separate operations at the authority or issuing API.

## Optional provisioning API

For metadata-only enrollment, omit both provisioning options. To issue resources during enrollment, configure an authority that supports
[OAuth resource indicators](https://www.rfc-editor.org/rfc/rfc8707.html) and register the permissions and resource identifier for the exact
provisioning API. XShell requests that resource in the authorization and token requests. Register any necessary API scopes alongside
`openid`. The API is responsible for authenticating the access token, checking its issuer, audience and permissions, authorizing its
subject, and returning only that account's resources. Some authorities require vendor-specific client or API settings to issue such a token.

The client sends the bearer **access token** as `Authorization` on a GET to the configured endpoint, with no cookies and redirects disabled.
Its integration contract accepts `application/json` with `version: 1` and optional arrays named `secrets` and `connections`. Each Secret
has a slug `name` and a string `value`. Each Connection has a slug `name`, explicit `realm`, `authType`, and provider-specific `authInfo`.
Optional Connection `label` and `description` are informational. Each array accepts up to 100 uniquely named entries. Use
`{"version":1}` for an account with no resources. The deployment supplies this endpoint. XShell ships the client integration.

The Identities service reserves a pending owner, Vault validates and encrypts the supplied resources, and publication follows successful
writes. Failed writes trigger the existing pending-owner cleanup. A Connection uses its configured HTTP authentication provider and
realm. XShell does not automatically create a Bearer Connection from a sign-in token. An expired token issued for provisioning requires a
new enrollment attempt. Reauthentication refreshes Identity metadata only. If a provisioned Connection credential expires, renew it
through the issuing service and the deployment's resource management workflow.

## Vendored libraries

The browser bundles use [oidc-client-ts 3.5.0](https://github.com/authts/oidc-client-ts/releases/tag/v3.5.0) (Apache-2.0),
[jwt-decode 4.0.0](https://github.com/auth0/jwt-decode/releases/tag/v4.0.0) (MIT), and
[jose 6.3.1](https://github.com/panva/jose/releases/tag/v6.3.1) (MIT). `jwt-decode` is bundled into the official OIDC ESM distribution.
The JOSE bundle exports only `createRemoteJWKSet` and `jwtVerify`. XShell fetches the bundles from the installed module only when a
workflow opens. There are no CDN dependencies or runtime installations.

| File in `x-login-oidc/vendor/` | SHA-256 |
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
