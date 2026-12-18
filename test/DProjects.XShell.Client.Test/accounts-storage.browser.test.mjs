import {readFile} from "node:fs/promises";
import test from "node:test";
import {chromiumOnly, runInChromium} from "./helpers/chromium.mjs";

const resources = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/", import.meta.url);

const holdTransaction = `
    // Keep a native write transaction active across cancellation until the test releases it.
    const control = new BroadcastChannel("accounts-worker-drain");
    const add = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function(value, ...args) {
        const request = add.call(this, value, ...args);
        if (value.name !== "draining") return request;
        const transaction = this.transaction;
        const abort = transaction.abort.bind(transaction);
        transaction.abort = () => control.postMessage("cancel-requested");
        let released = false;
        control.onmessage = ({data}) => { if (data === "release") released = true; };
        const keepAlive = () => {
            if (released) abort();
            else this.get(value.id).onsuccess = keepAlive;
        };
        keepAlive();
        control.postMessage("transaction-active");
        return request;
    };
`;

const loseAcknowledgement = `
    // Inject transport failure after a real commit, at the exact point where the response would be sent.
    const post = MessagePort.prototype.postMessage;
    MessagePort.prototype.postMessage = function(message, ...args) {
        if (message.type === "result") {
            if (message.value?.name === "lost") return post.call(this, {type:"closed", error:{
                code:"accounts-worker-disconnected", message:"Injected disconnect before delivery."
            }});
            if (message.value?.name === "timed-out") return;
        }
        return post.call(this, message, ...args);
    };
`;

const omitPortCloseNotification = `
    // Exercise document teardown in a worker that cannot observe MessagePort close events.
    const listen = MessagePort.prototype.addEventListener;
    MessagePort.prototype.addEventListener = function(type, ...args) {
        if (type !== "close") return listen.call(this, type, ...args);
    };
`;

async function serveAccountsAssets(request, response) {
    // Serve framework and Accounts from independently selected generation directories.
    const path = new URL(request.url, "http://localhost").pathname;
    const match = /^\/accounts-test(?:-[a-z]+)?\/_assets\/(xshell|x-accounts)\/[0-9.]+(?:dev|[0-9a-f]{64})\/([\w/-]+\.js)$/u.exec(path);
    if (!match) return false;
    try {
        let source = await readFile(new URL(match[1] + "/" + match[2], resources), "utf8");
        if (match[1] === "x-accounts" && match[2] === "services/accounts/worker.js") {
            if (path.startsWith("/accounts-test-drain/")) source = holdTransaction + source;
            if (path.startsWith("/accounts-test-rpc/")) source = loseAcknowledgement + source;
            if (path.startsWith("/accounts-test-lifetime/")) source = omitPortCloseNotification + source;
            if (path.startsWith("/accounts-test-handshake/")) source = source.replace("RECONNECT_GRACE = 5000", "RECONNECT_GRACE = 750");
        }
        if (/^\/accounts-test-(rpc|handshake|lifetime)\//u.test(path) && match[2] === "services/accounts/protocol.js") {
            source = source.replace("TIMEOUT = 10000", path.startsWith("/accounts-test-handshake/") ? "TIMEOUT = 2500" : "TIMEOUT = 1200");
        }
        response.writeHead(200, {"Content-Type":"text/javascript"}).end(source);
    } catch { response.writeHead(404).end(); }
    return true;
}

