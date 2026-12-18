import assert from "node:assert/strict";
import {execFileSync, spawn} from "node:child_process";
import {createHash, generateKeyPairSync, pbkdf2Sync, randomBytes, X509Certificate} from "node:crypto";
import {once} from "node:events";
import {mkdtemp, readFile, realpath, rm, writeFile} from "node:fs/promises";
import {createServer} from "node:net";
import {tmpdir} from "node:os";
import {basename, dirname, join} from "node:path";
import {setTimeout as delay} from "node:timers/promises";
import {fileURLToPath} from "node:url";
import test from "node:test";
import {chromiumOnly, withChromiumPage} from "./helpers/chromium.mjs";

const repo = new URL("../../", import.meta.url);
const project = fileURLToPath(new URL("src/DProjects.XShell/", repo));
const resources = join(project, "Resources", "DProjects.XShell");
const password = "  fixture:密碼  ";
const vaultPassword = "Synthetic local Vault passphrase";

function passwordHash(password) {
    // Generate the same ASP.NET Identity V3 verifier shape used by the server fixture.
    const header = Buffer.alloc(13), salt = randomBytes(16);
    header[0] = 1;
    header.writeUInt32BE(2, 1);
    header.writeUInt32BE(100_000, 5);
    header.writeUInt32BE(salt.length, 9);
    return Buffer.concat([header, salt, pbkdf2Sync(password, salt, 100_000, 32, "sha512")]).toString("base64");
}

