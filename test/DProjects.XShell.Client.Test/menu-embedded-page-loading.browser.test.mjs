import test from "node:test";
import { chromiumOnly, runInChromium } from "./helpers/chromium.mjs";

async function verifyEmbeddedLoading() {
    const [
        {default: AppMenu}, {default: MenuItem}, {default: Anchor}, {default: ContextMenu}, {default: Menus}, {default: Logger},
        {createXPageClass}, {createComponentClassFromJsDefinition}, {createPageClassFromJsDefinition},
        {default: renderEngine}, {default: stateEngine}
    ] = await Promise.all([
        "x/components/x-app-menu.js", "x/components/x-menuitem.js", "x/components/x-anchor.js", "x/components/x-contextmenu.js",
        "xshell/services/menus.js", "xshell/services/logger.js", "xshell/x-page.js", "xshell/loaders/component-js.js",
        "xshell/loaders/page-js.js", "xshell/render-engines/x-client.js", "xshell/state-engines/proxy.js"
    ].map(path => import("/resources/" + path)));

    // Connect the actual menu presenters and Page host to an in-memory Page resource fixture.
    const check = (condition, message) => { if (!condition) throw new Error(message); };
    const waitFor = async (condition, message) => {
        for (let attempt = 0; attempt < 120; attempt++) {
            if (condition()) return;
            await new Promise(resolve => setTimeout(resolve, 10));
        }
        throw new Error(message);
    };
    const defaults = {renderEngine: "x-client", stateEngine: "proxy"};
    const config = {
        app: {basePath: "/app", baseUrl: location.origin + "/app/"},
        xshell: {ui: {layouts: {embed: "test-embed"}}},
        modules: {x: {defaults: {component: defaults, page: defaults}}}
    };
    const bus = new EventTarget();
    bus.emit = (type, detail) => bus.dispatchEvent(new CustomEvent(type, {detail}));
    const areas = {getAreas: () => [], getCurrentArea: () => null, getModuleId: () => "x", resolveAreaId() {}, getArea() {}};
    const embedded = (label, href, loading) => ({label, href, open: "embed", outlet: "self", ...(loading ? {loading} : {})});
    const menus = new Menus({config, bus, areas}, {definitions: {global: {scope: "global", items: [
        {label: "Profiles", children: [embedded("Profile selector", "/profiles.js", "eager")]},
        {label: "Search", children: [embedded("Search options", "/search.js")]},
        {label: "Settings", href: "/settings.js", open: "stack", loading: "eager"}
    ]}}});
    const pages = new Map(), loads = [], navigated = [], focusCalls = [];
    const loader = {async load(resource) {
        if (resource === "state-engine:proxy") return stateEngine;
        if (resource === "render-engine:x-client") return renderEngine;
        if (resource === "layout:test-embed") return customElements.get("test-embed");
        if (typeof resource === "string" && resource.startsWith("page:")) {
            loads.push(resource.slice(5));
            return pages.get(resource.slice(5));
        }
        return {};
    }};
    const navigation = {buildUrlAbsolute: ({href}) => href, navigate: item => navigated.push(item)};
    const services = {
        config, bus, areas, menus, loader, navigation, logger: new Logger({}), modules: {resolveModuleId: () => "x"},
        events: {on() {}}, tasks: {list: () => []}, preferences: {get: async (_, fallback) => fallback}
    };
    services.services = {beginScope: () => ({resolve: name => services[name], async dispose() {}})};
    const context = resourceName => ({resourceName, appBasePath: "/app", resourceDefinition: {moduleId: "x"}, services});
    customElements.define("test-embed", class extends HTMLElement {});
    customElements.define("x-page", createXPageClass(services));
    for (const [name, definition] of [["x-anchor", Anchor], ["x-contextmenu", ContextMenu], ["x-menuitem", MenuItem], ["x-app-menu", AppMenu]]) {
        await createComponentClassFromJsDefinition("/components/" + name + ".js", context(name), {
            ...definition, meta: {...definition.meta, id: name}
        });
    }
    for (const src of ["/profiles.js", "/search.js"]) {
        pages.set(src, await createPageClassFromJsDefinition(src, context(src), {
            template: '<input aria-label="Embedded Page input">',
            controller: ({page}) => ({
                focus() {
                    // Track requests even if the browser blocks focusing hidden content.
                    focusCalls.push(src);
                    page.host.querySelector("input").focus();
                }
            })
        }));
    }

    // Wait for eager rendering while both submenus are collapsed and focus is elsewhere.
    const outside = document.body.appendChild(document.createElement("button"));
    outside.focus();
    const menu = document.body.appendChild(document.createElement("x-app-menu"));
    const item = label => menu.shadowRoot?.querySelector(`x-menuitem[label="${label}"]`);
    const page = label => item(label)?.shadowRoot?.querySelector("x-page");
    const submenu = label => item(label)?.shadowRoot?.querySelector("x-contextmenu");
    const eager = () => page("Profile selector");
    const lazy = () => page("Search options");
    await waitFor(() => eager()?.querySelector("input") && lazy() && submenu("Profiles"), "Collapsed menu did not render the eager Page");
    check(getComputedStyle(submenu("Profiles")).display === "none", "Profiles expanded before activation");
    check(eager().loading === "eager" && lazy().loading === "lazy", "Loading strategies did not reach both Page hosts");
    check(loads.join() === "/profiles.js", "A collapsed lazy or ordinary item started loading");
    check(document.activeElement === outside && focusCalls.length === 0, "Hidden eager Page took focus");

    // Open and reopen the same Page, then open the lazy Page and activate an ordinary link.
    const loadedPage = eager().page;
    for (let count = 1; count <= 2; count++) {
        item("Profiles").expand();
        await waitFor(() => eager().getRootNode().activeElement === eager().querySelector("input") && focusCalls.length === count,
            "Eager Page did not receive focus on expansion");
        check(eager().page === loadedPage && loads.join() === "/profiles.js", "Expanding reloaded the eager Page");
        item("Profiles").dispatchEvent(new KeyboardEvent("keydown", {key: "Escape", bubbles: true}));
        await waitFor(() => getComputedStyle(submenu("Profiles")).display === "none", "Escape did not collapse Profiles");
    }
    item("Search").expand();
    await waitFor(() => focusCalls.at(-1) === "/search.js", "Lazy Page did not load and receive focus on expansion");
    check(loads.join() === "/profiles.js,/search.js", "Unexpected embedded Page loads");
    check(!page("Settings"), "Ordinary navigation created an embedded host");
    item("Settings").shadowRoot.querySelector("x-anchor").shadowRoot.querySelector("a").click();
    check(navigated.length === 1 && navigated[0].href === "/settings.js" && navigated[0].open === "stack", "Ordinary navigation changed");
}

test("Chromium loads eager menu Pages before expansion and preserves lazy loading, focus, and navigation", chromiumOnly,
    () => runInChromium(verifyEmbeddedLoading, [""], {realTime: true}));
