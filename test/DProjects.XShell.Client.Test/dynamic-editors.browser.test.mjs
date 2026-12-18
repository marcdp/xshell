import test from "node:test";
import {chromiumOnly, runInChromium} from "./helpers/chromium.mjs";

async function verifyEditors() {
    const [{createComponentClassFromJsDefinition}, {default: renderer}, {default: proxy}, {default: Events},
        {default: JsonValidator}, {listProviders}] = await Promise.all([
        "xshell/loaders/component-js.js", "xshell/render-engines/x-client.js", "xshell/state-engines/proxy.js", "xshell/services/events.js",
        "xshell/services/json-validator.js", "x-accounts/services/accounts/connections/registry.js"
    ].map(path => import("/resources/" + path)));
    const [componentSchema, contractSchema] = await Promise.all(["component", "contract"].map(async name =>
        (await fetch("/resources/xshell/schemas/" + name + ".schema.json")).json()));
    const check = (condition, message) => { if (!condition) throw new Error(message); };
    const nextFrame = () => new Promise(resolve => requestAnimationFrame(resolve));
    const until = async (condition, message) => {
        for (let frame = 0; frame < 60; frame++) {
            if (condition()) return;
            await nextFrame();
        }
        throw new Error(message);
    };
    const gate = () => ({...Promise.withResolvers(), entered: Promise.withResolvers()});

    // Keep the actual loader, XClient, and state engine, with gates at asynchronous boundaries.
    let dependencies, initialization, resolvedSchema;
    const services = {
        config: {app: {basePath: "", baseUrl: location.origin + "/"}, xshell: {},
            modules: {x: {defaults: {component: {renderEngine: "x-client", stateEngine: "proxy"}}}}},
        logger: console, bus: {emit() {}}, modules: {}, navigation: {}, timer: window, jsonValidator: new JsonValidator(),
        loader: {async load(resource) {
            if (resource === "state-engine:proxy") return proxy;
            if (resource === "render-engine:x-client") return renderer;
            if (resource === "schema:component") return {...componentSchema, $defs: {[contractSchema.$id]: contractSchema}};
            if (resource === "schema:controlled") return resolvedSchema.promise;
            if (resource?.renderEngineXClient === "render-engine:x-client") return {renderEngineXClient(...args) {
                const factory = renderer(...args);
                const current = initialization;
                initialization = null;
                if (!current) return factory;
                return {...factory, async init() {
                    current.entered.resolve();
                    await current.promise;
                    return factory.init();
                }};
            }};
            const current = dependencies;
            if (current && Array.isArray(resource) && resource.includes(current.resource)) {
                current.entered.resolve();
                await current.promise;
            }
            return {};
        }}
    };
    services.services = {beginScope({context}) {
        const events = new Events({scopeContext: context});
        return {resolve: name => name === "events" ? events : services[name], async dispose() { events.dispose(); }};
    }};
    let demoState;
    const demo = {
        state: {ready: false, value: {name: "Ada"}, markup: ""},
        template: `
            <x-template x-prop:template="state.markup" x-model="state.value" x-on:readychange="editorReady"></x-template>
            <button x-prop:disabled="!state.ready">Apply</button>`,
        controller({state}) {
            return {
                load() { demoState = state; },
                editorReady({event}) { state.ready = event.detail.newValue; }
            };
        }
    };
    const register = async (name, definition) => {
        const path = "/_assets/x/current/components/" + name + ".js";
        const context = {resourceName: name, resourcePath: path, resourceDefinition: {moduleId: "x", modulePath: "/_assets/x/current"},
            appBasePath: "", services};
        await createComponentClassFromJsDefinition(path, context, {...definition, meta: {id: name}});
    };
    const editorExamples = [];
    for (const name of ["x-button", "x-notice", "x-datafields", "x-datafield", "x-template", "x-schema", "x-form"]) {
        const definition = (await import("/resources/x/components/" + name + ".js")).default;
        await register(name, definition);
        if (name === "x-template" || name === "x-schema") {
            for (const example of definition.contract.examples) editorExamples.push({name, example});
        }
    }

    const commit = (input, value) => {
        input.value = value;
        input.dispatchEvent(new Event("change", {bubbles: true}));
    };
    const createForm = field => {
        const form = document.createElement("x-form");
        form.command = "accept";
        const submit = document.createElement("x-button");
        submit.slot = "footer";
        submit.command = "submit";
        form.append(field, submit);
        document.body.append(form);
        return {form, click: () => submit.shadowRoot.querySelector("button").click()};
    };

    const scenario = new URL(location.href).searchParams.get("case");
    if (scenario === "examples") {
        // Mount the embedded examples through the real Component loader and wait for their public readiness.
        for (const {name, example} of editorExamples) {
            const tag = name + "-example-" + example.name;
            await register(tag, {state: example.state, template: example.template});
            const page = document.body.appendChild(document.createElement(tag));
            const editor = () => page.shadowRoot.querySelector(name);
            await until(() => editor()?.ready, tag + " did not become ready");
            const errors = editor().validate(true);
            check(example.name === "form-validation" ? errors.some(error => error.path.endsWith("/name")) : errors.length === 0,
                tag + " returned unexpected validation results");
            page.remove();
        }
        return;
    }

    if (scenario === "template") {
        // Exercise the same bindings as the examples and hold initial rendering at both stages.
        await register("x-editor-demo", demo);
        const page = document.body.appendChild(document.createElement("x-editor-demo"));
        await until(() => page.shadowRoot.querySelector("x-template"), "The example did not mount");
        const editor = page.shadowRoot.querySelector("x-template");
        const apply = page.shadowRoot.querySelector("button");
        const changes = [], commands = [];
        editor.addEventListener("change", event => changes.push(event.detail));
        editor.addEventListener("command", event => commands.push(event.detail.name));
        const load = dependencies = {...gate(), resource: "component:x-gated-fixture"};
        const init = initialization = gate();
        const initial = '<x-gated-fixture></x-gated-fixture><input x-model="state.name"><button x-on:click="apply">Apply</button>';
        demoState.markup = initial;
        await load.entered.promise;
        check(!editor.ready && apply.disabled && editor.validate().length === 1, "The editor validated while loading dependencies");
        dependencies = null;
        load.resolve();
        await init.entered.promise;
        check(!editor.ready && editor.validate().length === 1, "The editor validated during initialization");
        init.resolve();
        await until(() => editor.ready && !apply.disabled, "The binding did not observe initial readiness");

        const input = editor.shadowRoot.querySelector("input");
        const button = editor.shadowRoot.querySelector("button");
        input.focus();
        commit(input, "Grace");
        await nextFrame();
        check(editor.ready && editor.shadowRoot.activeElement === input && input.value === "Grace", "An in-place edit replaced or blurred its field");
        check(changes.length === 1 && changes[0].oldValue.name === "Ada" && changes[0].newValue.name === "Grace", "Incorrect change snapshots");
        button.click();
        check(commands.join() === "apply", "The live template command was lost");

        const replacement = initialization = gate();
        editor.template = demoState.markup = '<input x-model="state.name"><p>{{ state.name }}</p>';
        check(!editor.ready && !input.isConnected && editor.validate().length === 1, "The old preview remained active during replacement");
        button.click();
        commit(input, "Obsolete");
        check(editor.value.name === "Grace" && changes.length === 1 && commands.length === 1, "Detached controls kept their binding authority");
        await replacement.entered.promise;
        replacement.resolve();
        await until(() => editor.ready && editor.shadowRoot.querySelector("p")?.textContent === "Grace", "The replacement did not render");

        const current = editor.shadowRoot.querySelector("input");
        editor.value = demoState.value = {name: "Lin"};
        check(!editor.ready && !current.isConnected, "A new model did not retire the previous bindings immediately");
        commit(current, "Obsolete");
        await until(() => editor.ready, "The new model did not render");
        check(editor.shadowRoot.querySelector("input").value === "Lin" && changes.length === 1, "The renderer used a retired model");

        // Verify the form's existing x-datafield integration with an empty but successfully rendered template.
        const field = document.createElement("x-datafield");
        field.type = "x-template";
        field.value = {};
        field.template = '<p x-if="false">Hidden</p>';
        const {form, click} = createForm(field);
        let submissions = 0;
        form.addEventListener("command", event => { if (event.detail.command === "accept") submissions++; });
        const formInit = initialization = gate();
        await formInit.entered.promise;
        click();
        check(submissions === 0 && form.errors.length > 0, "The form accepted unavailable dynamic content");
        formInit.resolve();
        await until(() => field.shadowRoot.querySelector("x-template")?.ready, "The empty template did not become ready");
        click();
        check(submissions === 1 && !form.errors.length, "The form rejected ready dynamic content without errors");
        return;
    }

    // Use the Account Connection registry schema in the same form composition as the Connection editor.
    const editor = document.createElement("x-schema");
    const basic = listProviders().find(provider => provider.id === "httpBasic").optionsSchema;
    const changes = [], readiness = [];
    editor.addEventListener("change", event => changes.push(event.detail));
    editor.addEventListener("readychange", event => readiness.push(event.detail.newValue));
    const nested = () => editor.shadowRoot.querySelector("x-template");
    const inputs = () => [...(nested()?.shadowRoot.querySelectorAll("x-datafield") ?? [])].map(field => field.shadowRoot.querySelector("input"));
    check(!editor.ready && !Reflect.set(editor, "ready", true), "Schema readiness is writable or true before mounting");
    resolvedSchema = Promise.withResolvers();
    editor.src = "schema:controlled";
    editor.value = {username: "Test", password: ""};
    const {form, click} = createForm(editor);
    let submissions = 0;
    form.addEventListener("command", event => { if (event.detail.command === "accept") submissions++; });
    check(!editor.ready && editor.validate()[0].message === "Schema not ready.", "Pending schema resolution passed validation");
    const init = initialization = gate();
    resolvedSchema.resolve(basic);
    await init.entered.promise;
    check(!editor.ready && nested() && !nested().ready && editor.validate()[0].message === "Editor not ready.", "The nested placeholder passed validation");
    init.resolve();
    await until(() => editor.ready && inputs()[1], "The Connection schema did not render");
    click();
    check(submissions === 0 && editor.validate(true).some(error => error.path.endsWith("/password")), "JSON Schema lost the password error path");
    commit(inputs()[1], "synthetic");
    click();
    check(submissions === 1 && editor.ready && changes.length === 1, "The operational schema did not commit and validate the edit");

    const old = nested(), oldInput = inputs()[0];
    editor.disabled = true;
    check(!editor.ready && !old.ready && !oldInput.isConnected && editor.validate().length > 0, "Disabling left the previous renderer active");
    commit(oldInput, "Obsolete");
    check(editor.value.username === "Test" && changes.length === 1, "A retired editor modified the shared schema model");
    await until(() => editor.ready && inputs().every(input => input?.disabled), "The disabled schema did not become ready");
    check(nested() !== old, "The disabled editor reused the previous revision");
    editor.disabled = false;
    editor.value = {username: "Replacement", password: "value"};
    check(!editor.ready && editor.validate().length > 0, "A new model inherited readiness");
    await until(() => editor.ready && inputs()[0]?.value === "Replacement" && !inputs()[0].disabled, "The replaced schema model did not mount");

    // Cancel an HTTP load, then let its ignored response settle after a newer inline schema renders.
    const webLoad = gate();
    const fetchResource = window.fetch;
    let signal;
    window.fetch = (resource, options) => {
        if (resource !== "/controlled-schema") return fetchResource(resource, options);
        signal = options.signal;
        webLoad.entered.resolve();
        return webLoad.promise;
    };
    editor.src = "/controlled-schema";
    await webLoad.entered.promise;
    check(!editor.ready && editor.validate().length > 0, "Changing the schema source preserved stale readiness");
    const simple = {type: "object", properties: {name: {type: "string", default: "Current"}}};
    editor.schema = simple;
    check(signal.aborted, "Replacing the source did not abort the pending fetch");
    await until(() => editor.ready && inputs()[0]?.value === "Current", "The new inline schema did not win");
    webLoad.resolve(new Response(JSON.stringify(basic)));
    await nextFrame();
    check(editor.ready && inputs().length === 1, "An obsolete HTTP response replaced the inline schema");
    window.fetch = fetchResource;

    editor.schema = {type: "array"};
    check(!editor.ready && editor.validate()[0].message.includes("requires an object schema"), "Invalid schema processing left the editor ready");
    editor.src = "";
    editor.schema = null;
    editor.value = {};
    const beforeDefaults = changes.length;
    editor.schema = {type: "object", properties: {old: {type: "string", default: "Obsolete"}}};
    editor.schema = null;
    editor.value = {};
    editor.schema = simple;
    await until(() => editor.ready, "The schema editor did not recover");
    check(changes.length === beforeDefaults + 1 && changes.at(-1).newValue.name === "Current" &&
        !Object.hasOwn(changes.at(-1).newValue, "old"), "An obsolete default notification escaped");

    editor.value = null;
    check(!editor.ready && editor.validate()[0].message === "x-schema value must be an object.", "An invalid model inherited readiness");
    editor.value = {name: "Recovered"};
    await until(() => editor.ready && inputs()[0]?.value === "Recovered", "The schema editor did not recover from an invalid model");

    const retired = nested();
    editor.remove();
    check(!editor.ready && !retired.ready && editor.validate().length > 0, "Unmount did not invalidate schema validation");
    editor.value = {name: "Remounted"};
    form.prepend(editor);
    await until(() => editor.ready && inputs()[0]?.value === "Remounted", "The schema did not remount with the current model");
    check(readiness[0] === true && readiness.every((value, index) => index === 0 || value !== readiness[index - 1]),
        "Readiness notifications did not describe distinct transitions");

    const failed = initialization = gate();
    editor.disabled = true;
    await failed.entered.promise;
    failed.reject(new Error("Fixture renderer failed"));
    await until(() => nested()?.validate()[0]?.message === "Fixture renderer failed", "The nested render failure was not reported");
    check(!editor.ready && editor.validate()[0].message === "Editor not ready.", "A failed nested renderer allowed schema validation");
    const disposed = initialization = gate();
    editor.disabled = false;
    await disposed.entered.promise;
    const pending = nested();
    await editor.unload();
    disposed.resolve();
    await nextFrame();
    check(!editor.ready && !pending.ready && editor.validate().length === 1, "Pending rendering or validation outlived schema disposal");

    // A parent observing readiness rebinds its model on render, including a model that needed defaults.
    let parentState;
    await register("x-schema-ready-demo", {
        state: {schema: simple, value: {name: "Before"}, ready: false, renders: 0},
        template: `
            <x-schema x-prop:schema="state.schema" x-model="state.value" x-on:readychange="editorReady"></x-schema>
            <button x-prop:disabled="!state.ready" x-attr:data-renders="state.renders">Apply</button>`,
        controller({state}) {
            return {
                load() { parentState = state; },
                editorReady({event}) { state.ready = event.currentTarget.ready; }
            };
        }
    });
    const parent = document.body.appendChild(document.createElement("x-schema-ready-demo"));
    const schemaEditor = () => parent.shadowRoot.querySelector("x-schema");
    const apply = () => parent.shadowRoot.querySelector("button");
    await until(() => schemaEditor()?.ready && !apply().disabled, "The parent did not observe initial schema readiness");
    const original = {};
    const parentChanges = [];
    schemaEditor().addEventListener("change", event => parentChanges.push(event.detail));
    parentState.value = original;
    await until(() => schemaEditor().ready && schemaEditor().value.name === "Current" && !apply().disabled,
        "Rebinding a model with defaults kept the parent action disabled");
    check(parentChanges.length === 1 && parentChanges[0].oldValue === original && parentChanges[0].newValue === parentState.value,
        "Defaults were not handed back to the current parent binding exactly once");
    const rebound = schemaEditor().shadowRoot.querySelector("x-template");
    for (let render = 1; render <= 3; render++) {
        parentState.renders = render;
        await until(() => apply().dataset.renders === String(render), "The parent did not render again");
    }
    check(schemaEditor().ready && schemaEditor().shadowRoot.querySelector("x-template") === rebound,
        "The readiness observer kept replacing the same prepared model");
    const nameInput = () => schemaEditor().shadowRoot.querySelector("x-template").shadowRoot.querySelector("x-datafield").shadowRoot.querySelector("input");
    commit(nameInput(), "Edited");
    check(parentState.value.name === "Edited" && parentChanges.at(-1).oldValue.name === "Current", "Editing the prepared model lost its change payload");
    parentState.value = original;
    await until(() => !schemaEditor().ready, "Restoring the original input was mistaken for a pending rebind");
    await until(() => schemaEditor().ready && nameInput()?.value === "Current", "Restoring the original input kept the edited value");
    check(parentChanges.length === 3 && parentState.value.name === "Current", "Restoring the original input did not publish its defaults");
    parentState.value = {name: "Replacement"};
    await until(() => schemaEditor().ready && nameInput()?.value === "Replacement", "An intentional replacement was lost");
    parentState.value = {};
    await until(() => schemaEditor().ready && nameInput()?.value === "Current", "A second replacement was not prepared");
    check(parentChanges.length === 4, "Replacing a model published unexpected changes");

    // Missing binding targets alone should survive an unchanged parent rebind without emitting a new model.
    parentState.schema = {type: "object", properties: {name: {type: "string"}}};
    parentState.value = {name: "Complete"};
    await until(() => schemaEditor().ready && nameInput()?.value === "Complete", "The placeholder schema did not render");
    const incomplete = {};
    parentState.value = incomplete;
    await until(() => schemaEditor().ready && nameInput()?.value === "", "The missing field was not prepared for binding");
    const placeholderRenderer = nameInput();
    parentState.renders++;
    await until(() => apply().dataset.renders === String(parentState.renders), "The parent did not rebind the incomplete model");
    check(schemaEditor().ready && nameInput() === placeholderRenderer && parentState.value === incomplete && parentChanges.length === 4,
        "Preparing a binding placeholder changed the parent model or rebuilt its renderer");

    // Keep an already prepared model across disconnection, without reporting the same defaults twice.
    const remounting = document.createElement("x-schema");
    const remountChanges = [];
    remounting.addEventListener("change", event => remountChanges.push(event.detail));
    remounting.schema = simple;
    remounting.value = {};
    document.body.append(remounting);
    await until(() => remounting.ready, "The standalone schema did not prepare its initial model");
    const prepared = remounting.value;
    remounting.remove();
    check(!remounting.ready, "The detached standalone schema retained readiness");
    document.body.append(remounting);
    await until(() => remounting.ready, "The prepared schema did not remount");
    check(remounting.value === prepared && remountChanges.length === 1, "Remount replaced a prepared model or notified its defaults again");

    // Disposing before the pending defaults render must not publish that stale model.
    const abandoned = document.createElement("x-schema");
    let abandonedChanges = 0;
    abandoned.addEventListener("change", () => abandonedChanges++);
    abandoned.schema = simple;
    abandoned.value = {};
    document.body.append(abandoned);
    check(abandoned.value.name === "Current", "The model was not prepared before disposal");
    await abandoned.unload();
    await nextFrame();
    check(abandonedChanges === 0 && !abandoned.ready, "A pending default notification escaped disposal");
}

const browserOptions = {realTime: true, csp: "default-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'"};

test("dynamic template readiness preserves bindings, focus, commands and form validation", chromiumOnly, async () => {
    await runInChromium(verifyEditors, [new URLSearchParams({case: "template"})], browserOptions);
});

test("schema editor readiness follows source, model and disabled replacements in a form", chromiumOnly, async () => {
    await runInChromium(verifyEditors, [new URLSearchParams({case: "schema"})], browserOptions);
});

test("the embedded x-template and x-schema examples become ready and validate", chromiumOnly, async () => {
    await runInChromium(verifyEditors, [new URLSearchParams({case: "examples"})], browserOptions);
});