test("Accounts storage uses native readonly access and one transaction-owning worker", {...chromiumOnly, timeout:35000}, async () => {
    await runInChromium(async () => {
        const mount = "/accounts-test";
        const framework = mount + "/_assets/xshell/0.9.0." + "a".repeat(64);
        const {default: Client} = await import(mount + "/_assets/x-accounts/0.9.0." + "b".repeat(64) + "/services/accounts/client.js");
        const {indexedDBName} = await import(framework + "/utils/storage-names.js");
        const database = indexedDBName("accounts", mount);
        const check = (condition, message) => { if (!condition) throw new Error(message); };
        const request = pending => new Promise((resolve, reject) => {
            pending.onsuccess = () => resolve(pending.result);
            pending.onerror = () => reject(pending.error);
        });
        const complete = transaction => new Promise((resolve, reject) => {
            transaction.oncomplete = resolve;
            transaction.onabort = () => reject(transaction.error);
        });
        async function rejects(work, code) {
            try { await work(); } catch (error) {
                if (error.code === code || error.name === code) return;
                throw error;
            }
            throw new Error("Expected " + code);
        }
        const events = [];
        const dependencies = {config:{xshell:{assets:{path:"/_assets/xshell/selected"}}},
            resolver:{resolve:() => ({url:location.origin + framework + "/utils/storage-names.js"})},
            bus:{emit:(name, detail) => events.push({name, detail})}};
        const Worker = globalThis.SharedWorker;
        globalThis.SharedWorker = undefined;
        const reader = new Client(dependencies);
        const writer = new Client(dependencies);
        try {
            // Missing reads never persist a database, and a failed worker attempt cannot poison reads.
            check((await reader.list()).length === 0, "missing catalog");
            check(!await reader.getByName("work") && !await reader.has(crypto.randomUUID()), "missing lookup");
            check(!(await indexedDB.databases()).some(entry => entry.name === database), "readonly created the database");
            await rejects(() => reader.create({name:"offline"}), "accounts-worker-unavailable");
            globalThis.SharedWorker = Worker;

            // Race first creation with readonly lookup and a duplicate through a second client port.
            const [a, b, lookup] = await Promise.allSettled([
                writer.create({name:"work", claims:[{type:"team", value:"original"}]}),
                reader.create({name:"work"}),
                reader.getByName("work")
            ]);
            const outcomes = [a, b], account = outcomes.find(result => result.status === "fulfilled")?.value;
            check((await account?.getInfo())?.revision === 1 && outcomes.find(result => result.status === "rejected")?.reason.code === "account-name-conflict", "duplicate name admission");
            check(lookup.status === "fulfilled" && (!lookup.value || lookup.value.id === account.id), "first-use read race");
            const handle = await reader.getByName("work");
            check(handle.id === account.id && Object.isFrozen(handle), "bound Account handle");
            check(!("update" in handle), "ordinary Account handle exposes internal metadata writes");
            const snapshot = await handle.getInfo();
            snapshot.label = "local edit";
            check((await handle.getInfo()).label !== snapshot.label, "snapshot is not detached");

            // A second script generation cannot admit another writer to the same database.
            const alternate = await import(mount + "/_assets/x-accounts/0.8.0." + "c".repeat(64) + "/services/accounts/client.js");
            const competing = new alternate.default(dependencies);
            try {
                let denied = false;
                try { await competing.create({name:"second-writer"}); }
                catch (error) { denied = error.code === "accounts-worker-busy"; }
                check(denied && (await competing.list()).length === 1, "another worker wrote or its absence blocked metadata");
            } finally { competing.dispose(); }

            // CAS admits one writer and preserves the immutable owner and name.
            const revisions = await Promise.allSettled([
                writer.manage(account.id, {edit:{method:"update", args:[{label:"First"}, {expectedRevision:1}]}}),
                reader.manage(account.id, {edit:{method:"update", args:[{label:"Second"}, {expectedRevision:1}]}})
            ]);
            check(revisions.filter(result => result.status === "fulfilled").length === 1, "concurrent revision writes");
            check(revisions.some(result => result.reason?.code === "account-conflict"), "missing revision conflict");
            await rejects(() => writer.manage(account.id, undefined, {provider:"other"}), "account-provider-mismatch");
            await rejects(() => writer.manage(account.id, {edit:{method:"update", args:[{name:"changed"}]}}), "TypeError");
            check((await handle.getInfo()).revision === 2, "wrong final revision");

            // A linked-resource write queued first forces the Account deletion to roll back.
            await writer.vault.initialize({password:"native Accounts storage test password"});
            const db = await request(indexedDB.open(database, 1));
            check([...db.objectStoreNames].join(",") === "accounts,certificates,connections,keys,metadata,passkeys,secrets", "wrong schema");
            const insert = db.transaction(["accounts","secrets"], "readwrite");
            const inserted = complete(insert);
            const resource = {id:crypto.randomUUID(), accountId:account.id, name:"linked"};
            const owner = insert.objectStore("accounts").get(account.id);
            owner.onsuccess = () => {
                if (owner.result) insert.objectStore("secrets").add(resource);
            };
            await Promise.all([
                inserted,
                rejects(() => writer.remove(account.id), "account-has-resources")
            ]);
            check(await reader.has(account.id) && await request(db.transaction("secrets").objectStore("secrets").get(resource.id)), "failed deletion modified storage");

            // Corrupt Account metadata rejects and a pending record remains invisible.
            const persisted = await account.getInfo();
            const records = db.transaction("accounts", "readwrite");
            const recorded = complete(records);
            const store = records.objectStore("accounts");
            const pending = {...persisted, id:crypto.randomUUID(), name:"pending", pending:true};
            const damaged = {...persisted, id:crypto.randomUUID(), name:"damaged", revision:0};
            store.add(pending);
            store.add(damaged);
            await recorded;
            check(await reader.getByName("pending") === undefined, "pending Account was visible");
            await rejects(() => reader.getInfo(damaged.id), "account-record-invalid");
            await rejects(() => reader.list(), "account-record-invalid");
            const cleanup = db.transaction(["accounts","secrets"], "readwrite");
            const cleaned = complete(cleanup);
            cleanup.objectStore("secrets").delete(resource.id);
            cleanup.objectStore("accounts").delete(damaged.id);
            await cleaned;
            db.close();

            await writer.remove(account.id, {expectedRevision:2});
            check(await handle.getInfo() === undefined && (await reader.list()).length === 0, "deleted or pending Account visible");
            const wanted = ["created", "updated", "removed"];
            for (let attempt = 0; events.filter(event => event.name === "accounts:changed").length < 6 && attempt < 50; attempt++) {
                await new Promise(resolve => setTimeout(resolve, 20));
            }
            const changes = events.filter(event => event.name === "accounts:changed");
            check(changes.length === 6 && wanted.every(action => changes.filter(event => event.detail.action === action &&
                event.detail.id === account.id && Object.keys(event.detail).length === 2).length === 2), "notifications did not match committed changes");

            // Native versionchange retires handles and incompatible databases are preserved.
            (await request(indexedDB.open(database, 2))).close();
            await rejects(() => handle.getInfo(), "accounts-context-invalid");
            const fresh = new Client(dependencies);
            try {
                await rejects(() => fresh.list(), "accounts-schema-incompatible");
                await rejects(() => fresh.create({name:"repair"}), "accounts-schema-incompatible");
                check((await indexedDB.databases()).find(entry => entry.name === database)?.version === 2, "incompatible version was replaced");
            } finally { fresh.dispose(); }

            // Opening an inaccessible database must fail, and the same-version layout is checked independently.
            const inaccessible = new Client(dependencies);
            const openDatabase = indexedDB.open;
            try {
                indexedDB.open = () => { throw new DOMException("Test blocked IndexedDB", "SecurityError"); };
                await rejects(() => inaccessible.list(), "accounts-storage-unavailable");
            } finally { indexedDB.open = openDatabase; inaccessible.dispose(); }
            await request(indexedDB.deleteDatabase(database));
            const wrong = indexedDB.open(database, 1);
            wrong.onupgradeneeded = () => wrong.result.createObjectStore("accounts", {keyPath:"id"});
            (await request(wrong)).close();
            const malformed = new Client(dependencies);
            try { await rejects(() => malformed.list(), "accounts-schema-incompatible"); }
            finally { malformed.dispose(); }
        } finally {
            globalThis.SharedWorker = Worker;
            reader.dispose();
            writer.dispose();
        }
    }, [""], {realTime:true, handleRequest:serveAccountsAssets});
});

