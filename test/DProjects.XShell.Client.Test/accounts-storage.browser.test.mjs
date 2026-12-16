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
        }
        if (path.startsWith("/accounts-test-rpc/") && match[2] === "services/accounts/protocol.js") {
            source = source.replace("TIMEOUT = 10000", "TIMEOUT = 1200");
        }
        response.writeHead(200, {"Content-Type":"text/javascript"}).end(source);
    } catch { response.writeHead(404).end(); }
    return true;
}

test("Accounts storage uses native readonly access and one transaction-owning worker", {...chromiumOnly, timeout:35000}, async () => {
    await runInChromium(async () => {
        const mount = "/accounts-test";
        const framework = mount + "/_assets/xshell/0.9.0." + "a".repeat(64);
        const {default: Client} = await import(mount + "/_assets/x-accounts/0.9.0.dev/services/accounts/client.js");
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
            await rejects(() => reader.create("manual", {name:"offline"}), "accounts-worker-unavailable");
            globalThis.SharedWorker = Worker;

            // Race first creation with readonly lookup and a duplicate through a second client port.
            const [a, b, lookup] = await Promise.allSettled([
                writer.create("manual", {name:"work", claims:[{type:"team", value:"original"}]}),
                reader.create("manual", {name:"work"}),
                reader.getByName("work")
            ]);
            const outcomes = [a, b], account = outcomes.find(result => result.status === "fulfilled")?.value;
            check(account?.revision === 1 && outcomes.find(result => result.status === "rejected")?.reason.code === "account-name-conflict", "duplicate name admission");
            check(lookup.status === "fulfilled" && (!lookup.value || lookup.value.id === account.id), "first-use read race");
            const handle = await reader.getByName("work");
            check(handle.id === account.id && Object.isFrozen(handle), "bound Account handle");
            check(!("update" in handle), "ordinary Account handle exposes internal metadata writes");
            const snapshot = await handle.getInfo();
            snapshot.label = "local edit";
            check((await handle.getInfo()).label !== snapshot.label, "snapshot is not detached");

            // A second script generation cannot admit another writer to the same database.
            const alternate = await import(mount + "/_assets/x-accounts/0.8.0.dev/services/accounts/client.js");
            const competing = new alternate.default(dependencies);
            try {
                let denied = false;
                try { await competing.create("manual", {name:"second-writer"}); }
                catch (error) { denied = error.code === "accounts-worker-busy"; }
                check(denied && (await competing.list()).length === 1, "another worker wrote or its absence blocked metadata");
            } finally { competing.dispose(); }

            // CAS admits one writer and preserves the immutable owner and name.
            const revisions = await Promise.allSettled([
                writer.update(account.id, "manual", {label:"First"}, {expectedRevision:1}),
                reader.update(account.id, "manual", {label:"Second"}, {expectedRevision:1})
            ]);
            check(revisions.filter(result => result.status === "fulfilled").length === 1, "concurrent revision writes");
            check(revisions.some(result => result.reason?.code === "account-conflict"), "missing revision conflict");
            await rejects(() => writer.update(account.id, "other", {label:"Forbidden"}), "account-provider-mismatch");
            await rejects(() => writer.update(account.id, "manual", {name:"changed"}), "TypeError");
            check((await handle.getInfo()).revision === 2, "wrong final revision");

            // A linked-resource write queued first forces the Account deletion to roll back.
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
            await rejects(() => writer.remove(account.id, {cascade:true}), "accounts-cascade-unavailable");
            check(await reader.has(account.id) && await request(db.transaction("secrets").objectStore("secrets").get(resource.id)), "failed deletion modified storage");

            // Corrupt Account metadata rejects and a pending record remains invisible.
            const records = db.transaction("accounts", "readwrite");
            const recorded = complete(records);
            const store = records.objectStore("accounts");
            const pending = {...account, id:crypto.randomUUID(), name:"pending", pending:true};
            const damaged = {...account, id:crypto.randomUUID(), name:"damaged", revision:0};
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
                await rejects(() => fresh.create("manual", {name:"repair"}), "accounts-schema-incompatible");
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
        const framework = mount + "/_assets/xshell/0.9.0.dev";
        const {default: Profiles} = await import(framework + "/services/profiles/profiles.js");
        const {indexedDBName} = await import(framework + "/utils/storage-names.js");
        const module = mount + "/_assets/x-accounts/0.9.0." + "b".repeat(64) + "/services/accounts/";
        const {default: Client} = await import(module + "client.js");
        const {accountsWorkerName} = await import(module + "protocol.js");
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
            const account = await client.create("manual", {name:"owned"});
            await other.create("manual", {name:"separate"});
            const handle = await client.get(account.id);
            check((await other.list())[0]?.name === "separate", "Profile isolation failed");
            check((await indexedDB.databases()).some(entry => entry.name === database), "Profile database missing");

            // The Profiles service discovers the database without loading the Accounts client or worker.
            await profiles.remove(profile.id);
            check(client.generationSignal.aborted && !(await indexedDB.databases()).some(entry => entry.name === database), "Profile cleanup left storage or admission");
            const replacement = await profiles.create({id:profile.id, label:"Replacement"});
            for (const work of [() => handle.getInfo(), () => stale.list(), () => stale.create("manual", {name:"stale"})]) {
                let rejected = false;
                try { await work(); } catch (error) { rejected = error.code === "accounts-context-invalid"; }
                check(rejected, "stale Profile was admitted");
            }

            // A stale document cannot bypass incarnation validation by opening the worker directly.
            const workerUrl = new URL(module + "worker.js", location.href);
            const worker = new SharedWorker(workerUrl, {type:"module", name:accountsWorkerName(database, workerUrl), extendedLifetime:true});
            const reply = new Promise(resolve => { worker.port.onmessage = ({data}) => resolve(data); });
            worker.port.postMessage({type:"hello", version:1, frameworkUrl:location.origin + framework + "/", profileId:profile.id});
            const refused = await reply;
            worker.port.close();
            check(refused.type === "closed" && refused.error.code === "accounts-context-invalid", "worker admitted the retired incarnation");
            check(!(await indexedDB.databases()).some(entry => entry.name === database), "stale worker initialized storage");

            const current = scoped(replacement);
            try {
                check((await current.list()).length === 0, "replacement Profile inherited Account metadata");
                await current.create("manual", {name:"new"});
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
            await first.create("manual", {name:"first"});
            await last.create("manual", {name:"last"});
            first.dispose();
            const held = (await navigator.locks.query()).held;
            check(held.filter(lock => lock.name === writerLock && lock.mode === "exclusive").length === 1, "wrong active writer count");

            // Hold the final port's native transaction through its cancellation request.
            const outcome = last.create("manual", {name:"draining"}).catch(error => error);
            await started.promise;
            last.dispose();
            await canceled.promise;
            check((await outcome).code === "accounts-mutation-indeterminate", "disconnect was classified as a rollback");
            const duringDrain = (await navigator.locks.query()).held;
            check(duringDrain.some(lock => lock.name === writerLock && lock.mode === "exclusive"), "writer released during transaction");
            check(duringDrain.some(lock => lock.name === name && lock.mode === "shared"), "storage admission released during transaction");

            // A hello submitted during drain waits for a new admission to the same worker.
            const hello = Promise.withResolvers();
            const post = MessagePort.prototype.postMessage;
            MessagePort.prototype.postMessage = function(message, ...args) {
                const result = post.call(this, message, ...args);
                if (message.type === "hello") hello.resolve();
                return result;
            };
            const resumed = reconnecting.create("manual", {name:"resumed"});
            try {
                await Promise.race([hello.promise, resumed]);
                control.postMessage("release");
                check((await resumed).name === "resumed", "startup during drain did not recover");
            } finally { MessagePort.prototype.postMessage = post; }
            reconnecting.dispose();

            // A different script generation can write after the old one releases ownership.
            await navigator.locks.request(writerLock, {signal:AbortSignal.timeout(3000)}, () => {});
            const next = await replacement.create("manual", {name:"replacement"});
            const list = await replacement.list();
            check(next.name === "replacement" && list.map(account => account.name).join(",") === "first,last,replacement,resumed",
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
                const error = await failure(() => client.create("manual", {name:slug}));
                check(error.code === "accounts-mutation-indeterminate" && error.cause?.code === cause,
                    "lost acknowledgement was misclassified for " + slug + ": " + error.code + " / " + error.cause?.code);
                check(submissions === index + 1, "submitted mutation was replayed");
                const account = await client.getByName(slug);
                check(account && (await account.getInfo()).revision === 1, "readonly reconciliation did not find the committed Account");
            }

            // A subsequent explicit request may acquire a new port. A returned worker error remains a known failure.
            const duplicate = await failure(() => client.create("manual", {name:"lost"}));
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
