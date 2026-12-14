import test from "node:test";
import { chromiumOnly, runInChromium } from "./helpers/chromium.mjs";

async function verifyModulesPreferences() {
    const load = path => import("/resources/" + path);
    const [
        { createPageClassFromJsDefinition }, { createComponentClassFromJsDefinition },
        { default: renderer }, { default: proxy }, { default: Events }, { default: Timer }
    ] = await Promise.all([
        "xshell/loaders/page-js.js", "xshell/loaders/component-js.js", "xshell/render-engines/x-client.js",
        "xshell/state-engines/proxy.js", "xshell/services/events.js", "xshell/services/timer.js"
    ].map(load));
    const check = (condition, message) => { if (!condition) throw new Error(message); };
    const errors = [];
    window.addEventListener("error", event => errors.push(event.error ?? event.message));
    window.addEventListener("unhandledrejection", event => errors.push(event.reason));
    window.requestAnimationFrame = callback => setTimeout(callback, 0);
    const until = async (test, message) => {
        for (let attempt = 0; attempt < 50 && !errors.length; attempt++) {
            const result = test();
            if (result) return result;
            await new Promise(resolve => setTimeout(resolve, 10));
        }
        throw new Error([message, ...errors.map(error => error.stack ?? error)].join("\n"));
    };

    // Load the real Page and ListView definitions with a deterministic Modules Service.
    const origin = location.origin, path = "/_assets/x/current", repositories = [
        { id: "shared", label: "Bootstrap catalog", url: origin + "/first/index.json" },
        { id: "shared", label: "Other catalog", url: origin + "/second/index.json" }
    ];
    const catalog = Promise.withResolvers(), requests = [], reads = [];
    const defaults = { component: { renderEngine: "x-client", stateEngine: "proxy" }, page: { renderEngine: "x-client", stateEngine: "proxy" } };
    const services = {
        config: { app: { id: "x", repositories }, xshell: { assets: { path: "/_assets/xshell" } }, modules: { x: { version: "1.0.0", defaults } } },
        logger: console, bus: Object.assign(new EventTarget(), { emit() {} }),
        modules: {
            registry: [], getAvailableModules: async () => ({ repositorySizes: [2048, null], modules: [
                { id: "addon", repository: "shared", url: repositories[0].url, size: 512 },
                { id: "unknown", repository: "shared", url: repositories[0].url, size: null }
            ] }),
            getActiveModuleAssets: id => id === "xshell" ? { url: origin + "/packages/xshell/module.zip", size: 1024 } : null,
            getRepository(position) { reads.push(position); return catalog.promise; },
            getRepositoryModule(id, options) {
                reads.push([id, options.repositoryPosition]);
                if (id === "packed" || id === "unknown") return {
                    definition: { version: "2.0.0", files: [{ path: "/index.js", size: 1024 }] },
                    assetsUrl: origin + "/packages/" + id + "/module.zip", assetsSize: id === "packed" ? 512 : undefined
                };
                return { definition: { label: "Catalog X", version: "2.0.0" }, repository: repositories[0], repositoryPosition: 0 };
            }
        },
        navigation: { buildUrlAbsolute: ({ href }) => href, navigate: request => requests.push(request) },
        loader: { async load(resource) {
            if (resource === "state-engine:proxy") return proxy;
            if (resource === "render-engine:x-client") return renderer;
            if (typeof resource !== "string" || resource.startsWith("schema:")) return {};
            throw new Error("Unexpected resource " + resource);
        } }
    };
    services.services = { beginScope({ context }) {
        const events = new Events({ scopeContext: context }), timer = new Timer({ scopeContext: context });
        return { resolve: name => ({ events, timer })[name] ?? services[name], async dispose() { events.dispose(); timer.dispose(); } };
    } };
    const context = (name, file) =>
        ({ resourceName: name, resourcePath: path + file, resourceDefinition: { moduleId: "x", modulePath: path }, appBasePath: "", services });
    for (const name of ["x-listview", "x-listview-head", "x-listview-column", "x-listview-body", "x-listview-item", "x-anchor", "x-file-size"]) {
        const file = "/components/" + name + ".js";
        const { default: definition } = await load("x" + file);
        await createComponentClassFromJsDefinition(path + file, context(name, file), { ...definition, meta: { id: name } });
    }
    const mount = async (name, query = "") => {
        const file = "/pages/preferences/" + name + ".js", src = path + file + query;
        const { default: definition } = await load("x" + file);
        const Page = await createPageClassFromJsDefinition(src, context(name, file), { ...definition });
        const page = new Page({ src, bus: services.bus, navigation: services.navigation });
        const host = Object.assign(document.createElement("x-page"), { page });
        host.setAttribute("src", src);
        document.body.append(host);
        await page.load();
        await page.mount({ host });
        return host;
    };
    const dblclick = element => element.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, composed: true }));
    const enter = element => element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, composed: true }));
    const external = row => until(() => row.querySelector("x-anchor")?.shadowRoot?.querySelector("a[target='_blank']"), "Missing external index link");

    // Render compressed and uncompressed sizes from the inspection result.
    if (new URLSearchParams(location.search).has("detail-sizes")) {
        const detail = await mount("modules-detail", "?id=packed&catalog=true");
        const size = (host, label) => host.querySelector('x-datafield[label="' + label + '"]');
        await until(() => size(detail, "Compressed file size")?.querySelector("x-file-size")?.shadowRoot?.textContent.trim() === "512 bytes",
            "Compressed size did not render");
        await until(() => size(detail, "Uncompressed file size")?.querySelector("x-file-size")?.shadowRoot?.textContent.trim() === "1.00 KB",
            "Uncompressed size did not render");
        const unknown = await mount("modules-detail", "?id=unknown&catalog=true");
        await until(() => size(unknown, "Compressed file size")?.textContent.trim() === "Unavailable", "Missing compressed size did not render");
        return;
    }

    // The repository and module lists display known byte counts and preserve columns for missing data.
    const preferences = await mount("modules");
    if (new URLSearchParams(location.search).has("sizes")) {
        const repositoryList = await until(() => preferences.querySelector('x-datafield[label="Repositories"]'), "Repositories did not render");
        const installed = await until(() => preferences.querySelector('x-datafield[label="Installed modules"]'), "Installed modules did not render");
        const available = await until(() => preferences.querySelector('x-datafield[label="Available modules"]'), "Available modules did not render");
        const formattedSize = (list, id) => list.querySelector(`x-listview-item[label="${id}"] x-file-size`)?.shadowRoot?.textContent.trim();
        await until(() => repositoryList.querySelector('x-listview-column[label="Size"]'), "Repositories is missing the Size column");
        await until(() => installed.querySelector('x-listview-column[label="Size"]'), "Installed modules is missing the Size column");
        await until(() => available.querySelector('x-listview-column[label="Size"]'), "Available modules is missing the Size column");
        await until(() => formattedSize(repositoryList, "shared") === "2.00 KB", "Repository total did not render");
        const repositoryRows = repositoryList.querySelectorAll("x-listview-item");
        check(repositoryRows[0].children[2].querySelector("x-file-size"), "Repository Size is misaligned when Tags is empty");
        check(repositoryRows[1].children[2].textContent.trim() === "—", "Unknown repository size did not render a dash");
        await until(() => formattedSize(installed, "xshell") === "1.00 KB", "Installed ZIP size did not render");
        await until(() => formattedSize(available, "addon") === "512 bytes", "Available module size did not render");
        check(available.querySelector('x-listview-item[label="unknown"]')?.textContent.includes("—"), "Unknown size did not render a dash");
        return;
    }

    // Test actual row activation and isolation of the embedded external links.
    const row = await until(() => preferences.querySelector("x-listview-item")?.value === 0 && preferences.querySelector("x-listview-item"),
        "Repository zero did not render as a ListView value");
    const link = await external(row);
    check(link.href === repositories[0].url, "Repository index link changed");
    link.addEventListener("click", event => event.preventDefault());
    dblclick(link);
    enter(link);
    check(!requests.length, "External repository link activated the row");
    dblclick(row);
    check(requests[0]?.href.endsWith("/modules-repository.js") && requests[0]?.open === "stack" && requests[0]?.params.position === 0,
        "Repository row did not open the correct Stack Page");

    // Verify that the details Pages bind their queries and render current metadata and published modules.
    const repository = await mount("modules-repository", "?position=" + requests[0].params.position);
    const field = (host, label) => host.querySelector('x-datafield[label="' + label + '"]')?.textContent.trim();
    await until(() => field(repository, "Metadata source") === "Bootstrap configuration", "Bootstrap metadata was not rendered");
    check(repository.page.label === "Bootstrap catalog" && field(repository, "Precedence") === "1", "Configured label or precedence is wrong");
    const indexUrl = origin + "/first/x/2.0.0.dev/index.json";
    catalog.resolve({ ...repositories[0], label: "Current catalog", author: "Example author", website: origin + "/about", tags: ["catalog"],
        modules: [{ id: "x", version: "2.0.0", url: repositories[0].url, indexUrl },
            { id: "addon", version: null, url: repositories[0].url, indexUrl: null }] });
    const published = await until(() => repository.querySelector('x-listview-item[label="x"]'), "Published module did not render");
    check(repository.querySelector('x-listview-column[label="Version"]') && published.firstElementChild.textContent.trim() === "2.0.0",
        "Published module did not show the repository version");
    const addon = repository.querySelector('x-listview-item[label="addon"]');
    check(addon.firstElementChild.textContent.trim() === "",
        "Published module without a stable version did not leave the version blank");
    check(!addon.querySelector("x-anchor") && addon.lastElementChild.textContent.trim() === "",
        "Published module without a module index URL did not leave the link blank");
    check(repository.page.label === "Current catalog" && field(repository, "Author") === "Example author", "Current metadata did not render");
    check(repository.querySelectorAll('x-datafield[label="Published modules"]').length === 1 &&
        !repository.querySelector('x-datafield[label="Active modules advertised"], x-datafield[label="Advertised modules not loaded"]'),
        "Published modules summary fields still render");
    const moduleLink = await external(published);
    check(repository.querySelector('x-listview-column[label="Module index"]') && moduleLink.href === indexUrl, "Module index link is wrong");
    moduleLink.addEventListener("click", event => event.preventDefault());
    dblclick(moduleLink);
    enter(moduleLink);
    check(requests.length === 1, "External module link activated the row");
    dblclick(published);
    check(requests[1]?.href.endsWith("/modules-detail.js") && requests[1]?.open === "stack", "Published module did not open Stack details");
    const detail = await mount("modules-detail", "?" + new URLSearchParams(requests[1].params));
    await until(() => field(detail, "Version") === "2.0.0", "Repository version did not render for the active module ID");
    check(JSON.stringify(reads) === '[0,["x",0]]', "Repository position was not bound into both Pages");
    check(field(detail, "Repository") === "Bootstrap catalog (shared)", "Module details did not identify repository zero");
    check(!errors.length, errors.map(error => error.stack ?? error).join("\n"));
}

test("Modules Preferences renders repository inspection and isolates external links from Stack activation", chromiumOnly, async () => {
    await runInChromium(verifyModulesPreferences, [""]);
});

test("Modules Preferences renders the Size columns in repository and module lists", chromiumOnly, async () => {
    await runInChromium(verifyModulesPreferences, ["sizes"]);
});

test("Module Details renders inspected ZIP and resource sizes", chromiumOnly, async () => {
    await runInChromium(verifyModulesPreferences, ["detail-sizes"]);
});
