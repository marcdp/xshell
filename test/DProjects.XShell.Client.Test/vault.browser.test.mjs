import assert from "node:assert/strict";
import {once} from "node:events";
import {createHash, X509Certificate} from "node:crypto";
import {mkdtemp, readFile, rm} from "node:fs/promises";
import {createServer} from "node:http";
import {createSecureServer} from "node:http2";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {setTimeout as delay} from "node:timers/promises";
import test from "node:test";

import {chromiumOnly, withChromiumPage} from "./helpers/chromium.mjs";
import {firefoxOnly, withFirefoxPage} from "./helpers/firefox.mjs";
import {signingCredentials, verifyDigest, verifySignature} from "./fixtures/vault-http.mjs";
import {managedFixtureHandle, managedVaultFixture, withTestIdentityProvider} from "./fixtures/identity-provider.mjs";

const resources = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/", import.meta.url);
const version = "1.0.0.dev";
const password = "  browser synthetic passphrase 🗝️  ";
const literal = JSON.stringify;

async function eventually(check, message) {
    for (let attempt = 0; attempt < 160; attempt++) {
        try {
            const result = await check();
            if (result) return result;
        } catch (error) {
            if (!/context.*(destroyed|find)|Cannot find.*context/i.test(error.message)) throw error;
        }
        await delay(25);
    }
    assert.fail(message);
}

async function setup(page, origin, {reload = false, generation = version, probeExtendedLifetime = false, ownedResources = false} = {}) {
    const previousDocument = reload ? await page.evaluate("performance.timeOrigin") : null;
    await page.send(reload ? "Page.reload" : "Page.navigate", reload ? {} : {url:origin + "/"});
    await eventually(() => page.evaluate(`document.querySelector("#activity") !== null && performance.timeOrigin !== ${previousDocument}`),
        "Vault document did not load");
    return page.evaluate(`(async () => {
        const root = ${literal(`/_assets/xshell/${generation}`)};
        const {default: Vault, accessIdentityResource} = await import(root + "/services/vault/vault.js");
        const {isResourceMutation, resourceOptionSpecs} = await import(root + "/services/vault/protocol.js");
        const {indexedDBName} = await import(root + "/utils/storage-names.js");
        const {default: Identities} = await import(${literal(`/_assets/xshell/${generation}/services/identities/identities.js`)});
        const signals = [];
        const bus = {emit(event, detail) { signals.push({event, detail, local:vault.status, sessionMinutes:vault.sessionMinutes}); }};
        let vault;
        const lifetime = {supported:false};
        if (${probeExtendedLifetime}) {
            // A browser that recognizes the option reads its Web IDL dictionary member.
            const NativeWorker = globalThis.SharedWorker;
            globalThis.SharedWorker = new Proxy(NativeWorker, {
                construct(target, [url, options]) {
                    lifetime.requested = options.extendedLifetime;
                    return new target(url, {...options, get extendedLifetime() {
                        lifetime.supported = true;
                        return lifetime.requested;
                    }});
                }
            });
            try { vault = new Vault({bus}); }
            finally { globalThis.SharedWorker = NativeWorker; }
        } else vault = new Vault({bus});
        const {service:identities, manage} = (${withTestIdentityProvider})(Identities,
            {bus, config:{app:{}}, services:{resolve:name => name === "vault" ? vault : undefined}});
        let ownerId;
        if (${ownedResources}) ownerId = (await identities.getByName("vault-test"))?.id;
        const createResourceOwner = async () => {
            ownerId = (await identities.getByName("vault-test") ?? await identities.create({name:"vault-test"})).id;
        };
        const withVault = target => (${managedVaultFixture})(target, manage, () => ownerId);
        const editor = withVault(vault);
        const forOwner = identityId => ({
            id:identityId, connections:{
                create:(name, options) => editor.connections.create(name, {...options, identityId}),
                update:(name, options, expected) => editor.connections.update(name, options, {...expected, identityId}),
                remove:(name, expected) => editor.connections.remove(name, {...expected, identityId}),
                list:() => editor.connections.list({identityId}),
                has:name => editor.connections.has(name, {identityId}),
                getInfo:name => editor.connections.getInfo(name, {identityId}),
                test:(options, init) => editor.connections.test({...options, identityId}, init)
            }
        });
        // Use an explicit fixture owner in the existing single-owner transport scenarios.
        const connections = Object.fromEntries(["create", "getInfo", "has", "list", "remove", "test", "update"].map(method => [
            method, async (...args) => {
                const [info] = await identities.list();
                return forOwner(info.id).connections[method](...args);
            }
        ]));
        const createOwner = async (name, subject = name) => forOwner((await identities.create({name, label:subject, subject})).id);
        window.fixture = {Vault, vault:editor, identities, createOwner, createResourceOwner, withVault, forOwner, connections, signals, inputs:[], lifetime};
        document.addEventListener("pointerdown", event => fixture.inputs.push(event.isTrusted));
        return vault.ready();
    })()`);
}

async function gesture(page) {
    // Use real browser input rather than dispatchEvent.
    const point = await page.evaluate(`(() => {
        const {x, y, width, height} = document.querySelector("button").getBoundingClientRect();
        return {x:x + width / 2, y:y + height / 2};
    })()`);
    await page.send("Input.dispatchMouseEvent", {type:"mousePressed", button:"left", clickCount:1, ...point});
    await page.send("Input.dispatchMouseEvent", {type:"mouseReleased", button:"left", clickCount:1, ...point});
}

async function withVaultBrowserFixture(run, {tls, serve, rpcTimeout} = {}) {
    // Serve generation-addressed development modules; the .NET bootstrap test separately checks ZIP and development mappings.
    const server = (tls ? createSecureServer(tls) : createServer()).on("request", async (request, response) => {
        if (await serve?.(request, response)) return;
        if (request.url === "/") {
            response.writeHead(200, {"Content-Type":"text/html"}).end('<!doctype html><button id="activity">Activity</button>');
            return;
        }
        const path = request.url.match(/^\/_assets\/(xshell|x)\/(?:[\w.-]+)\/((?:[\w-]+(?:\.[\w-]+)*\/)*[\w-]+\.js)$/u);
        if (!path) return response.writeHead(404).end();
        try {
            let source = await readFile(new URL(path[1] + "/" + path[2], resources));
            if (rpcTimeout && path[2] === "services/vault/protocol.js") {
                // Advance the RPC timeout in the test fixture only, without modifying network timing or worker behavior.
                source = source.toString().replace("REQUEST_TIMEOUT = 150_000", "REQUEST_TIMEOUT = " + rpcTimeout);
            }
            response.writeHead(200, {"Content-Type":"text/javascript"}).end(source);
        } catch { response.writeHead(404).end(); }
    });
    const temp = await mkdtemp(join(tmpdir(), "xshell-vault-browser-"));
    const profile = join(temp, "profile");
    try {
        server.listen(0, "127.0.0.1");
        await once(server, "listening");
        const origin = (tls ? "https" : "http") + "://127.0.0.1:" + server.address().port;
        await run({origin, profile});
    } finally {
        server.close();
        await rm(temp, {recursive:true, force:true, maxRetries:3});
    }
}