async function exercise({framework, loginPath, accountsPath, password, vaultPassword}) {
    const [{default:Accounts}, {default:AuthFetch}, {default:JsonValidator}, {default:LoginClient}] = await Promise.all([
        accountsPath + "services/accounts/client.js", accountsPath + "services/auth-fetch.js",
        framework + "services/json-validator.js", loginPath + "utils/login-client.js"
    ].map(path => import(path)));
    const check = (condition, message) => { if (!condition) throw new Error(message); };
    const failed = async operation => {
        try { await operation; } catch (error) { return error.code ?? error.name; }
        throw new Error("Expected the Account workflow to fail");
    };
    const endpoint = location.origin + "/api/login", me = location.origin + "/api/me";
    const options = {endpoint, meEndpoint:me, resource:location.origin + "/api/"};
    const providerReference = "esm:x-accounts-login-native:/providers/account-login.js";
    const page = "page:x-accounts-login-native:/pages/login.js";
    const providers = {
        login:{label:"Fixture Login", implementation:providerReference, page, options},
        denied:{label:"Fixture denied", implementation:providerReference, options:{...options, meEndpoint:location.origin + "/api/admin/me"}},
        invalid:{label:"Fixture invalid", implementation:providerReference, options:{...options, resource:"https://other.invalid/api/"}}
    };
    const config = {xshell:{assets:{path:framework.slice(0, -1)}}};
    const resolver = {resolve(ref) {
        const path = ref === providerReference ? loginPath + "providers/account-login.js" : ref.slice(4);
        return {url:new URL(path, location.origin).href};
    }};
    const activity = [], bus = {emit(event, detail) { activity.push({event, detail}); }};
    let prompt;
    const dialog = {open() { prompt.entered.resolve(); return prompt.resume.promise; }};
    const jsonValidator = new JsonValidator();
    const services = {has:id => id === "dialog", resolve:id => id === "jsonValidator" ? jsonValidator : dialog};
    const accounts = new Accounts({config, resolver, bus, services},
        {providers, vault:{pageUnlock:"page:x-accounts:/pages/preferences/accounts-vault-unlock.js"}});
    const {vault} = accounts;
    const authFetch = new AuthFetch({accounts, config, resolver});
    const credentials = [];
    async function signIn(username = "test-user") {
        // Exercise the real discovery, challenge and issuance endpoints using the document client.
        const client = new LoginClient({endpoint});
        const [provider] = await client.listProviders();
        const challenge = await client.exchange(provider.id);
        check(challenge.challenge?.type === "form", "The server did not issue a password challenge");
        const response = await client.exchange(provider.id, {data:{username, password}});
        check(response.status === "success", "The server did not issue credentials");
        credentials.push(response.tokens.access.value, response.tokens.refresh.value);
        return {tokens:response.tokens};
    }
    const unlock = () => vault.unlock({password:vaultPassword});
    const newPrompt = () => ({entered:Promise.withResolvers(), resume:Promise.withResolvers()});
    const expected = (info, connection) => ({accountRevision:info.revision, connectionId:connection.id, connectionRevision:connection.revision});

    try {
        check(accounts.listProviders().find(item => item.id === "login").page === page, "The browser did not discover the configured sign-in Page");
        await vault.ready();
        await vault.initialize({password:vaultPassword});
        await vault.lock();

        const issued = await signIn();
        check(await failed(accounts.createWithProvider("invalid", issued)) === "account-provider-unavailable", "Invalid destination was accepted");
        check(await failed(accounts.createWithProvider("denied", issued)) === "account-provider-failed", "MeEndpoint denial was accepted");
        check((await accounts.list()).length === 0, "A Provider failure published an Account");

        // A locked Vault leaves the reservation hidden. Cancel the workflow while it is awaiting the document.
        prompt = newPrompt();
        const abort = new AbortController();
        const pending = failed(accounts.createWithProvider("login", issued, {signal:abort.signal}));
        await prompt.entered.promise;
        check((await accounts.list()).length === 0, "An Account was visible before credentials were provisioned");
        abort.abort();
        await pending;
        prompt.resume.resolve();
        await unlock();
        check((await accounts.list()).length === 0, "Canceled provisioning published an Account");

        // Canceling the Vault prompt without granting admission also fails closed.
        await vault.lock();
        prompt = newPrompt();
        const refusing = failed(accounts.createWithProvider("login", await signIn()));
        await prompt.entered.promise;
        prompt.resume.resolve();
        check(await refusing === "account-provisioning-failed", "Locked Vault did not reject credential provisioning");
        await unlock();
        check((await accounts.list()).length === 0, "Failed provisioning published an Account");

        const first = await signIn();
        const account = await accounts.createWithProvider("login", {...first, metadata:{issuer:"forged"}, realm:"https://other.invalid/"});
        const info = await account.getInfo();
        check(info.subject === "test-user" && info.issuer === "https://localhost:7443" && info.label === "Test User" &&
            info.claims.every(claim => claim.type === "name") && info.name.startsWith("login-"),
            "The worker did not derive Account metadata from MeEndpoint");
        const connection = await account.connections.getInfo("login-bearer");
        check(connection.authType === "httpBearer" && connection.accountId === info.id && connection.realm === options.resource &&
            !Object.hasOwn(connection, "authInfo"), "The Connection was improperly scoped or exposed its credentials");
        const fetchIdentity = async () => {
            const response = await authFetch.fetch(me, {connection:info.name + ":login-bearer"});
            check(response.ok, "Auth Fetch could not access MeEndpoint");
            return response.json();
        };
        check((await fetchIdentity()).subject === "test-user", "Auth Fetch used the wrong Account");
        await failed(authFetch.fetch(location.origin + "/", {connection:info.name + ":login-bearer"}));

        // The real server renews the expired access token through the persisted refresh configuration.
        await new Promise(resolve => setTimeout(resolve, Math.max(0, Date.parse(first.tokens.access.expiresAt) - Date.now() + 30)));
        check((await fetchIdentity()).subject === "test-user", "Renewal did not resume authenticated access");
        const renewed = await account.connections.getInfo("login-bearer");
        check(renewed.id === connection.id && renewed.revision === connection.revision + 1, "Renewal did not replace credentials");

        const wrong = await signIn("other-user");
        await failed(accounts.manage(info.id, wrong));
        const reauth = await signIn();
        await failed(accounts.manage(info.id, {...reauth, expected:expected(info, connection)}));
        check((await account.connections.getInfo("login-bearer")).revision === renewed.revision, "Wrong-account or stale sign-in replaced credentials");
        const input = {...reauth, expected:expected(info, renewed)};
        const competing = await Promise.allSettled([accounts.manage(info.id, input), accounts.manage(info.id, input)]);
        check(competing.filter(result => result.status === "fulfilled" && result.value === true).length === 1 &&
            competing.filter(result => result.status === "rejected").length === 1, "Concurrent sign-ins overwrote the same Connection snapshot");
        const replaced = await account.connections.getInfo("login-bearer");
        check(replaced.id === renewed.id && replaced.revision === renewed.revision + 1 && (await fetchIdentity()).subject === "test-user",
            "Reauthentication did not replace the committed credentials");

        const exposure = JSON.stringify([await accounts.list(), activity, history.state, location.href, connection]);
        check(!credentials.some(value => exposure.includes(value)), "Credentials escaped the trusted workflow");
        check(await failed(accounts.remove(info.id)) === "account-has-resources", "Removal ignored the owned Connection");

        // Reset destroys the Connection while retaining Account metadata. Reauthentication must not recreate it.
        await vault.reset({confirm:true});
        await vault.initialize({password:vaultPassword});
        await failed(accounts.manage(info.id, await signIn()));
        check(!(await account.connections.getInfo("login-bearer")), "Reauthentication recreated a missing Connection");
        await accounts.remove(info.id, {cascade:true});
        check((await accounts.list()).length === 0, "Removal left the Account visible");
    } finally { accounts.dispose(); }
}

