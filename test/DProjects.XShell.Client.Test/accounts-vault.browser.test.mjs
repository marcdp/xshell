import assert from "node:assert/strict";
import {mkdtemp, readFile, rm} from "node:fs/promises";
import {createServer} from "node:http";
import {createSecureServer} from "node:http2";
import {createHash, X509Certificate} from "node:crypto";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {setTimeout as delay} from "node:timers/promises";
import test from "node:test";
import {chromiumOnly, runInChromium, withChromiumPage} from "./helpers/chromium.mjs";

const resources = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/", import.meta.url);

function holdVaultWrite(method, condition, store = "metadata") {
    // Keep a native write active until the test lets the cancellation reach IndexedDB.
    return `
        const lifecycle = new BroadcastChannel("accounts-vault-test-lifecycle");
        const originalWrite = IDBObjectStore.prototype.${method};
        IDBObjectStore.prototype.${method} = function(value, ...args) {
            const request = originalWrite.call(this, value, ...args);
            if (this.name !== "${store}" || !(${condition})) return request;
            const transaction = this.transaction;
            const abort = transaction.abort.bind(transaction);
            let released = false;
            transaction.abort = () => lifecycle.postMessage("abort-requested");
            lifecycle.onmessage = ({data}) => { if (data === "release") released = true; };
            const keepAlive = () => {
                if (released) abort();
                else this.get("vault").onsuccess = keepAlive;
            };
            keepAlive();
            lifecycle.postMessage("write-active");
            return request;
        };
    `;
}

async function serveVaultAssets(request, response) {
    // Serve native modules through independently versioned framework and Accounts assets.
    const path = new URL(request.url, "http://localhost").pathname;
    if (path === "/accounts-vault-sessions/frame" || path === "/accounts-vault-profile/page" || path === "/accounts-vault-reload/page" ||
        path === "/accounts-vault-connections/page" || path === "/accounts-vault-providers/page") {
        response.writeHead(200, {"Content-Type":"text/html"}).end("<!doctype html>");
        return true;
    }
    if (path.startsWith("/accounts-connection-target/")) {
        if (path.endsWith("/redirect")) {
            response.writeHead(302, {Location:"/accounts-connection-target/unexpected"}).end();
            return true;
        }
        if (path.endsWith("/stream")) {
            response.writeHead(200, {"Content-Type":"text/plain"});
            response.write("first\n");
            const timer = setInterval(() => response.write("more\n"), 100);
            response.on("close", () => clearInterval(timer));
            return true;
        }
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        response.writeHead(200, {"Content-Type":"application/json"}).end(JSON.stringify({
            authorization:request.headers.authorization ?? null, cookie:request.headers.cookie ?? null,
            referer:request.headers.referer ?? null, body:[...Buffer.concat(chunks)]
        }));
        return true;
    }
    if (path === "/accounts-vault-providers/_assets/x-accounts/0.9.0.dev/services/accounts/providers/scenario.js") {
        response.writeHead(200, {"Content-Type":"text/javascript"}).end(`
            export default class ScenarioProvider {
                static optionsSchema = {type:"object", additionalProperties:false, required:["prefix"], properties:{prefix:{const:"Fixture"}}};
                constructor(services, options) {
                    if (!services.has("jsonValidator") || !services.resolve("jsonValidator")) throw new Error("Missing injected service");
                    this.options = options;
                }
                async create({input}) {
                    if (!input) return;
                    return {metadata:{name:input.name, label:this.options.prefix}, provision:async account => {
                        this.retired = account;
                        if (account.update || account.connections.fetch || account.connections.test) throw new Error("Excess authority");
                        if ((await account.getInfo()).id !== account.id) throw new Error("Pending metadata was unavailable");
                        await account.secrets.set("first", input.mode);
                        // The service must drain this write even when the callback never awaits it.
                        void account.secrets.set("unawaited", {value:2});
                        if (input.mode === "failure") throw new Error("synthetic-confidential-provider-diagnostic");
                        if (input.mode === "unawaited-failure") {
                            void account.secrets.set("unawaited", 3, {createOnly:true});
                            void account.secrets.remove("missing", {expectedId:crypto.randomUUID(), expectedRevision:1});
                        }
                        if (input.mode === "pause" || input.mode === "retire") await this.pause(account.id);
                        if (input.mode === "retire") {
                            // Deliberately ignore cancellation until the test releases this Provider.
                            const channel = new BroadcastChannel("accounts-provider-scenario");
                            try {
                                await account.secrets.set("stale", true);
                                channel.postMessage({id:account.id, outcome:"saved"});
                            } catch (error) {
                                channel.postMessage({id:account.id, outcome:error.code});
                            } finally { channel.close(); }
                        }
                    }};
                }
                async manage(account, {input}) {
                    if (input?.update) {
                        const {label, revision, behavior, catchError, detached} = input.update;
                        const update = account.update({label}, {expectedRevision:revision}, behavior);
                        if (detached) {
                            void update.catch(() => {});
                            return "submitted";
                        }
                        if (!catchError) return update;
                        try { await update; } catch (error) { return error.code; }
                        throw new Error("Expected the metadata update to fail");
                    }
                    if (input === "create-connection") {
                        return account.connections.create("required", {realm:"https://example.test/", authType:"httpBearer", authInfo:{token:"fixture"}});
                    }
                    if (input === "catch-connection-conflict") {
                        const connection = await account.connections.getInfo("required");
                        try {
                            await account.connections.update("required", {label:"Changed"},
                                {expectedId:connection.id, expectedRevision:connection.revision + 1});
                        } catch (error) { return error.code; }
                        throw new Error("Expected the Connection update to fail");
                    }
                    if (input === "use-retired") {
                        try { await this.retired.secrets.set("stale", true); }
                        catch (error) { return error.code; }
                        throw new Error("Retired authority was accepted");
                    }
                    if (input === "pause") {
                        await this.pause(account.id);
                        try { await account.secrets.set("canceled", true); } catch {}
                    }
                    if (input === "fail") throw new Error("synthetic-confidential-provider-diagnostic");
                    if (input === "edit") return account.secrets.set("managed", true);
                }
                pause(id) {
                    const channel = new BroadcastChannel("accounts-provider-scenario");
                    channel.postMessage(id);
                    return new Promise(resolve => {
                        channel.onmessage = ({data}) => {
                            if (data !== id) return;
                            channel.close();
                            resolve();
                        };
                    });
                }
            }
        `);
        return true;
    }
    const match = /^\/accounts-vault(?:-[a-z]+)?\/_assets\/(xshell|x-accounts)\/(?:0\.9|1\.0)\.0\.dev\/([\w./-]+\.js)$/u.exec(path);
    if (!match) return false;
    try {
        let source = await readFile(new URL(match[1] + "/" + match[2], resources), "utf8");
        if (mountFixture(path, match, "sessions")) {
            source = `
                const clock = new BroadcastChannel("accounts-vault-test-clock");
                const now = Date.now;
                let offset = 0;
                Date.now = () => now() + offset;
                clock.onmessage = ({data}) => {
                    if (typeof data === "number") { offset = data; clock.postMessage("advanced"); }
                };
            ` + source;
        }
        if (mountFixture(path, match, "lost")) {
            source = source.replace("this.#send(peer, {type:\"result\", id, value});", `
                if (method === "vault.changePassword" || (method === "manage" && args[1]?.edit?.args?.[0] === "lost-resource")) {
                    this.#send(peer, {type:"closed", error:{code:"accounts-worker-disconnected", message:"Lost reply"}});
                } else this.#send(peer, {type:"result", id, value});
            `);
        }
        if (mountFixture(path, match, "outcome")) {
            // Drop the reply only after the Accounts worker has obtained the real HTTP response.
            const reply = 'this.#send(peer, {type:"result", id, value:response, stream:streaming}, streaming ? [response.body] : []);';
            source = source.replace(reply, `
                if (args[2][0].method === "POST") {
                    this.#close(peer, accountsError("accounts-worker-disconnected", "Injected disconnect after HTTP response."));
                } else ${reply}
            `);
        }
        if (mountFixture(path, match, "before")) source = holdVaultWrite("add", 'value.id === "vault"') + source;
        if (mountFixture(path, match, "drain")) source = holdVaultWrite("put", "value.sessionMinutes === 23") + source;
        if (mountFixture(path, match, "resource") || mountFixture(path, match, "providers")) {
            source = holdVaultWrite("add", 'value.name === "hold"', "secrets") + source;
        }
        if (mountFixture(path, match, "providers")) {
            source = "{\n" + holdVaultWrite("put", 'value.label === "Held metadata"', "accounts") + "\n}\n" + source;
        }
        if (path.startsWith("/accounts-vault-after/") && match[1] === "x-accounts" && match[2] === "services/accounts/vault/storage.js") {
            // Pause only after the Accounts storage promise confirms the native initialization commit.
            source = source.replace("return storage.write(names, batch(names, read, write, check, track), signal);", `
                const written = storage.write(names, batch(names, read, write, check, track), signal);
                if (!Array.isArray(names) || names.length !== 6 || names[0] !== "metadata") return written;
                return written.then(async value => {
                    const lifecycle = new BroadcastChannel("accounts-vault-test-lifecycle");
                    await new Promise(resolve => {
                        lifecycle.onmessage = ({data}) => { if (data === "release") resolve(); };
                        lifecycle.postMessage("write-committed");
                    });
                    lifecycle.close();
                    return value;
                });
            `);
        }
        if (mountFixture(path, match, "slowpassword") || mountFixture(path, match, "timeouts")) {
            const delay = path.startsWith("/accounts-vault-slowpassword/") ? 10_300 : 410;
            source = `
                const timing = new BroadcastChannel("accounts-vault-test-timing");
                const derive = SubtleCrypto.prototype.deriveKey;
                let delay = ${delay};
                timing.onmessage = ({data}) => {
                    if (typeof data === "number") { delay = data; timing.postMessage("configured"); }
                };
                SubtleCrypto.prototype.deriveKey = async function(algorithm, ...args) {
                    if (algorithm.name === "PBKDF2") await new Promise(resolve => setTimeout(resolve, delay));
                    return derive.call(this, algorithm, ...args);
                };
            ` + source;
        }
        if (path.startsWith("/accounts-vault-timeouts/") && match[1] === "x-accounts") {
            // Shorten the fixture's deadlines only, keeping the native PBKDF2 work intact.
            if (match[2] === "services/accounts/protocol.js") source = source.replace("TIMEOUT = 10000", "TIMEOUT = 350");
            if (match[2] === "services/accounts/vault/protocol.js") {
                source = source.replace("PASSWORD_REQUEST_TIMEOUT = 120_000", "PASSWORD_REQUEST_TIMEOUT = 2300");
            }
            if (match[2] === "services/accounts/worker.js") {
                source = source.replace("RECONNECT_GRACE = 5000", "RECONNECT_GRACE = 750").replace("this.#send(peer, {type:\"result\", id, value});",
                    'if (value?.name !== "lost-normal-reply") this.#send(peer, {type:"result", id, value});');
            }
        }
        response.writeHead(200, {"Content-Type":"text/javascript"}).end(source);
    } catch { response.writeHead(404).end(); }
    return true;
}

function mountFixture(path, match, mount) {
    // Apply transport and time fixtures only to the designated test workers.
    return path.startsWith("/accounts-vault-" + mount + "/") && match[1] === "x-accounts" && match[2] === "services/accounts/worker.js";
}

test("Accounts Vault initializes and authenticates in the Accounts database without changing Account metadata", {...chromiumOnly, timeout:35000}, async () => {
    await runInChromium(async () => {
        const mount = "/accounts-vault";
        const framework = location.origin + mount + "/_assets/xshell/0.9.0.dev/";
        const {default: Client} = await import(mount + "/_assets/x-accounts/0.9.0.dev/services/accounts/client.js");
        const {indexedDBName} = await import(framework + "utils/storage-names.js");
        const dependencies = {config:{xshell:{assets:{path:"/_assets/xshell/selected"}}},
            resolver:{resolve:() => ({url:framework + "utils/storage-names.js"})}};
        const client = new Client(dependencies);
        const check = (condition, message) => { if (!condition) throw new Error(message); };
        const failed = async work => { try { await work(); return false; } catch { return true; } };
        const name = indexedDBName("accounts", mount);
        const writer = "xshell:accounts-writer:" + name;
        const request = pending => new Promise((resolve, reject) => {
            pending.onsuccess = () => resolve(pending.result);
            pending.onerror = () => reject(pending.error);
        });
        const password = "native Accounts master password";
        try {
            check(client.vault.status === "unknown" && await client.vault.ready() === "uninitialized", "missing Vault status");
            check((await indexedDB.databases()).length === 0, "Vault discovery created storage");
            const account = await client.create({name:"work"});
            const originalAccount = await account.getInfo();
            await client.vault.initialize({password});
            check(client.vault.status === "unlocked" && client.vault.sessionExpiresAt, "Vault did not unlock");
            const db = await request(indexedDB.open(name));
            const meta = () => request(db.transaction("metadata").objectStore("metadata").get("vault"));
            const first = await meta();
            check(first.password.kdf.iterations === 600000 && first.password.wrappedDek.ciphertext.byteLength === 48, "wrong Vault wrapping metadata");
            check(await failed(() => client.vault.initialize({password:"another long password"})), "reinitialization succeeded");
            check((await meta()).vaultId === first.vaultId, "initialization overwrote old metadata");
            const session = client.vault.sessionSignal;
            await client.vault.lock();
            check(session.aborted && client.vault.status === "locked", "lock did not invalidate session");
            check(await failed(() => client.vault.unlock({password:"incorrect"})), "wrong password accepted");
            await client.vault.unlock({password});
            check(client.vault.status === "unlocked", "correct password rejected");
            check(JSON.stringify(await client.getInfo(account.id)) === JSON.stringify(originalAccount), "Vault changed Account metadata");
            db.close();
            client.dispose();
            await navigator.locks.request(writer, {signal:AbortSignal.timeout(8000)}, () => {});
            const reopened = new Client(dependencies);
            try {
                check(await reopened.vault.ready() === "locked" && await reopened.has(account.id), "reopening preserved an unlocked session or lost the Account");
            } finally { reopened.dispose(); }
            check((await indexedDB.databases()).map(x => x.name).join(",") === name, "Vault opened foreign storage");
        } finally { client.dispose(); }
    }, [""], {realTime:true, handleRequest:serveVaultAssets});
});