test("Chromium performs authenticated HTTPS requests, file and stream uploads, and cancellable progressive downloads", chromiumOnly, async () => {
    // Pin only this public test certificate, leaving browser security policy unchanged for other destinations.
    const cert = await readFile(new URL("./fixtures/vault-loopback-cert.pem", import.meta.url));
    const key = await readFile(new URL("./fixtures/vault-loopback-key.pem", import.meta.url));
    const publicKey = new X509Certificate(cert).publicKey.export({type:"spki", format:"der"});
    const pin = createHash("sha256").update(publicKey).digest("base64");
    const entered = Promise.withResolvers(), release = Promise.withResolvers(), firstUpload = Promise.withResolvers();
    const streamClosed = Promise.withResolvers(), uploadStarted = Promise.withResolvers(), uploadClosed = Promise.withResolvers();
    const partSize = 1024 * 1024;
    const headers = [];
    const crossOrigin = [];
    const inheritedRequests = [];
    const inheritedResponse = "native request received";
    const integrity = "sha256-" + createHash("sha256").update(inheritedResponse).digest("base64");
    const rpcTimeout = 1_500;
    const serve = async (request, response) => {
        const path = new URL(request.url, "https://127.0.0.1").pathname;
        if (!path.startsWith("/network/")) return false;
        if (path.startsWith("/network/cors")) {
            // A different loopback hostname is a distinct origin, even on the same HTTPS listener.
            crossOrigin.push([path, request.method, request.headers.origin, request.headers.authorization]);
            if (path.endsWith("deny")) response.writeHead(204).end();
            else response.writeHead(204, {"Access-Control-Allow-Origin":request.headers.origin,
                "Access-Control-Allow-Headers":"authorization"}).end();
            return true;
        }
        headers.push([path, request.headers.authorization, request.headers.cookie, request.headers.referer]);
        if (path === "/network/inherited") {
            const body = [];
            for await (const chunk of request) body.push(chunk);
            inheritedRequests.push([request.method, request.headers["x-test-inherited"], Buffer.concat(body).toString()]);
            response.writeHead(200).end(inheritedResponse);
        } else if (path === "/network/redirect") {
            response.writeHead(302, {location:"/network/must-not-call"}).end();
        } else if (path === "/network/stream") {
            response.on("close", streamClosed.resolve);
            response.writeHead(200, {"Content-Type":"application/octet-stream"});
            response.write(Buffer.alloc(partSize, 27));
        } else if (path === "/network/cancel-upload") {
            request.once("data", uploadStarted.resolve);
            response.once("close", uploadClosed.resolve);
            request.on("error", () => { /* An interrupted upload can close the HTTP/2 stream with an error. */ });
        } else if (path === "/network/large") {
            entered.resolve();
            await release.promise;
            if (response.destroyed) return true;
            response.writeHead(200, {"Content-Type":"application/octet-stream"});
            const chunk = Buffer.alloc(partSize, 31);
            for (let i = 0; i < 12; i++) {
                if (!response.write(chunk)) await once(response, "drain");
            }
            response.end();
        } else if (path === "/network/upload" || path === "/network/upload-stream" || path === "/network/form") {
            let size = 0, checksum = 0;
            const hash = createHash("sha256");
            const form = [];
            for await (const chunk of request) {
                if (path === "/network/upload-stream") firstUpload.resolve();
                if (path === "/network/form") form.push(chunk);
                size += chunk.length;
                checksum += chunk[0];
                hash.update(chunk);
            }
            response.writeHead(201, {"Content-Type":"application/json"}).end(JSON.stringify({
                size, checksum, hash:hash.digest("hex"), form:form.length ? Buffer.concat(form).toString() : ""
            }));
        } else response.writeHead(204).end();
        return true;
    };
    try {
        await withVaultBrowserFixture(async ({origin, profile}) => {
            await withChromiumPage(profile, async a => {
                assert.equal(await setup(a, origin), "uninitialized");
                await a.evaluate(`(async () => {
                    document.cookie = "ambient=should-not-be-sent; Secure";
                    const {vault} = fixture;
                    await vault.initialize({password:${literal(password)}});
            await fixture.createOwner("fixture");
                    await fixture.connections.create("cross-origin", {authType:"httpBearer", realm:"https://localhost:" + location.port + "/network/",
                        authInfo:{token:"browser-cross-origin"}});
                    return fixture.connections.create("native", {authType:"httpBearer", realm:location.origin + "/network",
                        authInfo:{token:"browser-synthetic"}});
                })()`);
                const b = await a.createPage();
                assert.equal(await setup(b, origin), "unlocked");
                assert.deepEqual(await a.evaluate(`(async () => {
                    const response = await fixture.vault.connections.fetch(new Request(location.origin + "/network/empty"));
                    return [response instanceof Response, response.status, response.body, response.type, response.url, response.redirected];
                })()`), [true, 204, null, "basic", origin + "/network/empty", false]);
                const nativeUse = await b.evaluate('fixture.connections.getInfo("native").then(info => info.lastUsedAt)');
                assert.equal(new Date(nativeUse).toISOString(), nativeUse);
                // Fix the worker clock in the original usage minute for a deterministic same-minute check.
                const targets = await a.browserCommand("Target.getTargets");
                const workerTarget = targets.targetInfos.find(item => item.type === "shared_worker" && item.url.endsWith("/services/vault/worker.js"));
                const workerClock = await a.attach(workerTarget.targetId);
                await workerClock.evaluate(`globalThis.nativeNow = Date.now; Date.now = () => Date.parse(${literal(nativeUse)}); true`);
                await a.evaluate(`fixture.vault.connections.fetch(location.origin + "/network/empty").then(response => response.status)`);
                assert.equal(await b.evaluate('fixture.connections.getInfo("native").then(info => info.lastUsedAt)'), nativeUse);
                await workerClock.evaluate("Date.now = nativeNow; delete globalThis.nativeNow; true");
                assert.match(await a.evaluate(`fixture.vault.connections.fetch(location.origin + "/network/redirect")
                    .then(() => "unexpected success", error => error.message)`), /network request failed/);
                assert.ok(headers.every(([path]) => path !== "/network/must-not-call"));
                assert.equal(await a.evaluate(`fixture.vault.connections.fetch("https://localhost:" + location.port + "/network/cors")
                    .then(response => response.type)`), "cors");
                assert.match(await a.evaluate(`fixture.vault.connections.fetch("https://localhost:" + location.port + "/network/cors-deny")
                    .then(() => "unexpected success", error => error.message)`), /network request failed/);
                assert.deepEqual(crossOrigin, [
                    ["/network/cors", "OPTIONS", origin, undefined],
                    ["/network/cors", "GET", origin, "Bearer browser-cross-origin"],
                    ["/network/cors-deny", "OPTIONS", origin, undefined]
                ]);

                // Exercise inherited metadata, integrity validation and body handoff over a real HTTPS connection.
                assert.deepEqual(await a.evaluate(`(async () => {
                    const controller = new AbortController();
                    const make = integrity => new Request(location.origin + "/network/inherited", {method:"POST",
                        headers:{"X-Test-Inherited":"inherited"}, body:"payload", mode:"same-origin", signal:controller.signal, integrity});
                    const {vault} = fixture;
                    const init = {method:undefined, headers:undefined, body:undefined, mode:undefined, signal:undefined, integrity:undefined};
                    const good = await (await vault.connections.fetch(make(${literal(integrity)}), init)).text();
                    const bad = await vault.connections.fetch(make(${literal("sha256-" + Buffer.alloc(32).toString("base64"))}), init)
                        .then(() => "response", error => error.message);
                    controller.abort();
                    const cancelled = await vault.connections.fetch(make(${literal(integrity)}), init)
                        .then(() => "response", error => error.name);
                    return [good, bad, cancelled];
                })()`), [inheritedResponse, "Connection network request failed.", "AbortError"]);
                assert.deepEqual(inheritedRequests, [["POST", "inherited", "payload"], ["POST", "inherited", "payload"]]);

                const uploaded = await a.evaluate(`(async () => {
                    const parts = Array(12).fill(new Uint8Array(${partSize}).fill(53));
                    const file = new File(parts, "synthetic.bin", {type:"application/octet-stream"});
                    const response = await fixture.vault.connections.fetch(location.origin + "/network/upload", {method:"POST", body:file});
                    return response.json();
                })()`);
                const hash = createHash("sha256");
                for (let i = 0; i < 12; i++) hash.update(Buffer.alloc(partSize, 53));
                assert.equal(uploaded.size, partSize * 12);
                assert.equal(uploaded.hash, hash.digest("hex"));

                const form = await a.evaluate(`(async () => {
                    const body = new FormData();
                    body.append("duplicate", "first");
                    body.append("duplicate", "second");
                    body.append("file", new Blob(["known bytes"]), "sample.txt");
                    return (await fixture.vault.connections.fetch(location.origin + "/network/form", {method:"POST", body})).json();
                })()`);
                assert.match(form.form, /name="duplicate"\r\n\r\nfirst[\s\S]*name="duplicate"\r\n\r\nsecond/);
                assert.match(form.form, /filename="sample.txt"[\s\S]*known bytes/);

                await a.evaluate(`(() => {
                    const body = new ReadableStream({start(controller) {
                        fixture.upload = controller;
                        controller.enqueue(new Uint8Array(64 * 1024).fill(17));
                    }});
                    fixture.uploadResult = fixture.vault.connections.fetch(location.origin + "/network/upload-stream",
                        {method:"POST", body, duplex:"half"}).then(response => response.json(), error => ({error:error.message}));
                })()`);
                await Promise.race([firstUpload.promise, delay(8_000, null, {ref:false}).then(() => {
                    throw new Error("Chromium did not upload a stream chunk before EOF");
                })]);
                await a.evaluate("fixture.upload.enqueue(new Uint8Array(1024).fill(19)); fixture.upload.close()");
                const streamed = await a.evaluate("fixture.uploadResult");
                assert.equal(streamed.size, 65 * 1024, streamed.error);

                await a.evaluate(`(() => {
                    fixture.abortUpload = new AbortController();
                    const body = new ReadableStream({start(controller) { controller.enqueue(new Uint8Array(64 * 1024)); }});
                    const source = new Request(location.origin + "/network/cancel-upload",
                        {method:"POST", body, duplex:"half", signal:fixture.abortUpload.signal});
                    fixture.cancelledUpload = fixture.vault.connections.fetch(source, {method:undefined, body:undefined, signal:undefined})
                        .then(() => "response", error => error.name);
                })()`);
                await Promise.race([uploadStarted.promise, delay(8_000, null, {ref:false}).then(() => {
                    throw new Error("The cancellable upload did not send its first chunk");
                })]);
                await a.evaluate("fixture.abortUpload.abort()");
                assert.equal(await a.evaluate("fixture.cancelledUpload"), "AbortError");
                await Promise.race([uploadClosed.promise, delay(8_000, null, {ref:false}).then(() => {
                    throw new Error("Chromium left the cancelled HTTP upload open");
                })]);

                await a.evaluate(`(() => { fixture.download = fixture.vault.connections.fetch(location.origin + "/network/large")
                    .then(async response => {
                        let size = 0, sample = 0;
                        await response.body.pipeTo(new WritableStream({write(bytes) { size += bytes.length; sample = bytes[0]; }}));
                        return [size, sample];
                    }, error => [error.message]); })()`);
                await entered.promise;
                await delay(rpcTimeout + 150);
                release.resolve();
                assert.deepEqual(await a.evaluate("fixture.download"), [partSize * 12, 31]);

                // Read before EOF, then cancel from the other tab and verify the actual network stream closes.
                assert.equal(await a.evaluate(`(async () => {
                    const response = await fixture.vault.connections.fetch(location.origin + "/network/stream");
                    fixture.reader = response.body.getReader();
                    return (await fixture.reader.read()).value[0];
                })()`), 27);
                await b.evaluate("fixture.vault.lock()");
                await streamClosed.promise;
                assert.equal(await a.evaluate(`(async () => {
                    try { while (!(await fixture.reader.read()).done) {} return "EOF"; }
                    catch (error) { return error.name; }
                })()`), "AbortError");
            }, [`--ignore-certificate-errors-spki-list=${pin}`]);
        }, {tls:{cert, key}, serve, rpcTimeout});
    } finally { release.resolve(); }
    assert.ok(headers.length >= 7);
    assert.ok(headers.every(([, authorization, cookie, referrer]) => authorization === "Bearer browser-synthetic" && !cookie && !referrer));
});

test("Chromium sends custom Authorization, signed multipart, and CORS Digest through the Vault SharedWorker", chromiumOnly, async () => {
    const cert = await readFile(new URL("./fixtures/vault-loopback-cert.pem", import.meta.url));
    const key = await readFile(new URL("./fixtures/vault-loopback-key.pem", import.meta.url));
    const spki = new X509Certificate(cert).publicKey.export({type:"spki", format:"der"});
    const pin = createHash("sha256").update(spki).digest("base64");
    const signer = signingCredentials();
    const digest = {username:"fixture", password:"browser synthetic:password"};
    const realm = "browser,fixture", nonce = "server-nonce", opaque = 'opaque"one';
    const seen = [];
    const serve = async (request, response) => {
        if (!request.url.startsWith("/provider/")) return false;
        const headers = request.headers, method = request.method, uri = request.url;
        const cors = headers.origin ? {"Access-Control-Allow-Origin":headers.origin, "Access-Control-Allow-Headers":"authorization"} : {};
        if (method === "OPTIONS") {
            response.writeHead(204, {...cors, "Access-Control-Allow-Methods":"GET, HEAD"}).end();
            return true;
        }
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        seen.push({uri, method, headers, body:Buffer.concat(chunks)});
        if (uri.startsWith("/provider/digest") && !headers.authorization) {
            response.writeHead(401, {...cors,
                ...(!uri.endsWith("/hidden") && {"Access-Control-Expose-Headers":"WWW-Authenticate"}),
                "WWW-Authenticate":`Basic realm="fallback", Digest realm=${JSON.stringify(realm)}, nonce="${nonce}", ` +
                    `algorithm=SHA-256, qop="auth", opaque=${JSON.stringify(opaque)}`
            }).end(method === "HEAD" ? undefined : "challenge body");
        } else response.writeHead(uri.endsWith("/error") ? 403 : 200, cors).end(method === "HEAD" ? undefined : "terminal response");
        return true;
    };
    await withVaultBrowserFixture(({origin, profile}) => withChromiumPage(profile, async page => {
        await setup(page, origin);
        const result = await page.evaluate(`(async () => {
            const {vault} = fixture;
            await vault.initialize({password:${literal(password)}});
            await fixture.createOwner("fixture");
            document.cookie = "ambient=never-send; Secure";
            const cross = "https://localhost:" + location.port + "/provider/digest/";
            const authorization = {authType:"httpAuthorization", realm:location.origin + "/provider/authorization",
                authInfo:{scheme:"Custom", token:"browser-synthetic"}};
            const signed = {authType:"httpSignature", realm:location.origin + "/provider/signature", authInfo:${literal(signer.data)}};
            const challenged = {authType:"httpDigest", realm:cross, authInfo:${literal(digest)}};
            const [custom, signer, digest] = await Promise.all([
                fixture.connections.create("custom", authorization), fixture.connections.create("signer", signed),
                fixture.connections.create("digest", challenged)
            ]);
            const {default: AuthenticatedFetch} = await import("/_assets/xshell/${version}/services/authenticated-fetch.js");
            const {serviceForConsumer} = await import("/_assets/xshell/${version}/services.js");
            const authenticatedFetch = new AuthenticatedFetch({vault})[serviceForConsumer]();
            const body = new ReadableStream({start(controller) {
                controller.enqueue(new TextEncoder().encode("outbound stream"));
                controller.close();
            }});
            const sent = await authenticatedFetch(authorization.realm, {method:"POST", body, duplex:"half"});
            const form = new FormData();
            form.set("caption", "form from Chromium");
            form.set("file", new File([new Uint8Array([0, 128, 255])], "fixture.bin"));
            const signedResponse = await authenticatedFetch(signed.realm + "?one=%2f&two=2", {method:"POST", headers:{"X-Job":"test"}, body:form});
            const signedDraft = await fixture.connections.test(signed).catch(error => { throw new Error("Signed draft: " + error.message); });
            const digestResult = await fixture.connections.test({name:digest.name, expectedId:digest.id, expectedRevision:digest.revision, url:cross + "error"})
                .catch(error => { throw new Error("Saved Digest: " + error.message); });
            const digestResponse = await authenticatedFetch(cross + "wire?id=%2f", {method:"HEAD"});
            const hidden = await fixture.connections.test({...challenged, url:cross + "hidden"}).then(() => null, error => error.message);
            const used = await Promise.all([custom, signer, digest].map(({name}) => fixture.connections.getInfo(name)));
            return [await sent.text(), await signedResponse.text(), signedDraft.status, digestResult, digestResponse.status, hidden,
                used.every(info => info.lastUsedAt && info.revision === 1 && info.modifiedAt === info.createdAt)];
        })()`);
        assert.deepEqual(result.slice(0, 3), ["terminal response", "terminal response", 200]);
        assert.equal(result[3].status, 403);
        assert.deepEqual(Object.keys(result[3]).sort(), ["duration", "status", "statusText"]);
        assert.equal(result[4], 200);
        assert.match(result[5], /expose WWW-Authenticate/);
        assert.equal(result[6], true);
        assert.ok(seen.every(({headers}) => !headers.cookie && !headers.referer));
        const custom = seen.find(({uri}) => uri === "/provider/authorization");
        assert.equal(custom.headers.authorization, "Custom browser-synthetic");
        assert.equal(custom.body.toString(), "outbound stream");
        const signed = seen.filter(({uri}) => uri.startsWith("/provider/signature"));
        assert.equal(signed.length, 2);
        const nonces = signed.map(({body, method, uri, headers}) => verifySignature({body, method, url:origin + uri,
            headers:new Headers(Object.entries(headers).filter(([name]) => !name.startsWith(":")))},
            signer.publicKey, signer.data.keyId, method === "POST" ? ["x-job"] : []));
        assert.equal(new Set(nonces).size, 2);
        const multipart = signed.find(({method}) => method === "POST");
        const form = await new Response(multipart.body, {headers:{"Content-Type":multipart.headers["content-type"]}}).formData();
        assert.equal(form.get("caption"), "form from Chromium");
        assert.deepEqual(Buffer.from(await form.get("file").arrayBuffer()), Buffer.from([0, 128, 255]));
        for (const [uri, expected, nc] of [
            ["/provider/digest/error", 2, "00000001"], ["/provider/digest/wire?id=%2f", 2, "00000002"], ["/provider/digest/hidden", 1]
        ]) {
            const exchange = seen.filter(item => item.uri === uri);
            assert.equal(exchange.length, expected);
            assert.equal(exchange[0].headers.authorization, undefined);
            if (exchange.length === 2) verifyDigest(exchange[1].headers.authorization, {method:exchange[1].method, uri, ...digest, realm, nonce, opaque, nc});
        }
    }, ["--ignore-certificate-errors-spki-list=" + pin]), {tls:{cert, key}, serve}).catch(error => {
        const exchanges = seen.map(({uri, method, headers}) => [uri, method, Boolean(headers.authorization), headers.origin]);
        throw new Error(error.message + "\nObserved exchanges " + JSON.stringify(exchanges), {cause:error});
    });
});

