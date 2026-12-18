import assert from "node:assert/strict";
import {execFileSync, spawn} from "node:child_process";
import {createHash, X509Certificate} from "node:crypto";
import {once} from "node:events";
import {mkdtemp, mkdir, readFile, rm, writeFile} from "node:fs/promises";
import {createServer} from "node:net";
import {tmpdir} from "node:os";
import {join} from "node:path";
import test from "node:test";
import {setTimeout as delay} from "node:timers/promises";
import {fileURLToPath} from "node:url";
import {oidcAuthority} from "./fixtures/oidc-authority.mjs";
import {chromiumOnly, withChromiumPage} from "./helpers/chromium.mjs";
import OidcAccountProvider from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-accounts-login-oidc/providers/account-oidc.js";
import JsonValidator from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/json-validator.js";

const project = fileURLToPath(new URL("../../src/DProjects.XShell/", import.meta.url));
const resources = join(project, "Resources", "DProjects.XShell");
const moduleId = "x-accounts-login-oidc";
const issuerPath = "/issuer";
const password = "oidc-fixture-vault-password";
const providerPage = "page:" + moduleId + ":/pages/account-oidc.js";
const implementation = "esm:" + moduleId + ":/providers/account-oidc.js";

test("the OIDC worker verifies signed evidence against its deployment registration", async t => {
    const authority = await oidcAuthority();
    t.after(authority.close);
    const jsonValidator = new JsonValidator(), baseUrl = "https://app.example.test/mount/";
    const registration = {authority:authority.origin + issuerPath, clientId:"public-one", redirectUri:baseUrl + "callback.htm"};
    const services = development => ({resolve:id => id === "jsonValidator" ? jsonValidator : {baseUrl, development}});
    assert.equal(jsonValidator.validate(registration, OidcAccountProvider.optionsSchema).valid, true);
    assert.throws(() => new OidcAccountProvider(services(false), registration), /Invalid OpenID Connect endpoint/u);
    for (const options of [{authority:"https://user@issuer.test/"}, {authority:"https://issuer.test/?"},
        {redirectUri:"https://app.example.test/outside/"}, {redirectUri:baseUrl + "%2fcallback.htm"}, {scope:"email"},
        {scope:"openid offline_access"}, {provisioningUrl:"https://api.example.test/"}]) {
        assert.throws(() => new OidcAccountProvider(services(true), {...registration, ...options}), TypeError);
    }
    const provider = new OidcAccountProvider(services(true), registration);
    const signal = new AbortController().signal;
    const iat = Math.floor(Date.now() / 1000), nonce = "attempt-nonce";
    const claims = {iss:registration.authority, aud:registration.clientId, sub:"verified-subject", iat, exp:iat + 300, nonce,
        name:"Verified Name", given_name:"", family_name:123, email:"fixture@example.test", email_verified:false, private:"sensitive"};
    const input = (overrides = {}, signed = true) => ({idToken:authority.signToken({...claims, ...overrides}, signed), nonce,
        issuer:"https://forged.example.test", subject:"forged-subject", label:"Forged Name", claims:[{type:"role", value:"admin"}]});

    // Derive metadata only from the verified claims and skip all non-informational fields.
    const {metadata, provision} = await provider.create({input:input(), providerId:"corporate", signal});
    assert.match(metadata.name, /^oidc-[a-f0-9-]+$/u);
    assert.deepEqual(metadata, {name:metadata.name, issuer:claims.iss, subject:claims.sub, label:claims.name, claims:[
        {type:"name", value:claims.name}, {type:"email", value:claims.email}, {type:"email_verified", value:"false"}]});
    assert.equal(provision, undefined);
    for (const evidence of [input({}, false), input({iss:"https://wrong.test"}), input({aud:"wrong-client"}),
        input({aud:[claims.aud, "other"]}), input({azp:"wrong-client"}), input({iat:iat - 400}), input({exp:iat - 60}),
        input({nonce:"wrong"}), input({nonce:undefined}), input({sub:"   "}), input({sub:undefined}), input({iat:undefined}), input({exp:undefined})]) {
        await assert.rejects(provider.create({input:evidence, signal}));
    }
    const multi = await provider.create({input:input({aud:[claims.aud, "other"], azp:claims.aud}), signal});
    assert.equal(multi.metadata.subject, claims.sub);
    for (const mode of ["missing-endpoint", "discovery-issuer", "discovery-content-type", "insecure-jwks", "malformed-jwks", "unsupported-algorithm"]) {
        authority.mode = mode;
        await assert.rejects(provider.create({input:input(), signal}), mode);
    }
    authority.mode = "valid";

    // Match the exact prior identity and enforce both the opening and commit revisions.
    const original = {...metadata, revision:3};
    const writes = [];
    let snapshot = original;
    const account = {getInfo:async () => snapshot, update:async (...args) => writes.push(args)};
    const manage = (overrides, expectedRevision = original.revision) =>
        provider.manage(account, {input:{...input(overrides), expectedRevision}, signal});
    assert.equal(await manage({name:"New name"}), true);
    assert.equal(writes[0][0].label, "New name");
    assert.deepEqual(Object.keys(writes[0][0]), ["label", "claims"]);
    assert.deepEqual(writes[0][1], {expectedRevision:3});
    await assert.rejects(manage({sub:"different-subject"}));
    await assert.rejects(manage({iss:"https://different.test"}));
    await assert.rejects(manage({}, 2));
    account.getInfo = async () => {
        const observed = snapshot;
        snapshot = {...original, revision:4};
        return observed;
    };
    await assert.rejects(manage({name:"Stale name"}));
    assert.equal(writes.length, 1);
});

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