test("Reload and overlapping tab reconnects preserve one Accounts writer and the original Vault expiration", {...chromiumOnly, timeout:35000}, async () => {
    const server = createServer(async (request, response) => {
        if (!await serveVaultAssets(request, response)) response.writeHead(404).end();
    });
    const temp = await mkdtemp(join(tmpdir(), "xshell-accounts-reload-"));
    try {
        await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
        const mount = "/accounts-vault-reload", url = "http://127.0.0.1:" + server.address().port + mount + "/page";
        const open = `(async () => {
            const mount = "${mount}", framework = location.origin + mount + "/_assets/xshell/0.9.0.dev/";
            const assets = mount + "/_assets/x-accounts/";
            const {default: Client} = await import(assets + "0.9.0.dev/services/accounts/client.js");
            const {indexedDBName} = await import(framework + "utils/storage-names.js");
            window.writer = "xshell:accounts-writer:" + indexedDBName("accounts", mount);
            window.deps = {config:{xshell:{assets:{path:"/_assets/xshell/selected"}}},
                resolver:{resolve:() => ({url:framework + "utils/storage-names.js"})}};
            window.accounts = new Client(deps);
            return [await accounts.vault.ready(), accounts.vault.sessionExpiresAt];
        })()`;
        const waitForPage = async page => {
            const deadline = AbortSignal.timeout(3500);
            while (!await page.evaluate(`location.href === "${url}" && document.readyState === "complete" && !window.accounts`).catch(() => false)) {
                deadline.throwIfAborted();
                await new Promise(resolve => setTimeout(resolve, 20));
            }
        };
        await withChromiumPage(join(temp, "profile"), async a => {
            const b = await a.createPage();
            await Promise.all([a.send("Page.navigate", {url}), b.send("Page.navigate", {url})]);
            await Promise.all([waitForPage(a), waitForPage(b)]);
            assert.deepEqual(await a.evaluate(open), ["uninitialized", null]);
            const expiration = await a.evaluate(`(async () => {
                await accounts.vault.initialize({password:"native Accounts reload password"});
                const account = await accounts.create({name:"reload"});
                await accounts.manage(account.id, {edit:{collection:"secrets", method:"set", args:["token", "reload fixture"]}});
                return accounts.vault.sessionExpiresAt;
            })()`);
            assert.ok(expiration);

            // Reload the only Accounts peer, then admit both pages to the existing session.
            await a.send("Page.reload");
            await waitForPage(a);
            assert.deepEqual(await Promise.all([a.evaluate(open), b.evaluate(open)]), [["unlocked", expiration], ["unlocked", expiration]]);
            assert.equal(await a.evaluate('accounts.getByName("reload").then(account => account.secrets.get("token"))'), "reload fixture");

            // A canceled timeout cannot retire the shared writer while both tabs are editing.
            await new Promise(resolve => setTimeout(resolve, 5250));
            const write = 'accounts.create({name:"overlap"}).then(() => "created", error => error.code)';
            assert.deepEqual((await Promise.all([a.evaluate(write), b.evaluate(write)])).sort(), ["account-name-conflict", "created"]);
            assert.equal(await b.evaluate(`(async () => {
                const {default: Replacement} = await import("${mount}/_assets/x-accounts/1.0.0.dev/services/accounts/client.js");
                const competing = new Replacement(deps);
                try { return await competing.create({name:"competing"}).then(() => "created", error => error.code); }
                finally { competing.dispose(); }
            })()`), "accounts-worker-busy");
            assert.equal(await a.evaluate('navigator.locks.query().then(({held}) => held.filter(lock => lock.name === writer && lock.mode === "exclusive").length)'), 1);
            assert.equal(await b.evaluate("accounts.vault.ready()"), "unlocked");

            await b.evaluate("window.session = accounts.vault.sessionSignal; true");
            await a.evaluate("accounts.vault.lock()");
            assert.deepEqual(await b.evaluate("accounts.vault.ready().then(status => [status, session.aborted])"), ["locked", true]);

            // An unhandled worker error revokes a new session without starting reconnect grace.
            await a.evaluate(`(async () => {
                await accounts.vault.unlock({password:"native Accounts reload password"});
                const generation = accounts.vault.generationSignal;
                window.workerEnded = new Promise(resolve => generation.addEventListener("abort", () => resolve(true), {once:true}));
            })()`);
            const {targetInfos} = await a.browserCommand("Target.getTargets");
            const target = targetInfos.find(({type, url}) => type === "shared_worker" && url.includes("/0.9.0.dev/services/accounts/worker.js"));
            assert.ok(target, "Accounts SharedWorker is missing");
            const worker = await a.attach(target.targetId);
            await worker.evaluate('setTimeout(() => { throw new Error("Injected Accounts worker error"); }, 0); true');
            await a.evaluate("navigator.locks.request(writer, {signal:AbortSignal.timeout(3000)}, () => {})");
            await a.evaluate("workerEnded");
            assert.equal(await a.evaluate("accounts.vault.ready()"), "locked");
        });
    } finally {
        server.close();
        await rm(temp, {recursive:true, force:true, maxRetries:3});
    }
});

test("A pending or invalid hello cannot extend grace or revive a retired Accounts Vault", {...chromiumOnly, timeout:35000}, async () => {
    await runInChromium(async () => {
        const mount = "/accounts-vault-reload", frameworkUrl = location.origin + mount + "/_assets/xshell/0.9.0.dev/";
        const module = mount + "/_assets/x-accounts/0.9.0.dev/services/accounts/";
        const {default: Client} = await import(module + "client.js");
        const {default: WorkerClient} = await import(module + "worker-client.js");
        const {accountsPeerLock, accountsWorkerName, VERSION, writerLockName} = await import(module + "protocol.js");
        const {indexedDBName} = await import(frameworkUrl + "utils/storage-names.js");
        const name = indexedDBName("accounts", mount), writer = writerLockName(name);
        const url = new URL(module + "worker.js", location.href), workerName = accountsWorkerName(name, url);
        const scope = {name, frameworkUrl, profileId:"default"};
        const owner = new Client({config:{xshell:{assets:{path:"/_assets/xshell/selected"}}},
            resolver:{resolve:() => ({url:frameworkUrl + "utils/storage-names.js"})}});
        const invalid = new WorkerClient({...scope, frameworkUrl:frameworkUrl.replace("0.9.0", "1.0.0")}, url, () => {});
        const check = (condition, message) => { if (!condition) throw new Error(message); };
        const release = Promise.withResolvers();
        let pending;
        try {
            await owner.vault.initialize({password:"native Accounts timeout password"});
            pending = new SharedWorker(url, {type:"module", name:workerName, extendedLifetime:true}).port;
            const started = performance.now();
            owner.dispose();
            const error = await invalid.request("vault.ready", []).catch(error => error);
            check(error.code === "accounts-context-invalid", "wrong framework generation was admitted");
            check((await navigator.locks.query()).held.some(lock => lock.name === writer), "failed hello cut the grace period short");

            const retired = await navigator.locks.request(writer, {signal:AbortSignal.timeout(8000)}, () => performance.now());
            check(retired - started >= 4900, "writer retired before the five-second grace elapsed");

            // Send a valid hello on the same pending port after the old writer has released its lease.
            const peerId = crypto.randomUUID();
            const ready = Promise.withResolvers(), result = Promise.withResolvers();
            pending.onmessage = ({data}) => (data.type === "result" ? result : ready).resolve(data);
            void navigator.locks.request(accountsPeerLock(workerName, peerId), () => {
                pending.postMessage({type:"hello", version:VERSION, frameworkUrl, profileId:scope.profileId, peerId});
                return release.promise;
            });
            const admitted = await ready.promise;
            check(admitted.type === "ready" && admitted.vault.status !== "unlocked", "late hello restored the retired session");
            pending.postMessage({type:"request", id:1, method:"vault.ready", args:[]});
            check((await result.promise).value === "locked", "late peer did not require authentication");
        } finally {
            release.resolve();
            pending?.close();
            invalid.dispose();
            owner.dispose();
        }
    }, [""], {realTime:true, handleRequest:serveVaultAssets});
});

test("Accounts Vault synchronizes session settings and locks after password replacement", {...chromiumOnly, timeout:35000}, async () => {
    await runInChromium(async () => {
        const mount = "/accounts-vault-sessions";
        const framework = location.origin + mount + "/_assets/xshell/0.9.0.dev/";
        const module = mount + "/_assets/x-accounts/0.9.0.dev/services/accounts/";
        const {default: Client} = await import(module + "client.js");
        const check = (condition, message) => { if (!condition) throw new Error(message); };
        const failed = async work => { try { await work(); return false; } catch { return true; } };
        const resolver = {resolve:() => ({url:framework + "utils/storage-names.js"})};
        const config = {xshell:{assets:{path:"/_assets/xshell/selected"}}};
        const a = new Client({config, resolver});
        const frame = document.createElement("iframe");
        const loaded = new Promise(resolve => frame.addEventListener("load", resolve, {once:true}));
        frame.src = mount + "/frame";
        document.body.append(frame);
        const clock = new BroadcastChannel("accounts-vault-test-clock");
        const oldPassword = "old Accounts test password", newPassword = "new Accounts test password";
        let b;
        try {
            await loaded;
            const start = new frame.contentWindow.Function("module", "framework",
                "return import(module).then(({default:Client}) => new Client({config:{xshell:{assets:{path:'/_assets/xshell/selected'}}}, resolver:{resolve:()=>({url:framework+'utils/storage-names.js'})}}));");
            b = await start(location.origin + module + "client.js", framework);
            const inFrame = value => frame.contentWindow.JSON.parse(JSON.stringify(value));
            await b.vault.ready();
            await a.vault.initialize({password:oldPassword});
            check(await b.vault.ready() === "unlocked", "second document did not observe the shared session");
            const expiry = a.vault.sessionExpiresAt, session = b.vault.sessionSignal;
            await a.vault.setSessionMinutes(1);
            await b.vault.ready();
            check(b.vault.sessionMinutes === 1 && b.vault.sessionExpiresAt === expiry && !session.aborted, "settings changed the active deadline");

            await a.vault.lock();
            await b.vault.ready();
            check(session.aborted && b.vault.status === "locked", "lock did not propagate");
            check(await failed(() => b.vault.setSessionMinutes(9)), "locked Vault permitted a settings write");
            await b.vault.unlock(inFrame({password:oldPassword}));
            const advanced = new Promise(resolve => { clock.onmessage = ({data}) => { if (data === "advanced") resolve(); }; });
            clock.postMessage(61_000);
            await advanced;
            check(await failed(() => a.vault.setSessionMinutes(2)), "expired session admitted a protected write");
            check(await b.vault.ready() === "locked" && b.vault.sessionMinutes === 1, "expiry changed the persisted setting");

            await b.vault.unlock(inFrame({password:oldPassword}));
            check(await failed(() => b.vault.changePassword(inFrame({currentPassword:"incorrect", newPassword}))), "password change accepted an incorrect password");
            check(await failed(() => b.vault.changePassword(inFrame({currentPassword:oldPassword, newPassword:oldPassword + "\0"}))),
                "password change accepted an equivalent PBKDF2 credential");
            await b.vault.changePassword(inFrame({currentPassword:oldPassword, newPassword}));
            check(await a.vault.ready() === "locked", "password change did not globally lock");
            check(await failed(() => a.vault.unlock({password:oldPassword})), "old password still worked");
            await a.vault.unlock({password:newPassword});
            check(await b.vault.ready() === "unlocked" && b.vault.sessionMinutes === 1, "new password or persisted settings were lost");
        } finally {
            a.dispose();
            b?.dispose();
            clock.close();
            frame.remove();
        }
    }, [""], {realTime:true, handleRequest:serveVaultAssets});
});

test("a lost Accounts password change reply reconciles through a fresh worker session", {...chromiumOnly, timeout:35000}, async () => {
    await runInChromium(async () => {
        const mount = "/accounts-vault-lost", framework = location.origin + mount + "/_assets/xshell/0.9.0.dev/";
        const module = mount + "/_assets/x-accounts/0.9.0.dev/services/accounts/";
        const {default: Client} = await import(module + "client.js");
        const {default: WorkerClient} = await import(module + "worker-client.js");
        const {indexedDBName} = await import(framework + "utils/storage-names.js");
        const client = new Client({config:{xshell:{assets:{path:"/_assets/xshell/selected"}}},
            resolver:{resolve:() => ({url:framework + "utils/storage-names.js"})}});
        const scope = {name:indexedDBName("accounts", mount), frameworkUrl:framework, profileId:"default"};
        const url = new URL(module + "worker.js", location.href);
        let prior, current;
        const observer = new WorkerClient(scope, url, () => {}, {observe:value => { prior = value; }, invalidate() {}});
        const successor = new WorkerClient(scope, url, () => {}, {observe:value => { current = value; }, invalidate() {}});
        const oldPassword = "old Accounts master password", newPassword = "new Accounts master password";
        try {
            await client.create({name:"work"});
            await client.vault.initialize({password:oldPassword});
            await observer.request("vault.ready", []);
            observer.dispose();
            const storage = client.generationSignal, generation = client.vault.generationSignal, session = client.vault.sessionSignal;
            const error = await client.vault.changePassword({currentPassword:oldPassword, newPassword}).catch(error => error);
            if (error?.code !== "accounts-mutation-indeterminate") throw new Error("Missing indeterminate password outcome");
            if (!generation.aborted || !session.aborted || storage.aborted || !await client.getByName("work")) {
                throw new Error("Transport loss invalidated the wrong context.");
            }
            await navigator.locks.request("xshell:accounts-writer:" + scope.name, {signal:AbortSignal.timeout(8000)}, () => {});
            if (await client.vault.ready() !== "locked") throw new Error("Lost acknowledgement retained an unlocked worker");
            await client.vault.unlock({password:newPassword});
            await successor.request("vault.ready", []);
            if (prior.epoch !== current.epoch || prior.instance === current.instance) throw new Error("Fixture did not replace the worker at a matching epoch.");
            const stale = await successor.request("vault.setSessionMinutes", [9], prior).catch(error => error);
            if (!stale?.message.includes("worker generation changed") || client.vault.sessionMinutes === 9) {
                throw new Error("A protected request from a previous worker generation was admitted.");
            }
        } finally { observer.dispose(); successor.dispose(); client.dispose(); }
    }, [""], {realTime:true, handleRequest:serveVaultAssets});
});

test("Accounts Vault binds WebAuthn PRF to Passkey registrations and preserves the DEK on password change", {...chromiumOnly, timeout:35000}, async () => {
    await runInChromium(async () => {
        const mount = "/accounts-vault-passkeys", framework = location.origin + mount + "/_assets/xshell/0.9.0.dev/";
        const module = mount + "/_assets/x-accounts/0.9.0.dev/services/accounts/";
        const {default: Client} = await import(module + "client.js");
        const {decrypt, sameBytes} = await import(module + "vault/crypto.js");
        const {derivePasswordKey} = await import(module + "vault/password-kdf.js");
        const {indexedDBName} = await import(framework + "utils/storage-names.js");
        const check = (condition, message) => { if (!condition) throw new Error(message); };
        const failed = async work => {
            try { await work(); } catch (error) { return error; }
            throw new Error("Vault operation did not reject.");
        };
        let response = "valid", assertions = 0, enrollments = 0, delayed;
        const id = Uint8Array.of(7, 11, 13);
        const authentication = {
            requireSupport() {},
            async create({publicKey, signal}) {
                check(publicKey.authenticatorSelection.userVerification === "required" && publicKey.challenge.length === 32, "weak enrollment request");
                enrollments++;
                if (delayed) {
                    delayed.started.resolve();
                    await new Promise(resolve => signal.addEventListener("abort", resolve, {once:true}));
                }
                return {rawId:id.slice(), prfEnabled:true};
            },
            async get({publicKey}) {
                check(publicKey.userVerification === "required" && publicKey.allowCredentials[0].id.length === id.length, "wrong assertion request");
                assertions++;
                if (response === "rejected") throw new DOMException("Test cancelled", "NotAllowedError");
                if (response === "wrong-id") return {rawId:Uint8Array.of(1, 2, 3), prfOutput:new Uint8Array(32).fill(17)};
                if (response === "missing") return {rawId:id.slice()};
                return {rawId:id.slice(), prfOutput:new Uint8Array(response === "invalid" ? 31 : 32).fill(17)};
            }
        };
        const events = [];
        const client = new Client({config:{xshell:{assets:{path:"/_assets/xshell/selected"}}}, authentication,
            resolver:{resolve:() => ({url:framework + "utils/storage-names.js"})}, bus:{emit:(event, detail) => events.push({event, detail})}});
        const password = "old master credentials", replacement = "replacement credentials";
        const request = pending => new Promise((resolve, reject) => {
            pending.onsuccess = () => resolve(pending.result);
            pending.onerror = () => reject(pending.error);
        });
        let db;
        try {
            await client.vault.initialize({password});
            db = await request(indexedDB.open(indexedDBName("accounts", mount)));
            const meta = () => request(db.transaction("metadata").objectStore("metadata").get("vault"));
            const old = await meta();
            const credential = await client.vault.passkeys.add({id:"test-key", password, label:" Original "});
            check(credential.label === "Original" && credential.revision === 1 && credential.registration.length === 64, "invalid passkey description");
            check(!("credentialId" in credential) && !("wrappedDek" in credential) && !("accountId" in credential), "unsafe passkey projection");
            check(enrollments === 1 && assertions === 1, "enrollment did not request its PRF assertion");
            const preconditions = {expectedRevision:credential.revision, expectedRegistration:credential.registration};
            await client.vault.passkeys.update("test-key", {description:"edited"}, preconditions);
            check((await failed(() => client.vault.passkeys.remove("test-key", preconditions))).code === "vault-passkey-conflict", "stale registration was removed");
            const [current] = await client.vault.passkeys.list();
            check(current.revision === 2 && current.description === "edited" && current.registration === credential.registration, "passkey update lost immutable identity");

            // Cancel enrollment after the browser round trip has started and verify no new row is published.
            delayed = {started:Promise.withResolvers()};
            const interrupted = failed(() => client.vault.passkeys.add({id:"interrupted", password}));
            await delayed.started.promise;
            await client.vault.lock();
            await interrupted;
            delayed = undefined;
            check((await client.vault.passkeys.list()).length === 1, "interrupted enrollment committed");

            for (const mode of ["missing", "invalid", "wrong-id", "rejected"]) {
                response = mode;
                await failed(() => client.vault.unlockWithPasskey({id:"test-key"}));
                check(client.vault.status === "locked", "invalid PRF unlocked the Vault");
            }
            response = "valid";
            await client.vault.unlockWithPasskey();
            check(client.vault.status === "unlocked", "registered PRF did not unlock");
            await failed(() => client.vault.changePassword({currentPassword:"incorrect", newPassword:replacement}));
            await client.vault.changePassword({currentPassword:password, newPassword:replacement});
            const latest = await meta();
            // The test independently unwraps both snapshots to verify that rotation preserved the exact bytes.
            const purpose = "wrapped-dek:password:" + old.vaultId;
            const oldDek = await decrypt(await derivePasswordKey(password, old.password.kdf), old.password.wrappedDek, purpose);
            const newDek = await decrypt(await derivePasswordKey(replacement, latest.password.kdf), latest.password.wrappedDek, purpose);
            try { check(sameBytes(oldDek, newDek), "password change replaced the DEK"); }
            finally { oldDek.fill(0); newDek.fill(0); }
            await client.vault.unlockWithPasskey({id:"test-key"});
            const [retained] = await client.vault.passkeys.list();
            check(retained.registration === credential.registration && retained.lastUsedAt, "password rotation discarded Passkey or usage");
            await client.vault.passkeys.remove("test-key", {expectedRegistration:retained.registration, expectedRevision:retained.revision});
            check((await client.vault.passkeys.list()).length === 0, "passkey removal failed");
            const changes = events.filter(({event}) => event === "accounts:resources-changed");
            check(changes.length === 3 && changes.every(({detail}) => detail.kind === "passkey" &&
                Object.keys(detail).sort().join(",") === "action,kind"), "unexpected passkey events or ownership");
        } finally { db?.close(); client.dispose(); }
    }, [""], {realTime:true, handleRequest:serveVaultAssets});
});