test("Chromium tests authenticated HTTPS, rejected credentials, redirects, body cancellation and the worker deadline",
    {...chromiumOnly, timeout:30_000}, async () => {
        const cert = await readFile(new URL("./fixtures/vault-loopback-cert.pem", import.meta.url));
        const key = await readFile(new URL("./fixtures/vault-loopback-key.pem", import.meta.url));
        const publicKey = new X509Certificate(cert).publicKey.export({type:"spki", format:"der"});
        const pin = createHash("sha256").update(publicKey).digest("base64");
        const bodyClosed = Promise.withResolvers(), timeoutEntered = Promise.withResolvers(), timeoutClosed = Promise.withResolvers();
        const received = [];
        const serve = (request, response) => {
            if (!request.url.startsWith("/test-connection/")) return false;
            const name = request.url.split("/").at(-1);
            received.push([name, request.method, request.headers.authorization, request.headers.cookie, request.headers.referer]);
            if (name === "redirect") {
                response.writeHead(302, {location:"/test-connection/must-not-call"}).end();
            } else if (name === "timeout") {
                response.once("close", timeoutClosed.resolve);
                timeoutEntered.resolve();
            } else if (request.headers.authorization === "Bearer browser-test-token") {
                // Leave the body open. The test must return from headers and close the HTTP/2 stream.
                response.once("close", bodyClosed.resolve);
                response.writeHead(200).write(Buffer.alloc(64 * 1024));
            } else response.writeHead(401).end("Rejected");
            return true;
        };
        await withVaultBrowserFixture(({origin, profile}) => withChromiumPage(profile, async page => {
            assert.equal(await setup(page, origin), "uninitialized");
            const successful = await page.evaluate(`(async () => {
                const {vault} = fixture;
                await vault.initialize({password:${literal(password)}});
            await fixture.createOwner("fixture");
                document.cookie = "ambient=should-not-be-sent; Secure";
                const realm = location.origin + "/test-connection/";
                const data = {token:"browser-test-token"};
                await fixture.connections.create("saved", {authType:"httpBearer", realm, authInfo:data});
                return fixture.connections.test({name:"saved", url:realm + "success"});
            })()`);
            assert.deepEqual(successful, {status:200, statusText:"", duration:successful.duration});
            await bodyClosed.promise;

            const rejected = await page.evaluate(`fixture.connections.test({authType:"httpBearer", realm:location.origin + "/test-connection/",
                authInfo:{token:"bad-token"}, url:location.origin + "/test-connection/rejected"})`);
            assert.equal(rejected.status, 401);
            assert.equal(await page.evaluate(`fixture.connections.test({name:"saved", url:location.origin + "/test-connection/redirect"})
                .then(() => "response", error => error.message)`), "Unable to complete the connection test.");

            const started = performance.now();
            const timeout = page.evaluate(`fixture.connections.test({name:"saved", url:location.origin + "/test-connection/timeout"})
                .then(() => "response", error => error.message)`);
            await timeoutEntered.promise;
            assert.equal(await timeout, "Connection test timed out.");
            assert.ok(performance.now() - started >= 14_500);
            await timeoutClosed.promise;
            assert.equal(await page.evaluate("fixture.vault.ready()"), "unlocked");
        }, [`--ignore-certificate-errors-spki-list=${pin}`]), {tls:{cert, key}, serve});
        assert.deepEqual(received, [
            ["success", "GET", "Bearer browser-test-token", undefined, undefined],
            ["rejected", "GET", "Bearer bad-token", undefined, undefined],
            ["redirect", "GET", "Bearer browser-test-token", undefined, undefined],
            ["timeout", "GET", "Bearer browser-test-token", undefined, undefined]
        ]);
    });

test("Chromium fetches and tests an HTTP Basic localhost realm in production", chromiumOnly, async () => {
    const received = [];
    const crossOrigin = [];
    await withVaultBrowserFixture(async ({origin, profile}) => withChromiumPage(profile, async page => {
        const localhost = origin.replace("127.0.0.1", "localhost");
        const generation = "1.0.0";
        assert.equal(await setup(page, localhost, {generation}), "uninitialized");
        assert.deepEqual(await page.evaluate(`(async () => {
            const {vault} = fixture;
            await vault.initialize({password:${literal(password)}});
            await fixture.createOwner("fixture");
            const realm = location.origin + "/basic";
            const saved = await fixture.connections.create("loopback", {authType:"httpBasic", realm, authInfo:{username:"fixture", password:"synthetic"}});
            const response = await vault.connections.fetch(realm + "/fetch", {mode:"same-origin"});
            const test = await fixture.connections.test({name:"loopback", url:realm + "/test", expectedId:saved.id, expectedRevision:saved.revision});
            const draft = await fixture.connections.test({authType:"httpBasic", realm, authInfo:{username:"fixture", password:"draft"}});
            return [response.status, test.status, draft.status, test.statusText];
        })()`), [204, 204, 204, ""]);

        // A separate origin can reach localhost only when the endpoint permits the CORS preflight.
        const other = await page.createPage();
        assert.equal(await setup(other, origin, {generation}), "uninitialized");
        assert.deepEqual(await other.evaluate(`(async () => {
            const {vault} = fixture;
            await vault.initialize({password:${literal(password)}});
            await fixture.createOwner("fixture");
            const cross = ${literal(localhost + "/basic/cross/")};
            const draftCross = {authType:"httpBasic", realm:cross, authInfo:{username:"fixture", password:"draft"}};
            const denied = await fixture.connections.test({...draftCross, url:cross + "denied"})
                .then(() => "response", error => error.message);
            const allowed = await fixture.connections.test({...draftCross, url:cross + "allowed"});
            return [denied, allowed.status];
        })()`), ["Unable to complete the connection test.", 204]);
    }), {serve(request, response) {
        if (!request.url.startsWith("/basic/")) return false;
        if (request.url.startsWith("/basic/cross/")) {
            crossOrigin.push([request.url, request.method, request.headers["access-control-request-headers"], request.headers.authorization]);
            if (request.url.endsWith("/denied")) response.writeHead(404).end();
            else response.writeHead(204, {"Access-Control-Allow-Origin":request.headers.origin, "Access-Control-Allow-Headers":"Authorization"}).end();
            return true;
        }
        received.push([request.url, request.method, request.headers.authorization]);
        response.writeHead(204).end();
        return true;
    }});
    const savedBasic = "Basic " + Buffer.from("fixture:synthetic").toString("base64");
    assert.deepEqual(received, [
        ["/basic/fetch", "GET", savedBasic],
        ["/basic/test", "GET", savedBasic],
        ["/basic/", "GET", "Basic " + Buffer.from("fixture:draft").toString("base64")]
    ]);
    assert.deepEqual(crossOrigin, [
        ["/basic/cross/denied", "OPTIONS", "authorization", undefined],
        ["/basic/cross/allowed", "OPTIONS", "authorization", undefined],
        ["/basic/cross/allowed", "GET", undefined, "Basic " + Buffer.from("fixture:draft").toString("base64")]
    ]);
});

test("Chromium permits Bearer and API key HTTP localhost realms only in a development generation",
    {...chromiumOnly, timeout:30_000}, async () => {
        const received = [];
        const serve = (request, response) => {
            if (!request.url.startsWith("/dev-provider/")) return false;
            if (request.method === "GET") received.push([request.url, request.headers.authorization, request.headers["x-api-key"]]);
            response.writeHead(204, {...(request.headers.origin && {"Access-Control-Allow-Origin":request.headers.origin}),
                "Access-Control-Allow-Methods":"GET", "Access-Control-Allow-Headers":"Authorization, X-API-Key"}).end();
            return true;
        };
        await withVaultBrowserFixture(async ({origin, profile}) => {
            await withChromiumPage(profile, async page => {
                assert.equal(await setup(page, origin), "uninitialized");
                const result = await page.evaluate(`(async () => {
                    const {vault} = fixture;
                    await vault.initialize({password:${literal(password)}});
                    await fixture.createOwner("fixture");
                    const host = "http://localhost:" + location.port + "/dev-provider/";
                    const bearer = {authType:"httpBearer", realm:host + "bearer", authInfo:{token:"fixture-bearer"}};
                    const apiKey = {authType:"httpApiKey", realm:host + "api-key", authInfo:{headerName:"X-API-Key", apiKey:"fixture-api-key"}};
                    await fixture.connections.create("bearer", bearer);
                    await fixture.connections.create("api-key", apiKey);
                    const fetched = await vault.connections.fetch(bearer.realm + "/fetch");
                    const saved = await fixture.connections.test({name:"bearer"});
                    const draft = await fixture.connections.test(apiKey);
                    const ipv4 = await fixture.connections.test({...bearer, realm:location.origin + "/dev-provider/ipv4/"});
                    const denied = await Promise.all(["http://localhost.example.test:5000/", "http://localhost.:5000/"]
                        .map(realm => fixture.connections.test({...bearer, realm}).then(() => "response", error => error.message)));
                    return {statuses:[fetched.status, saved.status, draft.status, ipv4.status], denied};
                })()`);
                assert.deepEqual(result.statuses, [204, 204, 204, 204]);
                assert.ok(result.denied.every(message => /requires an HTTPS realm/.test(message)));
            });

            // Reopen the same storage under a packaged generation. Old localhost records remain manageable.
            await withChromiumPage(profile, async page => {
                assert.equal(await setup(page, origin, {generation:"1.0.0.012345abcdef"}), "locked");
                const result = await page.evaluate(`(async () => {
                    const {vault} = fixture;
                    await vault.unlock({password:${literal(password)}});
                    const names = (await fixture.connections.list()).map(record => record.name);
                    const {realm} = await fixture.connections.getInfo("bearer");
                    const draft = {authType:"httpBearer", realm, authInfo:{token:"fixture-bearer"}};
                    const rejected = await Promise.all([
                        fixture.connections.create("new", draft), vault.connections.fetch(realm),
                        fixture.connections.test({name:"bearer"}), fixture.connections.test(draft),
                        fixture.connections.test({...draft, realm:location.origin + "/dev-provider/ipv4/"})
                    ].map(operation => operation.then(() => "response", error => error.message)));
                    await fixture.connections.remove("bearer");
                    return {names, rejected, removed:!(await fixture.connections.has("bearer"))};
                })()`);
                assert.deepEqual(result.names, ["api-key", "bearer"]);
                assert.ok(result.rejected.every(message => /requires an HTTPS realm/.test(message)));
                assert.equal(result.removed, true);
            });
        }, {serve});
        assert.deepEqual(received, [
            ["/dev-provider/bearer/fetch", "Bearer fixture-bearer", undefined],
            ["/dev-provider/bearer/", "Bearer fixture-bearer", undefined],
            ["/dev-provider/api-key/", undefined, "fixture-api-key"],
            ["/dev-provider/ipv4/", "Bearer fixture-bearer", undefined]
        ]);
    });

