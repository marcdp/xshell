import assert from "node:assert/strict";
import {once} from "node:events";
import {mkdtemp, readFile, rm} from "node:fs/promises";
import {createServer} from "node:http";
import {tmpdir} from "node:os";
import {join} from "node:path";
import test from "node:test";
import {setTimeout as delay} from "node:timers/promises";
import {chromiumOnly, withChromiumPage} from "./helpers/chromium.mjs";
import {fillModuleDefaults, composeModuleIndexes, normalizeConfiguration} from "./helpers/module-index-composition.mjs";
import {oidcAuthority} from "./fixtures/oidc-authority.mjs";
import Identities from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/identities/identities.js";
import JsonValidator from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/json-validator.js";
import Resolver from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/resolver.js";
import ContractSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/contract.schema.json" with {type:"json"};
import ModuleSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/module.schema.json" with {type:"json"};
import Oidc from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-login-oidc/providers/identity-oidc.js";

const root = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/", import.meta.url);
const reference = "esm:x-login-oidc:identity-provider";

test("the optional OIDC module contributes a local implementation for explicit, independent registrations", async () => {
    const readManifest = async id => JSON.parse((await readFile(new URL(id + "/index.jsonc", root), "utf8"))
        .replace(/^\s*\/\/[^\r\n]*/gm, ""));
    const make = (name, manifest) => {
        const module = {name, version:"0.9.0", hash:"dev", assetsPath:`/_assets/${name}/0.9.0.dev`,
            indexUrl:`https://example.test/${name}/index.json`, assetsUrl:`https://example.test/${name}/`,
            dependencies:manifest.dependencies ?? {}};
        if (name === "x-login-oidc") manifest.files = [];
        return {...module, manifest:normalizeConfiguration(manifest, module)};
    };
    const [framework, core, oidc] = await Promise.all(["xshell", "x", "x-login-oidc"].map(async id => make(id, await readManifest(id))));
    const makeApp = (extensions, providers = {}) => make("product", {id:"product", dependencies:{x:"module:x:latest", ...extensions},
        xshell:{services:{identities:{options:{providers}}}}});
    const rootOnly = makeApp({}), jsonValidator = new JsonValidator();
    const base = composeModuleIndexes([framework, core, rootOnly], rootOnly);
    assert.deepEqual(Object.keys(base.xshell.services.identities.options.providers), ["manual"]);
    assert.equal(base.xshell.resolver.esm["x-login-oidc:identity-provider"], undefined);
    const options = {authority:"https://identity.example.test", clientId:"public", redirectUri:"https://app.example.test/mount/oidc/return.htm"};
    const registration = (label, overrides = {}) => ({label, implementation:reference, options:{...options, ...overrides}});
    const product = makeApp({"x-login-oidc":"module:x-login-oidc:latest"}, {
        first:registration("First"), second:registration("Second", {authority:"https://other.example.test/issuer", clientId:"second"}),
        insecure:registration("Insecure", {authority:"http://identity.example.test"}), secret:registration("Secret", {clientSecret:"invalid"})
    });
    const config = fillModuleDefaults(composeModuleIndexes([framework, core, oidc, product], product));
    assert.equal(config.xshell.resolver.esm["x-login-oidc:identity-provider"].src, "/_assets/x-login-oidc/0.9.0.dev/providers/identity-oidc.js");
    const validation = jsonValidator.validate(config.modules["x-login-oidc"], ModuleSchema, {[ContractSchema.$id]:ContractSchema});
    assert.equal(validation.valid, true, JSON.stringify(validation.errors));
    config.app = {baseUrl:"https://app.example.test/mount/", basePath:"/mount", environment:"Production"};
    const resolver = new Resolver({config});
    assert.equal(resolver.resolve(reference).url, "https://app.example.test/mount/_assets/x-login-oidc/0.9.0.dev/providers/identity-oidc.js");
    const identities = new Identities({bus:{}, config, jsonValidator, services:{resolve:name => name === "config" ? config : undefined},
        loader:{load:async ref => ref === reference ? Oidc : undefined}}, config.xshell.services.identities.options);
    try { assert.deepEqual((await identities.listProviders()).map(({id}) => id), ["first", "second"]); }
    finally { identities.dispose(); }
    const services = {resolve:() => config};
    for (const overrides of [{authority:"https://identity.example.test/tenant/../issuer"}, {authority:"https://identity.example.test?query"},
        {authority:"https://user@identity.example.test"}, {redirectUri:"https://app.example.test/other/return.htm"},
        {redirectUri:"https://other.example.test/mount/return.htm"}, {redirectUri:"https://app.example.test/mount/return.htm?next=x"},
        {scope:"email"}, {scope:"openid offline_access"}, {provisioningUrl:"https://api.example.test/provision"}]) {
        assert.throws(() => new Oidc(services, {...options, ...overrides}), TypeError);
    }
});

