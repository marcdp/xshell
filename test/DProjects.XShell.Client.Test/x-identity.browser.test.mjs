import assert from "node:assert/strict";
import {createHash, createPublicKey, verify} from "node:crypto";
import test from "node:test";
import {chromiumOnly, runInChromium} from "./helpers/chromium.mjs";

async function verifyIdentityStorage() {
    const {default: Principal} = await import("/resources/x-identity/services/principal.js");
    const {default: Preferences} = await import("/resources/xshell/services/preferences.js");
    const {default: Secrets} = await import("/resources/xshell/services/secrets.js");
    const {default: Resolver} = await import("/resources/xshell/services/resolver.js");
    const path = "/_assets/xshell/0.9.0.dev";
    const config = {
        app: {basePath: "/app-identity/test", baseUrl: location.origin + "/"},
        xshell: {assets: {path}, resolver: {esm: {[`${path}/utils/urls.js`]: {src: "/resources/xshell/utils/urls.js"}}}}
    };
    const dbName = "app%2Didentity-test-xshell-x-identity";
    const logger = {debug() {}, info() {}, warn() {}, error() {}};
    const resolver = new Resolver({config});
    const preferences = new Preferences({config, logger});
    const secrets = new Secrets({config, logger}, {});
    const services = {resolve(name) { return {config, resolver, secrets}[name]; }};
    const create = (allowInsecureLocalhost = false) => new Principal({config, preferences, services}, {allowInsecureLocalhost, providers: {
        bearer: {implementation: "/resources/x-identity/providers/identity-bearer.js"},
        publicKey: {implementation: "/resources/x-identity/providers/identity-public-key.js"}
    }});
    const principal = create();
    const realm = "https://storage.example.test/files/";
    const secondRealm = "https://storage.example.test/other/";
    const bearerRealm = "https://api.example.test/";
    const publicOptions = {realm, authenticationType: "publicKey", claims: [{type: "role", value: "reader"}]};
    const scenario = new URLSearchParams(location.search).get("scenario");

    function check(condition, message) {
        if (!condition) throw new Error(message);
    }

    async function rejects(work, pattern) {
        let failure;
        try { await work(); }
        catch (error) { failure = error; }
        check(failure && pattern.test(failure.message), `Expected ${pattern}, received ${failure?.stack}`);
    }

    async function keyStore(mode, operation) {
        // Inspect the native structured-clone values and await transaction commit.
        const database = await new Promise((resolve, reject) => {
            const request = indexedDB.open(dbName, 1);
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
        try {
            return await new Promise((resolve, reject) => {
                const transaction = database.transaction("keypairs", mode);
                const request = operation(transaction.objectStore("keypairs"));
                transaction.oncomplete = () => resolve(request.result);
                transaction.onabort = () => reject(request.error || transaction.error);
            });
        } finally {
            database.close();
        }
    }

    const keys = () => keyStore("readonly", store => store.getAll());
    const byName = value => btoa(String.fromCharCode(...new Uint8Array(value)));
    if (scenario === "wire") {
        // Enroll a public key with the local test server, then send only the Requests returned by Principal.
        const client = create(true);
        const identity = await client.addIdentity({...publicOptions, realm: location.origin + "/app/"});
        const enrolment = await fetch("/app/identity-key", {method: "POST", body: JSON.stringify(await identity.exportPublicKey("jwk"))});
        check(enrolment.ok, "Public key enrolment failed");
        document.cookie = "identity_test=ambient; Path=/";
        const request = new Request(location.origin + "/app/identity-submit/a%2Eb?b=1&a=2&b=3", {
            method: "POST", body: Uint8Array.of(0, 7, 255), credentials: "include",
            headers: {"Content-Type": "application/octet-stream", "If-Match": '"version"', "X-Operation": "write"}
        });
        const result = await fetch(await client.authenticate(request, {required: true}));
        check(result.ok, await result.text());
        const emptyQuery = await fetch(await client.authenticate(new Request(location.origin + "/app/identity-submit?"), {required: true}));
        check(emptyQuery.ok, await emptyQuery.text());
        await rejects(async () => fetch(await client.authenticate(new Request(location.origin + "/app/identity-redirect"), {required: true})),
            /failed to fetch/i);
        return;
    }

    if (scenario === "persistence") {
        const beforeReload = sessionStorage.getItem("identity-fingerprint");
        if (!beforeReload) {
            await secrets.initialize({password: "browser integration password"});
            await secrets.set("api", "stored-token");
            await principal.addIdentity({realm: bearerRealm, authenticationType: "bearer", secret: "api"});
            const identity = await principal.addIdentity(publicOptions);
            const other = await principal.addIdentity({...publicOptions, realm: secondRealm});
            check(identity.fingerprint !== other.fingerprint, "Different realms shared a key");
            check(Object.isFrozen(identity.claims[0]) && Object.isFrozen(principal.identities), "Identity metadata was mutable");
            const [privatePair, secondPair] = await keys();
            for (const {privateKey, publicKey} of [privatePair, secondPair]) {
                check(privateKey instanceof CryptoKey && !privateKey.extractable && privateKey.usages.join() === "sign", "Unsafe private key");
                check(publicKey.extractable && publicKey.usages.join() === "verify", "Incorrect public key usages");
                await rejects(() => crypto.subtle.exportKey("pkcs8", privateKey), /extract/i);
            }
            const definitions = JSON.stringify(await preferences.list("x-identity:"));
            check(!/stored-token|privateKey|publicKey":\s*\{/.test(definitions), "Preferences contained credential material");
            sessionStorage.setItem("identity-fingerprint", identity.fingerprint);
            location.reload();
            await new Promise(() => {});
        }

        // Authenticate before explicit ready() on the reloaded document and verify the actual multipart bytes and signature.
        const signal = new AbortController();
        const form = new FormData();
        form.append("value", "shelf");
        form.append("file", new Blob([Uint8Array.of(0, 7, 255)]), "test.bin");
        const target = realm + "report%2Ejson?b=1&a=2&b=3";
        const request = new Request(target, {method: "POST", body: form, signal: signal.signal, credentials: "include",
            redirect: "follow", referrerPolicy: "no-referrer", headers: {"x-operation": "write"}});
        const before = await request.clone().arrayBuffer();
        const prepared = await principal.authenticate(request, {required: true});
        const identity = principal.getIdentity(realm);
        check(identity.fingerprint === beforeReload && identity.claims[0].value === "reader", "Key or claims changed after reload");
        check(principal.identities.length === 3 && prepared.redirect === "error" && prepared.credentials === "omit", "Restoration or request policy failed");
        check(prepared.referrerPolicy === "no-referrer" && prepared.headers.get("content-type") === request.headers.get("content-type"), "Request options changed");
        const bytes = await prepared.arrayBuffer();
        check(byName(bytes) === byName(before), "Multipart bytes changed during browser Request reconstruction");
        const digest = "sha-256=:" + byName(await crypto.subtle.digest("SHA-256", before)) + ":";
        check(prepared.headers.get("content-digest") === digest, "Multipart content digest was incorrect");
        const parameters = prepared.headers.get("signature-input").slice("xshell=".length);
        const signed = atob(prepared.headers.get("signature").slice("xshell=:".length, -1));
        const input = [
            '"@method": POST', '"@target-uri": ' + target, '"content-digest": ' + digest,
            '"content-type": ' + request.headers.get("content-type"), '"x-operation": write', '"@signature-params": ' + parameters
        ].join("\n");
        const jwk = await identity.exportPublicKey("jwk");
        check(jwk.kty === "EC" && jwk.crv === "P-256" && !("d" in jwk), "Private material in JWK export");
        const pem = await identity.exportPublicKey("pem");
        check(/^-----BEGIN PUBLIC KEY-----\n[\s\S]+\n-----END PUBLIC KEY-----\n$/.test(pem), "Invalid PEM envelope");
        const spki = atob(pem.split("\n").slice(1, -2).join(""));
        const imported = await crypto.subtle.importKey("spki", Uint8Array.from(spki, c => c.charCodeAt(0)),
            {name: "ECDSA", namedCurve: "P-256"}, true, ["verify"]);
        const pemJwk = await crypto.subtle.exportKey("jwk", imported);
        check(pemJwk.x === jwk.x && pemJwk.y === jwk.y, "PEM and JWK exports represent different keys");
        check(await crypto.subtle.verify({name: "ECDSA", hash: "SHA-256"}, imported, Uint8Array.from(signed, c => c.charCodeAt(0)),
            new TextEncoder().encode(input)), "Browser signature did not verify");
        signal.abort();
        check(prepared.signal.aborted, "AbortSignal was disconnected");
        await rejects(() => identity.authenticate(new Request("https://storage.example.test/files-other")), /outside/);
        await rejects(() => identity.authenticate(new Request(realm, {mode: "no-cors"})), /no-cors/);
        await rejects(() => identity.authenticate(new Request(realm, {headers: {"Signature-Input": "external"}})), /already has/);

        // The vault controls unlocking and token ownership after reload.
        await rejects(() => principal.authenticate(new Request(bearerRealm)), /locked|unlock/i);
        await secrets.unlock({password: "browser integration password"});
        check((await principal.authenticate(new Request(bearerRealm))).headers.get("authorization") === "Bearer stored-token", "Token did not restore");
        await secrets.set("api", "new-token");
        check((await principal.authenticate(new Request(bearerRealm))).headers.get("authorization") === "Bearer new-token", "Token rotation did not apply");
        await principal.removeIdentity(bearerRealm);
        check(await secrets.get("api") === "new-token", "Shared token was deleted");
        await principal.removeIdentity(secondRealm);
        check((await keys()).length === 1, "Owned key pair was not deleted");

        // An external deletion invalidates both reload and a live Identity reference. It never rotates the key.
        await principal.addIdentity({...publicOptions, realm: secondRealm});
        await keyStore("readwrite", store => store.clear());
        await rejects(() => identity.authenticate(new Request(realm)), /missing or damaged/);
        await rejects(() => create().authenticate(new Request("https://unrelated.example.test/")), /missing or damaged/);
        check((await keys()).length === 0, "A replacement key was silently generated");
        const recovery = create();
        check(await recovery.removeIdentity(realm), "Could not remove a definition after its key was lost");
        await rejects(() => recovery.ready(), /missing or damaged/);
        check(await recovery.removeIdentity(secondRealm), "Could not remove a second damaged definition");
        check(recovery.identities.length === 0, "Recovery did not leave an empty registry");
        return;
    }

    // Abort the native key transaction and fail Preferences writes independently.
    const nativeAdd = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function (...args) {
        const request = nativeAdd.apply(this, args);
        if (this.name === "keypairs") this.transaction.abort();
        return request;
    };
    await rejects(() => principal.addIdentity(publicOptions), /transaction failed/);
    IDBObjectStore.prototype.add = nativeAdd;
    check((await keys()).length === 0 && principal.identities.length === 0, "Aborted key write exposed an Identity");
    const set = preferences.set;
    preferences.set = async () => { throw new Error("definition write failure"); };
    await rejects(() => principal.addIdentity(publicOptions), /definition write failure/);
    check((await keys()).length === 0 && principal.identities.length === 0, "Failed registration did not roll back its key");
    preferences.set = set;
    const identity = await principal.addIdentity(publicOptions);
    const remove = preferences.delete;
    preferences.delete = async () => { throw new Error("definition delete failure"); };
    await rejects(() => principal.removeIdentity(realm), /definition delete failure/);
    check((await keys()).length === 0, "Credential cleanup did not commit");
    await rejects(() => identity.authenticate(new Request(realm)), /missing or damaged/);
    await rejects(() => create().authenticate(new Request(realm)), /definition delete failure/);
    preferences.delete = remove;
    const recovered = create();
    await recovered.ready();
    check(recovered.identities.length === 0 && (await preferences.list("x-identity:")).length === 0, "Interrupted removal was not recovered");
}

test("x-identity persists native browser credentials across reload and recovers failed persistence", chromiumOnly,
    () => runInChromium(verifyIdentityStorage, ["scenario=persistence", "scenario=failures"], {realTime: true}));

test("native Fetch sends the signed bytes, original target, and no ambient credentials or redirects", chromiumOnly, async () => {
    let publicKey, verified = 0, redirected = 0, followed = 0;
    await runInChromium(verifyIdentityStorage, ["scenario=wire"], {
        realTime: true,
        async handleRequest(request, response) {
            if (!request.url.startsWith("/app/identity-")) return false;
            try {
                // Verify the actual HTTP request without importing the runtime signing implementation.
                const chunks = [];
                for await (const chunk of request) chunks.push(chunk);
                const content = Buffer.concat(chunks);
                if (request.url === "/app/identity-key") {
                    publicKey = createPublicKey({key: JSON.parse(content), format: "jwk"});
                } else if (request.url === "/app/identity-redirect") {
                    redirected++;
                    response.writeHead(307, {Location: "/app/identity-followed"}).end();
                    return true;
                } else if (request.url === "/app/identity-followed") {
                    followed++;
                } else {
                    const {method, headers} = request;
                    const target = `http://${headers.host}${request.url}`;
                    const post = method === "POST";
                    assert.equal(request.url, post ? "/app/identity-submit/a%2Eb?b=1&a=2&b=3" : "/app/identity-submit?");
                    assert.equal(headers.cookie, undefined);
                    assert.deepEqual(content, post ? Buffer.from([0, 7, 255]) : Buffer.alloc(0));
                    const digest = "sha-256=:" + createHash("sha256").update(content).digest("base64") + ":";
                    assert.equal(headers["content-digest"], digest);
                    const parameters = headers["signature-input"].slice(7);
                    const lines = ['"@method": ' + method, '"@target-uri": ' + target, '"content-digest": ' + digest];
                    if (post) lines.push('"content-type": application/octet-stream', '"if-match": "version"', '"x-operation": write');
                    lines.push('"@signature-params": ' + parameters);
                    const signature = Buffer.from(/^xshell=:([A-Za-z0-9+/=]+):$/.exec(headers.signature)[1], "base64");
                    assert.ok(verify("sha256", Buffer.from(lines.join("\n")), {key: publicKey, dsaEncoding: "ieee-p1363"}, signature));
                    verified++;
                }
                response.writeHead(204).end();
            } catch (error) {
                response.writeHead(500).end(error.message);
            }
            return true;
        }
    });
    assert.deepEqual({verified, redirected, followed}, {verified: 2, redirected: 1, followed: 0});
});
