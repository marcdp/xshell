import assert from "node:assert/strict";
import {once} from "node:events";
import {mkdtemp, readFile, rm} from "node:fs/promises";
import {createServer} from "node:http";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {setTimeout as delay} from "node:timers/promises";
import test from "node:test";

import {chromiumOnly, withChromiumPage} from "./helpers/chromium.mjs";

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

async function setup(page, origin, {reload = false, generation = version, probeExtendedLifetime = false} = {}) {
    const previousDocument = reload ? await page.evaluate("performance.timeOrigin") : null;
    await page.send(reload ? "Page.reload" : "Page.navigate", reload ? {} : {url:origin + "/"});
    await eventually(() => page.evaluate(`document.querySelector("#activity") !== null && performance.timeOrigin !== ${previousDocument}`),
        "Vault document did not load");
    return page.evaluate(`(async () => {
        const {default: Vault} = await import(${literal(`/_assets/xshell/${generation}/services/vault.js`)});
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
        window.fixture = {Vault, vault, signals, inputs:[], lifetime};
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

async function withVaultBrowserFixture(run) {
    // Serve generation-addressed development modules; the .NET bootstrap test separately checks ZIP and development mappings.
    const server = createServer(async (request, response) => {
        if (request.url === "/") {
            response.writeHead(200, {"Content-Type":"text/html"}).end('<!doctype html><button id="activity">Activity</button>');
            return;
        }
        const path = request.url.match(/^\/_assets\/(xshell|x)\/(?:[\w.-]+)\/((?:[\w-]+\/)*[\w-]+\.js)$/u);
        if (!path) return response.writeHead(404).end();
        try {
            const source = await readFile(new URL(path[1] + "/" + path[2], resources));
            response.writeHead(200, {"Content-Type":"text/javascript"}).end(source);
        } catch { response.writeHead(404).end(); }
    });
    const temp = await mkdtemp(join(tmpdir(), "xshell-vault-browser-"));
    const profile = join(temp, "profile");
    try {
        server.listen(0, "127.0.0.1");
        await once(server, "listening");
        const origin = "http://127.0.0.1:" + server.address().port;
        await run({origin, profile});
    } finally {
        server.close();
        await rm(temp, {recursive:true, force:true, maxRetries:3});
    }
}

test("Chromium shares the worker-owned Vault across tabs, not applications, generations or browser restarts", chromiumOnly, async () =>
    withVaultBrowserFixture(async ({origin, profile}) => {
        await withChromiumPage(profile, async a => {
            assert.equal(await setup(a, origin), "uninitialized");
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
                await vault.secrets.set("token", "browser value");
                return vault.status;
            })()`), "unlocked");

            const b = await a.createPage();
            assert.equal(await setup(b, origin), "unlocked");
            assert.equal(await b.evaluate('fixture.vault.secrets.get("token", {interactive:false})'), "browser value");
            await Promise.all([a, b].map(page => page.evaluate("fixture.signals.length = 0")));
            await b.evaluate('fixture.vault.secrets.set("tab-b", {value:2})');
            await a.evaluate('fixture.vault.secrets.set("tab-a", {value:1})');
            for (const page of [a, b]) await eventually(() => page.evaluate(
                'fixture.signals.filter(signal => signal.event === "vault:changed").length === 2'), "No shared mutation notifications");
            assert.equal(await setup(b, origin, {reload:true}), "unlocked");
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
            assert.equal(await setup(b, origin, {reload:true}), "unlocked");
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
                    if (new TextDecoder().decode(params.additionalData).startsWith("xshell-vault:v2:secret:")) {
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
                const {default: OtherGeneration} = await import("/_assets/xshell/2.0.0.dev/services/vault.js");
                return new OtherGeneration({}).ready();
            })()`), /close other application tabs and reload/i);
            assert.equal(await b.evaluate('fixture.vault.secrets.get("token")'), "browser value");

            // Separate application base paths get their own worker and database.
            assert.deepEqual(await b.evaluate(`(async () => {
                const {Vault} = fixture;
                const other = new Vault({config:{app:{basePath:"/other"}}});
                const before = await other.ready();
                await other.initialize({password:${literal(password)}});
                const exists = await other.secrets.has("token");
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
                    if (new TextDecoder().decode(params.additionalData).startsWith("xshell-vault:v2:secret:")) {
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
                await certificates.rename("public", "renamed");
                const info = await certificates.getInfo("renamed");
                const names = (await certificates.list()).map(item => item.name);
                await certificates.remove("renamed");
                return [verified, signature instanceof ArrayBuffer, data.byteLength, info.label, info.size, info.revision, names,
                    "data" in info, "export" in certificates, await certificates.has("renamed")];
            })()`), [true, true, 4, "Browser certificate", 2, 3, ["renamed"], false, false, false]);

            // Install an unlimited session and advance beyond the longest finite duration.
            await b.evaluate(`(async () => {
                await fixture.vault.setSessionMinutes(0);
                await fixture.vault.lock();
                await fixture.vault.unlock({password:${literal(password)}});
            })()`);
            await setTime(60 + 43_201);
            assert.deepEqual(await b.evaluate("[fixture.vault.status, fixture.vault.sessionExpiresAt]"), ["unlocked", null]);
            assert.equal(await b.evaluate('fixture.vault.secrets.get("token", {interactive:false})'), "browser value");
            await b.evaluate("fixture.vault.lock()");
            await assert.rejects(b.evaluate('fixture.vault.secrets.get("token", {interactive:false})'), /locked/i);
            await b.evaluate(`fixture.vault.unlock({password:${literal(password)}})`);
        });

        await withChromiumPage(profile, async page => {
            assert.equal(await setup(page, origin), "locked");
            assert.equal(await page.evaluate("fixture.vault.sessionExpiresAt"), null);
            assert.equal(await page.evaluate("fixture.vault.sessionMinutes"), 0);
            await assert.rejects(page.evaluate('fixture.vault.secrets.get("token", {interactive:false})'), /locked/i);
            assert.deepEqual(await page.evaluate(`(async () => {
                const open = indexedDB.open("xshell-vault", 1);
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
            })()`), [["certificates", "keys", "metadata", "passkeys", "secrets"], [["id", "password", "sessionMinutes", "user", "vaultId", "version"]], 0, 0]);
            await page.evaluate(`fixture.vault.unlock({password:${literal(password)}})`);
            assert.deepEqual(await page.evaluate("[fixture.vault.status, fixture.vault.sessionExpiresAt]"), ["unlocked", null]);
            assert.equal(await page.evaluate('fixture.vault.secrets.get("token")'), "browser value");
            assert.equal(await page.evaluate('fixture.vault.keys.has("signing")'), true);
        });
    }));

test("Chromium extended lifetime keeps the Vault unlocked across a single-tab reload", chromiumOnly, async t =>
    withVaultBrowserFixture(async ({origin, profile}) => {
        let supported;
        await withChromiumPage(profile, async page => {
            assert.equal(await setup(page, origin, {probeExtendedLifetime:true}), "uninitialized");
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
                await fixture.vault.secrets.set("reload-token", "session preserved");
                return fixture.vault.sessionExpiresAt;
            })()`);
            assert.equal(typeof deadline, "string");
            assert.equal(await setup(page, origin, {reload:true}), "unlocked");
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
            assert.equal(await setup(page, origin), "locked");
            assert.equal(await page.evaluate("fixture.vault.sessionExpiresAt"), null);
            await assert.rejects(page.evaluate('fixture.vault.secrets.get("reload-token", {interactive:false})'), /locked/i);
            await page.evaluate(`fixture.vault.unlock({password:${literal(password)}})`);
            assert.equal(await page.evaluate('fixture.vault.secrets.get("reload-token", {interactive:false})'), "session preserved");
        });
    }));
