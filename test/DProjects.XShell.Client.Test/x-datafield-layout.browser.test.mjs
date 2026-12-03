import test from "node:test";
import {chromiumOnly, runInChromium} from "./helpers/chromium.mjs";

async function verifyDatafieldLayout() {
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

    // Mount the actual definitions with the normal Component renderer and state engine.
    const services = {
        config: {app: {basePath: "", baseUrl: location.origin + "/"}, xshell: {}, modules: {x: {defaults: {
            component: {renderEngine: "x-client", stateEngine: "proxy"}
        }}}},
        logger: console,
        bus: {emit() {}},
        modules: {},
        navigation: {},
        loader: {async load(resource) {
            if (resource === "state-engine:proxy") return proxy;
            if (resource === "render-engine:x-client") return renderer;
            if (typeof resource !== "string" || resource.startsWith("schema:")) return {};
            throw new Error("Unexpected resource " + resource);
        }}
    };
    services.services = {beginScope({context}) {
        const events = new Events({scopeContext: context});
        return {resolve: name => name === "events" ? events : services[name], async dispose() { events.dispose(); }};
    }};
    for (const name of ["x-datafield", "x-datafields"]) {
        const file = "/components/" + name + ".js";
        const modulePath = "/_assets/x/current";
        const path = modulePath + file;
        const {default: definition} = await import("/resources/x" + file);
        const context = {resourceName: name, resourcePath: path, resourceDefinition: {moduleId: "x", modulePath}, appBasePath: "", services};
        await createComponentClassFromJsDefinition(path, context, {...definition, meta: {id: name}});
    }

    // Exercise inherited error modes and the grid's slotted-field override.
    const fixture = document.createElement("section");
    fixture.style.cssText = "width:320px; font-size:16px; --x-datafield-label-display:block; --x-datafield-error-color:rgb(200, 0, 0);"
        + "--x-datafield-border:1px solid black; --x-font-size-small:12px";
    fixture.innerHTML = `
        <x-datafield id="standard" type="text" label="Name" required></x-datafield>
        <x-datafields class="grid"><x-datafield id="grid" type="text" label="Name" required></x-datafield></x-datafields>
        <x-datafield id="collapsible" label="Progress" collapsed collapsible><p>Details</p></x-datafield>
        <x-datafield id="menu" class="menuitem" type="select" label="Status" required></x-datafield>
    `;
    document.body.append(fixture);

    const field = id => fixture.querySelector("#" + id);
    const find = (id, selector) => field(id).shadowRoot?.querySelector(selector);
    const visible = element => getComputedStyle(element).display !== "none";
    for (const id of ["standard", "grid", "menu"]) {
        await until(() => find(id, ".error-inline") && find(id, ".error-label"), id + " did not render validation errors");
    }
    check(find("grid", ".input").getBoundingClientRect().width > 0, "Slotted grid input is missing");
    check(field("grid").validate().some(error => error.message === "Required"), "Grid validation did not report the required error");

    // Verify the collapse toggle on the slotted input, including a second click.
    await until(() => find("collapsible", ".input.slot"), "Collapsible field did not render");
    const collapsibleInput = find("collapsible", ".input.slot");
    const caption = find("collapsible", ".caption");
    check(!visible(collapsibleInput), "Initially collapsed field is visible");
    caption.click();
    await until(() => visible(collapsibleInput), "Clicking the label did not expand the field");
    caption.click();
    await until(() => !visible(collapsibleInput), "Clicking the label again did not collapse the field");

    // Check layout independently of the selected error presentation.
    for (const mode of ["inline", "label"]) {
        fixture.style.setProperty("--x-datafield-error-display", mode);
        for (const id of ["standard", "grid", "menu"]) {
            for (const placement of ["inline", "label"]) {
                const error = find(id, ".error-" + placement);
                check(visible(error) === (id !== "grid" && placement === mode), id + " has incorrect " + mode + " error visibility");
            }
        }
        const gridInput = getComputedStyle(find("grid", ".input"));
        check(gridInput.borderTopColor === "rgb(200, 0, 0)" && gridInput.color === "rgb(200, 0, 0)", "Grid invalid styling was lost");
        check(find("standard", ".input").getBoundingClientRect().top >= find("standard", "label").getBoundingClientRect().bottom,
            "The standard field should stack its label and input");

        const label = find("menu", "label");
        const labelRect = label.getBoundingClientRect();
        const input = find("menu", ".input").getBoundingClientRect();
        const text = label.querySelector(".label");
        const error = find("menu", ".error-" + mode).getBoundingClientRect();
        check(labelRect.width === 96 && Math.abs(labelRect.left - field("menu").getBoundingClientRect().left - 9.6) < 0.1,
            "Menu label width or margin changed");
        check(Math.abs(parseFloat(getComputedStyle(label).paddingTop) - 6.4) < 0.1 && input.top === labelRect.top
            && input.left === labelRect.right && input.right === field("menu").getBoundingClientRect().right,
            "Menu label and input no longer share one row");
        check(getComputedStyle(text).fontWeight === "400" && getComputedStyle(text, "::after").content === '":"', "Menu label styling was lost");
        check(mode === "inline" ? error.top >= input.bottom : error.top >= labelRect.bottom && error.right <= input.left,
            "Menu error interferes with the label and input row");
    }

    field("grid").value = "Ada";
    await until(() => !find("grid", ".error-inline"), "Correcting the grid value did not clear the error");
    check(getComputedStyle(find("grid", ".input")).borderTopColor === "rgb(0, 0, 0)", "Correcting the value did not clear invalid styling");
}

test("x-datafield preserves grid suppression, collapse toggling and menu layout", chromiumOnly, async () => {
    await runInChromium(verifyDatafieldLayout, [""], {realTime: true});
});