test("Chromium rejects an older Vault worker at the same development asset URL", {...chromiumOnly, timeout:30_000}, async () => {
    // Keep serving the same .dev generation while simulating the previous protocol and HTTP Basic policy.
    const protocol = await readFile(new URL("xshell/services/vault/protocol.js", resources), "utf8");
    const core = await readFile(new URL("xshell/services/vault/core.js", resources), "utf8");
    const oldProtocol = protocol.replace(/export const VERSION = \d+;/, "export const VERSION = 28;");
    const oldCore = core.replace("checkRealmTransport(realm, provider.allowHttpLocalhost || this.#allowHttpLocalhost);",
        "if (!provider.allowHttpLocalhost) checkRealmTransport(realm, this.#allowHttpLocalhost);");
    assert.notEqual(protocol, oldProtocol);
    assert.notEqual(core, oldCore);
    let updated = false;
    let networkCalls = 0;
    const serve = (request, response) => {
        if (request.url === "/legacy/basic/") {
            networkCalls++;
            response.writeHead(204).end();
            return true;
        }
        const path = request.url.split("/").at(-1);
        const source = path === "protocol.js" ? (updated ? protocol : oldProtocol)
            : path === "core.js" ? (updated ? core : oldCore) : undefined;
        if (!source) return false;
        response.writeHead(200, {"Content-Type":"text/javascript", "Cache-Control":"no-store"}).end(source);
        return true;
    };
    await withVaultBrowserFixture(async ({origin, profile}) => {
        const realm = origin.replace("127.0.0.1", "localhost.") + "/legacy/basic/";
        const options = literal({authType:"httpBasic", realm, authInfo:{username:"fixture", password:"synthetic"}});
        await withChromiumPage(profile, async a => {
            assert.equal(await setup(a, origin), "uninitialized");
            await a.evaluate(`fixture.vault.initialize({password:${literal(password)}}).then(() => fixture.createOwner("fixture"))`);
            await a.evaluate(`fixture.connections.create("legacy", ${options})`);

            updated = true;
            const b = await a.createPage();
            await assert.rejects(setup(b, origin), /Incompatible Vault worker.*reload/);
        });
        await withChromiumPage(profile, async page => {
            assert.equal(await setup(page, origin), "locked");
            await page.evaluate(`fixture.vault.unlock({password:${literal(password)}})`);
            assert.equal((await page.evaluate(`fixture.connections.getInfo("legacy")`)).realm, realm);
            for (const expression of [`fetch(${literal(realm)})`, `test({name:"legacy"})`, `test(${options})`]) {
                assert.match(await page.evaluate(`${expression.startsWith("fetch(") ? "fixture.vault.connections" : "fixture.connections"}.${expression}
                    .then(() => "response", error => error.message)`), /requires an HTTPS realm/);
            }
            assert.equal(networkCalls, 0);
            await page.evaluate(`fixture.connections.remove("legacy")`);
            assert.deepEqual(await page.evaluate(`fixture.connections.list()`), []);
        });
    }, {serve});
});

test("Chromium commits exactly one cross-tab password change, broadcasts the lock and retains the Vault after restart",
    {...chromiumOnly, timeout:30_000}, async () => withVaultBrowserFixture(async ({origin, profile}) => {
        const passwords = ["  first synthetic replacement 🗝️  ", "  second synthetic replacement 🔑  "];
        let winner;
        await withChromiumPage(profile, async a => {
            assert.equal(await setup(a, origin, {ownedResources:true}), "uninitialized");
            await a.evaluate(`(async () => {
                await fixture.vault.initialize({password:${literal(password)}});
                await fixture.createResourceOwner();
                await fixture.vault.secrets.set("token", "keep");
                await fixture.vault.setSessionMinutes(137);
            })()`);
            const b = await a.createPage();
            assert.equal(await setup(b, origin, {ownedResources:true}), "unlocked");

            // Native Web Crypto must reject a distinct string that derives an equivalent credential.
            const readSession = page => page.evaluate("[fixture.vault.status, fixture.vault.sessionExpiresAt, fixture.signals.length]");
            const sessions = await Promise.all([a, b].map(readSession));
            const equivalent = literal({currentPassword:password, newPassword:password + "\u0000"});
            assert.match(await a.evaluate(`fixture.vault.changePassword(${equivalent}).then(() => "changed", error => error.message)`),
                /must be cryptographically different/u);
            assert.deepEqual(await Promise.all([a, b].map(readSession)), sessions);

            // Load the Page from the versioned x module, then race two real SharedWorker requests.
            assert.equal(await a.evaluate(`import("/_assets/x/${version}/pages/preferences/vault-password.js").then(({default: page}) => page.meta.title)`),
                "Change master password");
            const results = await Promise.all([a, b].map((page, index) => page.evaluate(`(async () => {
                try {
                    const value = await fixture.vault.changePassword({currentPassword:${literal(password)}, newPassword:${literal(passwords[index])}});
                    return {ok:value === undefined, status:fixture.vault.status, deadline:fixture.vault.sessionExpiresAt, minutes:fixture.vault.sessionMinutes};
                } catch { return {ok:false}; }
            })()`)));
            assert.equal(results.filter(result => result.ok).length, 1);
            winner = results.findIndex(result => result.ok);
            assert.deepEqual(results[winner], {ok:true, status:"locked", deadline:null, minutes:137});
            for (const page of [a, b]) await eventually(() => page.evaluate(`fixture.signals.some(signal =>
                signal.event === "vault:status-changed" && signal.detail.status === "locked" && signal.local === "locked")`),
            "The tab did not see the authoritative global lock");
        });
        await withChromiumPage(profile, async page => {
            assert.equal(await setup(page, origin, {ownedResources:true}), "locked");
            for (const obsolete of [password, passwords[1 - winner], passwords[winner].trim()]) {
                assert.equal(await page.evaluate(`fixture.vault.unlock({password:${literal(obsolete)}}).then(() => false, () => true)`), true);
            }
            assert.equal(await page.evaluate(`(async () => {
                await fixture.vault.unlock({password:${literal(passwords[winner])}});
                return fixture.vault.secrets.get("token", {interactive:false});
            })()`), "keep");
        });
    }));

test("Chromium enforces conditional Connection mutations across tabs using native IndexedDB", chromiumOnly, async () =>
    withVaultBrowserFixture(async ({origin, profile}) => withChromiumPage(profile, async a => {
        assert.equal(await setup(a, origin), "uninitialized");
        const first = await a.evaluate(`(async () => {
            const {vault} = fixture;
            await vault.initialize({password:${literal(password)}});
            await fixture.createOwner("fixture");
            return fixture.connections.create("storage", {authType:"httpBearer", realm:"https://first.example/", authInfo:{token:"first"}});
        })()`);
        const b = await a.createPage();
        assert.equal(await setup(b, origin), "unlocked");

        // Wait for the replacement to commit in tab B before releasing tab A's stale edit.
        const replacement = await b.evaluate(`(async () => {
            await fixture.connections.remove("storage", ${literal({expectedId:first.id, expectedRevision:first.revision})});
            return fixture.connections.create("storage", {authType:"httpBasic", realm:"https://next.example/",
                authInfo:{username:"test", password:"synthetic"}});
        })()`);
        assert.match(await a.evaluate(`fixture.connections.update("storage", {authInfo:{token:"stale"}},
            ${literal({expectedId:first.id, expectedRevision:first.revision})}).then(() => "saved", error => error.message)`),
        /Connection changed.*Reload/);
        assert.deepEqual(await a.evaluate('fixture.connections.getInfo("storage")'), replacement);

        const expected = literal({expectedId:replacement.id, expectedRevision:replacement.revision});
        const outcomes = await Promise.all([a, b].map((page, index) => page.evaluate(
            `fixture.connections.update("storage", {label:"Edit ${index}"}, ${expected}).then(() => "saved", error => error.message)`)));
        assert.equal(outcomes.filter(result => result === "saved").length, 1);
        assert.match(outcomes.find(result => result !== "saved"), /Connection changed.*Reload/);
        const current = await b.evaluate('fixture.connections.getInfo("storage")');
        assert.deepEqual([current.id, current.revision, current.label],
            [replacement.id, replacement.revision + 1, "Edit " + outcomes.indexOf("saved")]);
    })));

test("Chromium resolves owned Connections across tabs and restricts owner removal", chromiumOnly, async () => {
    const calls = [];
    const serve = (request, response) => {
        if (!request.url.startsWith("/identity-routing/")) return false;
        const headers = {"Access-Control-Allow-Origin":request.headers.origin, "Access-Control-Allow-Headers":"Authorization"};
        if (request.method === "OPTIONS") {
            response.writeHead(204, headers).end();
            return true;
        }
        calls.push(request.headers.authorization);
        response.writeHead(200, headers).end(request.headers.authorization);
        return true;
    };
    await withVaultBrowserFixture(async ({origin, profile}) => withChromiumPage(profile, async a => {
        assert.equal(await setup(a, origin), "uninitialized");
        const first = await a.evaluate(`(async () => {
            const {vault} = fixture;
            await vault.initialize({password:${literal(password)}});
            fixture.owner = await fixture.createOwner("first");
            const realm = "http://localhost:" + location.port + "/identity-routing/";
            await fixture.owner.connections.create("service", {realm, authType:"httpBasic", authInfo:{username:"first", password:"fixture"}});
            return fixture.owner.id;
        })()`);
        const b = await a.createPage();
        assert.equal(await setup(b, origin), "unlocked");
        await b.evaluate(`(async () => {
            const {vault} = fixture;
            fixture.oldOwner = fixture.forOwner(${literal(first)});
            fixture.owner = await fixture.createOwner("second");
            const realm = "http://localhost:" + location.port + "/identity-routing/";
            await fixture.owner.connections.create("service", {realm, authType:"httpBasic", authInfo:{username:"second", password:"fixture"}});
        })()`);
        const result = await a.evaluate(`(async () => {
            const {default: AuthenticatedFetch} = await import("/_assets/xshell/${version}/services/authenticated-fetch.js");
            const {serviceForConsumer} = await import("/_assets/xshell/${version}/services.js");
            const authenticatedFetch = new AuthenticatedFetch({vault:fixture.vault})[serviceForConsumer]();
            const realm = "http://localhost:" + location.port + "/identity-routing/";
            const first = await fixture.identities.getByName("first");
            const body = new ReadableStream({pull() { throw new Error("Ambiguous upload was consumed"); }}, {highWaterMark:0});
            const code = await authenticatedFetch(realm, {method:"POST", body, duplex:"half"}).then(() => null, error => error.code);
            const mismatch = await authenticatedFetch(realm.replace("/identity-routing/", "/identity-routing-other/"),
                {connection:"first:service", method:"POST", body, duplex:"half"}).catch(error => error.code);
            const invalid = await authenticatedFetch(realm, {connection:null, method:"POST", body, duplex:"half"}).catch(error => error.name);
            const removed = await authenticatedFetch(realm, {identity:"first"}).catch(error => error.name);
            return [code, mismatch, invalid, removed, body.locked, await (await authenticatedFetch(realm, {connection:"second:service"})).text(),
                await (await authenticatedFetch(realm, {connection:"second"})).text(),
                await (await first.connections.fetch(realm, {connection:"first:service"})).text()];
        })()`);
        const basic = username => "Basic " + Buffer.from(username + ":fixture").toString("base64");
        assert.deepEqual(result, ["connection-ambiguous", "connection-realm-mismatch", "TypeError", "TypeError", false,
            basic("second"), basic("second"), basic("first")]);
        assert.deepEqual(calls, [basic("second"), basic("second"), basic("first")]);
        assert.equal(await a.evaluate(`fixture.identities.remove(${literal(first)}).catch(error => error.code)`), "identity-owned-resources");
        await a.evaluate(`fixture.owner.connections.remove("service").then(() => fixture.identities.remove(${literal(first)}))`);
        assert.deepEqual(await b.evaluate(`(async () => {
            const code = await fixture.oldOwner.connections.list().then(() => null, error => error.code);
            const {realm} = await fixture.owner.connections.getInfo("service");
            return [code, await (await fixture.vault.connections.fetch(realm)).text()];
        })()`), ["identity-not-found", basic("second")]);
    }), {serve});
});

