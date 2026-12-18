import assert from "node:assert/strict";
import test from "node:test";
import {passwordSchema, verificationSchema} from "./fixtures/login-challenge-schemas.mjs";
import {chromiumOnly, runInChromium} from "./helpers/chromium.mjs";

async function verifyChallengeForm() {
    const [{createComponentClassFromJsDefinition}, {default: renderer}, {default: proxy}, {default: Events},
        {default: JsonValidator}, {default: LoginClient}] = await Promise.all([
        "xshell/loaders/component-js.js", "xshell/render-engines/x-client.js", "xshell/state-engines/proxy.js", "xshell/services/events.js",
        "xshell/services/json-validator.js", "x-accounts-login-native/utils/login-client.js"
    ].map(path => import("/resources/" + path)));
    const [componentSchema, contractSchema] = await Promise.all(["component", "contract"].map(async name =>
        (await fetch("/resources/xshell/schemas/" + name + ".schema.json")).json()));
    const check = (condition, message) => { if (!condition) throw new Error(message); };
    const until = async (condition, message) => {
        for (let frame = 0; frame < 60; frame++) {
            if (condition()) return;
            await new Promise(resolve => requestAnimationFrame(resolve));
        }
        throw new Error(message);
    };

    // Install the real component loader, schema validator and XClient renderer on the local fixture.
    let dependencyGate;
    const logs = [];
    for (const method of ["error", "warn", "info", "debug", "log"]) console[method] = (...args) => logs.push(args);
    const services = {
        config: {app: {basePath: "", baseUrl: location.origin + "/"}, xshell: {},
            modules: {x: {defaults: {component: {renderEngine: "x-client", stateEngine: "proxy"}}}}},
        logger: console, bus: {emit() {}}, modules: {}, navigation: {}, timer: window, jsonValidator: new JsonValidator(),
        loader: {async load(resource) {
            if (resource === "state-engine:proxy") return proxy;
            if (resource === "render-engine:x-client") return renderer;
            if (resource === "schema:component") return {...componentSchema, $defs: {[contractSchema.$id]: contractSchema}};
            if (resource?.renderEngineXClient === "render-engine:x-client") return {renderEngineXClient: renderer};
            if (Array.isArray(resource) && resource.includes("component:x-datafield")) await dependencyGate?.promise;
            return {};
        }}
    };
    services.services = {beginScope({context}) {
        const events = new Events({scopeContext: context});
        return {resolve: name => name === "events" ? events : services[name], async dispose() { events.dispose(); }};
    }};

    // Bind only admitted schemas and keep the latest synthetic reply in memory for assertions.
    const params = new URL(location.href).searchParams;
    const {passwordSchema, verificationSchema} = JSON.parse(params.get("schemas") ?? "{}");
    let model, submitted, submissionCount = 0;
    const fixture = {
        state: {schema: null, data: {}, busy: false, unavailable: false},
        template: `
            <x-notice x-if="state.unavailable" type="error" message="This authentication form is unavailable."></x-notice>
            <x-form x-if="state.schema" command="accept" x-prop:loading="state.busy" x-on:command="accepted">
                <x-schema x-prop:schema="state.schema" x-model="state.data" x-prop:disabled="state.busy"></x-schema>
                <x-button slot="footer" label="Continue" command="submit" x-prop:disabled="state.busy"></x-button>
            </x-form>`,
        controller({state}) {
            return {
                load() { model = state; },
                accepted({event}) {
                    if (event.detail.command !== "accept" || state.busy || !state.schema) return;
                    submitted = JSON.parse(JSON.stringify(state.data));
                    submissionCount++;
                }
            };
        }
    };
    for (const name of ["x-button", "x-notice", "x-datafields", "x-datafield", "x-template", "x-schema", "x-form", "x-challenge-fixture"]) {
        const path = "/_assets/x/current/components/" + name + ".js";
        const definition = name === "x-challenge-fixture" ? fixture : (await import("/resources/x/components/" + name + ".js")).default;
        const context = {resourceName: name, resourcePath: path, resourceDefinition: {moduleId: "x", modulePath: "/_assets/x/current"},
            appBasePath: "", services};
        await createComponentClassFromJsDefinition(path, context, {...definition, meta: {id: name}});
    }

    const app = document.body.appendChild(document.createElement("x-challenge-fixture"));
    const form = () => app.shadowRoot.querySelector("x-form");
    const schema = () => form()?.querySelector("x-schema");
    const editor = () => schema()?.shadowRoot.querySelector("x-template")?.shadowRoot?.querySelector(".editor");
    const fields = () => [...(editor()?.querySelectorAll("x-datafield") ?? [])];
    const input = index => fields()[index]?.shadowRoot?.querySelector("input");
    const button = () => form()?.querySelector("x-button")?.shadowRoot?.querySelector("button");
    const commit = (target, value) => {
        target.value = value;
        target.dispatchEvent(new Event("change", {bubbles: true}));
    };
    const replace = async received => {
        // Clear the fixture's previous interaction before admitting a new one.
        submitted = undefined;
        model.data = {};
        try {
            const client = new LoginClient({endpoint: "https://login.example.test/account", fetch: async () =>
                Response.json({status: "challenge", challenge: {type: "form", schema: received}})});
            model.schema = (await client.exchange("Local")).challenge.schema;
            model.unavailable = false;
        } catch {
            model.schema = null;
            model.unavailable = true;
        }
    };

    if (params.get("case") === "readiness") {
        // Hold the normal dynamic component load while validating an otherwise valid empty model.
        dependencyGate = Promise.withResolvers();
        await replace({type: "object", properties: {note: {type: "string", maxLength: 24}}, additionalProperties: false});
        try {
            await until(() => editor(), "The placeholder editor did not appear");
            check(fields().length === 0, "The fixture did not hold renderer dependencies");
            check(schema().validate().length > 0, "x-schema approved a valid model while its renderer was still unavailable");
        } finally {
            dependencyGate.resolve();
        }
        return;
    }

    await replace(passwordSchema);
    await until(() => button() && input(0) && input(1), "The current server password schema did not render");
    check(input(0).type === "text" && input(1).type === "password", "Incorrect server challenge input types");
    check(fields()[0].label === "Username" && fields()[1].label === "Password", "Missing server challenge labels");
    check(input(0).required && input(0).minLength === 1 && input(0).maxLength === 256 &&
        input(1).required && input(1).minLength === 1 && input(1).maxLength === 512, "Incorrect server length or required constraints");
    check(input(1).autocomplete === "off", "Password autocomplete did not use the existing fallback");
    button().click();
    check(submissionCount === 0 && form().errors.length > 0, "The form accepted missing credentials");

    const samplePassword = "  demo-only!  ";
    const sampleUsername = "Sample account";
    commit(input(0), sampleUsername);
    commit(input(1), "x".repeat(513));
    button().click();
    check(submissionCount === 0 && form().errors.length > 0, "The form accepted an overlong password");
    commit(input(1), samplePassword);
    button().click();
    check(submissionCount === 1 && submitted.username === sampleUsername && submitted.password === samplePassword,
        "Submission did not contain the exact committed credentials");

    const oldInput = input(1);
    await replace(verificationSchema);
    await until(() => input(0)?.autocomplete === "one-time-code" && !input(1), "The replacement verification challenge did not render");
    check(!oldInput.isConnected && !Object.hasOwn(model.data, "password") && input(0).value === "",
        "The replacement challenge retained an old control or draft");
    check(input(0).type === "password" && fields()[0].description === verificationSchema.properties.code.description,
        "The verification field lost confidential rendering or guidance");
    const invalidCode = "demo";
    commit(input(0), invalidCode);
    button().click();
    check(submissionCount === 1 && form().errors.length > 0 && !JSON.stringify(form().errors).includes(invalidCode),
        "The form accepted a short code or included it in validation feedback");
    commit(input(0), "001234");

    model.busy = true;
    await until(() => form().loading && schema().disabled && input(0)?.disabled && button()?.disabled,
        "The busy binding did not reach the form, editor, and submit control");
    button().click();
    check(submissionCount === 1, "The busy form submitted");
    model.busy = false;
    await until(() => button() && !button().disabled && input(0) && !input(0).disabled, "The form did not re-enable");
    button().click();
    check(submissionCount === 2 && Object.keys(submitted).join() === "code" && submitted.code === "001234",
        "The verification submission lost leading zeroes or reused prior values");

    await replace({$ref: "/app/disallowed-schema"});
    await until(() => !form() && app.shadowRoot.querySelector("x-notice"), "A rejected schema left a form mounted");
    check(submitted === undefined && !Object.keys(model.data).length, "The fixture retained its draft after rejection");
    check(localStorage.length === 0 && sessionStorage.length === 0, "The fixture persisted authentication input");
    check(!JSON.stringify(logs).includes(samplePassword) && !JSON.stringify(logs).includes(invalidCode),
        "The fixture logged a confidential value");
}

function scenario(name) {
    // The local test URL carries public schema fixtures only.
    return new URLSearchParams({case: name, schemas: JSON.stringify({passwordSchema, verificationSchema})});
}

const browserOptions = {realTime: true, csp: "default-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'"};

test("admitted authentication forms render, validate and replace with existing components", chromiumOnly, async () => {
    let schemaRequests = 0;
    await runInChromium(verifyChallengeForm, [scenario("integration")], {...browserOptions, handleRequest(request, response) {
        if (request.url !== "/app/disallowed-schema") return false;
        schemaRequests++;
        response.writeHead(404).end();
        return true;
    }});
    assert.equal(schemaRequests, 0);
});

test("authentication form validation refuses an unavailable editor", chromiumOnly, async () => {
    await runInChromium(verifyChallengeForm, [new URLSearchParams({case: "readiness"})], browserOptions);
});
