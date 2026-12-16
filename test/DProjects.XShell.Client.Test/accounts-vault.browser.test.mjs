import assert from "node:assert/strict";
import {mkdtemp, readFile, rm} from "node:fs/promises";
import {createServer} from "node:http";
import {tmpdir} from "node:os";
import {join} from "node:path";
import test from "node:test";
import {chromiumOnly, runInChromium, withChromiumPage} from "./helpers/chromium.mjs";

const resources = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/", import.meta.url);

async function serveVaultAssets(request, response) {
    // Serve native modules through independently versioned framework and Accounts assets.
    const path = new URL(request.url, "http://localhost").pathname;
    if (path === "/accounts-vault-sessions/frame" || path === "/accounts-vault-profile/page") {
        response.writeHead(200, {"Content-Type":"text/html"}).end("<!doctype html>");
        return true;
    }
    const match = /^\/accounts-vault(?:-[a-z]+)?\/_assets\/(xshell|x-accounts)\/0\.9\.0\.dev\/([\w/-]+\.js)$/u.exec(path);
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
                if (method === "vault.changePassword") {
                    this.#send(peer, {type:"closed", error:{code:"accounts-worker-disconnected", message:"Lost reply"}});
                } else this.#send(peer, {type:"result", id, value});
            `);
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
            const account = await client.create("manual", {name:"work"});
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
            check(JSON.stringify(await client.getInfo(account.id)) === JSON.stringify(account), "Vault changed Account metadata");
            db.close();
            client.dispose();
            await navigator.locks.request(writer, {signal:AbortSignal.timeout(3000)}, () => {});
            const reopened = new Client(dependencies);
            try {
                check(await reopened.vault.ready() === "locked" && await reopened.has(account.id), "reopening preserved an unlocked session or lost the Account");
            } finally { reopened.dispose(); }
            check((await indexedDB.databases()).map(x => x.name).join(",") === name, "Vault opened foreign storage");
        } finally { client.dispose(); }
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
            await client.create("manual", {name:"work"});
            await client.vault.initialize({password:oldPassword});
            await observer.request("vault.ready", []);
            observer.dispose();
            const storage = client.generationSignal, generation = client.vault.generationSignal, session = client.vault.sessionSignal;
            const error = await client.vault.changePassword({currentPassword:oldPassword, newPassword}).catch(error => error);
            if (error?.code !== "accounts-mutation-indeterminate") throw new Error("Missing indeterminate password outcome");
            if (!generation.aborted || !session.aborted || storage.aborted || !await client.getByName("work")) {
                throw new Error("Transport loss invalidated the wrong context.");
            }
            await navigator.locks.request("xshell:accounts-writer:" + scope.name, {signal:AbortSignal.timeout(3000)}, () => {});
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

test("Accounts distinguishes Vault clearance from full deletion and serializes both reset scopes", {...chromiumOnly, timeout:35000}, async () => {
    await runInChromium(async () => {
        const mount = "/accounts-vault-reset", framework = location.origin + mount + "/_assets/xshell/0.9.0.dev/";
        const module = mount + "/_assets/x-accounts/0.9.0.dev/services/accounts/";
        const {default: Client} = await import(module + "client.js");
        const {indexedDBName} = await import(framework + "utils/storage-names.js");
        const config = {xshell:{assets:{path:"/_assets/xshell/selected"}}};
        const resolver = {resolve:() => ({url:framework + "utils/storage-names.js"})};
        const deleting = Promise.withResolvers(), blocked = Promise.withResolvers();
        const a = new Client({config, resolver, bus:{emit(event, detail) {
            if (event === "accounts:reset-changed" && detail.scope === "vault" && detail.phase === "deleting") deleting.resolve();
            if (event === "accounts:reset-changed" && detail.scope === "accounts" && detail.phase === "blocked") blocked.resolve();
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
            const account = await a.create("manual", {name:"preserved", claims:[{type:"test", value:"original"}]});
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
            check((await failed(() => b.reset({confirm:true}))).code === "vault-reset-busy", "concurrent reset bypassed admission");
            check((await failed(() => b.create("manual", {name:"blocked"}))).code === "accounts-worker-busy", "mutation bypassed reset");
            holding = false;
            await nativeDone;
            await clearing;
            check(worker.aborted && !b.generationSignal.aborted && !generation.aborted, "reset invalidated the wrong generations");
            check(JSON.stringify(await handle.getInfo()) === JSON.stringify(account), "Vault clearance changed Account metadata");
            for (const store of stores) check(await request(db.transaction(store).objectStore(store).count()) === 0, "Vault reset left " + store);
            check(db.version === 1 && await a.vault.ready() === "uninitialized", "Vault reset did not preserve the unified database");
            for (let i = 0; i < 50 && !peerProgress.some(progress => progress.scope === "vault" && progress.phase === "completed"); i++) {
                await new Promise(resolve => setTimeout(resolve, 10));
            }
            check(peerProgress.some(progress => progress.scope === "vault" && progress.phase === "completed"), "peer missed reset completion");

            // A noncooperating IndexedDB client keeps full deletion pending and the old Account handle stale.
            let completed = false;
            const removing = a.reset({confirm:true}).then(() => { completed = true; });
            await blocked.promise;
            check(!completed && generation.aborted && b.generationSignal.aborted, "blocked deletion reported success or left metadata active");
            check((await failed(() => handle.getInfo())).code === "accounts-context-invalid", "old handle survived full reset");
            db.close();
            await removing;
            const names = (await indexedDB.databases()).map(item => item.name);
            check(!names.includes(name) && legacyNames.every(legacy => names.includes(legacy)), "full reset removed foreign storage or kept Accounts");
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
        const a = new Client({config, resolver}), b = new Client({config, resolver}), offline = new Client({config, resolver});
        const Worker = globalThis.SharedWorker;
        let db;
        try {
            const account = await a.create("manual", {name:"preserved"});
            await a.vault.initialize({password:"valid credentials for damaged storage"});
            a.dispose();
            await navigator.locks.request(writerLock, {signal:AbortSignal.timeout(3000)}, () => {});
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
            await offline.reset({confirm:true});
            if ((await indexedDB.databases()).some(database => database.name === name)) throw new Error("Offline full reset left Accounts storage.");

            const malformed = indexedDB.open(name, 1);
            malformed.onupgradeneeded = () => malformed.result.createObjectStore("accounts", {keyPath:"id"}).put({id:"preserved"});
            (await request(malformed)).close();
            const incompatible = new Client({config, resolver});
            try {
                const error = await incompatible.vault.reset({confirm:true}).catch(error => error);
                if (error?.code !== "accounts-schema-incompatible") throw new Error("Vault reset reported success on an incompatible layout.");
                const original = await request(indexedDB.open(name));
                try {
                    if (!await request(original.transaction("accounts").objectStore("accounts").get("preserved"))) {
                        throw new Error("Failed Vault reset changed incompatible storage.");
                    }
                } finally { original.close(); }
            } finally { incompatible.dispose(); }
        } finally { globalThis.SharedWorker = Worker; db?.close(); a.dispose(); b.dispose(); offline.dispose(); }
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
                const config = {app:{basePath:"${mount}"}, xshell:{assets:{path:"/_assets/xshell/selected"}}};
                const deps = {config, resolver:{resolve:() => ({url:framework + "utils/storage-names.js"})}, bus:{emit() {}}};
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
                await accounts.create("manual", {name:"owned"});
                await accounts.vault.initialize({password:"native Profile master password"});
            })()`);
            assert.equal(await b.evaluate(`(async () => {
                window.profile = await profiles.get("work");
                window.accounts = openAccounts(profile);
                window.session = accounts.vault.sessionSignal;
                return accounts.vault.ready();
            })()`), "unlocked");
            await b.evaluate("window.session = accounts.vault.sessionSignal; window.worker = accounts.vault.generationSignal; true");
            await a.evaluate('profiles.remove("work")');
            assert.deepEqual(await b.evaluate("[session.aborted, worker.aborted, accounts.generationSignal.aborted]"), [true, true, true]);
            await a.evaluate('profiles.create({id:"work", label:"Replacement"})');
            assert.deepEqual(await b.evaluate(`(async () => {
                const stale = openAccounts(profile);
                const code = await stale.vault.ready().catch(error => error.code);
                stale.dispose();
                const current = openAccounts(await profiles.get("work"));
                return [code, await current.vault.ready(), (await current.list()).length];
            })()`), ["accounts-context-invalid", "uninitialized", 0]);
        });
    } finally {
        server.close();
        await rm(temp, {recursive:true, force:true, maxRetries:3});
    }
});