async function installBrowserWorkflow() {
    // Install the real worker and register the same generation mapping as Development bootstrap.
    const mount = location.pathname.slice(0, -1), assetRoot = location.origin + mount + "/_assets/x-login-oidc/0.9.0.dev";
    const controlled = new Promise(resolve => navigator.serviceWorker.addEventListener("controllerchange", resolve, {once:true}));
    await navigator.serviceWorker.register("./sw.js");
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) await controlled;
    const worker = new MessageChannel();
    const mapped = new Promise((resolve, reject) => {
        worker.port1.onmessage = ({data}) => {
            worker.port1.close();
            if (data.type === "registered") resolve();
            else reject(new Error("OIDC fixture asset mapping failed: " + data.message));
        };
    });
    navigator.serviceWorker.controller.postMessage({type:"registerMappings", mappingVersion:2, payload:{rules:[
        {src:assetRoot, dst:location.origin + "/resources/x-login-oidc/"}
    ]}}, [worker.port2]);
    await mapped;

    // Use real Identity and Vault services and the Page controller. This fixture supplies the stack presentation.
    const {default: Oidc} = await import(assetRoot + "/providers/identity-oidc.js");
    const {default: workflowPage} = await import(assetRoot + "/pages/identity-oidc.js");
    const {default: Identities} = await import("/resources/xshell/services/identities/identities.js");
    const {default: Vault} = await import("/resources/xshell/services/vault/vault.js");
    const {default: JsonValidator} = await import("/resources/xshell/services/json-validator.js");
    const {indexedDBName} = await import("/resources/xshell/utils/storage-names.js");
    const authority = new URL(location.href).searchParams.get("authority");
    const config = {app:{basePath:mount, baseUrl:location.origin + mount + "/", environment:"Development"}};
    const jsonValidator = new JsonValidator(), vault = new Vault({config}), bus = {emit() {}};
    const navigation = {navigate:({context}) => {
        const done = Promise.withResolvers();
        const state = {...workflowPage.state};
        const controller = workflowPage.controller({state, context, page:{close:result => {
            controller.unload();
            done.resolve(result);
        }}});
        window.workflow = {state, controller};
        void controller.load();
        return done.promise;
    }};
    const services = {resolve:name => ({vault, config, jsonValidator, navigation})[name]};
    const registration = (label, options) => ({label, implementation:"esm:x-login-oidc:identity-provider", options});
    const identities = new Identities({config, bus, services, jsonValidator, loader:{load:async () => Oidc}}, {providers:{
        first:registration("First", {authority:authority + "/issuer", clientId:"public-one", scope:"openid profile email"}),
        second:registration("Second", {authority:authority + "/other", clientId:"public-two",
            provisioningUrl:authority + "/other/provision", provisioningResource:authority + "/api"})
    }});
    await vault.initialize({password:"OIDC fixture vault password"});
    window.fixture = {
        begin(provider, id) {
            window.workflow = undefined;
            this.outcome = undefined;
            this.abort = new AbortController();
            const work = id ? identities.manage(id, undefined, {provider, signal:this.abort.signal}) : identities.createWithProvider(provider);
            void work.then(async result => {
                this.outcome = result?.getInfo ? await result.getInfo() : (result ?? null);
            }, error => { this.outcome = {error:error.message}; });
        },
        async inventory() { return identities.list(); },
        async orphanCount() { return (await vault.orphans.list()).length; },
        async resources(id) {
            const identity = await identities.get(id);
            const secret = await identity.secrets.get("provisioned");
            const connection = await identity.connections.getInfo("service");
            return {secret, authType:connection.authType, owner:connection.identityId};
        },
        async storage() {
            const request = pending => new Promise((resolve, reject) => {
                pending.onsuccess = () => resolve(pending.result);
                pending.onerror = () => reject(pending.error);
            });
            const db = await request(indexedDB.open(indexedDBName("vault", mount, "default")));
            const tx = db.transaction(["secrets", "connections"]);
            const records = await Promise.all(["secrets", "connections"].map(store => request(tx.objectStore(store).getAll())));
            db.close();
            return JSON.stringify({records, local:Object.entries(localStorage), session:Object.entries(sessionStorage), identities:await identities.list()});
        }
    };
    document.querySelector("button").onclick = () => window.workflow?.controller.signIn();
}

