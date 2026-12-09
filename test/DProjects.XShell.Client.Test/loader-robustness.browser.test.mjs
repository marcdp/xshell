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
