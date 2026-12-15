import test from "node:test";
import {chromiumOnly, runInChromium} from "./helpers/chromium.mjs";
import {passwordSchema, verificationSchema} from "./fixtures/login-challenge-schemas.mjs";

async function verifyLoginPage() {
    const load = path => import("/resources/" + path);
    const [{default: Areas}, {default: Menus}, {default: Navigation}, {default: Events}, {createXPageClass},
        {createPageClassFromJsDefinition}, {createComponentClassFromJsDefinition}, {default: renderer}, {default: proxy},
        {default: JsonValidator}, {default: SchemaLoader}, {default: login}] = await Promise.all([
        "xshell/services/areas.js", "xshell/services/menus.js", "xshell/services/navigation.js", "xshell/services/events.js",
        "xshell/x-page.js", "xshell/loaders/page-js.js", "xshell/loaders/component-js.js", "xshell/render-engines/x-client.js",
        "xshell/state-engines/proxy.js", "xshell/services/json-validator.js", "xshell/loaders/schema-json.js", "x-login/pages/login.js"
    ].map(load));
    const check = (condition, message) => { if (!condition) throw new Error(message); };
    const until = async (condition, message) => {
        for (let frame = 0; frame < 100; frame++) {
            if (condition()) return;
            await new Promise(resolve => requestAnimationFrame(resolve));
        }
        throw new Error(message);
    };
    const {passwordSchema, verificationSchema} = JSON.parse(new URL(location.href).searchParams.get("schemas"));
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
        wire.push({url:String(url), body:request.body && JSON.parse(request.body)});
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
    const enter = (input, repeat = false) => input.dispatchEvent(new KeyboardEvent("keydown", {
        key:"Enter", repeat, bubbles:true, composed:true, cancelable:true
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
    const closed = open({endpoint, onAuthenticated:result => delivered.push(result)});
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
    pending.resolve();

    await until(() => editor().ready && inputs().every(Boolean) && inputs().length === 2 && !nativeButton("Continue").disabled,
        "The password renderer never became ready");
    check(inputs()[0].type === "text" && inputs()[1].type === "password", "The server password schema did not select the expected controls");
    nativeButton("Continue").click();
    await until(() => host().querySelector("x-notice[type='error']"), "Invalid input was not reported");
    check(wire.length === 2 && !host().querySelector("x-form").errors.length, "Invalid input was submitted or raw diagnostics were retained");
    commit(inputs()[0], "Sample.User");
    commit(inputs()[1], "x".repeat(513));
    nativeButton("Continue").click();
    check(wire.length === 2, "The Page accepted the overlong password");
    const password = "  Éxample password  ";
    inputs()[1].value = password;
    enter(inputs()[1]);
    enter(inputs()[1], true);
    await until(() => editor()?.ready && inputs().length === 1 && inputs()[0], "The verification challenge did not render");
    check(wire.length === 3 && wire[2].body.data.password === password && wire[2].body.transaction === "fixture-transaction",
        "Enter did not submit the exact current input once");
    check(inputs()[0].value === "", "The new challenge carried a previous value");
    commit(inputs()[0], "001234");
    nativeButton("Continue").click();
    check(await closed === true, "Successful stack close did not acknowledge completion");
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
}

test("the generic login Page drives the real stack, schema editors and trusted result callback", chromiumOnly, async () => {
    await runInChromium(verifyLoginPage, [new URLSearchParams({schemas:JSON.stringify({passwordSchema, verificationSchema})})], {
        realTime:true, csp:"default-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'"
    });
});
