import assert from "node:assert/strict";
import {createHash, X509Certificate} from "node:crypto";
import {readFileSync} from "node:fs";
import {mkdtemp, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {setTimeout as delay} from "node:timers/promises";
import {chromiumOnly, withChromiumPage} from "./chromium.mjs";

assert.ok(!chromiumOnly.skip, chromiumOnly.skip);
const origin = process.argv[2];
const credentials = JSON.parse(readFileSync(0, "utf8"));
const certificate = new X509Certificate(readFileSync(process.env.XSHELL_INTEROP_CERTIFICATE));
const pin = createHash("sha256").update(certificate.publicKey.export({type:"spki", format:"der"})).digest("base64");
const flags = ["--ignore-certificate-errors-spki-list=" + pin];
// GitHub-hosted Ubuntu requires an explicit sandbox opt-out for this fixture.
if (process.platform === "linux" && process.env.XSHELL_HTTPS_INTEROP_NO_SANDBOX === "1") flags.push("--no-sandbox");
const profile = await mkdtemp(join(tmpdir(), "xshell-https-interop-"));

async function configureAccounts({apiKey, token, hmac, ecdsa, useIdentityStore}) {
    // Load the actual Accounts client and worker on the native server's HTTPS origin.
    const assets = "/_assets/x-accounts/0.9.0.dev/", framework = "/_assets/xshell/0.9.0.dev";
    const [{default:Client}, {default:AuthFetch}] = await Promise.all([
        import(assets + "services/accounts/client.js"), import(assets + "services/auth-fetch.js")
    ]);
    const config = {xshell:{assets:{path:framework}}};
    const resolver = {resolve:resource => ({url:new URL(resource.slice("esm:".length), location.href).href})};
    const accounts = new Client({config, resolver});
    const authFetch = new AuthFetch({accounts, config, resolver});
    const account = await accounts.create({name:"operator", label:"Untrusted local label", subject:"untrusted-local-subject"});
    await accounts.vault.initialize({password:"synthetic server interoperability fixture"});
    const save = (name, realm, authType, authInfo) => accounts.manage(account.id, {edit:{collection:"connections", method:"create",
        args:[name, {realm:location.origin + realm, authType, authInfo}]}});
    await save("key", "/api-key", "httpApiKey", {headerName:"X-API-Key", apiKey});
    await save("token", "/bearer", "httpBearer", {token});
    await save("hmac", "/signed/hmac/", "httpSignature", {algorithm:"hmac-sha256", keyId:"hmac", key:hmac});
    await save("ecdsa", "/signed/ecdsa/", "httpSignature", {algorithm:"ecdsa-p256-sha256", keyId:'ECDSA "\\', key:ecdsa});
    if (useIdentityStore) await save("misplaced", "/isolated/", "httpSignature", {algorithm:"hmac-sha256", keyId:"hmac", key:hmac});
    globalThis.interopFetch = async (path, connection, init) => {
        try {
            const response = await authFetch.fetch(location.origin + path, {...init, connection:"operator:" + connection, interactive:false});
            return {status:response.status, cache:response.headers.get("cache-control"), body:await response.text()};
        } catch (error) {
            return {code:error.code};
        }
    };
}

function observeWorker() {
    // Tamper only at the outbound network boundary after the real Account Connection signs.
    const send = globalThis.fetch;
    const state = globalThis.interop = {mode:"normal", calls:0, replays:[]};
    globalThis.fetch = async outbound => {
        state.calls++;
        if (state.mode === "replay") {
            const responses = await Promise.all([send(outbound.clone()), send(outbound.clone()), send(outbound)]);
            state.replays = responses.map(response => response.status).sort();
            const valid = responses.find(response => response.status === 200) ?? responses[0];
            await Promise.all(responses.filter(response => response !== valid).map(response => response.body?.cancel()));
            return valid;
        }
        if (state.mode === "normal") return send(outbound);
        const headers = new Headers(outbound.headers);
        if (state.mode === "header") headers.set("X-Test-Content", "changed");
        if (state.mode === "malformed") headers.set("Signature", "xshell=:");
        return send(outbound.url + (state.mode === "path" ? "&added=1" : ""),
            {method:outbound.method, headers, body:state.mode === "body" ? "substituted" : await outbound.arrayBuffer()});
    };
}

try {
    await withChromiumPage(profile, async page => {
        await page.send("Page.navigate", {url:origin + "/interop"});
        for (let i = 0; i < 80 && await page.evaluate("document.title") !== "Accounts HTTPS interoperability"; i++) await delay(50);
        assert.equal(await page.evaluate("document.title"), "Accounts HTTPS interoperability");
        await page.evaluate("(" + configureAccounts + ")(" + JSON.stringify(credentials) + ")");

        // Validate the actual server principal and full signed request for both credential sources.
        const request = (path, name, init = {}) => page.evaluate("interopFetch(" + [path, name, init].map(value => JSON.stringify(value)).join(",") + ")");
        assert.equal((await request("/api-key", "key")).body, "writer|writer|other,write|");
        assert.equal((await request("/bearer", "token")).body, "token-user|writer|write|");
        const path = name => "/signed/" + name + "/caf%c3%a9?ordered=x%20y&ordered=z%2b";
        const init = {method:"POST", headers:{"X-Test-Content":"record"}, body:"signature payload λ"};
        for (const name of ["hmac", "ecdsa"]) {
            const response = await request(path(name), name, init);
            assert.equal(response.status, 200);
            assert.equal(response.body, (credentials.useIdentityStore ? "operator" : name) + "|writer|write|signature payload λ");
        }
        if (credentials.useIdentityStore) assert.equal((await request("/isolated/request", "misplaced", init)).status, 401);
        const me = await request("/signed/hmac/me", "hmac", {headers:init.headers});
        assert.equal(me.status, 200);
        assert.equal(me.cache, "private, no-store");
        assert.deepEqual(JSON.parse(me.body), {
            issuer:credentials.useIdentityStore ? credentials.issuer : null, subject:credentials.useIdentityStore ? "operator1" : null, expiresAt:null,
            claims:[{type:"name", value:credentials.useIdentityStore ? "operator" : "hmac"}, {type:"role", value:"writer"}]
        });

        // Observe the actual worker. A wrong realm fails locally and a signed replay fails at the server.
        const {targetInfos} = await page.browserCommand("Target.getTargets");
        const target = targetInfos.find(item => item.type === "shared_worker" &&
            item.url === origin + "/_assets/x-accounts/0.9.0.dev/services/accounts/worker.js");
        assert.ok(target, "Accounts SharedWorker was not started");
        const worker = await page.attach(target.targetId);
        await worker.evaluate("(" + observeWorker + ")()");
        assert.equal((await request(path("ecdsa"), "hmac", init)).code, "connection-realm-mismatch");
        assert.equal(await worker.evaluate("interop.calls"), 0);
        await worker.evaluate('interop.mode = "replay"');
        assert.equal((await request(path("hmac"), "hmac", init)).status, 200);
        assert.deepEqual(await worker.evaluate("interop.replays"), [200, 401, 401]);
        for (const mode of ["body", "path", "header", "malformed"]) {
            await worker.evaluate("interop.mode = " + JSON.stringify(mode));
            assert.equal((await request(path("hmac"), "hmac", init)).status, 401, mode);
        }
        await worker.evaluate('interop.mode = "normal"');
        assert.equal((await request(path("hmac"), "hmac", {...init, headers:{}})).status, 401);
        assert.equal((await request(path("hmac"), "hmac", {...init, body:"x".repeat(257)})).status, 401);
        assert.equal((await request(path("hmac"), "hmac", init)).status, 200);
    }, flags);
} finally {
    await rm(profile, {recursive:true, force:true, maxRetries:3});
}
