import test from "node:test";
import {chromiumOnly, runInChromium} from "./helpers/chromium.mjs";

async function verifyDateRange() {
    const [{createComponentClassFromJsDefinition}, {default: renderer}, {default: proxy}, {default: Events}] = await Promise.all([
        "xshell/loaders/component-js.js", "xshell/render-engines/x-client.js", "xshell/state-engines/proxy.js", "xshell/services/events.js"
    ].map(path => import("/resources/" + path)));
    const check = (condition, message) => { if (!condition) throw new Error(message); };
    let renderError;
    window.addEventListener("error", event => { renderError ??= event.error; });
    window.addEventListener("unhandledrejection", event => { renderError ??= event.reason; });
    const until = async (condition, message) => {
        for (let attempt = 0; attempt < 100; attempt++) {
            if (renderError) throw renderError;
            if (condition()) return;
            await new Promise(resolve => setTimeout(resolve, 10));
        }
        throw new Error(message);
    };

    // Load the real field and form definitions with the client renderer, state engine, and schemas.
    const schema = name => fetch("/resources/xshell/schemas/" + name + ".schema.json").then(response => response.json());
    const [componentSchema, contractSchema] = await Promise.all([schema("component"), schema("contract")]);
    componentSchema.$defs = {...componentSchema.$defs, [contractSchema.$id]: contractSchema};
    const modulePath = "/_assets/x/current";
    const theme = document.createElement("link");
    theme.rel = "stylesheet";
    theme.href = modulePath + "/styles/index.css";
    await new Promise((resolve, reject) => {
        theme.onload = resolve;
        theme.onerror = reject;
        document.head.append(theme);
    });
    const services = {
        config: {app:{basePath:"", baseUrl:location.origin + "/"}, xshell:{}, modules:{x:{defaults:{component:{renderEngine:"x-client", stateEngine:"proxy"}}}}},
        logger: {...console, error(message, detail) { renderError ??= new Error(message + ": " + JSON.stringify(detail)); }},
        bus: {emit() {}}, modules: {}, navigation: {}, timer: window,
        loader: {async load(resource) {
            if (resource === "state-engine:proxy") return proxy;
            if (resource === "render-engine:x-client") return renderer;
            if (resource === "schema:component") return componentSchema;
            if (typeof resource !== "string") return {};
            throw new Error("Unexpected resource " + resource);
        }}
    };
    services.services = {beginScope({context}) {
        const events = new Events({scopeContext:context});
        return {resolve: name => name === "events" ? events : services[name], async dispose() { events.dispose(); }};
    }};
    const fixture = {
        contract: {properties: {period:{type:"any", default:{from:null, to:null}, state:true}}},
        template: `
            <x-form id="form" command="save-period" data-record="example">
                <x-datafield id="period" type="daterange" label="Period" x-model="state.period" autofocus collapsible></x-datafield>
            </x-form>
            <x-datafield id="readonly" type="daterange" label="Readonly period" readonly
                default='{"from":"2026-01-01","to":"2026-12-31"}' x-prop:value="state.period"></x-datafield>
            <x-datafield id="default" type="daterange" disabled default='{"from":"2026-01-01","to":null}'></x-datafield>
            <x-datafield id="empty" type="daterange"></x-datafield>`
    };
    for (const name of ["x-datafield", "x-form", "x-test-daterange"]) {
        const file = "/components/" + name + ".js";
        const path = modulePath + file;
        const definition = name === "x-test-daterange" ? fixture : (await import("/resources/x" + file)).default;
        const context = {resourceName:name, resourcePath:path, resourceDefinition:{moduleId:"x", modulePath}, appBasePath:"", services};
        await createComponentClassFromJsDefinition(path, context, {...definition, meta:{id:name}});
    }

    // Check native rendering, defaults, focus, and collapse.
    const host = document.body.appendChild(document.createElement("x-test-daterange"));
    const root = host.shadowRoot;
    await until(() => ["period", "readonly", "default", "empty"].every(id => root.getElementById(id)?.shadowRoot?.querySelector(".daterange")),
        "Date range controls did not render");
    const form = root.getElementById("form"), field = root.getElementById("period"), readonly = root.getElementById("readonly");
    const disabled = root.getElementById("default"), empty = root.getElementById("empty");
    const inputs = element => [...element.shadowRoot.querySelectorAll(".daterange input[type=date]")];
    const [from, to] = inputs(field);
    const pair = (value, from, to) => value?.from === from && value?.to === to;
    check(pair(empty.value, null, null) && pair(disabled.value, "2026-01-01", null), "Range defaults were not initialized");
    check(pair(readonly.value, null, null), "The range default overrode a bound value");
    check(inputs(disabled)[0].value === "2026-01-01", "The default is missing from the native control");
    check(from.getAttribute("aria-label") === "Period: Start date" && to.getAttribute("aria-label") === "Period: End date", "Missing endpoint names");
    check(field.shadowRoot.querySelector("label").htmlFor === from.id, "The field label does not point to the first date");
    await until(() => field.shadowRoot.activeElement === from, "The start date did not autofocus");
    to.focus();
    check(field.shadowRoot.activeElement === to, "The second date did not receive focus");
    field.focus();
    check(field.shadowRoot.activeElement === from, "The field's public focus method did not focus the start date");
    const inputBody = from.closest(".input-body");
    check(inputBody === to.closest(".input-body"), "The range endpoints do not share a disclosure body");
    field.collapsed = true;
    await until(() => inputBody.offsetHeight === 0 && getComputedStyle(inputBody).overflow === "hidden", "The range did not collapse as a unit");
    field.collapsed = false;
    await until(() => inputBody.offsetHeight > 0, "The range did not expand");
    field.style.width = "260px";
    check(Math.abs(from.offsetWidth - to.offsetWidth) <= 1 && to.offsetLeft > from.offsetLeft
        && from.parentElement.scrollWidth <= from.parentElement.clientWidth, "The narrow range did not fit two equal columns");
    for (const [scheme, background] of [["light", "rgb(255, 255, 255)"], ["dark", "rgb(30, 30, 30)"]]) {
        host.style.colorScheme = scheme;
        check(getComputedStyle(from.parentElement).backgroundColor === background
            && getComputedStyle(from.parentElement).borderTopWidth !== "0px"
            && inputs(field).every(input => getComputedStyle(input).borderTopWidth === "0px"
                && getComputedStyle(input).backgroundColor === "rgba(0, 0, 0, 0)"), "The range did not share one themed background and border");
    }

    // Validate empty, open, complete, equal, malformed, and out-of-bounds values.
    field.min = "2026-01-01";
    field.max = "2026-12-31";
    await until(() => inputs(field).every(input => input.min === field.min && input.max === field.max), "Date bounds did not reach both inputs");
    const expect = (from, to, message) => {
        field.value = {from, to};
        check(field.validate()[0]?.message === message, "Unexpected validation result for " + JSON.stringify(field.value));
    };
    expect(null, null);
    expect("2026-01-01", null);
    expect(null, "2026-12-31");
    expect("2026-01-01", "2026-12-31");
    expect("2026-01-01", "2026-01-01");
    expect("2026-02-29", null, "Invalid date");
    expect(null, "2026-1-01", "Invalid date");
    expect("2026-01-01T00:00:00Z", null, "Invalid date");
    expect(null, "", "Invalid date");
    expect("2026-12-31", "2026-01-01", "Invalid date range");
    expect("2025-12-31", null, "Date too early");
    expect(null, "2025-12-31", "Date too early");
    expect("2027-01-01", null, "Date too late");
    expect(null, "2027-01-01", "Date too late");
    expect("2026-01-01", {toString:null}, "Invalid date");
    await until(() => from.value === "2026-01-01" && to.value === "", "A malformed endpoint prevented the controls from rendering");
    for (const value of [null, 0, "2026-01-01", [], {}, {from:null}]) {
        field.value = value;
        check(field.validate()[0]?.message === "Invalid date range", "Malformed value passed validation");
    }
    field.required = true;
    await until(() => inputs(field).every(input => input.required), "Required did not reach both inputs");
    expect(null, null, "Required");
    expect("2026-01-01", null, "Required");
    expect(null, "2026-12-31", "Required");
    expect("2026-01-01", "2026-12-31");
    field.min = null;
    field.max = null;
    expect("2024-02-29", "2024-02-29");

    // Change the parent state, then edit the controls and verify whole-object binding and events.
    const original = Object.freeze({from:"2026-12-01", to:"2026-12-31"});
    host.period = original;
    await until(() => from.value === original.from && to.value === original.to && inputs(readonly)[1].value === original.to,
        "External state did not update the editable and readonly controls");
    const changes = [], notified = [];
    field.addEventListener("change", event => changes.push(event.detail));
    field.addEventListener("datafield:change", event => notified.push(event.detail));
    const edit = (input, value) => {
        input.value = value;
        input.dispatchEvent(new Event("change", {bubbles:true, composed:true}));
    };
    edit(to, "2026-11-30");
    await until(() => inputs(readonly)[1].value === "2026-11-30", "Editing the end date did not update the bound range");
    check(pair(host.period, "2026-12-01", "2026-11-30") && host.period !== original, "Editing mutated or reordered the original range");
    check(changes.length === 1 && notified.length === 1 && changes[0].oldValue === original && changes[0].newValue === host.period
        && notified[0].oldValue === original && notified[0].newValue === host.period, "Expected one of each standard change event with the full range");
    check(field.validate()[0]?.message === "Invalid date range", "Editing a reversed range did not report an error");
    edit(from, "");
    await until(() => inputs(readonly)[0].value === "", "Clearing the start date did not update the bound range");
    check(pair(host.period, null, "2026-11-30") && changes.length === 2 && notified.length === 2, "Clearing did not commit a null endpoint");

    // Check that neither restricted field can commit an edit.
    check(inputs(readonly).every(input => input.readOnly) && inputs(disabled).every(input => input.disabled), "Readonly or disabled flags are missing");
    for (const element of [readonly, disabled]) {
        const value = element.value;
        let changed = false;
        element.addEventListener("change", () => changed = true);
        for (const input of inputs(element)) edit(input, "2027-01-01");
        check(element.value === value && !changed, "A readonly or disabled date range accepted a change");
    }

    // Submit through the form's normal command handler and verify revalidation after edits.
    const submitted = [];
    form.addEventListener("command", event => submitted.push({detail:event.detail, period:host.period}));
    const submit = () => field.dispatchEvent(new CustomEvent("command", {bubbles:true, composed:true, detail:{command:"submit"}}));
    submit();
    const error = form.errors[0];
    check(!submitted.length && error?.label === "Period" && error.message === "Required", "An incomplete range did not block form submission");
    await until(() => field.shadowRoot.querySelector(".error-inline")?.textContent.includes("Required"), "The normal inline error was not rendered");
    edit(from, "2026-11-30");
    await until(() => form.errors.length === 0, "Changing the range did not clear the form's validation errors");
    submit();
    check(submitted.length === 1 && submitted[0].detail.command === "save-period" && submitted[0].detail.data.record === "example"
        && pair(submitted[0].period, "2026-11-30", "2026-11-30"), "A valid date range did not submit with up-to-date state");
}

test("x-datafield edits and submits a single date range through native date inputs", chromiumOnly, async () => {
    await runInChromium(verifyDateRange, [""], {realTime:true});
});