async function tokenDigest(value) {
    return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))).toHex();
}

function observeLoginDocument(digest) {
    const {services, accounts} = globalThis.loginUi;
    const vault = accounts.vault;
    const activity = [], issued = [], historyEntries = [], mutations = [];
    const observation = globalThis.loginUi;
    Object.assign(observation, {activity, issued, historyEntries, mutations});
    services.resolve("bus").addEventListener("*", event => activity.push(event));
    for (const method of ["pushState", "replaceState"]) {
        const change = history[method];
        history[method] = function (...args) {
            historyEntries.push(args);
            return change.apply(this, args);
        };
    }

    // Observe real issuance and let a test deliver one successful response after the dialog closes.
    const fetchRequest = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
        const response = await fetchRequest(input, init);
        if (new URL(input instanceof Request ? input.url : input, location.origin).pathname === "/api/login/providers/local" && response.ok) {
            const result = await response.clone().json();
            if (result.status === "success") {
                const {access, refresh} = result.tokens;
                issued.push({digest:await digest(access.value), credentials:[access.value, refresh.value]});
                if (observation.late) {
                    await observation.late.promise;
                    observation.lateDelivered = true;
                }
            }
        }
        return response;
    };
    const post = MessagePort.prototype.postMessage;
    MessagePort.prototype.postMessage = function (message, ...args) {
        if (message?.type === "request" && ["create", "manage"].includes(message.method)) mutations.push(message.method);
        return post.call(this, message, ...args);
    };
    return vault;
}

function observeLoginWorker(digest) {
    const observed = globalThis.loginWorker = {me:[], metadataFailures:0, lostReplies:0};
    const fetchRequest = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
        const response = await fetchRequest(input, init);
        if (new URL(input instanceof Request ? input.url : input, location.origin).pathname !== "/api/me") return response;
        const authorization = (input instanceof Request ? input.headers : new Headers(init?.headers)).get("authorization");
        observed.me.push({status:response.status, digest:await digest(authorization?.slice("Bearer ".length))});
        if (!observed.changeIssuer) return response;
        observed.changeIssuer = false;
        return Response.json({...await response.json(), issuer:"https://other.example.test"});
    };

    // Fail only the next Account metadata transaction and leave the Connection transaction intact.
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, ...args) {
        if (this.name === "accounts" && value.id === observed.rejectMetadataFor && value.label === "Test User") {
            observed.metadataFailures++;
            observed.rejectMetadataFor = undefined;
            throw new DOMException("Private metadata storage diagnostic", "QuotaExceededError");
        }
        return put.call(this, value, ...args);
    };

    // Simulate transport loss after the real worker has committed and is about to acknowledge success.
    const post = MessagePort.prototype.postMessage;
    MessagePort.prototype.postMessage = function (message, ...args) {
        if (observed.loseReply && message?.type === "result" && message.value === true) {
            observed.loseReply = false;
            observed.lostReplies++;
            return post.call(this, {type:"closed", error:{code:"accounts-worker-disconnected"}});
        }
        return post.call(this, message, ...args);
    };
}

