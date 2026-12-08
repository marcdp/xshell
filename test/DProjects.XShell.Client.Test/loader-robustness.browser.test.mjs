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
