import assert from "node:assert/strict";
import {once} from "node:events";
import {mkdtemp, readFile, realpath, rm} from "node:fs/promises";
import {createServer} from "node:http";
import {tmpdir} from "node:os";
import {basename, dirname, join} from "node:path";
import {setTimeout as delay} from "node:timers/promises";
import test from "node:test";
import {chromiumOnly, withChromiumPage} from "./helpers/chromium.mjs";
import {passwordSchema, verificationSchema} from "./fixtures/login-challenge-schemas.mjs";

async function verifyLoginPage() {
    const load = path => import("/resources/" + path);
    const [{default: Areas}, {default: Menus}, {default: Navigation}, {default: Events}, {createXPageClass},
        {createPageClassFromJsDefinition}, {createComponentClassFromJsDefinition}, {default: renderer}, {default: proxy},
        {default: JsonValidator}, {default: SchemaLoader}, {default: login}, {default: Login}] = await Promise.all([
        "xshell/services/areas.js", "xshell/services/menus.js", "xshell/services/navigation.js", "xshell/services/events.js",
        "xshell/x-page.js", "xshell/loaders/page-js.js", "xshell/loaders/component-js.js", "xshell/render-engines/x-client.js",
        "xshell/state-engines/proxy.js", "xshell/services/json-validator.js", "xshell/loaders/schema-json.js", "x-login/pages/login.js",
        "x-login/services/login.js"
    ].map(load));
    const check = (condition, message) => { if (!condition) throw new Error(message); };
    const until = async (condition, message) => {
        for (let frame = 0; frame < 100; frame++) {
            if (condition()) return;
            await new Promise(resolve => requestAnimationFrame(resolve));
        }
        throw new Error(message);
    };
    const {passwordSchema, verificationSchema} = globalThis.loginFixtures;
    const endpoint = "https://login.example.test/account";
    const formResponse = (schema, transaction) => ({status:"challenge", transaction, challenge:{type:"form", schema}});
    const token = {value:"sample-opaque-credential", expiresAt:"2026-12-15T12:15:00Z"};
    const catalog = [{id:"Local", label:"<strong>Test provider</strong>", description:"<em>Plain description</em>"}];
    const replies = [catalog, formResponse(passwordSchema, "fixture-transaction"), formResponse(verificationSchema), {status:"success", tokens:{access:token}}];
    const wire = [], activity = [];
    const errors = [];
    addEventListener("error", event => errors.push(event.message));
    addEventListener("unhandledrejection", event => errors.push(String(event.reason)));
    const nativeFetch = window.fetch.bind(window);
    window.fetch = async (url, request) => {
        if (!String(url).startsWith(endpoint + "/")) return nativeFetch(url, request);
        wire.push({url:String(url), body:request.body && JSON.parse(request.body), signal:request.signal});
        check(replies.length, "Unexpected authentication request");
        return new Response(JSON.stringify(await replies.shift()), {headers:{"Content-Type":"application/json"}});
    };

    // Load the shipped Page and controls and run them through the real Navigation stack.
    const pagePath = "/_assets/x-login/0.9.0.dev/pages/login.js";
    const href = "page:x-login:/pages/login.js";
    const defaults = {renderEngine:"x-client", stateEngine:"proxy"};
    const config = {
        app:{basePath:"/app", baseUrl:location.origin + "/app/", label:"Fixture"},
        xshell:{assets:{basePath:"/_assets"}, ui:{layouts:{main:"fixture-layout", stack:"fixture-layout"}}},
        modules:{x:{defaults:{component:defaults, page:defaults}}, "x-login":{defaults:{page:defaults}}}
    };
    const bus = new EventTarget();
    bus.emit = (type, detail) => {
        activity.push({type, detail});
        bus.dispatchEvent(new CustomEvent(type, {detail}));
    };
    const logger = Object.fromEntries(["debug", "trace", "warn", "error", "info"].map(name => [name, (...args) => activity.push(args)]));
    const areas = new Areas({config, bus}, {default:null, definitions:{}});
    const menus = new Menus({config, bus, areas}, {definitions:{}});
    menus.init();
    areas.init({menus});
    const resolver = {resolve:resource => resource === href ? {path:pagePath} : null};
    const navigation = new Navigation({logger, areas, menus, config, bus, resolver}, {mode:"path"});
    const schemaLoader = new SchemaLoader();
    const pages = new Map();
    let dependencies, initialization;
    const services = {config, navigation, bus, logger, areas, menus, jsonValidator:new JsonValidator(),
        modules:{resolveModuleId:path => path.startsWith("/_assets/x-login/") ? "x-login" : "x"}, timer:window, loader:{
        async load(resource) {
            if (resource === "state-engine:proxy") return proxy;
            if (resource === "render-engine:x-client") return renderer;
            if (resource === "schema:component" || resource === "schema:page") return schemaLoader.load("/resources/xshell/schemas/" + resource.slice(7) + ".schema.json");
            if (resource.startsWith?.("page:")) return pages.get(new URL(resource.slice(5), location.origin).pathname);
            if (resource.startsWith?.("layout:")) return customElements.get(resource.slice(7));
            if (resource?.renderEngineXClient === "render-engine:x-client") return {renderEngineXClient(...args) {
                const factory = renderer(...args);
                const pending = initialization;
                initialization = null;
                if (!pending) return factory;
                return {...factory, async init() {
                    pending.entered.resolve(true);
                    await pending.promise;
                    return factory.init();
                }};
            }};
            if (dependencies && Array.isArray(resource) && resource.includes("component:x-datafield")) await dependencies.promise;
            return {};
        }
    }};
    services.services = {beginScope({context}) {
        const events = new Events({scopeContext:context});
        return {resolve:name => name === "events" ? events : services[name], async dispose() { events.dispose(); }};
    }};
    customElements.define("fixture-layout", class extends HTMLElement {
        controller = {};
        async unload() {}
    });
    customElements.define("x-page", createXPageClass(services));
    const context = (resourceName, moduleId, resourcePath) => ({resourceName, resourcePath, appBasePath:"/app", services,
        resourceDefinition:{moduleId, modulePath:resourcePath.slice(0, resourcePath.lastIndexOf("/"))}});
    for (const id of ["x-button", "x-notice", "x-datafields", "x-datafield", "x-template", "x-schema", "x-form"]) {
        const path = "/_assets/x/0.9.0.dev/components/" + id + ".js";
        const {default: component} = await load("x/components/" + id + ".js");
        await createComponentClassFromJsDefinition(path, context(id, "x", path), {...component, meta:{id}});
    }
    pages.set("/home.js", await createPageClassFromJsDefinition("/home.js", context("home", "x", "/home.js"), {template:"<p>Home</p>"}));
    pages.set(pagePath, await createPageClassFromJsDefinition(pagePath, context("login", "x-login", pagePath), login));
    history.replaceState(null, "", "/app/home.js");
    await navigation.init();

    const open = context => navigation.navigate({href, open:"stack", waitForClose:true, context});
    const host = () => navigation.getXPages()[1];
    const nativeButton = label => [...(host()?.querySelectorAll("x-button") ?? [])]
        .find(button => button.label === label)?.shadowRoot?.querySelector("button");
    const editor = () => host()?.querySelector("x-schema");
    // Inspect native inputs in the test only, to verify the generated controls and send user events.
    const inputs = () => [...(editor()?.shadowRoot.querySelector("x-template")?.shadowRoot.querySelectorAll("x-datafield") ?? [])]
        .map(field => field.shadowRoot.querySelector("input"));
    const commit = (input, value) => {
        input.value = value;
        input.dispatchEvent(new Event("change", {bubbles:true}));
    };
    const enter = (input, options) => input.dispatchEvent(new KeyboardEvent("keydown", {
        key:"Enter", bubbles:true, composed:true, cancelable:true, ...options
    }));

    // A Page opened without context cannot authenticate. Cancellation closes it normally.
    const untrusted = navigation.navigate({href, params:{endpoint}, open:"stack", waitForClose:true});
    try {
        await until(() => nativeButton("Cancel"), "No-context Page did not load");
    } catch (error) {
        throw new Error([error.message, ...errors, ...activity.filter(Array.isArray).map(entry => JSON.stringify(entry)),
            ...navigation.getXPages().map(entry => entry.src)].join("\n"));
    }
    check(wire.length === 0, "A query parameter triggered discovery");
    nativeButton("Cancel").click();
    check(await untrusted == null, "No-context close returned a result");

    // Gate both dependency loading and renderer initialization for the first challenge.
    const delivered = [];
    const acknowledgement = Promise.withResolvers();
    let deliverySignal;
    const closed = open({endpoint, onAuthenticated(result, {signal}) {
        deliverySignal = signal;
        delivered.push(result);
        return acknowledgement.promise;
    }});
    await until(() => nativeButton("Sign in") && !nativeButton("Sign in").disabled, "Provider discovery did not complete");
    check(wire.length === 1, "The Page started an exchange before user action");
    const picker = host().querySelector("x-datafield").shadowRoot.querySelector("select");
    await until(() => [...picker.options].some(option => option.textContent.trim() === catalog[0].label), "Provider metadata did not render as literal text");
    check(!picker.querySelector("strong, em"), "Provider metadata was interpreted as markup");
    check([...host().querySelectorAll("p")].some(item => item.textContent === catalog[0].description),
        "The selected provider description did not render as literal text");
    dependencies = Promise.withResolvers();
    const pending = initialization = {...Promise.withResolvers(), entered:Promise.withResolvers()};
    nativeButton("Sign in").click();
    await until(() => nativeButton("Continue") && editor(), "The challenge was not installed");
    check(!editor().ready && nativeButton("Continue").disabled, "Submission was enabled during dependency loading");
    nativeButton("Continue").click();
    dependencies.resolve();
    dependencies = null;
    await pending.entered.promise;
    check(!editor().ready && nativeButton("Continue").disabled && wire.length === 2, "Submission was enabled during initialization");
    enter(editor());
    pending.resolve();

    await until(() => editor().ready && inputs().every(Boolean) && inputs().length === 2 && !nativeButton("Continue").disabled,
        "The password renderer never became ready");
    check(inputs()[0].type === "text" && inputs()[1].type === "password", "The server password schema did not select the expected controls");
    enter(inputs()[1]);
    check(wire.length === 2, "Enter submitted an incomplete challenge");
    nativeButton("Continue").click();
    await until(() => host().querySelector("x-notice[type='error']"), "Invalid input was not reported");
    check(wire.length === 2 && !host().querySelector("x-form").errors.length, "Invalid input was submitted or raw diagnostics were retained");
    commit(inputs()[0], "Sample.User");
    commit(inputs()[1], "x".repeat(513));
    nativeButton("Continue").click();
    check(wire.length === 2, "The Page accepted the overlong password");
    const password = "  Éxample password  ";
    const oldInput = inputs()[1];
    oldInput.value = password;
    enter(oldInput, {isComposing:true});
    enter(oldInput, {keyCode:229});
    enter(oldInput, {repeat:true});
    check(wire.length === 2, "Composition or repeated Enter submitted the form");
    enter(oldInput);
    enter(oldInput, {repeat:true});
    await until(() => editor()?.ready && inputs().length === 1 && inputs()[0], "The verification challenge did not render");
    check(wire.length === 3 && wire[2].body.data.password === password && wire[2].body.transaction === "fixture-transaction",
        "Enter did not submit the exact current input once");
    check(inputs()[0].value === "", "The new challenge carried a previous value");
    // Let the debugger type and click through native focus and change behavior.
    inputs()[0].focus();
    const continueButton = nativeButton("Continue");
    continueButton.scrollIntoView();
    const {x, y, width, height} = continueButton.getBoundingClientRect();
    globalThis.loginPointer = {x:x + width / 2, y:y + height / 2};
    await until(() => deliverySignal && host()?.querySelector("x-notice[type='working']"),
        "Pointer submission did not reach completion");
    check(!deliverySignal.aborted && !host().querySelector("x-schema") && nativeButton("Cancel")?.disabled === false,
        "The Page did not keep completion active and cancellable");
    let closedEarly = false;
    closed.then(() => { closedEarly = true; });
    await new Promise(resolve => requestAnimationFrame(resolve));
    check(!closedEarly, "The Page closed before callback acknowledgment");
    acknowledgement.resolve();
    check(await closed === true, "Successful stack close did not acknowledge completion");
    check(deliverySignal.aborted, "Completed Page disposal did not abort its delivery signal");
    check(delivered.length === 1 && delivered[0].providerId === "Local" && delivered[0].response.tokens.access.value === token.value,
        "The trusted callback did not receive the validated response");
    check(wire.length === 4 && wire[3].body.data.code === "001234" && !Object.hasOwn(wire[3].body, "transaction"),
        "The continuation-less reply carried stale data or lost leading zeroes");
    const exposed = JSON.stringify(activity) + location.href + JSON.stringify(history.state);
    check(![password, token.value, "001234", "fixture-transaction"].some(value => exposed.includes(value)), "A confidential value escaped into diagnostics or Navigation");
    check(localStorage.length === 0 && sessionStorage.length === 0, "The Page persisted workflow data");

    // Close a busy workflow, then release a response from a Fetch fixture that ignored cancellation.
    const late = Promise.withResolvers();
    replies.push(catalog, late.promise);
    const cancelled = open({endpoint, onAuthenticated:result => delivered.push(result)});
    await until(() => nativeButton("Sign in") && !nativeButton("Sign in").disabled, "The second workflow did not discover providers");
    nativeButton("Sign in").click();
    await until(() => wire.length === 6 && host().querySelector("x-form[loading]"), "The second workflow was not busy");
    check(!nativeButton("Cancel").disabled, "The busy workflow disabled cancellation");
    nativeButton("Cancel").click();
    check(await cancelled == null, "Cancellation reported a successful result");
    late.resolve({status:"success", tokens:{access:token}});
    await new Promise(resolve => requestAnimationFrame(resolve));
    check(delivered.length === 1 && wire.length === 6, "A late response completed a cancelled workflow or caused another exchange");

    // Retire one exchange with Back, then deliver its response while a newer workflow is open.
    const begin = async (reply, onAuthenticated) => {
        const before = wire.length;
        replies.push(catalog, reply);
        const result = open({endpoint, onAuthenticated});
        await until(() => nativeButton("Sign in") && !nativeButton("Sign in").disabled, "The next workflow did not discover providers");
        nativeButton("Sign in").click();
        await until(() => wire.length === before + 2, "The next workflow did not dispatch an exchange");
        return {result, signal:wire.at(-1).signal};
    };
    const unexpected = () => delivered.push("obsolete callback");
    const backResponse = Promise.withResolvers();
    const back = await begin(backResponse.promise, unexpected);
    history.back();
    check(await back.result == null && back.signal.aborted, "Back did not retire the pending exchange");
    const replacementResponse = Promise.withResolvers();
    const replacement = await begin(replacementResponse.promise, unexpected);
    backResponse.resolve({status:"success", tokens:{access:token}});
    await new Promise(resolve => requestAnimationFrame(resolve));
    check(host() && delivered.length === 1, "The retired exchange affected the newer login Page");
    await navigation.navigate({href:"/home.js", open:"top", replace:true});
    check(await replacement.result == null && replacement.signal.aborted, "Replacing the stack did not retire the exchange");
    replacementResponse.resolve({status:"success", tokens:{access:token}});

    // Keep an outgoing host connected during Back, then release the callback before layout removal.
    const backDelivery = Promise.withResolvers();
    let backSignal;
    const completing = await begin({status:"success", tokens:{access:token}}, (_result, {signal}) => {
        backSignal = signal;
        return backDelivery.promise;
    });
    await until(() => backSignal, "The next callback did not start");
    const outgoing = host();
    const layoutClosing = Promise.withResolvers(), removeLayout = Promise.withResolvers();
    outgoing.shadowRoot.firstElementChild.controller.close = () => {
        layoutClosing.resolve();
        return removeLayout.promise;
    };
    history.back();
    await layoutClosing.promise;
    try {
        check(outgoing.isConnected, "The layout did not retain the outgoing host during close");
        backDelivery.resolve();
        await until(() => backSignal.aborted, "Late acknowledgment did not release its retired lifetime");
    } finally {
        removeLayout.resolve();
    }
    check(await completing.result == null, "Late callback acknowledgment reported a successful result");

    // Confirm explicit cancellation and rejection produce no public acknowledgment.
    let cancelSignal;
    const uncooperative = Promise.withResolvers();
    const pendingDelivery = await begin({status:"success", tokens:{access:token}}, (_result, {signal}) => {
        cancelSignal = signal;
        return uncooperative.promise;
    });
    await until(() => cancelSignal && host()?.querySelector("x-notice[type='working']"), "The completion UI did not appear");
    nativeButton("Cancel").click();
    check(await pendingDelivery.result == null && cancelSignal.aborted, "Cancel did not retire the pending callback");
    uncooperative.reject(new Error("sample private completion diagnostic"));
    const rejected = await begin({status:"success", tokens:{access:token}}, async () => {
        throw new Error("sample private completion diagnostic");
    });
    check(await rejected.result == null, "Callback rejection reported successful completion");
    const finalExposure = JSON.stringify(activity) + location.href + JSON.stringify(history.state) + errors.join(" ");
    check(![token.value, "sample private completion diagnostic"].some(value => finalExposure.includes(value)),
        "Confidential completion data escaped the workflow");
    check(delivered.length === 1 && wire.length === 16 && replies.length === 0, "Cancellation or failure replayed authentication");
    check(localStorage.length === 0 && sessionStorage.length === 0, "Completion persisted credentials");

    // Use the public service with the same Navigation, renderer and Page used above.
    const loginService = new Login({navigation});
    const startService = async (reply, options = {}) => {
        replies.push(catalog, reply);
        const before = wire.length;
        const result = loginService.authenticate({endpoint, ...options});
        await until(() => nativeButton("Sign in") && !nativeButton("Sign in").disabled, "Service sign-in did not discover providers");
        nativeButton("Sign in").click();
        await until(() => wire.length === before + 2, "Service sign-in did not dispatch an exchange");
        return {result, signal:wire.at(-1).signal};
    };
    const serviceTransaction = "sample-service-continuation";
    const servicePassword = "  Sêrvïce example  ";
    const serviceToken = {...token, value:"sample-service-opaque-token"};
    const serviceResponse = {status:"success", tokens:{access:serviceToken}, data:{account:"sample account"}};
    const serviceCaller = new AbortController();
    const success = await startService(formResponse(passwordSchema, serviceTransaction), {label:"Trusted service label", signal:serviceCaller.signal});
    replies.push(serviceResponse);
    await until(() => editor()?.ready && inputs().length === 2 && inputs().every(Boolean), "Service challenge did not render");
    check(host().textContent.includes("Trusted service label") && inputs()[1].type === "password", "Service label or password field was not rendered");
    commit(inputs()[0], "Sample.Service");
    inputs()[1].value = servicePassword;
    enter(inputs()[1]);
    const authenticated = await success.result;
    check(authenticated?.providerId === "Local" && JSON.stringify(authenticated.response) === JSON.stringify(serviceResponse),
        "Service did not return the exact acknowledged result after Page disposal");
    check(!host() && success.signal.aborted && !serviceCaller.signal.aborted, "Successful service sign-in did not retire only its Page");
    check(wire.at(-1).body.data.password === servicePassword && wire.at(-1).body.transaction === serviceTransaction,
        "Service sign-in changed the submitted password or lost the continuation");
    const noCredentials = await startService({status:"success", data:{account:"sample credential-free account"}});
    const credentialFree = await noCredentials.result;
    check(credentialFree?.providerId === "Local" && credentialFree.response.data.account === "sample credential-free account" &&
        !Object.hasOwn(credentialFree.response, "tokens"), "Service discarded a credential-free success");

    // Navigation must retire the real Page before the service returns from any cancellation path.
    const retiredReplies = [];
    for (const mode of ["user", "caller", "Back"]) {
        const caller = new AbortController();
        const lateReply = Promise.withResolvers();
        retiredReplies.push(lateReply);
        const pending = await startService(lateReply.promise, {signal:caller.signal});
        if (mode === "user") nativeButton("Cancel").click();
        else if (mode === "caller") caller.abort();
        else history.back();
        check(await pending.result === undefined && !host() && pending.signal.aborted, mode + " did not retire service sign-in");
    }

    // Retire a caller that cancels immediately, then release all obsolete responses.
    const earlyCaller = new AbortController();
    const early = loginService.authenticate({endpoint, signal:earlyCaller.signal});
    earlyCaller.abort();
    check(await early === undefined && !host(), "Caller cancellation before mount left a login Page open");
    for (const reply of retiredReplies) reply.resolve(serviceResponse);
    await new Promise(resolve => requestAnimationFrame(resolve));
    check(!host() && wire.length === 27 && replies.length === 0, "Service cancellation allowed an obsolete exchange or reopened the Page");
    const serviceExposure = JSON.stringify(activity) + location.href + JSON.stringify(history.state) + errors.join(" ");
    check(![servicePassword, serviceToken.value, serviceTransaction].some(value => serviceExposure.includes(value)),
        "Confidential service data escaped into Navigation or diagnostics");
    check(localStorage.length === 0 && sessionStorage.length === 0 && document.cookie === "" && (await indexedDB.databases()).length === 0,
        "Service sign-in wrote to persistent browser storage");
}