test("Chromium runs the real popup code flow and keeps provisioned credentials within Vault", {...chromiumOnly, timeout:90_000}, async t => {
    const authority = await oidcAuthority();
    const profile = await mkdtemp(join(tmpdir(), "xshell-oidc-browser-"));
    const app = createServer(async (request, response) => {
        const pathname = new URL(request.url, "http://localhost").pathname;
        const csp = "default-src 'self'; script-src 'self'; connect-src 'self' " + authority.origin;
        if (/^\/mount(?:-two)?\/$/u.test(pathname)) return response.writeHead(200, {"Content-Type":"text/html", "Content-Security-Policy":csp})
            .end('<!doctype html><button>Sign in</button><script type="module" src="./test.js"></script>');
        if (/^\/mount(?:-two)?\/test\.js$/u.test(pathname)) {
            return response.writeHead(200, {"Content-Type":"text/javascript"}).end(`await (${installBrowserWorkflow})();`);
        }
        const file = /^\/mount(?:-two)?\/sw\.js$/u.test(pathname) ? "/resources/xshell/bootstrap/sw.js" : pathname;
        if (/^\/resources\/[\w./-]+\.(?:js|htm)$/u.test(file)) {
            try {
                const bytes = await readFile(new URL(file.slice("/resources/".length), root));
                return response.writeHead(200, {"Content-Type":file.endsWith(".htm") ? "text/html" : "text/javascript"}).end(bytes);
            } catch { /* Missing fixture asset. */ }
        }
        response.writeHead(404).end();
    });
    t.after(async () => {
        app.close();
        authority.close();
        await rm(profile, {recursive:true, force:true, maxRetries:3});
    });
    app.listen(0, "127.0.0.1");
    await once(app, "listening");
    authority.appOrigin = "http://127.0.0.1:" + app.address().port;

    await withChromiumPage(profile, async page => {
        const wait = async (expression, label, tab = page) => {
            for (let i = 0; i < 150; i++) {
                if (await tab.evaluate(expression)) return;
                await delay(50);
            }
            throw new Error("Timed out waiting for " + label + ". State " + JSON.stringify(await tab.evaluate("window.workflow?.state")));
        };
        const start = async (provider = "first", id, tab = page) => {
            await tab.evaluate(`fixture.begin(${JSON.stringify(provider)}, ${JSON.stringify(id)})`);
            await wait("workflow?.state.ready", "workflow", tab);
        };
        const click = async (tab = page) => {
            await tab.send("Input.dispatchMouseEvent", {type:"mousePressed", x:25, y:17, button:"left", clickCount:1});
            await tab.send("Input.dispatchMouseEvent", {type:"mouseReleased", x:25, y:17, button:"left", clickCount:1});
        };
        const outcome = async (tab = page) => {
            await wait("fixture.outcome !== undefined", "Identity service", tab);
            return tab.evaluate("fixture.outcome");
        };
        const error = async pattern => {
            await wait("!workflow.state.busy && !!workflow.state.error", "safe workflow error");
            const message = await page.evaluate("workflow.state.error");
            assert.match(message, pattern);
            assert.doesNotMatch(message, /fixture|confidential|Bearer/u);
            await page.evaluate("workflow.controller.cancel()");
            await outcome();
        };

        await page.send("Page.navigate", {url:authority.appOrigin + "/mount/?authority=" + encodeURIComponent(authority.origin)});
        await wait("!!window.fixture", "test setup");
        await start();
        assert.deepEqual(authority.requests, []);
        await click();
        const first = await outcome();
        assert.equal(first.provider, "first");
        assert.equal(first.issuer, authority.origin + "/issuer");
        assert.equal(first.subject, "account-123");
        assert.match(first.name, /^oidc-[a-f0-9-]+$/u);
        assert.deepEqual(first.claims, [{type:"name", value:"Alex Fixture"}, {type:"email", value:"profile@example.test"},
            {type:"email_verified", value:"false"}]);

        authority.name = "Alex Updated";
        await start("first", first.id);
        await click();
        assert.equal(await outcome(), true);
        assert.equal((await page.evaluate("fixture.inventory()"))[0].label, "Alex Updated");
        assert.equal(authority.requests.findLast(request => request.route === "authorize").prompt, "login");
        authority.subject = "different-account";
        await start("first", first.id);
        await click();
        await error(/original account/u);
        assert.equal((await page.evaluate("fixture.inventory()"))[0].subject, first.subject);
        authority.subject = first.subject;

        for (const mode of ["bad-state", "bad-nonce", "bad-issuer", "bad-audience", "bad-signature", "expired", "missing-token"]) {
            authority.mode = mode;
            await start();
            await click();
            await error(/could not be verified/u);
        }
        for (const mode of ["denied", "close"]) {
            authority.mode = mode;
            await start();
            await click();
            await wait("workflow.state.cancelled", mode);
            await page.evaluate("workflow.controller.cancel()");
            assert.equal(await outcome(), null);
        }
        authority.mode = "wait";
        const latest = authority.requests.filter(request => request.route === "authorize").length;
        await start("first", first.id);
        await click();
        for (let i = 0; i < 100 && authority.requests.filter(request => request.route === "authorize").length === latest; i++) await delay(20);
        assert.equal(authority.requests.filter(request => request.route === "authorize").length, latest + 1);
        await page.evaluate('fixture.abort.abort(new Error("Management retired"))');
        assert.deepEqual(await outcome(), {error:"Management retired"});
        const targets = await page.browserCommand("Target.getTargets");
        assert.equal(targets.targetInfos.some(target => target.url.includes("/issuer/authorize")), false);

        authority.mode = "valid";
        await start("second");
        await click();
        const second = await outcome();
        assert.equal(second.provider, "second");
        assert.equal(second.issuer, authority.origin + "/other");
        assert.deepEqual(await page.evaluate(`fixture.resources(${JSON.stringify(second.id)})`),
            {secret:authority.secret, authType:"httpBasic", owner:second.id});
        const authorize = authority.requests.findLast(request => request.route === "authorize");
        assert.equal(authorize.client, "public-two");
        assert.equal(authorize.resource, authority.origin + "/api");

        for (const mode of ["unauthenticated", "unauthorized", "redirect", "invalid-provisioning", "partial-failure"]) {
            authority.mode = mode;
            await start("second");
            await click();
            if (mode === "partial-failure") assert.match((await outcome()).error, /could not provision resources/u);
            else await error(/did not return authorized/u);
        }
        authority.mode = "provisioning-wait";
        const provisions = authority.requests.filter(request => request.route === "provision").length;
        await start("second");
        await click();
        for (let i = 0; i < 100 && authority.requests.filter(request => request.route === "provision").length === provisions; i++) await delay(20);
        assert.equal(authority.requests.filter(request => request.route === "provision").length, provisions + 1);
        await page.evaluate("workflow.controller.cancel()");
        assert.equal(await outcome(), null);
        authority.releaseProvisioning();

        assert.equal(authority.requests.some(request => request.route === "unexpected"), false);
        assert.equal((await page.evaluate("fixture.inventory()")).length, 2);
        assert.equal(await page.evaluate("fixture.orphanCount()"), 0);
        const storage = await page.evaluate("fixture.storage()");
        assert.doesNotMatch(storage, /fixture-(?:access|refresh|connection|provisioned)-confidential|oidc\./u);
        const logs = JSON.stringify(page.events.filter(event => /Console|consoleAPICalled|exceptionThrown/u.test(event.method)));
        assert.doesNotMatch(logs, /fixture-(?:access|refresh|connection|provisioned)-confidential|#(?:code|state)=/u);

        // The second mount can complete its own popup while the first mount is still waiting for its authority.
        authority.mode = "wait";
        const authorized = authority.requests.filter(request => request.route === "authorize").length;
        await start();
        await click();
        for (let i = 0; i < 100 && authority.requests.filter(request => request.route === "authorize").length === authorized; i++) await delay(20);
        assert.equal(authority.requests.filter(request => request.route === "authorize").length, authorized + 1);
        authority.mode = "valid";
        const other = await page.createPage();
        await other.send("Page.navigate", {url:authority.appOrigin + "/mount-two/?authority=" + encodeURIComponent(authority.origin)});
        await wait("!!window.fixture", "second mount", other);
        await start("first", undefined, other);
        await click(other);
        assert.equal((await outcome(other)).issuer, first.issuer);
        assert.equal((await other.evaluate("fixture.inventory()")).length, 1);
        assert.equal(await page.evaluate("workflow.state.busy && fixture.outcome === undefined"), true);
        await page.evaluate("workflow.controller.cancel()");
        assert.equal(await outcome(), null);
        assert.equal((await page.evaluate("fixture.inventory()")).length, 2);
    });
});