test("Chromium uses native Connection ownership indexes across tabs and rejects damaged metadata",
    {...chromiumOnly, timeout:30_000}, async () => withVaultBrowserFixture(async ({origin, profile}) => {
        await withChromiumPage(profile, async a => {
            assert.equal(await setup(a, origin), "uninitialized");
            const ids = await a.evaluate(`(async () => {
                const {vault} = fixture;
                await vault.initialize({password:${literal(password)}});
                fixture.owner = await fixture.createOwner("first");
                fixture.other = await fixture.createOwner("second");
                return [fixture.owner.id, fixture.other.id];
            })()`);

            const b = await a.createPage();
            assert.equal(await setup(b, origin), "unlocked");
            const primary = `{realm:"https://service.test/", authType:"httpBearer", authInfo:{token:"fixture"}}`;
            const extra = `{realm:"https://service.test/docs", authType:"httpBearer", authInfo:{token:"fixture"}}`;
            const saved = await a.evaluate(`fixture.owner.connections.create("service", ${primary})`);
            await a.evaluate(`fixture.owner.connections.create("docs", ${extra})`);
            await b.evaluate(`(async () => {
                fixture.owner = fixture.forOwner(${literal(ids[1])});
                await fixture.owner.connections.create("service", ${primary});
            })()`);
            const counts = `Promise.all(${literal(ids)}.map(async id => [id, (await fixture.forOwner(id).connections.list()).length])).then(Object.fromEntries)`;
            assert.deepEqual(await b.evaluate(counts), {[ids[0]]:2, [ids[1]]:1});

            // Read while separate tabs commit ownership changes for their respective Identities.
            const [, , concurrent] = await Promise.all([
                a.evaluate(`fixture.owner.connections.remove("docs")`),
                b.evaluate(`fixture.owner.connections.create("docs", ${extra})`),
                a.evaluate(counts)
            ]);
            assert.ok([1, 2].includes(concurrent[ids[0]]));
            assert.ok([1, 2].includes(concurrent[ids[1]]));
            assert.deepEqual(await b.evaluate(counts), {[ids[0]]:1, [ids[1]]:2});

            // Damage the saved label in a native IndexedDB transaction without changing its indexed owner.
            await a.evaluate(`new Promise((resolve, reject) => {
                const open = indexedDB.open("xshell-vault");
                open.onerror = () => reject(open.error);
                open.onsuccess = () => {
                    const db = open.result;
                    const tx = db.transaction("connections", "readwrite");
                    tx.oncomplete = () => { db.close(); resolve(); };
                    tx.onabort = () => { db.close(); reject(tx.error); };
                    const store = tx.objectStore("connections");
                    const get = store.get(${literal(saved.id)});
                    get.onsuccess = () => store.put({...get.result, label:get.result.description});
                };
            })`);
            assert.match(await a.evaluate(`${counts}.then(() => "", error => error.message)`), /Connection metadata.*damaged/);
            assert.equal(await b.evaluate(`fixture.identities.has(${literal(ids[0])})`), true);
            assert.match(await a.evaluate(`fixture.owner.connections.list().then(() => "", error => error.message)`),
                /Connection metadata.*damaged/);
        });
    }));

test("Chromium reconnects to the same Vault worker after removing an incompatible test database", chromiumOnly, async () =>
    withVaultBrowserFixture(async ({origin, profile}) => {
        await withChromiumPage(profile, async page => {
            await page.send("Page.navigate", {url:origin + "/"});
            await eventually(() => page.evaluate('document.querySelector("#activity") !== null'), "Vault document did not load");
            assert.match(await page.evaluate(`(async () => {
                const name = "xshell-vault";
                await new Promise((resolve, reject) => {
                    const request = indexedDB.open(name, 1);
                    request.onupgradeneeded = () => {
                        for (const store of ["metadata", "secrets", "keys", "certificates", "passkeys"]) {
                            request.result.createObjectStore(store, {keyPath:"id"});
                        }
                    };
                    request.onsuccess = () => { request.result.close(); resolve(); };
                    request.onerror = () => reject(request.error);
                });
                // Keep the worker alive across both handshakes, even after it closes the failed client port.
                window.keeper = new SharedWorker("/_assets/xshell/${version}/services/vault/worker.js", {type:"module", name, extendedLifetime:true});
                const {default: Vault} = await import("/_assets/xshell/${version}/services/vault/vault.js");
                window.testVault = new Vault();
                return testVault.ready().then(status => status, error => error.message);
            })()`), /incompatible storage version/);

            assert.deepEqual(await page.evaluate(`(async () => {
                await new Promise((resolve, reject) => {
                    const request = indexedDB.deleteDatabase("xshell-vault");
                    request.onsuccess = resolve;
                    request.onerror = () => reject(request.error);
                    request.onblocked = () => reject(new Error("The worker left the incompatible database open."));
                });
                const status = await testVault.ready();
                const providers = await testVault.connections.listProviders();
                keeper.port.close();
                return [status, providers.length];
            })()`), ["uninitialized", 6]);
        });
    }));

test("Chromium fences v4 Vault storage and preserves owned records during cleanup", chromiumOnly, async () =>
    withVaultBrowserFixture(async ({origin, profile}) => withChromiumPage(profile, async a => {
        await setup(a, origin, {ownedResources:true});
        await a.evaluate(`(async () => {
            const prefix = "/_assets/xshell/${version}/services/vault/";
            const {legacyVaultStores} = await import(prefix + "storage-schema.js");
            const {derivePasswordKey} = await import(prefix + "password-kdf.js");
            const {decrypt, encrypt, importDek} = await import(prefix + "crypto.js");
            const password = ${literal(password)};
            const request = pending => new Promise((resolve, reject) => {
                pending.onsuccess = () => resolve(pending.result);
                pending.onerror = () => reject(pending.error);
            });
            await fixture.vault.initialize({password});
            await fixture.createResourceOwner();
            await fixture.vault.secrets.set("token", "associated");
            const source = await request(indexedDB.open("xshell-vault"));
            const stores = source.transaction(["metadata", "secrets"]);
            const [metadata, [associated]] = await Promise.all([
                request(stores.objectStore("metadata").get("vault")), request(stores.objectStore("secrets").getAll())
            ]);
            source.close();

            // Write the original v4 layout with independently authenticated null ownership.
            const raw = await decrypt(await derivePasswordKey(password, metadata.password.kdf), metadata.password.wrappedDek,
                "wrapped-dek:password:" + metadata.vaultId);
            const key = await importDek(raw);
            raw.fill(0);
            const legacy = {...associated, id:crypto.randomUUID(), identityId:null, ownerScope:""};
            const cipher = (field, value) => encrypt(key, new TextEncoder().encode(value), JSON.stringify(["secret", 4, field, legacy.id, null]));
            Object.assign(legacy, await cipher("value", '"retired"'), {authenticatedName:await cipher("name", '"token"'),
                label:await cipher("label", ""), description:await cipher("description", "")});
            const seed = indexedDB.open("/compatibility:xshell-vault", 4);
            seed.onupgradeneeded = () => {
                for (const layout of legacyVaultStores) {
                    const store = seed.result.createObjectStore(layout.name, layout);
                    for (const index of layout.indexes) store.createIndex(index.name, index.keyPath, index);
                    if (layout.name === "metadata") store.add(metadata);
                    if (layout.name === "secrets") {
                        store.add({...associated, ownerScope:associated.identityId});
                        store.add(legacy);
                    }
                }
            };
            (await request(seed)).close();
            window.associated = associated;
            window.compatibilityRecords = async () => {
                const db = await request(indexedDB.open("/compatibility:xshell-vault"));
                const tx = db.transaction(["metadata", "secrets"]);
                const result = await Promise.all([request(tx.objectStore("metadata").getAllKeys()), request(tx.objectStore("secrets").getAll())]);
                db.close();
                return result;
            };
        })()`);
        const b = await a.createPage();
        await setup(b, origin);
        for (const page of [a, b]) await page.evaluate('void (window.compatVault = new fixture.Vault({config:{app:{basePath:"/compatibility"}}}))');
        assert.deepEqual(await Promise.all([a, b].map(page => page.evaluate("compatVault.ready()"))), ["locked", "locked"]);
        assert.equal(await b.evaluate(`new Promise(resolve => {
            const open = indexedDB.open("/compatibility:xshell-vault", 4);
            open.onsuccess = () => { open.result.close(); resolve("opened"); };
            open.onerror = () => resolve(open.error.name);
        })`), "VersionError");
        assert.equal(await a.evaluate("compatibilityRecords().then(([, secrets]) => secrets.length)"), 2);
        await a.evaluate(`compatVault.unlock({password:${literal(password)}})`);
        await eventually(() => b.evaluate('compatVault.status === "unlocked"'), "The peer did not observe the authenticated transition.");
        const records = await a.evaluate(`compatibilityRecords().then(([metadata, secrets]) => [metadata, secrets.length,
            secrets[0].id === associated.id, secrets[0].identityId === associated.identityId,
            new Uint8Array(secrets[0].ciphertext).every((byte, i) => byte === new Uint8Array(associated.ciphertext)[i])])`);
        assert.deepEqual(records, [["vault"], 1, true, true, true]);
    })));

test("Chromium resets historical Vault storage only after explicit authorization", {...chromiumOnly, timeout:30_000}, async () =>
    withVaultBrowserFixture(async ({origin, profile}) => withChromiumPage(profile, async page => {
        await page.send("Page.navigate", {url:origin + "/"});
        await eventually(() => page.evaluate('document.querySelector("#activity") !== null'), "Vault document did not load");
        const results = await page.evaluate(`(async () => {
            const {default: Vault} = await import("/_assets/xshell/${version}/services/vault/vault.js");
            const {vaultSchema} = await import("/_assets/xshell/${version}/services/vault/storage-schema.js");
            const results = [];
            for (const [label, schema, corruption] of [
                ["legacy1", 1], ["legacy2", 2], ["legacy3", 3], ["future", 6],
                ["stores", 5, "store"], ["indexes", 5, "index"], ["format", 5, "format"], ["metadata", 5, "metadata"], ["legacy-name", 5, "name"]
            ]) {
                const name = "/" + label + ":xshell-vault";
                const db = await new Promise((resolve, reject) => {
                    const request = indexedDB.open(name, schema);
                    request.onerror = () => reject(request.error);
                    request.onsuccess = () => resolve(request.result);
                    request.onupgradeneeded = () => {
                        for (const layout of vaultSchema.stores) {
                            if (corruption === "store" && layout.name === "secrets") continue;
                            const store = request.result.createObjectStore(layout.name, layout);
                            for (const index of layout.indexes) {
                                if (corruption === "index" && layout.name === "secrets") continue;
                                store.createIndex(index.name, index.keyPath, index);
                            }
                            if (layout.name === "metadata") store.put({id:"vault", version:corruption === "metadata" ? 2 : 1});
                            if (layout.name === "secrets" && corruption === "name") {
                                store.put({id:"legacy", identityId:crypto.randomUUID(), name:"old:secret"});
                            }
                        }
                    };
                });
                db.close();
                let prompts = 0;
                const vault = new Vault({config:{app:{basePath:"/" + label}}, dialog:{open() { prompts++; }}}, {pageUnlock:"/unlock.js"});
                const code = await vault.ready().then(() => null, error => error.code);
                const preserved = (await indexedDB.databases()).find(entry => entry.name === name).version;
                await vault.reset({confirm:true});
                const deleted = !(await indexedDB.databases()).some(entry => entry.name === name);
                const status = await vault.ready();
                const replacement = (await indexedDB.databases()).find(entry => entry.name === name).version;
                results.push({label, code, preserved, deleted, status, replacement, prompts});
                vault.dispose();
            }
            const empty = new Vault({config:{app:{basePath:"/fresh"}}});
            if (await empty.ready() !== "uninitialized") throw new Error("Expected fresh storage.");
            await empty.reset({confirm:true});
            if ((await indexedDB.databases()).some(db => db.name === "/fresh:xshell-vault")) throw new Error("Empty Vault was not deleted.");
            empty.dispose();
            return results;
        })()`);
        assert.deepEqual(results.map(item => item.code), [...Array(6).fill("vault-schema-incompatible"),
            "vault-format-unsupported", "vault-metadata-damaged", "vault-resource-name-incompatible"]);
        assert.deepEqual(results.map(item => item.preserved), [1, 2, 3, 6, 5, 5, 5, 5, 5]);
        assert.ok(results.every(item => item.deleted && item.status === "uninitialized" && item.replacement === 5 && item.prompts === 0));
    })));