test("Profile removal drains Accounts admission and stale incarnations cannot reopen storage", {...chromiumOnly, timeout:35000}, async () => {
    await runInChromium(async () => {
        const mount = "/accounts-test-profile";
        const framework = mount + "/_assets/xshell/0.9.0." + "a".repeat(64);
        const {default: Profiles} = await import(framework + "/services/profiles/profiles.js");
        const {indexedDBName} = await import(framework + "/utils/storage-names.js");
        const module = mount + "/_assets/x-accounts/0.9.0." + "b".repeat(64) + "/services/accounts/";
        const {default: Client} = await import(module + "client.js");
        const {default: WorkerClient} = await import(module + "worker-client.js");
        const check = (condition, message) => { if (!condition) throw new Error(message); };
        const dependencies = {config:{app:{basePath:mount}, xshell:{assets:{path:"/_assets/xshell/selected"}}},
            resolver:{resolve:() => ({url:location.origin + framework + "/utils/storage-names.js"})}, bus:{emit() {}}};
        const profiles = new Profiles(dependencies);
        await profiles.init();
        const profile = await profiles.create({id:"work", label:"Work"});
        const scoped = current => new Client({...dependencies, services:{has:name => name === "profiles", resolve:() => ({current})}});
        const client = scoped(profile), stale = scoped(profile), other = new Client(dependencies);
        const database = indexedDBName("accounts", mount, profile.id);
        try {
            const account = await client.create({name:"owned"});
            await other.create({name:"separate"});
            const handle = await client.get(account.id);
            check((await other.list())[0]?.name === "separate", "Profile isolation failed");
            check((await indexedDB.databases()).some(entry => entry.name === database), "Profile database missing");

            // The Profiles service discovers the database without loading the Accounts client or worker.
            await profiles.remove(profile.id);
            check(client.generationSignal.aborted && !(await indexedDB.databases()).some(entry => entry.name === database), "Profile cleanup left storage or admission");
            const replacement = await profiles.create({id:profile.id, label:"Replacement"});
            for (const work of [() => handle.getInfo(), () => stale.list(), () => stale.create({name:"stale"})]) {
                let rejected = false;
                try { await work(); } catch (error) { rejected = error.code === "accounts-context-invalid"; }
                check(rejected, "stale Profile was admitted");
            }

            // A stale document cannot bypass incarnation validation by opening the worker directly.
            const workerUrl = new URL(module + "worker.js", location.href);
            const staleWorker = new WorkerClient({name:database, frameworkUrl:location.origin + framework + "/", profileId:profile.id},
                workerUrl, () => {});
            try {
                const refused = await staleWorker.request("create", ["manual", {name:"stale-worker"}]).catch(error => error);
                check(refused.code === "accounts-context-invalid", "worker admitted the retired incarnation");
            } finally { staleWorker.dispose(); }
            check(!(await indexedDB.databases()).some(entry => entry.name === database), "stale worker initialized storage");

            const current = scoped(replacement);
            try {
                check((await current.list()).length === 0, "replacement Profile inherited Account metadata");
                await current.create({name:"new"});
                check((await other.list())[0]?.name === "separate", "cleanup affected Default");
            } finally { current.dispose(); }
            await profiles.remove(replacement.id);
            check(!(await indexedDB.databases()).some(entry => entry.name === database), "cleanup without a live Accounts client left storage");
        } finally {
            client.dispose();
            stale.dispose();
            other.dispose();
            profiles.dispose();
        }
    }, [""], {realTime:true, handleRequest:serveAccountsAssets});
});

