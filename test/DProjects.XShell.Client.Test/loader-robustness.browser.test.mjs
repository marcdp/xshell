import assert from "node:assert/strict";
import test from "node:test";
import {chromiumOnly, runInChromium} from "./helpers/chromium.mjs";

test("cached SVG loads return independent deep DOM clones", chromiumOnly, async () => {
    await runInChromium(async () => {
        // Load one SVG from the built-in handler and compare two caller-owned DOM nodes.
        const {default: Loader} = await import("/resources/xshell/services/loader.js");
        const src = "/app/loader-test.svg";
        const resolver = {resolve: () => ({definition: {loader: "icon-svg", cache: true}, url: src, path: src})};
        const loader = new Loader({resolver, bus: {emit() {}}}, {appBasePath: "", xshellAssetsPath: "/resources/xshell"});
        const [first, second] = await loader.load(["icon:test", "icon:test"]);
        if (!(first instanceof SVGElement) || first === second || !first.isEqualNode(second)) throw new Error("Expected independent SVG nodes");
        first.querySelector("path").setAttribute("d", "M9 9");
        if (second.querySelector("path").getAttribute("d") !== "M0 0") throw new Error("Cached SVG children were shared");
        if (loader.registry.length !== 1) throw new Error("Expected one concrete attempt");
    }, ["cached-svg"], {handleRequest(request, response) {
        if (request.url !== "/app/loader-test.svg") return false;
        response.writeHead(200, {"Content-Type": "image/svg+xml"}).end('<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0"/></svg>');
        return true;
    }});
});

test("Chromium fetches resolved asset paths at root and nested mounts", chromiumOnly, async () => {
    const requests = [];
    await runInChromium(async () => {
        const {default: Loader} = await import("/resources/xshell/services/loader.js");
        const {default: Resolver} = await import("/resources/xshell/services/resolver.js");
        const mount = new URL(location.href).searchParams.get("mount");
        const generation = new URL(location.href).searchParams.get("generation");
        const path = `/_assets/demo/${generation}/`;
        const config = {app: {baseUrl: location.origin + mount + "/"}, xshell: {resolver: {
            string: {"demo:/{path}": {src: path + "{path}?view=%2Ffull#details", loader: location.origin + "/resources/xshell/loaders/string-any.js"}}
        }}};
        const resolver = new Resolver({config});
        const loader = new Loader({resolver, bus: {emit() {}}}, {appBasePath: mount, xshellAssetsPath: "/resources/xshell"});
        const value = await loader.load("string:demo:/Item $&.txt?ignored=true#logical");
        if (value !== generation) throw new Error("Expected the requested generation");
        if (loader.registry[0].path !== path + "Item $&.txt?view=%2Ffull#details") throw new Error("Expected the original virtual path");
    }, ["mount=&generation=1.0.dev", "mount=/apps/demo&generation=1.0.hash"], {
        realTime: true,
        handleRequest(request, response) {
            const match = /^(?:\/apps\/demo)?\/_assets\/demo\/(1\.0\.(?:dev|hash))\/Item%20\$&\.txt\?view=%2Ffull$/.exec(request.url);
            if (!match) return false;
            requests.push(request.url);
            response.writeHead(200, {"Content-Type": "text/plain"}).end(match[1]);
            return true;
        }
    });
    assert.deepEqual(requests, ["/_assets/demo/1.0.dev/Item%20$&.txt?view=%2Ffull", "/apps/demo/_assets/demo/1.0.hash/Item%20$&.txt?view=%2Ffull"]);
});