test("Chromium reset preparation preserves storage held by a noncooperating generation", {...chromiumOnly, timeout:20_000}, async () =>
    withVaultBrowserFixture(async ({origin, profile}) => withChromiumPage(profile, async page => {
        await page.send("Page.navigate", {url:origin + "/"});
        await eventually(() => page.evaluate('document.querySelector("#activity") !== null'), "Vault document did not load");
        const result = await page.evaluate(`(async () => {
            const name = "xshell-vault";
            const legacy = Promise.withResolvers(), release = Promise.withResolvers();
            const generation = navigator.locks.request(name, async () => {
                const db = await new Promise((resolve, reject) => {
                    const request = indexedDB.open(name, 1);
                    request.onupgradeneeded = () => request.result.createObjectStore("legacy");
                    request.onsuccess = () => resolve(request.result);
                    request.onerror = () => reject(request.error);
                });
                legacy.resolve();
                await release.promise;
                db.close();
            });
            await legacy.promise;
            const {default: Vault} = await import("/_assets/xshell/${version}/services/vault/vault.js");
            const events = [];
            const vault = new Vault({bus:{emit(event, {phase}) { if (event === "vault:reset-changed") events.push(phase); }}});
            try {
                const startup = await vault.ready().catch(error => error.code);
                const reset = await vault.reset({confirm:true}).catch(error => error.code);
                return [startup, reset, events, (await indexedDB.databases()).find(db => db.name === name).version];
            } finally { release.resolve(); await generation; }
        })()`);
        assert.deepEqual(result, ["vault-worker-incompatible", "vault-reset-preparation-failed", ["preparing", "failed"], 1]);
    })));

test("Chromium drains a shared Vault, rejects duplicate resets, and preserves other Profile storage", {...chromiumOnly, timeout:30_000}, async () =>
    withVaultBrowserFixture(async ({origin, profile}) => withChromiumPage(profile, async a => {
        const b = await a.createPage();
        const mount = "/apps/reset", database = mount + ":xshell-vault@work";
        const install = async page => {
            await page.send("Page.navigate", {url:origin + "/"});
            await eventually(() => page.evaluate('document.querySelector("#activity") !== null'), "Vault document did not load");
            return page.evaluate(`(async () => {
                const prefix = "/_assets/xshell/${version}";
                const {default: Vault} = await import(prefix + "/services/vault/vault.js");
                const {default: Identities} = await import(prefix + "/services/identities/identities.js");
                const {default: Registry, newProfileRecord} = await import(prefix + "/services/profiles/registry.js");
                const {initializeProfile, writeTabProfile} = await import(prefix + "/services/profiles/startup.js");
                const {tabProfileKey} = await import(prefix + "/utils/storage-names.js");
                const registry = new Registry(${literal(mount)});
                await registry.edit("work", (record, store) => {
                    if (!record) store.add(newProfileRecord({id:"work", label:"Work", description:""}));
                });
                writeTabProfile(tabProfileKey(${literal(mount)}), "work");
                const {profile} = await initializeProfile(${literal(mount)});
                const config = {app:{basePath:${literal(mount)}}};
                const services = {has:name => name === "profiles", resolve:name => name === "profiles" ? {current:profile} : vault};
                const events = [], bus = {emit(event, detail) { events.push({event, ...detail}); }};
                const vault = new Vault({config, services, bus});
                const {service:identities, manage} = (${withTestIdentityProvider})(Identities, {config, services, bus});
                for (const method of ["create", "get"]) {
                    const read = identities[method].bind(identities);
                    identities[method] = async (...args) => (${managedFixtureHandle})(await read(...args), manage);
                }
                const open = (name, version, setup) => new Promise((resolve, reject) => {
                    const request = version ? indexedDB.open(name, version) : indexedDB.open(name);
                    request.onupgradeneeded = () => setup?.(request.result);
                    request.onsuccess = () => resolve(request.result);
                    request.onerror = () => reject(request.error);
                });
                Object.assign(window, {vault, identities, manage, open, events});
                return vault.ready();
            })()`);
        };
        assert.equal(await install(a), "uninitialized");
        const untouched = ["xshell-vault@work", mount + ":xshell-vault", mount + ":xshell-vault@other",
            mount + ":xshell-preferences@work", mount + ":xshell-logs@work", mount + ":xshell-x-identity@work"];
        const original = await a.evaluate(`(async () => {
            await vault.initialize({password:${literal(password)}});
            const identity = await identities.create({name:"work-principal", label:"Work principal", claims:[{type:"team", value:"Example"}]});
            await identity.secrets.set("token", "original");
            await identity.secrets.get("token");
            await identity.secrets.set("standalone", true);
            await identity.keys.create("key");
            await identity.certificates.import("certificate", Uint8Array.of(1,2), {type:"public", format:"der", fileName:"fixture.der"});
            await identity.connections.create("connection", {realm:"https://example.test/", authType:"httpBearer", authInfo:{token:"fixture"}});
            await vault.setSessionMinutes(15);
            const orphanOwner = await identities.create({name:"missing-fixture-owner", label:"Missing fixture owner"});
            await orphanOwner.secrets.set("orphan", "local");
            const registry = await open(${literal(mount + ":xshell-identities@work")});
            await new Promise((resolve, reject) => {
                const tx = registry.transaction("identities", "readwrite");
                tx.objectStore("identities").delete(orphanOwner.id);
                tx.oncomplete = resolve; tx.onabort = () => reject(tx.error);
            });
            registry.close();
            if ((await vault.orphans.list()).length !== 1) throw new Error("Expected a verified orphan.");
            const native = await open(${literal(database)});
            await new Promise((resolve, reject) => {
                const tx = native.transaction("passkeys", "readwrite");
                tx.objectStore("passkeys").put({id:"synthetic-passkey", credentialId:"synthetic-credential"});
                tx.oncomplete = resolve; tx.onabort = () => reject(tx.error);
            });
            native.close();
            for (const name of ${literal(untouched)}) {
                const db = await open(name, 1, db => db.createObjectStore("sentinel").put("preserved", "key"));
                db.close();
            }
            const directory = await navigator.storage.getDirectory();
            await directory.getDirectoryHandle("unrelated-fixture", {create:true});
            return identity.getInfo();
        })()`);
        assert.equal(await install(b), "unlocked");
        assert.equal(await b.evaluate(`(async () => {
            window.handle = await identities.get(${literal(original.id)});
            const ready = Promise.withResolvers(), end = Promise.withResolvers();
            window.endManagement = end.resolve;
            void manage(handle.id, async scoped => { ready.resolve(scoped); await end.promise; }).catch(ready.reject);
            window.scopedHandle = await ready.promise;
            window.blocker = await open(${literal(database)});
            return handle.secrets.get("token");
        })()`), "original");
        const identityDatabase = mount + ":xshell-identities@work";
        await b.evaluate(`(async () => {
            const entered = Promise.withResolvers();
            const release = window.releaseIdentityStorage = Promise.withResolvers();
            window.identityStorage = navigator.locks.request(${literal(identityDatabase)}, () => {
                entered.resolve();
                return release.promise;
            });
            await entered.promise;
            window.oldWrite = scopedHandle.secrets.set("pending", "obsolete", {interactive:false}).then(() => "committed", error => error.message);
        })()`);
        await eventually(() => a.evaluate(`navigator.locks.query().then(({pending}) =>
            pending.some(lock => lock.name === ${literal(identityDatabase)} && lock.mode === "shared"))`),
        "Protected write did not wait for Identity storage");
        await a.evaluate(`(window.outcome = null, void vault.reset({confirm:true}).then(() => outcome = "completed", error => outcome = error.code), true)`);
        await eventually(() => a.evaluate("vault.resetProgress === 'blocked'"), "Deletion did not become blocked");
        await eventually(() => b.evaluate("vault.resetProgress === 'blocked'"), "Other tab did not receive blocked progress");
        assert.equal(await a.evaluate("outcome"), null);
        assert.equal(await b.evaluate("navigator.locks.request(" + literal(database) + ", {ifAvailable:true}, lock => !!lock)"), false);
        assert.equal(await a.evaluate("vault.reset({confirm:true}).catch(error => error.code)"), "vault-reset-busy");
        assert.equal(await b.evaluate("vault.reset({confirm:true}).catch(error => error.code)"), "vault-reset-busy");
        assert.equal(await b.evaluate(`(async () => {
            const {default: Vault} = await import("/_assets/xshell/reset-next.dev/services/vault/vault.js");
            const next = new Vault({config:{app:{basePath:${literal(mount)}}},
                services:{has:name => name === "profiles", resolve:() => ({current:{id:"work"}})}});
            try { return await next.ready(); } catch (error) { return error.code; } finally { next.dispose(); }
        })()`), "vault-reset-busy");
        await b.evaluate("(blocker.close(), true)");
        await eventually(() => a.evaluate("outcome"), "Deletion did not settle");
        assert.equal(await a.evaluate("outcome"), "completed");
        assert.match(await b.evaluate("oldWrite"), /connection was lost|cancelled/);
        await b.evaluate("(endManagement(), true)");
        await b.evaluate("(releaseIdentityStorage.resolve(), identityStorage)");
        assert.deepEqual(await a.evaluate("events.filter(event => event.event === 'vault:reset-changed').map(event => event.phase)"),
            ["preparing", "deleting", "blocked", "completed"]);
        assert.equal(await a.evaluate(`indexedDB.databases().then(dbs => dbs.some(db => db.name === ${literal(database)}))`), false);
        assert.equal(await b.evaluate("vault.ready()"), "uninitialized");
        assert.deepEqual(await b.evaluate("handle.getInfo()"), original);
        assert.equal(await b.evaluate('handle.secrets.get("token").catch(error => error.code)'), "identity-context-invalid");
        assert.deepEqual(await a.evaluate(`(async () => {
            const result = [];
            for (const name of ${literal(untouched)}) {
                const db = await open(name);
                const request = db.transaction("sentinel").objectStore("sentinel").get("key");
                result.push(await new Promise(resolve => request.onsuccess = () => resolve(request.result)));
                db.close();
            }
            await (await navigator.storage.getDirectory()).getDirectoryHandle("unrelated-fixture");
            return result;
        })()`), untouched.map(() => "preserved"));
        assert.equal(await b.evaluate(`(async () => {
            await vault.initialize({password:${literal(password)}});
            const fresh = await identities.get(${literal(original.id)});
            await fresh.secrets.set("token", "replacement");
            return fresh.secrets.get("token");
        })()`), "replacement");
        assert.equal(await a.evaluate(`identities.get(${literal(original.id)}).then(identity => identity.secrets.has("standalone"))`), false);
        assert.equal(await b.evaluate(`identities.get(${literal(original.id)}).then(identity => identity.secrets.has("pending"))`), false);
    })));