test("the Accounts writer stays admitted until its last port and in-flight transaction settle", {...chromiumOnly, timeout:35000}, async () => {
    await runInChromium(async () => {
        const mount = "/accounts-test-drain", framework = mount + "/_assets/xshell/0.9.0.dev";
        const {default: Client} = await import(mount + "/_assets/x-accounts/0.9.0.dev/services/accounts/client.js");
        const {default: Replacement} = await import(mount + "/_assets/x-accounts/1.0.0.dev/services/accounts/client.js");
        const {indexedDBName} = await import(framework + "/utils/storage-names.js");
        const name = indexedDBName("accounts", mount), writerLock = "xshell:accounts-writer:" + name;
        const deps = {config:{xshell:{assets:{path:"/_assets/xshell/selected"}}},
            resolver:{resolve:() => ({url:location.origin + framework + "/utils/storage-names.js"})}};
        const check = (condition, message) => { if (!condition) throw new Error(message); };
        const first = new Client(deps), last = new Client(deps), reconnecting = new Client(deps), replacement = new Replacement(deps);
        const control = new BroadcastChannel("accounts-worker-drain");
        const started = Promise.withResolvers(), canceled = Promise.withResolvers();
        control.onmessage = ({data}) => {
            if (data === "transaction-active") started.resolve();
            if (data === "cancel-requested") canceled.resolve();
        };
        try {
            // Disconnecting one port must leave the other port's writer admission intact.
            await first.create({name:"first"});
            await last.create({name:"last"});
            first.dispose();
            const held = (await navigator.locks.query()).held;
            check(held.filter(lock => lock.name === writerLock && lock.mode === "exclusive").length === 1, "wrong active writer count");

            // Hold the final port's native transaction through its cancellation request.
            const outcome = last.create({name:"draining"}).catch(error => error);
            await started.promise;
            last.dispose();
            await canceled.promise;
            check((await outcome).code === "accounts-mutation-indeterminate", "disconnect was classified as a rollback");
            const duringDrain = (await navigator.locks.query()).held;
            check(duringDrain.some(lock => lock.name === writerLock && lock.mode === "exclusive"), "writer released during transaction");
            check(duringDrain.some(lock => lock.name === name && lock.mode === "shared"), "storage admission released during transaction");

            // Let the reconnect grace expire while the transaction still holds the retiring lease.
            await new Promise(resolve => setTimeout(resolve, 5250));
            check((await navigator.locks.query()).held.some(lock => lock.name === writerLock), "grace expiry released an active transaction");

            // A hello submitted during drain waits for a new admission to the same worker.
            const hello = Promise.withResolvers();
            const post = MessagePort.prototype.postMessage;
            MessagePort.prototype.postMessage = function(message, ...args) {
                const result = post.call(this, message, ...args);
                if (message.type === "hello") hello.resolve();
                return result;
            };
            const resumed = reconnecting.create({name:"resumed"});
            try {
                await Promise.race([hello.promise, resumed]);
                control.postMessage("release");
                check((await (await resumed).getInfo()).name === "resumed", "startup during drain did not recover");
            } finally { MessagePort.prototype.postMessage = post; }
            reconnecting.dispose();

            // A different script generation can write after the old one releases ownership.
            await navigator.locks.request(writerLock, {signal:AbortSignal.timeout(8000)}, () => {});
            const next = await replacement.create({name:"replacement"});
            const list = await replacement.list();
            check((await next.getInfo()).name === "replacement" && list.map(account => account.name).join(",") === "first,last,replacement,resumed",
                "replacement could not write after drain or the canceled transaction leaked");
        } finally {
            control.postMessage("release");
            control.close();
            first.dispose();
            last.dispose();
            reconnecting.dispose();
            replacement.dispose();
        }
    }, [""], {realTime:true, handleRequest:serveAccountsAssets});
});