test("Vault clearance serializes reset requests and preserves Account metadata", {...chromiumOnly, timeout:35000}, async () => {
    await runInChromium(async () => {
        const mount = "/accounts-vault-reset", framework = location.origin + mount + "/_assets/xshell/0.9.0.dev/";
        const module = mount + "/_assets/x-accounts/0.9.0.dev/services/accounts/";
        const {default: Client} = await import(module + "client.js");
        const {indexedDBName} = await import(framework + "utils/storage-names.js");
        const config = {xshell:{assets:{path:"/_assets/xshell/selected"}}};
        const resolver = {resolve:() => ({url:framework + "utils/storage-names.js"})};
        const deleting = Promise.withResolvers();
        const a = new Client({config, resolver, bus:{emit(event, detail) {
            if (event === "accounts:reset-changed" && detail.scope === "vault" && detail.phase === "deleting") deleting.resolve();
        }}});
        const peerProgress = [];
        const b = new Client({config, resolver, bus:{emit(event, detail) {
            if (event === "accounts:reset-changed") peerProgress.push(detail);
        }}});
        const check = (condition, message) => { if (!condition) throw new Error(message); };
        const failed = async work => {
            try { await work(); } catch (error) { return error; }
            throw new Error("Reset operation did not reject.");
        };
        const request = pending => new Promise((resolve, reject) => {
            pending.onsuccess = () => resolve(pending.result);
            pending.onerror = () => reject(pending.error);
        });
        const complete = tx => new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = () => reject(tx.error); });
        const stores = ["metadata", "passkeys", "secrets", "keys", "certificates", "connections"];
        const name = indexedDBName("accounts", mount), password = "reset test master password";
        const legacyNames = ["vault","identities"].map(service => indexedDBName(service, mount));
        let db, holding = true;
        try {
            for (const legacy of legacyNames) {
                const open = indexedDB.open(legacy, 1);
                open.onupgradeneeded = () => open.result.createObjectStore("sentinel").put("untouched", 1);
                (await request(open)).close();
            }
            const account = await a.create({name:"preserved", claims:[{type:"test", value:"original"}]});
            const originalAccount = await account.getInfo();
            const handle = await b.get(account.id);
            await b.vault.ready();
            await a.vault.initialize({password});
            await a.vault.lock();
            const generation = a.generationSignal;
            const worker = b.vault.generationSignal;
            for (const options of [{confirm:false}, {confirm:true, extra:true}, null]) {
                check((await failed(() => a.vault.reset(options))).name === "TypeError", "implicit reset authorized");
            }

            db = await request(indexedDB.open(name));
            const seed = db.transaction(stores.slice(1), "readwrite");
            const seeded = complete(seed);
            for (const store of stores.slice(1)) seed.objectStore(store).put({id:"fixture", accountId:account.id});
            await seeded;
            // Keep a native write transaction active across the reset request.
            const native = db.transaction("metadata", "readwrite");
            const nativeDone = complete(native), started = Promise.withResolvers();
            const keepAlive = () => {
                if (holding) native.objectStore("metadata").get("vault").onsuccess = () => { started.resolve(); keepAlive(); };
            };
            keepAlive();
            await started.promise;
            const clearing = a.vault.reset({confirm:true});
            await deleting.promise;
            check(a.vault.resetProgress === "deleting" && !generation.aborted, "Vault-only reset invalidated Accounts");
            check((await failed(() => b.vault.reset({confirm:true}))).code === "vault-reset-busy", "concurrent reset bypassed admission");
            check((await failed(() => b.create({name:"blocked"}))).code === "accounts-worker-busy", "mutation bypassed reset");
            holding = false;
            await nativeDone;
            await clearing;
            check(worker.aborted && !b.generationSignal.aborted && !generation.aborted, "reset invalidated the wrong generations");
            check(JSON.stringify(await handle.getInfo()) === JSON.stringify(originalAccount), "Vault clearance changed Account metadata");
            for (const store of stores) check(await request(db.transaction(store).objectStore(store).count()) === 0, "Vault reset left " + store);
            check(db.version === 1 && await a.vault.ready() === "uninitialized", "Vault reset did not preserve the unified database");
            for (let i = 0; i < 50 && !peerProgress.some(progress => progress.scope === "vault" && progress.phase === "completed"); i++) {
                await new Promise(resolve => setTimeout(resolve, 10));
            }
            check(peerProgress.some(progress => progress.scope === "vault" && progress.phase === "completed"), "peer missed reset completion");

            // Confirm all databases remain present and legacy contents survive Vault clearance.
            const names = (await indexedDB.databases()).map(item => item.name);
            check(names.includes(name) && legacyNames.every(legacy => names.includes(legacy)), "Vault clearance removed an entire database");
            for (const legacy of legacyNames) {
                const connection = await request(indexedDB.open(legacy));
                check(await request(connection.transaction("sentinel").objectStore("sentinel").get(1)) === "untouched", "legacy fixture changed");
                connection.close();
            }
        } finally {
            holding = false;
            db?.close();
            a.dispose();
            b.dispose();
        }
    }, [""], {realTime:true, handleRequest:serveVaultAssets});
});

test("Vault reset can recover damaged metadata through exclusive maintenance without a worker", {...chromiumOnly, timeout:35000}, async () => {
    await runInChromium(async () => {
        const mount = "/accounts-vault-damaged", framework = location.origin + mount + "/_assets/xshell/0.9.0.dev/";
        const {default: Client} = await import(mount + "/_assets/x-accounts/0.9.0.dev/services/accounts/client.js");
        const {indexedDBName} = await import(framework + "utils/storage-names.js");
        const config = {xshell:{assets:{path:"/_assets/xshell/selected"}}};
        const resolver = {resolve:() => ({url:framework + "utils/storage-names.js"})};
        const name = indexedDBName("accounts", mount);
        const writerLock = "xshell:accounts-writer:" + name;
        const request = pending => new Promise((resolve, reject) => {
            pending.onsuccess = () => resolve(pending.result);
            pending.onerror = () => reject(pending.error);
        });
        const a = new Client({config, resolver}), b = new Client({config, resolver});
        const Worker = globalThis.SharedWorker;
        let db;
        try {
            const account = await a.create({name:"preserved"});
            await a.vault.initialize({password:"valid credentials for damaged storage"});
            a.dispose();
            await navigator.locks.request(writerLock, {signal:AbortSignal.timeout(8000)}, () => {});
            db = await request(indexedDB.open(name));
            const tx = db.transaction("metadata", "readwrite");
            const complete = new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = () => reject(tx.error); });
            const store = tx.objectStore("metadata");
            const read = store.get("vault");
            read.onsuccess = () => {
                const record = read.result;
                record.password.kdf.iterations = 10_000_000;
                store.put(record);
            };
            await complete;
            db.close();
            const damaged = await b.vault.ready().catch(error => error);
            if (damaged.code !== "vault-metadata-damaged" || b.vault.status !== "unknown") throw new Error("Invalid KDF parameters were admitted.");
            globalThis.SharedWorker = undefined;
            await b.vault.reset({confirm:true});
            if (!await b.has(account.id)) throw new Error("Maintenance reset removed the Accounts registry.");
            globalThis.SharedWorker = Worker;
            if (await b.vault.ready() !== "uninitialized") throw new Error("Maintenance reset did not clear damaged metadata.");
            globalThis.SharedWorker = undefined;

            // Exercise the incompatible schema in a separate mount with its own database.
            const malformedMount = "/accounts-vault-schema", malformedName = indexedDBName("accounts", malformedMount);
            const malformedResolver = {resolve:() => ({url: location.origin + malformedMount + "/_assets/xshell/0.9.0.dev/utils/storage-names.js"})};
            const {default: MalformedClient} = await import(malformedMount + "/_assets/x-accounts/0.9.0.dev/services/accounts/client.js");
            const malformed = indexedDB.open(malformedName, 1);
            malformed.onupgradeneeded = () => malformed.result.createObjectStore("accounts", {keyPath:"id"}).put({id:"preserved"});
            (await request(malformed)).close();
            const incompatible = new MalformedClient({config, resolver:malformedResolver});
            try {
                const error = await incompatible.vault.reset({confirm:true}).catch(error => error);
                if (error?.code !== "accounts-schema-incompatible") throw new Error("Vault reset reported success on an incompatible layout.");
                const original = await request(indexedDB.open(malformedName));
                try {
                    if (!await request(original.transaction("accounts").objectStore("accounts").get("preserved"))) {
                        throw new Error("Failed Vault reset changed incompatible storage.");
                    }
                } finally { original.close(); }
            } finally { incompatible.dispose(); }
        } finally { globalThis.SharedWorker = Worker; db?.close(); a.dispose(); b.dispose(); }
    }, [""], {realTime:true, handleRequest:serveVaultAssets});
});

test("Chrome tabs share the Accounts Vault and Profile removal retires it before ID reuse", {...chromiumOnly, timeout:35000}, async () => {
    const server = createServer(async (request, response) => {
        if (!await serveVaultAssets(request, response)) response.writeHead(404).end();
    });
    const temp = await mkdtemp(join(tmpdir(), "xshell-accounts-vault-"));
    try {
        await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
        const mount = "/accounts-vault-profile", origin = "http://127.0.0.1:" + server.address().port;
        const setup = async page => {
            await page.send("Page.navigate", {url:origin + mount + "/page"});
            for (let attempt = 0; attempt < 50; attempt++) {
                if (await page.evaluate("location.pathname.endsWith('/page')").catch(() => false)) break;
                await new Promise(resolve => setTimeout(resolve, 20));
            }
            await page.evaluate(`(async () => {
                const framework = location.origin + "${mount}/_assets/xshell/0.9.0.dev/";
                const {default: Client} = await import("${mount}/_assets/x-accounts/0.9.0.dev/services/accounts/client.js");
                const {default: Profiles} = await import(framework + "services/profiles/profiles.js");
                const {default: Bus} = await import(framework + "services/bus.js");
                window.accountsBus = new Bus({}, {});
                const config = {app:{basePath:"${mount}"}, xshell:{assets:{path:"/_assets/xshell/selected"}}};
                const deps = {config, resolver:{resolve:() => ({url:framework + "utils/storage-names.js"})}, bus:accountsBus};
                window.profiles = new Profiles(deps);
                await profiles.init();
                window.openAccounts = current => new Client({...deps, services:{has:name => name === "profiles", resolve:() => ({current})}});
            })()`);
        };
        await withChromiumPage(join(temp, "profile"), async a => {
            const b = await a.createPage();
            await Promise.all([setup(a), setup(b)]);
            await a.evaluate(`(async () => {
                window.profile = await profiles.create({id:"work", label:"Work"});
                window.accounts = openAccounts(profile);
                const account = await accounts.create({name:"owned"});
                await accounts.vault.initialize({password:"native Profile master password"});
                window.writeSecret = (name, value) => accounts.manage(account.id, {edit:{collection:"secrets", method:"set", args:[name,value]}});
                await writeSecret("token", "transient Profile fixture");
            })()`);
            assert.equal(await b.evaluate(`(async () => {
                window.profile = await profiles.get("work");
                window.accounts = openAccounts(profile);
                window.session = accounts.vault.sessionSignal;
                return accounts.vault.ready();
            })()`), "unlocked");
            await b.evaluate("window.session = accounts.vault.sessionSignal; window.worker = accounts.vault.generationSignal; true");
            // Exercise the real editor controller against a Profile that the test document has not itself admitted.
            await b.evaluate(`(async () => {
                const {default: Secret} = await import("${mount}/_assets/x-accounts/0.9.0.dev/pages/preferences/accounts-vault-secret.js");
                const {default: Events} = await import("${mount}/_assets/xshell/0.9.0.dev/services/events.js");
                const owner = await accounts.getByName("owned"), bus = accountsBus;
                const state = {...Secret.state, accountId:owner.id, secretId:(await owner.secrets.getInfo("token")).id};
                const listeners = new Set(), add = bus.addEventListener.bind(bus), remove = bus.removeEventListener.bind(bus);
                bus.addEventListener = (name, listener) => {
                    if (name === "accounts:resources-changed") listeners.add(listener);
                    add(name, listener);
                };
                bus.removeEventListener = (name, listener) => { listeners.delete(listener); remove(name, listener); };
                const started = Promise.withResolvers(), delayed = Promise.withResolvers();
                const editor = window.editor = {state, listeners, started, delayed};
                accounts.get = async () => ({...owner, secrets:{...owner.secrets, async list(options) {
                    const records = await owner.secrets.list(options);
                    if (state.ready) {
                        editor.signal = options.signal;
                        started.resolve();
                        await delayed.promise;
                    }
                    return records;
                }}});
                const controller = Secret.controller({state, page:{}, accounts, bus, events:new Events()});
                await controller.load();
                if (!state.ready || state.editorValue !== "transient Profile fixture") throw new Error("The Secret did not load");
            })()`);
            await a.evaluate('writeSecret("pulse", true)');
            await b.evaluate("editor.started.promise");
            await a.evaluate('profiles.remove("work")');
            assert.deepEqual(await b.evaluate("[session.aborted, worker.aborted, accounts.generationSignal.aborted]"), [true, true, true]);
            assert.deepEqual(await b.evaluate(`(async () => {
                editor.delayed.resolve();
                await new Promise(resolve => setTimeout(resolve, 0));
                return [editor.signal.aborted, editor.listeners.size, editor.state.ready, editor.state.editorValue === ""];
            })()`), [true, 0, false, true]);
            await a.evaluate('profiles.create({id:"work", label:"Replacement"})');
            assert.deepEqual(await b.evaluate(`(async () => {
                const stale = openAccounts(profile);
                const code = await stale.vault.ready().catch(error => error.code);
                stale.dispose();
                const current = window.replacement = openAccounts(await profiles.get("work"));
                return [code, await current.vault.ready(), (await current.list()).length];
            })()`), ["accounts-context-invalid", "uninitialized", 0]);

            // Profile deletion also bypasses grace when the unlocked worker has no admitted peers.
            await b.evaluate(`(async () => {
                await replacement.vault.initialize({password:"native replacement Profile password"});
                replacement.dispose();
            })()`);
            await Promise.all([
                a.evaluate('profiles.remove("work")'),
                b.evaluate(`(async () => {
                    const {indexedDBName} = await import("${mount}/_assets/xshell/0.9.0.dev/utils/storage-names.js");
                    const writer = "xshell:accounts-writer:" + indexedDBName("accounts", "${mount}", "work");
                    await navigator.locks.request(writer, {signal:AbortSignal.timeout(3000)}, () => {});
                })()`)
            ]);
        });
    } finally {
        server.close();
        await rm(temp, {recursive:true, force:true, maxRetries:3});
    }
});

