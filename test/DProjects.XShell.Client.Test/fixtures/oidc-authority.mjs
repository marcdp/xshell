import {createHash, generateKeyPairSync, randomUUID, sign} from "node:crypto";
import {once} from "node:events";
import {createServer} from "node:http";
import {createServer as createTlsServer} from "node:https";

export async function oidcAuthority({tls} = {}) {
    // Simulate an independent, signed OIDC authority with the browser's real cross-origin transport.
    const {privateKey, publicKey} = generateKeyPairSync("rsa", {modulusLength:2048});
    const jwk = {...publicKey.export({format:"jwk"}), kid:"fixture", use:"sig", alg:"RS256"};
    const codes = new Map(), requests = [], accessTokens = new Set();
    const fixture = {mode:"valid", subject:"account-123", name:"Alex Fixture", requests,
        access:"fixture-access-confidential", refresh:"fixture-refresh-confidential", secret:"fixture-provisioned-confidential",
        connection:"fixture-connection-confidential"};
    const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
    fixture.signToken = (claims, valid = true) => {
        const input = encode({alg:"RS256", kid:jwk.kid}) + "." + encode(claims);
        const signature = valid ? sign("sha256", Buffer.from(input), privateKey) : Buffer.alloc(256);
        return input + "." + signature.toString("base64url");
    };
    const handle = async (request, response) => {
        const url = new URL(request.url, fixture.origin);
        const [, realm, ...parts] = url.pathname.split("/");
        const route = parts.join("/"), issuer = fixture.origin + "/" + realm;
        const [mode, subject, name] = [fixture.mode, fixture.subject, fixture.name];
        const headers = {"Access-Control-Allow-Origin":"*", "Access-Control-Allow-Headers":"Authorization", "Cache-Control":"no-store"};
        const json = (body, status = 200) => response.writeHead(status, {...headers, "Content-Type":"application/json"}).end(JSON.stringify(body));
        if (request.method === "OPTIONS") return response.writeHead(204, headers).end();
        requests.push({route, realm});
        if (route === ".well-known/openid-configuration") {
            const metadata = {issuer:mode === "discovery-issuer" ? issuer + "/different" : issuer,
                authorization_endpoint:issuer + "/authorize", token_endpoint:mode === "missing-endpoint" ? undefined : issuer + "/token",
                jwks_uri:mode === "insecure-jwks" ? "http://example.test/keys" : issuer + "/jwks",
                id_token_signing_alg_values_supported:[mode === "unsupported-algorithm" ? "HS256" : "RS256"]};
            if (mode === "discovery-content-type") {
                return response.writeHead(200, {...headers, "Content-Type":"text/plain"}).end(JSON.stringify(metadata));
            }
            return json(metadata);
        }
        if (route === "jwks") return json({keys:mode === "malformed-jwks" ? {} : [jwk]});
        if (route === "authorize") {
            // Validate the request at the authority and issue a one-use code bound to client, redirect, and PKCE.
            const p = url.searchParams;
            const redirect = new URL(p.get("redirect_uri"));
            const resource = p.get("resource");
            if (p.get("response_type") !== "code" || p.get("response_mode") !== "fragment" ||
                !p.get("nonce") || !p.get("state") || p.get("code_challenge_method") !== "S256" ||
                !/^[\w-]{43}$/u.test(p.get("code_challenge")) || redirect.origin !== fixture.appOrigin ||
                !/^\/mount(?:-two)?\//u.test(redirect.pathname) || !["public-one", "public-two"].includes(p.get("client_id"))) {
                return json({error:"invalid_request"}, 400);
            }
            Object.assign(requests.at(-1), {client:p.get("client_id"), prompt:p.get("prompt"), resource, callback:redirect.pathname});
            if (mode === "close") return response.writeHead(200, {"Content-Type":"text/html"}).end("<script>window.close()</script>");
            if (mode === "wait") return response.writeHead(200, {"Content-Type":"text/html"}).end("Waiting");
            const code = randomUUID();
            codes.set(code, {p, realm, resource});
            redirect.hash = new URLSearchParams({state:mode === "bad-state" ? "wrong" : p.get("state"),
                ...(mode === "denied" ? {error:"access_denied", error_description:"fixture confidential error"} : {code})}).toString();
            return response.writeHead(302, {Location:redirect.href}).end();
        }
        if (route === "token") {
            const chunks = [];
            for await (const chunk of request) chunks.push(chunk);
            const body = new URLSearchParams(Buffer.concat(chunks).toString());
            const code = body.get("code"), grant = codes.get(code);
            codes.delete(code);
            if (!grant || grant.realm !== realm || body.get("client_id") !== grant.p.get("client_id") ||
                body.get("redirect_uri") !== grant.p.get("redirect_uri") || body.get("resource") !== grant.resource || body.has("client_secret") ||
                body.get("grant_type") !== "authorization_code" || typeof body.get("code_verifier") !== "string" ||
                createHash("sha256").update(body.get("code_verifier")).digest("base64url") !== grant.p.get("code_challenge")) {
                return json({error:"invalid_grant"}, 400);
            }
            const now = Math.floor(Date.now() / 1000);
            const token = {iss:mode === "bad-issuer" ? issuer + "/different" : issuer, sub:subject,
                aud:mode === "bad-audience" ? "another-client" : body.get("client_id"), iat:now, exp:mode === "expired" ? now - 60 : now + 300,
                nonce:mode === "bad-nonce" ? "wrong" : grant.p.get("nonce"), name, email:"profile@example.test", email_verified:false,
                confidential:"fixture private claim"};
            if (mode === "invalid-azp") Object.assign(token, {aud:[token.aud, "second-client"], azp:"second-client"});
            if (mode === "missing-iat") delete token.iat;
            const access_token = fixture.access + "-" + code;
            if (grant.resource === fixture.origin + "/api") accessTokens.add(access_token);
            return json({token_type:"Bearer", access_token, refresh_token:fixture.refresh, expires_in:300,
                ...(mode !== "missing-token" && {id_token:fixture.signToken(token, mode !== "bad-signature")})});
        }
        if (route === "provision") {
            const authorization = request.headers.authorization;
            if (mode === "unauthenticated" || !authorization?.startsWith("Bearer ") || !accessTokens.delete(authorization.slice(7))) {
                return json({error:"fixture confidential error"}, 401);
            }
            if (mode === "unauthorized") return json({error:"fixture confidential error"}, 403);
            if (mode === "redirect") return response.writeHead(307, {...headers, Location:issuer + "/unexpected"}).end();
            if (mode === "invalid-provisioning") return json({version:1, secrets:[{name:"token", value:fixture.secret, identityId:"injected"}]});
            const resources = {version:1, secrets:[{name:"provisioned", value:fixture.secret}], connections:[{name:"service",
                realm:mode === "partial-failure" ? "invalid" : "https://api.example.test/service/", authType:"httpBasic",
                authInfo:{username:"fixture", password:fixture.connection}}]};
            if (mode === "duplicate-resources") resources.secrets.push(resources.secrets[0]);
            if (mode === "provisioning-wait") {
                fixture.releaseProvisioning = () => { if (!response.destroyed) json(resources); };
                return;
            }
            return json(resources);
        }
        response.writeHead(404, headers).end();
    };
    const server = tls ? createTlsServer(tls, handle) : createServer(handle);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    fixture.origin = (tls ? "https" : "http") + "://127.0.0.1:" + server.address().port;
    fixture.close = () => {
        server.close();
        server.closeAllConnections();
    };
    return fixture;
}