test("the generic login Page and Login service drive the real stack and schema editors", chromiumOnly, async () => {
    const resources = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/", import.meta.url);
    const script = "globalThis.loginFixtures = " + JSON.stringify({passwordSchema, verificationSchema}) +
        "; await (" + verifyLoginPage + ")().then(() => { globalThis.loginResult = 'passed'; }, " +
        "error => { globalThis.loginResult = error.stack; });";
    const server = createServer(async (request, response) => {
        const path = new URL(request.url, "http://localhost").pathname;
        if (path === "/app/test") {
            return response.writeHead(200, {"Content-Type":"text/html",
                "Content-Security-Policy":"default-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'"})
                .end('<!doctype html><meta charset="utf-8"><script type="module" src="/app/test.js"></script>');
        }
        if (path === "/app/test.js") return response.writeHead(200, {"Content-Type":"text/javascript"}).end(script);
        if (path === "/favicon.ico") return response.writeHead(204).end();
        if (/^\/resources\/[\w./-]+\.(?:js|json)$/.test(path)) {
            try {
                const content = await readFile(new URL(path.slice("/resources/".length), resources));
                const type = path.endsWith(".js") ? "text/javascript" : "application/json";
                return response.writeHead(200, {"Content-Type":type}).end(content);
            } catch {}
        }
        response.writeHead(404).end();
    });
    const temp = await realpath(tmpdir());
    const profile = await mkdtemp(join(temp, "xshell-login-browser-"));
    try {
        server.listen(0, "127.0.0.1");
        await once(server, "listening");
        await withChromiumPage(profile, async tab => {
            const until = async expression => {
                for (let attempt = 0; attempt < 160; attempt++) {
                    if (await tab.evaluate(expression)) return;
                    await delay(20);
                }
                assert.fail("Timed out waiting for the login browser fixture");
            };
            await tab.send("Page.navigate", {url:"http://127.0.0.1:" + server.address().port + "/app/test"});
            await until("globalThis.loginPointer || globalThis.loginResult");
            const pointer = await tab.evaluate("globalThis.loginPointer");
            assert.ok(pointer, await tab.evaluate("globalThis.loginResult"));
            await tab.send("Input.insertText", {text:"001234"});
            for (const type of ["mousePressed", "mouseReleased"]) {
                await tab.send("Input.dispatchMouseEvent", {type, ...pointer, button:"left", clickCount:1});
            }
            await until("globalThis.loginResult");
            assert.equal(await tab.evaluate("globalThis.loginResult"), "passed");
        });
    } finally {
        server.close();
        const resolved = await realpath(profile);
        if (dirname(resolved) === temp && basename(resolved).startsWith("xshell-login-browser-")) {
            await rm(resolved, {recursive:true, force:true, maxRetries:3});
        }
    }
});