test("Accounts distinguishes Vault initialization cancellation before and after the native commit", {...chromiumOnly, timeout:65000}, async () => {
    await runInChromium(async () => {
        const phase = new URLSearchParams(location.search).get("phase");
        const mount = "/accounts-vault-" + phase;
        const framework = location.origin + mount + "/_assets/xshell/0.9.0.dev/";
        const {default: Client} = await import(mount + "/_assets/x-accounts/0.9.0.dev/services/accounts/client.js");
        const deps = {config:{xshell:{assets:{path:"/_assets/xshell/selected"}}},
            resolver:{resolve:() => ({url:framework + "utils/storage-names.js"})}};
        const a = new Client(deps), b = new Client(deps);
        const control = new BroadcastChannel("accounts-vault-test-lifecycle");
        const intercepted = Promise.withResolvers(), canceled = Promise.withResolvers();
        control.onmessage = ({data}) => {
            if (data === "write-active" || data === "write-committed") intercepted.resolve(data);
            if (data === "abort-requested") canceled.resolve();
        };
        const password = "initialized Vault master password";
        const check = (condition, message) => { if (!condition) throw new Error(message); };
        try {
            await a.vault.ready();
            await b.vault.ready();
            const attempt = a.vault.initialize({password}).then(() => null, error => error);
            const state = await intercepted.promise;
            check(state === (phase === "before" ? "write-active" : "write-committed"), "fixture intercepted the wrong transaction phase");
            const locking = b.vault.lock();
            if (phase === "before") await canceled.promise;
            else await locking;
            control.postMessage("release");
            await locking;
            const error = await attempt;
            check(error !== null, "interrupted initialization falsely resolved");
            if (phase === "before") {
                check(error.code !== "vault-initialization-interrupted" && await b.vault.ready() === "uninitialized",
                    "precommit cancellation was reported as committed");
            } else {
                check(error.code === "vault-initialization-interrupted" && await b.vault.ready() === "locked",
                    "committed initialization did not report a locked Vault");
                const retry = await a.vault.initialize({password:"other master password"}).then(() => null, error => error);
                check(retry?.message.includes("already initialized"), "retry overwrote the committed initialization");
                await b.vault.unlock({password});
                check(await a.vault.ready() === "unlocked", "could not authenticate the preserved initialization");
            }
        } finally {
            control.postMessage("release");
            control.close();
            a.dispose();
            b.dispose();
        }
    }, ["phase=before", "phase=after"], {realTime:true, handleRequest:serveVaultAssets});
});

test("Vault lock revokes access immediately and concurrent locks await protected native settlement", {...chromiumOnly, timeout:35000}, async () => {
    await runInChromium(async () => {
        const mount = "/accounts-vault-drain";
        const framework = location.origin + mount + "/_assets/xshell/0.9.0.dev/";
        const {default: Client} = await import(mount + "/_assets/x-accounts/0.9.0.dev/services/accounts/client.js");
        const deps = {config:{xshell:{assets:{path:"/_assets/xshell/selected"}}},
            resolver:{resolve:() => ({url:framework + "utils/storage-names.js"})}};
        const changed = [];
        const a = new Client({...deps, bus:{emit(event, detail) { changed.push({event, detail}); }}});
        const locksObserved = Promise.withResolvers();
        let revoked = 0;
        const b = new Client({...deps, bus:{emit(event, detail) {
            if (event === "accounts:vault-status-changed" && detail.status === "locked" && ++revoked === 2) locksObserved.resolve();
        }}});
        const control = new BroadcastChannel("accounts-vault-test-lifecycle");
        const active = Promise.withResolvers(), canceled = Promise.withResolvers();
        control.onmessage = ({data}) => {
            if (data === "write-active") active.resolve();
            if (data === "abort-requested") canceled.resolve();
        };
        const check = (condition, message) => { if (!condition) throw new Error(message); };
        try {
            const account = await a.create({name:"still-readable"});
            await a.getInfo(account.id);
            await b.vault.ready();
            await a.vault.initialize({password:"native drain master password"});
            await b.vault.ready();
            const session = a.vault.sessionSignal;
            const mutation = a.vault.setSessionMinutes(23).then(() => null, error => error);
            await active.promise;

            // Both ports observe revocation even though the transaction deliberately remains active.
            let acknowledged = 0;
            const first = b.vault.lock().then(() => acknowledged++);
            const second = a.vault.lock().then(() => acknowledged++);
            await canceled.promise;
            await locksObserved.promise;
            check(session.aborted && b.vault.status === "locked", "lock did not immediately retire the session");
            check((await a.getInfo(account.id)).name === "still-readable", "lock blocked unrelated Account metadata");
            check(acknowledged === 0, "a lock reply preceded transaction settlement");

            control.postMessage("release");
            await Promise.all([first, second]);
            check(acknowledged === 2 && await mutation !== null, "lock did not wait for rollback");
            check(a.vault.sessionMinutes === 60 && !changed.some(({event}) => event === "accounts:vault-settings-changed"),
                "the revoked settings write committed or emitted an event");
            await b.vault.lock();
            check(await b.vault.ready() === "locked", "locking an idle Vault failed");
        } finally {
            control.postMessage("release");
            control.close();
            a.dispose();
            b.dispose();
        }
    }, [""], {realTime:true, handleRequest:serveVaultAssets});
});

test("Accounts password initialization can take longer than the ordinary ten-second deadline", {...chromiumOnly, timeout:35000}, async () => {
    await runInChromium(async () => {
        const mount = "/accounts-vault-slowpassword";
        const framework = location.origin + mount + "/_assets/xshell/0.9.0.dev/";
        const {default: Client} = await import(mount + "/_assets/x-accounts/0.9.0.dev/services/accounts/client.js");
        const client = new Client({config:{xshell:{assets:{path:"/_assets/xshell/selected"}}},
            resolver:{resolve:() => ({url:framework + "utils/storage-names.js"})}});
        try {
            await client.vault.ready();
            const start = performance.now();
            await client.vault.initialize({password:"delayed native master password"});
            if (performance.now() - start <= 10000 || client.vault.status !== "unlocked") {
                throw new Error("The password operation did not succeed beyond the normal deadline.");
            }
        } finally { client.dispose(); }
    }, [""], {realTime:true, handleRequest:serveVaultAssets});
});

test("password deadlines are bounded and ordinary Account mutations keep their shorter deadline", {...chromiumOnly, timeout:35000}, async () => {
    await runInChromium(async () => {
        const mount = "/accounts-vault-timeouts", framework = location.origin + mount + "/_assets/xshell/0.9.0.dev/";
        const {default: Client} = await import(mount + "/_assets/x-accounts/0.9.0.dev/services/accounts/client.js");
        const {indexedDBName} = await import(framework + "utils/storage-names.js");
        const client = new Client({config:{xshell:{assets:{path:"/_assets/xshell/selected"}}},
            resolver:{resolve:() => ({url:framework + "utils/storage-names.js"})}});
        const timing = new BroadcastChannel("accounts-vault-test-timing");
        const password = "bounded initial password", replacement = "bounded replacement password";
        const writer = "xshell:accounts-writer:" + indexedDBName("accounts", mount);
        const check = (condition, message) => { if (!condition) throw new Error(message); };
        const timedOut = error => error?.code === "accounts-mutation-indeterminate" && error.cause?.code === "accounts-worker-timeout";
        try {
            // Each deriver call takes longer than the fixture's ordinary deadline.
            await client.vault.initialize({password});
            await client.vault.lock();
            await client.vault.unlock({password});
            await client.vault.changePassword({currentPassword:password, newPassword:replacement});
            check(await client.vault.ready() === "locked", "slow password replacement did not globally lock");

            let start = performance.now();
            const normal = await client.create({name:"lost-normal-reply"}).catch(error => error);
            check(timedOut(normal) && performance.now() - start < 1700, "normal mutation used the password deadline");
            check(await client.getByName("lost-normal-reply"), "normal mutation did not reconcile after timeout");
            await navigator.locks.request(writer, {signal:AbortSignal.timeout(3000)}, () => {});
            await client.vault.ready();

            // The shortened password deadline still ends a derivation that cannot finish in time.
            const configured = new Promise(resolve => {
                timing.onmessage = ({data}) => { if (data === "configured") resolve(); };
            });
            timing.postMessage(3800);
            await configured;
            start = performance.now();
            const passwordError = await client.vault.unlock({password:replacement}).catch(error => error);
            const duration = performance.now() - start;
            check(timedOut(passwordError) && duration >= 2050 && duration < 3650, "password deadline was not extended and bounded");
            await navigator.locks.request(writer, {signal:AbortSignal.timeout(4000)}, () => {});
            check(await client.vault.ready() === "locked", "canceled unlock established a session later");
        } finally { timing.close(); client.dispose(); }
    }, [""], {realTime:true, handleRequest:serveVaultAssets});
});

test("Accounts isolate encrypted Secrets, Keys and Certificates by Account", {...chromiumOnly, timeout:35000}, async () => {
    await runInChromium(async () => {
        const mount = "/accounts-vault-named";
        const framework = location.origin + mount + "/_assets/xshell/0.9.0.dev/";
        const {default:Client} = await import(mount + "/_assets/x-accounts/0.9.0.dev/services/accounts/client.js");
        const {indexedDBName} = await import(framework + "utils/storage-names.js");
        const events = [];
        const client = new Client({config:{xshell:{assets:{path:"selected"}}},
            resolver:{resolve:() => ({url:framework + "utils/storage-names.js"})}, bus:{emit:(event, detail) => events.push({event, detail})}});
        const check = (condition, message) => { if (!condition) throw new Error(message); };
        const failed = async work => { try { await work(); } catch (error) { return error; } throw new Error("Expected rejection"); };
        const request = pending => new Promise((resolve, reject) => {
            pending.onsuccess = () => resolve(pending.result);
            pending.onerror = () => reject(pending.error);
        });
        try {
            const work = await client.create({name:"work"}), other = await client.create({name:"other"});
            const edit = (account, collection, method, ...args) => client.manage(account.id, {edit:{collection, method, args}});
            await client.vault.initialize({password:"native Accounts resource password"});
            check(!work.secrets.set && !work.keys.create && !work.certificates.import && !work.connections.create, "ordinary mutation");
            await edit(work, "secrets", "set", "shared", {token:"private value"}, {createOnly:true});
            await edit(other, "secrets", "set", "shared", null);
            check((await work.secrets.get("shared")).token === "private value", "Secret value did not round-trip");
            check(await other.secrets.get("shared") === null && await other.secrets.has("shared"), "stored null was lost");
            check(await other.secrets.get("absent") === undefined, "missing Secret returned a value");
            const info = await work.secrets.getInfo("shared");
            check(info.accountId === work.id && info.revision === 1 && !("value" in info), "Secret metadata leaked or lost ownership");
            check((await failed(() => work.secrets.get("shared", {accountId:other.id}))).name === "TypeError", "ownership override");
            check((await failed(() => edit(work, "secrets", "set", "shared", 1, {
                expectedId:info.id, expectedRevision:2}))).code === "vault-resource-conflict", "revision conflict lost");
            const db = await request(indexedDB.open(indexedDBName("accounts", mount)));
            const stored = await request(db.transaction("secrets").objectStore("secrets").get(info.id));
            db.close();
            check(stored.ciphertext instanceof ArrayBuffer && !JSON.stringify(stored).includes("private value"), "plaintext persisted");
            const bytes = new Uint8Array([5, 6, 7, 8]);
            for (const algorithm of ["ECDSA", "Ed25519", "RSA-PSS", "RSASSA-PKCS1-v1_5", "ML-DSA-44", "ML-DSA-65", "ML-DSA-87"]) {
                let key;
                try {
                    key = await edit(work, "keys", "create", "signing", {algorithm,
                        ...(algorithm.startsWith("RSA") && {modulusLength:2048})});
                } catch (error) {
                    if (algorithm.startsWith("ML-DSA") && error.code === "vault-algorithm-unsupported") {
                        check(!await work.keys.has("signing"), "unsupported algorithm committed a record");
                        continue;
                    }
                    throw error;
                }
                const signature = await work.keys.sign("signing", bytes);
                check(key.accountId === work.id && !("privateKey" in key) && await work.keys.verify("signing", bytes, signature), "signature failed");
                check(!await work.keys.verify("signing", new Uint8Array([9]), signature), "invalid signature verified");
                await failed(() => other.keys.sign("signing", bytes));
                await edit(work, "keys", "remove", "signing");
            }
            const certificate = await edit(work, "certificates", "import", "certificate", bytes, {
                type:"public", format:"der", fileName:"certificate.der"});
            check(certificate.accountId === work.id && certificate.size === 4 && !("data" in certificate), "bad Certificate metadata");
            await failed(() => edit(work, "certificates", "import", "invalid", bytes, {
                type:"personal", format:"der", fileName:"../bad.der"}));
            check(events.some(({event, detail}) => event === "accounts:resources-changed" &&
                detail.accountId === work.id && detail.kind === "secret" && Object.keys(detail).length === 3), "resource event missing");
            const cancel = new AbortController();
            cancel.abort();
            check((await failed(() => work.secrets.get("shared", {signal:cancel.signal}))).name === "AbortError", "canceled read");
            await client.vault.lock();
            check((await failed(() => work.secrets.get("shared", {interactive:false}))).code === "authentication-required", "locked resource admitted");
        } finally { client.dispose(); }
    }, [""], {realTime:true, handleRequest:serveVaultAssets});
});


test("Accounts Connections route, test, and stream within the bound Account", {...chromiumOnly, timeout:35000}, async () => {
    const redirects = [];
    const serve = (request, response) => {
        if (request.url === "/accounts-connection-target/unexpected") redirects.push(request.headers.authorization ?? null);
        return serveVaultAssets(request, response);
    };
    await runInChromium(async () => {
        const mount = "/accounts-vault-connections";
        const framework = location.origin + mount + "/_assets/xshell/0.9.0.dev/";
        const {default:Client} = await import(mount + "/_assets/x-accounts/0.9.0.dev/services/accounts/client.js");
        const {default:AuthFetch} = await import(mount + "/_assets/x-accounts/0.9.0.dev/services/auth-fetch.js");
        const config = {xshell:{assets:{path:"selected"}}};
        const resolver = {resolve:resource => ({url:framework + resource.slice("esm:selected/".length)})};
        const client = new Client({config, resolver});
        const authFetch = new AuthFetch({accounts:client, config, resolver});
        const check = (condition, message) => { if (!condition) throw new Error(message); };
        const failed = async work => { try { await work(); } catch (error) { return error; } throw new Error("Expected rejection"); };
        try {
            const work = await client.create({name:"work"}), other = await client.create({name:"other"}), empty = await client.create({name:"empty"});
            const list = client.listConnectionProviders();
            check(list.length === 6 && list.every(provider => provider.optionsSchema && !provider.implementation), "provider discovery while locked");
            list[0].optionsSchema.type = "local";
            check(client.listConnectionProviders()[0].optionsSchema.type === "object", "provider schemas shared by reference");
            await client.vault.initialize({password:"native Accounts connection password"});
            const realm = location.origin + "/accounts-connection-target";
            const save = (account, name, realm, token) => client.manage(account.id, {edit:{collection:"connections", method:"create",
                args:[name, {realm, authType:"httpBearer", authInfo:{token}}]}});
            const base = await save(work, "api", realm, "work-base");
            await save(work, "deep", realm + "/deep", "work-deep");
            await save(other, "api", realm, "other-credential");
            check(!("authInfo" in base) && base.accountId === work.id, "confidential metadata");
            await failed(() => save(work, "invalid", realm, "invalid token"));
            for (const init of [undefined, {connection:undefined}, {connection:null}, {connection:""}]) {
                check((await (await authFetch.fetch(realm + "/echo", init)).json()).authorization === null, "ordinary Fetch used a credential");
            }
            const deep = await (await authFetch.fetch(realm + "/deep/echo", {connection:"work"})).json();
            const parent = await (await authFetch.fetch(realm + "/deeper/echo", {connection:"work"})).json();
            check(deep.authorization === "Bearer work-deep" && parent.authorization === "Bearer work-base", "wrong whole-path selection");
            check((await (await authFetch.fetch(realm + "/deep/echo", {connection:"other"})).json()).authorization === "Bearer other-credential",
                "wrong Account credential");
            check((await failed(() => authFetch.fetch(realm + "/echo", {connection:"empty"}))).code === "connection-not-found", "crossed Account");
            check((await failed(() => authFetch.fetch(realm + "/echo", {connection:"missing:api"}))).code === "account-not-found", "missing Account fallback");
            check((await failed(() => authFetch.fetch(realm + "/echo", {connection:"work:deep"}))).code === "connection-realm-mismatch", "realm mismatch");
            for (const init of [{account:"work"}, {connection:"work:"}, {connection:"Work:api"}, {connection:"work:api:extra"}]) {
                check(await failed(() => authFetch.fetch(realm + "/echo", init)) instanceof TypeError, "accepted an invalid selector");
            }
            await failed(() => work.connections.fetch(realm + "/echo", {connection:"work:api"}));
            await failed(() => work.connections.fetch(realm + "/echo", {headers:{Authorization:"custom"}}));
            await failed(() => work.connections.fetch(realm + "/redirect", {redirect:"follow"}));
            await failed(() => authFetch.fetch(realm + "/redirect", {connection:"work:api"}));
            document.cookie = "isolation=expected; Path=/";
            const native = new Request(realm + "/echo", {method:"POST", credentials:"include", referrer:location.href});
            const response = await authFetch.fetch(native, {connection:"work:api", body:new Uint8Array([0, 5, 255])});
            const echoed = await response.json();
            check(response instanceof Response && echoed.body.join() === "0,5,255" && echoed.cookie === null &&
                echoed.referer === null && echoed.authorization === "Bearer work-base", "transport policy or binary upload failed");

            const tested = await work.connections.test({name:"api", url:realm + "/echo", expectedId:base.id, expectedRevision:base.revision});
            const info = await work.connections.getInfo("api");
            check(tested.status === 200 && tested.statusText === "" && info.lastTestSucceeded && info.lastTestedAt && info.lastUsedAt &&
                info.revision === base.revision, "saved diagnostic metadata");
            const draft = await empty.connections.test({authType:"httpBearer", realm, authInfo:{token:"draft"}});
            check(draft.status === 200 && (await empty.connections.list()).length === 0, "draft became persistent");

            // Replacing credentials invalidates old test preconditions and clears the saved diagnostic.
            await client.manage(work.id, {edit:{collection:"connections", method:"update",
                args:["api", {authInfo:{token:"work-replaced"}}, {expectedId:base.id, expectedRevision:base.revision}]}});
            const stale = await failed(() => work.connections.test({name:"api", url:realm + "/echo",
                expectedId:base.id, expectedRevision:base.revision}));
            const replaced = await work.connections.getInfo("api");
            check(stale.code === "vault-resource-conflict" && replaced.revision === base.revision + 1 &&
                replaced.lastTestedAt === null && replaced.lastTestSucceeded === null, "stale diagnostic survived credential replacement");
            check((await (await authFetch.fetch(realm + "/echo", {connection:"work:api"})).json()).authorization === "Bearer work-replaced",
                "authenticated request used superseded credentials");
            const stop = new AbortController();
            const streamed = await authFetch.fetch(realm + "/stream", {connection:"work", signal:stop.signal});
            const reader = streamed.body.getReader();
            check(new TextDecoder().decode((await reader.read()).value).includes("first"), "stream was buffered or lost");
            stop.abort();
            await failed(async () => { while (!(await reader.read()).done) {} });
            check((await work.connections.list()).length === 2, "canceled stream retired peer");
        } finally { client.dispose(); }
    }, [""], {realTime:true, handleRequest:serve});
    assert.deepEqual(redirects, []);
});