async function workerAdmission({framework, accountsPath, packed, admitted}) {
    // Send raw hellos to the actual selected worker under the same peer lock a document client uses.
    const workerUrl = new URL(accountsPath + "services/accounts/worker.js", location.href);
    const {accountsPeerLock, accountsWorkerName, VERSION} = await import(new URL("./protocol.js", workerUrl));
    const {resolveProviders} = await import(new URL("./providers/registry.js", workerUrl));
    const frameworkUrl = new URL(framework, location.href).href;
    const {indexedDBName} = await import(frameworkUrl + "utils/storage-names.js");
    const {services} = oidcTest;
    const config = services.resolve("config");
    const {id:profileId} = services.resolve("profiles").current;
    const name = accountsWorkerName(indexedDBName("accounts", config.app.basePath, profileId), workerUrl);
    const registrations = resolveProviders({providers:config.xshell.services.accounts.options.providers},
        services.resolve("resolver"), services.resolve("jsonValidator")).map(({page, ...registration}) => registration);
    const opposite = packed ? "dev" : "a".repeat(64);
    const otherGeneration = url => url.replace(packed ? /\.[a-f0-9]{64}\//u : /\.dev\//u, "." + opposite + "/");
    const reject = overrides => {
        const peerId = crypto.randomUUID();
        return navigator.locks.request(accountsPeerLock(name, peerId), async () => {
            const {port} = new SharedWorker(workerUrl, {type:"module", name, extendedLifetime:true});
            const reply = Promise.withResolvers();
            const timeout = setTimeout(() => reply.reject(new Error("Accounts hello did not receive a reply.")), 5000);
            port.onmessage = ({data}) => reply.resolve(data);
            try {
                port.postMessage({type:"hello", version:VERSION, frameworkUrl, profileId, peerId, providers:registrations, ...overrides});
                const message = await reply.promise;
                if (message.type !== "closed") throw new Error("Accounts admitted an invalid hello.");
                return message.error.code ?? message.error.message;
            } finally {
                clearTimeout(timeout);
                port.close();
            }
        });
    };

    // Exercise mode injection both before and after the writer lease is established.
    const spoofed = await reject({development:!admitted || packed});
    const mixedFramework = await reject({frameworkUrl:otherGeneration(frameworkUrl)});
    if (admitted) return {spoofed, mixedFramework};
    const malformed = await reject({frameworkUrl:new URL("../invalid/", frameworkUrl).href});
    const mixedProvider = await reject({providers:registrations.map(entry => ({...entry, url:otherGeneration(entry.url)}))});
    return {spoofed, mixedFramework, malformed, mixedProvider};
}

async function verifyPreferences(page, authority, packed) {
    // Bind tests to the live application and its actual resolved Accounts and OIDC generations.
    const go = expression => page.evaluate(expression);
    const until = async (expression, label) => {
        for (let attempt = 0; attempt < 240; attempt++) {
            if (await go("Boolean(" + expression + ")")) return;
            await delay(50);
        }
        const pages = await go(`(globalThis.oidcTest?.services.resolve("navigation").getXPages() ?? [])
            .map(({src, layout}) => ({src:src?.split(/[?#]/, 1)[0], layout}))`);
        assert.fail("Timed out waiting for " + label + ". Active Pages " + JSON.stringify(pages));
    };
    await until("navigator.serviceWorker.controller && document.querySelector('x-page[layout=main]')", "the application");
    const paths = await go(`(async () => {
        const catalog = await (await fetch("/repository/index.json")).json();
        return Object.fromEntries(["xshell", "x-accounts", "${moduleId}"].map(id =>
            [id, "/mount/_assets/" + id + "/" + catalog.modules[id].versions["0.9.0"].baseUrl.split("/").at(-2) + "/"]));
    })()`);
    for (const path of Object.values(paths)) assert.match(path, packed ? /\.[a-f0-9]{64}\/$/u : /\.dev\/$/u);
    const {result:{objectId:prototypeObjectId}} = await page.send("Runtime.evaluate", {
        expression:"import(" + JSON.stringify(paths.xshell + "xshell.js") + ").then(module => module.default.prototype)", awaitPromise:true
    });
    const {objects:{objectId}} = await page.send("Runtime.queryObjects", {prototypeObjectId});
    const bound = await page.send("Runtime.callFunctionOn", {objectId, returnByValue:true, functionDeclaration:`function () {
        const services = this.find(instance => instance._servicesInitialized)._services;
        globalThis.oidcTest = {services, accounts:services.resolve("accounts"), mutations:[]};
        const post = MessagePort.prototype.postMessage;
        MessagePort.prototype.postMessage = function (message, ...args) {
            if (message?.type === "request" && ["create", "manage"].includes(message.method)) oidcTest.mutations.push(message.method);
            return post.call(this, message, ...args);
        };
        return true;
    }`});
    assert.equal(bound.result.value, true, bound.exceptionDetails?.exception?.description);

    // Exercise the real handshake before a valid client owns the worker, then try changing mode from another port.
    const admission = {framework:paths.xshell, accountsPath:paths["x-accounts"], packed};
    const probe = admitted => go(`(${workerAdmission})(${JSON.stringify({...admission, admitted})})`);
    const rejected = {spoofed:"accounts-protocol-incompatible", mixedFramework:"accounts-context-invalid"};
    assert.deepEqual(await probe(false), {...rejected, malformed:"accounts-context-invalid", mixedProvider:"Invalid Account Provider asset."});

    // Begin with a locked Vault so the worker must reserve a pending Account while waiting for unlock.
    const vault = "oidcTest.accounts.vault";
    await go(vault + ".ready()");
    await go(vault + ".initialize({password:" + JSON.stringify(password) + "})");
    await go(vault + ".lock()");
    assert.deepEqual(await probe(true), rejected);
    const workerUrl = new URL(paths["x-accounts"] + "services/accounts/worker.js", authority.appOrigin).href;
    const {targetInfos} = await page.browserCommand("Target.getTargets");
    const target = targetInfos.find(item => item.type === "shared_worker" && item.url === workerUrl);
    assert.ok(target, "The real Accounts SharedWorker is running");
    const worker = await page.attach(target.targetId);
    await worker.send("Runtime.enable");
    await worker.evaluate(`(() => {
        globalThis.oidcWorker = {discovery:0, keys:0, provision:0, loseReply:false};
        const fetchResource = globalThis.fetch;
        globalThis.fetch = (input, ...args) => {
            const path = new URL(input instanceof Request ? input.url : input).pathname;
            if (path.endsWith("/.well-known/openid-configuration")) oidcWorker.discovery++;
            if (path.endsWith("/jwks")) oidcWorker.keys++;
            if (path.endsWith("/provision")) oidcWorker.provision++;
            return fetchResource(input, ...args);
        };
        const post = MessagePort.prototype.postMessage;
        MessagePort.prototype.postMessage = function (message, ...args) {
            if (oidcWorker.loseReply && message?.type === "result" && message.value === true) {
                oidcWorker.loseReply = false;
                return post.call(this, {type:"closed", error:{code:"accounts-worker-disconnected"}});
            }
            return post.call(this, message, ...args);
        };
    })()`);
    // Invoke the Provider directly so its transport decision is independent of the Page's configuration check.
    assert.equal(await go(`oidcTest.accounts.createWithProvider("insecure", {idToken:"fixture", nonce:"fixture"})
        .then(() => "admitted", error => error.code)`), "account-provider-unavailable");
    assert.equal(await worker.evaluate("oidcWorker.discovery"), 0);

    const list = "/preferences/accounts.js", detail = "/preferences/accounts-detail.js";
    const picker = "/pages/dialog-picker.js", oidc = "/pages/account-oidc.js", unlock = "/preferences/accounts-vault-unlock.js";
    const match = (selector, scope = "") => "(" + findControl + ")(" + JSON.stringify(selector) + "," + JSON.stringify(scope) + ")";
    const dialog = match('x-page[layout="dialog"][src*="' + oidc + '"]');
    const button = (label, scope) => match('x-button[label="' + label + '"]', scope) + '?.shadowRoot?.querySelector("button")';
    const menu = label => match('x-menuitem[label="' + label + '"]') + '?.shadowRoot?.querySelector("x-anchor")?.shadowRoot?.querySelector("a")';
    const click = async (selector, label) => {
        await until(selector + " && !" + selector + ".disabled", label);
        await go(selector + ".click()");
    };
    const begin = async (label = "Fixture OIDC") => {
        await click(match('x-button[tooltip="Add Account"]', list) + '?.shadowRoot?.querySelector("button")', "Add Account");
        const providers = match('x-datafield[label="Account Provider"]', picker);
        const choice = `[...(${providers}?.shadowRoot?.querySelectorAll('input[type="radio"]') ?? [])]
            .find(input => input.parentElement.textContent.trim() === ${JSON.stringify(label)})`;
        await click(choice, label);
        await click(button("Ok", picker), "Ok");
        await until(dialog + "?.context?.providerId", "OIDC Provider dialog");
    };
    const signIn = async label => {
        const control = button(label, oidc);
        await until(control + " && !" + control + ".disabled", label);
        const {x, y} = await go(`(() => {
            const button = ${control};
            button.scrollIntoView({block:"center"});
            const rect = button.getBoundingClientRect();
            return {x:rect.x + rect.width / 2, y:rect.y + rect.height / 2};
        })()`);
        await page.send("Input.dispatchMouseEvent", {type:"mousePressed", x, y, button:"left", clickCount:1});
        await page.send("Input.dispatchMouseEvent", {type:"mouseReleased", x, y, button:"left", clickCount:1});
    };
    const close = async () => { await click(button("Close", oidc), "Close"); await until("!" + dialog, "OIDC Page close"); };
    const failure = () => until(match('x-notice[type="error"]', oidc), "OIDC workflow error");
    const accounts = () => go("oidcTest.accounts.list()");
    const targets = async () => (await page.browserCommand("Target.getTargets")).targetInfos;
    const waitingPopup = async () => {
        for (let i = 0; i < 100; i++) {
            const popup = (await targets()).find(target => target.url.startsWith(authority.origin + issuerPath + "/authorize"));
            if (popup) return popup.targetId;
            await delay(30);
        }
        assert.fail("OIDC authorization popup did not reach the authority");
    };
    const popupClosed = async targetId => {
        for (let i = 0; i < 100; i++) {
            if (!(await targets()).some(target => target.targetId === targetId)) return;
            await delay(30);
        }
        assert.fail("OIDC authorization popup was left open");
    };

    // Enroll through the actual provider picker and cross-origin authorization popup.
    await click(menu("Default"), "Default menu");
    await click(menu("Manage preferences"), "Preferences");
    await click(menu("Accounts"), "Accounts");
    await begin();
    assert.equal(authority.requests.length, 0);
    await signIn("Sign in");
    const input = match('x-datafield[label="Master password"]', unlock) + '?.shadowRoot?.querySelector("input")';
    await until(input, "worker Vault unlock");
    assert.deepEqual(await accounts(), []);
    assert.deepEqual(await worker.evaluate("oidcWorker"), {discovery:1, keys:1, provision:1, loseReply:false});
    await go(`(() => {
        const input = ${input};
        input.value = ${JSON.stringify(password)};
        input.dispatchEvent(new Event("input", {bubbles:true}));
        input.dispatchEvent(new Event("change", {bubbles:true}));
    })()`);
    await click(button("Unlock", unlock), "Unlock");
    await until("!" + dialog + " && " + match('x-listview-item[label^="oidc-"]', list), "Account publication");
    const [info] = await accounts();
    assert.deepEqual({provider:info.provider, issuer:info.issuer, subject:info.subject, label:info.label},
        {provider:"corporate", issuer:authority.origin + issuerPath, subject:authority.subject, label:authority.name});
    const owner = "oidcTest.accounts.get(" + JSON.stringify(info.id) + ")";
    const inventory = () => go(owner + ".then(async account => ({secrets:await account.secrets.list(), connections:await account.connections.list()}))");
    const storedCounts = () => go(`(async () => {
        const {indexedDBName} = await import(${JSON.stringify(paths.xshell + "utils/storage-names.js")});
        const {services} = oidcTest;
        const name = indexedDBName("accounts", services.resolve("config").app.basePath, services.resolve("profiles").current.id);
        const db = await new Promise((resolve, reject) => {
            const request = indexedDB.open(name);
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
        const stores = ["accounts", "secrets", "connections"];
        try {
            const tx = db.transaction(stores);
            return await Promise.all(stores.map(store => new Promise((resolve, reject) => {
                const count = tx.objectStore(store).count();
                count.onsuccess = () => resolve(count.result);
                count.onerror = () => reject(count.error);
            })));
        } finally { db.close(); }
    })()`);
    assert.equal(await go(owner + '.then(account => account.secrets.get("provisioned"))'), authority.secret);
    const original = await inventory();
    assert.deepEqual(original.secrets.map(({name, accountId}) => ({name, accountId})), [{name:"provisioned", accountId:info.id}]);
    assert.deepEqual(original.connections.map(({name, accountId}) => ({name, accountId})), [{name:"service", accountId:info.id}]);
    for (const confidential of [authority.secret, authority.connection]) assert.ok(!JSON.stringify(original).includes(confidential));
    const authorization = authority.requests.find(request => request.route === "authorize");
    assert.equal(authorization.resource, authority.origin + "/api");
    assert.equal(authorization.callback, paths[moduleId] + "callback/return.htm");

    // Verify callback handling and worker-side rejection paths using the same actual sign-in controls.
    for (const mode of packed ? ["bad-signature"] : ["bad-state", "bad-nonce", "bad-issuer", "bad-audience", "bad-signature", "expired",
        "invalid-azp", "missing-iat", "missing-token", "malformed-jwks", "insecure-jwks", "unauthenticated", "unauthorized",
        "redirect", "invalid-provisioning", "duplicate-resources", "partial-failure"]) {
        authority.mode = mode;
        const before = await go("oidcTest.mutations.length");
        await begin();
        await signIn("Sign in");
        await failure();
        await close();
        assert.equal((await accounts()).length, 1, mode);
        if (mode === "bad-state" || mode === "bad-nonce") assert.equal(await go("oidcTest.mutations.length"), before, mode);
        if (mode === "partial-failure") assert.deepEqual(await storedCounts(), [1, 1, 1], "The worker rolled back the pending Account and its Secret");
    }
    if (!packed) {
        for (const mode of ["denied", "close"]) {
            authority.mode = mode;
            await begin();
            await signIn("Sign in");
            await until(match('x-notice[label="Sign-in cancelled"]', oidc), mode);
            await close();
        }

        // Exercise the existing timeout and cancel an active provisioning fetch.
        authority.mode = "wait";
        await begin();
        await go(`globalThis.originalTimeout = AbortSignal.timeout;
            AbortSignal.timeout = ms => originalTimeout(ms === 300000 ? 200 : ms)`);
        await signIn("Sign in");
        await failure();
        assert.match(await go(match('x-notice[type="error"]', oidc) + ".message"), /timed out/u);
        await go("AbortSignal.timeout = originalTimeout");
        await close();
        authority.mode = "provisioning-wait";
        const prior = authority.requests.filter(request => request.route === "provision").length;
        await begin();
        await signIn("Sign in");
        for (let i = 0; i < 100 && !authority.releaseProvisioning; i++) await delay(30);
        assert.equal(authority.requests.filter(request => request.route === "provision").length, prior + 1);
        assert.equal((await accounts()).length, 1);
        await close();
        authority.releaseProvisioning();
    }
    assert.ok(!authority.requests.some(request => request.route === "unexpected"));

    // Reauthenticate the same Account and preserve its resource IDs and revisions.
    authority.mode = "valid";
    await click(match('x-button[data-id][icon="x-edit"]', list) + '?.shadowRoot?.querySelector("button")', "Account detail");
    const openManage = async () => {
        await click(button("Manage Account", detail), "Manage Account");
        await until(dialog + "?.context?.accountId === " + JSON.stringify(info.id), "Account reauthentication");
    };
    const manage = async () => { await openManage(); await signIn("Reauthenticate"); };
    authority.name = "Alex Updated";
    await openManage();
    await click(button("Account details", oidc), "Account details");
    const inspection = match('x-page[layout="dialog"][src*="' + detail + '"]');
    await until(inspection + "?.src.includes(" + JSON.stringify(info.id) + ")", "read-only Account inspection");
    await go(inspection + ".close()");
    await signIn("Reauthenticate");
    await until("!" + dialog, "successful reauthentication");
    assert.equal((await accounts())[0].label, authority.name);
    assert.equal(authority.requests.findLast(request => request.route === "authorize").prompt, "login");
    assert.equal(authority.requests.findLast(request => request.route === "authorize").resource, null);
    assert.deepEqual(await inventory(), original);
    authority.subject = "different-subject";
    await manage();
    await failure();
    await close();
    assert.equal((await accounts())[0].subject, info.subject);

    // A Vault session change retires an open popup before any Account mutation can be submitted.
    if (!packed) {
        authority.mode = "wait";
        const beforeLock = await go("oidcTest.mutations.length");
        await manage();
        const popup = await waitingPopup();
        await go(vault + ".lock()");
        await until("!" + dialog, "retired Vault session dialog");
        await popupClosed(popup);
        assert.equal(await go("oidcTest.mutations.length"), beforeLock);
        await go(vault + ".unlock({password:" + JSON.stringify(password) + "})");
        authority.mode = "valid";
    }

    // Lose the acknowledgment of a committed mutation and require reconciliation without replay.
    authority.subject = info.subject;
    authority.name = "Alex Reconciled";
    const before = await go("oidcTest.mutations.length");
    await worker.evaluate("oidcWorker.loseReply = true");
    await manage();
    await failure();
    assert.match(await go(match('x-notice[type="error"]', oidc) + ".message"), /may have completed/u);
    assert.equal(await go(button("Reauthenticate", oidc) + ".disabled"), true);
    await close();
    assert.equal(await go("oidcTest.mutations.length"), before + 1);
    assert.equal((await accounts())[0].label, authority.name);
    assert.equal((await accounts()).length, 1);

    // A separate registration can enroll a metadata-only Account without a resource request.
    await click(button("Close", detail), "Account detail Close");
    const provisioningRequests = authority.requests.filter(request => request.route === "provision").length;
    await begin("Metadata only");
    await signIn("Sign in");
    await until("!" + dialog, "metadata-only enrollment");
    const metadataOnly = (await accounts()).find(account => account.provider === "simple");
    assert.equal(metadataOnly?.subject, info.subject);
    assert.equal(authority.requests.filter(request => request.route === "provision").length, provisioningRequests);
    const publicState = await go(`JSON.stringify([history.state, location.href, Object.entries(localStorage), Object.entries(sessionStorage),
        oidcTest.services.resolve("navigation").getXPages().map(({src, result}) => ({src, result}))])`);
    const logs = JSON.stringify(page.events.filter(event => /Console|consoleAPICalled|exceptionThrown/u.test(event.method)));
    for (const value of [password, authority.access, authority.refresh, authority.secret, authority.connection]) {
        assert.ok(!publicState.includes(value) && !logs.includes(value), "Credentials leaked from the workflow");
    }

    // Changing Profile during an unfinished popup retires the old document and starts with its own inventory.
    if (!packed) {
        const profiles = 'oidcTest.services.resolve("profiles")';
        await go(profiles + '.create({id:"oidc-other",label:"OIDC test profile"})');
        authority.mode = "wait";
        await begin();
        await signIn("Sign in");
        const popup = await waitingPopup();
        const loaded = page.events.filter(event => event.method === "Page.loadEventFired").length;
        await page.send("Runtime.evaluate", {expression:`void ${profiles}.select("oidc-other")`});
        for (let i = 0; i < 120 && page.events.filter(event => event.method === "Page.loadEventFired").length === loaded; i++) await delay(50);
        assert.ok(page.events.filter(event => event.method === "Page.loadEventFired").length > loaded, "Profile selection reloaded the app");
        await until(`(${match('x-menuitem[label="OIDC test profile"]')})`, "new Profile");
        await popupClosed(popup);
    }
}

for (const environment of ["Development", "Production"]) {
    test("OIDC Accounts Preferences and popup through the real worker in " + environment, {...chromiumOnly, timeout:150_000}, async t => {
        const workspace = await mkdtemp(join(tmpdir(), "xshell-oidc-"));
        const certificate = fileURLToPath(new URL("./fixtures/vault-loopback-cert.pem", import.meta.url));
        const key = fileURLToPath(new URL("./fixtures/vault-loopback-key.pem", import.meta.url));
        const tls = {cert:await readFile(certificate), key:await readFile(key)};
        const packed = environment === "Production";
        // Keep the Development loopback allowance under test and exercise strict HTTPS discovery in Production.
        const authority = await oidcAuthority(packed ? {tls} : undefined);
        let server;
        t.after(async () => {
            authority.close();
            if (server && server.exitCode === null && server.signalCode === null) {
                const exited = once(server, "exit");
                server.kill();
                await exited;
            }
            await rm(workspace, {recursive:true, force:true, maxRetries:3});
        });
        const assembly = process.env.XSHELL_TEST_ASSEMBLY ?? join(project, "bin", "Release", "net10.0", "DProjects.XShell.dll");
        if (!process.env.XSHELL_TEST_ASSEMBLY) execFileSync("dotnet", ["build", join(project, "DProjects.XShell.csproj"),
            "--configuration", "Release", "--no-restore", "-m:1", "-p:UseSharedCompilation=false"], {encoding:"utf8", windowsHide:true});
        const pack = source => execFileSync("dotnet", [assembly, "pack", source, repository], {encoding:"utf8", windowsHide:true});

        // Publish a small fixture root with the Cookbook's Preferences and the optional OIDC module.
        const fixture = join(workspace, "fixture", "oidc-test-app");
        await mkdir(fixture, {recursive:true});
        await writeFile(join(fixture, "index.json"), JSON.stringify({type:"module", id:"oidc-test-app", version:"1.0.0", label:"OIDC fixture", copyright:"", icon:"",
            dependencies:{"x-demo":"module:x-demo:0.9.0", [moduleId]:"module:" + moduleId + ":0.9.0"}}));
        const repository = packed ? join(workspace, "repository") : resources;
        if (packed) { pack(resources); pack(fixture); }
        const listener = createServer().listen(0, "127.0.0.1");
        await once(listener, "listening");
        authority.appOrigin = "https://127.0.0.1:" + listener.address().port;
        await new Promise((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
        const provision = {label:"Fixture OIDC", implementation, page:providerPage, options:{authority:authority.origin + issuerPath,
            clientId:"public-one", provisioningUrl:authority.origin + issuerPath + "/provision", provisioningResource:authority.origin + "/api"}};
        const simple = {label:"Metadata only", implementation, page:providerPage, options:{authority:authority.origin + issuerPath, clientId:"public-two"}};
        const insecure = {label:"Insecure OIDC", implementation, page:providerPage, options:{
            authority:(packed ? authority.origin.replace("https:", "http:") : "http://identity.example.test") + issuerPath, clientId:"public-two"
        }};
        const dev = "DProjects.XShell.Middlewares.DevRepositoryMiddleware";
        const settings = {server:{environment}, middlewares:[
            {path:"/repository", handler:packed ? "DProjects.XShell.Middlewares.StaticFilesMiddleware" : dev, options:{directory:repository}},
            ...(!packed ? [{path:"/fixture", handler:dev, options:{directory:join(workspace, "fixture")}}] : []),
            {path:"/mount", handler:"DProjects.XShell.Middlewares.AppMiddleware", options:{root:"module:oidc-test-app:1.0.0",
                repositories:["/repository/index.json", ...(!packed ? ["/fixture/index.json"] : [])],
                contentSecurityPolicy:"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; frame-src 'self' blob:; connect-src 'self' " + authority.origin,
                xshell:{services:{accounts:{options:{providers:{corporate:provision, simple, insecure}}}}}}}
        ]};
        const config = join(workspace, "server.json");
        await writeFile(config, JSON.stringify(settings));
        const env = {...process.env, ASPNETCORE_URLS:authority.appOrigin, DOTNET_ENVIRONMENT:environment,
            Kestrel__Certificates__Default__Path:certificate, Kestrel__Certificates__Default__KeyPath:key};
        server = spawn("dotnet", [assembly, "server", "--config", config], {env, windowsHide:true});
        const ready = Promise.withResolvers();
        let logs = "";
        const inspect = chunk => {
            logs += chunk;
            if (logs.includes("Now listening on:")) ready.resolve();
        };
        server.stdout.on("data", inspect);
        server.stderr.on("data", inspect);
        server.once("error", ready.reject);
        server.once("exit", () => ready.reject(new Error("OIDC fixture host exited.\n" + logs)));
        await Promise.race([ready.promise, delay(15_000, undefined, {ref:false}).then(() => { throw new Error("OIDC fixture failed to start.\n" + logs); })]);
        const pin = createHash("sha256").update(new X509Certificate(tls.cert).publicKey.export({type:"spki", format:"der"})).digest("base64");
        await withChromiumPage(join(workspace, "chromium"), async page => {
            await page.send("Page.navigate", {url:authority.appOrigin + "/mount/"});
            await verifyPreferences(page, authority, packed);
        }, ["--ignore-certificate-errors-spki-list=" + pin]);
    });
}