async function exerciseInterruptedReset(version, password) {
    // Removing the initiating frame destroys its document and releases its Web Locks.
    const root = "/_assets/xshell/" + version;
    const {default: Vault} = await import(root + "/services/vault/vault.js");
    const frame = Object.assign(document.createElement("iframe"), {src:"/"});
    const loaded = new Promise(resolve => frame.onload = resolve);
    document.body.append(frame);
    await loaded;
    await frame.contentWindow.eval(`(async () => {
        const {default: Vault} = await import("${root}/services/vault/vault.js");
        window.vault = new Vault({bus:{emit(event, {phase}) {
            if (event === "vault:reset-changed" && phase === "blocked") window.blocked?.();
        }}});
        await vault.initialize({password:${JSON.stringify(password)}});
        await vault.setSessionMinutes(45);
    })()`);
    const blocker = await new Promise((resolve, reject) => {
        const request = indexedDB.open("xshell-vault");
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
    const blocked = Promise.withResolvers();
    frame.contentWindow.blocked = blocked.resolve;
    frame.contentWindow.eval("void vault.reset({confirm:true}).catch(() => {})");
    await blocked.promise;
    frame.remove();

    // A surviving deletion stays ahead of later opens in the native connection queue.
    await navigator.locks.request("xshell:vault-reset:xshell-vault", {mode:"shared"}, () => {});
    const fresh = new Vault();
    const discovered = (async () => {
        for (let attempt = 0; attempt < 20; attempt++) {
            try { return await fresh.ready(); }
            catch (error) {
                if (!["vault-worker-incompatible", "vault-worker-unavailable"].includes(error.code)) throw error;
                await new Promise(resolve => setTimeout(resolve, 25));
            }
        }
        throw new Error("Vault did not recover after the initiating frame was destroyed.");
    })();
    const beforeClose = await Promise.race([discovered, new Promise(resolve => setTimeout(() => resolve("pending"), 250))]);
    blocker.close();
    const status = await discovered;
    if (status === "locked") {
        await fresh.unlock({password});
        if (fresh.sessionMinutes !== 45) throw new Error("Preserved Vault settings changed.");
    } else if (status === "uninitialized") await fresh.initialize({password});
    else throw new Error("Unexpected authentication state " + status);
    await fresh.setSessionMinutes(20);
    const persisted = fresh.sessionMinutes;
    fresh.dispose();
    return {beforeClose, status, persisted};
}

test("Chromium reset closes pending authenticated requests, active streams, and Connection tests",
    {...chromiumOnly, timeout:30_000}, async () => {
    const active = new Set(), closed = new Set();
    await withVaultBrowserFixture(async ({origin, profile}) => withChromiumPage(profile, async a => {
        const localhost = origin.replace("127.0.0.1", "localhost");
        assert.equal(await setup(a, localhost), "uninitialized");
        await a.evaluate(`(async () => {
            const {vault} = fixture;
            await vault.initialize({password:${literal(password)}});
            await fixture.createOwner("native-reset", "native reset");
            const realm = location.origin + "/reset-active";
            const authInfo = {username:"fixture", password:"sample"};
            const connection = await fixture.connections.create("endpoint", {authType:"httpBasic", realm, authInfo});
            const outcome = promise => promise.then(() => "unexpected completion", error => error.name);
            fixture.pending = outcome(vault.connections.fetch(realm + "/fetch"));
            fixture.saved = outcome(fixture.connections.test({name:"endpoint", url:realm + "/saved",
                expectedId:connection.id, expectedRevision:connection.revision}));
            fixture.draft = outcome(fixture.connections.test({authType:"httpBasic", realm, url:realm + "/draft", authInfo}));
            const response = await vault.connections.fetch(realm + "/stream");
            const reader = response.body.getReader();
            await reader.read();
            fixture.stream = outcome(reader.read());
            return true;
        })()`);
        await eventually(() => active.size === 4, "All native operations did not reach the server");
        const b = await a.createPage();
        assert.equal(await setup(b, localhost), "unlocked");
        await b.evaluate("fixture.vault.reset({confirm:true})");
        const outcomes = await a.evaluate("Promise.all([fixture.pending, fixture.saved, fixture.draft, fixture.stream])");
        assert.ok(outcomes.every(outcome => outcome === "Error" || outcome === "AbortError"));
        await eventually(() => closed.size === 4, "Reset did not close all authenticated network activity");
        assert.equal(await b.evaluate("fixture.vault.ready()"), "uninitialized");
    }), {serve(request, response) {
        if (!request.url.startsWith("/reset-active/")) return false;
        const expected = "Basic " + Buffer.from("fixture:sample").toString("base64");
        if (request.headers.authorization !== expected) {
            response.writeHead(401).end();
            return true;
        }
        active.add(request.url);
        response.on("close", () => { closed.add(request.url); });
        if (request.url.endsWith("/stream")) response.writeHead(200, {"Content-Type":"text/plain"}).write("first");
        return true;
    }});
});

test("Chromium reset invalidates a passkey interaction and a pending authentication challenge",
    {...chromiumOnly, timeout:30_000}, async () =>
    withVaultBrowserFixture(async ({origin, profile}) => withChromiumPage(profile, async a => {
        assert.equal(await setup(a, origin, {ownedResources:true}), "uninitialized");
        const b = await a.createPage();
        await a.evaluate(`(async () => {
            const {vault} = fixture;
            await vault.initialize({password:${literal(password)}});
            await fixture.createResourceOwner();
            const pending = Promise.withResolvers();
            navigator.credentials.create = ({signal}) => {
                fixture.enrollmentSignal = signal;
                pending.resolve();
                return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), {once:true}));
            };
            fixture.enrollment = vault.passkeys.add({id:"old", label:"Old", password:${literal(password)}})
                .then(() => false, () => true);
            await pending.promise;
        })()`);
        assert.equal(await setup(b, origin, {ownedResources:true}), "unlocked");
        await b.evaluate("fixture.vault.reset({confirm:true})");
        assert.equal(await a.evaluate("fixture.enrollment.then(rejected => rejected && fixture.enrollmentSignal.aborted)"), true);
        await b.evaluate(`(async () => {
            await fixture.vault.initialize({password:${literal(password)}});
            await fixture.vault.lock();
        })()`);
        await a.evaluate(`(async () => {
            const opened = Promise.withResolvers();
            fixture.dialog = Promise.withResolvers();
            const vault = new fixture.Vault({dialog:{open({context}) {
                fixture.authenticationSignal = context.vaultGeneration;
                opened.resolve();
                return fixture.dialog.promise;
            }}}, {pageUnlock:"/unlock.js"});
            fixture.challenge = fixture.withVault(vault).secrets.get("old").then(() => false, () => true);
            await opened.promise;
        })()`);
        await b.evaluate("fixture.vault.reset({confirm:true})");
        assert.equal(await a.evaluate(`(async () => {
            fixture.dialog.resolve({unlocked:true});
            return await fixture.challenge && fixture.authenticationSignal.aborted;
        })()`), true);
        assert.equal(await b.evaluate("fixture.vault.ready()"), "uninitialized");
    })));

for (const [browser, options] of [["Chromium", chromiumOnly], ["Firefox", firefoxOnly]]) {
    test(`${browser} orders replacement Vault storage after an interrupted blocked reset`, {...options, timeout:30_000}, async () =>
        withVaultBrowserFixture(async ({origin, profile}) => {
            const run = async page => {
                await eventually(() => page.evaluate('document.querySelector("#activity") !== null'), "Vault document did not load");
                const result = await page.evaluate(`(${exerciseInterruptedReset})(${literal(version)}, ${literal(password)})`);
                assert.ok(["pending", "locked"].includes(result.beforeClose));
                assert.ok(["uninitialized", "locked"].includes(result.status));
                assert.equal(result.persisted, 20);
            };
            if (browser === "Firefox") await withFirefoxPage(profile, origin + "/", run);
            else await withChromiumPage(profile, async page => {
                await page.send("Page.navigate", {url:origin + "/"});
                await run(page);
            });
        }));
}

test("Chromium shares the worker-owned Vault across tabs, not applications, generations or browser restarts", chromiumOnly, async () =>
    withVaultBrowserFixture(async ({origin, profile}) => {
        let persistedUsage;
        await withChromiumPage(profile, async a => {
            assert.equal(await setup(a, origin, {ownedResources:true}), "uninitialized");
            // Initialize through the actual authentication Page controller.
            assert.equal(await a.evaluate(`(async () => {
                const {default: UnlockPage} = await import("/_assets/x/${version}/pages/preferences/vault-unlock.js");
                const {vault} = fixture;
                const state = structuredClone(UnlockPage.state);
                const unlock = UnlockPage.controller({state, vault, events:{on() {}}, page:{async close() {}}});
                await unlock.load();
                state.password = state.confirmPassword = ${literal(password)};
                state.createPasskey = false;
                await unlock.initialize();
                if (state.error) throw new Error(state.error);
                await fixture.createResourceOwner();
                await vault.secrets.set("token", "browser value");
                return vault.status;
            })()`), "unlocked");

            const b = await a.createPage();
            assert.equal(await setup(b, origin, {ownedResources:true}), "unlocked");
            assert.equal(await b.evaluate('fixture.vault.secrets.get("token", {interactive:false})'), "browser value");
            await Promise.all([a, b].map(page => page.evaluate("fixture.signals.length = 0")));
            await b.evaluate('fixture.vault.secrets.set("tab-b", {value:2})');
            await a.evaluate('fixture.vault.secrets.set("tab-a", {value:1})');
            for (const page of [a, b]) await eventually(() => page.evaluate(
                'fixture.signals.filter(signal => signal.event === "vault:changed").length === 2'), "No shared mutation notifications");
            assert.equal(await setup(b, origin, {ownedResources:true, reload:true}), "unlocked");
            assert.equal(await b.evaluate('fixture.vault.secrets.get("tab-a").then(item => item.value)'), 1);

            // Freeze wall-clock observations in the real worker, not in either document.
            const target = await eventually(async () => (await a.browserCommand("Target.getTargets")).targetInfos.find(item =>
                item.type === "shared_worker" && item.url.endsWith("/services/vault/worker.js")), "Vault SharedWorker target was not found");
            const worker = await a.attach(target.targetId);
            await worker.evaluate(`globalThis.time = {base:Date.now(), offset:0}; Date.now = () => time.base + time.offset; true`);
            const setTime = minutes => worker.evaluate(`time.offset = ${minutes * 60_000}`);
            await a.evaluate(`fixture.vault.unlock({password:${literal(password)}})`);
            await eventually(() => b.evaluate("fixture.vault.sessionExpiresAt").then(async expires =>
                expires === await a.evaluate("fixture.vault.sessionExpiresAt")), "Tabs did not synchronize the shared deadline");
            const expires = await a.evaluate("fixture.vault.sessionExpiresAt");
            assert.equal(Date.parse(expires) - await worker.evaluate("time.base"), 60 * 60_000);
            await b.evaluate("fixture.vault.setSessionMinutes(0)");
            await eventually(() => a.evaluate("fixture.vault.sessionMinutes === 0"), "Tab A did not observe the unlimited setting");
            assert.equal(await a.evaluate("fixture.vault.sessionExpiresAt"), expires);
            await b.evaluate("fixture.vault.setSessionMinutes(240)");
            await eventually(() => a.evaluate("fixture.vault.sessionMinutes === 240"), "Tab A did not observe the settings change");
            assert.equal(await a.evaluate("fixture.vault.sessionExpiresAt"), expires);
            assert.equal(await b.evaluate("fixture.vault.sessionExpiresAt"), expires);
            assert.deepEqual(await a.evaluate('fixture.signals.filter(signal => signal.event === "vault:settings-changed").at(-1).detail'),
                {sessionMinutes:240});
            assert.equal(await setup(b, origin, {ownedResources:true, reload:true}), "unlocked");
            assert.equal(await b.evaluate("fixture.vault.sessionMinutes"), 240);
            assert.equal(await b.evaluate("fixture.vault.sessionExpiresAt"), expires);

            // Trusted input and regular Vault calls near the fixed deadline cannot move it.
            await setTime(59);
            await gesture(a);
            await gesture(b);
            assert.deepEqual(await a.evaluate("fixture.inputs"), [true]);
            assert.deepEqual(await b.evaluate("fixture.inputs"), [true]);
            assert.equal(await a.evaluate('fixture.vault.secrets.get("token")'), "browser value");
            assert.equal(await b.evaluate("fixture.vault.ready()"), "unlocked");
            assert.equal(await b.evaluate("fixture.vault.sessionExpiresAt"), expires);
            await setTime(60);
            await assert.rejects(b.evaluate('fixture.vault.secrets.get("token")'), /locked/i);
            await eventually(() => a.evaluate('fixture.vault.status === "locked" && fixture.vault.sessionExpiresAt === null'),
                "Fixed expiration did not lock Tab A");

            // Pause a real decrypt before completion, then lock from another tab.
            await a.evaluate(`fixture.vault.unlock({password:${literal(password)}})`);
            assert.equal(Date.parse(await a.evaluate("fixture.vault.sessionExpiresAt")) - await worker.evaluate("Date.now()"), 240 * 60_000);
            await worker.evaluate(`(() => {
                globalThis.testGate = Promise.withResolvers();
                globalThis.testStarted = Promise.withResolvers();
                const original = SubtleCrypto.prototype.decrypt;
                SubtleCrypto.prototype.decrypt = async function (params, ...args) {
                    const value = await original.call(this, params, ...args);
                    if (new TextDecoder().decode(params.additionalData).startsWith('xshell-vault:v2:["secret",4,"value",')) {
                        testStarted.resolve();
                        await testGate.promise;
                    }
                    return value;
                };
            })()`);
            await a.evaluate(`globalThis.pending = fixture.vault.secrets.get("token").then(value => ({value}), error => ({error:error.message})); true`);
            await worker.evaluate("testStarted.promise");
            assert.equal(await b.evaluate("fixture.vault.lock().then(() => fixture.vault.status)"), "locked");
            await eventually(() => a.evaluate('fixture.vault.status === "locked"'), "Tab A did not observe the lock from Tab B");
            await b.evaluate(`fixture.vault.unlock({password:${literal(password)}})`);
            await worker.evaluate("testGate.resolve()");
            assert.match((await a.evaluate("pending")).error, /locked during/i);
            await a.evaluate("fixture.vault.lock()");
            await eventually(() => b.evaluate('fixture.vault.status === "locked"'), "Tab B did not observe the lock from Tab A");
            await b.evaluate(`fixture.vault.unlock({password:${literal(password)}})`);

            // Delay real MessagePort requests from Tab A until Tab B replaces its observed session.
            await eventually(() => a.evaluate('fixture.vault.status === "unlocked"'), "Tab A did not observe the new session");
            const before = await b.evaluate('fixture.vault.secrets.getInfo("token")');
            await a.evaluate(`(() => {
                const post = MessagePort.prototype.postMessage;
                const waiting = [];
                MessagePort.prototype.postMessage = function (message, ...args) {
                    if (message.type === "request" && ["secrets.set", "secrets.get", "setSessionMinutes"].includes(message.method)) {
                        waiting.push(() => post.call(this, message, ...args));
                        return;
                    }
                    return post.call(this, message, ...args);
                };
                globalThis.queuedVaultRequests = waiting;
                globalThis.releaseVaultRequests = () => {
                    MessagePort.prototype.postMessage = post;
                    for (const send of waiting) send();
                };
                const {vault} = fixture;
                const outcome = promise => promise.then(value => ({value}), error => ({error:error.message}));
                globalThis.staleRequests = Promise.all([outcome(vault.secrets.set("token", "stale")), outcome(vault.secrets.get("token")),
                    outcome(vault.setSessionMinutes(15))]);
            })()`);
            await eventually(() => a.evaluate("queuedVaultRequests.length === 3"), "Tab A did not queue its Vault requests");
            await b.evaluate("fixture.vault.lock()");
            await b.evaluate(`fixture.vault.unlock({password:${literal(password)}})`);
            await a.evaluate("releaseVaultRequests()");
            const stale = await a.evaluate("staleRequests");
            assert.ok(stale.every(result => /session changed/i.test(result.error)));
            assert.deepEqual(await b.evaluate('fixture.vault.secrets.getInfo("token")'), before);
            assert.equal(await b.evaluate('fixture.vault.secrets.get("token")'), "browser value");

            // The same database identity cannot activate a second generation.
            await assert.rejects(a.evaluate(`(async () => {
                const {default: OtherGeneration} = await import("/_assets/xshell/2.0.0.dev/services/vault/vault.js");
                return new OtherGeneration({}).ready();
            })()`), /close other application tabs and reload/i);
            assert.equal(await b.evaluate('fixture.vault.secrets.get("token")'), "browser value");

            // Separate application base paths get their own worker and database.
            assert.deepEqual(await b.evaluate(`(async () => {
                const {Vault} = fixture;
                const other = new Vault({config:{app:{basePath:"/other"}}});
                const before = await other.ready();
                await other.initialize({password:${literal(password)}});
                const exists = await new Promise((resolve, reject) => {
                    const open = indexedDB.open("/other:xshell-vault");
                    open.onerror = () => reject(open.error);
                    open.onsuccess = () => {
                        const db = open.result;
                        const count = db.transaction("secrets").objectStore("secrets").count();
                        count.onsuccess = () => { db.close(); resolve(count.result > 0); };
                        count.onerror = () => { db.close(); reject(count.error); };
                    };
                });
                await other.lock();
                return [before, exists, fixture.vault.status, other.sessionMinutes];
            })()`), ["uninitialized", false, "unlocked", 60]);
            // Close Tab A while its protected mutation is waiting for Web Crypto.
            await a.evaluate("fixture.vault.ready()");
            const changeCount = await b.evaluate('fixture.signals.filter(signal => signal.event === "vault:changed").length');
            const deadline = await b.evaluate("fixture.vault.sessionExpiresAt");
            await worker.evaluate(`(() => {
                globalThis.disconnectObserved = Promise.withResolvers();
                globalThis.mutationStarted = Promise.withResolvers();
                globalThis.releaseMutation = Promise.withResolvers();
                const close = MessagePort.prototype.close;
                const encrypt = SubtleCrypto.prototype.encrypt;
                MessagePort.prototype.close = function () {
                    disconnectObserved.resolve(true);
                    return close.call(this);
                };
                SubtleCrypto.prototype.encrypt = async function (params, key, data) {
                    const value = await encrypt.call(this, params, key, data);
                    if (new TextDecoder().decode(params.additionalData).startsWith('xshell-vault:v2:["secret",4,"value",')) {
                        globalThis.mutationPlaintext = data;
                        mutationStarted.resolve(true);
                        await releaseMutation.promise;
                    }
                    return value;
                };
            })()`);
            await a.evaluate(`fixture.vault.secrets.set("abandoned", "worker plaintext").catch(() => {}); true`);
            await worker.evaluate("mutationStarted.promise");
            assert.equal((await a.browserCommand("Target.closeTarget", {targetId:a.targetId})).success, true);
            await worker.evaluate("disconnectObserved.promise");
            await worker.evaluate("releaseMutation.resolve()");
            await eventually(() => worker.evaluate("mutationPlaintext.every(byte => byte === 0)"), "The worker retained plaintext after disconnect");
            assert.equal(await b.evaluate('fixture.vault.secrets.has("abandoned")'), false);
            assert.equal(await b.evaluate('fixture.signals.filter(signal => signal.event === "vault:changed").length'), changeCount);
            assert.equal(await b.evaluate("fixture.vault.sessionExpiresAt"), deadline);
            assert.equal(await b.evaluate('fixture.vault.secrets.get("token", {interactive:false})'), "browser value");

            // Use native binary inputs and signing results, and exercise Certificate metadata management.
            assert.deepEqual(await b.evaluate(`(async () => {
                const {keys, certificates} = fixture.vault;
                await keys.create("signing");
                const data = Uint8Array.of(9, 0, 255, 7);
                const view = new DataView(data.buffer, 1, 2);
                const signature = await keys.sign("signing", view);
                const verified = await keys.verify("signing", Uint8Array.of(0, 255), signature);
                await certificates.import("public", view, {type:"public", format:"der", fileName:"original.der"});
                await certificates.update("public", {label:"Browser certificate"});
                const info = await certificates.getInfo("public");
                const names = (await certificates.list()).map(item => item.name);
                await certificates.remove("public");
                return [verified, signature instanceof ArrayBuffer, data.byteLength, info.label, info.size, info.revision, names,
                    "data" in info, "export" in certificates, await certificates.has("public")];
            })()`), [true, true, 4, "Browser certificate", 2, 2, ["public"], false, false, false]);

            // Install an unlimited session and advance beyond the longest finite duration.
            await b.evaluate(`(async () => {
                await fixture.vault.setSessionMinutes(0);
                await fixture.vault.lock();
                await fixture.vault.unlock({password:${literal(password)}});
            })()`);
            await setTime(60 + 43_201);
            assert.deepEqual(await b.evaluate("[fixture.vault.status, fixture.vault.sessionExpiresAt]"), ["unlocked", null]);
            assert.equal(await b.evaluate('fixture.vault.secrets.get("token", {interactive:false})'), "browser value");
            persistedUsage = await b.evaluate('fixture.vault.secrets.getInfo("token").then(info => info.lastUsedAt)');
            await b.evaluate("fixture.vault.lock()");
            await assert.rejects(b.evaluate('fixture.vault.secrets.get("token", {interactive:false})'), /locked/i);
            await b.evaluate(`fixture.vault.unlock({password:${literal(password)}})`);
        });

        await withChromiumPage(profile, async page => {
            assert.equal(await setup(page, origin, {ownedResources:true}), "locked");
            assert.equal(await page.evaluate("fixture.vault.sessionExpiresAt"), null);
            assert.equal(await page.evaluate("fixture.vault.sessionMinutes"), 0);
            await assert.rejects(page.evaluate('fixture.vault.secrets.get("token", {interactive:false})'), /locked/i);
            assert.deepEqual(await page.evaluate(`(async () => {
                const open = indexedDB.open("xshell-vault");
                const db = await new Promise((resolve, reject) => {
                    open.onsuccess = () => resolve(open.result);
                    open.onerror = () => reject(open.error);
                });
                const stores = [...db.objectStoreNames];
                const request = db.transaction("metadata").objectStore("metadata").getAll();
                const meta = await new Promise((resolve, reject) => {
                    request.onsuccess = () => resolve(request.result);
                    request.onerror = () => reject(request.error);
                });
                db.close();
                return [stores, meta.map(item => Object.keys(item).sort()), localStorage.length, sessionStorage.length];
            })()`), [["certificates", "connections", "keys", "metadata", "passkeys", "secrets"], [["id", "password", "sessionMinutes", "user", "vaultId", "version"]], 0, 0]);
            await page.evaluate(`fixture.vault.unlock({password:${literal(password)}})`);
            assert.deepEqual(await page.evaluate("[fixture.vault.status, fixture.vault.sessionExpiresAt]"), ["unlocked", null]);
            assert.equal(new Date(persistedUsage).toISOString(), persistedUsage);
            assert.equal(await page.evaluate('fixture.vault.secrets.getInfo("token").then(info => info.lastUsedAt)'), persistedUsage);
            assert.equal(await page.evaluate('fixture.vault.secrets.get("token")'), "browser value");
            assert.equal(await page.evaluate('fixture.vault.keys.has("signing")'), true);
        });
    }));

test("Chromium extended lifetime keeps the Vault unlocked across a single-tab reload", chromiumOnly, async t =>
    withVaultBrowserFixture(async ({origin, profile}) => {
        let supported;
        await withChromiumPage(profile, async page => {
            assert.equal(await setup(page, origin, {ownedResources:true, probeExtendedLifetime:true}), "uninitialized");
            const lifetime = await page.evaluate("fixture.lifetime");
            assert.equal(lifetime.requested, true);
            supported = lifetime.supported;
            if (!supported) {
                t.skip("This browser does not recognize SharedWorker extendedLifetime");
                return;
            }

            // Keep only one document and leave the worker unattached to DevTools across reload.
            const {targetInfos} = await page.browserCommand("Target.getTargets");
            assert.deepEqual(targetInfos.filter(target => target.type === "page").map(target => target.targetId), [page.targetId]);
            const deadline = await page.evaluate(`(async () => {
                await fixture.vault.initialize({password:${literal(password)}});
                await fixture.createResourceOwner();
                await fixture.vault.secrets.set("reload-token", "session preserved");
                return fixture.vault.sessionExpiresAt;
            })()`);
            assert.equal(typeof deadline, "string");
            assert.equal(await setup(page, origin, {ownedResources:true, reload:true}), "unlocked");
            assert.equal(await page.evaluate("fixture.vault.sessionExpiresAt"), deadline);
            assert.equal(await page.evaluate('fixture.vault.secrets.get("reload-token", {interactive:false})'), "session preserved");

            // Explicit lock wins even with extended lifetime. Leave the session unlocked again before shutting down the browser.
            await page.evaluate("fixture.vault.lock()");
            assert.deepEqual(await page.evaluate("[fixture.vault.status, fixture.vault.sessionExpiresAt]"), ["locked", null]);
            await assert.rejects(page.evaluate('fixture.vault.secrets.get("reload-token", {interactive:false})'), /locked/i);
            await page.evaluate(`fixture.vault.unlock({password:${literal(password)}})`);
            assert.equal(await page.evaluate("fixture.vault.status"), "unlocked");
        });

        if (!supported) return;
        await withChromiumPage(profile, async page => {
            assert.equal(await setup(page, origin, {ownedResources:true}), "locked");
            assert.equal(await page.evaluate("fixture.vault.sessionExpiresAt"), null);
            await assert.rejects(page.evaluate('fixture.vault.secrets.get("reload-token", {interactive:false})'), /locked/i);
            await page.evaluate(`fixture.vault.unlock({password:${literal(password)}})`);
            assert.equal(await page.evaluate('fixture.vault.secrets.get("reload-token", {interactive:false})'), "session preserved");
        });
    }));