test("Accounts Providers hide reservations, drain provisioning, and revoke stale management authority", {...chromiumOnly, timeout:35000}, async () => {
    await runInChromium(async () => {
        const mount = "/accounts-vault-providers";
        const framework = location.origin + mount + "/_assets/xshell/0.9.0.dev/";
        const module = location.origin + mount + "/_assets/x-accounts/0.9.0.dev/services/accounts/";
        const providerUrl = module + "providers/scenario.js";
        const [{default:Client}, {default:WorkerClient}, {indexedDBName}, {default:Validator}] = await Promise.all([
            import(module + "client.js"), import(module + "worker-client.js"),
            import(framework + "utils/storage-names.js"), import(framework + "services/json-validator.js")
        ]);
        const definition = {label:"Fixture", description:"Synthetic Account Provider", implementation:providerUrl, options:{prefix:"Fixture"}};
        const dependencies = {config:{xshell:{assets:{path:"selected"}, services:{accounts:{options:{providers:{fixture:definition}}}}}},
            resolver:{resolve:ref => ({url:ref.endsWith("storage-names.js") ? framework + "utils/storage-names.js" : providerUrl})},
            jsonValidator:new Validator()};
        let prompts = 0, client;
        const password = "native Accounts provider password";
        const dialog = {async open({href}) {
            if (href !== "page:x:/accounts-unlock") throw new Error("Wrong authentication Page");
            prompts++;
            await client.vault.unlock({password});
        }};
        client = new Client({...dependencies, vaultOptions:{pageUnlock:"page:x:/accounts-unlock"},
            services:{has:name => name === "dialog", resolve:() => dialog}});
        const peer = new Client(dependencies);
        const database = indexedDBName("accounts", mount);
        const port = new WorkerClient({name:database, frameworkUrl:framework, profileId:"default"}, new URL("worker.js", module), () => {}, undefined,
            [{id:"fixture", label:definition.label, description:definition.description, url:providerUrl, options:definition.options}]);
        const channel = new BroadcastChannel("accounts-provider-scenario");
        const lifecycle = new BroadcastChannel("accounts-vault-test-lifecycle");
        const active = () => new Promise(resolve => { channel.onmessage = ({data}) => resolve(data); });
        const check = (condition, message) => { if (!condition) throw new Error(message); };
        const failed = async work => { try { await work(); } catch (error) { return error; } throw new Error("Expected rejection"); };
        const request = pending => new Promise((resolve, reject) => {
            pending.onsuccess = () => resolve(pending.result);
            pending.onerror = () => reject(pending.error);
        });
        try {
            check(client.listProviders().map(row => row.id).join() === "manual,fixture", "provider registrations absent");
            check(!client.listProviders()[1].implementation && !await client.createWithProvider("fixture"), "discovery leaked implementation or canceled create succeeded");
            await client.vault.initialize({password});
            let ready = active();
            const creating = client.createWithProvider("fixture", {name:"pending", mode:"pause"});
            const pendingId = await ready;
            check(!await peer.has(pendingId) && !await peer.get(pendingId) && !await peer.getByName("pending") &&
                !await peer.getInfo(pendingId) && (await peer.list()).length === 0, "pending Account visible");
            await peer.vault.ready();
            check((await failed(() => peer.create({name:"pending"}))).code === "account-name-conflict", "live reservation was removed");
            channel.postMessage(pendingId);
            const account = await creating;
            check(account.id === pendingId && (await account.getInfo()).label === "Fixture" &&
                (await account.secrets.get("unawaited")).value === 2, "published before provisioning settled");
            check(await client.manage(account.id, "use-retired") === "account-management-required", "retired provisioning handle worked");
            check((await failed(() => client.manage(account.id, "edit", {provider:"manual"}))).code === "account-provider-mismatch", "wrong Provider admitted");
            const denied = await failed(() => port.request("resource", [account.id, "secrets.set", ["forged", true, {}]],
                {instance:"fabricated", epoch:1, providerId:"fixture", accountId:account.id, authorized:true}));
            check(denied.code === "account-management-required", "raw worker mutation accepted forged authority");
            check((await failed(() => port.request("update", [account.id, "fixture", {label:"forged"}]))).name === "TypeError", "old metadata command survived");
            await client.manage(account.id, "edit");
            check(await account.secrets.get("managed") === true, "registered management failed");

            // Track all admitted metadata writes and opt out of failure tracking only for the selected write.
            const update = options => client.manage(account.id, {update:options});
            const updated = await update({label:"Changed metadata", revision:1});
            check(updated.label === "Changed metadata" && updated.revision === 2, "required metadata update did not persist");
            const stale = {label:"Stale metadata", revision:1};
            check((await failed(() => update(stale))).code === "account-provider-failed", "uncaught required update failure was ignored");
            check((await failed(() => update({...stale, catchError:true}))).code === "account-conflict", "caught required update failure was ignored");
            const behavior = {bestEffort:true};
            check(await update({...stale, behavior, catchError:true}) === "account-conflict", "explicit best-effort failure ended the workflow");
            for (const invalid of [{bestEffort:"true"}, {...behavior, unknown:true}]) {
                check((await failed(() => update({label:"Invalid behavior", revision:2, behavior:invalid}))).code === "account-provider-failed",
                    "invalid metadata update behavior was accepted");
            }
            const manual = await client.create({name:"manual-metadata"});
            check((await failed(() => client.manage(manual.id, {edit:{method:"update", args:[{label:"Manual edit"}, undefined, behavior]}}))).name === "TypeError",
                "public manual Provider input opted out of required error tracking");

            const held = new Promise(resolve => { lifecycle.onmessage = ({data}) => { if (data === "write-active") resolve(); }; });
            const optional = update({label:"Held metadata", revision:2, detached:true, behavior});
            try {
                await held;
                const early = await Promise.race([optional.then(() => true), new Promise(resolve => setTimeout(() => resolve(false), 50))]);
                check(!early, "workflow returned before a best-effort update settled");
            } finally { lifecycle.postMessage("release"); }
            check(await optional === "submitted" && (await account.getInfo()).label === "Changed metadata",
                "the held and rolled-back best-effort update prevented workflow success");

            await client.manage(account.id, "create-connection");
            check((await failed(() => client.manage(account.id, "catch-connection-conflict"))).code === "vault-resource-conflict",
                "caught Connection update failure was ignored");

            const canceled = new AbortController();
            ready = active();
            const management = failed(() => client.manage(account.id, "pause", {signal:canceled.signal}));
            check(await ready === account.id, "management received wrong Account");
            canceled.abort();
            check((await management).name === "AbortError", "management cancellation ignored");
            channel.postMessage(account.id);
            check(!await account.secrets.has("canceled"), "canceled handle could mutate");

            for (const mode of ["failure", "unawaited-failure"]) {
                const error = await failed(() => client.createWithProvider("fixture", {name:mode, mode}));
                check(error.code === "account-provisioning-failed" && !error.message.includes("synthetic-confidential"), "unsafe failure");
                check(await client.create({name:mode}), "failed workflow left its name reserved");
            }
            const error = await failed(() => client.manage(account.id, "fail"));
            check(error.code === "account-provider-failed" && !error.message.includes("synthetic-confidential"), "Provider exception was exposed");
            await peer.vault.lock();
            await client.manage(account.id, "edit");
            check(prompts === 1 && await account.secrets.get("managed") === true, "Provider could not authenticate through the configured Page");

            ready = active();
            const interrupted = failed(() => client.createWithProvider("fixture", {name:"interrupted", mode:"pause"}));
            const abandonedId = await ready;
            await peer.vault.lock();
            await interrupted;
            const db = await request(indexedDB.open(database));
            try {
                check((await request(db.transaction("accounts").objectStore("accounts").get(abandonedId))).pending &&
                    !await client.has(abandonedId), "locked abandonment became visible or lost its reservation");
                check((await failed(() => client.create({name:"interrupted"}))).code === "account-name-conflict", "abandoned reservation was reused before recovery");
                channel.postMessage(abandonedId);
                await peer.vault.unlock({password});
                const lookup = db.transaction(["accounts", "secrets"]);
                const pending = request(lookup.objectStore("accounts").get(abandonedId));
                const owned = request(lookup.objectStore("secrets").index("accountId").count(abandonedId));
                check(!await pending && await owned === 0 && await client.create({name:"interrupted"}), "safe recovery did not remove all owned rows");
            } finally { db.close(); }
        } finally { port.dispose(); client.dispose(); peer.dispose(); channel.close(); lifecycle.close(); }
    }, [""], {realTime:true, handleRequest:serveVaultAssets});
});

test("Accounts cascade, resource commits, Vault lock and reset preserve native ownership", {...chromiumOnly, timeout:35000}, async () => {
    await runInChromium(async () => {
        const mount = "/accounts-vault-resource";
        const framework = location.origin + mount + "/_assets/xshell/0.9.0.dev/";
        const module = mount + "/_assets/x-accounts/0.9.0.dev/services/accounts/";
        const [{default:Client}, {indexedDBName}] = await Promise.all([import(module + "client.js"), import(framework + "utils/storage-names.js")]);
        const deps = {config:{xshell:{assets:{path:"selected"}}}, resolver:{resolve:() => ({url:framework + "utils/storage-names.js"})}};
        const client = new Client(deps), events = [];
        const peer = new Client({...deps, bus:{emit:(event, detail) => events.push({event, detail})}});
        const lifecycle = new BroadcastChannel("accounts-vault-test-lifecycle");
        const active = Promise.withResolvers(), aborted = Promise.withResolvers();
        lifecycle.onmessage = ({data}) => {
            if (data === "write-active") active.resolve();
            if (data === "abort-requested") aborted.resolve();
        };
        const password = "native Accounts cascade password";
        const request = pending => new Promise((resolve, reject) => {
            pending.onsuccess = () => resolve(pending.result);
            pending.onerror = () => reject(pending.error);
        });
        const check = (condition, message) => { if (!condition) throw new Error(message); };
        const failed = async work => { try { await work(); } catch (error) { return error; } throw new Error("Expected rejection"); };
        const edit = (account, collection, method, ...args) => client.manage(account.id, {edit:{collection, method, args}});
        const stores = ["secrets", "keys", "certificates", "connections"];
        try {
            await client.vault.initialize({password});
            await peer.vault.ready();
            const work = await client.create({name:"work"}), other = await client.create({name:"other"});
            const waiting = failed(() => edit(work, "secrets", "set", "hold", "should roll back"));
            await active.promise;
            let locked = false;
            const locking = peer.vault.lock().then(() => { locked = true; });
            await aborted.promise;
            check(!locked, "Vault lock returned before the resource transaction settled");
            lifecycle.postMessage("release");
            await Promise.all([waiting, locking]);
            check((await failed(() => client.remove(work.id))).code === "account-removal-locked", "removal bypassed locked Vault");
            await peer.vault.unlock({password});
            check(!await work.secrets.has("hold"), "aborted resource committed");

            await edit(work, "secrets", "set", "owned", {test:"data"});
            await edit(work, "keys", "create", "owned", {});
            await edit(work, "certificates", "import", "owned", Uint8Array.of(1, 2), {type:"public", format:"der", fileName:"fixture.der"});
            await edit(work, "connections", "create", "owned", {realm:location.origin + "/owned", authType:"httpBearer", authInfo:{token:"fixture"}});
            await edit(other, "secrets", "set", "owned", "other data");
            check((await failed(() => peer.remove(work.id))).code === "account-has-resources", "restricted deletion removed resources");
            check((await failed(() => peer.remove(work.id, {cascade:true, expectedRevision:2}))).code === "account-conflict", "cascade bypassed CAS");
            const name = indexedDBName("accounts", mount);
            const db = await request(indexedDB.open(name));
            const counts = async id => {
                const trx = db.transaction(["accounts", ...stores]);
                return Promise.all([request(trx.objectStore("accounts").count(id)), ...stores.map(store =>
                    request(trx.objectStore(store).index("accountId").count(id)))]);
            };
            try {
                check((await counts(work.id)).join() === "1,1,1,1,1", "failed cascade changed storage");
                // Authenticate the record name even if a same-origin writer changes the index entry directly.
                const info = await work.secrets.getInfo("owned");
                const damage = db.transaction("secrets", "readwrite").objectStore("secrets");
                const record = await request(damage.get(info.id));
                await request(damage.put({...record, name:"tampered"}));
                await failed(() => work.secrets.has("tampered"));
                await peer.remove(work.id, {cascade:true, expectedRevision:1});
                check((await counts(work.id)).join() === "0,0,0,0,0" && await other.secrets.get("owned") === "other data", "cascade was partial or crossed Accounts");
                for (let i = 0; i < 10; i++) {
                    const owned = await client.create({name:"race-" + i});
                    const outcomes = await Promise.allSettled([
                        edit(owned, "secrets", "set", "race", i),
                        peer.remove(owned.id, {cascade:true})
                    ]);
                    check(outcomes[1].status === "fulfilled" && (await counts(owned.id)).join() === "0,0,0,0,0", "racing insert created an orphan");
                }
            } finally { db.close(); }
            check(events.some(({event, detail}) => event === "accounts:changed" && detail.id === work.id && detail.action === "removed") &&
                stores.every(store => events.some(({event, detail}) => event === "accounts:resources-changed" &&
                    detail.kind === store.slice(0, -1) && detail.action === "removed" && detail.accountId === work.id)), "peer missed committed cascade events");

            const generation = other;
            await peer.vault.reset({confirm:true});
            check(await client.has(other.id) && await client.vault.ready() === "uninitialized", "Vault-only reset removed Account metadata");
            await client.vault.initialize({password});
            check(!await generation.secrets.has("owned"), "Vault-only reset left confidential resources");
            check((await generation.getInfo()).id === other.id && (await indexedDB.databases()).some(entry => entry.name === name),
                "Vault reset removed the Accounts registry or invalidated its handle");
        } finally { lifecycle.postMessage("release"); lifecycle.close(); client.dispose(); peer.dispose(); }
    }, [""], {realTime:true, handleRequest:serveVaultAssets});
});