test("Accounts distinguishes pre-submission failures from committed mutations with lost replies", {...chromiumOnly, timeout:35000}, async () => {
    await runInChromium(async () => {
        const mount = "/accounts-test-rpc", framework = location.origin + mount + "/_assets/xshell/0.9.0.dev/";
        const module = mount + "/_assets/x-accounts/0.9.0.dev/services/accounts/";
        const {default: Client} = await import(module + "client.js");
        const {default: WorkerClient} = await import(module + "worker-client.js");
        const {indexedDBName} = await import(framework + "utils/storage-names.js");
        const name = indexedDBName("accounts", mount);
        const workerUrl = new URL(module + "worker.js", location.href);
        const deps = {config:{xshell:{assets:{path:"/_assets/xshell/selected"}}},
            resolver:{resolve:() => ({url:framework + "utils/storage-names.js"})}};
        const check = (condition, message) => { if (!condition) throw new Error(message); };
        async function failure(work) {
            try { await work(); } catch (error) { return error; }
            throw new Error("Expected mutation failure");
        }
        let submissions = 0;
        const post = MessagePort.prototype.postMessage;
        MessagePort.prototype.postMessage = function(message, ...args) {
            const result = post.call(this, message, ...args);
            if (message.type === "request") submissions++;
            return result;
        };
        const wrongScope = new WorkerClient({name:name + "-wrong", frameworkUrl:framework, profileId:"default"}, workerUrl, () => {});
        const uncloneable = new WorkerClient({name, frameworkUrl:framework, profileId:"default"}, workerUrl, () => {});
        const client = new Client(deps);
        try {
            // Handshake refusal and a synchronous structured-clone error occur before submission.
            check((await failure(() => wrongScope.request("create", ["manual", {name:"invalid"}]))).code === "accounts-context-invalid",
                "handshake failure was not preserved");
            check((await failure(() => uncloneable.request("create", ["manual", () => {}]))).name === "DataCloneError",
                "synchronous submission failure was not preserved");
            check(submissions === 0 && (await client.list()).length === 0, "pre-submission failure wrote storage");
            uncloneable.dispose();

            // Both a disconnect and an RPC timeout can conceal a successful commit.
            for (const [index, [slug, cause]] of [["lost", "accounts-worker-disconnected"], ["timed-out", "accounts-worker-timeout"]].entries()) {
                const error = await failure(() => client.create({name:slug}));
                check(error.code === "accounts-mutation-indeterminate" && error.cause?.code === cause,
                    "lost acknowledgement was misclassified for " + slug + ": " + error.code + " / " + error.cause?.code);
                check(submissions === index + 1, "submitted mutation was replayed");
                const account = await client.getByName(slug);
                check(account && (await account.getInfo()).revision === 1, "readonly reconciliation did not find the committed Account");
            }

            // A subsequent explicit request may acquire a new port. A returned worker error remains a known failure.
            const duplicate = await failure(() => client.create({name:"lost"}));
            check(duplicate.code === "account-name-conflict" && submissions === 3 && (await client.list()).length === 2,
                "known worker result or explicit retry was misclassified");
        } finally {
            MessagePort.prototype.postMessage = post;
            wrongScope.dispose();
            uncloneable.dispose();
            client.dispose();
        }
    }, [""], {realTime:true, handleRequest:serveAccountsAssets});
});

