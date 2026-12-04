import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import test from "node:test";
import { chromiumOnly, runInChromium } from "./helpers/chromium.mjs";
import definition from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/pages/preferences/keyboard-shortcuts.js";

test("Keyboard shortcuts is declared in the Preferences menu with an existing icon", async () => {
    const manifest = await readFile(new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/x/manifest.jsonc", import.meta.url), "utf8");
    const config = JSON.parse(manifest.replace(/^\s*\/\/[^\r\n]*/gm, ""));
    const preferences = config.xshell.services.menus.options.definitions.preferences;
    const item = preferences.items.find(({id}) => id === "keyboard-shortcuts");
    assert.equal(preferences.scope, "global");
    assert.equal(item.label, definition.meta.title);
    assert.equal(item.href, "/pages/preferences/keyboard-shortcuts.js");
    assert.equal(item.icon, definition.meta.icon);
    await access(new URL(`../../src/DProjects.XShell/Resources/DProjects.XShell/x/icons/${item.icon}.svg`, import.meta.url));
});

async function verifyKeyboardShortcutsPage() {
    const load = path => import("/resources/" + path);
    const [
        { createPageClassFromJsDefinition }, { createComponentClassFromJsDefinition }, { default: SchemaLoader },
        { default: renderer }, { default: proxy }, { default: Events }, { default: Timer }
    ] = await Promise.all([
        "xshell/loaders/page-js.js", "xshell/loaders/component-js.js", "xshell/loaders/schema-json.js",
        "xshell/render-engines/x-client.js", "xshell/state-engines/proxy.js", "xshell/services/events.js", "xshell/services/timer.js"
    ].map(load));
    const check = (condition, message) => { if (!condition) throw new Error(message); };
    const errors = [];
    window.addEventListener("error", event => errors.push(event.error ?? event.message));
    window.addEventListener("unhandledrejection", event => errors.push(event.reason));
    window.requestAnimationFrame = callback => setTimeout(callback, 0);
    const until = async (test, message) => {
        for (let attempt = 0; attempt < 50 && !errors.length; attempt++) {
            if (test()) return;
            await new Promise(resolve => setTimeout(resolve, 10));
        }
        throw new Error([message, ...errors.map(error => error.stack ?? error)].join("\n"));
    };

    // Load the real Page, component, and XTemplate implementations over the test server.
    const path = "/_assets/x/current";
    const defaults = { component: { renderEngine: "x-client", stateEngine: "proxy" }, page: { renderEngine: "x-client", stateEngine: "proxy" } };
    const bus = Object.assign(new EventTarget(), {emit(type) { this.dispatchEvent(new Event(type)); }});
    const schemaLoader = new SchemaLoader();
    const shortcut = (scope, key, label, props = {}) =>
        ({scope, key, label, context: "", description: "", icon: "", available: true, conflict: false, ...props});
    const initial = [
        shortcut("global", "Ctrl+K", "Find", {description: "Locate commands", icon: "x-search"}),
        shortcut("area", "Ctrl+S", "Save report", {conflict: true, context: "Tools"}),
        shortcut("area", "Ctrl+S", "Export report", {conflict: true, context: "Tools"}),
        shortcut("page", "Meta+S", "Save file", {available: false, context: "Editor"})
    ];
    let rows = initial, reads = 0, error;
    const services = {
        config: {app: {}, xshell: {}, modules: {x: {defaults}}},
        bus, logger: console, modules: {}, navigation: {},
        shortcuts: {list() { reads++; if (error) throw error; return rows; }},
        loader: {async load(resource) {
            if (resource === "state-engine:proxy") return proxy;
            if (resource === "render-engine:x-client") return renderer;
            if (typeof resource !== "string") return {};
            if (resource.startsWith("schema:")) return schemaLoader.load(`/resources/xshell/schemas/${resource.slice(7)}.schema.json`);
            throw new Error("Unexpected resource " + resource);
        }}
    };
    services.services = {beginScope({context}) {
        const events = new Events({scopeContext: context}), timer = new Timer({scopeContext: context});
        return {resolve: name => ({events, timer})[name] ?? services[name], async dispose() { events.dispose(); timer.dispose(); }};
    }};
    const context = (name, file) =>
        ({resourceName: name, resourcePath: path + file, resourceDefinition: {moduleId: "x", modulePath: path}, appBasePath: "", services});
    for (const name of ["x-button", "x-datafield", "x-datafields", "x-listview", "x-listview-head", "x-listview-column", "x-listview-body",
        "x-listview-item", "x-notice", "x-chip"]) {
        const file = "/components/" + name + ".js";
        const {default: definition} = await load("x" + file);
        await createComponentClassFromJsDefinition(path + file, context(name, file), {...definition, meta: {id: name}});
    }
    const file = "/pages/preferences/keyboard-shortcuts.js", src = path + file;
    const {default: definition} = await load("x" + file);
    const Page = await createPageClassFromJsDefinition(src, context("keyboard-shortcuts", file), definition);
    const page = new Page({src, bus, navigation: services.navigation});
    const host = Object.assign(document.createElement("x-page"), {page});
    host.setAttribute("src", src);
    document.body.append(host);
    await page.load();
    check(reads === 1, "The snapshot was not loaded during initialization");
    await page.mount({host});
    check(reads === 2, "The snapshot was not refreshed on mount");

    // Exercise rendered scope groups, status indicators and case-insensitive filters.
    const group = scope => host.querySelector(`x-datafield[label="${scope} shortcuts"]`);
    const count = scope => group(scope)?.querySelectorAll("x-listview-item").length;
    const selected = (global, area, page) => count("Global") === global && count("Area") === area && count("Page") === page;
    await until(() => selected(1, 2, 1), "Shortcut rows were not grouped by scope");
    check(group("Global").querySelector('x-icon[icon="x-search"]'), "Action icon is missing");
    check(group("Global").textContent.includes("Available"), "Available status is missing");
    check(group("Page").textContent.includes("Unavailable"), "Unavailable status is missing");
    check(group("Area").querySelectorAll('x-chip[label="Conflict"]').length === 2, "Conflict statuses are missing");
    check(host.querySelector('x-notice[type="warning"]'), "Conflict notice is missing");
    const search = () => host.querySelector('x-datafield[type="search"]')?.shadowRoot?.querySelector("input");
    const checkbox = () => host.querySelector('x-datafield[type="checkbox"]')?.shadowRoot?.querySelector("input");
    await until(() => search() && checkbox(), "Filters did not render");
    const searchFor = value => {
        search().value = value;
        search().dispatchEvent(new Event("input", {bubbles: true}));
    };
    for (const [query, expected] of [["cTrL+k", [1, 0, 0]], ["fINd", [1, 0, 0]], ["LOCATE", [1, 0, 0]],
        ["toolS", [0, 2, 0]], ["pAgE", [0, 0, 1]], ["", [1, 2, 1]]]) {
        searchFor(query);
        await until(() => selected(...expected), "Unexpected search results for " + query);
    }
    checkbox().click();
    await until(() => selected(0, 2, 0), "Conflicts-only results are incorrect");
    check(group("Global").querySelector('[role="status"]')?.textContent.includes("No matching shortcuts"), "Missing empty state");
    check(reads === 2, "Filtering should not retrieve a new snapshot");
    checkbox().click();
    await until(() => selected(1, 2, 1), "Clearing the checkbox did not restore results");

    // Refresh on the user action and on every existing navigation or menu event.
    const refresh = () => host.querySelector('x-toolbar[slot="header-actions"] x-button')?.shadowRoot?.querySelector("button");
    await until(() => refresh(), "The Refresh button did not render in header actions");
    rows = [];
    refresh().click();
    await until(() => selected(0, 0, 0) && !host.querySelector('x-notice[type="warning"]'), "Refresh did not show an empty snapshot");
    for (const [event, row] of [
        ["xshell:navigation:end", initial[3]], ["xshell:area:change", initial[1]], ["xshell:menus:change", initial[0]]
    ]) {
        const before = reads;
        rows = [row];
        bus.emit(event);
        await until(() => selected(...["global", "area", "page"].map(scope => Number(row.scope === scope))), "Snapshot did not update on " + event);
        check(reads === before + 1, "Expected a single refresh on " + event);
    }

    // Surface retrieval failures and verify that the Page scope releases subscriptions on unload.
    error = new Error("Could not read shortcuts");
    refresh().click();
    await until(() => host.querySelector('x-notice[type="error"]')?.getAttribute("message") === error.message, "Missing error notice");
    check(!group("Global"), "Stale rows should not be shown after an error");
    error = null;
    refresh().click();
    await until(() => selected(1, 0, 0) && !host.querySelector('x-notice[type="error"]'), "Refresh did not recover from the error");
    await page.unmount();
    await page.unload();
    const before = reads;
    bus.emit("xshell:menus:change");
    bus.emit("xshell:area:change");
    bus.emit("xshell:navigation:end");
    check(reads === before, "Unmounted Page retained subscriptions after unload");
}

test("Keyboard shortcuts Preferences validates, compiles and renders with live filters and refresh", chromiumOnly, async () => {
    await runInChromium(verifyKeyboardShortcutsPage, [""]);
});