async function withAccountsHttps(run, handleRequest) {
    // Reuse the pinned HTTP/2 origin for guarded uploads, renewal and diagnostic exchanges.
    const cert = await readFile(new URL("./fixtures/vault-loopback-cert.pem", import.meta.url));
    const key = await readFile(new URL("./fixtures/vault-loopback-key.pem", import.meta.url));
    const pin = createHash("sha256").update(new X509Certificate(cert).publicKey.export({type:"spki", format:"der"})).digest("base64");
    const server = createSecureServer({cert, key, allowHTTP1:true}, async (request, response) => {
        if (!await handleRequest?.(request, response) && !await serveVaultAssets(request, response)) response.writeHead(404).end();
    });
    const temp = await mkdtemp(join(tmpdir(), "xshell-accounts-https-"));
    try {
        await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
        await withChromiumPage(join(temp, "profile"), async page => {
            const origin = "https://127.0.0.1:" + server.address().port;
            // Wait for the loopback document before resolving its module imports.
            const url = origin + "/accounts-vault-connections/page";
            const {errorText} = await page.send("Page.navigate", {url});
            assert.equal(errorText, undefined, "Accounts HTTPS fixture navigation failed");
            for (let i = 0; i < 80 && await page.evaluate("location.href") !== url; i++) await delay(50);
            assert.equal(await page.evaluate("location.href"), url);
            await run(page, origin);
        }, ["--ignore-certificate-errors-spki-list=" + pin]);
    } finally {
        server.close();
        await rm(temp, {recursive:true, force:true, maxRetries:3});
    }
}

test("Accounts Connections transfer a native streaming Request over HTTPS and do not consume a rejected upload", {...chromiumOnly, timeout:35000}, async () => {
    const renewals = [];
    await withAccountsHttps(async page => {
        const mount = "/accounts-vault-connections";
        const result = await page.evaluate(`(async () => {
            const framework = location.origin + "${mount}/_assets/xshell/0.9.0.dev/";
            const {default:Client} = await import("${mount}/_assets/x-accounts/0.9.0.dev/services/accounts/client.js");
            const client = new Client({config:{xshell:{assets:{path:"selected"}}},
                resolver:{resolve:() => ({url:framework + "utils/storage-names.js"})}});
            try {
                const account = await client.create({name:"upload"});
                await client.vault.initialize({password:"native Accounts HTTPS password"});
                const target = location.origin + "/accounts-connection-target/echo";
                const stream = new ReadableStream({start(controller) {
                    controller.enqueue(Uint8Array.of(7, 8));
                    controller.enqueue(Uint8Array.of(9));
                    controller.close();
                }}, {highWaterMark:0});
                const request = new Request(target, {method:"POST", body:stream, duplex:"half"});
                const rejected = await account.connections.fetch(request).catch(error => error.code);
                const consumed = request.bodyUsed;
                await client.manage(account.id, {edit:{collection:"connections", method:"create", args:["upload", {
                    realm:target, authType:"httpBearer", authInfo:{token:"fixture-stream"}
                }]}});
                const sent = await (await account.connections.fetch(request)).json();
                await client.manage(account.id, {edit:{collection:"connections", method:"update", args:["upload", {
                    authInfo:{token:"expired-fixture", expiresAt:"2000-01-01T00:00:00.000Z", refresh:{
                        value:"synthetic-refresh", expiresAt:"2099-01-01T00:00:00.000Z",
                        endpoint:location.origin + "/accounts-connection-target/renew-fixture"
                    }}
                }]}});
                const renewed = await (await account.connections.fetch(target)).json();
                return {rejected, consumed, sent, bodyUsed:request.bodyUsed, renewed:renewed.authorization,
                    revision:(await account.connections.getInfo("upload")).revision};
            } finally { client.dispose(); }
        })()`);
        assert.deepEqual(result, {rejected:"connection-not-found", consumed:false, bodyUsed:true, renewed:"Bearer renewed-fixture", revision:3,
            sent:{authorization:"Bearer fixture-stream", cookie:null, referer:null, body:[7, 8, 9]}});
        assert.deepEqual(renewals, [{method:"POST", authorization:null, body:'{"refreshToken":"synthetic-refresh"}'}]);
    }, async (request, response) => {
        if (request.url !== "/accounts-connection-target/renew-fixture") return false;
        const body = [];
        for await (const chunk of request) body.push(chunk);
        renewals.push({method:request.method, authorization:request.headers.authorization ?? null, body:Buffer.concat(body).toString()});
        response.writeHead(200, {"Content-Type":"application/json"}).end(JSON.stringify({
            tokens:{access:{value:"renewed-fixture", expiresAt:"2099-01-01T00:00:00.000Z"}}
        }));
        return true;
    });
});

async function configureConnectionScenario() {
    // Use public resource handles and the real worker's default Vault and IndexedDB stores.
    const root = "/accounts-vault-connections/_assets/";
    const framework = location.origin + root + "xshell/0.9.0.dev/";
    const {default:Client} = await import(root + "x-accounts/0.9.0.dev/services/accounts/client.js");
    const client = new Client({config:{xshell:{assets:{path:"selected"}}}, resolver:{resolve:() => ({url:framework + "utils/storage-names.js"})}});
    const password = "native Accounts Connection security fixture";
    const account = await client.create({name:"network"});
    await client.vault.initialize({password});
    const target = path => location.origin + "/accounts-connection-target/" + path;
    const edit = (method, ...args) => client.manage(account.id, {edit:{collection:"connections", method, args}});
    const expected = ({id, revision}) => ({expectedId:id, expectedRevision:revision});
    const operations = new Map();
    globalThis.scenario = {client, password, account, target, edit, expected,
        save:(name, path, authType, authInfo) => edit("create", name, {realm:target(path), authType, authInfo}),
        info:name => account.connections.getInfo(name),
        fetch:async (name, path, init) => {
            const response = await account.connections.fetch(target(path), {...init, connection:name});
            return response.status === 204 ? response.status : response.json();
        },
        test:(name, path, record, signal) => account.connections.test({name, url:target(path), ...expected(record)}, signal && {signal}),
        start(path, run) {
            const stop = new AbortController();
            const result = run(stop.signal).then(value => ({value}), error => ({error:{name:error.name, code:error.code, message:error.message}}));
            operations.set(path, {stop, result});
        },
        stop:path => operations.get(path).stop.abort(),
        result:path => operations.get(path).result
    };
}

async function observeConnectionScenario(module) {
    // Pause native responses or writes while leaving admission, credentials and persistence in the real worker.
    const [{default:Connections}, {default:Storage}] = await Promise.all([import(module + "connections/connections.js"), import(module + "storage.js")]);
    const responses = new Map(), finished = new Map();
    const key = url => new URL(url).pathname.split("/").at(-1);
    const event = (map, name) => {
        if (!map.has(name)) map.set(name, Promise.withResolvers());
        return map.get(name);
    };
    const barrier = () => ({entered:Promise.withResolvers(), release:Promise.withResolvers()});
    const probe = globalThis.probe = {
        calls:[], puts:0, writes:0, holdResponse:path => responses.set(path, barrier()),
        response:path => responses.get(path).entered.promise, release:path => responses.get(path).release.resolve(),
        responseSignal:path => responses.get(path).signal,
        finished:path => event(finished, path).promise,
        holdWrite:() => { probe.write = barrier(); },
        holdDigest:() => { probe.digest = barrier(); },
        holdCommit:() => { probe.commit = Promise.withResolvers(); }
    };
    const native = globalThis.fetch;
    globalThis.fetch = async (request, ...args) => {
        const path = request instanceof Request && key(request.url);
        const hold = responses.get(path);
        if (path) probe.calls.push({path, authorization:request.headers.get("authorization")});
        const response = await native(request, ...args);
        if (hold) {
            hold.signal = request.signal;
            hold.entered.resolve(response.status);
            await hold.release.promise;
            responses.delete(path);
        }
        return response;
    };
    const run = Connections.prototype.run;
    Connections.prototype.run = async function(accountId, method, args, ...rest) {
        const path = method === "connections.fetch" || method === "connections.test" ? key(args[0].url) : undefined;
        try { return await run.call(this, accountId, method, args, ...rest); }
        finally { if (path) event(finished, path).resolve(true); }
    };
    const write = Storage.prototype.write;
    Storage.prototype.write = async function(stores, operation, signal) {
        // Delay issuance of one metadata write so another operation can commit first.
        const hold = probe.write;
        if (stores[0] === "connections") probe.writes++;
        if (hold && stores[0] === "connections") {
            probe.write = undefined;
            probe.heldWrite = hold;
            hold.entered.resolve();
            await hold.release.promise;
            probe.writeResumed = !signal.aborted;
        }
        return write.call(this, stores, operation, signal);
    };
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function(value, ...args) {
        const result = put.call(this, value, ...args);
        if (this.name === "connections") {
            probe.puts++;
            if (probe.commit && !probe.commit.settled) {
                // Keep one real transaction active until cancellation or lock aborts it.
                const hold = probe.commit;
                hold.settled = Promise.withResolvers();
                this.transaction.addEventListener("abort", () => hold.settled.resolve("aborted"), {once:true});
                this.transaction.addEventListener("complete", () => hold.settled.resolve("committed"), {once:true});
                const keepAlive = () => { this.get(value.id).onsuccess = keepAlive; };
                keepAlive();
                hold.resolve();
            }
        }
        return result;
    };
    const digest = SubtleCrypto.prototype.digest;
    SubtleCrypto.prototype.digest = async function(algorithm, bytes) {
        const hold = probe.digest;
        if (hold && new TextDecoder().decode(bytes).startsWith("digest-user:fixture:")) {
            probe.digest = undefined;
            probe.heldDigest = hold;
            hold.entered.resolve();
            await hold.release.promise;
        }
        return digest.call(this, algorithm, bytes);
    };
}

async function withConnectionScenario(run, handleRequest) {
    // Attach to the worker owning the same resource handles used by the page.
    await withAccountsHttps(async (page, origin) => {
        const invoke = (target, fn, ...args) => target.evaluate("(" + fn + ")(..." + JSON.stringify(args) + ")");
        await invoke(page, configureConnectionScenario);
        const module = origin + "/accounts-vault-connections/_assets/x-accounts/0.9.0.dev/services/accounts/";
        const {targetInfos} = await page.browserCommand("Target.getTargets");
        const target = targetInfos.find(item => item.type === "shared_worker" && item.url === module + "worker.js");
        assert.ok(target, "Accounts SharedWorker was not started");
        const worker = await page.attach(target.targetId);
        await invoke(worker, observeConnectionScenario, module);
        await run((fn, ...args) => invoke(page, fn, ...args), (fn, ...args) => invoke(worker, fn, ...args));
    }, handleRequest);
}

test("Accounts Connection custom Authorization is confined to the guarded transport", {...chromiumOnly, timeout:35000}, async () => {
    const uploadStarted = Promise.withResolvers();
    let redirected = 0;
    await withConnectionScenario(async (page, worker) => {
        await page(() => scenario.save("custom", "custom", "httpAuthorization", {scheme:"PrivateTokenV2", token:"fixture with spaces"}));
        const result = await page(async () => {
            // Confirm ambient credentials really exist on the target origin before testing the upload.
            document.cookie = "ambient=present; Path=/";
            const ambient = await (await fetch(scenario.target("custom/echo"))).json();
            let tail;
            const stream = new ReadableStream({start(controller) {
                tail = controller;
                controller.enqueue(Uint8Array.of(3, 5));
            }}, {highWaterMark:0});
            const request = new Request(scenario.target("custom/echo"), {method:"POST", body:stream, duplex:"half", credentials:"include"});
            const sending = scenario.account.connections.fetch(request, {connection:"custom"});
            void sending.catch(() => {});
            await fetch(scenario.target("custom/upload-ready"));
            tail.enqueue(Uint8Array.of(8));
            tail.close();
            const uploaded = await (await sending).json();
            return {ambient:ambient.cookie, uploaded, consumed:request.bodyUsed};
        });
        assert.deepEqual(result, {ambient:"ambient=present", consumed:true,
            uploaded:{authorization:"PrivateTokenV2 fixture with spaces", cookie:null, referer:null, body:[3, 5, 8]}});

        // Explicit realm and protected-header rejections must occur before any guarded dispatch.
        const failures = await page(async () => {
            const failed = run => run().then(() => null, error => error.code ?? error.message);
            return Promise.all([
                failed(() => scenario.fetch("custom", "custom-other/echo")),
                failed(() => scenario.fetch("custom", "custom/blocked", {headers:{Authorization:"Other fixture"}})),
                failed(() => scenario.fetch("custom", "custom/redirect", {redirect:"follow"})),
                failed(() => scenario.fetch("custom", "custom/already-cancelled", {signal:AbortSignal.abort()}))
            ]);
        });
        assert.equal(failures[0], "connection-realm-mismatch");
        assert.match(failures[1], /authentication or routing headers/);
        assert.ok(failures[2] && failures[3], "Redirect and cancellation must reject");

        // Cancel after native response headers and verify that the retired request cannot persist usage.
        await page(() => scenario.save("cancel-custom", "cancel-custom", "httpAuthorization", {scheme:"PrivateTokenV2", token:"cancel-fixture"}));
        await worker(() => probe.holdResponse("cancel-headers"));
        await page(() => scenario.start("cancel-custom", signal => scenario.fetch("cancel-custom", "cancel-custom/cancel-headers", {signal})));
        assert.equal(await worker(() => probe.response("cancel-headers")), 200);
        await page(() => scenario.stop("cancel-custom"));
        await worker(async () => {
            const signal = probe.responseSignal("cancel-headers");
            if (!signal.aborted) await new Promise(resolve => signal.addEventListener("abort", resolve, {once:true}));
            probe.release("cancel-headers");
        });
        assert.equal((await page(() => scenario.result("cancel-custom"))).error.name, "AbortError");
        await worker(() => probe.finished("cancel-headers"));
        assert.equal((await page(() => scenario.info("cancel-custom"))).lastUsedAt, null);
        assert.deepEqual(await worker(() => probe.calls), [
            {path:"echo", authorization:"PrivateTokenV2 fixture with spaces"},
            {path:"redirect", authorization:"PrivateTokenV2 fixture with spaces"},
            {path:"cancel-headers", authorization:"PrivateTokenV2 cancel-fixture"}
        ]);
    }, async (request, response) => {
        // The document only closes its upload after the server receives the first bytes.
        if (request.url === "/accounts-connection-target/custom/echo" && request.method === "POST") {
            request.once("data", () => uploadStarted.resolve());
        }
        if (request.url === "/accounts-connection-target/custom/upload-ready") {
            await uploadStarted.promise;
            response.writeHead(204).end();
            return true;
        }
        if (request.url !== "/accounts-connection-target/unexpected") return false;
        redirected++;
        response.writeHead(204).end();
        return true;
    });
    assert.equal(redirected, 0);
});