test("Accounts retires unadmitted ports without prolonging writer ownership", {...chromiumOnly, timeout:35000}, async () => {
    await runInChromium(async () => {
        const mount = "/accounts-test-handshake";
        const framework = location.origin + mount + "/_assets/xshell/0.9.0.dev/";
        const module = mount + "/_assets/x-accounts/0.9.0.dev/services/accounts/";
        const {default: Client} = await import(module + "client.js");
        const {default: Replacement} = await import(mount + "/_assets/x-accounts/1.0.0.dev/services/accounts/client.js");
        const {accountsPeerLock, accountsWorkerName, VERSION} = await import(module + "protocol.js");
        const {indexedDBName} = await import(framework + "utils/storage-names.js");
        const name = indexedDBName("accounts", mount), writerName = "xshell:accounts-writer:" + name;
        const url = new URL(module + "worker.js", location.href), workerName = accountsWorkerName(name, url);
        const deps = {config:{xshell:{assets:{path:"/_assets/xshell/selected"}}},
            resolver:{resolve:() => ({url:framework + "utils/storage-names.js"})}};
        const owner = new Client(deps), replacement = new Replacement(deps), ports = [];
        const holdStorage = Promise.withResolvers(), releasePeer = Promise.withResolvers();
        const check = (condition, message) => { if (!condition) throw new Error(message); };
        function connect() {
            const worker = new SharedWorker(url, {type:"module", name:workerName, extendedLifetime:true});
            const reply = Promise.withResolvers();
            worker.port.onmessage = ({data}) => reply.resolve(data);
            ports.push(worker.port);
            return {port:worker.port, async reply() {
                let timer;
                const deadline = new Promise((_, reject) => {
                    timer = setTimeout(() => reject(new Error("Accounts port did not reply within the test deadline.")), 4000);
                });
                try { return await Promise.race([reply.promise, deadline]); }
                finally { clearTimeout(timer); }
            }};
        }
        try {
            await owner.create({name:"initial"});
            const idle = connect(), malformed = connect(), noLease = connect();
            let expired = false;
            const idleReply = idle.reply();
            void idleReply.then(() => { expired = true; }, () => {});
            malformed.port.postMessage({type:"hello", version:VERSION, frameworkUrl:framework});
            const hello = {type:"hello", version:VERSION, frameworkUrl:framework, profileId:"default", peerId:crypto.randomUUID()};
            noLease.port.postMessage(hello);
            check((await malformed.reply()).error?.code === "accounts-protocol-incompatible", "incomplete hello was admitted");
            check((await noLease.reply()).error?.code === "accounts-worker-disconnected", "hello without a document lock was admitted");

            // The replacement acquires ownership while the never-admitted port still awaits its deadline.
            owner.dispose();
            await navigator.locks.request(writerName, {signal:AbortSignal.timeout(1800)}, () => {});
            check(!expired, "writer release waited for the unadmitted port to time out");
            await replacement.create({name:"replacement"});
            check((await idleReply).error?.code === "accounts-worker-timeout", "never-handshaken port did not time out");
            replacement.dispose();
            await navigator.locks.request(writerName, {signal:AbortSignal.timeout(1800)}, () => {});

            // Force a valid hello to wait on storage admission, then disconnect while its document lock is still held.
            const blocked = Promise.withResolvers();
            void navigator.locks.request(name, () => { blocked.resolve(); return holdStorage.promise; });
            await blocked.promise;
            const connected = connect();
            const lockHeld = Promise.withResolvers();
            void navigator.locks.request(accountsPeerLock(workerName, hello.peerId), () => { lockHeld.resolve(); return releasePeer.promise; });
            await lockHeld.promise;
            connected.port.postMessage(hello);
            const deadline = AbortSignal.timeout(1800);
            for (;;) {
                deadline.throwIfAborted();
                const {held, pending} = await navigator.locks.query();
                if (held.some(lock => lock.name === writerName) && pending.some(lock => lock.name === name)) break;
                await new Promise(resolve => setTimeout(resolve, 10));
            }
            connected.port.postMessage({type:"disconnect"});
            connected.port.postMessage(hello);
            await navigator.locks.request(writerName, {signal:AbortSignal.timeout(1800)}, () => {});
            check(!(await navigator.locks.query()).pending.some(lock => lock.name === name), "abandoned hello left storage admission queued");

            // Bound admission even when a peer sends a valid hello and never disconnects.
            const stalled = connect();
            stalled.port.postMessage(hello);
            check((await stalled.reply()).error?.code === "accounts-worker-timeout", "a stalled handshake did not time out");
            await navigator.locks.request(writerName, {signal:AbortSignal.timeout(1800)}, () => {});
            check(!(await navigator.locks.query()).pending.some(lock => lock.name === name), "timed-out hello left storage admission queued");
        } finally {
            holdStorage.resolve();
            releasePeer.resolve();
            for (const port of ports) port.close();
            owner.dispose();
            replacement.dispose();
        }
    }, [""], {realTime:true, handleRequest:serveAccountsAssets});
});