test("Component and Layout registry reuse follows the element name in generated locator forms", chromiumOnly, async () => {
    await runInChromium(async () => {
        const {default: Loader} = await import("/resources/xshell/services/loader.js");
        const {default: Resolver} = await import("/resources/xshell/services/resolver.js");
        const chartRule = src => ({src, loader: "component-js", cache: true, moduleId: "x-chart", modulePath: "/app/chart"});
        const layoutRule = {src: "/app/chart/x-layout-{name}.js", loader: "component-js", cache: true, moduleId: "x", modulePath: "/app/chart"};
        const childRule = chartRule("/app/chart/x-chart-{name}.js");
        const config = {app: {baseUrl: location.origin + "/"}, xshell: {resolver: {
            component: {"x-chart": chartRule("/app/chart/x-chart.js"), "x-chart-{name}": childRule, "x-chart:x-chart-{name}": childRule},
            layout: {"x-layout-{name}": layoutRule, "x:x-layout-{name}": layoutRule},
            schema: {component: {src: "/resources/xshell/schemas/component.schema.json", loader: "schema-json", cache: true}},
            "state-engine": {proxy: {src: "/resources/xshell/state-engines/proxy.js", loader: "esm-js"}},
            "render-engine": {"x-client": {src: "/resources/xshell/render-engines/x-client.js", loader: "esm-js"}}
        }}};
        const resolver = new Resolver({config});
        const services = {modules: {}, logger: console};
        const loader = new Loader({resolver, services, bus: {emit() {}}}, {appBasePath: "", xshellAssetsPath: "/resources/xshell"});
        services.loader = loader;
        const check = (condition, message) => { if (!condition) throw new Error(message); };
        const qualifiedFirst = new URL(location.href).searchParams.get("order") === "qualified";

        // Register the base first, then verify both conventional alias orders in separate browser profiles.
        const chart = await loader.load("component:x-chart");
        check(chart === customElements.get("x-chart"), "Unqualified base Component was not registered");
        const qualified = "component:x-chart:x-chart-tooltip";
        const unqualified = "component:x-chart-tooltip";
        const [first, second] = qualifiedFirst ? [qualified, unqualified] : [unqualified, qualified];
        const tooltip = await loader.load(first);
        check(tooltip !== chart, "Qualified tooltip returned the already registered chart class");
        check(tooltip === customElements.get("x-chart-tooltip"), "Tooltip did not load under its own identity");
        check(await loader.load(second) === tooltip, "Sequential Component aliases did not reuse the registered class");

        // Colons in logical suffixes must not affect registry lookup or rewrite the concrete resource.
        const suffix = "?view=wide:compact#part:detail";
        for (const resource of [qualified, unqualified]) {
            check(await loader.load(resource + suffix) === tooltip, "Component suffix changed registry identity");
        }
        const layoutLocator = (qualifiedFirst ? "layout:x:x-layout-main" : "layout:x-layout-main") + suffix;
        const layout = await loader.load(layoutLocator);
        check(layout === customElements.get("x-layout-main"), "Layout did not load under its own identity");
        for (const resource of ["layout:x:x-layout-main", "layout:x-layout-main"]) {
            check(await loader.load(resource + "#part:detail?inside:fragment") === layout, "Layout alias did not reuse the registered class");
        }
        const layoutAttempts = loader.registry.filter(entry => entry.resource.startsWith("layout:"));
        check(layoutAttempts.length === 1 && layoutAttempts[0].resource === layoutLocator &&
            layoutAttempts[0].path === "/app/chart/x-layout-main.js" && layoutAttempts[0].moduleId === "x", "Layout locator, path, or ownership changed");

        // The definition declares a tag different from its locator. Discover the child below a nested self-reference.
        const tree = await loader.load("component:x-chart:x-chart-tree");
        check(tree === customElements.get("x-fixture-tree"), "Recursive Component did not register under its declared identifier");
        check(Boolean(customElements.get("x-chart-leaf")), "Genuine child dependency was not loaded");
    }, ["order=qualified", "order=unqualified"], {
        realTime: true,
        handleRequest(request, response) {
            const id = /^\/app\/chart\/(x-[\w-]+)\.js$/.exec(request.url)?.[1];
            if (!id) return false;
            const meta = {id: id === "x-chart-tree" ? "x-fixture-tree" : id, stateEngine: "proxy", renderEngine: "x-client"};
            const template = id === "x-chart-tree" ? '<x-fixture-tree x-if="false"><x-chart-leaf></x-chart-leaf></x-fixture-tree>' : "";
            response.writeHead(200, {"Content-Type": "text/javascript"}).end("export default " + JSON.stringify({meta, template}));
            return true;
        }
    });
});