test("Accounts Connections serialize Bearer renewal, isolate waiters, and retry after a failed predecessor", {...chromiumOnly, timeout:35000}, async () => {
    const now = Date.now() + 60_000, renewalRequests = [];
    const firstExpiry = new Date(now + 60_000).toISOString();
    await withConnectionScenario(async (page, worker) => {
        const primary = await page(async () => {
            const save = name => scenario.save(name, name, "httpBearer", {token:"expired-" + name, expiresAt:"2000-01-01T00:00:00Z",
                refresh:{endpoint:scenario.target("renew-" + name), value:"initial-" + name, expiresAt:"2099-01-01T00:00:00Z"}});
            const first = await save("primary");
            await save("independent");
            return first;
        });
        await worker(now => { Date.now = () => now; probe.holdResponse("renew-primary"); }, now);
        await page(() => scenario.start("first", signal => scenario.fetch("primary", "primary/first", {signal})));
        assert.equal(await worker(() => probe.response("renew-primary")), 401);
        await page(() => {
            for (const path of ["second", "third", "cancelled"]) {
                scenario.start(path, signal => scenario.fetch("primary", "primary/" + path, {signal}));
            }
        });
        // Establish that all three requests reached the same renewal lock before canceling one of them.
        await worker(async id => {
            const deadline = AbortSignal.timeout(5000);
            while ((await navigator.locks.query()).pending.filter(lock => lock.name.endsWith(":" + id)).length !== 3) {
                deadline.throwIfAborted();
                await new Promise(resolve => setTimeout(resolve, 10));
            }
        }, primary.id);
        await page(() => scenario.stop("cancelled"));
        assert.equal((await page(() => scenario.result("cancelled"))).error.name, "AbortError");
        await worker(() => probe.finished("cancelled"));
        assert.equal((await page(() => scenario.fetch("independent", "independent/echo"))).authorization, "Bearer independent-renewed");
        assert.deepEqual(renewalRequests, [
            {path:"renew-primary", authorization:null, body:{refreshToken:"initial-primary"}},
            {path:"renew-independent", authorization:null, body:{refreshToken:"initial-independent"}}
        ]);

        // A failed renewal releases its lock. Both surviving waiters use one committed replacement.
        await worker(() => probe.release("renew-primary"));
        assert.equal((await page(() => scenario.result("first"))).error.code, "connection-authentication-required");
        for (const path of ["second", "third"]) {
            const result = await page(path => scenario.result(path), path);
            assert.equal(result.value?.authorization, "Bearer primary-renewed", JSON.stringify(result.error));
        }
        const saved = await page(() => scenario.info("primary"));
        assert.equal(saved.revision, primary.revision + 1);
        assert.equal(saved.id, primary.id);
        assert.deepEqual((await worker(() => probe.calls)).filter(call => ["first", "second", "third", "cancelled"].includes(call.path))
            .sort((a, b) => a.path.localeCompare(b.path)), [
            {path:"second", authorization:"Bearer primary-renewed"}, {path:"third", authorization:"Bearer primary-renewed"}
        ]);

        // Expire the new access token and prove the replacement refresh value and endpoint were persisted together.
        await worker(now => { Date.now = () => now; }, now + 60_001);
        assert.equal((await page(() => scenario.fetch("primary", "primary/after-rotation"))).authorization, "Bearer primary-rotated");
        assert.equal((await page(() => scenario.info("primary"))).revision, primary.revision + 2);
        assert.deepEqual(renewalRequests.slice(2), [
            {path:"renew-primary", authorization:null, body:{refreshToken:"initial-primary"}},
            {path:"renew-primary", authorization:null, body:{refreshToken:"rotated-refresh"}}
        ]);
    }, async (request, response) => {
        const match = /^\/accounts-connection-target\/(renew-(primary|independent))$/.exec(request.url);
        if (!match) return false;
        const [, path, name] = match;
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        const body = JSON.parse(Buffer.concat(chunks).toString());
        const count = renewalRequests.filter(entry => entry.path === path).length;
        renewalRequests.push({path, authorization:request.headers.authorization ?? null, body});
        if (name === "primary" && count === 0) response.writeHead(401).end();
        else {
            const rotating = name === "primary" && count === 1;
            const access = {value:name + (count > 1 ? "-rotated" : "-renewed"), expiresAt:rotating ? firstExpiry : "2099-01-01T00:00:00Z"};
            const refresh = {value:"rotated-refresh", expiresAt:"2099-01-01T00:00:00Z"};
            response.writeHead(200, {"Content-Type":"application/json"}).end(JSON.stringify({tokens:{access, ...(rotating && {refresh})}}));
        }
        return true;
    });
});

test("Accounts Connection Bearer renewal cannot commit or dispatch after a revision change or retirement", {...chromiumOnly, timeout:35000}, async () => {
    await withConnectionScenario(async (page, worker) => {
        for (const action of ["revise", "replace", "remove", "lock", "account"]) {
            const record = await page(action => scenario.save(action, action, "httpBearer", {token:"expired-" + action,
                expiresAt:"2000-01-01T00:00:00Z", refresh:{endpoint:scenario.target("renew-" + action), value:"refresh-" + action,
                    expiresAt:"2099-01-01T00:00:00Z"}}), action);
            await worker(action => probe.holdResponse("renew-" + action), action);
            await page(action => scenario.start(action, signal => scenario.fetch(action, action + "/interrupted-" + action, {signal})), action);
            assert.equal(await worker(action => probe.response("renew-" + action), action), 200);
            await page(async (action, record) => {
                if (action === "revise") await scenario.edit("update", action, {description:"Edited during renewal"}, scenario.expected(record));
                if (action === "replace") await scenario.edit("update", action, {authInfo:{token:"edited"}}, scenario.expected(record));
                if (action === "remove") await scenario.edit("remove", action, scenario.expected(record));
                if (action === "lock") await scenario.client.vault.lock();
                if (action === "account") await scenario.client.remove(scenario.account.id, {cascade:true});
            }, action, record);
            await worker(action => probe.release("renew-" + action), action);
            const {error} = await page(action => scenario.result(action), action);
            if (action === "revise") assert.equal(error.code, "vault-resource-conflict");
            else if (action === "lock") assert.equal(error.code, "accounts-operation-failed");
            else assert.equal(error.name, "AbortError", action);
            await worker(action => probe.finished("interrupted-" + action), action);
            assert.deepEqual(await worker(() => probe.calls.filter(call => call.path.startsWith("interrupted-"))), []);
            if (action === "lock") await page(() => scenario.client.vault.unlock({password:scenario.password}));
            if (["revise", "replace", "lock"].includes(action)) {
                const current = await page(action => scenario.info(action), action);
                assert.equal(current.revision, record.revision + (action === "lock" ? 0 : 1));
                assert.equal(current.lastUsedAt, null);
                if (action === "replace") assert.equal((await page(() => scenario.fetch("replace", "replace/echo"))).authorization, "Bearer edited");
            }
            if (action === "remove") assert.equal(await page(() => scenario.account.connections.has("remove")), false);
            if (action === "account") assert.equal(await page(() => scenario.client.has(scenario.account.id)), false);
        }
    }, (request, response) => {
        if (!request.url.startsWith("/accounts-connection-target/renew-")) return false;
        request.resume();
        response.writeHead(200, {"Content-Type":"application/json"}).end(JSON.stringify({
            tokens:{access:{value:"late-renewal", expiresAt:"2099-01-01T00:00:00Z"}}
        }));
        return true;
    });
});

test("Accounts Connection Digest rechecks admission between a real challenge and its authenticated retry", {...chromiumOnly, timeout:35000}, async () => {
    await withConnectionScenario(async (page, worker) => {
        for (const action of ["success", "cancel", "replace", "remove", "lock"]) {
            const record = await page(action => scenario.save(action, "digest-" + action, "httpDigest",
                {username:"digest-user", password:"fixture-secret"}), action);
            if (action === "success") {
                assert.equal(await page(() => scenario.fetch("success", "digest-success")), 204);
                const calls = await worker(() => probe.calls.filter(call => call.path === "digest-success"));
                assert.equal(calls.length, 2);
                assert.equal(calls[0].authorization, null);
                assert.match(calls[1].authorization, /^Digest username="digest-user".*algorithm=SHA-256/);
                assert.ok((await page(() => scenario.info("success"))).lastUsedAt);
                continue;
            }
            // Hold the real HA1 digest after the challenge has been accepted but before it can authorize the follow-up.
            await worker(() => probe.holdDigest());
            await page(action => scenario.start(action, signal => scenario.fetch(action, "digest-" + action, {signal})), action);
            await worker(() => (probe.heldDigest ?? probe.digest).entered.promise);
            await page(async (action, record) => {
                if (action === "cancel") scenario.stop(action);
                if (action === "replace") await scenario.edit("update", action, {authInfo:{username:"fresh", password:"fresh-secret"}}, scenario.expected(record));
                if (action === "remove") await scenario.edit("remove", action, scenario.expected(record));
                if (action === "lock") await scenario.client.vault.lock();
            }, action, record);
            await worker(() => { probe.heldDigest.release.resolve(); probe.heldDigest = undefined; });
            const {error} = await page(action => scenario.result(action), action);
            assert.equal(action === "lock" ? error.code : error.name, action === "lock" ? "accounts-operation-failed" : "AbortError", action);
            await worker(action => probe.finished("digest-" + action), action);
            assert.deepEqual(await worker(action => probe.calls.filter(call => call.path === "digest-" + action), action),
                [{path:"digest-" + action, authorization:null}]);
            if (action === "lock") await page(() => scenario.client.vault.unlock({password:scenario.password}));
            if (action === "remove") assert.equal(await page(() => scenario.account.connections.has("remove")), false);
            else assert.equal((await page(action => scenario.info(action), action)).lastUsedAt, null);
        }
    }, (request, response) => {
        if (!request.url.startsWith("/accounts-connection-target/digest-")) return false;
        if (request.headers.authorization) response.writeHead(204).end();
        else response.writeHead(401, {"WWW-Authenticate":'Digest realm="fixture", nonce="fixture-nonce", algorithm=SHA-256, qop="auth"'}).end();
        return true;
    });
});

test("Accounts Connection diagnostics keep the latest completion and reject retired writes", {...chromiumOnly, timeout:35000}, async () => {
    const now = Math.floor(Date.now() / 60_000) * 60_000 + 120_000;
    await withConnectionScenario(async (page, worker) => {
        const saved = await page(() => scenario.save("diagnostic", "diagnostic", "httpBearer", {token:"private-diagnostic-token"}));
        await worker(now => { Date.now = () => now; }, now - 1);
        assert.equal((await page(saved => scenario.test("diagnostic", "diagnostic/seed", saved), saved)).status, 204);
        await worker(now => { Date.now = () => now; probe.holdWrite(); }, now);
        await page(saved => scenario.start("older", signal => scenario.test("diagnostic", "diagnostic/older", saved, signal)), saved);
        await worker(() => (probe.heldWrite ?? probe.write).entered.promise);
        const edited = await page(async saved => {
            await scenario.edit("update", "diagnostic", {description:"Retain this edit"}, scenario.expected(saved));
            return scenario.info("diagnostic");
        }, saved);
        assert.equal(edited.lastTestedAt, new Date(now - 1).toISOString());
        assert.equal(edited.lastTestSucceeded, true);
        await worker(now => { Date.now = () => now; }, now + 1);
        const failed = await page(edited => scenario.test("diagnostic", "diagnostic/newer", edited), edited);
        assert.deepEqual(failed, {status:403, statusText:"", duration:failed.duration});
        assert.ok(Number.isSafeInteger(failed.duration) && failed.duration >= 0);
        await worker(() => probe.heldWrite.release.resolve());
        assert.equal((await page(() => scenario.result("older"))).value.status, 204);
        assert.equal(await worker(() => probe.writeResumed), true, "Older diagnostic must attempt its write within the deadline");
        const current = await page(() => scenario.info("diagnostic"));
        assert.deepEqual(current, {...edited, revision:saved.revision + 1, description:"Retain this edit",
            lastUsedAt:new Date(now + 1).toISOString(), lastTestedAt:new Date(now + 1).toISOString(), lastTestSucceeded:false});

        // A diagnostic already at the server cannot overwrite a result recorded for replacement credentials.
        await worker(() => probe.holdResponse("stale"));
        await page(current => scenario.start("stale", signal => scenario.test("diagnostic", "diagnostic/stale", current, signal)), current);
        assert.equal(await worker(() => probe.response("stale")), 204);
        const replacement = await page(async current => {
            await scenario.edit("update", "diagnostic", {authInfo:{token:"replacement-diagnostic"}}, scenario.expected(current));
            return scenario.info("diagnostic");
        }, current);
        assert.equal(replacement.lastTestedAt, null);
        const stale = await page(current => scenario.test("diagnostic", "diagnostic/precondition", current).catch(error => error.code), current);
        assert.equal(stale, "vault-resource-conflict");
        assert.equal((await page(replacement => scenario.test("diagnostic", "diagnostic/newer", replacement), replacement)).status, 403);
        const latest = await page(() => scenario.info("diagnostic"));
        assert.equal(latest.revision, current.revision + 1);
        assert.equal(latest.lastTestSucceeded, false);
        await worker(() => probe.release("stale"));
        assert.equal((await page(() => scenario.result("stale"))).error.name, "AbortError");
        await worker(() => probe.finished("stale"));
        assert.deepEqual(await page(() => scenario.info("diagnostic")), latest);
        assert.deepEqual(await worker(() => probe.calls.filter(call => call.path === "stale" || call.path === "precondition")), [
            {path:"stale", authorization:"Bearer private-diagnostic-token"}
        ]);

        // Cancel after the native write has submitted a newer successful result, before it commits.
        await worker(now => { Date.now = () => now; probe.holdCommit(); }, now + 2);
        await page(latest => scenario.start("cancel-test", signal => scenario.test("diagnostic", "diagnostic/cancel-test", latest, signal)), latest);
        await worker(() => probe.commit.promise);
        await page(() => scenario.stop("cancel-test"));
        assert.equal((await page(() => scenario.result("cancel-test"))).error.name, "AbortError");
        assert.equal(await worker(() => probe.commit.settled.promise), "aborted");
        await worker(() => probe.finished("cancel-test"));
        assert.deepEqual(await page(() => scenario.info("diagnostic")), latest);
    }, (request, response) => {
        if (!request.url.startsWith("/accounts-connection-target/diagnostic/")) return false;
        if (request.url.endsWith("/newer")) {
            response.writeHead(403, {"X-Private-Detail":"confidential-fixture-header"}).end("confidential-fixture-body");
        } else response.writeHead(204).end();
        return true;
    });
});

test("Accounts Connection usage coalesces concurrent writes and rolls back a pending write on Vault lock", {...chromiumOnly, timeout:35000}, async () => {
    const now = Math.floor(Date.now() / 60_000) * 60_000 + 120_000;
    await withConnectionScenario(async (page, worker) => {
        const saved = await page(() => scenario.save("usage", "usage", "httpBearer", {token:"usage-fixture"}));
        const initialWrites = await worker(() => probe.puts);
        await worker(now => { Date.now = () => now; probe.holdWrite(); }, now);
        await page(() => scenario.start("usage-first", signal => scenario.fetch("usage", "usage/usage-first", {signal})));
        await worker(() => (probe.heldWrite ?? probe.write).entered.promise);
        await worker(now => { Date.now = () => now; }, now + 1);
        assert.equal(await page(() => scenario.fetch("usage", "usage/usage-second")), 204);
        await worker(() => probe.heldWrite.release.resolve());
        assert.equal((await page(() => scenario.result("usage-first"))).value, 204);
        assert.equal(await worker(() => probe.writeResumed), true, "Both usage operations must reach the native write path");
        const recorded = await page(() => scenario.info("usage"));
        assert.deepEqual(recorded, {...saved, lastUsedAt:new Date(now + 1).toISOString()});
        const writes = await worker(now => { Date.now = () => now; return probe.writes; }, now + 2);
        assert.equal(await page(() => scenario.fetch("usage", "usage/same-minute")), 204);
        assert.equal(await worker(() => probe.writes), writes);
        assert.equal(await worker(() => probe.puts), initialWrites + 1);

        // Cancel a transferred response after usage has committed and confirm that the commit survives.
        await worker(now => { Date.now = () => now; }, now + 60_000);
        const stopped = await page(async () => {
            const stop = new AbortController();
            const response = await scenario.account.connections.fetch(scenario.target("usage/stream"), {connection:"usage", signal:stop.signal});
            const reader = response.body.getReader();
            const first = new TextDecoder().decode((await reader.read()).value);
            stop.abort();
            try { while (!(await reader.read()).done) {} }
            catch (error) { return {first, error:error.name}; }
        });
        assert.match(stopped.first, /^first/);
        assert.equal(stopped.error, "AbortError");
        const streamed = {...recorded, lastUsedAt:new Date(now + 60_000).toISOString()};
        assert.deepEqual(await page(() => scenario.info("usage")), streamed);

        // Locking the Vault must roll back an active usage transaction in the next minute.
        await worker(now => { Date.now = () => now; probe.holdCommit(); }, now + 120_000);
        await page(() => scenario.start("usage-lock", signal => scenario.fetch("usage", "usage/usage-lock", {signal})));
        await worker(() => probe.commit.promise);
        await page(() => scenario.client.vault.lock());
        assert.equal((await page(() => scenario.result("usage-lock"))).error.code, "accounts-operation-failed");
        assert.equal(await worker(() => probe.commit.settled.promise), "aborted");
        await page(() => scenario.client.vault.unlock({password:scenario.password}));
        assert.deepEqual(await page(() => scenario.info("usage")), streamed);
    }, (request, response) => {
        if (!request.url.startsWith("/accounts-connection-target/usage/") || request.url.endsWith("/stream")) return false;
        response.writeHead(204).end();
        return true;
    });
});