test("Accounts retires a vanished document without timing out a healthy idle peer", {...chromiumOnly, timeout:35000}, async () => {
    await runInChromium(async () => {
        const mount = "/accounts-test-lifetime";
        const framework = location.origin + mount + "/_assets/xshell/0.9.0.dev/";
        const module = location.origin + mount + "/_assets/x-accounts/0.9.0.dev/services/accounts/";
        const {default: Client} = await import(module + "client.js");
        const {default: Replacement} = await import(mount + "/_assets/x-accounts/1.0.0.dev/services/accounts/client.js");
        const {accountsWorkerName, accountsPeerLock, TIMEOUT} = await import(module + "protocol.js");
        const {indexedDBName} = await import(framework + "utils/storage-names.js");
        const name = indexedDBName("accounts", mount), writerName = "xshell:accounts-writer:" + name;
        const url = new URL(module + "worker.js"), scope = {name, frameworkUrl:framework, profileId:"default"};
        const peerPrefix = accountsPeerLock(accountsWorkerName(name, url), "00000000-0000-0000-0000-000000000000").slice(0, -36);
        const deps = {config:{xshell:{assets:{path:"/_assets/xshell/selected"}}},
            resolver:{resolve:() => ({url:framework + "utils/storage-names.js"})}};
        const healthy = new Client(deps), replacement = new Replacement(deps);
        const frame = document.createElement("iframe");
        frame.hidden = true;
        const check = (condition, message) => { if (!condition) throw new Error(message); };
        const frameLoaded = new Promise(resolve => frame.addEventListener("load", resolve, {once:true}));
        frame.srcdoc = "<!doctype html>";
        document.body.append(frame);
        try {
            await healthy.create({name:"healthy"});
            const {held:before} = await navigator.locks.query();
            const healthyLock = before.find(lock => lock.name.startsWith(peerPrefix)).name;
            await frameLoaded;

            // The iframe uses the production RPC client without a pagehide handler and is removed without disposal.
            const connect = new frame.contentWindow.Function("module", "scope", "url",
                "return import(module).then(({default:Client}) => new Client(scope, url, () => {}).request('create', ['manual', {metadata:{name:'vanished'}}]));");
            await connect(module + "worker-client.js", scope, url.href);
            const {held:connected} = await navigator.locks.query();
            const frameLock = connected.find(lock => lock.name.startsWith(peerPrefix) && lock.name !== healthyLock).name;
            frame.remove();
            const deadline = AbortSignal.timeout(3500);
            for (;;) {
                deadline.throwIfAborted();
                const {held, pending} = await navigator.locks.query();
                if (![...held, ...pending].some(lock => lock.name === frameLock)) break;
                await new Promise(resolve => setTimeout(resolve, 10));
            }

            // Give the healthy port no traffic past the admission timeout. Its original lease and writer remain.
            await new Promise(resolve => setTimeout(resolve, TIMEOUT + 100));
            const {held} = await navigator.locks.query();
            check(held.some(lock => lock.name === healthyLock) && held.some(lock => lock.name === writerName),
                "idle peer lost its original admission");
            await healthy.create({name:"still-healthy"});
            healthy.dispose();
            await navigator.locks.request(writerName, {signal:AbortSignal.timeout(8000)}, () => {});
            await replacement.create({name:"replacement"});
            check((await replacement.list()).length === 4, "replacement worker could not use committed storage");
        } finally {
            frame.remove();
            healthy.dispose();
            replacement.dispose();
        }
    }, [""], {realTime:true, handleRequest:serveAccountsAssets});
});
