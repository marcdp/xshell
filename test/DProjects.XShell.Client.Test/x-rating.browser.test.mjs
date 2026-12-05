import {readFile} from "node:fs/promises";
import test from "node:test";
import {chromiumOnly, runInChromium} from "./helpers/chromium.mjs";

async function verifyRating() {
    const [{createComponentClassFromJsDefinition}, {default: renderer}, {default: proxy}, {default: Events}, {default: IconLoader}] = await Promise.all([
        "xshell/loaders/component-js.js", "xshell/render-engines/x-client.js", "xshell/state-engines/proxy.js", "xshell/services/events.js",
        "xshell/loaders/icon-svg.js"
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

    // Load the actual definitions with the same Component state engine and template bindings.
    const modulePath = "/_assets/x/current";
    const iconLoader = new IconLoader();
    const services = {
        config: {app:{basePath:"", baseUrl:location.origin + "/"}, xshell:{}, modules:{x:{defaults:{component:{renderEngine:"x-client", stateEngine:"proxy"}}}}},
        logger: console,
        bus: {emit() {}},
        modules: {},
        navigation: {},
        timer: window,
        loader: {async load(resource) {
            if (resource === "state-engine:proxy") return proxy;
            if (resource === "render-engine:x-client") return renderer;
            if (resource?.startsWith?.("icon:")) return iconLoader.load("/icons/" + resource.slice(5) + ".svg");
            if (typeof resource !== "string" || resource.startsWith("schema:")) return {};
            throw new Error("Unexpected resource " + resource);
        }}
    };
    services.services = {beginScope({context}) {
        const events = new Events({scopeContext:context});
        return {resolve: name => name === "events" ? events : services[name], async dispose() { events.dispose(); }};
    }};
    const fixture = {
        state: {rating:0, quality:0},
        template: `
            <x-rating id="rating" label="Enjoyment" max="10" step="0.5" x-model="state.rating"></x-rating>
            <x-rating id="readonly" label="Average" value="4.5" readonly></x-rating>
            <x-rating id="disabled" value="2" disabled></x-rating>
            <x-datafield id="field" type="rating" label="Quality" min="0.5" max="10" step="0.5" required autofocus autoselect
                x-model="state.quality"></x-datafield>
            <output id="rating-value" x-text="state.rating"></output>
            <output id="field-value" x-text="state.quality"></output>`
    };
    for (const name of ["x-icon", "x-rating", "x-datafield", "x-test-rating"]) {
        const file = "/components/" + name + ".js";
        const path = modulePath + file;
        const definition = name === "x-test-rating" ? fixture : (await import("/resources/x" + file)).default;
        const context = {resourceName:name, resourcePath:path, resourceDefinition:{moduleId:"x", modulePath}, appBasePath:"", services};
        await createComponentClassFromJsDefinition(path, context, {...definition, meta:{id:name}});
    }

    // Exercise the standalone and field bindings using actual DOM events.
    const root = document.body.appendChild(document.createElement("x-test-rating")).shadowRoot;
    const byId = id => root.getElementById(id);
    const control = element => element?.shadowRoot?.querySelector(".stars");
    const fieldRating = () => byId("field")?.shadowRoot?.querySelector("x-rating");
    const output = id => byId(id).textContent;
    const star = (element, number) => control(element).querySelector(`[data-star="${number}"]`);
    const filled = (element, selector) => control(element).querySelectorAll(".fill." + selector).length;
    const point = (element, number, fraction, type = "click", pointerType = "mouse") => {
        const target = star(element, number);
        const box = target.getBoundingClientRect();
        target.dispatchEvent(new PointerEvent(type, {bubbles:true, clientX:box.left + box.width * fraction, pointerType}));
    };
    const key = (element, key) => {
        const event = new KeyboardEvent("keydown", {key, bubbles:true, cancelable:true});
        control(element).dispatchEvent(event);
        return event.defaultPrevented;
    };
    await until(() => control(byId("rating")) && control(byId("readonly")) && control(byId("disabled")) && control(fieldRating()),
        "Rating controls did not render");
    const rating = byId("rating"), readonly = byId("readonly"), disabled = byId("disabled"), field = byId("field");
    const changes = [], fieldChanges = [];
    rating.addEventListener("change", event => changes.push(event.detail));
    field.addEventListener("datafield:change", event => fieldChanges.push(event.detail));
    check(control(rating).getAttribute("role") === "slider" && control(rating).getAttribute("aria-label") === "Enjoyment"
        && control(rating).getAttribute("aria-valuemax") === "10" && star(rating, 10), "Slider semantics or custom maximum are missing");
    await until(() => star(rating, 1).querySelector(".fill").shadowRoot?.querySelector("path")?.getAttribute("fill") === "currentColor",
        "The filled star icon did not render");
    await until(() => fieldRating().shadowRoot.activeElement === control(fieldRating()), "The rating field did not autofocus");

    // Both star layers use the inherited theme and the slider has no enclosing decoration.
    root.host.style.setProperty("--x-color-primary", "light-dark(blue, aqua)");
    root.host.style.setProperty("--x-color-text-gray", "light-dark(dimgray, silver)");
    for (const [scheme, selected, muted] of [["light", "rgb(0, 0, 255)", "rgb(105, 105, 105)"], ["dark", "rgb(0, 255, 255)", "rgb(192, 192, 192)"]]) {
        root.host.style.colorScheme = scheme;
        check(getComputedStyle(star(rating, 1).querySelector(".fill")).color === selected
            && getComputedStyle(star(rating, 1)).color === muted, "Stars did not follow the " + scheme + " theme");
    }
    check(getComputedStyle(control(rating)).borderTopWidth === "0px" && getComputedStyle(control(rating)).backgroundColor === "rgba(0, 0, 0, 0)",
        "The standalone rating has an enclosing background or border");

    // Hover previews the pointer's half-star without changing the model or the accessible value.
    point(rating, 4, .25, "pointermove");
    await until(() => filled(rating, "full") === 3 && filled(rating, "half") === 1, "The half-star preview did not render");
    check(rating.value === 0 && changes.length === 0 && control(rating).getAttribute("aria-valuenow") === "0", "Hover changed the committed rating");
    control(rating).dispatchEvent(new PointerEvent("pointerleave"));
    await until(() => !filled(rating, "full") && !filled(rating, "half"), "Leaving the rating did not clear the preview");
    point(rating, 4, .25);
    await until(() => output("rating-value") === "3.5", "Half-star selection did not reach x-model");
    check(changes.length === 1 && changes[0].oldValue === 0 && changes[0].newValue === 3.5, "Selection did not emit the standard change detail");
    point(rating, 4, .25);
    await until(() => output("rating-value") === "0", "Clicking the same half-star did not clear the selection");
    point(rating, 10, .75, "click", "touch");
    check(rating.value === 10 && changes.length === 3, "Touch did not select the last star");

    // Verify keyboard increments and endpoints, then normalize external values silently.
    rating.focus();
    check(rating.shadowRoot.activeElement === control(rating), "The public focus method did not focus the slider");
    check(getComputedStyle(control(rating)).outlineStyle === "solid", "The focused slider has no visible outline");
    for (const [pressed, expected] of [["ArrowLeft", 9.5], ["ArrowDown", 9], ["ArrowRight", 9.5], ["ArrowUp", 10], ["Home", 0], ["End", 10]]) {
        check(key(rating, pressed) && rating.value === expected, pressed + " did not move the rating");
    }
    check(key(rating, "End") && changes.length === 9, "Selecting the same keyboard value emitted a change");
    rating.max = 6;
    rating.step = 1;
    rating.value = 8.6;
    await until(() => rating.value === 6 && !star(rating, 7) && filled(rating, "full") === 6, "External updates did not clamp the rating and resize the scale");
    rating.value = 2.6;
    await until(() => rating.value === 3 && filled(rating, "full") === 3, "An external value did not round to the current step");
    check(changes.length === 9 && output("rating-value") === "10", "An external assignment emitted a model change");

    // Check accessible readonly output and blocked interaction in both restricted states.
    check(control(readonly).getAttribute("role") === "img" && control(readonly).getAttribute("aria-label") === "Average: 4.5 out of 5"
        && filled(readonly, "half") === 1, "Readonly did not announce or display the fractional rating");
    check(control(disabled).getAttribute("aria-disabled") === "true" && control(disabled).tabIndex === -1, "Disabled state is not exposed");
    for (const [element, value] of [[readonly, 4.5], [disabled, 2]]) {
        element.addEventListener("change", () => { throw new Error("A restricted rating emitted a change"); });
        point(element, 1, .75);
        check(!key(element, "Home") && element.value === value, "A restricted rating allowed editing");
    }

    // Validate the field at zero and after binding, then check numeric constraints on external assignments.
    check(field.validate()[0]?.message === "Required", "A zero rating passed required validation");
    document.activeElement?.blur();
    field.focus();
    check(fieldRating().shadowRoot.activeElement === control(fieldRating()), "The datafield focus method did not focus the rating");
    point(fieldRating(), 2, .25);
    await until(() => output("field-value") === "1.5", "The rating field did not bind the new value");
    check(!field.validate().length && fieldChanges.length === 1 && fieldChanges[0].newValue === 1.5, "The datafield did not validate or publish the selection");
    point(fieldRating(), 2, .25);
    await until(() => output("field-value") === "0", "Clearing a rating field did not update its model");
    check(field.validate()[0]?.message === "Required", "Clearing the rating did not restore the required error");
    for (const [value, message] of [[11, "Value too high"], [.25, "Value too low"], [1.25, "Invalid rating increment"], ["invalid", "Invalid number"]]) {
        field.value = value;
        check(field.validate()[0]?.message === message, "Incorrect datafield validation for " + value);
    }
}

test("x-rating renders, previews, binds and validates ratings with pointer and keyboard input", chromiumOnly, async () => {
    await runInChromium(verifyRating, [""], {realTime:true, async handleRequest(request, response) {
        const icon = request.url.match(/^\/icons\/(x-[\w-]+\.svg)$/)?.[1];
        if (!icon) return false;
        const path = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/x/icons/" + icon, import.meta.url);
        const content = await readFile(path);
        response.writeHead(200, {"Content-Type":"image/svg+xml"}).end(content);
        return true;
    }});
});