function findControl(selector, pagePath = "") {
    const roots = [document];
    for (const root of roots) {
        for (const element of root.querySelectorAll(selector)) {
            let owner = element;
            while (owner && !owner.closest("x-page")) owner = owner.getRootNode()?.host;
            if (!pagePath || owner?.closest("x-page")?.getAttribute("src")?.includes(pagePath)) return element;
        }
        for (const element of root.querySelectorAll("*")) if (element.shadowRoot) roots.push(element.shadowRoot);
    }
}

async function verifyPreferences(page, {framework, loginPath, accountsPath, password, vaultPassword}, serverLogs) {
    // Get the initialized registry through Chromium, exactly as the production runtime fixtures do.
    const {result:{objectId:prototypeObjectId}} = await page.send("Runtime.evaluate", {
        expression:`import(${JSON.stringify(framework + "xshell.js")}).then(module => module.default.prototype)`, awaitPromise:true
    });
    const {objects:{objectId}} = await page.send("Runtime.queryObjects", {prototypeObjectId});
    const bound = await page.send("Runtime.callFunctionOn", {objectId, returnByValue:true, functionDeclaration:`function () {
        const services = this.find(instance => instance._servicesInitialized)._services;
        globalThis.loginUi = {services, accounts:services.resolve("accounts")};
        return true;
    }`});
    assert.equal(bound.result.value, true, bound.exceptionDetails?.exception?.description);
    await page.evaluate(`(async () => {
        const vault = (${observeLoginDocument})(${tokenDigest});
        await vault.ready();
        await vault.initialize({password:${JSON.stringify(vaultPassword)}});
        await vault.lock();
    })()`);
    const {targetInfos} = await page.browserCommand("Target.getTargets");
    const workerUrl = new URL(accountsPath + "services/accounts/worker.js", await page.evaluate("location.origin")).href;
    const target = targetInfos.find(item => item.type === "shared_worker" && item.url === workerUrl);
    assert.ok(target, "The configured Accounts service did not start its generation's SharedWorker");
    const worker = await page.attach(target.targetId);
    await worker.send("Runtime.enable");
    await worker.evaluate(`(${observeLoginWorker})(${tokenDigest})`);

    const go = expression => page.evaluate(expression);
    const list = "/preferences/accounts.js", detail = "/preferences/accounts-detail.js";
    const picker = "/pages/dialog-picker.js", login = loginPath + "pages/login.js", unlock = "/preferences/accounts-vault-unlock.js";
    const match = (selector, scope) => `(${findControl})(${JSON.stringify(selector)},${JSON.stringify(scope ?? "")})`;
    const dialog = path => match(`x-page[layout="dialog"][src*="${path}"]`);
    const resultCount = `loginUi.activity.filter(event => event.type === "xshell:page:change" &&
        event.detail.src?.includes(${JSON.stringify(login)}) && event.detail.result === true).length`;
    const until = async (expression, message) => {
        for (let attempt = 0; attempt < 160; attempt++) {
            if (await go(`Boolean(${expression})`)) return;
            await delay(50);
        }
        const pages = await go(`loginUi.activity.filter(event => event.type === "xshell:page:load").slice(-6)
            .map(event => event.detail.src?.split(/[?#]/, 1)[0])`);
        assert.fail(message + " (recent Pages: " + pages.join(", ") + ")");
    };
    const click = async (selector, label) => {
        await until(`${selector} && !${selector}.disabled`, "Missing or disabled " + label);
        await go(`${selector}.click()`);
    };
    const button = (label, scope) => `${match(`x-button[label="${label}"]`, scope)}?.shadowRoot?.querySelector("button")`;
    const menu = label => `${match(`x-menuitem[label="${label}"]`)}?.shadowRoot?.querySelector("x-anchor")?.shadowRoot?.querySelector("a")`;
    const enter = (selector, value) => go(`(() => {
        const input = ${selector};
        input.value = ${JSON.stringify(value)};
        input.dispatchEvent(new Event("input", {bubbles:true}));
        input.dispatchEvent(new Event("change", {bubbles:true}));
    })()`);
    const selectors = `[...(${match("x-schema", login)}?.shadowRoot?.querySelector("x-template")?.shadowRoot?.querySelectorAll("x-datafield") ?? [])]
        .map(field => field.shadowRoot?.querySelector("input"))`;
    const signIn = async (username = "test-user") => {
        const host = dialog(login);
        await until(`${host}?.context?.providerId === "fixture-login" && ${host}?.src.includes("provider=fixture-login")`,
            "Preferences selected the wrong Login Provider or Page");
        await click(button("Sign in", login), "Sign in");
        await until(`(${selectors})[0]?.type === "text" && (${selectors})[1]?.type === "password"`, "LoginEndpoint password challenge did not render");
        await enter(`(${selectors})[0]`, username);
        await enter(`(${selectors})[1]`, password);
        await click(button("Continue", login), "Continue");
    };

    // Open Preferences and provision through the configured Login Page while Accounts Vault is locked.
    await click(menu("Default"), "Default menu");
    await click(menu("Manage preferences"), "Manage preferences");
    await click(menu("Accounts"), "Accounts");
    await click(`${match('x-button[tooltip="Add Account"]', list)}?.shadowRoot?.querySelector("button")`, "Add Account");
    const providers = match('x-datafield[label="Account Provider"]', picker);
    const radio = `[...(${providers}?.shadowRoot?.querySelectorAll('input[type="radio"]') ?? [])]
        .find(input => input.parentElement.textContent.includes("Fixture Login"))`;
    await click(radio, "Fixture Login");
    await click(button("Ok", picker), "Ok");
    await signIn();
    const masterPassword = `${match('x-datafield[label="Master password"]', unlock)}?.shadowRoot?.querySelector("input")`;
    await until(`${masterPassword} && loginUi.issued.length === 1`, "The worker did not open the existing Vault unlock dialog");
    assert.deepEqual(await worker.evaluate("loginWorker.me"), [{status:200, digest:await go("loginUi.issued[0].digest")}]);
    assert.equal(await go("(async () => (await loginUi.accounts.list()).length)()"), 0);
    assert.equal(await go(`Boolean(${match('x-listview[aria-label="Accounts"] x-listview-item', list)})`), false);
    assert.equal(await go('loginUi.activity.some(event => event.type === "accounts:changed")'), false);
    await enter(masterPassword, vaultPassword);
    await click(button("Unlock", unlock), "Unlock");
    await until(`!${dialog(login)} && ${match('x-listview-item[label^="login-"]', list)}`, "Provisioned Account did not appear in Preferences");
    const info = await go(`(async () => {
        const [info] = await loginUi.accounts.list();
        loginUi.owner = await loginUi.accounts.get(info.id);
        return info;
    })()`);
    assert.match(info.name, /^login-[a-f0-9-]+$/u);
    assert.deepEqual({provider:info.provider, issuer:info.issuer, subject:info.subject, label:info.label},
        {provider:"fixture-login", issuer:"https://localhost:7443", subject:"test-user", label:"Test User"});
    const connections = () => go("loginUi.owner.connections.list({interactive:false})");
    const [original] = await connections();
    assert.deepEqual({name:original.name, accountId:original.accountId, authType:original.authType, realm:original.realm},
        {name:"login-bearer", accountId:info.id, authType:"httpBearer", realm:await go('location.origin + "/api/"')});
    assert.equal(Object.hasOwn(original, "authInfo"), false);
    const fetchIdentity = () => go(`(async () => {
        const response = await loginUi.services.resolve("authFetch").fetch(location.origin + "/api/me", {connection:${JSON.stringify(info.name + ":login-bearer")}});
        return response.ok && (await response.json()).subject;
    })()`);
    assert.equal(await fetchIdentity(), "test-user");

    // Manage the actual owner through its detail Page. A normal sign-in replaces one Connection.
    await click(`${match('x-button[data-id][icon="x-edit"]', list)}?.shadowRoot?.querySelector("button")`, "Account detail");
    const manage = async username => {
        await click(button("Manage Account", detail), "Manage Account");
        await until(`${dialog(login)}?.context?.accountId === ${JSON.stringify(info.id)}`, "Manage selected a different Account");
        await signIn(username);
    };
    const currentConnection = async revision => {
        const all = await connections();
        assert.equal(all.length, 1);
        assert.deepEqual({id:all[0].id, accountId:all[0].accountId, revision:all[0].revision},
            {id:original.id, accountId:info.id, revision});
    };
    await manage();
    await until(`!${dialog(login)}`, "Reauthentication did not complete");
    await currentConnection(original.revision + 1);
    assert.equal(await fetchIdentity(), "test-user");
    assert.equal(await worker.evaluate("loginWorker.me.at(-1).digest"), await go("loginUi.issued.at(-1).digest"));

    // Exercise a different real user and a different issuer at the worker's Me response boundary.
    const rejected = async username => {
        await manage(username);
        await until(match('x-notice[type="error"]', login), "The mismatched identity was not rejected by the Login Page");
        await click(button("Cancel", login), "Cancel");
        await until(`!${dialog(login)}`, "Rejected sign-in did not close");
        await currentConnection(original.revision + 1);
    };
    await rejected("other-user");
    await worker.evaluate("loginWorker.changeIssuer = true");
    await rejected("test-user");

    // Deliver a real LoginEndpoint response after cancellation. No request should reach Accounts.
    await go("loginUi.late = Promise.withResolvers(); true");
    const beforeCancel = await go("loginUi.mutations.length");
    await manage();
    await until("loginUi.issued.length === 5", "The held LoginEndpoint response was not issued");
    await click(button("Cancel", login), "Cancel");
    await until(`!${dialog(login)}`, "Cancel did not close the active Login dialog");
    await go("loginUi.late.resolve()");
    await until("loginUi.lateDelivered", "The canceled response was not released");
    await go("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
    assert.equal(await go("loginUi.mutations.length"), beforeCancel);
    await currentConnection(original.revision + 1);

    // Seed older display metadata in this isolated Profile and fail its next refresh after sign-in.
    await go(`(async () => {
        const {services} = loginUi;
        const {indexedDBName} = await import(${JSON.stringify(framework + "utils/storage-names.js")});
        const name = indexedDBName("accounts", services.resolve("config").app.basePath, services.resolve("profiles").current.id);
        const db = await new Promise((resolve, reject) => {
            const open = indexedDB.open(name);
            open.onsuccess = () => resolve(open.result);
            open.onerror = () => reject(open.error);
        });
        await new Promise((resolve, reject) => {
            const tx = db.transaction("accounts", "readwrite");
            const store = tx.objectStore("accounts"), read = store.get(${JSON.stringify(info.id)});
            read.onsuccess = () => store.put({...read.result, label:"Former display name", revision:read.result.revision + 1});
            tx.oncomplete = resolve;
            tx.onabort = () => reject(tx.error);
        }).finally(() => db.close());
        loginUi.late = undefined;
    })()`);
    await worker.evaluate(`loginWorker.rejectMetadataFor = ${JSON.stringify(info.id)}`);
    await manage();
    await until(`!${dialog(login)}`, "A metadata storage failure prevented successful reauthentication");
    assert.equal(await worker.evaluate("loginWorker.metadataFailures"), 1);
    assert.equal(await go("loginUi.owner.getInfo().then(info => info.label)"), "Former display name");
    await currentConnection(original.revision + 2);
    assert.equal(await fetchIdentity(), "test-user");
    assert.equal(await worker.evaluate("loginWorker.me.at(-1).digest"), await go("loginUi.issued.at(-1).digest"));

    // Lose the acknowledgment of a committed mutation and reconcile by reading, without resubmitting.
    const successes = await go(resultCount);
    assert.equal(successes, 3, "Login Page results did not acknowledge each completed sign-in exactly once");
    const beforeLoss = await go("loginUi.mutations.length");
    await worker.evaluate("loginWorker.loseReply = true");
    await manage();
    await until(`!${dialog(login)} || ${match('x-notice[type="error"]', login)}`, "Lost acknowledgment left the Login Page waiting");
    assert.equal(await worker.evaluate("loginWorker.lostReplies"), 1);
    assert.equal(await go(resultCount), successes);
    if (await go(`Boolean(${dialog(login)})`)) await click(button("Cancel", login), "Cancel");
    await go("loginUi.accounts.vault.ready().then(() => true)");
    await currentConnection(original.revision + 3);
    assert.equal(await go("loginUi.mutations.length"), beforeLoss + 1);
    assert.deepEqual(await go("loginUi.mutations"), ["create", "manage", "manage", "manage", "manage", "manage"]);
    assert.deepEqual(await go("loginUi.accounts.list().then(items => items.map(({id, name, provider}) => ({id, name, provider})))"),
        [{id:info.id, name:info.name, provider:info.provider}]);

    // Check state, public events, request URLs and captured document/worker/server diagnostics without printing credentials.
    const logs = page.events.flatMap(({method, params}) => {
        if (method === "Network.requestWillBeSent") return [params.request.url];
        if (method.startsWith("Log.") || /^Runtime\.(consoleAPI|exception)/u.test(method)) return [params];
        return [];
    });
    assert.equal(await go(`(() => {
        const exposure = JSON.stringify([loginUi.activity, loginUi.historyEntries, history.state, location.href,
            loginUi.services.resolve("navigation").getXPages().map(({src, result}) => ({src, result})),
            ${JSON.stringify(logs)}, ${JSON.stringify(serverLogs())}]);
        const secrets = [${JSON.stringify(password)}, ${JSON.stringify(vaultPassword)}, "Private metadata storage diagnostic",
            ...loginUi.issued.flatMap(entry => entry.credentials)];
        return secrets.every(secret => !exposure.includes(secret));
    })()`), true, "Confidential login data appeared in navigation, events or logs");
}

for (const environment of ["Development", "Production"]) {
    test("Login Account lifecycle with real endpoints and worker in " + environment, {...chromiumOnly, timeout:120_000}, async t => {
        const temp = await realpath(tmpdir()), workspace = await mkdtemp(join(temp, "xshell-native-login-"));
        let server;
        t.after(async () => {
            if (server && server.exitCode === null && server.signalCode === null) {
                const exited = once(server, "exit");
                server.kill();
                await exited;
            }
            const path = await realpath(workspace);
            if (dirname(path) === temp && basename(path).startsWith("xshell-native-login-")) {
                await rm(path, {recursive:true, force:true, maxRetries:3});
            }
        });
        const assembly = process.env.XSHELL_TEST_ASSEMBLY ?? join(project, "bin", "Release", "net10.0", "DProjects.XShell.dll");
        if (!process.env.XSHELL_TEST_ASSEMBLY) {
            execFileSync("dotnet", ["build", join(project, "DProjects.XShell.csproj"), "--configuration", "Release", "--no-restore", "-m:1",
                "-p:UseSharedCompilation=false"], {encoding:"utf8", windowsHide:true});
        }

        // Load modules through the application's Service Worker in both directory and package mode.
        const packed = environment === "Production";
        const repository = packed ? join(workspace, "repository") : resources;
        if (packed) execFileSync("dotnet", [assembly, "pack", resources, repository], {encoding:"utf8", windowsHide:true});
        const config = JSON.parse((await readFile(new URL("config/server.auth.jsonc", repo), "utf8")).replace(/^\s*\/\/[^\r\n]*/gm, ""));
        config.server = {environment};
        config.auth.login.tokenIssuer.options.accessTokenLifetime = "00:00:10";
        config.auth.login.tokenIssuer.options.refresh.lifetime = "00:01:00";

        // The deployed Provider requires absolute HTTPS URLs. Allocate one loopback address for the app and its APIs.
        const listener = createServer().listen(0, "127.0.0.1");
        await once(listener, "listening");
        t.after(() => { if (listener.listening) return new Promise(resolve => listener.close(resolve)); });
        const expectedOrigin = "https://127.0.0.1:" + listener.address().port;
        const loginProvider = {
            label:"Fixture Login", implementation:"esm:x-accounts-login-native:/providers/account-login.js", page:"page:x-accounts-login-native:/pages/login.js",
            options:{endpoint:expectedOrigin + "/api/login", meEndpoint:expectedOrigin + "/api/me", resource:expectedOrigin + "/api/"}
        };
        config.middlewares = [
            {path:"/repository", handler:"DProjects.XShell.Middlewares." + (packed ? "StaticFilesMiddleware" : "DevRepositoryMiddleware"),
                options:{directory:repository}},
            {path:"/", handler:"DProjects.XShell.Middlewares.AppMiddleware",
                options:{root:"module:x-demo:0.9.0", repositories:["/repository/index.json"],
                    xshell:{services:{accounts:{options:{providers:{"fixture-login":loginProvider}}}}}}}
        ];
        const store = config.auth.identityStore.options.identities;
        store["other-user"] = {...store["test-user"]};
        const settings = join(workspace, "server.json");
        await writeFile(settings, JSON.stringify(config));

        // Reuse the pinned browser TLS certificate and the checked-in authentication fixture with fresh signing keys.
        const certificate = fileURLToPath(new URL("./fixtures/vault-loopback-cert.pem", import.meta.url));
        const key = fileURLToPath(new URL("./fixtures/vault-loopback-key.pem", import.meta.url));
        const pin = createHash("sha256").update(new X509Certificate(await readFile(certificate)).publicKey.export({type:"spki", format:"der"})).digest("base64");
        const access = generateKeyPairSync("ec", {namedCurve:"P-256"});
        const refresh = generateKeyPairSync("ec", {namedCurve:"P-256"});
        const env = {...process.env, ASPNETCORE_URLS:expectedOrigin, DOTNET_ENVIRONMENT:environment,
            Kestrel__Certificates__Default__Path:certificate, Kestrel__Certificates__Default__KeyPath:key,
            XSHELL_AUTH_PASSWORD_HASH:passwordHash(password),
            XSHELL_AUTH_ACCESS_PRIVATE_KEY:access.privateKey.export({type:"pkcs8", format:"pem"}),
            XSHELL_AUTH_ACCESS_PUBLIC_KEY:access.publicKey.export({type:"spki", format:"pem"}),
            XSHELL_AUTH_REFRESH_PRIVATE_KEY:refresh.privateKey.export({type:"pkcs8", format:"pem"})};
        await new Promise((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
        server = spawn("dotnet", [assembly, "server", "--config", settings], {env, windowsHide:true});
        const ready = Promise.withResolvers();
        let output = "";
        const inspect = chunk => {
            output += chunk;
            const origin = /Now listening on:\s+(https:\/\/127\.0\.0\.1:\d+)/u.exec(output)?.[1];
            if (origin) ready.resolve(origin);
        };
        server.stdout.on("data", inspect);
        server.stderr.on("data", inspect);
        server.once("error", ready.reject);
        server.once("exit", () => ready.reject(new Error("Fixture host exited.\n" + output)));
        const origin = await Promise.race([ready.promise, delay(15_000, undefined, {ref:false}).then(() => {
            throw new Error("TLS authentication fixture did not start.\n" + output);
        })]);
        const launch = async (profile, verify) => withChromiumPage(join(workspace, profile), async page => {
            await page.send("Page.navigate", {url:origin + "/"});
            let paths;
            for (let attempt = 0; attempt < 400; attempt++) {
                paths = await page.evaluate(`(async () => {
                    if (!navigator.serviceWorker.controller || !document.querySelector("x-page[layout=main]")) return;
                    const catalog = await (await fetch("/repository/index.json")).json();
                    return Object.fromEntries(["xshell", "x-accounts", "x-accounts-login-native"].map(id =>
                        [id, "/_assets/" + id + "/" + catalog.modules[id].versions["0.9.0"].baseUrl.split("/").at(-2) + "/"]));
                })()`);
                if (paths) break;
                await delay(50);
            }
            assert.ok(paths, "The application did not start");
            for (const path of Object.values(paths)) assert.match(path, packed ? /\.[a-f0-9]{64}\/$/ : /\.dev\/$/);
            await verify(page, {framework:paths.xshell, loginPath:paths["x-accounts-login-native"], accountsPath:paths["x-accounts"], password, vaultPassword});
        }, ["--ignore-certificate-errors-spki-list=" + pin]);
        await t.test("Accounts Preferences signs in through the configured Login Page and worker", () =>
            launch("ui-profile", (page, paths) => verifyPreferences(page, paths, () => output)));
        await t.test("service lifecycle, pending rollback, bearer refresh and revision races", () =>
            launch("service-profile", async (page, paths) => {
                const outcome = await page.evaluate(`(${exercise})(${JSON.stringify(paths)}).then(() => "passed", error => error.stack)`);
                assert.equal(outcome, "passed");
            }));
    });
}