test("A lost Account resource acknowledgement is indeterminate and the committed revision is not replayed", {...chromiumOnly, timeout:35000}, async () => {
    await runInChromium(async () => {
        const mount = "/accounts-vault-lost";
        const framework = location.origin + mount + "/_assets/xshell/0.9.0.dev/";
        const {default:Client} = await import(mount + "/_assets/x-accounts/0.9.0.dev/services/accounts/client.js");
        const deps = {config:{xshell:{assets:{path:"selected"}}},
            resolver:{resolve:() => ({url:framework + "utils/storage-names.js"})}};
        const writer = new Client(deps), reader = new Client(deps);
        try {
            const account = await writer.create({name:"lost-resource-owner"});
            await writer.vault.initialize({password:"native Accounts lost acknowledgement"});
            await reader.vault.ready();
            const failure = await writer.manage(account.id, {edit:{collection:"secrets", method:"set", args:["lost-resource", true]}})
                .catch(error => error);
            if (failure?.code !== "accounts-mutation-indeterminate") throw new Error("Committed mutation was classified as a rollback.");
            const peer = await reader.get(account.id);
            if (!await peer.secrets.get("lost-resource") || (await peer.secrets.getInfo("lost-resource")).revision !== 1) {
                throw new Error("Lost acknowledgement caused a replay or lost the committed resource.");
            }
        } finally { writer.dispose(); reader.dispose(); }
    }, [""], {realTime:true, handleRequest:serveVaultAssets});
});

test("Closing the provisioning tab abandons its reservation without retiring the surviving worker", {...chromiumOnly, timeout:35000}, async () => {
    const server = createServer(async (request, response) => {
        if (!await serveVaultAssets(request, response)) response.writeHead(404).end();
    });
    const temp = await mkdtemp(join(tmpdir(), "xshell-accounts-provider-tab-"));
    try {
        await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
        await withChromiumPage(join(temp, "profile"), async a => {
            const b = await a.createPage();
            const mount = "/accounts-vault-providers", origin = "http://127.0.0.1:" + server.address().port;
            const setup = async page => {
                await page.send("Page.navigate", {url:origin + mount + "/page"});
                await page.evaluate(`(async () => {
                    const framework = location.origin + "${mount}/_assets/xshell/0.9.0.dev/";
                    const module = location.origin + "${mount}/_assets/x-accounts/0.9.0.dev/services/accounts/";
                    const url = module + "providers/scenario.js";
                    const [{default:Client}, {default:Validator}, {indexedDBName}] = await Promise.all([
                        import(module + "client.js"), import(framework + "services/json-validator.js"), import(framework + "utils/storage-names.js")
                    ]);
                    window.databaseName = indexedDBName("accounts", "${mount}");
                    window.accounts = new Client({config:{xshell:{assets:{path:"selected"}}},
                        resolver:{resolve:reference => ({url:reference.endsWith("storage-names.js") ? framework + "utils/storage-names.js" : url})},
                        options:{providers:{fixture:{label:"Fixture", implementation:url, options:{prefix:"Fixture"}}}},
                        jsonValidator:new Validator()});
                })()`);
            };
            await Promise.all([setup(a), setup(b)]);
            await a.evaluate(`(async () => {
                await accounts.vault.initialize({password:"native Accounts abandoned tab password"});
                window.instance = accounts.vault.generationSignal;
                const channel = new BroadcastChannel("accounts-provider-scenario");
                window.pending = new Promise(resolve => channel.onmessage = ({data}) => { channel.close(); resolve(data); });
            })()`);
            await b.evaluate(`void accounts.createWithProvider("fixture", {name:"abandoned-tab", mode:"pause"}).catch(() => {})`);
            const id = await a.evaluate("pending");
            assert.equal(await a.evaluate(`accounts.has("${id}")`), false);
            await a.browserCommand("Target.closeTarget", {targetId:b.targetId});
            const recovered = await a.evaluate(`(async () => {
                for (let attempt = 0; attempt < 80; attempt++) {
                    const owner = await accounts.create({name:"abandoned-tab"}).catch(error => {
                        if (error.code !== "account-name-conflict") throw error;
                    });
                    if (owner) {
                        const db = await new Promise((resolve, reject) => {
                            const request = indexedDB.open(databaseName);
                            request.onsuccess = () => resolve(request.result);
                            request.onerror = () => reject(request.error);
                        });
                        try {
                            const count = await new Promise((resolve, reject) => {
                                const request = db.transaction("secrets").objectStore("secrets").index("accountId").count("${id}");
                                request.onsuccess = () => resolve(request.result);
                                request.onerror = () => reject(request.error);
                            });
                            return {count, stable:instance === accounts.vault.generationSignal && !instance.aborted};
                        } finally { db.close(); }
                    }
                    await new Promise(resolve => setTimeout(resolve, 20));
                }
            })()`);
            assert.deepEqual(recovered, {count:0, stable:true});
        });
    } finally {
        server.close();
        await rm(temp, {recursive:true, force:true, maxRetries:3});
    }
});

test("A lost authenticated POST acknowledgement reports an indeterminate remote outcome without replay", {...chromiumOnly, timeout:35000}, async () => {
    const received = [], committed = [];
    await runInChromium(async () => {
        const mount = "/accounts-vault-outcome";
        const framework = location.origin + mount + "/_assets/xshell/0.9.0.dev/";
        const {default:Client} = await import(mount + "/_assets/x-accounts/0.9.0.dev/services/accounts/client.js");
        const client = new Client({config:{xshell:{assets:{path:"selected"}}},
            resolver:{resolve:() => ({url:framework + "utils/storage-names.js"})}});
        const rejected = async operation => {
            try { await operation(); } catch (error) { return error; }
            throw new Error("Expected failure");
        };
        const check = (condition, message) => { if (!condition) throw new Error(message); };
        const realm = location.origin + "/accounts-outcome-test";
        try {
            const account = await client.create({name:"remote-outcome"});
            await client.vault.initialize({password:"native Accounts remote outcome password"});
            const connect = (name, realm, authInfo) => client.manage(account.id, {edit:{collection:"connections", method:"create",
                args:[name, {realm, authType:"httpBearer", authInfo}]}});
            await connect("valid", realm, {token:"synthetic-outcome-token"});
            await connect("expired", realm + "/expired", {token:"expired-token", expiresAt:"2000-01-01T00:00:00.000Z"});

            // Explicit worker failures and a native postMessage failure retain their known outcomes.
            const routing = await rejected(() => account.connections.fetch(realm + "/missing", {connection:"missing", method:"POST"}));
            check(routing.code === "connection-not-found", "Worker routing failure lost its code");
            const authentication = await rejected(() => account.connections.fetch(realm + "/expired", {method:"POST"}));
            check(authentication.code === "connection-authentication-required", "Worker authentication failure lost its code");
            const post = MessagePort.prototype.postMessage;
            MessagePort.prototype.postMessage = function(message, ...args) {
                if (message.method === "resource" && message.args?.[2]?.[0]?.url.endsWith("/before")) {
                    throw new DOMException("Fixture refused submission", "DataCloneError");
                }
                return post.call(this, message, ...args);
            };
            try {
                const before = await rejected(() => account.connections.fetch(realm + "/before", {method:"POST"}));
                check(before.name === "DataCloneError" && before.message === "Fixture refused submission", "Pre-submission failure was reclassified");
            } finally { MessagePort.prototype.postMessage = post; }

            const failure = await rejected(() => account.connections.fetch(realm + "/mutation", {method:"POST", body:"synthetic change"}));
            check(failure.code === "connection-outcome-indeterminate" && failure.message.includes("may already have processed"),
                "Lost Fetch reply did not report an indeterminate remote outcome");
            check(!/synthetic|authorization/i.test(failure.message), "Fetch error leaked request data");
            const state = await (await fetch(realm + "/state")).json();
            check(state.length === 1 && state[0] === "synthetic change", "Server effect was lost or replayed");
        } finally { client.dispose(); }
    }, [""], {realTime:true, async handleRequest(request, response) {
        const path = new URL(request.url, "http://localhost").pathname;
        if (path === "/accounts-outcome-test/state") {
            response.writeHead(200, {"Content-Type":"application/json"}).end(JSON.stringify(committed));
            return true;
        }
        if (!path.startsWith("/accounts-outcome-test/")) return serveVaultAssets(request, response);
        received.push({path, method:request.method, authorization:request.headers.authorization});
        if (path !== "/accounts-outcome-test/mutation" || request.method !== "POST" ||
            request.headers.authorization !== "Bearer synthetic-outcome-token") {
            response.writeHead(400).end();
            return true;
        }
        const body = [];
        for await (const chunk of request) body.push(chunk);
        committed.push(Buffer.concat(body).toString());
        response.writeHead(204).end();
        return true;
    }});
    assert.deepEqual(received, [{path:"/accounts-outcome-test/mutation", method:"POST", authorization:"Bearer synthetic-outcome-token"}]);
    assert.deepEqual(committed, ["synthetic change"]);
});

test("Profile removal drains native Accounts writes and retires suspended Providers and Connections", {...chromiumOnly, timeout:35000}, async () => {
    const state = {waiting:0, closed:0, streaming:0, streamClosed:0};
    await runInChromium(async () => {
        const mount = "/accounts-vault-providers";
        const framework = location.origin + mount + "/_assets/xshell/0.9.0.dev/";
        const module = location.origin + mount + "/_assets/x-accounts/0.9.0.dev/services/accounts/";
        const [{default:Client}, {default:Profiles}, {default:Validator}, names, protocol, registry] = await Promise.all([
            import(module + "client.js"), import(framework + "services/profiles/profiles.js"), import(framework + "services/json-validator.js"),
            import(framework + "utils/storage-names.js"), import(module + "protocol.js"), import(framework + "services/profiles/registry.js")
        ]);
        const providerUrl = module + "providers/scenario.js";
        const deps = {config:{app:{basePath:mount}, xshell:{assets:{path:"selected"}}}, bus:{emit() {}},
            resolver:{resolve:ref => ({url:ref.endsWith("storage-names.js") ? framework + "utils/storage-names.js" : providerUrl})}};
        const profiles = new Profiles(deps);
        await profiles.init();
        const profile = await profiles.create({id:"work", label:"Work"});
        const independent = await profiles.create({id:"independent", label:"Independent"});
        const scoped = current => new Client({...deps, services:{has:name => name === "profiles", resolve:() => ({current})},
            jsonValidator:new Validator(), options:{providers:{fixture:{label:"Fixture", implementation:providerUrl, options:{prefix:"Fixture"}}}}});
        const client = scoped(profile), other = scoped(independent), defaults = scoped(profiles.current);
        const database = names.indexedDBName("accounts", mount, profile.id);
        const profileLock = names.profileLifecycleName(mount, profile.id);
        const workerUrl = new URL("worker.js", module);
        const lifecycle = new BroadcastChannel("accounts-vault-test-lifecycle");
        const providers = new BroadcastChannel("accounts-provider-scenario");
        const endpoint = location.origin + "/accounts-profile-network";
        const check = (condition, message) => { if (!condition) throw new Error(message); };
        const bounded = (promise, label) => new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error("Timed out waiting for " + label)), 4500);
            promise.then(value => { clearTimeout(timer); resolve(value); }, error => { clearTimeout(timer); reject(error); });
        });
        const wait = async (probe, label) => {
            const deadline = AbortSignal.timeout(4500);
            while (!await probe()) {
                if (deadline.aborted) throw new Error("Timed out waiting for " + label);
                await new Promise(resolve => setTimeout(resolve, 20));
            }
        };
        const next = (channel, predicate) => new Promise(resolve => {
            const receive = ({data}) => {
                if (!predicate(data)) return;
                channel.removeEventListener("message", receive);
                resolve(data);
            };
            channel.addEventListener("message", receive);
        });
        const rejected = async operation => {
            try { await operation(); } catch (error) { return error; }
            throw new Error("Expected failure");
        };
        let spare, replacement;
        try {
            const account = await client.create({name:"network"});
            await other.create({name:"independent"});
            await defaults.create({name:"default"});
            const password = "native Accounts Profile retirement password";
            await client.vault.initialize({password});
            await client.manage(account.id, {edit:{collection:"connections", method:"create", args:["remote",
                {realm:endpoint, authType:"httpBearer", authInfo:{token:"fixture-profile"}}]}});

            // The real Profile service must respect a native write, including while its abort is draining.
            const active = next(lifecycle, data => data === "write-active");
            const abort = new AbortController();
            const write = rejected(() => client.manage(account.id, {edit:{collection:"secrets", method:"set", args:["hold", true]}},
                {signal:abort.signal}));
            await bounded(active, "native write");
            const locked = () => navigator.locks.query().then(({held}) => held.some(lock => lock.name === profileLock && lock.mode === "shared"));
            check(await locked(), "Native write ran without shared Profile admission");
            check(/in use/.test((await rejected(() => profiles.remove(profile.id))).message), "Removal did not respect an active write");
            const aborting = next(lifecycle, data => data === "abort-requested");
            abort.abort();
            await bounded(aborting, "native abort");
            check(await locked(), "Cancellation released Profile admission before native settlement");
            lifecycle.postMessage("release");
            await bounded(write, "rolled-back write");
            check(!await account.secrets.has("hold"), "Canceled write left a resource");

            // Keep the worker realm alive without admitting another writer or Profile holder.
            spare = new SharedWorker(workerUrl, {type:"module", name:protocol.accountsWorkerName(database, workerUrl), extendedLifetime:true});
            const pendingId = next(providers, data => typeof data === "string");
            const provision = rejected(() => client.createWithProvider("fixture", {name:"pending", mode:"retire"}));
            const id = await bounded(pendingId, "suspended Provider");
            check(!await client.has(id), "Suspended reservation became visible");
            const response = await bounded(account.connections.fetch(endpoint + "/stream"), "stream headers");
            const reader = response.body.getReader();
            check(new TextDecoder().decode((await bounded(reader.read(), "stream chunk")).value) === "first", "Stream failed before retirement");
            const stream = rejected(() => reader.read());
            const request = rejected(() => account.connections.fetch(endpoint + "/wait", {method:"POST", body:"synthetic wait"}));
            const remote = () => fetch(endpoint + "/state").then(response => response.json());
            await wait(async () => (await remote()).waiting === 1, "suspended HTTP request");
            check(!await locked(), "A Provider, request, or stream retained the Profile lifecycle lock");

            // Complete real storage cleanup while the Provider and server are still waiting.
            await bounded(profiles.remove(profile.id), "Profile removal");
            check(client.generationSignal.aborted && !(await indexedDB.databases()).some(entry => entry.name === database),
                "Profile removal left old Accounts admission or storage");
            const [providerFailure, requestFailure, streamFailure] = await bounded(Promise.all([provision, request, stream]), "retired operations");
            check(providerFailure.code && requestFailure.code === "connection-outcome-indeterminate" &&
                streamFailure.name === "AbortError", "Profile retirement produced incorrect operation outcomes");
            await wait(async () => {
                const result = await remote();
                return result.closed === 1 && result.streamClosed === 1;
            }, "remote connection closure");

            const current = await profiles.create({id:profile.id, label:"Fresh incarnation"});
            check(registry.profileIncarnation(current) !== registry.profileIncarnation(profile), "Profile incarnation was reused");
            const attempted = next(providers, data => data?.id === id);
            providers.postMessage(id);
            check((await bounded(attempted, "stale Provider handle")).outcome === "account-management-required",
                "Stale Provider handle kept mutation authority");
            check(!(await indexedDB.databases()).some(entry => entry.name === database), "Stale Provider reopened the deleted database");
            replacement = scoped(current);
            check((await replacement.list()).length === 0 && !await replacement.has(id), "Replacement inherited the pending Account");
            await replacement.create({name:"pending"});
            await replacement.vault.initialize({password});
            const fresh = await replacement.getByName("pending");
            check(fresh.id !== id && (await fresh.secrets.list()).length === 0, "Replacement inherited a stale resource");
            check((await other.list())[0]?.name === "independent" && (await defaults.list())[0]?.name === "default",
                "Accounts maintenance affected another Profile");
        } finally {
            lifecycle.postMessage("release");
            lifecycle.close();
            providers.close();
            spare?.port.close();
            replacement?.dispose();
            client.dispose();
            other.dispose();
            defaults.dispose();
            profiles.dispose();
        }
    }, [""], {realTime:true, async handleRequest(request, response) {
        const path = new URL(request.url, "http://localhost").pathname;
        if (path === "/accounts-profile-network/state") {
            response.writeHead(200, {"Content-Type":"application/json"}).end(JSON.stringify(state));
            return true;
        }
        if (!path.startsWith("/accounts-profile-network/")) return serveVaultAssets(request, response);
        if (request.headers.authorization !== "Bearer fixture-profile") {
            response.writeHead(401).end();
            return true;
        }
        if (path.endsWith("/stream")) {
            state.streaming++;
            response.once("close", () => { state.streamClosed++; });
            response.writeHead(200, {"Content-Type":"text/plain"});
            response.write("first");
        } else {
            for await (const _chunk of request) { /* Receive the entire upload while withholding the response. */ }
            state.waiting++;
            response.once("close", () => { state.closed++; });
        }
        return true;
    }});
    assert.deepEqual(state, {waiting:1, closed:1, streaming:1, streamClosed:1});
});
