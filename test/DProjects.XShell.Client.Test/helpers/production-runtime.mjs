import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import { once } from "node:events";
import { cp, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:https";
import { dirname, extname, join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { withChromiumPage as openChromiumPage } from "./chromium.mjs";
import { withFirefoxPage as openFirefoxPage } from "./firefox.mjs";
import { createZipWorker } from "./service-worker-zip.mjs";
import {withTestIdentityProvider} from "../fixtures/identity-provider.mjs";

const [workspace, resources, assembly, expectedPath, scenario] = process.argv.slice(2);
const certPath = join(workspace, "fixture-cert.pem"), keyPath = join(workspace, "fixture-key.pem");
const tls = { cert: await readFile(certPath), key: await readFile(keyPath) };
const spki = createHash("sha256").update(new X509Certificate(tls.cert).publicKey.export({ type: "spki", format: "der" })).digest("base64");
const withChromiumPage = (profile, run, flags = []) => openChromiumPage(profile, run, [`--ignore-certificate-errors-spki-list=${spki}`, ...flags]);
const withFirefoxPage = (profile, url, run) => openFirefoxPage(profile, url, run, { acceptInsecureCerts: true });
const repository = join(workspace, "www", "repository");
const accountsSource = join(workspace, "accounts-source");
const home = "Choose one focused, executable example.";
const changedHome = "Production generation updated.";
const htmlPage = "An HTML Page keeps its template and implementation";
const readJson = async path => JSON.parse(await readFile(path, "utf8"));
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const sri = bytes => "sha256-" + createHash("sha256").update(bytes).digest("base64");
const rawHash = integrity => Buffer.from(integrity.slice(7), "base64").toString("hex");
const physicalFile = (entry, path) => entry.files.find(file => file.path === path);
const fileMetadata = (path, bytes) => ({ path, size: Buffer.byteLength(bytes), hash: sha256(bytes) });
const packageCacheKey = (base, url, hash) => new URL("?" + new URLSearchParams({url, hash}), base).href;
const {moduleIndexes, catalog: developmentCatalog, developmentPage} = await readJson(expectedPath);
const chartSeries = ["area", "scatter", "bubble", "pie", "doughnut", "candlestick", "ohlc", "range-area", "boxplot", "histogram", "radar", "polar-bars", "polar-scatter", "gauge", "heatmap",
    "treemap", "sunburst", "tree", "sankey", "network"];
const chartConsumers = ["viewport", "navigator", "polar-axis", "polar-grid", "color-legend"];
const expected = new Map(moduleIndexes.map(module => [module.Module, module]));
const requests = [];
const publishedResources = new Map();
let filesystemFixtureFile = "";
let site = {name: "root", prefix: ""};
let cacheableIndex;
let developmentOrigin;

async function findCachedZip(page, url) {
    // Locate the integrity-scoped cache record for an existing package assertion.
    return page.evaluate(`(async () => {
        for (const name of (await caches.keys()).filter(name => name.startsWith("xshell-sw-verified-packages"))) {
            const cache = await caches.open(name);
            for (const key of await cache.keys()) {
                const params = new URL(key.url).searchParams;
                if (params.get("url") === ${JSON.stringify(url)} && params.has("hash")) return (await cache.match(key))?.ok;
            }
        }
        return false;
    })()`);
}

function staticServer(repositoryOnly) {
    // The test host serves generated startup files and the physical repository artifacts.
    return createServer(tls, async (request, response) => {
        const path = new URL(request.url, "https://localhost").pathname;
        const record = {url: `https://${request.headers.host}${path}`, status: 0};
        requests.push(record);
        const finish = (status, headers, body) => {
            record.status = status;
            response.writeHead(status, headers).end(request.method === "HEAD" ? undefined : body);
        };
        if (scenario === "profiles" && !repositoryOnly && path === "/profile-registry-fixture") {
            return finish(200, {"Content-Type": "text/html"}, '<!doctype html><link rel="icon" href="/favicon.svg">');
        }
        if (!repositoryOnly && (path === "/worker-fixture" || path === site.prefix + "/worker-fixture")) {
            return finish(200, {"Content-Type": "text/html"}, '<!doctype html><title>Worker fixture</title><link rel="icon" href="/favicon.svg">');
        }
        // Keep the controlled authenticated endpoint separate from the framework asset routes.
        if (path === (repositoryOnly ? "" : site.prefix) + "/authenticated-fetch/items") {
            const headers = {"Access-Control-Allow-Origin":"*", "Access-Control-Allow-Headers":"Authorization"};
            if (request.method === "OPTIONS") return finish(204, headers);
            if (request.headers.authorization !== "Basic " + Buffer.from("package-test:synthetic").toString("base64")) {
                return finish(401, headers);
            }
            return finish(200, {...headers, "Content-Type":"application/json"}, '{"items":["authenticated"]}');
        }
        const filesystemRoot = site.prefix + "/filesystem-fixture/docs";
        if (scenario === "filesystem-authentication" && !repositoryOnly && (path === filesystemRoot || path === filesystemRoot + "/sample.txt")) {
            // Exercise the HTTP provider's real methods, body, and content negotiation after Vault authentication.
            if (request.headers.authorization !== "Basic " + Buffer.from("work:synthetic").toString("base64")) return finish(401);
            const entry = {path, type:path === filesystemRoot ? "directory" : "file"};
            const file = {path:filesystemRoot + "/sample.txt", type:"file"};
            if (request.method === "PUT" && path === file.path) {
                const chunks = [];
                for await (const chunk of request) chunks.push(chunk);
                filesystemFixtureFile = Buffer.concat(chunks).toString();
                return finish(200, {"Content-Type":"application/json"}, JSON.stringify(file));
            }
            if (request.headers.accept === "application/vnd.dprojects.fs.entries+json") {
                return finish(200, {"Content-Type":"application/vnd.dprojects.fs.entries+json"}, JSON.stringify(file) + "\n");
            }
            if (request.headers.accept === "application/vnd.dprojects.fs.entry+json") {
                return finish(200, {"Content-Type":"application/json"}, JSON.stringify(entry));
            }
            return finish(200, {"Content-Type":"text/plain"}, filesystemFixtureFile);
        }
        try {
            let file;
            if (publishedResources.has(path) ||
                /^\/repository\/(?:index\.json|[a-z][a-z0-9-]*\/(?:index\.json|[a-zA-Z0-9.+-]+\/(?:index\.json|module\.zip)))$/.test(path)) {
                if (repositoryOnly || site.name !== "cross") file = publishedResources.get(path) ?? join(repository, path.slice("/repository/".length));
            } else if (!repositoryOnly && (site.prefix === "" || path.startsWith(site.prefix + "/"))) {
                const relative = path.slice(site.prefix.length);
                if (["/index.html", "/index.js", "/sw.js", "/favicon.svg", "/manifest.webmanifest", "/icons/x-demo.svg"].includes(relative)) {
                    file = join(workspace, site.name, relative.slice(1));
                } else if (relative === "/" || (!relative.startsWith("/_assets/") && request.headers["sec-fetch-mode"] === "navigate")) {
                    file = join(workspace, site.name, "index.html");
                }
            }
            if (!file) return finish(404);
            const types = {".html": "text/html", ".js": "text/javascript", ".svg": "image/svg+xml", ".json": "application/json", ".zip": "application/zip",
                ".webmanifest": "application/manifest+json"};
            const headers = {"Content-Type": types[extname(file)] ?? "application/octet-stream", "Cache-Control": "no-store"};
            if (file === cacheableIndex) headers["Cache-Control"] = "public, max-age=3600, immutable";
            if (repositoryOnly) headers["Access-Control-Allow-Origin"] = developmentOrigin ?? localhostOrigin(appServer);
            if (!repositoryOnly && path === site.prefix + "/index.js") headers["Cache-Control"] = "no-cache";
            if (!repositoryOnly && path === site.prefix + "/sw.js") {
                const executable = site.name === "cross" ? origin(repoServer) : localhostOrigin(appServer);
                headers["Content-Security-Policy"] = `default-src 'none'; script-src ${executable}; connect-src https: http:`;
                headers["Cache-Control"] = "no-cache";
            }
            finish(200, headers, await readFile(file));
        } catch (error) {
            finish(error.code === "ENOENT" ? 404 : 500);
        }
    });
}

const appServer = staticServer(false);
const repoServer = staticServer(true);
const origin = server => `https://127.0.0.1:${server.address().port}`;
const localhostOrigin = server => `https://localhost:${server.address().port}`;
async function listen(server) {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
}

async function pack(source, ...flags) {
    const result = await promisify(execFile)("dotnet", [assembly, "pack", source, repository, ...flags], {timeout: 60000, windowsHide: true});
    return result.stdout.trim().split(/\r?\n/);
}

async function snapshot(paths) {
    return await Promise.all(paths.map(async path => [sha256(await readFile(path)), (await stat(path)).mtimeMs]));
}

async function verifyRepository() {
    // Read every advertised package with the same ZIP parser and extractor used by the Service Worker.
    const catalogPath = join(repository, "index.json");
    const catalog = await readJson(catalogPath);
    assert.equal(catalog.type, "repository");
    assert.equal(developmentCatalog.type, "repository");
    const { modules: productionModules, ...metadata } = catalog;
    const { modules: developmentModules, ...developmentMetadata } = developmentCatalog;
    assert.deepEqual(metadata, developmentMetadata);
    assert.deepEqual(Object.keys(productionModules), Object.keys(developmentModules));
    assert.ok(!(await readdir(repository, {recursive: true})).some(path => /^[^/]+\/index\.json$/.test(path.replaceAll("\\", "/"))));
    assert.deepEqual(Object.keys(catalog.modules), [...expected.keys()].sort());
    assert.ok(catalog.modules.xshell);
    assert.equal(catalog.modules.bootstrap, undefined);
    assert.ok(!Object.hasOwn(catalog.modules, "x-identity"));
    if (scenario === "charts") {
        // Check the canonical identity in the development catalog and clean production publication.
        const previousId = "x-charts";
        assert.ok(catalog.modules["x-chart"]);
        assert.ok(!Object.hasOwn(catalog.modules, previousId));
        assert.ok(!(await readdir(repository)).includes(previousId));
    }
    const files = [catalogPath];
    const packages = new Map();
    for (const [id, module] of expected) {
        const { versions } = productionModules[id];
        const dev = developmentModules[id].versions;
        assert.deepEqual(Object.keys(versions), [module.Version]);
        assert.deepEqual(Object.keys(versions), Object.keys(dev));
        const entry = versions[module.Version];
        const hash = entry.baseUrl.slice(`${id}/${module.Version}.`.length, -1);
        assert.match(hash, /^[0-9a-f]{64}$/);
        assert.equal(entry.baseUrl, `${id}/${module.Version}.${hash}/`);
        const dependencies = module.Dependencies.map(({Key, Value}) => [Key, Value]);
        assert.deepEqual(Object.entries(entry.dependencies), dependencies);
        assert.deepEqual(dev[module.Version], { baseUrl: `${id}/${module.Version}.dev/`, dependencies: entry.dependencies,
            files: entry.files.filter(file => file.path !== "/module.zip" && !/^\/bootstrap\.[a-z0-9-]+\.zip$/.test(file.path))
                .map(({path}) => ({ path, size: null, hash: null })) });
        assert.deepEqual(Object.entries(dev[module.Version].dependencies), dependencies);
        const directory = join(repository, id, `${module.Version}.${hash}`);
        const moduleIndexPath = join(directory, "index.json");
        const archivePath = join(directory, "module.zip");
        files.push(moduleIndexPath, archivePath);
        const indexBytes = await readFile(moduleIndexPath);
        const archive = await readFile(archivePath);
        assert.deepEqual(Object.keys(entry), ["baseUrl", "dependencies", "files"]);
        assert.deepEqual(physicalFile(entry, "/index.json"), fileMetadata("/index.json", indexBytes));
        const moduleIndex = JSON.parse(indexBytes);
        const owner = moduleIndex;
        assert.equal(owner.type, "module");
        assert.equal(owner.id, id);
        const published = new Set([...(owner.package?.publish ?? []),
            ...Object.keys(owner.package?.bootstraps ?? {}).map(name => `/bootstrap.${name}.zip`)]);
        assert.deepEqual(entry.files.map(file => file.path), ["/index.json", "/module.zip", ...published].sort());
        const layout = new Set(["index.json", "module.zip"]);
        for (const path of published) {
            const segments = path.slice(1).split("/");
            for (let count = 1; count <= segments.length; count++) layout.add(segments.slice(0, count).join("/"));
            const artifact = join(directory, path.slice(1));
            publishedResources.set("/repository/" + entry.baseUrl + segments.map(encodeURIComponent).join("/"), artifact);
            files.push(artifact);
        }
        assert.deepEqual((await readdir(directory, {recursive: true})).map(path => path.replaceAll("\\", "/")).sort(), [...layout].sort());
        assert.equal(owner.version, module.Version);
        assert.equal(owner.hash, hash);
        assert.equal(owner.assets, undefined);
        if (id === "xshell") {
            assert.equal(Object.hasOwn(owner, "xshell"), false);
            assert.equal(owner.resolver.esm.xshell.src, "/xshell.js");
            assert.equal(owner.services.temp, undefined);
            assert.equal(owner.services.dialog, undefined);
            assert.equal(owner.services.timer, undefined);
            assert.ok(!owner.files.some(file => ["/contracts/temp.json", "/services/temp.js", "/providers/temp-http.js"].includes(file.path)));
            assert.ok(!owner.files.some(file => ["/contracts/dialog.json", "/services/dialog.js"].includes(file.path)));
            assert.ok(owner.ui.components);
            assert.ok(owner.builtAt);
        } else assert.equal(owner.assets, undefined);
        assert.deepEqual(physicalFile(entry, "/module.zip"), fileMetadata("/module.zip", archive));
        assert.deepEqual(Object.entries(owner.dependencies ?? {}), dependencies);
        const worker = createZipWorker({archive});
        assert.equal((await worker.register()).type, "registered");
        if (id === "xshell" || id === "x") {
            // Verify Timer ownership in both the canonical inventory and the archive itself.
            if (id === "x") assert.deepEqual(owner.xshell.services.timer, {
                contract: "timer", implementation: "/services/timer.js", lifetime: "transient"
            });
            for (const path of ["/contracts/timer.json", "/services/timer.js"]) {
                assert.equal(owner.files.some(file => file.path === path), id === "x", path);
                assert.equal((await worker.request(path.slice(1))).status, id === "x" ? 200 : 404, path);
            }
        }
        if (id === "x") {
            assert.equal(owner.xshell.services.dialog.implementation, "/services/dialog.js");
            for (const path of ["/contracts/dialog.json", "/services/dialog.js"]) {
                assert.ok(owner.files.some(file => file.path === path), path);
                assert.equal((await worker.request(path.slice(1))).status, 200);
            }
        }
        if (id === "x-temp") {
            assert.equal(owner.xshell.services.temp.implementation, "/services/temp.js");
            for (const path of ["/contracts/temp.json", "/services/temp.js", "/providers/temp-http.js"]) {
                assert.ok(owner.files.some(file => file.path === path), path);
                assert.equal((await worker.request(path.slice(1))).status, 200);
            }
        }
        if (id === "x-accounts") {
            // Check every authored Accounts runtime module in addition to the generic ZIP size and digest checks.
            assert.equal(owner.xshell.services.accounts.implementation, "/services/accounts/client.js");
            const authored = await readdir(join(resources, id, "services"), {recursive:true});
            const paths = ["/contracts/accounts.json", ...authored.filter(path => path.endsWith(".js"))
                .map(path => "/services/" + path.replaceAll("\\", "/"))];
            for (const path of paths) assert.ok(owner.files.some(file => file.path === path), path);
        }
        if (id === "xshell") {
            const response = await worker.request("index.json");
            assert.equal(response.status, 200);
            const canonical = await response.json();
            const { builtAt, ...publishedFramework } = owner;
            assert.deepEqual(canonical, { ...publishedFramework, hash: "" });
            // Require the published entry and its canonical ZIP copy alongside the runtime's Profile support.
            for (const artifact of ["/bootstrap/index.js", "/bootstrap/sw.js"]) {
                assert.ok(published.has(artifact));
                assert.ok(owner.files.some(file => file.path === artifact));
            }
            for (const [service, files] of Object.entries({
                profiles: ["profiles.js", "registry.js", "startup.js"],
                identities: ["identities.js", "metadata.js", "registry.js"],
                preferences: ["preferences.js", "schema.js"],
                vault: ["vault.js", "worker.js"]
            })) {
                for (const file of files) {
                    const path = `/services/${service}/${file}`;
                    assert.ok(owner.files.some(file => file.path === path), path);
                }
            }
        }
        for (const file of owner.files) {
            const response = await worker.request(file.path.slice(1).split("/").map(encodeURIComponent).join("/"));
            assert.equal(response.status, 200, id + file.path);
            const content = Buffer.from(await response.arrayBuffer());
            assert.equal(content.length, file.size, id + file.path);
            assert.equal(sha256(content), file.hash, id + file.path);
            if (published.delete(file.path)) {
                assert.deepEqual(physicalFile(entry, file.path), fileMetadata(file.path, content));
                assert.deepEqual(await readFile(join(directory, file.path.slice(1))), content);
            }
        }
        assert.equal(published.size, 0);
        assert.equal(worker.parseCount, 1, id);
        if (id === "x-demo") {
            const compiled = owner.files.find(file => file.path === "/pages/02-pages/02-html-page.js");
            assert.deepEqual(compiled.resource, developmentPage);
            assert.equal(owner.files.some(file => file.path === "/pages/02-pages/02-html-page.html"), false);
            if (scenario === "charts") {
                for (const path of ["/datasets/chart-market.json", "/datasets/chart-statistics.json",
                    "/datasets/chart-capabilities.json", "/datasets/chart-specialized.json", "/datasets/chart-hierarchy.json", "/datasets/chart-relationships.json",
                    "/pages/09-charts/14-market-dashboard.js", "/pages/09-charts/15-financial-marks.js", "/pages/09-charts/16-statistical-dashboard.js",
                    "/pages/09-charts/17-radar-comparison.js", "/pages/09-charts/18-polar-charts.js", "/pages/09-charts/19-gauges.js",
                    "/pages/09-charts/20-heatmaps.js", "/pages/09-charts/21-operational-dashboard.js",
                    "/pages/09-charts/22-hierarchies.js", "/pages/09-charts/23-relationships.js", "/pages/09-charts/24-chart-accessibility.js"]) {
                    assert.ok(owner.files.some(file => file.path === path), path);
                }
            }
        }
        if (id === "x-chart" && scenario === "charts") {
            // Compare the generated Component inventory to the authored directory.
            const authored = (await readdir(join(resources, id, "components"))).filter(file => file.endsWith(".js"));
            const packaged = owner.files.filter(file => file.path.startsWith("/components/")).map(file => file.path.slice("/components/".length));
            assert.deepEqual(packaged.sort(), authored.sort());
            for (const part of ["tooltip", "crosshair", "selection", ...chartConsumers, ...chartSeries.map(type => "serie-" + type)]) {
                assert.ok(packaged.includes(`x-chart-${part}.js`));
            }
            assert.ok(owner.files.some(file => file.path === "/styles/charts.css"));
            assert.ok(owner.files.some(file => file.path === "/utils/chart-export.js"));
            assert.equal(moduleIndex.xshell?.resolver?.component, undefined);
            assert.equal(owner.resolver?.component, undefined);
        }
        packages.set(id, {entry, hash, moduleIndexPath, archivePath, zipHash: physicalFile(entry, "/module.zip").hash, version: module.Version});
    }
    return {files, packages};
}

function assertPhysicalBootstrap(page, config) {
    // The selected script is requested from the descriptor directory before virtual runtime assets.
    const expected = new URL("bootstrap/index.js", config.xshell.configUrl).href;
    const responses = page.events.filter(event => event.method === "Network.responseReceived").map(event => event.params.response);
    const bootstrapIndex = responses.findIndex(response => response.url === expected && response.status === 200);
    const runtimeIndex = responses.findIndex(response => response.url.endsWith(config.xshell.resolver.esm.xshell.src) && response.fromServiceWorker);
    assert.ok(bootstrapIndex >= 0, expected);
    assert.ok(runtimeIndex > bootstrapIndex, config.xshell.resolver.esm.xshell.src);
}

function domMatches(selector, text) {
    // Walk the actual layouts and components, including their open shadow roots.
    const roots = [document];
    for (const root of roots) {
        if ([...root.querySelectorAll(selector)].some(element => !text || element.textContent.includes(text))) return true;
        for (const element of root.querySelectorAll("*")) if (element.shadowRoot) roots.push(element.shadowRoot);
    }
    return false;
}

function clickHtmlPageLink() {
    // Click the authored relative .html link through the rendered XShell anchor.
    const roots = [document];
    for (const root of roots) {
        const host = [...root.querySelectorAll("x-anchor")].find(element => element.textContent.trim() === "HTML Page");
        host?.scrollIntoView();
        const link = host?.shadowRoot?.querySelector("a[href]") ?? host?.querySelector("a[href]");
        if (link) {
            link.click();
            return true;
        }
        for (const element of root.querySelectorAll("*")) if (element.shadowRoot) roots.push(element.shadowRoot);
    }
    return false;
}

async function waitFor(page, expression, description) {
    for (let attempt = 0; attempt < 160; attempt++) {
        try {
            const result = await page.evaluate(expression);
            if (result) return result;
        } catch (error) {
            if (!/context.*(destroyed|find|changed)|Cannot find.*context|navigated/i.test(error.message)) throw error;
        }
        await delay(100);
    }
    assert.fail(description + ": " + await page.evaluate("document.body.innerText"));
}

async function waitForPage(page, text) {
    await waitFor(page, `navigator.serviceWorker.controller && document.querySelector("x-page")?.layout === "main" &&
        (${domMatches})("p", ${JSON.stringify(text)})`, "The rendered Page did not contain " + text);
}

async function verifyDatasets(page, base) {
    // Load the explorer through normal navigation and exercise the real rendered components.
    await page.send("Page.navigate", {url: base + "/cookbook/advanced/datasets"});
    await waitForPage(page, "Apply the same options to the static and module-owned");
    const component = selector => `((selector) => {
        const roots = [document];
        for (const root of roots) {
            const element = root.querySelector(selector);
            if (element) return element;
            for (const child of root.querySelectorAll("*")) if (child.shadowRoot) roots.push(child.shadowRoot);
        }
    })(${JSON.stringify(selector)})`;
    const table = `(${component("x-dataset")})?.value?.tables[0]`;
    const keys = `${table}?.rows.map(row => row.value).join(",")`;
    const pager = `(${component("x-pager")})`;
    await waitFor(page, `${keys} === "E,A" && ${pager}?.hasMore === true`, "The static first page did not render");
    assert.deepEqual(await page.evaluate(`${table}.columns.map(column => column.name)`), ["label", "value"]);
    const next = `${pager}?.shadowRoot?.querySelector("x-button.next")?.shadowRoot?.querySelector("button")`;
    await waitFor(page, `${next}?.disabled === false`, "Missing or disabled DataSet Next button");
    await page.evaluate(`${next}.click()`);
    await waitFor(page, `${keys} === "I,R" && ${pager}?.hasMore === false`, "The static second page did not render");

    // Switch to the matching module-owned table.
    const source = `(${component('x-datafield[label="Source"]')})?.shadowRoot?.querySelector("select")`;
    await waitFor(page, `${source}?.options.length >= 2`, "The DataSet source selector did not render");
    const apply = `(${component('x-button[label="Apply options"]')})?.shadowRoot?.querySelector("button")`;
    await page.evaluate(`(() => {
        const select = ${source};
        select.value = "module";
        select.dispatchEvent(new Event("change", {bubbles:true}));
        ${apply}.click();
    })()`);
    await waitFor(page, `${keys} === "E,A" && (${domMatches})("code", "dataset:x-demo:status-explorer?")`,
        "The module-owned first page did not render");
    await waitFor(page, `${next}?.disabled === false`, "Missing or disabled DataSet Next button");
    await page.evaluate(`${next}.click()`);
    await waitFor(page, `${keys} === "I,R" && ${pager}?.hasMore === false`, "The module-owned second page did not render");
}

async function verifyDomainPicker(page, base) {
    // Load the authored Forms example and let the real Page, Query and Component loaders resolve its picker.
    await page.send("Page.navigate", {url: base + "/cookbook/components/forms"});
    await waitForPage(page, "The x-datafield Component provides a common interface");
    const formField = label => `((label) => {
        const roots = [document];
        for (const root of roots) {
            const field = root.querySelector('x-datafield[label="' + label + '"]');
            if (field) return field;
            for (const child of root.querySelectorAll("*")) if (child.shadowRoot) roots.push(child.shadowRoot);
        }
    })(${JSON.stringify(label)})`;
    const formIcon = formField("Search icons");
    const readonly = formField("Readonly icon");
    const sharedPicker = formField("Shared status picker");
    const sharedSelect = `(${formField("Shared status select")})?.shadowRoot?.querySelector("select")`;
    await waitFor(page, `(${sharedPicker})?.shadowRoot?.querySelector("[role=combobox]")?.value === "Inactive" &&
        ${sharedSelect}?.value === "I" && ${sharedSelect}?.options[2]?.textContent === "Inactive"`,
        "The shared materialized DataSet did not map named columns in both fields");
    await page.evaluate(`(() => {
        const select = ${sharedSelect};
        select.value = "A";
        select.dispatchEvent(new Event("change", {bubbles:true}));
    })()`);
    await waitFor(page, `(${sharedPicker})?.value === "A" &&
        (${sharedPicker})?.shadowRoot?.querySelector("[role=combobox]")?.value === "Active"`,
        "The shared DataSet selection did not update x-model");
    await waitFor(page, `(${formIcon})?.shadowRoot?.querySelector('[role=combobox]')?.value === "x-add"`, "The icon picker did not initialize");
    await page.evaluate(`globalThis.pickerSpec = {
        field: ${formIcon}, readonly: ${readonly}, changes: [],
        input() { return this.field.shadowRoot.querySelector("[role=combobox]"); },
        popup() { return this.field.shadowRoot.querySelector("x-dropdown")?.shadowRoot?.querySelector(".body"); },
        isOpen() { return this.popup()?.checkVisibility() === true; },
        options() { return [...this.field.shadowRoot.querySelectorAll('[role=option]')]; },
        key(key) { const event = new KeyboardEvent("keydown", {key, bubbles:true, composed:true, cancelable:true});
            this.input().dispatchEvent(event); return event.defaultPrevented; },
        type(text) { this.input().value = text; this.input().dispatchEvent(new InputEvent("input", {bubbles:true, composed:true})); }
    };
    pickerSpec.field.addEventListener("change", event => pickerSpec.changes.push(event.detail.newValue));
    pickerSpec.field.focus(); true`);
    assert.equal(await page.evaluate("pickerSpec.isOpen()"), false, "Focusing the editable trigger opened the dropdown");
    const showOptions = `pickerSpec.field.shadowRoot.querySelector('[aria-label="Show options"]').click(); true`;
    await page.evaluate(showOptions);
    await waitFor(page, "pickerSpec.isOpen()", "The options button did not open the picker");
    await page.evaluate(showOptions);
    await waitFor(page, "!pickerSpec.isOpen()", "The options button did not close the picker");
    await page.evaluate(`pickerSpec.type("folder"); true`);
    await waitFor(page, `pickerSpec.isOpen() && pickerSpec.options().some(option => option.label === "x-folder")
        && pickerSpec.input().ariaActiveDescendantElement`,
        "The icon Query results or accessibility references did not render");
    assert.deepEqual(await page.evaluate(`[
        pickerSpec.field.value, pickerSpec.changes.length, pickerSpec.isOpen(),
        pickerSpec.input().ariaControlsElements[0].getAttribute("role"),
        pickerSpec.input().ariaActiveDescendantElement.getAttribute("role"),
        pickerSpec.field.shadowRoot.activeElement === pickerSpec.input()
    ]`), ["x-add", 0, true, "listbox", "option", true]);
    assert.equal(await page.evaluate(`pickerSpec.key("ArrowDown") && pickerSpec.key("Enter")`), true);
    await waitFor(page, `pickerSpec.field.value.includes("folder") && pickerSpec.readonly.value === pickerSpec.field.value &&
        pickerSpec.input().getAttribute("aria-expanded") === "false"`, "Keyboard selection did not update x-model");
    assert.equal(await page.evaluate("pickerSpec.changes.length"), 1);
    await page.evaluate(`pickerSpec.type("no result for this"); true`);
    await waitFor(page, `pickerSpec.field.shadowRoot.querySelector('x-empty[label="No matching options"]')`, "The picker did not show an empty state");
    assert.equal(await page.evaluate(`pickerSpec.field.shadowRoot.querySelector(".picker > x-icon").icon === pickerSpec.field.value`), true);
    assert.equal(await page.evaluate(`pickerSpec.key("Escape")`), true);
    await waitFor(page, `pickerSpec.input().value === pickerSpec.field.value && !pickerSpec.isOpen()`,
        "Escape did not restore the committed label");
    assert.equal(await page.evaluate(`pickerSpec.changes.length`), 1);
    await page.evaluate(`pickerSpec.field.value = "missing-icon"; true`);
    await waitFor(page, `pickerSpec.input().value === "missing-icon" && pickerSpec.readonly.value === "missing-icon"`,
        "An unresolved assigned value was not preserved as text");
    assert.equal(await page.evaluate(`pickerSpec.readonly.shadowRoot.querySelector("[role=combobox]").readOnly`), true);
    await page.evaluate(`pickerSpec.field.shadowRoot.querySelector('[aria-label="Clear selection"]').click(); true`);
    await waitFor(page, `pickerSpec.field.value === null && pickerSpec.readonly.value === null`, "Clearing did not update x-model");

    // Exercise a native modal and a clipped container using a materialized DataSet.
    await page.evaluate(`(() => {
        const dialog = document.createElement("dialog");
        dialog.style.cssText = "position:fixed; inset:auto 12px 12px auto; margin:0; width:260px; overflow:hidden";
        const wrapper = document.createElement("div");
        wrapper.style.cssText = "height:72px; overflow:hidden";
        const field = document.createElement("x-datafield");
        field.type = "picker"; field.required = true; field.label = "Modal choice"; field.autofocus = true;
        field.domain = {tables:[{name:"choices", rows:[
            {label:"CafÃ©",value:0}, {label:"Disabled",value:1,disabled:true}, {label:"Off",value:false}
        ]}]};
        field.value = 0;
        const next = document.createElement("button"); next.textContent = "Next";
        wrapper.append(field, next); dialog.append(wrapper); document.body.append(dialog); dialog.showModal();
        pickerSpec.field = field; pickerSpec.dialog = dialog; pickerSpec.next = next;
    })()`);
    try {
        await waitFor(page, `pickerSpec.input()?.value === "CafÃ©" && pickerSpec.field.shadowRoot.activeElement === pickerSpec.input()`,
            "The modal picker did not autofocus with its typed initial value");
    } catch (error) {
        const detail = await page.evaluate(`({value:pickerSpec.field.value, input:pickerSpec.input()?.value,
            autofocus:pickerSpec.field.autofocus, active:document.activeElement?.outerHTML.slice(0,200),
            shadowActive:pickerSpec.field.shadowRoot?.activeElement?.outerHTML.slice(0,200)})`);
        throw new Error("The modal picker did not autofocus with its typed initial value " + JSON.stringify(detail), {cause:error});
    }
    assert.equal(await page.evaluate("pickerSpec.field.validate().length"), 0);
    await page.evaluate(`pickerSpec.key("ArrowDown"); true`);
    await waitFor(page, `pickerSpec.options().length === 3 && pickerSpec.isOpen()`, "The modal dropdown did not open");
    const optionGeometry = `(() => {
        const option = pickerSpec.options()[2], rect = option.getBoundingClientRect();
        const hit = pickerSpec.field.shadowRoot.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
        return {rect:rect.toJSON(), panel:pickerSpec.popup().getBoundingClientRect().toJSON(),
            field:pickerSpec.field.getBoundingClientRect().toJSON(), width:innerWidth, height:innerHeight,
            hit:hit?.closest("[role=option]") === option || hit === option};
    })()`;
    const checkGeometry = async scenario => {
        const {rect, width, height, hit, ...details} = await page.evaluate(optionGeometry);
        assert.ok(rect.top >= 0 && rect.bottom <= height && rect.left >= 0 && rect.right <= width && hit,
            `The dropdown option is clipped in ${scenario} ${JSON.stringify({rect, width, height, hit, ...details})}`);
    };
    await checkGeometry("a native dialog");
    assert.equal(await page.evaluate(`pickerSpec.key("ArrowDown") && pickerSpec.key("Enter")`), true);
    await waitFor(page, `pickerSpec.field.value === false && pickerSpec.input().value === "Off"`, "The disabled option was not skipped");

    // Verify that both a mouse and a touch can select a visible option in the dialog.
    const optionCenter = index => page.evaluate(`(() => {
        const rect = pickerSpec.options()[${index}].getBoundingClientRect();
        return {x:Math.round(rect.x + rect.width / 2), y:Math.round(rect.y + rect.height / 2)};
    })()`);
    await page.evaluate(`pickerSpec.key("ArrowDown"); true`);
    await waitFor(page, `pickerSpec.options().length === 3 && pickerSpec.isOpen()`, "The modal dropdown did not reopen");
    const mouse = await optionCenter(0);
    for (const type of ["mousePressed", "mouseReleased"]) {
        await page.send("Input.dispatchMouseEvent", {type, ...mouse, button:"left", clickCount:1});
    }
    await waitFor(page, `pickerSpec.field.value === 0 && pickerSpec.input().value === "CafÃ©"`, "Mouse selection did not reach the modal popup");
    await page.evaluate(`pickerSpec.key("ArrowDown"); true`);
    await waitFor(page, `pickerSpec.options().length === 3 && pickerSpec.isOpen()`, "The modal dropdown did not reopen for touch");
    await page.send("Input.dispatchTouchEvent", {type:"touchStart", touchPoints:[await optionCenter(2)]});
    await page.send("Input.dispatchTouchEvent", {type:"touchEnd", touchPoints:[]});
    await waitFor(page, `pickerSpec.field.value === false && pickerSpec.input().value === "Off"`, "Touch selection did not reach the modal popup");

    // Ignore composition keystrokes and search only the completed text.
    assert.equal(await page.evaluate(`(() => {
        const input = pickerSpec.input();
        input.dispatchEvent(new CompositionEvent("compositionstart", {bubbles:true}));
        input.value = "cafe";
        input.dispatchEvent(new InputEvent("input", {bubbles:true, isComposing:true}));
        if (pickerSpec.key("Enter") || pickerSpec.field.value !== false) return false;
        input.dispatchEvent(new CompositionEvent("compositionend", {bubbles:true, data:"cafe"}));
        return true;
    })()`), true);
    await waitFor(page, `pickerSpec.options().length === 1 && pickerSpec.options()[0].label === "CafÃ©"`, "Composition did not search the completed text");
    await page.evaluate(`pickerSpec.key("Escape"); true`);
    await waitFor(page, `!pickerSpec.isOpen()`, "Escape did not close the modal picker");

    await page.evaluate(`pickerSpec.key("ArrowDown"); true`);
    await waitFor(page, `pickerSpec.isOpen()`, "The modal dropdown did not reopen");
    await page.send("Input.dispatchKeyEvent", {type:"keyDown", key:"Tab", code:"Tab", windowsVirtualKeyCode:9});
    await page.send("Input.dispatchKeyEvent", {type:"keyUp", key:"Tab", code:"Tab", windowsVirtualKeyCode:9});
    await waitFor(page, `document.activeElement === pickerSpec.next && !pickerSpec.isOpen()`, "Tab did not exit the popup");

    // Keep options reachable when a narrow dialog contains the dropdown's fixed positioning.
    await page.send("Emulation.setDeviceMetricsOverride", {width: 320, height: 480, deviceScaleFactor: 1, mobile: false});
    for (const style of ["overflow:auto", "overflow:hidden; transform:translateZ(0)", "contain:paint"]) {
        await page.evaluate(`pickerSpec.field.parentElement.style.cssText = "height:72px;" + ${JSON.stringify(style)};
            pickerSpec.field.focus(); pickerSpec.key("ArrowDown"); true`);
        await waitFor(page, `pickerSpec.options().length === 3 && pickerSpec.isOpen()`, "The narrow modal dropdown did not open");
        await checkGeometry(style);
        if (style === "overflow:auto") {
            await page.evaluate(`pickerSpec.field.parentElement.scrollTop = 5; true`);
            await waitFor(page, `Math.abs(pickerSpec.popup().getBoundingClientRect().left -
                pickerSpec.field.getBoundingClientRect().left) < 1`, "The popup lost alignment as its container scrolled");
            await checkGeometry("a scrolled container");
        }
        await page.evaluate(`pickerSpec.key("Escape"); true`);
        await waitFor(page, `!pickerSpec.isOpen()`, "The narrow modal dropdown did not close");
    }
    await page.send("Emulation.clearDeviceMetricsOverride");

    // Optional falsy values clear normally, then collapse and validate in the horizontal layout.
    for (const value of [false, 0]) {
        await page.evaluate(`pickerSpec.field.required = false; pickerSpec.field.value = ${value}; true`);
        await waitFor(page, `pickerSpec.field.shadowRoot.querySelector("[data-clear]")?.checkVisibility()`, "The typed value could not be cleared");
        await page.evaluate(`pickerSpec.field.shadowRoot.querySelector("[data-clear]").click(); true`);
        await waitFor(page, `pickerSpec.field.value === null && pickerSpec.input().value === ""`, "Clearing did not reset the typed value");
    }
    await page.evaluate(`pickerSpec.field.required = true; pickerSpec.field.collapsible = true;
        pickerSpec.field.classList.add("menuitem"); pickerSpec.field.focus(); pickerSpec.key("ArrowDown"); true`);
    await waitFor(page, `pickerSpec.isOpen() && !!pickerSpec.field.shadowRoot.querySelector(".error-inline")`, "The required picker did not show its error");
    assert.equal(await page.evaluate(`(() => {
        const root = pickerSpec.field.shadowRoot;
        const input = root.querySelector(".picker");
        const error = root.querySelector(".error-inline");
        return getComputedStyle(input).borderTopColor === getComputedStyle(error).color &&
            input.getBoundingClientRect().left >= root.querySelector(".label-container").getBoundingClientRect().right - 1;
    })()`), true, "The picker did not use the error border or horizontal menuitem layout");
    await page.evaluate(`pickerSpec.field.collapsed = true; pickerSpec.field.focus(); true`);
    await waitFor(page, `!pickerSpec.input().checkVisibility() && !pickerSpec.isOpen()`, "Collapsing the field left an interactive picker visible");
    assert.equal(await page.evaluate(`!pickerSpec.key("ArrowDown") && pickerSpec.field.shadowRoot.activeElement !== pickerSpec.input()`), true);
    assert.equal(await page.evaluate(`(() => {
        pickerSpec.field.collapsed = false;
        pickerSpec.field.disabled = true;
        return !pickerSpec.key("ArrowDown");
    })()`), true);
    await page.evaluate("pickerSpec.dialog.close(); pickerSpec.dialog.remove(); true");
}

async function effectiveConfig(page) {
    const init = page.events.findLast(({method, params}) =>
        method === "Runtime.consoleAPICalled" && params.args[0]?.value === "bootstrap: xshell: init");
    assert.ok(init, "Bootstrap did not reach framework initialization");
    const result = await page.send("Runtime.callFunctionOn", {
        objectId: init.params.args[1].objectId,
        functionDeclaration: "function () { return this; }", returnByValue: true
    });
    assert.equal(result.exceptionDetails, undefined);
    const config = result.result.value;
    for (const record of [config.app, ...config.app.repositories, config.xshell, ...Object.values(config.modules)]) {
        assert.equal(Object.hasOwn(record, "type"), false);
    }
    assert.equal(Object.hasOwn(config.xshell, "serviceWorker"), false);
    assert.deepEqual(Object.keys(config.xshell.assets).sort(), ["basePath", "path"]);
    for (const definition of Object.values(config.modules)) assert.deepEqual(Object.keys(definition.assets), ["path"]);
    return config;
}

async function activeModuleAssets(page, config) {
    // Inspect the pinned physical metadata through the live Modules service.
    const url = new URL(config.xshell.assets.path.substring(1) + "/xshell.js", config.app.baseUrl).href;
    const prototype = await page.send("Runtime.evaluate", { expression: `import(${JSON.stringify(url)}).then(module => module.default.prototype)`, awaitPromise: true });
    const { objects } = await page.send("Runtime.queryObjects", { prototypeObjectId: prototype.result.objectId });
    const result = await page.send("Runtime.callFunctionOn", { objectId: objects.objectId, returnByValue: true, functionDeclaration: `function () {
        const services = this.find(instance => instance._servicesInitialized)._services;
        const modules = services.resolve("modules");
        return Object.fromEntries(["xshell", ...Object.keys(services.resolve("config").modules)].map(id => [id, modules.getActiveModuleAssets(id)]));
    }` });
    assert.equal(result.exceptionDetails, undefined, result.exceptionDetails?.exception?.description);
    return result.result.value;
}

async function verifyVault(page, xshellUrl, exercisePreferences = false) {
    // Resolve the registered Service from the live XShell instance created by bootstrap.
    const realm = (exercisePreferences ? localhostOrigin(repoServer) : xshellUrl.split("/_assets/")[0]) + "/authenticated-fetch/";
    const password = "production integration Vault passphrase";
    const prototype = await page.send("Runtime.evaluate", {expression:`import(${JSON.stringify(xshellUrl)}).then(module => module.default.prototype)`,
        awaitPromise:true});
    const {objects} = await page.send("Runtime.queryObjects", {prototypeObjectId:prototype.result.objectId});
    const result = await page.send("Runtime.callFunctionOn", {objectId:objects.objectId, awaitPromise:true, returnByValue:true,
        functionDeclaration: `async function () {
            const services = this.find(instance => instance._servicesInitialized)._services;
            const vault = services.resolve("vault");
            const manage = (id, operation) => (${manageManualFixture})(services, id, operation);
            const before = await vault.ready();
            const defaultDuration = vault.sessionMinutes;
            const password = ${JSON.stringify(password)};
            if (${exercisePreferences}) {
                // Open Preferences before creating the Vault to check its uninitialized rendering.
                await services.resolve("navigation").navigate({href:"page:x:/pages/preferences/vault.js", open:"top"});
                const matches = ${domMatches};
                for (let attempt = 0; attempt < 160 && !matches('x-button[label="Create vault"]'); attempt++) {
                    await new Promise(resolve => setTimeout(resolve, 100));
                }
                if (!matches('x-button[label="Create vault"]') || matches('x-datafield[label="Session duration"]')) {
                    throw new Error("Vault Preferences did not render the uninitialized state without session settings.");
                }
            }
            await vault.initialize({password});
            const identity = await services.resolve("identities").create({name:"package-test", subject:"package-test", label:"Package Identity"});
            await manage(identity.id, owner => owner.secrets.set("package-test", {loaded:true}));
            const value = await identity.secrets.get("package-test", {interactive:false});
            await manage(identity.id, owner => owner.connections.create("package-connection", {authType:"httpBasic", realm:"https://example.invalid/package",
                authInfo:{username:"package-test", password:"synthetic"}}));
            const connection = await identity.connections.getInfo("package-connection");
            // Exercise the configured facade and explicit Service through the same Vault singleton.
            const realm = ${JSON.stringify(realm)};
            await manage(identity.id, owner => owner.connections.create("authenticated-fetch-test", {authType:"httpBasic", realm,
                authInfo:{username:"package-test", password:"synthetic"}}));
            const service = services.resolve("authenticatedFetch");
            const authenticatedFetch = services.resolve("authenticatedFetch", {type:"service", id:"browser-fixture"});
            const response = await authenticatedFetch(new Request(realm + "items"),
                {connection:"package-test:authenticated-fetch-test", interactive:false});
            const explicit = await service.fetch(new URL(realm + "items"));
            const communication = [response instanceof Response, response.status, await response.json(), explicit.status, await explicit.json()];
            const usage = await identity.connections.getInfo("authenticated-fetch-test");
            if (!usage.lastUsedAt || usage.revision !== 1 || usage.modifiedAt !== usage.createdAt) {
                throw new Error("AuthenticatedFetch did not record usage independently of the Connection revision.");
            }
            await manage(identity.id, owner => owner.connections.remove("authenticated-fetch-test"));
            // Check the localhost policy through the actual framework asset mapping.
            const localOptions = {authType:"httpBearer", realm:"http://localhost:5000/service1/", authInfo:{token:"fixture-bearer"}};
            let localRealm;
            try {
                localRealm = (await manage(identity.id, owner => owner.connections.create("local-test", localOptions))).realm;
                await manage(identity.id, owner => owner.connections.remove("local-test"));
            } catch (error) {
                localRealm = error.message;
            }
            const deadline = vault.sessionExpiresAt;
            await vault.setSessionMinutes(240);
            const unchangedDeadline = deadline === vault.sessionExpiresAt;
            await vault.lock();
            const providers = await vault.connections.listProviders();
            if (${exercisePreferences}) {
                globalThis.vaultTest = {
                    vault, identity,
                    unlock: () => vault.unlock({password}),
                    open: () => services.resolve("navigation").navigate({href:"page:x:/pages/preferences/vault.js", open:"top"}),
                    openConnection: (id = connection.id) => services.resolve("navigation").navigate({
                        href:"page:x:/pages/preferences/vault-connection.js", params:{"identity-id":identity.id, ...(id && {"connection-id":id})}, open:"stack"
                    })
                };
            } else {
                globalThis.readProtectedSecret = () => identity.secrets.get("package-test");
            }
            return [before, value, vault.status, defaultDuration, vault.sessionMinutes, unchangedDeadline, localRealm, communication,
                connection.realm, Object.hasOwn(connection, "data"), providers.map(p => p.id), providers[0].optionsSchema.properties.password.writeOnly];
        }`});
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    assert.deepEqual(result.result.value, ["uninitialized", {loaded:true}, "locked", 60, 240, true,
        exercisePreferences ? "http://localhost:5000/service1/" : "This Connection provider requires an HTTPS realm.",
        [true, 200, {items:["authenticated"]}, 200, {items:["authenticated"]}],
        "https://example.invalid/package/", false, ["httpBasic", "httpBearer", "httpApiKey", "httpAuthorization", "httpSignature", "httpDigest"], true]);

    if (!exercisePreferences) {
        // A locked Vault prompts through the registered service and resumes the protected read after Page close.
        const unlock = "preferences/vault-unlock.js";
        const {match, set, click} = identityPreferencesControls(page);
        await page.evaluate("globalThis.protectedRead = readProtectedSecret(); true");
        await set("Master password", password, unlock);
        await click("Unlock", unlock);
        assert.deepEqual(await page.evaluate("protectedRead"), {loaded:true});
        assert.equal(await page.evaluate(`Boolean(${match("x-form", unlock)})`), false);
    }
}

function vaultControl(selector, label, host = false, anchorLabel) {
    // Find a Vault control through the Page and Component shadow roots.
    const roots = anchorLabel ? [vaultControl("x-datafield", anchorLabel, true)?.closest("x-form")].filter(Boolean) : [document];
    for (const root of roots) {
        const match = [...root.querySelectorAll(selector)].find(element => element.getAttribute("label") === label);
        if (match) return host ? match : match.shadowRoot?.querySelector("select, button, input");
        for (const element of root.querySelectorAll("*")) if (element.shadowRoot) roots.push(element.shadowRoot);
    }
}

function phase6Element(selector, scope = "") {
    // All assertions and actions run against rendered XShell controls, not Page controller mocks.
    const roots = [document];
    const pageFor = element => {
        for (let node = element; node; node = node.getRootNode()?.host) {
            const owner = node.closest("x-page");
            if (owner) return owner;
        }
    };
    for (const root of roots) {
        const match = [...root.querySelectorAll(selector)].find(element => !scope || pageFor(element)?.getAttribute("src")?.includes(scope));
        if (match) return match;
        for (const element of root.querySelectorAll("*")) if (element.shadowRoot) roots.push(element.shadowRoot);
    }
}

async function manageManualFixture(services, id, operation) {
    // Apply each fixture edit through the actual packed Manual provider.
    const identities = services.resolve("identities");
    const edit = (collection, method) => async (...args) => {
        const result = await identities.manage(id, {edit:{collection, method, args}}, {provider:"manual"});
        if (!result.ok) throw result.error;
        return result.value;
    };
    return operation({
        update:edit(undefined, "update"),
        secrets:{set:edit("secrets", "set")},
        connections:Object.fromEntries(["create", "update", "remove"].map(method => [method, edit("connections", method)]))
    });
}

async function verifyDialog(page, config) {
    // Resolve the real singleton and open a standard Page through the application's navigation.
    const url = new URL(config.xshell.assets.path.slice(1) + "/xshell.js", config.app.baseUrl).href;
    const prototype = await page.send("Runtime.evaluate", {
        expression: `import(${JSON.stringify(url)}).then(module => module.default.prototype)`, awaitPromise: true
    });
    const {objects} = await page.send("Runtime.queryObjects", {prototypeObjectId: prototype.result.objectId});
    const opened = await page.send("Runtime.callFunctionOn", {
        objectId: objects.objectId, returnByValue: true, functionDeclaration: `function () {
            const services = this.find(instance => instance._servicesInitialized)._services;
            const dialog = services.resolve("dialog");
            globalThis.dialogResult = dialog.confirm({message: "Confirm the Dialog service result", variant: "yesno"});
            return {
                singleton: services.resolve("dialog") === dialog,
                services: services.registry.filter(item => item.id === "dialog").map(item => item.moduleId),
                contract: services.resolve("contracts").getContractItemById("dialog").moduleId
            };
        }`
    });
    assert.equal(opened.exceptionDetails, undefined, opened.exceptionDetails?.exception?.description);
    assert.deepEqual(opened.result.value, {singleton: true, services: ["x"], contract: "x"});
    const button = `(${phase6Element})('x-button[command="no"]', "/pages/dialog-confirm.js")?.shadowRoot?.querySelector("button")`;
    const dialog = `(${phase6Element})("dialog[open]", "/pages/dialog-confirm.js")`;
    await waitFor(page, `Boolean(${button} && ${dialog})`, "The standard confirmation did not open");
    const result = await page.evaluate(`(async () => {
        const host = document.querySelector('x-page[layout="dialog"]');
        (${button}).click();
        return {value: await dialogResult, removed: !host.isConnected};
    })()`);
    assert.deepEqual(result, {value: "no", removed: true});
}

async function verifyTimer(page, config) {
    // Resolve the Timer through the live registry and run it using the browser's scheduler.
    const xAssets = config.modules.x.assets.path;
    assert.deepEqual(config.xshell.services.timer, {
        contract: "timer", implementation: xAssets + "/services/timer.js", lifetime: "transient"
    });
    const url = new URL(config.xshell.assets.path.slice(1) + "/xshell.js", config.app.baseUrl).href;
    const prototype = await page.send("Runtime.evaluate", {
        expression: `import(${JSON.stringify(url)}).then(module => module.default.prototype)`, awaitPromise: true
    });
    const {objects} = await page.send("Runtime.queryObjects", {prototypeObjectId: prototype.result.objectId});
    const resolved = await page.send("Runtime.callFunctionOn", {
        objectId: objects.objectId, returnByValue: true, awaitPromise: true, functionDeclaration: `async function () {
            const services = this.find(instance => instance._servicesInitialized)._services;
            const scope = services.beginScope();
            try {
                const timer = scope.resolve("timer");
                const distinct = scope.resolve("timer") !== timer;
                let id;
                await new Promise(resolve => { id = timer.setTimeout(resolve, 0); });
                return {
                    distinct, idType: typeof id,
                    registrations: services.registry.filter(item => item.id === "timer").map(({moduleId, lifetime, url}) => ({moduleId, lifetime, url})),
                    contract: services.resolve("contracts").getContractItemById("timer").moduleId
                };
            } finally {
                await scope.dispose();
            }
        }`
    });
    assert.equal(resolved.exceptionDetails, undefined, resolved.exceptionDetails?.exception?.description);
    assert.deepEqual(resolved.result.value, {
        distinct: true, idType: "number", contract: "x", registrations: [{
            moduleId: "x", lifetime: "transient", url: new URL(xAssets.slice(1) + "/services/timer.js", config.app.baseUrl).href
        }]
    });
}

async function installPhase6Services(page, xshellUrl) {
    // Obtain the existing production bootstrap's composition; don't construct substitute Services.
    const prototype = await page.send("Runtime.evaluate", {expression:`import(${JSON.stringify(xshellUrl)}).then(module => module.default.prototype)`,
        awaitPromise:true});
    const {objects} = await page.send("Runtime.queryObjects", {prototypeObjectId:prototype.result.objectId});
    const result = await page.send("Runtime.callFunctionOn", {objectId:objects.objectId, returnByValue:true,
        functionDeclaration: `function () {
            const services = this.find(instance => instance._servicesInitialized)._services;
            globalThis.phase6 = {
                identities:services.resolve("identities"), vault:services.resolve("vault"),
                manage:(id, operation) => (${manageManualFixture})(services, id, operation),
                get modules() { return services.resolve("modules"); }
            };
            return true;
        }`});
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    assert.equal(result.result.value, true);
}

function identityPreferencesControls(page) {
    const match = (selector, scope) => `(${phase6Element})(${JSON.stringify(selector)},${JSON.stringify(scope ?? "")})`;
    const field = (label, scope) => match(`x-datafield[label="${label}"]`, scope);
    const button = (label, scope) => match(`x-button[label="${label}"]`, scope);
    const timeout = async (expr, message) => {
        try { return await waitFor(page, expr, message); }
        catch (error) {
            const diagnostics = await page.evaluate(`(() => {
                const roots = [document], found = [];
                for (const root of roots) {
                    for (const node of root.querySelectorAll("x-page,x-notice,x-datafield,x-error")) {
                        found.push([node.tagName, node.getAttribute("src"), node.getAttribute("label"), node.getAttribute("message"), node.layout, node.tagName === "X-ERROR" && [node.message, node.details, node.stack, node.errors]]);
                    }
                    for (const element of root.querySelectorAll("*")) if (element.shadowRoot) roots.push(element.shadowRoot);
                }
                return found;
            })()`);
            throw new Error(error.message + "\nRendered controls: " + JSON.stringify(diagnostics) + "\nRuntime errors: " +
                JSON.stringify((page.events ?? []).filter(({method}) => method === "Runtime.exceptionThrown").map(({params}) => params.exceptionDetails.exception?.description)));
        }
    };
    const clickHost = async (label, host) => {
        const native = `${host}?.shadowRoot?.querySelector("button")`;
        await timeout(`${native}?.disabled === false`, "Missing or disabled " + label);
        await page.evaluate(`(${native}.click(), true)`);
    };
    const click = (label, scope, selector) => clickHost(label, selector ? match(selector, scope) : button(label, scope));
    const set = async (label, value, scope, selector) => {
        const target = selector ? match(selector, scope) : field(label, scope);
        await timeout(`${target}?.shadowRoot?.querySelector("input,textarea,select")`, "Missing field " + label);
        await page.evaluate(`(() => {
            const input = ${target}.shadowRoot.querySelector("input,textarea,select");
            input.value = ${JSON.stringify(value)};
            input.dispatchEvent(new Event("input", {bubbles:true}));
            input.dispatchEvent(new Event("change", {bubbles:true}));
        })()`);
        await page.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
    };
    const fillIdentityClaims = async scope => {
        // Exercise the list's own controls and keep two ordered claims with the same type.
        const list = field("Claims", scope);
        const row = index => `x-datafield[label="Claims"] > x-datafields:nth-of-type(${index})`;
        const add = () => clickHost("Add claim", `${list}?.shadowRoot?.querySelector(".list-buttons x-button")`);
        await add();
        await set("Claim type", "department", scope, row(1) + ' x-datafield[label="Type"]');
        await set("Claim value", "Engineering", scope, row(1) + ' x-datafield[label="Value"]');
        await add();
        await set("Claim type", "department", scope, row(2) + ' x-datafield[label="Type"]');
        await add();
        const rowButton = (index, selector) => `${match(row(index), scope)}?.shadowRoot?.querySelector(${JSON.stringify(selector)})`;
        await clickHost("Remove claim", rowButton(3, 'x-button[icon="x-close"]'));
        await timeout(`!${match(row(3), scope)}`, "The third claim was not removed");
        await clickHost("Move claim up", rowButton(2, 'x-button[data-direction="up"]'));
        await timeout(`${match(row(2) + ' x-datafield[label="Value"]', scope)}?.value === "Engineering"`, "Claims did not move into the expected order");
    };
    const expand = async (label, scope) => {
        const target = match(`x-details[label="${label}"]`, scope);
        await timeout(`${target}`, "Missing disclosure " + label);
        await page.evaluate(`(${target}.expand(), true)`);
    };
    const close = async name => {
        const host = match(`x-page[src*="/preferences/${name}.js"]`);
        await page.evaluate(`(${host}.close(), true)`);
        await timeout(`!${host}`, "The " + name + " stack entry did not close");
    };
    const menu = label => `${match(`x-menuitem[label="${label}"]`)}?.shadowRoot?.querySelector("x-anchor")?.shadowRoot?.querySelector("a")`;
    const openMenu = async label => {
        await timeout(menu(label), "Missing Preferences menu item " + label);
        await page.evaluate(`(${menu(label)}.click(), true)`);
    };
    const pickManual = async () => {
        const scope = "pages/dialog-picker.js";
        const radio = `(${field("Provider", scope)} ?? ${field("Add Identity", scope)} ?? ${field("Account Provider", scope)})?.shadowRoot?.querySelector('input[type="radio"]')`;
        await timeout(`${radio}?.parentElement.textContent.includes("Manual") && ${radio}.parentElement.querySelector('x-icon[icon="x-profile"]')`,
            "The provider picker did not display Manual");
        await page.evaluate(`${radio}.click()`);
        await click("Ok", scope);
    };
    return {match, field, button, timeout, click, set, fillIdentityClaims, expand, close, menu, openMenu, pickManual};
}

async function verifyPackedFilesystemAuthentication() {
    // Use a mounted production site so framework imports and worker requests go through the packaged bootstrap.
    site = {name:"prefix", prefix:"/apps/demo"};
    const base = localhostOrigin(appServer);
    await withChromiumPage(join(workspace, "filesystem-authentication"), async page => {
        await page.send("Page.navigate", {url:base + site.prefix + "/"});
        await waitForPage(page, home);
        const config = await effectiveConfig(page);
        await bindAccountsFixture(page, base + config.app.basePath + config.xshell.assets.path + "/xshell.js");
        const password = "synthetic filesystem Vault password";
        const remotePath = site.prefix + "/filesystem-fixture";
        const setup = await page.evaluate(`(async () => {
            const {services, accounts} = accountsFixture;
            const filesystems = services.resolve("filesystems"), vault = accounts.vault;
            const scratch = await filesystems.getDefinition("scratch");
            const configuredRoot = await (await filesystems.open("named:scratch")).getEntry("/");
            await vault.initialize({password:${JSON.stringify(password)}});
            const owner = await accounts.create({name:"work"});
            const root = location.origin + ${JSON.stringify(remotePath)};
            const create = (name, realm, username) => accounts.manage(owner.id, {edit:{collection:"connections", method:"create",
                args:[name, {realm, authType:"httpBasic", authInfo:{username, password:"synthetic"}}]}});
            await create("files", root + "/", "work");
            await create("narrow", root + "/docs/", "wrong");
            await create("outside", root + "/elsewhere/", "work");
            await vault.lock();
            const options = {host:location.host, path:${JSON.stringify(remotePath + "/docs")}};
            for (const [name, connection] of [["documents","work:files"], ["automatic","work"], ["ordinary",null], ["missing","work:missing"],
                ["mismatch","work:outside"], ["future","work:future-files"], ["company","company:files"]]) {
                await filesystems.saveDefinition({name, provider:"https", connection, options});
            }
            const documents = accountsFixture.documents = await filesystems.openNamed("documents");
            return [scratch.source, scratch.connection, configuredRoot.type, vault.status, documents.url];
        })()`);
        assert.deepEqual(setup, ["configured", null, "directory", "locked", base + remotePath + "/docs"]);

        const {match, field, timeout, click, set} = identityPreferencesControls(page);
        const manager = "preferences/filesystems.js", detail = "preferences/filesystems-detail.js";
        const unlock = "preferences/accounts-vault-unlock.js", editor = "preferences/accounts-vault-connection.js", account = "preferences/accounts-detail.js";
        await page.evaluate(`accountsFixture.services.resolve("navigation").navigate({href:"page:x-filesystem:/pages/preferences/filesystems.js", open:"stack"}).then(() => true)`);
        await click("Inspect scratch", manager, 'x-button[tooltip="Inspect configured filesystem"][data-name="scratch"]');
        await timeout(field("Name", detail) + '?.hasAttribute("disabled")', "Configured registration was editable");
        await click("Close", detail);
        await click("Edit documents", manager, 'x-button[tooltip="Edit"][data-name="documents"]');
        const connection = field("Connection", detail);
        await timeout(connection + '?.value === "work:files"', "The locked editor did not preserve the qualified reference");
        const control = connection + '?.shadowRoot?.querySelector("select")';
        await timeout(`[...(${control}?.options ?? [])].some(option => option.value === "work") &&
            [...(${control}?.options ?? [])].some(option => option.textContent.includes("metadata unavailable"))`,
        "The editor did not show Account-only and unavailable Connection choices");
        assert.equal(await page.evaluate("accountsFixture.accounts.vault.status"), "locked");

        // The root lookup must open the real unlock dialog and continue with the selected Connection.
        const optionsEditor = match('x-schema[ref="optionsEditor"]', detail);
        await timeout(`${optionsEditor}?.validate?.()?.length === 0`, "The Filesystem provider options did not finish loading");
        await click("Test", detail);
        await set("Master password", password, unlock);
        await click("Unlock", unlock);
        await timeout(match('x-notice[label="Connection test"][type="success"]', detail), "Authenticated Filesystem Test did not reach its root");

        // Create a missing Connection through the existing editor and refresh the original Filesystem draft.
        await click("Cancel", detail);
        await click("Edit future", manager, 'x-button[tooltip="Edit"][data-name="future"]');
        await timeout(connection + '?.value === "work:future-files"', "The missing reference was not preserved");
        await click("Manage Connection", detail, 'x-button[tooltip="Manage Connection"]');
        await timeout(field("Name", editor) + '?.value === "future-files"', "The Vault Connection editor did not receive the referenced name");
        await timeout(field("Realm URL", editor) + "?.value === " + JSON.stringify(base + remotePath + "/docs/"), "The Vault Connection realm was not prefilled");
        await set("Realm URL", base + remotePath + "/docs/future/", editor);
        await set("Provider", "httpBasic", editor);
        await set("Username", "work", editor);
        await set("Password", "synthetic", editor);
        await click("Save", editor);
        await timeout('accountsFixture.accounts.getByName("work").then(owner => owner.connections.getInfo("future-files"))',
            "The provider did not save the requested Connection");
        await timeout(`[...(${control}?.options ?? [])].some(option => option.value === "work:future-files" &&
            option.textContent.includes("work:future-files") && !/missing|unavailable/u.test(option.textContent))`,
            "The original editor did not list the newly saved Connection");
        await timeout(connection + '?.value === "work:future-files"', "The Filesystem draft did not survive the provider workflow");

        // Reopen the new Connection by ID, then create the missing owner through the Account editor.
        await click("Manage Connection", detail, 'x-button[tooltip="Manage Connection"]');
        await timeout(field("Name", editor) + '?.value === "future-files" && ' + field("Name", editor) + '?.hasAttribute("readonly")',
            "The existing Connection did not open for editing");
        await click("Cancel", editor);
        await click("Cancel", detail);
        await click("Edit company", manager, 'x-button[tooltip="Edit"][data-name="company"]');
        await timeout(connection + '?.value === "company:files"', "The missing Account reference was not preserved");
        await click("Manage Connection", detail, 'x-button[tooltip="Manage Connection"]');
        await timeout(field("Name", account) + '?.value === "company"', "The Account editor did not receive the referenced name");
        await click("Save", account);
        await timeout(`[...(${control}?.options ?? [])].some(option => option.value === "company")`,
            "The original editor did not list the new Account");
        await timeout(connection + '?.value === "company:files"', "The Filesystem draft did not survive Account creation");

        const operations = await page.evaluate(`(async () => {
            const {services, documents, accounts} = accountsFixture;
            const filesystems = services.resolve("filesystems");
            const root = await documents.getEntry("/");
            const written = await documents.saveFile("/sample.txt", "authenticated file");
            const entries = (await Array.fromAsync(documents.getEntries("/"))).map(({path}) => path);
            const value = await new Response(await documents.loadReadStream("/sample.txt")).text();
            const direct = await documents.getReadUrl("/sample.txt").then(() => null, error => error.message);
            const reject = async name => (await filesystems.openNamed(name)).getEntry("/").then(() => null, error => error.code ?? error.message);
            const errors = await Promise.all(["automatic","ordinary","missing","mismatch"].map(reject));
            await filesystems.removeDefinition("documents");
            const work = await accounts.getByName("work");
            return [root.type, written.path, entries, value, direct, errors, !!await work.connections.getInfo("files")];
        })()`);
        assert.deepEqual(operations.slice(0, 4), ["directory", "/sample.txt", ["/sample.txt"], "authenticated file"]);
        assert.match(operations[4], /Direct read URLs are unsupported/);
        assert.match(operations[5][0], /HTTP 401/);
        assert.match(operations[5][1], /HTTP 401/);
        assert.deepEqual(operations[5].slice(2), ["connection-not-found", "connection-realm-mismatch"]);
        assert.equal(operations[6], true);
        assert.ok(page.events.some(({method, params}) => method === "Network.responseReceived" &&
            params.response.url.endsWith("/utils/connection.js") && params.response.fromServiceWorker));
    });
    console.log("Verified packed authenticated Filesystems");
}

async function verifyPackedIdentityPreferences(packages) {
    site = {name:"root", prefix:""};
    const base = localhostOrigin(appServer);
    await withChromiumPage(join(workspace, "phase6-preferences"), async page => {
        await page.send("Page.navigate", {url:base + "/"});
        await waitForPage(page, home);
        const config = await effectiveConfig(page);
        const framework = base + config.xshell.assets.path + "/xshell.js";
        await installPhase6Services(page, framework);
        const {match, field, button, timeout, click, set, fillIdentityClaims, expand, close, menu, openMenu, pickManual} = identityPreferencesControls(page);
        const list = "preferences/identities.js", detail = "preferences/identities-detail.js", vaultPage = "preferences/vault.js";
        const editor = kind => "preferences/vault-" + kind + ".js";
        const removalDialog = "preferences/identities-remove.js";
        const cascade = field("Remove all associated Vault resources", removalDialog) + '?.shadowRoot?.querySelector("input[type=checkbox]")';
        const password = "synthetic phase six master password";
        await page.evaluate(`phase6.vault.initialize({password:${JSON.stringify(password)}}).then(() => phase6.vault.lock())`);
        await openMenu("Default");
        await openMenu("Manage preferences");
        await openMenu("Identities");
        await click("Add Identity", list, 'x-listview-head x-button[tooltip="Add Identity"]');
        await pickManual();
        await timeout(`Boolean(${match('x-page[layout="stack"][src*="/preferences/identities-detail.js"]')})`, "Identity creation did not open a stacked Page");
        await timeout(field("Name", detail) + " || " + match("x-error", detail), "Identity detail did not open");
        if (await page.evaluate("Boolean(" + match("x-error", detail) + ")")) {
            throw new Error(await page.evaluate(match("x-error", detail) + ".shadowRoot.textContent"));
        }
        const nameInput = field("Name", detail) + '?.shadowRoot?.querySelector("input")';
        await timeout(nameInput + "?.required && !" + nameInput + "?.readOnly", "New Identity name must be required and editable");
        await set("Name", "primary-principal", detail);
        await set("Issuer", "External issuer text", detail);
        await set("Subject", " Case:Sensitive ", detail);
        await fillIdentityClaims(detail);
        await click("Save", detail);
        await timeout('phase6.identities.list().then(items => items.length === 1)', "Identity was not saved while Vault was locked");
        assert.equal(await page.evaluate(`!${field("Master password", editor("unlock"))}`), true);
        const identity = await page.evaluate("phase6.identities.list().then(items => items[0])");
        assert.deepEqual(identity.claims, [{type:"department", value:""}, {type:"department", value:"Engineering"}]);
        assert.equal(identity.subject, " Case:Sensitive ");
        assert.equal(identity.name, "primary-principal");
        assert.equal(identity.label, "");
        assert.equal(identity.provider, "manual");
        await timeout(match('x-listview-item[label="primary-principal"][description=""]', list) + '?.textContent.includes("Manual")',
            "Identity inventory did not show the provider");
        await click("Manage Identity", list, 'x-button[icon="x-edit"][data-id="' + identity.id + '"]');
        await timeout(`Boolean(${match('x-page[layout="stack"][src*="/preferences/identities-detail.js"]')})`, "Identity management did not open a stacked Page");
        await timeout(nameInput + "?.disabled", "The saved Identity name did not become immutable");
        await timeout(button("Unlock vault", detail), "Identity detail did not display the locked Vault state");
        assert.equal(await page.evaluate("phase6.vault.status"), "locked");

        // A real second tab changes public metadata without replacing the open draft.
        const peer = await page.createPage();
        await peer.send("Page.navigate", {url:base + "/"});
        await waitForPage(peer, home);
        await installPhase6Services(peer, framework);
        await page.send("Page.bringToFront");
        await expand("Advanced", detail);
        await set("Description", "Local draft", detail);
        const id = JSON.stringify(identity.id);
        await peer.evaluate(`phase6.manage(${id}, owner => owner.update({description:"Cross-tab edit"}, {expectedRevision:1}))`);
        await click("Save", detail);
        await timeout(match('x-notice[label="Identity editor"][message*="This Identity changed"]', detail), "The stale save did not report an error");
        assert.equal(await page.evaluate(`${field("Description", detail)}.value`), "Local draft");
        assert.equal(await peer.evaluate(`phase6.identities.getInfo(${id}).then(info => info.description)`), "Cross-tab edit");
        const other = await peer.evaluate('phase6.identities.create({name:"duplicate-principal", label:"Duplicate principal", subject:"Other"}).then(owner => owner.id)');
        await peer.evaluate(`phase6.vault.unlock({password:${JSON.stringify(password)}}).then(() =>
            phase6.manage(${JSON.stringify(other)}, owner => owner.secrets.set("token","other scoped secret"))).then(() => phase6.vault.lock())`);
        await timeout('phase6.vault.status === "locked"', "Peer lock did not propagate");

        await click("Unlock vault", detail);
        await set("Master password", password, editor("unlock"));
        await click("Unlock", editor("unlock"));
        await timeout('phase6.vault.status === "unlocked"', "Identity detail did not use the real Vault unlock Page");

        for (const [kind, name] of [["secret","token"], ["key","signature"], ["certificate","original"], ["connection","endpoint"]]) {
            await click("Add " + kind, detail, 'x-button[tooltip="Add ' + kind + '"]');
            const scope = editor(kind), owner = field("Identity", scope);
            await timeout(`Boolean(${match(`x-page[layout="stack"][src*="/${scope}"]`)})`, "Vault " + kind + " editor did not open a stacked Page");
            await timeout(`${owner}?.value === "primary-principal · manual" && !${owner}?.shadowRoot?.querySelector("select")`,
                "Identity detail did not fix the owner in " + kind);
            await set("Name", name, scope);
            if (kind === "secret") await set("Secret", "synthetic secret", scope);
            if (kind === "certificate") {
                const file = match('input[type="file"]', scope);
                await timeout(file, "Certificate editor did not render the local file picker");
                await page.evaluate(`(() => {
                    const picker = ${file}, transfer = new DataTransfer();
                    transfer.items.add(new File([Uint8Array.of(48, 1, 0)], "fixture.pem"));
                    picker.files = transfer.files;
                    picker.dispatchEvent(new Event("change", {bubbles:true}));
                })()`);
            }
            if (kind === "connection") {
                await set("Realm URL", base + "/authenticated-fetch/", scope);
                await set("Provider", "httpBasic", scope);
                await set("Username", "package-test", scope);
                await set("Password", "synthetic", scope);
                await expand("Advanced", scope);
                await set("Test URL", base + "/authenticated-fetch/items", scope);
                await click("Test", scope);
                await timeout(match('x-notice[type="success"][message*="HTTP 200"]', scope), "The generated Connection draft did not test successfully");
            }
            await click("Save", scope);
            await timeout(`!${match(`x-page[src*="/${scope}"]`)}`, "The saved " + kind + " editor did not close");
            const collection = kind === "key" ? "keys" : kind + "s";
            await timeout(`phase6.identities.get(${id}).then(owner => owner.${collection}.list()).then(items => items.some(item => item.name === "${name}"))`,
                "Wrong scope for saved " + kind);
        }
        // Reload the stacked Identity and a child editor in the peer tab while the Vault session is active.
        const peerControls = identityPreferencesControls(peer);
        const reloadEditor = async scope => {
            const time = await peer.evaluate("performance.timeOrigin");
            await peer.send("Page.reload");
            await peerControls.timeout(`performance.timeOrigin !== ${time} && ${peerControls.field("Name", scope)}`,
                "The stacked editor did not recover its route after reload");
        };
        await peer.send("Page.navigate", {url:await page.evaluate("location.href")});
        await peer.send("Page.bringToFront");
        await peerControls.timeout(peerControls.field("Name", detail), "The stacked Identity route did not open by URL");
        await reloadEditor(detail);
        for (const [collection, name] of [["Connections", "endpoint"], ["Secrets", "token"], ["Keys", "signature"], ["Certificates", "original"]]) {
            await peerControls.timeout(peerControls.match(`x-listview[aria-label="${collection}"] x-listview-item[label="${name}"]`, detail),
                "Identity inventory did not recover " + collection + " after reload");
        }
        await peerControls.click("Edit Secret", detail, 'x-listview[aria-label="Secrets"] x-button[tooltip="Edit"]');
        await peerControls.timeout(peerControls.field("Name", editor("secret")), "The Secret route did not open");
        await reloadEditor(editor("secret"));
        await peerControls.timeout(`${peerControls.field("Secret", editor("secret"))}?.value === "synthetic secret"`, "The Secret did not reload by UUID");
        await peerControls.expand("Advanced", editor("secret"));
        await peerControls.set("Description", "Saved after reload", editor("secret"));
        await peerControls.click("Save", editor("secret"));
        await timeout(`phase6.identities.get(${id}).then(owner => owner.secrets.getInfo("token")).then(info => info.description === "Saved after reload")`,
            "The reloaded Secret editor did not commit its change");
        await installPhase6Services(peer, framework);
        await page.send("Page.bringToFront");

        // A draft test leaves a new Connection untested; saved results refresh the editor and its parent inventory.
        const connectionEditor = editor("connection");
        const connectionRow = scope => match('x-listview[aria-label="Connections"] x-listview-item[label="endpoint"]', scope);
        const history = (scope, value) => `${field("Test result", scope)}?.textContent.includes(${JSON.stringify(value)})`;
        const connectionUrl = base + "/authenticated-fetch/items";
        const getConnection = `phase6.identities.get(${id}).then(owner => owner.connections.getInfo("endpoint"))`;
        const endpoint = await page.evaluate(getConnection);
        const openEndpoint = () => click("Edit scoped Connection", detail, `x-button[icon="x-edit"][data-id="${endpoint.id}"]`);
        await timeout(`${connectionRow(detail)}?.textContent.includes("Never")`, "The Identity inventory did not show an unused Connection");
        await openEndpoint();
        await expand("Advanced", connectionEditor);
        await timeout(history(connectionEditor, "Not tested") + ` && ${field("Last tested", connectionEditor)}?.value === "Never"`,
            "The Connection editor did not show the untested state");
        await set("Test URL", connectionUrl, connectionEditor);
        await click("Test", connectionEditor);
        await timeout(history(connectionEditor, "Successful") + ` && ${field("Last tested", connectionEditor)}?.value !== "Never"`,
            "The Connection editor did not refresh after the saved test succeeded");
        await timeout(`${connectionRow(detail)} && !${connectionRow(detail)}.textContent.includes("Never")`,
            "The Identity inventory did not refresh Last used after the saved test");
        assert.ok((await page.evaluate(getConnection)).lastUsedAt);
        await click("Cancel", connectionEditor);
        await timeout(`!${field("Name", connectionEditor)}`, "The tested Connection editor did not close");
        await peer.evaluate(`phase6.manage(${id}, owner => owner.connections.update("endpoint",{authInfo:{username:"package-test",password:"incorrect"}}))`);
        await timeout(`${getConnection}.then(info => info.lastTestedAt == null)`, "Replacing credentials did not clear the saved test result");
        await openEndpoint();
        await expand("Advanced", connectionEditor);
        await set("Test URL", connectionUrl, connectionEditor);
        await click("Test", connectionEditor);
        await timeout(match('x-notice[type="warning"][message*="HTTP 401"]', connectionEditor), "The saved test did not report HTTP 401");
        await timeout(history(connectionEditor, "Failed"), "The Connection editor did not refresh after the saved test failed");
        await click("Cancel", connectionEditor);
        await timeout(`!${field("Name", connectionEditor)}`, "The failed Connection test editor did not close");
        const secretList = match('x-listview[aria-label="Secrets"]', detail);
        await timeout(`${secretList}?.querySelectorAll('x-listview-item[label="token"]').length === 1`,
            "Identity detail did not isolate the same-name Secret");
        const selected = await page.evaluate(`phase6.identities.get(${id}).then(owner => owner.secrets.getInfo("token")).then(info => info.id)`);
        await click("Edit scoped Secret", detail, `x-button[icon="x-edit"][data-id="${selected}"]`);
        await timeout(`${field("Secret", editor("secret"))}?.value === "synthetic secret"`, "Identity detail opened the wrong Secret");
        await click("Cancel", editor("secret"));

        // Exercise cross-tab refresh and confirmed removal while the metadata draft stays open.
        await peer.evaluate(`phase6.manage(${id}, owner => owner.secrets.set("peer-change","synthetic peer secret"))`);
        const changed = await page.evaluate(`phase6.identities.get(${id}).then(owner => owner.secrets.getInfo("peer-change")).then(info => info.id)`);
        const changedRow = `${secretList}?.querySelector('x-listview-item[label="peer-change"]')`;
        await timeout(changedRow, "Identity detail did not reflect a committed cross-tab resource");
        await click("Remove scoped Secret", detail, `x-button[icon="x-close"][data-id="${changed}"]`);
        await click("Yes");
        await timeout("!(" + changedRow + ")", "Identity detail did not refresh after confirmed removal");
        await peer.evaluate("phase6.vault.lock()");
        await timeout(`!${secretList} && ${button("Unlock vault", detail)}`, "Lock did not clear the Identity resource inventories");
        assert.equal(await page.evaluate(`${field("Description", detail)}.value`), "Local draft");
        await close("identities-detail");
        await openMenu("Identities");
        await click("Remove owned Identity", list, `x-button[icon="x-close"][data-id="${identity.id}"]`);
        await timeout(cascade + "?.checked === false", "Cascade should start unchecked");
        await click("Remove", removalDialog);
        await timeout(match('x-notice[label="Identity management"][message="Unlock Vault before removing this Identity."]', list), "Locked deletion did not report the Vault error");
        assert.equal(await page.evaluate(`!${field("Master password", editor("unlock"))}`), true);
        await openMenu("Vault");
        await click("Unlock vault", vaultPage);
        await set("Master password", password, editor("unlock"));
        await click("Unlock", editor("unlock"));
        await timeout('phase6.vault.status === "unlocked"', "Vault did not unlock from its own page");
        await openMenu("Identities");
        await click("Remove owned Identity", list, `x-button[icon="x-close"][data-id="${identity.id}"]`);
        await click("Remove", removalDialog);
        await timeout(match('x-notice[label="Identity management"][message*="This Identity owns Vault resources"]', list),
            "Restricted removal did not report the owned resources after explicit authentication");
        assert.ok(await page.evaluate(`phase6.identities.getInfo(${id}).then(info => info?.id)`));

        // Vault Preferences keeps operational resource editors in the Identity Provider workflow.
        await openMenu("Vault");
        await timeout(field("Status", vaultPage), "Vault Preferences did not open");
        assert.equal(await page.evaluate(`!${field("Identity", vaultPage)} && !${match('x-button[tooltip="Add secret"]', vaultPage)}`), true);

        // Cancel one explicit cascade, then reopen with the default scope and confirm the cascade.
        const cascading = await peer.evaluate('phase6.identities.create({name:"cascade-fixture"}).then(owner => owner.id)');
        const cascadingId = JSON.stringify(cascading);
        await peer.evaluate(`phase6.manage(${cascadingId}, owner => owner.secrets.set("token","cascade fixture"))`);
        await openMenu("Identities");
        const removeCascade = () => click("Remove cascade fixture", list, `x-button[icon="x-close"][data-id="${cascading}"]`);
        await removeCascade();
        await timeout(cascade + "?.checked === false", "Cascade confirmation did not default to restricted");
        await page.evaluate(cascade + ".click()");
        await click("Cancel", removalDialog);
        assert.ok(await peer.evaluate(`phase6.identities.get(${cascadingId}).then(owner => owner.secrets.has("token"))`));
        await removeCascade();
        await timeout(cascade + "?.checked === false", "The previous cascade choice persisted");
        await page.evaluate(cascade + ".click()");
        await timeout(cascade + "?.checked === true", "Cascade checkbox did not toggle");
        await click("Remove", removalDialog);
        await timeout(`phase6.identities.getInfo(${cascadingId}).then(info => !info)`, "Cascade did not remove the Identity");
        const rows = `x-button[icon="x-close"][data-id="${cascading}"]`;
        await timeout("!" + match(rows, list), "Identity inventory did not refresh after cascade");
        await openMenu("Identities");
        await click("Manage Identity", list, `x-button[icon="x-edit"][data-id="${identity.id}"]`);
        const exactSecret = await page.evaluate(`phase6.identities.get(${id}).then(owner => owner.secrets.getInfo("token")).then(info => info.id)`);
        await click("Edit scoped Secret", detail, `x-button[icon="x-edit"][data-id="${exactSecret}"]`);
        await timeout(`${field("Secret", editor("secret"))}?.value === "synthetic secret"`, "The Manual provider opened the wrong Secret");
        await page.send("Emulation.setDeviceMetricsOverride", {width:390, height:844, deviceScaleFactor:1, mobile:true});
        await timeout(`(() => {
            const control = ${button("Save", editor("secret"))}?.shadowRoot?.querySelector("button");
            if (!control) return false;
            control.scrollIntoView({block:"nearest"});
            const r = control.getBoundingClientRect();
            return r.width > 0 && r.left >= 0 && r.right <= innerWidth + 1;
        })()`, "The narrow Secret editor Save action did not fit");
        await page.send("Emulation.clearDeviceMetricsOverride");
        await click("Cancel", editor("secret"));
        await close("identities-detail");
        // Controlled orphan fixture: remove only the public registry record, outside the UI's restricted deletion path.
        await page.evaluate(`(async () => {
            const {indexedDBName} = await import(${JSON.stringify(base + config.xshell.assets.path + "/utils/storage-names.js")});
            const request = indexedDB.open(indexedDBName("identities", "", "default"));
            const db = await new Promise((resolve, reject) => {
                request.onsuccess = () => resolve(request.result);
                request.onerror = () => reject(request.error);
            });
            try {
                const transaction = db.transaction("identities", "readwrite");
                transaction.objectStore("identities").delete(${JSON.stringify(other)});
                await new Promise((resolve, reject) => { transaction.oncomplete = resolve; transaction.onabort = () => reject(transaction.error); });
            } finally { db.close(); }
        })()`);
        await openMenu("Identities");
        await openMenu("Vault");
        const orphanTable = 'x-listview[aria-label="Verified orphans"]';
        const orphanRow = match(orphanTable + ' x-listview-item', vaultPage);
        await timeout(`${orphanRow}?.textContent.includes("${other}")`, "Verified orphan did not appear in Vault Preferences");
        await click("Remove", vaultPage, orphanTable + ' x-button[tooltip="Remove"]');
        await click("Yes");
        await timeout(`!${orphanRow}`, "Exact orphan removal did not refresh the inventory");

        // Reset Vault while locked and confirm that the independent registry survives.
        await page.evaluate("phase6.vault.lock()");
        await timeout(field("Status", vaultPage) + '?.textContent.includes("Locked")', "The Vault did not lock");
        await click("Reset vault", vaultPage);
        await click("Yes");
        await timeout(button("Create vault", vaultPage), "Reset did not return Vault to its uninitialized state");
        assert.equal(await page.evaluate(`phase6.identities.getInfo(${id}).then(info => info?.description)`), "Cross-tab edit");
        await page.evaluate(`phase6.vault.initialize({password:${JSON.stringify(password)}})`);
        await openMenu("Identities");
        await click("Remove now-empty Identity", list, `x-button[icon="x-close"][data-id="${identity.id}"]`);
        await click("Remove", removalDialog);
        await timeout(`phase6.identities.getInfo(${id}).then(info => !info)`, "Now-empty Identity was not removed");

        // Drive replacement only from the test fixture, through the actual packed internal module.
        const obsolete = await peer.evaluate('phase6.identities.create({name:"before-replacement", label:"Before replacement"}).then(owner => owner.getInfo())');
        const sameId = JSON.stringify(obsolete.id);
        await click("Edit Identity before replacement", list, `x-button[icon="x-edit"][data-id="${obsolete.id}"]`);
        await expand("Advanced", detail);
        await set("Description", "Draft from the obsolete generation", detail);
        await peer.evaluate(`(async () => {
            const {replaceIdentityStorage} = await import(${JSON.stringify(base + config.xshell.assets.path + "/services/identities/replacement.js")});
            await replaceIdentityStorage(phase6.identities, [{...await phase6.identities.getInfo(${sameId}), label:"After replacement"}]);
        })()`);
        await click("Save", detail);
        await timeout(match('x-notice[label="Identity editor"][message*="storage context is no longer active"]', detail), "The stale Identity save did not report an error");
        assert.equal(await page.evaluate(`${field("Description", detail)}.value`), "Draft from the obsolete generation");
        assert.equal(await page.evaluate(`phase6.manage(${sameId}, owner => owner.update({description:"Stale write"}, {expectedRevision:${obsolete.revision}}))
            .then(() => "written", error => error.code)`), "identity-context-invalid");
        const oldTime = await page.evaluate("performance.timeOrigin");
        await close("identities-detail");
        await click("Remove obsolete Identity", list, `x-button[icon="x-close"][data-id="${obsolete.id}"]`);
        await click("Remove", "preferences/identities-remove.js");
        await timeout(match('x-notice[label="Identity management"][message*="storage context is no longer active"]', list),
            "The stale Identity removal did not report an error");
        await page.send("Page.reload");
        await timeout(`performance.timeOrigin !== ${oldTime} && Boolean(${match('x-listview[aria-label="Identities"]', list)})`,
            "The browser reload did not restore Identities Preferences");
        await installPhase6Services(page, framework);
        assert.deepEqual(await page.evaluate(`phase6.identities.getInfo(${sameId})`), {...obsolete, label:"After replacement"});
    });
    console.log("Verified packed Identity and Vault Preferences");
}

async function verifyFirefoxIdentityPreferences(packages) {
    site = {name:"root", prefix:""};
    const base = localhostOrigin(appServer), framework = packages.get("xshell");
    const assets = `${base}/_assets/xshell/${framework.version}.${framework.hash}`;
    const password = "synthetic Firefox Preferences password";
    await withFirefoxPage(join(workspace, "firefox-identity-preferences"), base + "/", async page => {
        await waitForPage(page, home);
        const {match, field, button, timeout, click, set, fillIdentityClaims, expand, close, openMenu, pickManual} = identityPreferencesControls(page);
        const list = "preferences/identities.js", detail = "preferences/identities-detail.js", vaultPage = "preferences/vault.js";
        const editor = kind => "preferences/vault-" + kind + ".js";

        // A separate client of the packed worker supplies fixture state and observes committed service results.
        await page.evaluate(`(async () => {
            const [{default:Vault}, {default:Identities}] = await Promise.all([
                import(${JSON.stringify(assets + "/services/vault/vault.js")}),
                import(${JSON.stringify(assets + "/services/identities/identities.js")})
            ]);
            const vault = new Vault();
            const {service:identities} = (${withTestIdentityProvider})(Identities, {bus:{emit() {}}, config:{app:{}}, services:{resolve:() => vault}});
            globalThis.phase8 = {vault, identities};
            await vault.initialize({password:${JSON.stringify(password)}});
            await vault.lock();
            return true;
        })()`);
        await openMenu("Default");
        await openMenu("Manage preferences");
        await openMenu("Identities");
        await click("Add Identity", list, 'x-listview-head x-button[tooltip="Add Identity"]');
        await pickManual();
        await set("Name", "firefox-identity", detail);
        await fillIdentityClaims(detail);
        await click("Save", detail);
        const identity = await timeout("phase8.identities.list().then(items => items[0])", "Firefox did not save the Identity while locked");
        assert.deepEqual(identity.claims, [{type:"department", value:""}, {type:"department", value:"Engineering"}]);
        const id = JSON.stringify(identity.id);
        assert.equal(identity.name, "firefox-identity");
        assert.equal(identity.label, "");
        assert.equal(identity.provider, "manual");
        await click("Manage Identity", list, `x-button[icon="x-edit"][data-id="${identity.id}"]`);
        await timeout(button("Unlock vault", detail), "Firefox did not open the provider workflow");
        assert.equal(await page.evaluate(`!${field("Master password", editor("unlock"))}`), true);
        await expand("Advanced", detail);
        await timeout(`${field("UUID", detail)}?.value === ${id}`, "Firefox did not open the saved Identity");
        const nameInput = field("Name", detail) + '?.shadowRoot?.querySelector("input")';
        await timeout(nameInput + "?.disabled || " + nameInput + "?.readOnly", "Firefox allowed editing an existing name");
        await set("Label", "Firefox Identity", detail);
        await set("Description", "Metadata edited while locked", detail);
        await click("Save", detail);
        await timeout(`phase8.identities.getInfo(${id}).then(info => info.revision === 2 && info.label === "Firefox Identity")`, "Firefox did not save the metadata edit");
        await timeout(`!${match('x-page[src*="/preferences/identities-detail.js"]')}`, "Firefox did not close the editor after editing");
        assert.equal(await page.evaluate("phase8.vault.status"), "locked");

        // Use the real authentication dialog and create a Secret through the Manual Identity Provider.
        await openMenu("Vault");
        await click("Unlock vault", vaultPage);
        await set("Master password", password, editor("unlock"));
        await click("Unlock", editor("unlock"));
        await openMenu("Identities");
        await click("Manage Identity", list, `x-button[icon="x-edit"][data-id="${identity.id}"]`);
        await click("Add managed secret", detail, 'x-button[tooltip="Add secret"]');
        const secret = editor("secret");
        await timeout(`${field("Identity", secret)}?.value === "firefox-identity — Firefox Identity · manual"`, "Firefox did not bind the managed Identity");
        await set("Name", "firefox-secret", secret);
        await set("Secret", "synthetic Firefox value", secret);
        await click("Save", secret);
        const saved = await timeout(`phase8.identities.get(${id}).then(owner => owner.secrets.getInfo("firefox-secret"))`, "Firefox saved the Secret outside the selected owner");
        await close("identities-detail");
        await openMenu("Identities");
        await click("Remove owned Identity", list, `x-button[icon="x-close"][data-id="${identity.id}"]`);
        await click("Remove", "preferences/identities-remove.js");
        await timeout(match('x-notice[label="Identity management"][message*="This Identity owns Vault resources"]', list), "Firefox did not report the restricted deletion");
        await click("Manage Identity", list, `x-button[icon="x-edit"][data-id="${identity.id}"]`);
        const row = match('x-listview[aria-label="Secrets"] x-listview-item[label="firefox-secret"]', detail);
        await timeout(`${row}?.textContent.includes("Never")`, "Firefox did not finish loading the scoped inventory");
        await click("Edit managed Secret", detail, `x-button[icon="x-edit"][data-id="${saved.id}"]`);
        await timeout(`${field("Secret", secret)}?.value === "synthetic Firefox value"`, "Firefox did not open the scoped Secret through the Manual provider");
        await click("Cancel", secret);
        await close("identities-detail");

        // Exercise verified orphan removal in the same packed UI using an intentionally missing fixture owner.
        await page.evaluate(`(async () => {
            const request = indexedDB.open("xshell-identities");
            const db = await new Promise((resolve, reject) => {
                request.onsuccess = () => resolve(request.result);
                request.onerror = () => reject(request.error);
            });
            try {
                const tx = db.transaction("identities", "readwrite");
                tx.objectStore("identities").delete(${id});
                await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = () => reject(tx.error); });
            } finally { db.close(); }
        })()`);
        await openMenu("Identities");
        await openMenu("Vault");
        const orphanTable = 'x-listview[aria-label="Verified orphans"]';
        const orphanRow = match(orphanTable + ' x-listview-item', vaultPage);
        await timeout(`${orphanRow}?.textContent.includes(${id})`, "Firefox did not show the verified orphan");
        await click("Remove", vaultPage, orphanTable + ' x-button[tooltip="Remove"]');
        await click("Yes");
        await timeout(`!${orphanRow}`, "Firefox did not remove the exact orphan");

        // A same-UUID replacement invalidates the open form and its list even while the draft is still visible.
        const before = await page.evaluate('phase8.identities.create({name:"before-replacement", label:"Before replacement"}).then(owner => owner.getInfo())');
        await openMenu("Identities");
        await click("Edit before replacement", list, `x-button[icon="x-edit"][data-id="${before.id}"]`);
        await expand("Advanced", detail);
        await set("Description", "Draft from the obsolete Firefox generation", detail);
        await page.evaluate(`(async () => {
            const {replaceIdentityStorage} = await import(${JSON.stringify(assets + "/services/identities/replacement.js")});
            await replaceIdentityStorage(phase8.identities, [${JSON.stringify({...before, label:"After replacement"})}]);
        })()`);
        await click("Save", detail);
        await timeout(match('x-notice[label="Identity editor"][message*="storage context is no longer active"]', detail), "Firefox did not report the rejected save");
        await close("identities-detail");
        await click("Remove obsolete Identity", list, `x-button[icon="x-close"][data-id="${before.id}"]`);
        await click("Remove", "preferences/identities-remove.js");
        await timeout(match('x-notice[label="Identity management"][message*="storage context is no longer active"]', list),
            "Firefox did not report the rejected removal");
    });
    console.log("Verified packed Firefox Identity and Vault Preferences");
}

async function verifyProfilesPreferences(page, firstZip) {
    // Exercise the selector and normal Preferences workspace against the packaged Core UI and renderer.
    const control = (selector, label) => `(${vaultControl})(${JSON.stringify(selector)}, ${JSON.stringify(label)})`;
    const button = label => control("x-button", label);
    const menu = label => {
        const item = `(${vaultControl})("x-menuitem", ${JSON.stringify(label)}, true)?.shadowRoot`;
        return `(${item}?.querySelector("x-anchor")?.shadowRoot?.querySelector("a") ??
            ${item}?.querySelector("x-button")?.shadowRoot?.querySelector("button"))`;
    };
    const clickMenu = async label => {
        await waitFor(page, menu(label), "Missing Profiles menu entry " + label);
        await page.evaluate(`${menu(label)}.click()`);
    };
    const matches = selector => `(${domMatches})(${JSON.stringify(selector)})`;
    const clickControl = async (control, name) => {
        await waitFor(page, `${control}?.disabled === false`, "Missing or disabled Profiles button " + name);
        await page.evaluate(`${control}.click()`);
    };
    const click = label => clickControl(button(label), label);
    const add = control('x-button[command="add"]', null);
    const edit = control('x-button[icon="x-edit"][data-id="browser-work"]', null);
    const remove = control('x-button[icon="x-close"][data-id="browser-work"]', null);
    const workRow = `(${vaultControl})("x-listview-item", "browser-work", true)`;
    const type = (label, value) => page.evaluate(`(() => {
        const field = ${control("x-datafield", label)};
        field.value = ${JSON.stringify(value)};
        field.dispatchEvent(new Event("input", {bubbles:true}));
        field.dispatchEvent(new Event("change", {bubbles:true}));
    })()`);
    const manage = async label => {
        await clickMenu(label);
        await clickMenu("Manage preferences");
        await clickMenu("Manage profiles");
        await waitFor(page, add, "The Profiles Preferences section did not open");
    };

    await manage("Default");
    const defaultRow = `(${vaultControl})("x-listview-item", "default", true)`;
    const defaultRemove = control('x-button[icon="x-close"][data-id="default"]', null);
    await waitFor(page, `${defaultRow}?.querySelector('x-chip[label="Active"]') && ${defaultRemove}?.disabled`, "Default did not show its active and non-removable state");
    await clickControl(add, "Add Profile");
    await waitFor(page, control("x-datafield", "ID"), "The Profile editor did not open");
    await type("Label", "Work browser");
    await type("ID", "default");
    await click("Save");
    await waitFor(page, matches('x-notice[label="Profile editor"][type="error"]'), "Reserved profile ID did not produce an error");
    await type("ID", "browser-work");
    await click("Save");
    await waitFor(page, matches('x-listview-item[label="browser-work"][description="Work browser"]'), "The created profile did not render");
    // Let x-listview generate the activation payload from a nested element in the row.
    await page.evaluate(`${workRow}.children[1].dispatchEvent(new MouseEvent("dblclick", {bubbles:true, composed:true}))`);
    await waitFor(page, `${control("x-datafield", "ID")}?.readOnly && ${control("x-datafield", "ID")}.value === "browser-work"`,
        "The profile ID was not read-only during editing");
    const lastUsed = control("x-datafield", "Last used at");
    const created = control("x-datafield", "Created at");
    const modified = control("x-datafield", "Modified at");
    await waitFor(page, `${lastUsed}?.readOnly &&
        ${lastUsed}.value === "Not recorded" && ${created}?.readOnly && ${modified}?.readOnly &&
        ${created}.value && ${created}.value === ${modified}.value`,
        "Profile history was not displayed in the editor");
    await type("Label", "Updated browser");
    await click("Save");
    await waitFor(page, matches('x-listview-item[label="browser-work"][description="Updated browser"]'), "The edited profile did not refresh");

    // Close Preferences and switch both ways using the global selector.
    await page.evaluate(`document.querySelector('x-page[layout="stack"][src*="/pages/workspace.js"]').close()`);
    const beforeWork = await page.evaluate("performance.timeOrigin");
    await clickMenu("Default");
    await clickMenu("Updated browser");
    await click("Yes");
    await waitFor(page, `performance.timeOrigin !== ${beforeWork} && ${menu("Updated browser")}`, "The selector did not reload into Work");
    await page.send("Page.navigate", {url:await page.evaluate("location.origin + '/'")});
    await waitForPage(page, home);
    const beforeDefault = await page.evaluate("performance.timeOrigin");
    await clickMenu("Updated browser");
    await clickMenu("Default");
    await click("Yes");
    await waitFor(page, `performance.timeOrigin !== ${beforeDefault} && ${menu("Default")}`, "The selector did not reload into Default");
    await waitForPage(page, home);
    assert.equal(await findCachedZip(page, firstZip), true);

    await manage("Default");
    await waitFor(page, `${workRow}?.children[3]?.textContent?.match(/\\d/)`,
        "The Profiles list did not display the last-used timestamp");
    await clickControl(edit, "Edit");
    await waitFor(page, `${lastUsed}?.value && ${lastUsed}.value !== "Not recorded"`,
        "The editor did not show the recorded last use");
    await click("Cancel");
    await clickControl(remove, "Remove");
    await click("No");
    assert.equal(await page.evaluate(matches('x-listview-item[label="browser-work"]')), true);
    await clickControl(remove, "Remove");
    await click("Yes");
    await waitFor(page, `!${matches('x-listview-item[label="browser-work"]')}`, "The removed profile remained in Preferences");
    console.log("Verified Profiles Preferences and reload from the production package");
}

async function verifyVaultPreferences(page) {
    // Verify Vault administration controls on the rendered Page.
    const unlock = `(${vaultControl})("x-button", "Unlock vault")`;
    const password = `((${vaultControl})("x-button", "Change master password") || (${vaultControl})("x-button", "Change vault master password"))`;
    const select = `(${vaultControl})("x-datafield", "Session duration")`;
    const reset = `(${vaultControl})("x-button", "Reset vault")`;
    const save = `(${vaultControl})("x-button", "Save duration")`;
    await page.evaluate("vaultTest.open()");
    await waitFor(page, `${unlock} && ${reset} && !${select}`, "The locked Vault did not show reset without session settings");
    await page.evaluate("vaultTest.unlock()");
    await waitFor(page, `${select}?.disabled === false && ${select}.value === "240"`, "The unlocked Vault duration was not editable");
    await waitFor(page, 'vaultTest.identity.secrets.getInfo("package-test").then(info => info?.lastUsedAt)',
        "The Identity handle did not return stored resource usage");
    await waitFor(page, `${password} && ${reset} && (${vaultControl})("x-datafield", "Passkeys", true)`,
        "The unlocked Vault did not display password, Passkey, and reset controls");

    // Exercise automatic duration saving through the native Preferences selector.
    const deadline = await page.evaluate("vaultTest.vault.sessionExpiresAt");
    // Hold the first save until the field and its options have rendered the busy state.
    await page.evaluate(`(() => {
        const {vault} = vaultTest;
        const saveDuration = vault.setSessionMinutes;
        const pending = Promise.withResolvers();
        vault.setSessionMinutes = async minutes => {
            await pending.promise;
            return saveDuration.call(vault, minutes);
        };
        vaultTest.resumeDurationSave = () => {
            delete vault.setSessionMinutes;
            pending.resolve();
        };
        const control = ${select};
        control.value = "120";
        control.dispatchEvent(new Event("change", {bubbles:true}));
    })()`);
    await waitFor(page, `${select}?.disabled && ${select}.querySelector('option[value="120"]').disabled`, "The duration selector did not reflect the pending save");
    await waitFor(page, `${password}?.disabled`, "The password action stayed enabled during the pending save");
    await page.evaluate("vaultTest.resumeDurationSave()");
    await waitFor(page, "vaultTest.vault.sessionMinutes === 120", "The Vault duration did not save automatically");
    await waitFor(page, `${select}?.disabled === false && !${select}.querySelector("option:disabled")`,
        "The Vault duration options stayed disabled after saving");
    assert.equal(await page.evaluate(`!${save}`), true);
    assert.equal(await page.evaluate("vaultTest.vault.sessionExpiresAt"), deadline);
    await page.evaluate("vaultTest.vault.lock()");
    await waitFor(page, `${reset} && !${select}`, "Locking did not hide the session settings and keep Vault reset");

    // Display a custom persisted value, then save an unlimited duration from the real selector.
    await page.evaluate("vaultTest.unlock()");
    await waitFor(page, `${select}?.value === "120"`, "The unlocked Vault did not display the saved duration");
    await page.evaluate("vaultTest.vault.setSessionMinutes(61)");
    await waitFor(page, `${select}?.selectedOptions[0]?.textContent === "61 minutes"`, "The Vault did not display the custom duration");
    await page.evaluate(`(() => {
        const control = ${select};
        control.value = "0";
        control.dispatchEvent(new Event("change", {bubbles:true}));
    })()`);
    await waitFor(page, "vaultTest.vault.sessionMinutes === 0", "The Vault did not save the unlimited duration automatically");
    await waitFor(page, `${select}?.selectedOptions[0]?.textContent === "Never automatically lock"`, "The Vault did not display the unlimited duration");
    await page.evaluate("vaultTest.vault.lock().then(() => vaultTest.unlock())");
    await waitFor(page, `(${domMatches})("span", "(automatic locking disabled)") && !(${domMatches})("x-countdown")`,
        "The unlimited session still displayed a countdown");
}

async function verifyConnectionPreferences(page) {
    // Load the real editor and its generated confidential controls through XShell navigation and dependency loading.
    const withinEditor = (selector, label) => `(${vaultControl})(${JSON.stringify(selector)}, ${JSON.stringify(label)}, false, "Realm URL")`;
    const control = label => withinEditor("x-datafield", label);
    const mode = control("Provider configuration"), password = control("Password"), username = control("Username");
    const save = withinEditor("x-button", "Save");
    const test = withinEditor("x-button", "Test"), testUrl = control("Test URL");
    const noticeSelector = `x-notice[message="Test URL must be within the Connection's realm."]`;
    const destinationError = `(${domMatches})(${JSON.stringify(noticeSelector)})`;
    const metadata = async () => page.evaluate(`(async () => {
        const info = await vaultTest.identity.connections.getInfo("package-connection");
        return [
            ${control("Created")}?.value === new Date(info.createdAt).toLocaleString() && ${control("Created")}?.readOnly,
            ${control("Modified")}?.value === new Date(info.modifiedAt).toLocaleString() && ${control("Modified")}?.readOnly,
            ${control("Revision")}?.valueAsNumber === info.revision && ${control("Revision")}?.readOnly
        ];
    })()`);
    const showReplacement = async () => {
        await page.evaluate(`(() => {
            const select = ${mode};
            select.value = "replace";
            select.dispatchEvent(new Event("change", {bubbles:true}));
        })()`);
        await waitFor(page, `${password}?.type === "password" && ${username}?.value === ""`, "The replacement editor did not render fresh provider fields");
    };
    const provider = control("Provider"), cancel = withinEditor("x-button", "Cancel");
    await page.evaluate("vaultTest.openConnection(null)");
    await waitFor(page, `${provider}?.options?.length > 1`, "The new Connection did not load provider choices");
    const initialEditor = await page.evaluate(`[
        ${provider}?.value, ${provider}?.selectedOptions[0]?.textContent, Boolean(${password}), ${save}?.disabled, ${test}?.disabled
    ]`);
    assert.deepEqual(initialEditor, ["", "Select a provider", false, true, true]);
    const selectProvider = value => page.evaluate(`(() => {
        const select = ${provider};
        select.value = ${JSON.stringify(value)};
        select.dispatchEvent(new Event("change", {bubbles:true}));
    })()`);
    for (const [id, publicLabel, privateLabel, selectorLabel] of [
        ["httpAuthorization", "Scheme", "Credential"], ["httpSignature", "Key ID", "Signing key", "Algorithm"], ["httpDigest", "Username", "Password"]
    ]) {
        await selectProvider(id);
        const publicField = control(publicLabel), privateField = control(privateLabel);
        await waitFor(page, `${publicField}?.type === "text" && ${privateField}?.type === "password" && ${privateField}?.value === ""`,
            `The ${id} schema did not render blank provider fields`);
        if (selectorLabel) {
            const selector = control(selectorLabel);
            assert.deepEqual(await page.evaluate(`[...${selector}.options].map(option => option.value)`),
                ["", "ecdsa-p256-sha256", "hmac-sha256", "ml-dsa-44", "ml-dsa-65", "ml-dsa-87"]);
            assert.equal(await page.evaluate(`${selector}.value`), "");
        }
    }
    await selectProvider("httpBasic");
    await waitFor(page, `${password}?.type === "password" && !${save}.disabled && !${test}.disabled`,
        "Selecting HTTP Basic did not render its fields and enable Save and Test connection");
    const basic = await page.evaluate('vaultTest.vault.connections.listProviders().then(providers => providers.find(({id}) => id === "httpBasic"))');
    assert.ok(basic.icon);
    const providerIcon = target => `${provider}?.querySelector(${JSON.stringify(target + " x-icon")})`;
    const optionIcon = providerIcon('option[value="httpBasic"]');
    const selectedIcon = providerIcon("selectedcontent");
    await waitFor(page, `${optionIcon}?.icon === ${JSON.stringify(basic.icon)} && ${optionIcon}.shadowRoot?.querySelector("svg path")`,
        "The HTTP Basic option did not render its registry icon");
    await waitFor(page, `${selectedIcon}?.icon === ${JSON.stringify(basic.icon)} &&
        ${selectedIcon}.shadowRoot?.querySelector("svg path")?.getBoundingClientRect().width > 0`,
        "The selected HTTP Basic provider did not display its registry icon");
    await selectProvider("");
    await waitFor(page, `!${password} && ${save}.disabled && ${test}.disabled`, "Clearing the provider did not disable both buttons");
    await page.evaluate(`${cancel}.click()`);
    await waitFor(page, `!${provider}`, "The new Connection editor did not close");

    await page.evaluate("vaultTest.openConnection()");
    await waitFor(page, `${mode}?.value === "keep"`, "The Connection editor did not open in metadata-only mode");
    assert.equal(await page.evaluate(`!${password} && ${control("Realm URL")}?.readOnly`), true);
    assert.equal(await page.evaluate(`(() => {
        const id = ${control("Name")};
        return (id.readOnly || id.disabled) && id.value === "package-connection";
    })()`), true);
    assert.equal(await page.evaluate(`(() => {
        const advanced = ${testUrl}.getRootNode().host.closest('x-details[label="Advanced"]');
        if (!advanced || advanced.open) return false;
        advanced.expand();
        return advanced.open;
    })()`), true);
    assert.equal(await page.evaluate(`${control("Last used")}?.readOnly && ${control("Last used")}.value === "Never"`), true);
    assert.deepEqual(await metadata(), [true, true, true]);
    await page.evaluate(`(async () => {
        const input = ${testUrl};
        input.value = "https://example.invalid/package-other/test";
        input.dispatchEvent(new Event("change", {bubbles:true}));
        await new Promise(requestAnimationFrame);
        ${test}.click();
    })()`);
    await waitFor(page, destinationError, "Testing outside the configured HTTPS realm did not display the destination error");
    await showReplacement();
    assert.equal(await page.evaluate(`${password}.value === "" && ${password}.required && ${password}.validity.valueMissing`), true);
    assert.equal(await page.evaluate(destinationError), false);

    // A draft with valid credentials can still be saved when its test URL is outside the realm.
    await page.evaluate(`(async () => {
        for (const [input, value] of [[${username}, "synthetic replacement"], [${password}, "replacement password"]]) {
            input.value = value;
            input.dispatchEvent(new Event("change", {bubbles:true}));
        }
        await new Promise(requestAnimationFrame);
        ${test}.click();
    })()`);
    await waitFor(page, destinationError, "Testing a replacement draft did not display the destination error");
    assert.equal(await page.evaluate(`${password}.value === "replacement password"`), true);
    await page.evaluate(`${save}.click()`);
    await waitFor(page, 'vaultTest.identity.connections.getInfo("package-connection").then(info => info.revision === 2)',
        "The generated Connection editor did not persist a valid Basic configuration");
    await waitFor(page, `!${mode} && !${password}`, "Saving did not close the editor and clear its values");
    await page.evaluate("vaultTest.openConnection()");
    await waitFor(page, `${mode}?.value === "keep"`, "The saved editor did not reopen in metadata-only mode");
    assert.deepEqual(await metadata(), [true, true, true]);
    await showReplacement();
    await page.evaluate(`${cancel}.click()`);
    await waitFor(page, `!${password} && !${mode}`, "Cancel did not close the editor");
}

async function verifyTempProviders(page, xshellUrl, tempAssets, mounts) {
    // Track HTTP discovery separately from the provider module load.
    const requestPaths = () => page.events.filter(event => event.method === "Network.requestWillBeSent")
        .map(event => ({path: new URL(event.params.request.url).pathname, method: event.params.request.method}));
    const discoveries = () => requestPaths().filter(({path}) => path.endsWith("/capabilities"));
    const providerImports = () => requestPaths().filter(({path}) => path.endsWith("/providers/temp-http.js"));
    assert.deepEqual(discoveries(), []);
    assert.deepEqual(providerImports(), []);
    const prototype = await page.send("Runtime.evaluate", {
        expression:`import(${JSON.stringify(xshellUrl)}).then(module => module.default.prototype)`, awaitPromise:true
    });
    const {objects} = await page.send("Runtime.queryObjects", {prototypeObjectId:prototype.result.objectId});
    const call = async functionDeclaration => {
        const result = await page.send("Runtime.callFunctionOn", {
            objectId: objects.objectId, awaitPromise: true, returnByValue: true, functionDeclaration
        });
        assert.equal(result.exceptionDetails, undefined, result.exceptionDetails?.exception?.description);
        return result.result.value;
    };

    // Resolve both providers, including a reference saved before provider qualification.
    const links = await call(`async function () {
        const temp = this.find(instance => instance._servicesInitialized)._services.resolve("temp");
        return await Promise.all(["temp:/legacy/file.txt?size=3", "temp:/other/file.txt?size=3&provider=large"].map(reference =>
            temp.getAbsoluteUrl(reference).then(url => new URL(url).pathname)));
    }`);
    assert.deepEqual(links, [mounts.default + "/legacy/file.txt", mounts.large + "/other/file.txt"]);
    assert.deepEqual(providerImports(), [{path: tempAssets + "/providers/temp-http.js", method: "GET"}]);
    assert.deepEqual(discoveries(), []);

    const downloads = await call(`async function () {
            const temp = this.find(instance => instance._servicesInitialized)._services.resolve("temp");
            const bytes = Uint8Array.from({length: 131075}, (_, index) => index % 251);
            const first = [new File([bytes], "multipart.bin"), new File([], "empty.txt")];
            const second = [new File(["Cookbook"], "small.txt")];
            const progress = [];
            const report = event => progress.push(event);
            const results = [...await temp.upload(first, report), ...await temp.upload(second, report, {provider:"large"})];
            await temp.upload(new File([], "cache-default.txt"));
            await temp.upload(new File([], "cache-large.txt"), undefined, {provider:"large"});
            const inputs = [...first, ...second];
            return await Promise.all(results.map(async (reference, index) => {
                if (!reference.startsWith("temp:/")) throw new Error(reference);
                const provider = new URL(reference).searchParams.get("provider");
                const url = new URL(await temp.getAbsoluteUrl(reference));
                const response = await fetch(url);
                const received = new Uint8Array(await response.arrayBuffer());
                const expected = new Uint8Array(await inputs[index].arrayBuffer());
                const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", received));
                const hash = Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
                const events = progress.filter(event => event.name === inputs[index].name);
                return {status: response.status, size: received.byteLength, hash: hash === url.searchParams.get("hash"),
                    provider, routed: !url.searchParams.has("provider"), path: url.pathname.split("/").slice(0, -2).join("/"),
                    bytes: received.every((byte, position) => byte === expected[position]),
                    progress: events.at(-1), completions: events.filter(event => event.percent === 100).length};
            }));
        }`);
    assert.deepEqual(downloads, [["multipart.bin", 131075, "default"], ["empty.txt", 0, "default"], ["small.txt", 8, "large"]]
        .map(([name, size, provider]) => ({
            status: 200, size, hash: true, bytes: true, provider, routed: true, path: mounts[provider],
            progress: {name, loaded: size, total: size, percent: 100}, completions: 1
        })));
    assert.deepEqual(discoveries().map(({path}) => path), [mounts.default + "/capabilities", mounts.large + "/capabilities"]);
    for (const [name, parts] of [["default", [1, 2, 3]], ["large", [1, 2]]]) {
        const traffic = requestPaths().filter(({path}) => path.startsWith(mounts[name] + "/"));
        assert.deepEqual(traffic[0], {path: mounts[name] + "/capabilities", method: "GET"});
        assert.equal(traffic[1].path, mounts[name] + "/uploads");
        assert.deepEqual(traffic.filter(({method}) => method === "PUT").map(({path}) => Number(path.split("/").at(-1))), parts);
    }
}

async function verifyResolverDefaults(page, address, config) {
    // Verify that the application contribution retains its authored values and receives the conventional fields.
    const componentPath = config.modules.x.assets.path;
    assert.deepEqual(config.xshell.resolver.component["x:x-{name}"], {
        src: componentPath + "/components/x-{name}.js", loader: "component-js", cache: false, moduleId: "x", modulePath: componentPath
    });
    const objectPath = config.modules["x-demo"].assets.path;
    assert.deepEqual(config.xshell.resolver.object["x-demo:/{path}"], {
        src: objectPath + "/{path}", loader: "object-json", cache: true, moduleId: "x-demo", modulePath: objectPath
    });

    // Confirm repeat requests reuse the authored cached result, while the default path rule still reloads it.
    const xshellUrl = address + config.xshell.assets.path + "/xshell.js";
    const prototype = await page.send("Runtime.evaluate", {
        expression:`import(${JSON.stringify(xshellUrl)}).then(module => module.default.prototype)`, awaitPromise:true
    });
    const {objects} = await page.send("Runtime.queryObjects", {prototypeObjectId:prototype.result.objectId});
    const result = await page.send("Runtime.callFunctionOn", {
        objectId:objects.objectId, awaitPromise:true, returnByValue:true, functionDeclaration:`async function () {
            const loader = this.find(instance => instance._servicesInitialized)._services.resolve("loader");
            const resources = ["object:x-demo:/datasets/statuses.json", ${JSON.stringify("object:" + objectPath + "/datasets/statuses.json")}];
            const names = [];
            for (const resource of resources) {
                names.push((await loader.load(resource)).tables[0].name, (await loader.load(resource)).tables[0].name);
            }
            return { names, attempts: resources.map(resource => loader.registry.filter(entry =>
                entry.resource === resource && entry.status === "loaded").length) };
        }`
    });
    assert.equal(result.exceptionDetails, undefined, result.exceptionDetails?.exception?.description);
    assert.deepEqual(result.result.value, {names:["statuses", "statuses", "statuses", "statuses"], attempts:[1, 2]});
}

async function verifyAccountsCookbook(page, address, config) {
    // Resolve through the runtime that initialized the selected module indexes and Service Worker.
    const assets = config.modules["x-accounts"].assets.path;
    const xshell = config.xshell.assets.path;
    assert.equal(config.xshell.services.accounts.implementation, assets + "/services/accounts/client.js");
    assert.equal(config.xshell.resolver.contract.accounts.moduleId, "x-accounts");
    const workerUrl = address + assets + "/services/accounts/worker.js";
    const prototype = await page.send("Runtime.evaluate", {
        expression:`import(${JSON.stringify(address + xshell + "/xshell.js")}).then(module => module.default.prototype)`, awaitPromise:true
    });
    const {objects} = await page.send("Runtime.queryObjects", {prototypeObjectId:prototype.result.objectId});
    const result = await page.send("Runtime.callFunctionOn", {objectId:objects.objectId, awaitPromise:true, returnByValue:true,
        functionDeclaration:`async function () {
            const services = this.find(instance => instance._servicesInitialized)._services;
            const accounts = services.resolve("accounts");
            const {indexedDBName} = await import(${JSON.stringify(address + xshell + "/utils/storage-names.js")});
            const database = indexedDBName("accounts", "", "default");
            if (await services.initialize("accounts") !== accounts || services.resolve("accounts") !== accounts ||
                (await accounts.list()).length || (await indexedDB.databases()).some(entry => entry.name === database)) {
                throw new Error("Accounts singleton resolution or readonly access initialized storage.");
            }
            if (accounts.vault.options.pageManager !== "page:x-demo:/pages/90-advanced/11-accounts.js" ||
                accounts.listProviders().map(entry => entry.id).join() !== "manual,deployed") throw new Error("Accounts options were not composed.");
            globalThis.accountsFixture = {services, accounts, database};
            await services.resolve("navigation").navigate({href:"page:x-demo:/pages/90-advanced/11-accounts.js"});
            return true;
        }`});
    assert.equal(result.exceptionDetails, undefined, result.exceptionDetails?.exception?.description);
    assert.equal(result.result.value, true);
    assert.ok(!(await page.browserCommand("Target.getTargets")).targetInfos.some(target => target.url === workerUrl));

    // Exercise the real Cookbook control and the ordinary Account handle it creates.
    const button = `(${phase6Element})('x-button[label="Create cookbook-work"]')?.shadowRoot?.querySelector("button")`;
    await waitFor(page, `Boolean(${button})`, "The Accounts example did not render");
    await page.evaluate(`${button}.click(); true`);
    await waitFor(page, 'accountsFixture.accounts.getByName("cookbook-work").then(Boolean)', "The Accounts example did not create its sample");
    assert.ok((await page.browserCommand("Target.getTargets")).targetInfos.some(target => target.url === workerUrl && target.type === "shared_worker"));
    const legacyRealm = localhostOrigin(repoServer) + "/authenticated-fetch/";
    assert.deepEqual(await page.evaluate(`(async () => {
        const {services, accounts, database} = accountsFixture;
        const account = await accounts.getByName("cookbook-work");
        const password = "native deployed Accounts fixture";
        const legacyPassword = "separate legacy Vault fixture";
        await accounts.vault.initialize({password});
        const configured = await accounts.createWithProvider("deployed", {name:"configured"});
        const provisioned = [(await configured.getInfo()).label, await configured.secrets.get("example")];
        await accounts.manage(account.id, {edit:{collection:"secrets", method:"set", args:["fixture", true]}});
        const localSecret = await account.secrets.get("fixture");
        await accounts.vault.lock();
        const locked = await account.getInfo();
        const legacyVault = services.resolve("vault");
        const before = await legacyVault.ready();
        await legacyVault.initialize({password:legacyPassword});
        const legacyIdentity = await services.resolve("identities").create({name:"cookbook-work"});
        const manage = operation => (${manageManualFixture})(services, legacyIdentity.id, operation);
        await manage(identity => identity.secrets.set("fixture", "legacy"));
        const realm = ${JSON.stringify(legacyRealm)};
        await manage(identity => identity.connections.create("service-test", {realm, authType:"httpBasic",
            authInfo:{username:"package-test", password:"synthetic"}}));
        const endpoint = realm + "items";
        const legacy = await (await services.resolve("authenticatedFetch").fetch(endpoint, {connection:"cookbook-work:service-test",
            interactive:false})).json();
        await accounts.vault.unlock({password});
        await accounts.manage(account.id, {edit:{collection:"connections", method:"create", args:["service-test", {realm, authType:"httpBasic",
            authInfo:{username:"package-test", password:"synthetic"}}]}});
        const scoped = await (await services.resolve("authFetch").fetch(endpoint, {connection:"cookbook-work"})).json();
        await accounts.vault.reset({confirm:true});
        return {name:locked.name, provisioned, localSecret, legacy, scoped, legacyBefore:before, separate:legacyIdentity.id !== account.id,
            kept:await accounts.has(account.id), legacySecret:await legacyIdentity.secrets.get("fixture", {interactive:false}),
            localDatabase:(await indexedDB.databases()).some(entry => entry.name === database)};
    })()`), {name:"cookbook-work", provisioned:["Deployed Provider", "private fixture value"], localSecret:true,
        legacy:{items:["authenticated"]}, scoped:{items:["authenticated"]},
        legacyBefore:"uninitialized", separate:true, kept:true, legacySecret:"legacy", localDatabase:true});
    assert.ok(page.events.some(({method, params}) => method === "Network.responseReceived" &&
        params.response.url === address + assets + "/services/accounts/client.js" && params.response.fromServiceWorker));
    assert.equal(config.xshell.services.accounts.options.vault.pageUnlock, "page:x-accounts:/pages/preferences/accounts-vault-unlock.js");
    const applicationUrl = new URL(config.app.baseUrl).href, frameworkUrl = address + xshell + "/xshell.js";
    const development = config.app.environment === "Development";
    await verifyAccountsPreferences(page, legacyRealm, applicationUrl, frameworkUrl, development);
    if (development) await verifyAccountsProfileReuse(page, applicationUrl, frameworkUrl);
    for (const file of ["accounts.js", "accounts-detail.js", "accounts-remove.js", "accounts-vault.js", "accounts-vault-unlock.js", "accounts-vault-secret.js",
        "accounts-vault-key.js", "accounts-vault-certificate.js", "accounts-vault-connection.js", "accounts-vault-passkey.js", "accounts-vault-password.js", "shared.js"]) {
        assert.ok(page.events.some(({method, params}) => method === "Network.responseReceived" &&
            params.response.url.split("?")[0] === address + assets + "/pages/preferences/" + file && params.response.fromServiceWorker), file);
    }
}

async function bindAccountsFixture(page, frameworkUrl) {
    // Retrieve the live runtime through Chromium, leaving the application's public Services unchanged.
    const prototype = await page.send("Runtime.evaluate", {
        expression:`import(${JSON.stringify(frameworkUrl)}).then(module => module.default.prototype)`, awaitPromise:true
    });
    const {objects} = await page.send("Runtime.queryObjects", {prototypeObjectId:prototype.result.objectId});
    const result = await page.send("Runtime.callFunctionOn", {objectId:objects.objectId, returnByValue:true,
        functionDeclaration:`function () {
            const services = this.find(instance => instance._servicesInitialized)._services;
            globalThis.accountsFixture = {services, accounts:services.resolve("accounts")};
            return true;
        }`});
    assert.equal(result.exceptionDetails, undefined, result.exceptionDetails?.exception?.description);
}

async function observeSecretEditorReads(page, accountId) {
    // Wrap handles while the editor opens and delay delivery of a real worker metadata result.
    await page.evaluate(`(() => {
        const {accounts, services} = accountsFixture, get = accounts.get.bind(accounts);
        const observation = globalThis.editorReads = {count:0};
        const bus = services.resolve("bus");
        const add = bus.addEventListener.bind(bus), remove = bus.removeEventListener.bind(bus);
        const listeners = new Set();
        observation.listeners = listeners;
        bus.addEventListener = (name, listener) => {
            if (name === "accounts:resources-changed") listeners.add(listener);
            add(name, listener);
        };
        bus.removeEventListener = (name, listener) => {
            listeners.delete(listener);
            remove(name, listener);
        };
        observation.restore = () => {
            delete bus.addEventListener;
            delete bus.removeEventListener;
        };
        observation.finishOpening = () => delete accounts.get;
        accounts.get = async id => {
            if (id !== ${JSON.stringify(accountId)}) return get(id);
            const owner = await get(id);
            return {...owner, secrets:{...owner.secrets, async list(options) {
                observation.count++;
                const gate = observation.next;
                observation.next = null;
                const records = await owner.secrets.list(options);
                if (gate) {
                    gate.signal = options.signal;
                    await gate.promise;
                    gate.released = true;
                }
                return records;
            }}};
        };
    })()`);
}

async function holdSecretEditorRead(page) {
    await page.evaluate("editorReads.next = editorReads.gate = Promise.withResolvers(); true");
}

async function verifyAccountsPreferences(page, realm, applicationUrl, frameworkUrl, verifyExpiration) {
    // Exercise rendered forms, menus and dialogs in both hosted environments.
    const {match, field, button, click, set, expand, timeout, openMenu, menu, close, fillIdentityClaims, pickManual} = identityPreferencesControls(page);
    const list = "preferences/accounts.js", detail = "preferences/accounts-detail.js", manager = "preferences/accounts-vault.js";
    const editor = kind => "preferences/accounts-vault-" + kind + ".js";
    const password = "native Accounts Preferences password", replacement = "replacement Accounts Preferences password";
    const service = "accountsFixture.accounts";
    const status = value => timeout(`${service}.vault.status === ${JSON.stringify(value)}`, "Expected Accounts Vault status " + value);
    const yes = () => click("Yes", "pages/dialog-confirm.js");
    const unlock = async (parent, password, account) => {
        await click("Unlock vault", parent);
        if (account) {
            // Protected reads must join the explicit Preferences prompt.
            await page.evaluate(`${account}.then(owner => {
                globalThis.concurrentAccountsReads = Promise.all([owner.secrets.list(), owner.keys.list()]);
                return true;
            })`);
        }
        await set("Master password", password, editor("unlock"));
        assert.equal(await page.evaluate('document.querySelectorAll(\'x-page[layout="dialog"][src*="/preferences/accounts-vault-unlock.js"]\').length'), 1);
        await click("Unlock", editor("unlock"));
        await status("unlocked");
        if (account) assert.deepEqual(await page.evaluate("concurrentAccountsReads"), [[], []]);
    };
    const closed = scope => timeout(`!${match(`x-page[src*="/${scope}"]`)}`, "The " + scope + " editor did not close");

    await openMenu("Default");
    await openMenu("Manage preferences");
    await timeout(menu("Identities") + " && " + menu("Vault"), "Legacy Preferences entries disappeared");
    const accountsMenu = match('x-menuitem[label="Accounts"]');
    await timeout(accountsMenu, "Accounts Preferences entry disappeared");
    assert.equal(await page.evaluate(`${accountsMenu}.getRootNode().querySelectorAll('x-menuitem[label="Accounts"]').length`), 1);
    assert.equal(await page.evaluate(`Boolean(${menu("Accounts Vault")})`), false);

    // Let the Vault render while the metadata read is held, and keep it visible when that read fails.
    await openMenu("Identities");
    await timeout(match('x-listview[aria-label="Identities"]', "preferences/identities.js"), "Legacy Identities stopped rendering");
    await page.evaluate(`(() => {
        globalThis.inventoryRead = Promise.withResolvers();
        ${service}.list = () => inventoryRead.promise;
    })()`);
    await openMenu("Accounts");
    const vaultHost = match(`x-page[src*="/${list}"] x-tab[label="Vault"] > x-page[ref="vault"][layout="embed"]`);
    const createVault = button("Create vault", manager);
    await timeout(`${vaultHost} && ${createVault} && ${match('x-notice[label="Loading Accounts"]', list)}`, "Vault waited for Account metadata");
    await page.evaluate(`globalThis.previousVaultHost = ${vaultHost}; inventoryRead.reject(new Error("Fixture inventory error")); delete ${service}.list`);
    await timeout(`${match('x-notice[label="Unable to load Accounts"]', list)} && ${createVault}`, "The inventory error hid Vault management");
    await openMenu("Identities");
    await timeout("!previousVaultHost.isConnected && !previousVaultHost.page", "Leaving Accounts did not unload its embedded Vault Page");

    // Fail the Vault connection on the next mount while reading the real Account inventory.
    await page.evaluate(`Object.defineProperty(${service}, "vault", {configurable:true, value:Object.create(${service}.vault, {
        ready:{value:async () => { throw new Error("Fixture Vault connection error"); }}
    })})`);
    await openMenu("Accounts");
    await timeout(`${match('x-notice[type="error"][label="Accounts Vault"]', manager)} && ${match('x-listview-item[label="cookbook-work"]', list)}`,
        "A Vault connection error hid Account metadata");
    await openMenu("Identities");
    await timeout(match('x-listview[aria-label="Identities"]', "preferences/identities.js"), "Legacy Identities stopped rendering");
    await page.evaluate(`delete ${service}.vault`);
    await openMenu("Accounts");
    const tabs = match('x-tabs:has(> x-tab[label="Accounts"]):has(> x-tab[label="Vault"])', list);
    await timeout(`${createVault} && ${vaultHost}?.closest("x-tabs") === ${tabs}`, "Vault did not render in the Accounts tabs");
    const selectTab = async label => {
        const anchor = `[...(${tabs}?.shadowRoot?.querySelectorAll("nav a") ?? [])].find(item => item.textContent.trim() === ${JSON.stringify(label)})`;
        await timeout(anchor, "Missing Accounts Preferences tab " + label);
        await page.evaluate(`${anchor}.click()`);
    };
    const inventory = match('x-listview[aria-label="Accounts"]', list);
    await page.evaluate(`globalThis.accountsInventory = ${inventory}`);
    await selectTab("Vault");
    await click("Create vault", manager);
    await set("Master password", password, editor("unlock"));
    await set("Confirm master password", password, editor("unlock"));
    await click("Create vault", editor("unlock"));
    await status("unlocked");
    const unlockDialog = match(`x-page[src*="/${editor("unlock")}"][layout="dialog"]`);
    const skipPasskey = button("Not now", editor("unlock"));
    await timeout(`!${unlockDialog} || ${skipPasskey}`, "The Vault setup dialog did not finish");
    if (await page.evaluate(`Boolean(${skipPasskey})`)) await click("Not now", editor("unlock"));
    await closed(editor("unlock"));
    await set("Session duration", "120", manager);
    await timeout(`${service}.vault.sessionMinutes === 120`, "The embedded Vault did not save session duration");
    await timeout(`${button("Lock", manager)}?.checkVisibility()`, "The embedded Vault toolbar was hidden");
    await click("Lock", manager);
    await status("locked");

    // Create a manual Account and edit its metadata without authenticating.
    await timeout(match('x-listview-item[label="cookbook-work"]', list), "Account inventory did not render while locked");
    assert.equal(await page.evaluate(`accountsInventory === ${inventory}`), true, "Authentication replaced the Account inventory");
    const workspace = match('x-page[layout="stack"][src*="/pages/workspace.js?menu-name=preferences"]');
    await page.evaluate(`(${workspace}.close(), true)`);
    await closed("pages/workspace.js");
    assert.equal(await page.evaluate(`new Promise(resolve => {
        const accounts = ${service}, bus = accountsFixture.services.resolve("bus");
        const list = accounts.list.bind(accounts);
        let reads = 0;
        accounts.list = () => { reads++; return list(); };
        const verify = () => {
            bus.removeEventListener("accounts:changed", verify);
            delete accounts.list;
            resolve(reads);
        };
        bus.addEventListener("accounts:changed", verify);
        bus.emit("accounts:changed", {});
    })`), 0, "Closing Preferences left an Account inventory listener active");
    await openMenu("Default");
    await openMenu("Manage preferences");
    await openMenu("Accounts");
    await click("Add Account", list, 'x-listview-head x-button[tooltip="Add Account"]');
    if (await page.evaluate(`${service}.listProviders().length > 1`)) await pickManual();
    await set("Name", "preferences-owner", detail);
    await set("Issuer", "Preferences fixture issuer", detail);
    await fillIdentityClaims(detail);
    await click("Save", detail);
    const lookup = name => `${service}.getByName(${JSON.stringify(name)})`;
    await timeout(`${lookup("preferences-owner")}.then(Boolean)`, "The form did not create its Account");
    const id = await page.evaluate(`${lookup("preferences-owner")}.then(account => account.id)`);
    const custom = await page.evaluate(`${lookup("configured")}.then(account => account.id)`);
    const other = await page.evaluate(`${lookup("cookbook-work")}.then(account => account.id)`);
    const account = `${service}.get(${JSON.stringify(id)})`;
    const edit = accountId => click("Edit Account", list, `x-button[icon="x-edit"][data-id="${accountId}"]`);
    await edit(custom);
    await timeout(match('x-notice[label="Read-only Account"]', detail), "Configured Account did not open read-only");
    assert.equal(await page.evaluate(`Boolean(${match('x-button[label="Save"]', detail)})`), false);
    await click("Close", detail);
    await closed(detail);
    // Simulate deployment removing a Provider registration while leaving real published records in IndexedDB.
    await page.evaluate(`(() => {
        const accounts = ${service}, list = accounts.listProviders.bind(accounts);
        accounts.listProviders = () => list().filter(provider => provider.id !== "deployed");
    })()`);
    await openMenu("Identities");
    await timeout(match('x-listview[aria-label="Identities"]', "preferences/identities.js"), "Legacy Identities stopped rendering");
    await openMenu("Accounts");
    await timeout(match('x-listview-item[label="configured"]', list) + '?.textContent.includes("deployed (unavailable)")',
        "The Account disappeared when its Provider was unavailable");
    await edit(custom);
    await timeout(match('x-notice[label="Read-only Account"][message*="unavailable"]', detail), "Unavailable Provider status was hidden");
    await click("Close", detail);
    await closed(detail);
    await page.evaluate(`delete ${service}.listProviders`);
    await edit(id);
    await timeout(field("Name", detail) + "?.hasAttribute('disabled')", "The Account name was editable");
    await expand("Advanced", detail);
    await set("Label", "Preferences label", detail);
    await timeout(field("Label", detail) + '?.value === "Preferences label"', "The label field did not accept the edit");
    await click("Save", detail);
    await timeout(`${account}.then(owner => owner.getInfo()).then(info => info.label === "Preferences label")`, "Metadata was not saved");
    await closed(detail);
    await status("locked");
    await edit(id);
    await unlock(detail, password, account);

    // Give a different owner the same Secret name, then operate through the selected Account's Pages.
    const writeSecret = (tab, id, value) => tab.evaluate(`${service}.manage(${JSON.stringify(id)},
        {edit:{collection:"secrets", method:"set", args:["token", ${JSON.stringify(value)}]}})`);
    await writeSecret(page, other, "other Account");
    const resources = [["secret","token","secrets"], ["key","signature","keys"], ["certificate","original","certificates"],
        ["connection","endpoint","connections"]];
    const resource = (collection, name) => `${account}.then(owner => owner.${collection}.getInfo(${JSON.stringify(name)}))`;
    for (const [kind, name, collection] of resources) {
        const scope = editor(kind), record = resource(collection, name);
        await click("Add " + kind, detail, `x-button[tooltip="Add ${kind}"]`);
        await set("Name", name, scope);
        assert.equal(await page.evaluate(`Boolean(${field("Account", scope)})`), false, "The create form displayed the Account field");
        if (kind === "secret") {
            await set("Type", "json", scope);
            await set("JSON value", "null", scope);
        }
        if (kind === "certificate") {
            const file = match('input[type="file"]', scope);
            await timeout(file, "Missing Certificate file picker");
            await page.evaluate(`(() => {
                const picker = ${file}, transfer = new DataTransfer();
                transfer.items.add(new File([Uint8Array.of(48, 1, 0)], "fixture.pem"));
                picker.files = transfer.files;
                picker.dispatchEvent(new Event("change", {bubbles:true}));
            })()`);
        }
        if (kind === "connection") {
            await set("Realm URL", realm, scope);
            await set("Provider", "httpBasic", scope);
            await set("Username", "package-test", scope);
            await set("Password", "synthetic", scope);
            await expand("Advanced", scope);
            await set("Test URL", new URL("/outside", realm).href, scope);
            await click("Test", scope);
            await timeout(match('x-notice[type="error"][message*="within the Connection"]', scope), "Connection test accepted a different realm");
            await set("Test URL", realm + "items", scope);
            await click("Test", scope);
            await timeout(match('x-notice[type="success"][message*="HTTP 200"]', scope), "Connection draft did not test successfully");
        }
        await click("Save", scope);
        await timeout(record, "The form did not create " + kind);
        await closed(scope);
        const info = await page.evaluate(record);
        assert.equal(info.accountId, id);
        await click("Edit " + kind, detail, `x-button[tooltip="Edit"][data-id="${info.id}"]`);
        if (kind === "secret") await timeout(field("JSON value", scope) + '?.value === "null"', "The saved JSON null was not rendered");
        await expand("Advanced", scope);
        await set("Label", "Updated " + kind, scope);
        assert.equal(await page.evaluate(`Boolean(${field("Account", scope)})`), false, "The edit form displayed the Account field");
        if (kind === "secret") await set("JSON value", '{"changed":true}', scope);
        if (kind === "connection") {
            assert.equal(await page.evaluate(`Boolean(${field("Password", scope)})`), false);
            await set("Provider configuration", "replace", scope);
            await set("Username", "package-test", scope);
            await set("Password", "synthetic", scope);
        }
        await click("Save", scope);
        await timeout(`${record}.then(info => info?.label === "Updated ${kind}")`, "Resource editing did not commit");
        await closed(scope);
    }
    assert.deepEqual(await page.evaluate(`Promise.all([${account}.then(owner => owner.secrets.get("token")),
        ${lookup("cookbook-work")}.then(owner => owner.secrets.get("token"))])`), [{changed:true}, "other Account"]);

    // A real second tab changes Accounts and resource records through the manual Provider.
    const peer = await page.createPage();
    await peer.send("Page.navigate", {url:applicationUrl});
    await waitForPage(peer, home);
    await bindAccountsFixture(peer, frameworkUrl);
    await page.send("Page.bringToFront");
    await peer.evaluate(`${service}.manage(${JSON.stringify(id)}, {edit:{method:"update", args:[{label:"Changed in peer"}]}})`);
    await expand("Advanced", detail);
    await timeout(field("Label", detail) + '?.value === "Changed in peer"', "Cross-tab Account metadata did not refresh");
    const secretScope = editor("secret");
    const peerWrite = (collection, method, ...args) =>
        peer.evaluate(`${service}.manage(${JSON.stringify(id)}, {edit:${JSON.stringify({collection, method, args})}})`);
    const openResource = async (kind, collection, name) => {
        const info = await page.evaluate(resource(collection, name));
        await click("Edit " + kind, detail, `x-button[tooltip="Edit"][data-id="${info.id}"]`);
        await timeout(button("Save", editor(kind)), "The " + kind + " editor did not open");
        return info;
    };
    const retired = async (kind, message) => {
        const scope = editor(kind);
        await timeout(match(`x-notice[message*="${message}"]`, scope), "The " + kind + " editor did not retire");
        for (const label of ["Save", "Test", "Remove " + kind]) assert.equal(await page.evaluate(`Boolean(${button(label, scope)})`), false);
    };
    const closeEditor = async kind => {
        await click("Close", editor(kind));
        await closed(editor(kind));
    };
    const delivered = async predicate => timeout(`resourceEvents.some(detail => ${predicate})`, "The resource event did not reach the editor tab");
    const resetEvents = () => page.evaluate("resourceEvents.length = 0");
    await page.evaluate(`globalThis.resourceEvents = [];
        accountsFixture.services.resolve("bus").addEventListener("accounts:resources-changed", event => resourceEvents.push(event.detail));`);

    await observeSecretEditorReads(page, id);
    const secret = await openResource("secret", "secrets", "token");
    await page.evaluate("editorReads.finishOpening()");
    await set("JSON value", "false", secretScope);
    await resetEvents();
    await writeSecret(peer, other, "unrelated Account edit");
    await peerWrite("keys", "update", "signature", {label:"Peer key label"});
    await delivered(`detail.accountId === ${JSON.stringify(other)}`);
    await delivered('detail.kind === "key"');
    assert.deepEqual(await page.evaluate(`[editorReads.count, ${field("JSON value", secretScope)}.value]`), [1, "false"]);

    // Delay a same-kind snapshot, then release it only after a newer revision has retired the editor.
    await holdSecretEditorRead(page);
    await peerWrite("secrets", "set", "pulse", true);
    await timeout("editorReads.gate.signal", "The first metadata response was not held");
    await writeSecret(peer, id, 123);
    await retired("secret", "changed or was replaced");
    await page.evaluate("editorReads.gate.resolve()");
    await timeout("editorReads.gate.released", "The obsolete metadata lookup did not finish");
    assert.deepEqual(await page.evaluate(`[editorReads.gate.signal.aborted, editorReads.listeners.size, Boolean(${field("JSON value", secretScope)})]`),
        [true, 0, false]);
    assert.equal(await page.evaluate(`${account}.then(owner => owner.secrets.get("token"))`), 123);
    assert.equal(await page.evaluate(`${service}.manage(${JSON.stringify(id)}, {edit:{collection:"secrets", method:"set",
        args:["token", false, {expectedId:${JSON.stringify(secret.id)}, expectedRevision:${secret.revision}}]}}).catch(error => error.code)`),
        "vault-resource-conflict");
    await closeEditor("secret");
    await page.evaluate("editorReads.restore()");

    // Removal clears the decrypted form, and a same-name replacement cannot revive it.
    await openResource("secret", "secrets", "token");
    await page.evaluate(`globalThis.retiredSecretField = ${field("JSON value", secretScope)}; true`);
    await peerWrite("secrets", "remove", "token");
    await retired("secret", "removed or replaced");
    await writeSecret(peer, id, 123);
    assert.notEqual((await page.evaluate(resource("secrets", "token"))).id, secret.id);
    await retired("secret", "removed or replaced");
    assert.deepEqual(await page.evaluate(`[Boolean(${field("JSON value", secretScope)}), retiredSecretField.value]`), [false, ""]);
    await closeEditor("secret");

    await openResource("key", "keys", "signature");
    await peerWrite("keys", "update", "signature", {description:"Peer changed signing metadata"});
    await retired("key", "changed or was replaced");
    await closeEditor("key");
    await openResource("certificate", "certificates", "original");
    await peerWrite("certificates", "remove", "original");
    await retired("certificate", "removed or replaced");
    await closeEditor("certificate");
    const connection = await openResource("connection", "connections", "endpoint");
    await set("Provider configuration", "replace", editor("connection"));
    await set("Password", "unsaved draft", editor("connection"));
    await peerWrite("connections", "update", "endpoint", {authInfo:{username:"package-test", password:"replacement"}});
    await retired("connection", "changed or was replaced");
    assert.equal(await page.evaluate(`Boolean(${field("Password", editor("connection"))})`), false);
    assert.equal(await page.evaluate(`${service}.manage(${JSON.stringify(id)}, {edit:{collection:"connections", method:"update",
        args:["endpoint", {authInfo:{username:"package-test", password:"unsaved draft"}},
            {expectedId:${JSON.stringify(connection.id)}, expectedRevision:${connection.revision}}]}}).catch(error => error.code)`),
        "vault-resource-conflict");
    await closeEditor("connection");

    // Closing a Page and locking a live session both cancel pending protected metadata reads.
    for (const lock of [false, true]) {
        await observeSecretEditorReads(page, id);
        await openResource("secret", "secrets", "token");
        await page.evaluate("editorReads.finishOpening()");
        await holdSecretEditorRead(page);
        await peerWrite("secrets", "set", "pulse", lock);
        await timeout("editorReads.gate.signal", "No metadata lookup was pending");
        if (lock) {
            if (verifyExpiration) await peer.evaluate(`${service}.vault.setSessionMinutes(1)`);
            await peer.evaluate(`${service}.vault.lock()`);
            await timeout(`!${field("JSON value", secretScope)}`, "The Secret remained visible after Vault lock");
            await closeEditor("secret");
        } else {
            await click("Cancel", secretScope);
            await closed(secretScope);
        }
        await page.evaluate("editorReads.gate.resolve()");
        await timeout("editorReads.gate.released", "The retired metadata lookup did not finish");
        assert.deepEqual(await page.evaluate("[editorReads.gate.signal.aborted, editorReads.listeners.size]"), [true, 0]);
        await page.evaluate("editorReads.restore()");
    }
    await page.browserCommand("Target.closeTarget", {targetId:peer.targetId});
    await unlock(detail, password);
    if (verifyExpiration) {
        // Let the worker's real one-minute timer expire while the decrypted editor is open.
        await openResource("secret", "secrets", "token");
        await timeout(field("JSON value", editor("secret")) + '?.value === "123"', "The Secret did not reload with its latest value");
        const remaining = await page.evaluate(`Date.parse(${service}.vault.sessionExpiresAt) - Date.now()`);
        assert.ok(remaining > 0 && remaining <= 60000);
        await delay(remaining);
        await status("locked");
        await timeout(`!${field("JSON value", editor("secret"))}`, "The Secret remained visible after session expiry");
        await click("Close", editor("secret"));
        await unlock(detail, password);
        await page.evaluate(`${service}.vault.setSessionMinutes(60)`);
    }

    for (const [kind, name, collection] of resources) {
        const record = resource(collection, name);
        const info = await page.evaluate(record);
        if (!info) continue;
        const {id:resourceId} = info;
        await click("Remove " + kind, detail, `x-button[tooltip="Remove"][data-id="${resourceId}"]`);
        await yes();
        await timeout(`${record}.then(info => !info)`, "The confirmed resource was not removed");
    }
    await page.evaluate(`${service}.manage(${JSON.stringify(id)}, {edit:{collection:"secrets", method:"remove", args:["pulse"]}})`);
    await click("Cancel", detail);
    const removal = "preferences/accounts-remove.js";
    const remove = accountId => click("Remove Account", list, `x-button[tooltip="Remove"][data-id="${accountId}"]`);
    await remove(id);
    await click("Cancel", removal);
    await closed(removal);
    assert.equal(await page.evaluate(`${service}.has(${JSON.stringify(id)})`), true);
    await remove(id);
    await click("Remove", removal);
    await timeout(`${account}.then(owner => !owner)`, "Resource-free removal did not commit");
    await remove(other);
    await click("Remove", removal);
    await timeout(match('x-notice[message*="owns resources"]', list), "Restricted removal did not warn about owned resources");
    await remove(other);
    const cascade = field("Remove all associated Vault resources", removal) + '?.shadowRoot?.querySelector(\'input[type="checkbox"]\')';
    await timeout(cascade, "Missing cascade option");
    await page.evaluate(`(${cascade}).click()`);
    await click("Remove", removal);
    await timeout(`${service}.has(${JSON.stringify(other)}).then(found => !found)`, "Cascade removal did not commit");

    // Open the authentication editors, then confirm Vault reset preserves the inventory.
    await timeout(`Boolean(${vaultHost})`, "Accounts Vault did not remain embedded after closing the Account editor");
    await selectTab("Vault");
    await page.send("WebAuthn.enable");
    const {authenticatorId} = await page.send("WebAuthn.addVirtualAuthenticator", {options:{protocol:"ctap2", ctap2Version:"ctap2_1",
        transport:"internal", hasResidentKey:true, hasUserVerification:true, isUserVerified:true, automaticPresenceSimulation:true, hasPrf:true}});
    await click("Add passkey", manager, 'x-button[tooltip="Add passkey"]');
    await set("ID", "test-device", editor("passkey"));
    await set("Master password", password, editor("passkey"));
    await click("Add passkey", editor("passkey"));
    await closed(editor("passkey"));
    await click("Edit test passkey", manager, 'x-button[tooltip="Edit"][data-id="test-device"]');
    await expand("Advanced", editor("passkey"));
    await set("Label", "Test passkey", editor("passkey"));
    await click("Save", editor("passkey"));
    await closed(editor("passkey"));
    await timeout(match('x-listview-item[label="test-device"][description="Test passkey"]', manager), "The passkey label did not refresh");
    await click("Lock", manager);
    await status("locked");
    await click("Unlock vault", manager);
    await timeout(field("Method", editor("unlock")) + '?.value === "passkey:test-device"', "The registered passkey was unavailable");
    await click("Unlock", editor("unlock"));
    await status("unlocked");
    await closed(editor("unlock"));

    // Hold a genuine registration list across unlock and relock, then open a fresh prompt.
    await click("Lock", manager);
    await status("locked");
    await page.evaluate(`(() => {
        const accounts = ${service}, vault = accounts.vault;
        const gate = globalThis.passkeyDiscovery = Promise.withResolvers();
        Object.defineProperty(accounts, "vault", {configurable:true, value:Object.create(vault, {passkeys:{value:{
            ...vault.passkeys, async list() {
                const records = await vault.passkeys.list();
                gate.captured = true;
                await gate.promise;
                gate.released = true;
                return records;
            }
        }}})});
    })()`);
    await click("Unlock vault", manager);
    await timeout("passkeyDiscovery.captured", "The registration lookup was not held");
    await timeout(field("Master password", editor("unlock")), "Password unlocking waited for Passkey discovery");
    await page.evaluate(`delete ${service}.vault; ${service}.vault.unlock({password:${JSON.stringify(password)}})`);
    await closed(editor("unlock"));
    await click("Lock", manager);
    await status("locked");
    await page.evaluate("passkeyDiscovery.resolve()");
    await timeout("passkeyDiscovery.released", "The obsolete Passkey discovery did not finish");
    await closed(editor("unlock"));

    // Damage a real persisted registration and keep the original only for test cleanup.
    await page.evaluate(`(() => {
        globalThis.passkeyFixture = mode => new Promise((resolve, reject) => {
            const request = indexedDB.open(accountsFixture.database);
            request.onerror = () => reject(request.error);
            request.onsuccess = () => {
                const db = request.result;
                const tx = db.transaction("passkeys", mode === "verify" ? "readonly" : "readwrite");
                const store = tx.objectStore("passkeys"), read = store.get("test-device");
                let damaged = false;
                read.onsuccess = () => {
                    if (mode === "damage") {
                        passkeyFixture.original = read.result;
                        store.put({...read.result, version:0, label:"private fixture diagnostic"});
                    } else if (mode === "restore") store.put(passkeyFixture.original);
                    else damaged = read.result?.version === 0;
                };
                tx.oncomplete = () => { db.close(); resolve(damaged); };
                tx.onabort = () => { db.close(); reject(tx.error); };
            };
        });
        return passkeyFixture("damage");
    })()`);
    assert.match(await page.evaluate(`${service}.vault.passkeys.list().then(() => "", error => error.message)`), /damaged/i);
    await click("Unlock vault", manager);
    const warning = match('x-notice[type="warning"][label="Passkeys unavailable"]', editor("unlock"));
    await timeout(warning, "The damaged registration did not produce a warning");
    assert.equal(await page.evaluate(`${warning}.message`), "Unable to list Passkeys. You can still unlock with your master password.");
    await set("Master password", "incorrect fixture password", editor("unlock"));
    await click("Unlock", editor("unlock"));
    await timeout(match('x-notice[type="error"][label="Vault authentication"]', editor("unlock")), "A password failure was hidden");
    await set("Master password", password, editor("unlock"));
    await click("Unlock", editor("unlock"));
    await status("unlocked");
    await closed(editor("unlock"));
    assert.equal(await page.evaluate('passkeyFixture("verify")'), true);
    await page.evaluate('passkeyFixture("restore")');
    await click("Lock", manager);
    await status("locked");
    await click("Unlock vault", manager);
    await timeout(field("Method", editor("unlock")) + '?.value === "passkey:test-device"', "Passkey-first selection was lost");
    await click("Unlock", editor("unlock"));
    await status("unlocked");
    await closed(editor("unlock"));
    await click("Remove test passkey", manager, 'x-button[tooltip="Remove"][data-id="test-device"]');
    await yes();
    await timeout(`${service}.vault.passkeys.list().then(items => items.length === 0)`, "The passkey registration was not removed");
    await page.send("WebAuthn.removeVirtualAuthenticator", {authenticatorId});
    await click("Change master password", manager);
    await set("Current password", password, editor("password"));
    await set("New password", replacement, editor("password"));
    await set("Confirm new password", replacement, editor("password"));
    await click("Change password", editor("password"));
    await status("locked");
    await closed(editor("password"));
    await unlock(manager, replacement);
    await click("Reset vault", manager);
    await yes();
    await status("uninitialized");
    assert.equal(await page.evaluate(`${service}.has(${JSON.stringify(custom)})`), true);
    assert.equal(await page.evaluate(`Boolean(${button("Reset all Accounts", manager)})`), false);
    assert.equal(await page.evaluate(`${service}.generationSignal.aborted`), false);
    await timeout(`Boolean(${match('x-listview-item[label="configured"]', list)})`, "Vault reset hid the Account inventory");
    await openMenu("Vault");
    await timeout(field("Status", "preferences/vault.js") + '?.textContent.includes("Unlocked")', "Resetting Accounts affected the legacy Vault");
    await page.evaluate('accountsFixture.services.resolve("navigation").navigate({href:"page:x-accounts:/pages/preferences/accounts-vault.js", open:"stack"})');
    await timeout(`Boolean(${match('body > x-page[layout="stack"][src*="/preferences/accounts-vault.js"]')})`, "The standalone Accounts Vault Page did not open");
    await timeout(`${button("Reset vault", manager)}?.checkVisibility()`, "The standalone Accounts Vault Page did not render");
    assert.equal(await page.evaluate(`Boolean(${button("Reset all Accounts", manager)})`), false);
    await close("accounts-vault");
}

async function verifyAccountsProfileReuse(page, applicationUrl, frameworkUrl) {
    // Create an Account through Preferences in one Profile, delete it through Profiles, and inspect the reused ID.
    const profiles = 'accountsFixture.services.resolve("profiles")';
    const id = "accounts-preferences-test", label = "Accounts test Profile";
    const inventory = "preferences/accounts.js";
    const createProfile = () => page.evaluate(`${profiles}.create(${JSON.stringify({id, label})})`);
    const openProfile = async () => {
        const tab = await page.createPage();
        await tab.send("Page.navigate", {url:applicationUrl});
        await waitForPage(tab, home);
        await bindAccountsFixture(tab, frameworkUrl);
        if (await tab.evaluate(`${profiles}.current.id`) !== id) {
            const startedAt = await tab.evaluate("performance.timeOrigin");
            await tab.evaluate(`(void ${profiles}.select(${JSON.stringify(id)}), true)`);
            await waitFor(tab, `performance.timeOrigin !== ${startedAt}`, "Profile selection did not reload");
            await waitForPage(tab, home);
            await bindAccountsFixture(tab, frameworkUrl);
        }
        assert.equal(await tab.evaluate(`${profiles}.current.id`), id);
        await tab.send("Page.bringToFront");
        const controls = identityPreferencesControls(tab);
        await controls.openMenu(label);
        await controls.openMenu("Manage preferences");
        await controls.openMenu("Accounts");
        return {tab, ...controls};
    };

    await createProfile();
    const original = await openProfile();
    await original.click("Add Account", inventory, 'x-listview-head x-button[tooltip="Add Account"]');
    if (await original.tab.evaluate("accountsFixture.accounts.listProviders().length > 1")) await original.pickManual();
    await original.set("Name", "retired-profile-account", "preferences/accounts-detail.js");
    await original.click("Save", "preferences/accounts-detail.js");
    await original.timeout(original.match('x-listview-item[label="retired-profile-account"]', inventory), "Profile Account was not published");
    const owner = await original.tab.evaluate(`(async () => {
        const {accounts} = accountsFixture;
        const account = await accounts.getByName("retired-profile-account");
        await accounts.vault.initialize({password:"Profile retirement fixture password"});
        const edit = (name, value) => accounts.manage(account.id, {edit:{collection:"secrets", method:"set", args:[name,value]}});
        globalThis.writeProfileSecret = edit;
        await edit("token", "transient profile secret");
        return {id:account.id, secretId:(await account.secrets.getInfo("token")).id};
    })()`);
    const detail = "preferences/accounts-detail.js", secret = "preferences/accounts-vault-secret.js";
    await original.click("Edit Account", inventory, `x-button[icon="x-edit"][data-id="${owner.id}"]`);
    const editSecret = original.match(`x-button[tooltip="Edit"][data-id="${owner.secretId}"]`, detail);
    await original.timeout(editSecret, "The Profile Secret row did not load");
    await observeSecretEditorReads(original.tab, owner.id);
    await original.click("Edit secret", detail, `x-button[tooltip="Edit"][data-id="${owner.secretId}"]`);
    await original.timeout(original.field("Secret", secret) + '?.value === "transient profile secret"', "The Profile Secret did not load");
    await original.tab.evaluate("editorReads.finishOpening()");
    await holdSecretEditorRead(original.tab);
    await original.tab.evaluate('writeProfileSecret("pulse", true)');
    await original.timeout("editorReads.gate.signal", "The Profile Secret metadata result was not held");
    // Reset the Vault while the editor is mounted, then remove the Profile after its tab releases admission.
    await original.tab.evaluate("accountsFixture.accounts.vault.reset({confirm:true})");
    assert.equal(await original.tab.evaluate("accountsFixture.accounts.generationSignal.aborted"), false);
    await original.timeout("!" + original.field("Secret", secret), "The retired Profile Secret field did not disappear");
    await original.tab.evaluate("editorReads.gate.resolve()");
    await original.timeout("editorReads.gate.released", "The retired Profile metadata lookup did not finish");
    assert.deepEqual(await original.tab.evaluate(`[editorReads.gate.signal.aborted, editorReads.listeners.size,
        Boolean(${original.field("Secret", secret)})]`), [true, 0, false]);
    await page.browserCommand("Target.closeTarget", {targetId:original.tab.targetId});
    const lockName = await page.evaluate(`import(${JSON.stringify(new URL("utils/storage-names.js", frameworkUrl).href)})
        .then(({profileLifecycleName}) => profileLifecycleName(${JSON.stringify(new URL(applicationUrl).pathname)}, ${JSON.stringify(id)}))`);
    await waitFor(page, `navigator.locks.query().then(({held}) => held.every(lock => lock.name !== ${JSON.stringify(lockName)}))`,
        "The closed Accounts tab did not release its Profile");
    await page.evaluate(`${profiles}.remove(${JSON.stringify(id)})`);
    await createProfile();
    const replacement = await openProfile();
    await replacement.timeout(replacement.match('x-empty[label="No Accounts"]', inventory), "The reused Profile restored the old Accounts");
    assert.deepEqual(await replacement.tab.evaluate("accountsFixture.accounts.list()"), []);
    await page.browserCommand("Target.closeTarget", {targetId:replacement.tab.targetId});
}

async function runHostedCookbook({packed = false} = {}) {
    // Serve live or packed assets with the native host, bootstrap and mapping registry.
    const configPath = join(workspace, "development.json"), prefix = "/apps/dev";
    const filesystemMount = "/api/filesystems/documents";
    const filesystemScenario = scenario === "development-filesystem";
    const tempScenario = scenario === "development-temp" || scenario === "production-temp";
    const accountsScenario = scenario === "accounts";
    const withoutTemp = scenario === "development-without-temp";
    const tempMounts = {default: "/temp", large: "/temp-large"};
    const mixed = scenario === "module-index-integrity";
    const directory = accountsScenario ? accountsSource : mixed || withoutTemp ? join(workspace, "development-resources") : resources;
    const repositories = ["repository/index.json"];
    const productionOrigin = mixed ? origin(repoServer) : localhostOrigin(repoServer);
    if (mixed) {
        // Force one Cookbook dependency to resolve from the packed catalog alongside the dev generations.
        await cp(resources, directory, {recursive: true, filter: path => path !== join(resources, "x-chart")});
        repositories.push(productionOrigin + "/repository/index.json");
    }
    if (withoutTemp) {
        // Serve a minimal application against the real framework and UI module.
        const fixture = join(directory, "app");
        await mkdir(join(fixture, "pages"), {recursive: true});
        await Promise.all(["xshell", "x"].map(id => cp(join(resources, id), join(directory, id), {recursive: true})));
        await writeFile(join(fixture, "index.json"), JSON.stringify({
            type: "module", id: "app", version: "1.0.0", label: "UI fixture", icon: "", copyright: "",
            dependencies: {xshell: "module:xshell:latest", x: "module:x:latest"},
            xshell: {services: {
                areas: {options: {definitions: {main: {menus: {navigation: "home"}}}}},
                menus: {options: {definitions: {home: {scope: "area", items: [
                    {label: "Home", href: "/pages/home.js"},
                    {label: "Shortcut destination", href: "/pages/shortcut.js", shortcut: "Alt+Shift+Y"}
                ]}}}}
            }}
        }));
        await writeFile(join(fixture, "module.js"), `export default class {
            constructor({areas, menus, navigation, shortcuts}) {
                // Observe the real startup hooks before XShell initializes them.
                let navigationReady = false;
                const initNavigation = navigation.init.bind(navigation);
                navigation.init = async () => {
                    await initNavigation();
                    navigationReady = true;
                };
                const initShortcuts = shortcuts.init.bind(shortcuts);
                shortcuts.init = () => {
                    if (!navigationReady || !areas.getCurrentArea()?.home || !menus.getMenu("navigation")) {
                        throw new Error("Shortcuts initialized before Navigation, Areas, and Menus were ready");
                    }
                    initShortcuts();
                    document.documentElement.dataset.shortcutsReady = "true";
                };
            }
        };`);
        await writeFile(join(fixture, "pages/shortcut.js"),
            'export default {meta: {title: "Shortcut destination"}, template: "<p>Area shortcut activated</p>"};');
        await writeFile(join(fixture, "pages/home.js"), `export default {
            meta: {title: "Home"},
            state: {tempAbsent: false, clicked: false},
            template: \`
                <p>Minimal UI fixture</p>
                <p x-if="state.tempAbsent">Temp is absent</p>
                <x-button label="Continue" x-on:click="continue"></x-button>
                <p x-if="state.clicked">Button activated</p>
            \`,
            controller({state, services, contracts}) {
                return {
                    load() {
                        // Check the live registries after Bootstrap has initialized the application.
                        state.tempAbsent = !services.has("temp") && !contracts.getContractById("temp");
                    },
                    continue() {
                        // Confirm the real UI control delivers its event to the Page.
                        state.clicked = true;
                    }
                };
            }
        };`);
    }
    const chartApp = {handler:"DProjects.XShell.Middlewares.AppMiddleware",
        options:{root:withoutTemp ? "module:app:1.0.0" : `module:x-demo:${expected.get("x-demo").Version}`, repositories,
            params:{integration:"hosted + JSON"}, xshell:withoutTemp ? {} : {services:{logger:{options:{provider:"console"}},
                ...(accountsScenario && {accounts:{options:{
                    vault:{pageManager:"page:x-demo:/pages/90-advanced/11-accounts.js"},
                    providers:{deployed:{label:"Deployment fixture", implementation:"esm:x-demo:/providers/accounts-test.js", options:{label:"Deployed Provider"}}}
                }}})},
                resolver:{component:{"x:x-{name}":{cache:false}}, object:{"x-demo:/{path}":{cache:true}}}},
            contentSecurityPolicy:"default-src 'self'; style-src 'self'; img-src 'self' data: blob:; " +
                "connect-src 'self' " + productionOrigin + "; object-src 'none'; base-uri 'self'; frame-src 'self' blob:"}};
    await writeFile(configPath, JSON.stringify({
        server:{environment:packed ? "Production" : "Development"},
        endpoints:withoutTemp ? [] : [
            {path:tempMounts.default, handler:"DProjects.XShell.Endpoints.TempEndpoint", options:{directory:"./temp",
                ...(tempScenario ? {fileSizeLimit:16 * 1024 * 1024, partSizeLimit:65536} : {})}},
            ...(tempScenario ? [{path:tempMounts.large, handler:"DProjects.XShell.Endpoints.TempEndpoint",
                options:{name:"large", directory:"./temp-large", fileSizeLimit:80, partSizeLimit:5}}] : []),
            ...(filesystemScenario ? [{path:filesystemMount, handler:"DProjects.XShell.Endpoints.FilesystemEndpoint", openApi:true,
                options:{filesystemUrl:"mem:", mode:"readWrite"}}] : [])
        ],
        middlewares:[
            {path:"/repository", handler:packed ? "DProjects.XShell.Middlewares.StaticFilesMiddleware" : "DProjects.XShell.Middlewares.DevRepositoryMiddleware",
                options:{directory:packed ? repository : directory}},
            ...(scenario === "charts" ? [{path:prefix, ...chartApp}] : []),
            {path:"/", ...chartApp}
        ]
    }));
    const host = spawn("dotnet", [assembly, "server", "--config", configPath], {windowsHide:true,
        env:{...process.env, ASPNETCORE_URLS: packed ? "https://127.0.0.1:0" : "http://127.0.0.1:0",
            ASPNETCORE_Kestrel__Certificates__Default__Path:certPath, ASPNETCORE_Kestrel__Certificates__Default__KeyPath:keyPath},
        stdio:["ignore", "pipe", "pipe"]});
    const stopped = once(host, "close");
    let output = "";
    host.stdout.setEncoding("utf8").on("data", chunk => { output += chunk; });
    host.stderr.setEncoding("utf8").on("data", chunk => { output += chunk; });
    try {
        let address;
        for (let attempt = 0; attempt < 100 && !address && host.exitCode === null; attempt++) {
            await delay(50);
            address = output.match(/Now listening on: (https?:\/\/127\.0\.0\.1:\d+)/)?.[1];
        }
        assert.ok(address, output);
        if (accountsScenario) address = address.replace("127.0.0.1", "localhost");
        if (mixed) developmentOrigin = address;
        await withChromiumPage(join(workspace, "profile-development"), async page => {
            await page.send("Page.navigate", {url:address + "/"});
            await waitForPage(page, withoutTemp ? "Minimal UI fixture" : home).catch(error => {
                if (withoutTemp) assertBrowserHealthy(page);
                throw error;
            });
            const config = await effectiveConfig(page);
            assert.equal(config.app.environment, packed ? "Production" : "Development");
            assert.equal(config.app.params.integration, "hosted + JSON");
            if (!withoutTemp) assert.equal(config.xshell.services.logger.options.provider, "console");
            assert.equal(config.app.repositories[0].url, address + "/repository/index.json");
            assert.ok(!page.events.some(event => event.method === "Network.requestWillBeSent" && event.params.request.url === address + "/index.json"));
            assertPhysicalBootstrap(page, config);
            if (withoutTemp) {
                assert.deepEqual(Object.keys(config.modules), ["x", "app"]);
                const xAssets = config.modules.x.assets.path;
                assert.match(xAssets, /\.dev$/);
                assert.equal(config.xshell.services.shortcuts.implementation, xAssets + "/services/shortcuts.js");
                assert.equal(config.xshell.resolver.contract.shortcuts.moduleId, "x");
                assert.equal(config.xshell.services.dialog.implementation, xAssets + "/services/dialog.js");
                await verifyTimer(page, config);
                await verifyDialog(page, config);
                await waitFor(page, `(${domMatches})("p", "Temp is absent")`, "The runtime registered Temp or discovered its contract");
                const button = `(${phase6Element})('x-button[label="Continue"]')?.shadowRoot?.querySelector("button")`;
                await waitFor(page, `Boolean(${button})`, "The button did not render");
                await page.evaluate(`(${button}).click(); true`);
                await waitFor(page, `(${domMatches})("p", "Button activated")`, "The button click did not update the Page");
                assert.equal(await page.evaluate("document.documentElement.dataset.shortcutsReady"), "true");
                // Use the document's default focus to exercise the active Area's menu binding.
                await page.evaluate("document.activeElement?.blur(); true");
                for (const type of ["keyDown", "keyUp"]) {
                    await page.send("Input.dispatchKeyEvent", {type, key: "Y", code: "KeyY", modifiers: 9, windowsVirtualKeyCode: 89});
                }
                await waitForPage(page, "Area shortcut activated");
                assertBrowserHealthy(page);
                console.log("Verified the x module starts and renders an interactive button without Temp");
                return;
            }
            if (tempScenario || filesystemScenario) await verifyResolverDefaults(page, address, config);
            if (tempScenario) {
                if (packed) assert.ok((await activeModuleAssets(page, config)).xshell.hash);
                else assert.match(config.xshell.assets.path, /\.dev$/);
                const tempAssets = config.modules["x-temp"].assets.path;
                assert.equal(config.xshell.services.temp.implementation, tempAssets + "/services/temp.js");
                assert.equal(config.xshell.resolver.contract.temp.moduleId, "x-temp");
                await verifyTempProviders(page, address + config.xshell.assets.path + "/xshell.js", tempAssets, tempMounts);
                assertBrowserHealthy(page);
                console.log(packed ? "Verified named Temp providers in the packed Cookbook" : "Verified named Temp providers in the development Cookbook");
                return;
            }
            if (accountsScenario) {
                assert.match(config.modules["x-accounts"].assets.path, packed ? /\.[0-9a-f]{64}$/ : /\.dev$/);
                await verifyAccountsCookbook(page, address, config);
                assertBrowserHealthy(page);
                return;
            }
            assert.match(config.xshell.assets.path, /\.dev$/);
            const active = await activeModuleAssets(page, config);
            assert.deepEqual(Object.keys(active.xshell), ["url"]);
            assert.deepEqual(Object.keys(active["x-demo"]), ["url"]);

            if (filesystemScenario) {
                // Exercise the HTTP provider loaded through the development bootstrap against the native filesystem endpoint.
                await bindAccountsFixture(page, address + config.xshell.assets.path + "/xshell.js");
                const hosted = await page.evaluate(`(async () => {
                    const mount = ${JSON.stringify(filesystemMount)};
                    const filesystem = await accountsFixture.services.resolve("filesystems").open(new URL(mount, location.origin).href);
                    await filesystem.saveFile("/cookbook.txt", "Development Cookbook");
                    const contents = await new Response(await filesystem.loadReadStream("/cookbook.txt")).text();
                    await filesystem.deleteFile("/cookbook.txt");
                    const document = await (await fetch(mount + "/openapi.json")).json();
                    return {contents, server: document.servers[0].url};
                })()`);
                assert.deepEqual(hosted, {contents:"Development Cookbook", server:filesystemMount});
                assertBrowserHealthy(page);
                console.log("Verified the development Cookbook against the filesystem endpoint");
                return;
            }

            if (mixed) {
                // Edit the dev root in place and verify that an ordinary reload sees the new module index.
                const root = config.modules["x-demo"], chart = config.modules["x-chart"];
                assert.match(root.assets.path, /\.dev$/);
                assert.equal(new URL(chart.configUrl).origin, productionOrigin);
                assert.match(chart.hash, /^[0-9a-f]{64}$/);
                assert.match(active["x-chart"].hash, /^[0-9a-f]{64}$/);
                const chartPath = `/_assets/x-chart/${chart.version}.${chart.hash}`;
                assert.equal(chart.assets.path, chartPath);
                assert.ok(chart.files.length > 0 && chart.files.every(file => file.path.startsWith(chartPath + "/")));
                assert.equal(config.xshell.resolver.component["x-chart:x-chart-{name}"].modulePath, chartPath);
                assert.equal(active["x-chart"].url, new URL("module.zip", chart.configUrl).href);
                const moduleIndexPath = join(directory, "x-demo", "index.jsonc");
                const authored = await readFile(moduleIndexPath, "utf8");
                const label = "Reloaded Development Cookbook";
                assert.ok(authored.includes(JSON.stringify(root.label)));
                await writeFile(moduleIndexPath, authored.replace(JSON.stringify(root.label), JSON.stringify(label)));
                await page.evaluate("window.beforeIndexReload = true");
                await page.send("Page.reload");
                await waitFor(page, `!window.beforeIndexReload && (${domMatches})("p", ${JSON.stringify(home)}) && document.querySelector("x-page")?.layout === "main"`,
                    "The Development application did not reload");
                const reloaded = await effectiveConfig(page);
                assert.equal(reloaded.modules["x-demo"].label, label);
                assert.equal(reloaded.modules["x-demo"].configUrl, root.configUrl);
                assert.equal(reloaded.modules["x-chart"].configUrl, chart.configUrl);
                assert.equal(reloaded.modules["x-chart"].assets.path, chartPath);
                return;
            }
            if (scenario === "charts") {
                await verifyDevelopmentCharts(page, address, config, "");
                assertBrowserHealthy(page);
                return;
            }
            await verifyDatasets(page, address);
            assert.ok(page.events.some(({method, params}) => method === "Network.responseReceived" &&
                params.response.url.endsWith(config.xshell.assets.path + "/schemas/dataset.schema.json") && params.response.fromServiceWorker));
            console.log("Verified DataSet processing in development hosting");
            await verifyDomainPicker(page, address);
            console.log("Verified searchable picker in development hosting");
            await verifyVault(page, address + config.xshell.assets.path + "/xshell.js", true);
            await verifyVaultPreferences(page);
            await verifyConnectionPreferences(page);
            assert.ok(page.events.some(({method, params}) => method === "Network.responseReceived" &&
                params.response.url.endsWith(config.xshell.assets.path + "/services/authenticated-fetch.js") && params.response.fromServiceWorker));
            assertBrowserHealthy(page);
        });
        if (scenario === "charts") {
            // Start the prefixed mount with its own browser cache so Service Worker responses are observed there.
            await withChromiumPage(join(workspace, "profile-development-prefix"), async page => {
                await page.send("Page.navigate", {url: address + prefix + "/"});
                await waitForPage(page, home);
                await verifyDevelopmentCharts(page, address, await effectiveConfig(page), prefix);
                assertBrowserHealthy(page);
            });
        }
    } finally {
        developmentOrigin = undefined;
        if (host.exitCode === null) host.kill();
        await stopped;
    }
    if (mixed) console.log("Verified module index integrity with mixed Production and Development repositories");
    else if (scenario !== "charts" && !filesystemScenario) console.log("Verified development browser hosting with Vault SharedWorker");
}

async function observeChartCsp(page) {
    // Collect CSP violations from the next document before any Components have loaded.
    await page.send("Page.addScriptToEvaluateOnNewDocument", {source: `
        window.chartCspViolations = [];
        document.addEventListener("securitypolicyviolation", event => chartCspViolations.push(event.effectiveDirective));
    `});
}

const newChartPages = [["areas", ".area-fill"], ["points", ".bubble circle"], ["distributions", ".sector"], ["mixed-dashboard", ".plot .sector"],
    ["financial-navigation", ".chart-navigator [role=slider]"], ["viewport-scales", ".chart-navigator[data-position=right]"],
    ["market-dashboard", ".candle-wick"], ["financial-marks", ".candle-body"], ["statistical-dashboard", ".histogram-bin"], ["radar-comparison", ".radar-fill"],
    ["polar-charts", ".polar-bar"], ["gauges", ".gauge-progress"], ["heatmaps", ".color-swatch"], ["operational-dashboard", ".gauge-needle"],
    ["hierarchies", ".sunburst .relational-mark"], ["relationships", ".network .relational-arrow"], ["chart-accessibility", ".chart-navigator [role=slider]"]];

async function verifyDevelopmentCharts(page, address, config, prefix) {
    // Exercise automatic resolution from live sources through the Development Service Worker mapping.
    const assets = config.modules["x-chart"].assets.path;
    assert.match(assets, /^\/_assets\/x-chart\/[^/]+\.dev$/);
    assert.equal(config.app.basePath, prefix);
    const firstEvent = page.events.length;
    await observeChartCsp(page);
    await page.send("Page.navigate", {url: address + prefix + "/cookbook/charts/dashboard"});
    await waitFor(page, `(${domMatches})("svg .annotation text", "New product") && (${domMatches})("svg .legend-item", "Hardware")`,
        "The development Cookbook chart did not render");
    for (const [name, selector] of newChartPages) {
        await page.send("Page.navigate", {url: address + prefix + "/cookbook/charts/" + name});
        await waitFor(page, `(${domMatches})(${JSON.stringify(selector)})`, "Development chart did not render: " + name);
        assert.deepEqual(await page.evaluate("window.chartCspViolations"), []);
    }
    await verifyChartExports(page);
    for (const path of ["/components/x-chart.js", "/components/x-chart-annotation.js", "/styles/charts.css",
        ...["tooltip", "crosshair", "selection", ...chartConsumers, ...chartSeries.map(type => "serie-" + type)].map(part => "/components/x-chart-" + part + ".js")]) {
        assert.ok(page.events.slice(firstEvent).some(({method, params}) => method === "Network.responseReceived" &&
            params.response.url === address + prefix + assets + path && params.response.fromServiceWorker), path);
    }
    assert.deepEqual(await page.evaluate("window.chartCspViolations"), []);
    console.log("Verified development Cookbook charts at " + (prefix || "/"));
}

function assertBrowserHealthy(page) {
    const requestsById = new Map(page.events.filter(event => event.method === "Network.requestWillBeSent")
        .map(event => [event.params.requestId, event.params.request.url]));
    const failures = page.events.flatMap(({method, params}) => {
        if (method === "Runtime.exceptionThrown") return [params.exceptionDetails.exception?.description ?? params.exceptionDetails.text];
        if (method === "Runtime.consoleAPICalled" && params.type === "error") return [params.args.map(arg => arg.value ?? arg.description).join(" ")];
        if (method === "Log.entryAdded" && params.entry.level === "error") return [params.entry.text];
        if (method === "Network.responseReceived" && params.response.status >= 400) return [params.response.status + " " + params.response.url];
        if (method === "Network.loadingFailed" && !params.canceled) return [params.errorText + " " + requestsById.get(params.requestId)];
        return [];
    });
    assert.deepEqual(failures, []);
}

function countDownloads(url) {
    return requests.filter(request => request.url === url && request.status === 200).length;
}

async function verifyPackedCharts(packages, name, prefix) {
    // Load the Cookbook through the generated bootstrap and inspect its chart SVGs.
    site = {name, prefix};
    requests.length = 0;
    const app = localhostOrigin(appServer), base = app + prefix;
    const chart = packages.get("x-chart");
    const assets = base + "/_assets/x-chart/" + chart.version + "." + chart.hash;
    await withChromiumPage(join(workspace, "charts-" + name), async page => {
        await observeChartCsp(page);
        await page.send("Page.navigate", {url: base + "/"});
        await waitForPage(page, home);
        function chartsReady(scenario, binding) {
            const charts = [];
            const buttons = [];
            const visit = root => {
                for (const element of root.querySelectorAll("*")) {
                    if (element.localName === "x-chart") charts.push(element.shadowRoot);
                    else if (element.shadowRoot) visit(element.shadowRoot);
                    if (element.localName === "x-button") buttons.push(element);
                }
            };
            visit(document);
            const ready = chart => chart?.querySelector(".serie > rect, .serie > path");
            if (scenario === "bars") return charts.filter(ready).length === 5;
            if (scenario === "lines") return charts.filter(ready).length === 3 && charts[1]?.querySelectorAll(".lines circle").length === 3;
            if (scenario === "areas") return charts[0]?.querySelectorAll(".area-fill").length === 2
                && charts[0]?.querySelector(".bars rect") && charts[0]?.querySelector(".lines path")
                && charts[1]?.querySelectorAll(".area-fill").length === 2;
            if (scenario === "points") return charts[0]?.querySelectorAll(".scatter circle").length === 6
                && charts[1]?.querySelectorAll(".bubble").length === 2 && charts[1]?.querySelectorAll(".bubble circle").length === 6;
            if (scenario === "financial-navigation") return charts[0]?.querySelectorAll(".plot").length === 2
                && charts[0]?.querySelectorAll(".bars rect").length === 24 && charts[0]?.querySelector(".lines path")
                && charts[0]?.querySelectorAll(".chart-navigator [role=slider]").length === 2;
            if (scenario === "viewport-scales") return charts[0]?.querySelectorAll(".chart-navigator").length === 2
                && charts[0]?.querySelector(".bubble circle") && charts[1]?.querySelectorAll(".areas circle").length === 3
                && charts[1]?.querySelectorAll(".sector").length === 5;
            if (scenario === "market-dashboard") {
                const [market] = charts, wick = market?.querySelector(".candle-wick"), bar = market?.querySelector(".bars rect");
                if (binding === "switch") return buttons.find(button => button.textContent.trim() === "OHLC").click();
                if (binding === "ohlc") return market?.querySelectorAll(".ohlc-stem").length === 6 && !wick;
                return wick && bar && market.querySelector(".range-area-fill") && market.querySelectorAll(".candle-wick").length === 6
                    && Math.abs(+wick.getAttribute("x1") - (+bar.getAttribute("x") + +bar.getAttribute("width") / 2)) < 1e-8;
            }
            if (scenario === "financial-marks") return charts[0]?.querySelectorAll(".candle-wick").length === 6;
            if (scenario === "radar-comparison") return charts[0]?.querySelectorAll(".radar-fill").length === 1
                && charts[0]?.querySelectorAll(".radar-line").length === 2 && charts[0]?.querySelector(".polar-grid polygon")
                && charts[0]?.querySelectorAll(".polar-axis").length === 2;
            if (scenario === "polar-charts") return charts[0]?.querySelectorAll(".polar-bars .polar-bar").length === 7
                && charts[0]?.querySelectorAll(".polar-scatter circle").length === 8 && charts[1]?.querySelectorAll(".polar-scatter circle").length === 6;
            if (scenario === "gauges") return charts[0]?.querySelectorAll(".gauge-progress").length === 2
                && charts[0]?.querySelectorAll(".gauge-needle").length === 1 && charts[1]?.querySelectorAll(".gauge-track").length === 2
                && !charts[1].querySelector(".gauge-progress");
            if (scenario === "heatmaps") return charts[0]?.querySelectorAll(".heatmap-cell").length === 13
                && charts[0]?.querySelectorAll(".color-swatch").length === 32 && charts[1]?.querySelectorAll(".color-swatch").length === 1;
            if (scenario === "operational-dashboard") {
                const [mixed] = charts;
                return mixed?.querySelectorAll("svg").length === 1 && mixed.querySelectorAll(".plot").length === 6
                    && [".heatmap-cell", ".color-swatch", ".boxplot-median", ".radar-fill", ".gauge-progress", ".sector", ".treemap rect",
                        ".chart-navigator"].every(selector => mixed.querySelector(selector))
                    && mixed.host.querySelector("x-chart-selection")?.mode === "multiple";
            }
            if (scenario === "chart-accessibility") return charts[0]?.querySelectorAll(".bars").length === 2
                && charts[0]?.querySelectorAll(".chart-navigator [role=slider]").length === 2
                && charts[0]?.querySelector("svg").getAttribute("aria-label") === "Monthly orders by product";
            if (scenario === "hierarchies") return charts[0]?.querySelectorAll(".treemap rect").length === 6
                && charts[0]?.querySelectorAll(".sunburst path").length === 6 && charts[0]?.querySelectorAll(".tree circle").length === 6
                && charts[0]?.querySelectorAll(".tree line").length === 4;
            if (scenario === "relationships") {
                if (binding === "switch") return buttons.find(button => button.textContent.includes("Toggle circular")).click();
                const chart = charts[0];
                return chart?.querySelectorAll(".sankey .relational-ribbon").length === 5 && chart.querySelectorAll(".network circle").length === 5
                    && chart.querySelectorAll(".network .relational-arrow").length === 6
                    && (binding !== "fixed" || chart.host.querySelector("x-chart-serie-network").layout === "fixed");
            }
            if (scenario === "statistical-dashboard") return charts[0]?.querySelectorAll(".serie .boxplot-median").length === 3
                && charts[0]?.querySelectorAll(".scatter circle").length === 3 && charts[1]?.querySelectorAll(".histogram-bin").length === 6
                && charts[2]?.querySelectorAll(".range-areas circle").length === 9;
            if (scenario === "distributions") {
                if (binding === "toggle") return buttons.find(button => button.textContent.trim() === "Toggle Services").click();
                if (binding === "hidden") return charts[1]?.querySelector('[aria-label="Services"][aria-pressed="false"]') && charts[1]?.querySelectorAll(".sector").length === 2;
                return charts[0]?.querySelectorAll(".sector").length === 3 && charts[1]?.querySelectorAll(".sector").length === 3
                    && charts[2]?.querySelectorAll(".plot").length === 2 && charts[2]?.querySelectorAll(".sector").length === 1;
            }
            if (scenario === "mixed-dashboard") {
                const [mixed] = charts;
                return mixed?.querySelectorAll("svg").length === 1 && mixed.querySelectorAll('.plot[data-name="history"] .area-fill').length === 2
                    && mixed.querySelectorAll('.plot[data-name="distribution"] .sector').length === 3
                    && mixed.querySelectorAll(".chart-title").length === 3 && mixed.querySelectorAll(".chart-legend").length === 2
                    && mixed.host.querySelector("x-chart-selection")?.mode === "multiple";
            }
            if (scenario === "dashboard") {
                const [dashboard] = charts;
                const clips = dashboard?.querySelectorAll("clipPath rect");
                const bars = dashboard?.querySelectorAll('.plot[data-name="sales"] .bars rect');
                const line = dashboard?.querySelector(".plot .lines path");
                if (bars?.length !== 10 || clips?.length !== 2 || !line || dashboard.querySelector(".lines circle")) return false;
                const firstX = Number(line.getAttribute("d").match(/^M([^,]+)/)[1]);
                const x = name => +name.getAttribute("x");
                const width = name => +name.getAttribute("width");
                const grids = [...dashboard.querySelectorAll(".grid")].filter(group => {
                    const line = group.querySelector("line");
                    return line && line.getAttribute("x1") === line.getAttribute("x2");
                });
                const axisTicks = [...dashboard.querySelectorAll(".shared-axis line")].slice(1).map(line => +line.getAttribute("x1"));
                return dashboard.querySelectorAll("svg").length === 1 && x(clips[0]) === x(clips[1]) && width(clips[0]) === width(clips[1])
                    && Math.abs(x(bars[0]) + width(bars[0]) / 2 - firstX) < 1e-8
                    && dashboard.querySelectorAll(".chart-title .title").length === 3 && dashboard.querySelector(".subtitle")?.textContent === "Fiscal year 2026"
                    && dashboard.querySelectorAll('.legend-item[role="button"]').length === 3
                    && dashboard.querySelector('[data-layer="tooltip"]')
                    && dashboard.querySelector('[data-layer="background"] .reference-area rect')
                    && dashboard.querySelector('[data-layer="foreground"] .reference-line text')?.textContent === "Target"
                    && dashboard.querySelector(".annotation text")?.textContent === "New product" && grids.length === 2 && axisTicks.length > 0
                    && grids.every(grid => grid.children.length === axisTicks.length
                        && [...grid.children].every((line, i) => +line.getAttribute("x1") === axisTicks[i]));
            }
            if (scenario === "interactions") {
                if (binding === "select") return buttons.find(button => button.textContent.trim() === "Select February hardware").click();
                if (binding === "toggle") return buttons.find(button => button.textContent.trim() === "Toggle exact and nearest").click();
                if (binding === "selected") return charts[0]?.host.querySelector("x-chart-selection")?.value[0]?.row?.month === "Feb"
                    && charts[0].querySelector(".selection-indicator rect");
                if (binding === "nearest") return charts[1]?.host.querySelector("x-chart-tooltip")?.match === "nearest";
                return ready(charts[0]) && ready(charts[1]) && charts[1].querySelector('[data-layer="crosshair"]');
            }
            if (scenario === "presentation") {
                const [reactive, temporal, precision] = charts;
                if (!ready(reactive) || !ready(temporal) || !ready(precision)) return false;
                if (binding === "change") return buttons.find(button => button.textContent.trim() === "Change target and title").click();
                if (binding === "toggle") return buttons.find(button => button.textContent.trim() === "Toggle Software").click();
                const title = reactive.querySelector(".chart-title .title")?.textContent;
                const reference = reactive.host.querySelector("x-chart-reference-line");
                if (binding === "updated") return title === "Revenue by month · target 165" && reference.value === 165
                    && reactive.querySelector(".reference-line line");
                if (binding === "hidden") return reactive.querySelectorAll(".plot .bars").length === 1
                    && reactive.querySelector('[aria-label="Software subscriptions"][opacity] .legend-symbol')?.dataset.palette === "1";
                const labels = [...precision.querySelectorAll('.axis[data-position="left"] text')].map(text => text.textContent);
                return title === "Revenue by month" && reference.value === 140 && reactive.querySelector(".reference-area rect")
                    && temporal.querySelectorAll(".reference-area rect").length === 2 && labels.length > 1 && new Set(labels).size === labels.length;
            }
            if (scenario === "reactivity") {
                const comparison = charts[0]?.querySelector('[aria-label="Comparison"]');
                if (binding === "toggle") return buttons.find(button => button.textContent.trim() === "Toggle actual orders").click();
                if (binding === "switch") return buttons.find(button => button.textContent.trim() === "Switch comparison field").click();
                if (binding) {
                    const bars = [...(comparison?.querySelectorAll("rect") ?? [])];
                    const ratio = bars.length === 2 ? +bars[0].getAttribute("height") / +bars[1].getAttribute("height") : NaN;
                    return comparison?.dataset.palette === "1" && !charts[0].querySelector('[aria-label="total"]')
                        && charts[0].host.querySelector('[label="Comparison"]').fieldY === binding
                        && Math.abs(ratio - (binding === "plan" ? 17 / 20 : 14 / 22)) < 1e-8;
                }
                return comparison?.dataset.palette === "1" && charts[0].querySelector('[aria-label="total"]')
                    && charts[1]?.querySelector("[role=status]:not([hidden])")?.textContent.includes("Unknown chart scale");
            }
            const [timeline, sideBySide] = charts;
            const lanes = timeline?.querySelectorAll(".bars"), marker = timeline?.querySelector(".lines circle");
            const first = lanes?.[0]?.querySelector("rect"), second = lanes?.[1]?.querySelector("rect"), clip = timeline?.querySelector("clipPath rect");
            const center = bar => +bar.getAttribute("x") + +bar.getAttribute("width") / 2;
            const bars = [...(timeline?.querySelectorAll(".bars rect") ?? [])];
            return Boolean(clip && first && second && marker && Math.abs((center(first) + center(second)) / 2 - +marker.getAttribute("cx")) < 1e-8
                && bars.every(bar => +bar.getAttribute("x") >= +clip.getAttribute("x") - 1e-8
                    && +bar.getAttribute("x") + +bar.getAttribute("width") <= +clip.getAttribute("x") + +clip.getAttribute("width") + 1e-8)
                && timeline.querySelectorAll(".plot").length === 2 && timeline.querySelectorAll(".shared-axis").length === 1
                && sideBySide?.querySelectorAll(".plot .bars rect").length === 10);
        }
        const existing = name === "root" ? ["plots", "bars", "lines", "reactivity", "dashboard", "presentation", "interactions"] : ["plots", "dashboard"];
        for (const pageName of [...existing, ...newChartPages.map(([name]) => name)]) {
            await page.send("Page.navigate", {url: base + "/cookbook/charts/" + pageName});
            await waitFor(page, `(${chartsReady})(${JSON.stringify(pageName)})`, "The production Cookbook chart did not render: " + pageName);
            if (pageName === "reactivity") {
                await page.evaluate(`(${chartsReady})("reactivity", "toggle")`);
                await waitFor(page, `(${chartsReady})("reactivity", "plan")`, "The visibility binding changed the comparison color");
                await page.evaluate(`(${chartsReady})("reactivity", "switch")`);
                await waitFor(page, `(${chartsReady})("reactivity", "total")`, "The field binding did not update fieldY");
            }
            if (pageName === "presentation") {
                await page.evaluate(`(${chartsReady})("presentation", "change")`);
                await waitFor(page, `(${chartsReady})("presentation", "updated")`, "The production chart title or reference binding did not update");
                await page.evaluate(`(${chartsReady})("presentation", "toggle")`);
                await waitFor(page, `(${chartsReady})("presentation", "hidden")`, "The production legend lost the hidden series color");
            }
            if (pageName === "dashboard") await verifyDashboardInteractions(page);
            if (pageName === "bars") {
                const {nodes} = await page.send("Accessibility.getFullAXTree");
                assert.ok(nodes.some(node => node.role?.value === "image" && node.name?.value === "Chart"),
                    "A presentation-only chart was not exposed as an image");
            }
            if (pageName === "financial-navigation") await verifyFinancialNavigation(page);
            if (pageName === "market-dashboard") {
                await verifyCompoundChartInput(page, ".candle-wick", "candles", "open");
                await page.evaluate(`(${chartsReady})("market-dashboard", "switch")`);
                await waitFor(page, `(${chartsReady})("market-dashboard", "ohlc")`, "The production price representation did not switch");
                await verifyCompoundChartInput(page, ".ohlc-close", "ohlc", "close");
            }
            if (pageName === "radar-comparison") await verifyCompoundChartInput(page, ".radar circle", "product-a", "radius");
            if (pageName === "polar-charts") {
                await verifyCompoundChartInput(page, ".polar-bars .polar-bar", "count", "radius");
                await verifyCompoundChartInput(page, ".polar-scatter circle", "peak", "radius");
            }
            if (pageName === "gauges") await verifyCompoundChartInput(page, ".gauge-needle", "utilization", "value");
            if (pageName === "heatmaps") await verifyCompoundChartInput(page, ".heatmap-cell", "activity", "value");
            if (pageName === "operational-dashboard") {
                await verifyCompoundChartInput(page, ".heatmap-cell", "activity", "value");
                await verifyOperationalRelationalViewport(page);
                await verifyCookbookDownloads(page);
            }
            if (pageName === "hierarchies") {
                await verifyRelationalInput(page, ".treemap rect:nth-of-type(3)", "allocation", "organization", "node");
                await verifyRelationalInput(page, ".sunburst path", "distribution", "organization", "node");
                await verifyRelationalInput(page, ".tree circle", "structure", "organization", "node");
            }
            if (pageName === "relationships") {
                await verifyRelationalInput(page, ".sankey .relational-ribbon", "flows", "flows", "edge");
                await page.evaluate(`(${chartsReady})("relationships", "switch")`);
                await waitFor(page, `(${chartsReady})("relationships", "fixed")`, "The production network did not switch to fixed coordinates");
                await verifyRelationalInput(page, ".network .relational-arrow", "dependencies", "dependencies", "edge");
            }
            if (pageName === "statistical-dashboard") {
                await verifyCompoundChartInput(page, ".boxplot-median", "summaries", "median");
                await verifyCompoundChartInput(page, ".histogram-bin", "counts", "value");
                await verifyCompoundChartInput(page, ".range-areas circle", "confidence", "high");
            }
            if (pageName === "distributions") {
                await page.evaluate(`(${chartsReady})("distributions", "toggle")`);
                await waitFor(page, `(${chartsReady})("distributions", "hidden")`, "The production hidden-categories binding did not update");
            }
            if (pageName === "interactions") {
                await page.evaluate(`(${chartsReady})("interactions", "select")`);
                await waitFor(page, `(${chartsReady})("interactions", "selected")`, "The programmatic selection binding did not resolve");
                await page.evaluate(`(${chartsReady})("interactions", "toggle")`);
                await waitFor(page, `(${chartsReady})("interactions", "nearest")`, "The matching binding did not update");
            }
            if (pageName === "chart-accessibility") await verifyChartAccessibility(page);
            await verifyChartExports(page);
            assert.deepEqual(await page.evaluate("window.chartCspViolations"), []);
        }
        const responses = page.events.filter(event => event.method === "Network.responseReceived").map(event => event.params.response);
        const components = ["x-chart", "x-chart-serie-bars",
            ...["title", "legend", "grid", "reference-line", "reference-area", "annotation", "tooltip", "crosshair", "selection",
                ...chartConsumers, ...chartSeries.map(type => "serie-" + type)].map(part => "x-chart-" + part)];
        for (const path of [...components.map(component => "/components/" + component + ".js"),
            "/utils/chart-data.js", "/utils/chart-observations.js", "/utils/chart-interaction.js", "/utils/chart-viewport.js", "/styles/charts.css"]) {
            assert.ok(responses.some(response => response.url === assets + path && response.fromServiceWorker), path);
        }
        const zip = app + "/repository/x-chart/" + chart.version + "." + chart.hash + "/module.zip";
        assert.equal(countDownloads(zip), 1);
        assert.deepEqual(page.events.filter(event => event.method === "Network.requestWillBeSent")
            .map(event => event.params.request.url).filter(url => /^https?:/.test(url) && new URL(url).origin !== app), []);
        assertBrowserHealthy(page);
    });
}

async function verifyChartExports(page) {
    // Export representative rendered charts from each Cookbook page with the actual host's CSP and assets.
    const count = await page.evaluate(`(async () => {
        const roots = [document];
        let count = 0;
        for (const root of roots) for (const element of root.querySelectorAll("*")) {
            if (element.localName !== "x-chart") {
                if (element.shadowRoot) roots.push(element.shadowRoot);
                continue;
            }
            const shadow = element.shadowRoot, svg = shadow?.querySelector("svg");
            const mark = () => svg?.querySelector("[data-layer=series] :is(rect,circle,line,path,polygon)");
            if (!mark()) continue;
            const blob = await element.exportSvg({includeSelection: true});
            const live = mark();
            const exported = new DOMParser().parseFromString(await blob.text(), "image/svg+xml");
            const geometry = ["x", "y", "cx", "cy", "x1", "y1", "width", "height", "d", "points"];
            const candidates = [...exported.querySelectorAll(live.localName)];
            if (blob.type !== "image/svg+xml" || exported.querySelector("parsererror,script,foreignObject,[href],[tabindex]") ||
                !candidates.some(node => geometry.every(name => node.getAttribute(name) === live.getAttribute(name)))) {
                throw new Error("Export did not preserve the rendered series on " + location.pathname + ": " + live.outerHTML
                    + " / " + (exported.querySelector("parsererror")?.textContent ?? candidates.slice(0, 3).map(node => node.outerHTML).join(", ")));
            }
            const image = await element.exportPng({pixelRatio: 1.5});
            const bytes = new DataView(await image.arrayBuffer());
            const [, , width, height] = svg.getAttribute("viewBox").split(" ").map(Number);
            if (image.type !== "image/png" || bytes.getUint32(0) !== 0x89504e47 || bytes.getUint32(16) !== Math.round(1.5 * width)
                || bytes.getUint32(20) !== Math.round(1.5 * height)) {
                throw new Error("PNG did not preserve the chart dimensions on " + location.pathname);
            }
            count++;
        }
        return count;
    })()`);
    assert.ok(count, "No rendered Cookbook charts to export");
}

async function verifyChartAccessibility(page) {
    // Inspect Chromium's actual accessibility tree and activate an observation with trusted input.
    await page.send("Accessibility.enable");
    const {nodes} = await page.send("Accessibility.getFullAXTree");
    const group = nodes.find(node => node.role?.value === "group" && node.name?.value === "Monthly orders by product");
    assert.match(group?.description?.value ?? "", /A table below lists all source values.*arrow keys/i);
    assert.ok(nodes.some(node => node.role?.value === "table" && node.name?.value === "Monthly orders: complete source DataSet"));
    assert.equal(nodes.filter(node => node.role?.value === "slider" && /visible range/.test(node.name?.value)).length, 2);
    assert.ok(nodes.some(node => node.role?.value === "button" && node.name?.value === "Hardware orders"));
    assert.ok(await page.evaluate(`(() => {
        const roots = [document];
        for (const root of roots) for (const element of root.querySelectorAll("*")) {
            if (element.shadowRoot) roots.push(element.shadowRoot);
            if (element.accessibleLabel !== "Monthly orders by product") continue;
            const svg = element.shadowRoot.querySelector("svg");
            svg.focus();
            window.accessibleChart = element;
            return element.shadowRoot.activeElement === svg;
        }
    })()`));
    for (const key of ["Home", "Enter"]) for (const type of ["keyDown", "keyUp"]) await page.send("Input.dispatchKeyEvent", {type, key});
    await waitFor(page, `accessibleChart.querySelector("x-chart-selection").value[0]?.row.month === "Jan"
        && accessibleChart.shadowRoot.querySelector("[aria-live=polite]").textContent.includes("Selected")
        && accessibleChart.getRootNode().querySelector("[data-chart-selection-summary]")?.textContent.includes("Selected: Jan — Hardware, 42 orders.")`,
        "Chart keyboard selection was not announced or shown alongside the table");
    for (const type of ["keyDown", "keyUp"]) await page.send("Input.dispatchKeyEvent", {type, key: "Escape"});
    await waitFor(page, `!accessibleChart.querySelector("x-chart-selection").value.length && !accessibleChart.shadowRoot.querySelector(".observation-focus")`,
        "Escape did not clear the chart selection and focus indicator");
    const hardware = `accessibleChart.shadowRoot.querySelector('.legend-item[aria-label="Hardware orders"]')`;
    await page.evaluate(`${hardware}.focus()`);
    for (const type of ["keyDown", "keyUp"]) await page.send("Input.dispatchKeyEvent", {type, key: " "});
    await waitFor(page, `${hardware}.getAttribute("aria-pressed") === "false" && accessibleChart.shadowRoot.activeElement === ${hardware}`,
        "Accessible legend activation did not update visibility and preserve focus");
}

async function verifyCookbookDownloads(page) {
    // Intercept the demo's explicit download action without saving to the user's Downloads directory.
    const downloads = await page.evaluate(`(async () => {
        const chart = operationalViewport.viewport.closest("x-chart"), card = chart.closest("x-card");
        const background = card.querySelector("[name=chart-background]"), density = card.querySelector("[name=chart-density]");
        const urls = new Map(), downloads = [];
        const create = URL.createObjectURL, click = HTMLAnchorElement.prototype.click;
        try {
            URL.createObjectURL = blob => { const url = create(blob); urls.set(url, blob); return url; };
            HTMLAnchorElement.prototype.click = function() { downloads.push({name: this.download, blob: urls.get(this.href)}); };
            for (const [type, name] of [["svg", "Download SVG"], ["png", "Download PNG"]]) {
                background.value = type === "svg" ? "" : "#f5f0e2";
                density.value = "1.5";
                [...card.querySelectorAll("x-button")].find(button => button.textContent.trim() === name).click();
                for (let i = 0; i < 50 && !downloads.some(item => item.name === "operations." + type); i++) {
                    await new Promise(resolve => requestAnimationFrame(resolve));
                }
            }
            return downloads.map(({name, blob}) => ({name, type: blob?.type}));
        } finally {
            URL.createObjectURL = create;
            HTMLAnchorElement.prototype.click = click;
        }
    })()`);
    assert.deepEqual(downloads, [{name: "operations.svg", type: "image/svg+xml"}, {name: "operations.png", type: "image/png"}]);
}

async function verifyOperationalRelationalViewport(page) {
    // Resize the Cartesian day range with trusted keyboard input without moving relational geometry.
    const focused = await page.evaluate(`(() => {
        const roots = [document];
        for (const root of roots) for (const element of root.querySelectorAll("*")) {
            if (element.shadowRoot) roots.push(element.shadowRoot);
            if (!element.matches("x-chart.operations-chart")) continue;
            const root = element.shadowRoot, slider = [...root.querySelectorAll(".chart-navigator [role=slider]")].at(-1);
            const viewport = element.querySelector("x-chart-viewport"), treemap = () => [...root.querySelectorAll(".treemap rect")].map(node => node.outerHTML);
            if (slider?.getAttribute("aria-valuetext") !== "Thu") return false;
            window.operationalViewport = {viewport, treemap, initial: treemap()};
            slider.focus();
            return root.activeElement === slider;
        }
    })()`);
    assert.ok(focused, "The existing operational navigator did not expose its authored end handle");
    for (const type of ["keyDown", "keyUp"]) await page.send("Input.dispatchKeyEvent", {type, key: "ArrowRight"});
    await waitFor(page, `operationalViewport.viewport.value?.at(-1) === "Fri"`, "The operational navigator did not change its Cartesian viewport");
    assert.ok(await page.evaluate("JSON.stringify(operationalViewport.treemap()) === JSON.stringify(operationalViewport.initial)"),
        "Cartesian viewport navigation moved relational geometry");
}

async function verifyRelationalInput(page, selector, series, table, kind) {
    // Find an interior SVG point and drive the ordinary coordinator with trusted mouse and keyboard events.
    const point = await page.evaluate(`(() => {
        const roots = [document];
        for (const root of roots) for (const element of root.querySelectorAll("*")) {
            if (element.shadowRoot) roots.push(element.shadowRoot);
            if (element.localName !== "x-chart") continue;
            const mark = element.shadowRoot.querySelector(${JSON.stringify(selector)});
            if (!mark) continue;
            mark.scrollIntoView({block: "center", behavior: "instant"});
            const box = mark.getBBox();
            let point = new DOMPoint(box.x + box.width / 2, box.y + box.height / 2);
            if (!mark.isPointInFill(point)) {
                let found = false;
                for (let i = 2; i < 9 && !found; i++) for (let j = 1; j < 10 && !found; j++) {
                    point = new DOMPoint(box.x + box.width * i / 10, box.y + box.height * j / 10);
                    found = mark.isPointInFill(point);
                }
                if (!found) return null;
            }
            window.relationalCheck = {svg: mark.ownerSVGElement, mark, observation: null};
            element.addEventListener("pointclick", event => relationalCheck.observation = event.detail.observation);
            const {x, y} = point.matrixTransform(mark.getScreenCTM());
            return {x, y};
        }
    })()`);
    assert.ok(point, selector);
    await page.send("Input.dispatchMouseEvent", {type: "mouseMoved", ...point});
    for (const type of ["mousePressed", "mouseReleased"]) {
        await page.send("Input.dispatchMouseEvent", {type, ...point, button: "left", clickCount: 1});
    }
    await waitFor(page, `relationalCheck.mark.isConnected && relationalCheck.observation?.series === ${JSON.stringify(series)}
        && relationalCheck.observation?.table === ${JSON.stringify(table)} && relationalCheck.observation.kind === ${JSON.stringify(kind)}
        && relationalCheck.svg.querySelector(".selection-indicator")`, "Packed relational pointer input did not resolve the source: " + selector);
    await page.evaluate("relationalCheck.observation = null; relationalCheck.svg.focus()");
    for (const key of ["Home", "Enter"]) {
        await page.send("Input.dispatchKeyEvent", {type: "keyDown", key});
        await page.send("Input.dispatchKeyEvent", {type: "keyUp", key});
    }
    await waitFor(page, `relationalCheck.observation?.kind === "node" && relationalCheck.observation.rowIndex === 0
        && relationalCheck.svg.querySelector(".observation-focus")`, "Packed relational keyboard input lost the first source node");
    for (const type of ["keyDown", "keyUp"]) await page.send("Input.dispatchKeyEvent", {type, key: "Escape"});
}

async function verifyCompoundChartInput(page, selector, series, field) {
    // Use trusted browser input against packed marks and check the source payload returned by the real runtime.
    const point = await page.evaluate(`(() => {
        const roots = [document];
        for (const root of roots) {
            for (const element of root.querySelectorAll("*")) {
                if (element.shadowRoot) roots.push(element.shadowRoot);
                if (element.localName !== "x-chart") continue;
                const mark = element.shadowRoot.querySelector(${JSON.stringify(selector)});
                if (!mark) continue;
                mark.scrollIntoView({block: "center", behavior: "instant"});
                window.compoundPoint = null;
                element.addEventListener("pointclick", event => window.compoundPoint = event.detail.observation);
                const number = name => +mark.getAttribute(name);
                const sector = mark.classList.contains("polar-bar") ? mark.getPointAtLength(mark.getTotalLength() * 0.1) : null;
                const frame = sector && element.shadowRoot.querySelector("clipPath circle");
                const coordinates = sector ? [sector.x * 0.65 + +frame.getAttribute("cx") * 0.35,
                    sector.y * 0.65 + +frame.getAttribute("cy") * 0.35]
                    : mark.localName === "rect" ? [number("x") + number("width") / 2, number("y") + number("height") / 2]
                    : mark.localName === "circle" ? [number("cx") + 1, number("cy") - 1]
                    : [(number("x1") + number("x2")) / 2, (number("y1") + number("y2")) / 2];
                const point = new DOMPoint(...coordinates);
                const {x, y} = point.matrixTransform(mark.getScreenCTM());
                window.compoundSvg = mark.ownerSVGElement;
                return {x, y};
            }
        }
    })()`);
    assert.ok(point, selector);
    await page.send("Input.dispatchMouseEvent", {type: "mouseMoved", ...point});
    for (const type of ["mousePressed", "mouseReleased"]) {
        await page.send("Input.dispatchMouseEvent", {type, ...point, button: "left", clickCount: 1});
    }
    await waitFor(page, `window.compoundPoint?.series === ${JSON.stringify(series)}
        && typeof window.compoundPoint?.values[${JSON.stringify(field)}] === "number"`, "Packed mark did not report its source values");
    await page.evaluate(`window.compoundPoint = null; window.compoundSvg.focus()`);
    for (const key of ["Home", "Enter"]) {
        await page.send("Input.dispatchKeyEvent", {type: "keyDown", key});
        await page.send("Input.dispatchKeyEvent", {type: "keyUp", key});
    }
    await waitFor(page, `window.compoundPoint?.rowIndex === 0 && !!window.compoundSvg.querySelector(".observation-focus")`,
        "Packed chart keyboard input did not activate and outline a source observation");
}

async function verifyFinancialNavigation(page) {
    // Exercise authored bindings and trusted input in a real Service Worker client.
    await page.evaluate(`(() => {
        const roots = [document];
        for (const root of roots) {
            const viewport = root.querySelector("x-chart-viewport");
            if (!viewport) {
                for (const element of root.querySelectorAll("*")) if (element.shadowRoot) roots.push(element.shadowRoot);
                continue;
            }
            const chart = viewport.closest("x-chart"), svg = chart.shadowRoot, card = chart.closest("x-card"), events = [];
            chart.addEventListener("viewportchange", event => events.push(event.detail));
            const input = svg.querySelector("svg");
            window.viewportCheck = {chart, svg, viewport, input, events, captures: 0, clicks: 0,
                press(label) { [...card.querySelectorAll("x-button")].find(button => button.textContent.trim() === label).click(); },
                selection: chart.querySelector("x-chart-selection")};
            input.addEventListener("gotpointercapture", () => viewportCheck.captures++);
            chart.addEventListener("pointclick", () => viewportCheck.clicks++);
            chart.scrollIntoView({block: "center"});
            return;
        }
    })()`);
    await page.evaluate('viewportCheck.press("Select January hardware")');
    await waitFor(page, 'viewportCheck.svg.querySelector(".selection-indicator")', "The financial dashboard did not bind January selection");
    await page.evaluate('viewportCheck.press("Show April through June")');
    await waitFor(page, 'viewportCheck.viewport.value?.[0] === Date.parse("2026-04-01")'
        + ' && !viewportCheck.svg.querySelector(".selection-indicator")', "The bound viewport did not hide January");
    assert.equal(await page.evaluate("viewportCheck.selection.value[0]?.rowIndex === 0 && !viewportCheck.events.length"), true);
    const target = await page.evaluate(`(() => {
        const {svg, input} = viewportCheck, [a, b] = svg.querySelectorAll("clipPath rect");
        const aBox = a.getBBox(), bBox = b.getBBox();
        if (aBox.x !== bBox.x || aBox.width !== bBox.width) throw new Error("Shared window produced different plot ranges");
        const {x, y} = new DOMPoint(aBox.x + aBox.width / 2, aBox.y + aBox.height / 2).matrixTransform(input.getScreenCTM());
        return {x, y};
    })()`);
    await page.send("Input.dispatchMouseEvent", {type: "mouseWheel", ...target, deltaX: 0, deltaY: -120});
    await waitFor(page, "viewportCheck.events.length === 1 && viewportCheck.viewport.value[0] > Date.parse('2026-04-01')",
        "Trusted wheel input did not update the shared window");
    assert.equal(await page.evaluate("viewportCheck.events[0].domain[0] === Date.parse('2026-01-01')"), true);
    await page.send("Input.dispatchMouseEvent", {type: "mousePressed", ...target, button: "left", buttons: 1, clickCount: 1});
    const moved = {x: target.x + 32, y: target.y};
    await page.send("Input.dispatchMouseEvent", {type: "mouseMoved", ...moved, button: "left", buttons: 1});
    await page.send("Input.dispatchMouseEvent", {type: "mouseReleased", ...moved, button: "left", clickCount: 1});
    await waitFor(page, "viewportCheck.captures > 0 && viewportCheck.events.length >= 2 && viewportCheck.clicks === 0",
        "Trusted drag did not capture and pan without activating a point");
    await page.evaluate('viewportCheck.press("Reset viewport")');
    await waitFor(page, 'viewportCheck.viewport.value === null && viewportCheck.svg.querySelector(".selection-indicator")',
        "The viewport reset did not reveal the original selection");
}

async function verifyDashboardInteractions(page) {
    // Send trusted pointer and keyboard input to the packed chart in the real application.
    const {target, february, march} = await page.evaluate(`(async () => {
        const roots = [document];
        for (const root of roots) {
            const chart = root.querySelector("x-chart.dashboard");
            if (chart) {
                chart.scrollIntoView({block: "center", behavior: "instant"});
                await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
                const svg = chart.shadowRoot, [bar, zero, marchBar] = svg.querySelectorAll(".bars")[1].querySelectorAll("rect");
                const staticParts = [".series", ".axis", ".chart-title", ".legend-item", "clipPath rect"];
                window.chartCheck = {chart, svg, staticParts, nodes: staticParts.map(selector => svg.querySelector(selector)), events: []};
                for (const name of ["pointclick", "pointhover", "selectionchange", "legendchange"]) {
                    chart.addEventListener(name, event => chartCheck.events.push([name, event.detail]));
                }
                const box = bar.getBoundingClientRect();
                const plot = svg.querySelector("clipPath rect"), matrix = svg.querySelector("svg").getScreenCTM();
                const background = rect => {
                    const {x, y} = new DOMPoint(rect.x.baseVal.value + rect.width.baseVal.value / 2 + 5, plot.y.baseVal.value + 3).matrixTransform(matrix);
                    return {x, y};
                };
                return {target: {x: box.x + box.width / 2, y: box.y + box.height / 2}, february: background(zero), march: background(marchBar)};
            }
            for (const child of root.querySelectorAll("*")) if (child.shadowRoot) roots.push(child.shadowRoot);
        }
    })()`);
    const hover = "chartCheck.svg.querySelectorAll('.crosshair').length === 2";
    await page.send("Input.dispatchMouseEvent", {type: "mouseMoved", ...february});
    await waitFor(page, hover + " && chartCheck.svg.querySelector('.chart-tooltip')?.textContent.includes('Software: 0')",
        "The packed chart failed to activate February Software as zero over the plot background");
    for (const type of ["mousePressed", "mouseReleased"]) {
        await page.send("Input.dispatchMouseEvent", {type, ...february, button: "left", clickCount: 1});
    }
    assert.deepEqual(await page.evaluate("chartCheck.events"), []);
    assert.equal(await page.evaluate("chartCheck.svg.querySelectorAll('.bars')[1].querySelectorAll('rect')[1].height.baseVal.value"), 0);
    await page.send("Input.dispatchMouseEvent", {type: "mouseMoved", ...march});
    await waitFor(page, hover + " && chartCheck.svg.querySelector('.chart-tooltip')?.textContent.includes('Mar')"
        + " && !chartCheck.svg.querySelector('.chart-tooltip').textContent.includes('Profit')", "The packed chart reported a missing March value");
    await page.send("Input.dispatchMouseEvent", {type: "mouseMoved", ...target});
    await waitFor(page, hover + " && chartCheck.svg.querySelector('.chart-tooltip')?.textContent.includes('Profit')", "The packed chart failed to synchronize");
    const retained = await page.evaluate("chartCheck.nodes.every((node, i) => node === chartCheck.svg.querySelector(chartCheck.staticParts[i]))");
    assert.ok(retained, "Trusted hover rebuilt chart geometry");
    for (const type of ["mousePressed", "mouseReleased"]) {
        await page.send("Input.dispatchMouseEvent", {type, ...target, button: "left", clickCount: 1});
    }
    await waitFor(page, "chartCheck.svg.querySelector('.selection-indicator rect')", "Pointer activation failed to select the software segment");
    const click = await page.evaluate("chartCheck.events.find(([name]) => name === 'pointclick')[1].observation");
    assert.deepEqual([click.plot, click.series, click.table, click.rowIndex, click.values.y], ["sales", "software", "financials", 0, 80]);

    await page.evaluate("chartCheck.svg.querySelector('svg').focus()");
    const press = async (key, code, windowsVirtualKeyCode) => {
        for (const type of ["keyDown", "keyUp"]) await page.send("Input.dispatchKeyEvent", {type, key, code, windowsVirtualKeyCode});
    };
    await press("End", "End", 35);
    await press("Enter", "Enter", 13);
    await waitFor(page, "chartCheck.svg.querySelector('.observation-focus') && chartCheck.svg.querySelector('.selection-indicator circle')",
        "Keyboard activation did not select a markerless profit observation");
    const keyboard = await page.evaluate("chartCheck.events.filter(([name]) => name === 'pointclick').at(-1)[1].observation");
    assert.deepEqual([keyboard.plot, keyboard.series, keyboard.table, keyboard.rowIndex], ["profit", "profit", "profit", 4]);
    await press("Escape", "Escape", 27);
    await waitFor(page, "!chartCheck.svg.querySelector('.chart-tooltip, .selection-indicator')", "Escape did not clear the packed chart");
    await page.send("Input.dispatchTouchEvent", {type: "touchStart", touchPoints: [target]});
    await page.send("Input.dispatchTouchEvent", {type: "touchEnd", touchPoints: []});
    await waitFor(page, "chartCheck.svg.querySelector('.selection-indicator rect')", "A touch tap did not activate a packed-chart observation");

    const entry = "chartCheck.svg.querySelector('.legend-item[aria-label=Software]')";
    const palette = await page.evaluate(`(${entry}).querySelector(".legend-symbol").dataset.palette`);
    await page.evaluate(`(${entry}).focus()`);
    await press(" ", "Space", 32);
    await waitFor(page, `(${entry})?.getAttribute("aria-pressed") === "false" && chartCheck.svg.activeElement === (${entry})`,
        "Legend activation failed to preserve focus after the series went hidden");
    assert.equal(await page.evaluate(`(${entry}).querySelector(".legend-symbol").dataset.palette`), palette);
    assert.deepEqual(await page.evaluate("chartCheck.events.filter(([name]) => name === 'legendchange')"),
        [["legendchange", {plot: "sales", series: "software", visible: false}]]);
}

async function verifyBootstrapIntegrity(packages, firefox = false) {
    // Exercise the same physical script and repository mutations in both browser engines.
    site = {name: "prefix", prefix: "/apps/demo"};
    const app = localhostOrigin(appServer), base = app + site.prefix;
    const framework = packages.get("xshell");
    const route = "/repository/" + framework.entry.baseUrl + "bootstrap/index.js";
    const physicalUrl = app + route;
    const file = publishedResources.get(route);
    const original = await readFile(file);
    const catalogPath = join(repository, "index.json");
    const originalCatalog = await readFile(catalogPath);
    const altered = Buffer.concat([Buffer.from("globalThis.corruptBootstrapExecuted = true;\n"), original]);
    const failed = 'document.querySelector("main pre")?.textContent.includes("Cannot import the selected XShell Bootstrap")';
    const visit = async (label, url, run) => {
        const profile = join(workspace, "profile-bootstrap-" + label);
        if (firefox) return withFirefoxPage(profile, url, run);
        await withChromiumPage(profile, async page => {
            const navigate = url => page.send("Page.navigate", {url});
            await navigate(url);
            await run({...page, navigate});
        });
    };
    const countRequests = url => requests.filter(request => request.url === url).length;
    const assertRejected = (page, since, sinceEvent = 0) => {
        // Check the failed startup for both server traffic and Chromium's browser-level request events.
        const traffic = requests.slice(since);
        assert.ok(!traffic.some(({url}) => /\/[^/]+\/\d+\.\d+\.\d+[^/]*\/index\.json$/.test(new URL(url).pathname)),
            "A module module index was requested after rejecting the Bootstrap.");
        assert.ok(!page.events?.slice(sinceEvent).some(({method, params}) => method === "Network.requestWillBeSent" &&
            /\/[^/]+\/\d+\.\d+\.\d+[^/]*\/index\.json$/.test(new URL(params.request.url).pathname)));
    };
    const assertFreshStartup = async (label, mount, scriptUrl) => {
        // With no-store responses, an independent import would send another script request in the same document.
        const scriptsBefore = countRequests(scriptUrl), hostBefore = countRequests(mount + "/index.js");
        await visit(label, mount + "/", async page => {
            await waitForPage(page, home);
            const scriptRequests = countRequests(scriptUrl) - scriptsBefore;
            assert.ok(scriptRequests > 0);
            assert.equal(scriptRequests, countRequests(mount + "/index.js") - hostBefore, "Expected one Bootstrap request per host document.");
            if (page.events) {
                const scriptEvents = page.events.filter(({method, params}) =>
                    method === "Network.requestWillBeSent" && params.request.url === scriptUrl);
                assert.ok(scriptEvents.length > 0);
                assert.equal(scriptEvents.length, new Set(scriptEvents.map(({params}) => params.loaderId)).size);
            }
        });
    };
    try {
        await writeFile(file, altered);
        const firstRequest = requests.length, before = countRequests(physicalUrl);
        await visit("tampered", base + "/", async page => {
            await waitFor(page, failed, "The host accepted corrupt framework JavaScript.");
            assert.equal(await page.evaluate("typeof globalThis.corruptBootstrapExecuted"), "undefined");
            assertRejected(page, firstRequest);
            assert.equal(countRequests(physicalUrl) - before, 1, "The failed preload must have no fallback request.");
        });

        await writeFile(file, original);
        await assertFreshStartup("fresh", base, physicalUrl);
        if (firefox) {
            site = {name: "cross", prefix: ""};
            await assertFreshStartup("cross", app, origin(repoServer) + route);
            site = {name: "prefix", prefix: "/apps/demo"};
        }

        cacheableIndex = file;
        const beforeCache = countRequests(physicalUrl);
        await visit("cache", base + "/", async page => {
            await waitForPage(page, home);
            if (page.events) assertPhysicalBootstrap(page, await effectiveConfig(page));
            const fetched = countRequests(physicalUrl);
            assert.equal(fetched - beforeCache, 1, "The evaluated module must reuse the preload and fresh HTTP cache.");
            const catalog = JSON.parse(originalCatalog);
            Object.assign(physicalFile(catalog.modules.xshell.versions[framework.version], "/bootstrap/index.js"), fileMetadata("/bootstrap/index.js", altered));
            await writeFile(catalogPath, JSON.stringify(catalog));
            const since = requests.length, sinceEvent = page.events?.length;
            await page.navigate(base + "/?verify-cached-bootstrap");
            await waitFor(page, `location.search === "?verify-cached-bootstrap" && ${failed}`,
                "The host ignored the advertised digest when loading cached JavaScript.");
            assertRejected(page, since, sinceEvent);
            assert.equal(await page.evaluate("typeof globalThis.corruptBootstrapExecuted"), "undefined");
            assert.equal(countRequests(physicalUrl), fetched, "The mismatched digest should be checked against the cached script.");
        });
        console.log(`Verified ${firefox ? "Firefox" : "Chromium"} Bootstrap executable integrity for tampered, fresh and cached responses`);
    } finally {
        cacheableIndex = undefined;
        await writeFile(file, original);
        await writeFile(catalogPath, originalCatalog);
    }
}

async function verifyWorkerLifecycle(packages, firefox) {
    // Test the same scoped application and production generation transition in each browser.
    site = {name: "prefix", prefix: "/apps/demo"};
    const app = localhostOrigin(appServer), base = app + site.prefix + "/";
    const outsideScope = app + "/worker-fixture", catalogPath = join(repository, "index.json");
    const catalog = await readFile(catalogPath);
    const framework = packages.get("xshell");
    const route = "/repository/" + framework.entry.baseUrl + "bootstrap/sw.js";
    const file = publishedResources.get(route), original = await readFile(file);
    const browse = async (label, url, run) => {
        const profile = join(workspace, "profile-worker-" + label);
        if (firefox) return withFirefoxPage(profile, url, run);
        await withChromiumPage(profile, async page => {
            const navigate = url => page.send("Page.navigate", {url});
            await navigate(url);
            await run({...page, navigate, async createPage(url) {
                const tab = await page.createPage();
                await tab.send("Page.navigate", {url});
                return {...tab, close: () => page.browserCommand("Target.closeTarget", {targetId:tab.targetId})};
            }});
        });
    };
    const scriptUrl = version => {
        const url = new URL("sw.js", base);
        url.search = new URLSearchParams({ src: app + "/repository/" + version.baseUrl + "bootstrap/sw.js",
            hash: physicalFile(version, "/bootstrap/sw.js").hash });
        return url.href;
    };
    const runtimeUrl = version => new URL("_assets/" + version.baseUrl + "xshell.js", base).href;
    const checkController = (page, version) => assertWorker(page, scriptUrl(version));
    const oldScript = scriptUrl(framework.entry);

    try {
        // A corrupt response must be rejected by native Fetch before the browser fetches the delegator.
        await writeFile(file, original.map((byte, index) => index === 0 ? byte ^ 1 : byte));
        const since = requests.length;
        await browse("corrupt", base, async page => {
            await waitFor(page, 'document.querySelector("main pre")?.textContent.includes("Cannot verify published XShell Service Worker")',
                "Startup accepted corrupt worker content");
            assert.equal(await page.evaluate("navigator.serviceWorker.getRegistration().then(Boolean)"), false);
        });
        assert.ok(requests.slice(since).some(request => request.url === app + route));
        assert.ok(!requests.slice(since).some(request => request.url === base + "sw.js"));
    } finally {
        await writeFile(file, original);
    }

    let equivalent, updated;
    try {
        await browse("lifecycle", base, async page => {
            await waitForPage(page, home);
            await checkController(page, framework.entry);

            // Repack the framework with unchanged worker bytes, then change the worker in a third generation.
            const nextSource = join(workspace, "worker-update", "xshell");
            await cp(join(resources, "xshell"), nextSource, {recursive:true});
            const publishFramework = async () => {
                await pack(nextSource, "--keep-generations");
                const entry = (await readJson(catalogPath)).modules.xshell.versions[framework.version];
                for (const artifact of ["bootstrap/index.js", "bootstrap/sw.js"]) {
                    publishedResources.set("/repository/" + entry.baseUrl + artifact, join(repository, entry.baseUrl, artifact));
                }
                return entry;
            };
            const bootstrap = join(nextSource, "bootstrap", "index.js");
            await writeFile(bootstrap, (await readFile(bootstrap, "utf8")) + "\n// Repacked framework fixture.\n");
            equivalent = await publishFramework();
            assert.notEqual(equivalent.baseUrl, framework.entry.baseUrl);
            assert.equal(physicalFile(equivalent, "/bootstrap/sw.js").hash, physicalFile(framework.entry, "/bootstrap/sw.js").hash);
            const since = requests.length;
            const reused = await page.createPage(base);
            try {
                await waitForPage(reused, home);
                await checkController(reused, framework.entry);
                assert.equal(await reused.evaluate("navigator.serviceWorker.ready.then(r => Boolean(r.installing || r.waiting))"), false);
                assert.equal(await reused.evaluate(`fetch(${JSON.stringify(runtimeUrl(equivalent))}).then(response => response.status)`), 200);
                assert.ok(requests.slice(since).some(request => request.url === app + "/repository/" + equivalent.baseUrl + "bootstrap/sw.js"));
            } finally {
                await reused.close();
            }

            await writeFile(join(nextSource, "bootstrap", "sw.js"), Buffer.concat([original, Buffer.from("\n// Updated worker fixture.\n")]));
            updated = await publishFramework();
            assert.notEqual(updated.baseUrl, equivalent.baseUrl);
            assert.notEqual(physicalFile(updated, "/bootstrap/sw.js").hash, physicalFile(equivalent, "/bootstrap/sw.js").hash);

            const next = await page.createPage(base);
            const competing = await page.createPage(base);
            try {
                const diagnostic = 'document.querySelector("main pre")?.textContent.includes("Service Worker update is required")';
                await Promise.all([waitFor(next, diagnostic, "The new tab initialized under the previous worker"),
                    waitFor(competing, diagnostic, "The concurrent tab initialized under the previous worker")]);
                await waitFor(page, `navigator.serviceWorker.getRegistration().then(registration => registration.waiting?.scriptURL === ${JSON.stringify(scriptUrl(updated))})`,
                    "The replacement did not enter the waiting state");
                assert.equal(await page.evaluate("navigator.serviceWorker.controller.scriptURL"), oldScript);
                assert.equal(await page.evaluate(`fetch(${JSON.stringify(runtimeUrl(framework.entry))}).then(response => response.status)`), 200);
            } finally {
                await Promise.all([next.close(), competing.close()]);
            }

            // Release every controlled tab. The browser activates the replacement without any takeover message.
            await page.navigate(outsideScope);
            await waitFor(page, `location.href === ${JSON.stringify(outsideScope)} &&
                navigator.serviceWorker.getRegistration(${JSON.stringify(base)}).then(registration => registration?.active?.scriptURL === ${JSON.stringify(scriptUrl(updated))})`,
                "The waiting worker did not activate after the previous clients left");
            await page.navigate(base);
            await waitForPage(page, home);
            await checkController(page, updated);
        });

        // Restart the browser on an inert page within the scope, then exercise the restored old and new mappings.
        await browse("lifecycle", base + "worker-fixture", async page => {
            await checkController(page, updated);
            for (const version of [framework.entry, equivalent, updated]) {
                assert.equal(await page.evaluate(`fetch(${JSON.stringify(runtimeUrl(version))}).then(response => response.status)`), 200);
            }
        });
    } finally {
        await writeFile(catalogPath, catalog);
    }

    // Install an authorized historical URL that declares the right digest but runs an incompatible protocol.
    const historical = { ...framework.entry, baseUrl: `xshell/${framework.version}.${"a".repeat(64)}/` };
    const historicalRoute = "/repository/" + historical.baseUrl + "bootstrap/sw.js";
    const historicalFile = join(workspace, "historical-sw.js");
    const incompatible = original.toString().replace("const MAPPING_VERSION = 2;", "const MAPPING_VERSION = 1;");
    assert.notEqual(incompatible, original.toString());
    await writeFile(historicalFile, incompatible);
    publishedResources.set(historicalRoute, historicalFile);
    try {
        await browse("protocol", base + "worker-fixture", async page => {
            await waitFor(page, 'document.title === "Worker fixture"', "The worker fixture did not load");
            await page.evaluate(`navigator.serviceWorker.register(${JSON.stringify(scriptUrl(historical))},
                {scope:${JSON.stringify(base)}, type:"classic", updateViaCache:"none"}).then(() => true)`);
            await checkController(page, historical);
            await page.navigate(base);
            await waitFor(page, 'document.querySelector("main pre")?.textContent.includes("incompatible mapping protocol")',
                "The installed worker acknowledged mappings with an incompatible protocol");
            assert.equal(await page.evaluate("!!document.querySelector('x-page')"), false);
        });
    } finally {
        publishedResources.delete(historicalRoute);
    }

    // Serve a Development framework alongside the packed application and its ordinary dependencies.
    const development = developmentCatalog.modules.xshell.versions[framework.version];
    const developmentRoute = "/repository/" + development.baseUrl;
    const developmentFolder = join(workspace, "development-framework");
    await cp(join(resources, "xshell"), developmentFolder, {recursive:true});
    const developmentIndex = await readJson(framework.moduleIndexPath);
    await writeFile(join(developmentFolder, "index.json"), JSON.stringify(developmentIndex));
    const files = ["/index.json", ...developmentIndex.files.map(file => file.path)];
    for (const path of files) {
        publishedResources.set(developmentRoute + path.slice(1).split("/").map(encodeURIComponent).join("/"), join(developmentFolder, path));
    }
    const developmentScript = new URL("sw.js", base);
    developmentScript.searchParams.set("src", app + developmentRoute + "bootstrap/sw.js");
    const applicationPath = join(workspace, site.name, "index.js");
    const application = await readFile(applicationPath, "utf8");
    const mixedCatalog = JSON.parse(catalog);
    mixedCatalog.modules.xshell.versions[framework.version] = development;
    try {
        await writeFile(catalogPath, JSON.stringify(mixedCatalog));
        const { script } = editEmbeddedApplication(application, config => { config.environment = "Development"; });
        await writeFile(applicationPath, script);
        await browse("development", base, async page => {
            await waitForPage(page, home);
            await assertWorker(page, developmentScript.href);

            // Start the normal application entry on an already-open document so navigation cannot supply the update check.
            await page.navigate(base + "worker-fixture");
            await waitFor(page, 'document.title === "Worker fixture"', "The Development worker fixture did not load");
            await assertWorker(page, developmentScript.href);
            await page.evaluate(`(() => {
                history.replaceState(null, "", ${JSON.stringify(base)});
                globalThis.workerUpdates = [];
                const update = ServiceWorkerRegistration.prototype.update;
                ServiceWorkerRegistration.prototype.update = function() {
                    workerUpdates.push([this.active.scriptURL, this.updateViaCache]);
                    return update.call(this);
                };
            })()`);
            await writeFile(join(developmentFolder, "bootstrap", "sw.js"), Buffer.concat([original, Buffer.from("\n// Mutable development update.\n")]));
            await page.evaluate(`import(${JSON.stringify(base + "index.js")}).then(() => true)`);
            await waitForPage(page, home);
            assert.deepEqual(await page.evaluate("workerUpdates"), [[developmentScript.href, "none"]]);
            await waitFor(page, `navigator.serviceWorker.ready.then(registration => registration.waiting?.scriptURL === ${JSON.stringify(developmentScript.href)})`,
                "The browser did not detect the edited Development worker");
        });
    } finally {
        for (const path of publishedResources.keys()) if (path.startsWith(developmentRoute)) publishedResources.delete(path);
        await writeFile(applicationPath, application);
        await writeFile(catalogPath, catalog);
    }
    console.log(`Verified ${firefox ? "Firefox" : "Chromium"} worker integrity, digest reuse, protocol compatibility, waiting, restart and Development updates`);
}

async function assertWorker(page, scriptUrl) {
    // Compare the installed worker's identity rather than a value sent in a readiness message.
    await waitFor(page, `navigator.serviceWorker.controller?.scriptURL === ${JSON.stringify(scriptUrl)}`,
        "The selected framework worker did not control the application");
}

function editEmbeddedApplication(script, edit) {
    // Rewrite the JSON string literal when a static fixture needs a different deployment configuration.
    const binding = /^(const applicationJson = )(.+);$/m;
    const match = script.match(binding);
    assert.ok(match, "Missing embedded application configuration");
    const application = JSON.parse(JSON.parse(match[2]));
    edit(application);
    const rendered = script.replace(binding, () => match[1] + JSON.stringify(JSON.stringify(application)) + ";");
    return { script: rendered, application };
}

async function verifyModuleIndexIntegrity(packages) {
    // Exercise native Fetch with generated module indexes and the real bootstrap at a prefixed mount.
    site = {name: "prefix", prefix: "/apps/demo"};
    const app = localhostOrigin(appServer), base = app + site.prefix;
    const catalogPath = join(repository, "index.json");
    const originalCatalog = await readFile(catalogPath);
    const updateDigest = (id, digest, size) => {
        const catalog = JSON.parse(originalCatalog);
        const file = physicalFile(catalog.modules[id].versions[packages.get(id).version], "/index.json");
        file.hash = rawHash(digest);
        if (size !== undefined) file.size = size;
        return writeFile(catalogPath, JSON.stringify(catalog));
    };
    const wrongDigest = sri("different module index bytes");
    const optionalId = "x-test", optional = packages.get(optionalId);
    const optionalBase = "/repository/" + optional.entry.baseUrl;
    const optionalUrl = optionalBase + "index.json";
    const alternatePath = join(repository, optionalId, "index.json");
    const writeAlternate = integrity => writeFile(alternatePath, JSON.stringify({ type: "repository", modules: { [optionalId]: { versions: {
        [optional.version]: { ...optional.entry, baseUrl: optionalBase, files: optional.entry.files.map(file => file.path === "/index.json" ? { ...file, hash: rawHash(integrity) } : file) }
    } } } }));
    const indexPath = join(workspace, "prefix", "index.js"), index = await readFile(indexPath, "utf8");
    const workerPath = join(workspace, "prefix", "sw.js"), worker = await readFile(workerPath, "utf8");
    try {
        // Advertise the same immutable URL from two catalogs with independently selected digests.
        await writeAlternate(wrongDigest);
        const updated = editEmbeddedApplication(index, application => {
            application.repositories.push(`/repository/${optionalId}/index.json`);
        });
        await writeFile(indexPath, updated.script);
        await writeFile(workerPath, worker.replace(/(const repositories = )(.+);/, (_, prefix) =>
            prefix + JSON.stringify(updated.application.repositories) + ";"));
        cacheableIndex = optional.moduleIndexPath;
        await withChromiumPage(join(workspace, "profile-module-index-inspection"), async page => {
            await page.send("Page.navigate", {url: base + "/"});
            await waitForPage(page, home);
            const config = await effectiveConfig(page);
            assert.equal(config.app.basePath, site.prefix);
            assert.equal(config.app.repositories.length, 2);
            await installPhase6Services(page, base + config.xshell.assets.path + "/xshell.js");
            const inspect = options => `phase6.modules.getRepositoryModule(${JSON.stringify(optionalId)}, ${JSON.stringify(options)})`;
            const version = optional.version;
            const before = countDownloads(app + optionalUrl);
            assert.equal(await page.evaluate(`${inspect({})}.then(result => result.repositoryPosition)`), 0);
            assert.equal(await page.evaluate(`${inspect({version, repositoryPosition: 0})}.then(result => result.definition.version)`), version);
            assert.equal(countDownloads(app + optionalUrl), before + 1, "Inspection did not reuse the fresh HTTP cache entry");
            const rejected = options => page.evaluate(`${inspect(options)}.then(
                result => ({definition:result.definition}), error => ({message:error.message, cause:error.cause?.name}))`);
            const failure = {message: `Cannot fetch module index: ${optionalId}@${version} (${app + optionalUrl})`, cause: "TypeError"};
            assert.deepEqual(await rejected({version, repositoryPosition: 1}), failure);
            assert.equal(countDownloads(app + optionalUrl), before + 1, "The mismatched digest should be checked against the cached response");

            // Change the preferred catalog's digest while leaving a valid alternative available.
            await updateDigest(optionalId, wrongDigest);
            await writeAlternate("sha256-" + Buffer.from(physicalFile(optional.entry, "/index.json").hash, "hex").toString("base64"));
            assert.deepEqual(await rejected({version}), failure);
            assert.equal(await page.evaluate(`${inspect({version, repositoryPosition: 1})}.then(result => result.definition.version)`), version);
            assert.equal(countDownloads(app + optionalUrl), before + 1);
        });
    } finally {
        cacheableIndex = undefined;
        await writeFile(catalogPath, originalCatalog);
        await writeFile(indexPath, index);
        await writeFile(workerPath, worker);
        await rm(alternatePath, {force: true});
    }

    // Restore each generated artifact before the next request and keep the catalog digest well formed.
    await withChromiumPage(join(workspace, "profile-module-index-failures"), async page => {
        for (const [name, id, cross] of [
            ["content", "x-demo", false], ["whitespace", "xshell", false], ["digest", "x-chart", true], ["semantic", "x-demo", false]
        ]) {
            site = cross ? {name: "cross", prefix: ""} : {name: "prefix", prefix: "/apps/demo"};
            const {entry, moduleIndexPath, version} = packages.get(id);
            const original = await readFile(moduleIndexPath);
            const indexUrl = `${cross ? origin(repoServer) : app}/repository/${entry.baseUrl}index.json`;
            const navigation = app + site.prefix + `/?integrity-test=${name}`;
            const downloads = countDownloads(indexUrl);
            const events = page.events.length;
            try {
                if (name === "whitespace") await writeFile(moduleIndexPath, Buffer.concat([original, Buffer.from("\n ")]));
                else if (name === "digest") await updateDigest(id, wrongDigest);
                else {
                    const moduleIndex = JSON.parse(original);
                    if (name === "semantic") moduleIndex.version = "99.0.0";
                    else moduleIndex.label += " (changed)";
                    const bytes = JSON.stringify(moduleIndex);
                    await writeFile(moduleIndexPath, bytes);
                    if (name === "semantic") await updateDigest(id, sri(bytes), Buffer.byteLength(bytes));
                }
                await page.send("Page.navigate", {url: navigation});
                await waitFor(page, `location.href === ${JSON.stringify(navigation)} &&
                    document.querySelector("main h1")?.textContent === "Application failed to start"`, `Bootstrap accepted ${name} fixture`);
                const message = name === "semantic" ? `Module index identity or version does not match the repository selection: ${indexUrl}` : `Cannot fetch module index: ${id}@${version} (${indexUrl})`;
                assert.equal(await page.evaluate('document.querySelector("main pre").textContent'), message);
                assert.equal(countDownloads(indexUrl), downloads + 1, `${name} scenario retried or skipped the module index`);
                if (id === "xshell") {
                    const bootstrapUrl = new URL("bootstrap/index.js", indexUrl).href;
                    const eventsSinceNavigation = page.events.slice(events);
                    const bootstrap = eventsSinceNavigation.findIndex(({method, params}) =>
                        method === "Network.responseReceived" && params.response.url === bootstrapUrl);
                    const descriptor = eventsSinceNavigation.findIndex(({method, params}) =>
                        method === "Network.requestWillBeSent" && params.request.url === indexUrl);
                    assert.ok(bootstrap >= 0 && descriptor > bootstrap, "The framework module index must follow Bootstrap loading.");
                }
                assert.ok(!page.events.slice(events).some(({method, params}) =>
                    method === "Runtime.consoleAPICalled" && params.args[0]?.value === "bootstrap: xshell: init"));
            } finally {
                await writeFile(moduleIndexPath, original);
                await writeFile(catalogPath, originalCatalog);
            }
        }
        // Confirm the same cross-origin host accepts the restored digest under ordinary CORS and CSP.
        site = {name: "cross", prefix: ""};
        await page.send("Page.navigate", {url: app + "/"});
        await waitForPage(page, home);
        assert.equal(new URL((await effectiveConfig(page)).modules["x-chart"].configUrl).origin, origin(repoServer));
    });
    console.log("Verified native module index integrity for startup and inspection, including cached and cross-origin responses");
}

async function verifyZipIntegrity(packages) {
    const app = localhostOrigin(appServer), base = app + "/apps/demo/";
    const cacheName = "xshell-sw-verified-packages-apps-demo";
    const framework = packages.get("xshell"), root = packages.get("x-demo"), alternate = packages.get("x-chart");
    const archiveUrl = (origin, info) => new URL("module.zip", `${origin}/repository/${info.entry.baseUrl}index.json`).href;
    const asset = (mount, id, info, path) => `${mount}_assets/${id}/${info.version}.${info.hash}/${path}`;
    const status = (page, url) => page.evaluate(`fetch(${JSON.stringify(url)}).then(response => response.status)`);
    const rootZip = archiveUrl(app, root), frameworkZip = archiveUrl(app, framework);
    const rootKey = packageCacheKey(base, rootZip, root.zipHash), frameworkKey = packageCacheKey(base, frameworkZip, framework.zipHash);
    const rootResource = asset(base, "x-demo", root, "pages/index.js");
    const catalogPath = join(repository, "index.json"), catalogBytes = await readFile(catalogPath);
    const wrongDigest = fileMetadata("/module.zip", "different archive bytes").hash;

    // Keep module indexes cryptographically valid while independently changing ZIP bytes or the expected ZIP digest.
    for (const [name, id, info, cross] of [
        ["modified", "xshell", framework, false], ["swapped", "x-demo", root, true],
        ["wrong-digest", "x-demo", root, false], ["invalid-structure", "x-demo", root, false]
    ]) {
        site = cross ? {name: "cross", prefix: ""} : {name: "prefix", prefix: "/apps/demo"};
        const mount = `${app}${site.prefix}/`, physical = cross ? origin(repoServer) : app;
        const zipUrl = archiveUrl(physical, info);
        const resource = asset(mount, id, info, id === "xshell" ? "xshell.js" : "pages/index.js");
        const archive = await readFile(info.archivePath);
        const before = countDownloads(zipUrl);
        try {
            if (name === "modified") await writeFile(info.archivePath, Buffer.concat([archive, Buffer.from("modified")]));
            if (name === "swapped") await writeFile(info.archivePath, await readFile(alternate.archivePath));
            if (name === "wrong-digest" || name === "invalid-structure") {
                const catalog = JSON.parse(catalogBytes);
                const invalid = Buffer.from("This is not a ZIP file");
                if (name === "invalid-structure") await writeFile(info.archivePath, invalid);
                const entry = catalog.modules[id].versions[info.version];
                const zip = physicalFile(entry, "/module.zip");
                if (name === "wrong-digest") zip.hash = wrongDigest;
                else Object.assign(zip, fileMetadata("/module.zip", invalid));
                await writeFile(catalogPath, JSON.stringify(catalog));
            }
            await withChromiumPage(join(workspace, "profile-zip-" + name), async page => {
                await page.send("Page.navigate", {url: mount});
                // The native browser must have reached the ZIP request through the selected verified module index.
                for (let attempt = 0; attempt < 160 && countDownloads(zipUrl) === before; attempt++) await delay(100);
                assert.ok(countDownloads(zipUrl) > before, `${name} never reached the ZIP request`);
                assert.equal(await status(page, resource), 502, `${name} ZIP served a resource`);
                assert.equal(await findCachedZip(page, zipUrl), false, `${name} ZIP entered Cache Storage`);
                if (id === "xshell") {
                    await waitFor(page, 'document.querySelector("main h1")?.textContent === "Application failed to start"',
                        "Bootstrap initialized with a modified framework ZIP");
                }
            });
        } finally {
            await writeFile(info.archivePath, archive);
            await writeFile(catalogPath, catalogBytes);
        }
    }

    // Restart Chromium in the same profile to exercise durable mappings and bytes without a memory index.
    site = {name: "prefix", prefix: "/apps/demo"};
    const profile = join(workspace, "profile-zip-restart");
    const corruptCache = page => page.evaluate(`(async () => {
        const cache = await caches.open(${JSON.stringify(cacheName)});
        const wrongArchive = await cache.match(${JSON.stringify(frameworkKey)});
        await cache.put(${JSON.stringify(rootKey)}, wrongArchive);
    })()`);
    const rootMapping = page => page.evaluate(`new Promise((resolve, reject) => {
        const request = indexedDB.open("apps-demo-xshell-sw", 3);
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
            const db = request.result;
            const tx = db.transaction("state", "readonly");
            const store = tx.objectStore("state"), read = store.get("state");
            tx.oncomplete = () => { db.close(); resolve(read.result?.rules.find(rule => rule.dst === ${JSON.stringify(rootZip)})); };
            tx.onabort = () => { db.close(); reject(tx.error); };
        };
    })`);
    const open = async page => {
        await page.send("Page.navigate", {url: base});
        await waitForPage(page, home);
        assert.equal(await status(page, rootResource), 200);
    };
    await withChromiumPage(profile, async page => {
        // Seed obsolete SRI mappings and cache keys before installing the updated worker.
        const catalogUrl = app + "/repository/index.json";
        await page.send("Page.navigate", {url: catalogUrl});
        await waitFor(page, `location.href === ${JSON.stringify(catalogUrl)}`, "The repository fixture did not load");
        const workerPath = join(workspace, site.name, "sw.js");
        const workerScript = await readFile(workerPath);
        const workerUrl = new URL("sw.js", base);
        const installed = new URL(workerUrl);
        installed.search = new URLSearchParams({ src: app + "/repository/" + framework.entry.baseUrl + "bootstrap/sw.js",
            hash: physicalFile(framework.entry, "/bootstrap/sw.js").hash });
        const installWorker = script => page.evaluate(`(async () => {
            const registration = await navigator.serviceWorker.register(${JSON.stringify(script.href)},
                {scope:${JSON.stringify(base)}, type:"classic", updateViaCache:"none"});
            const worker = registration.installing ?? registration.waiting ?? registration.active;
            if (!worker) throw new Error("Missing Service Worker");
            if (worker.state !== "activated") await new Promise((resolve, reject) => {
                worker.addEventListener("statechange", () => {
                    if (worker.state === "activated") resolve();
                    if (worker.state === "redundant") reject(new Error("Service Worker failed to activate"));
                });
            });
        })()`);
        try {
            await writeFile(workerPath,
                'self.addEventListener("install", event => event.waitUntil(self.skipWaiting()));');
            await installWorker(workerUrl);
        } finally {
            await writeFile(workerPath, workerScript);
        }
        await page.evaluate(`(async () => {
            const obsolete = await caches.open("xshell-sw-packages-apps-demo");
            const bytes = await fetch(${JSON.stringify(rootZip)});
            await obsolete.put(${JSON.stringify(rootZip)}, bytes.clone());
            const legacyKey = new URL("?" + new URLSearchParams({url:${JSON.stringify(rootZip)},
                integrity:${JSON.stringify("sha256-" + Buffer.from(root.zipHash, "hex").toString("base64"))}}), ${JSON.stringify(base)});
            await (await caches.open(${JSON.stringify(cacheName)})).put(legacyKey.href, bytes);
            await new Promise((resolve, reject) => {
                const request = indexedDB.open("apps-demo-xshell-sw", 2);
                request.onupgradeneeded = () => request.result.createObjectStore("state").put({
                    rules: [{src:${JSON.stringify(rootResource.slice(0, -"/pages/index.js".length))}, dst:"https://obsolete.invalid/module.zip", integrity:${JSON.stringify("sha256-" + Buffer.from(root.zipHash, "hex").toString("base64"))}}]
                }, "state");
                request.onsuccess = () => { request.result.close(); resolve(); };
                request.onerror = () => reject(request.error);
            });
        })()`);
        await installWorker(installed);
        const before = countDownloads(rootZip);
        const started = performance.now();
        await open(page);
        console.log(`Cold prefixed production startup: ${Math.round(performance.now() - started)} ms`);
        assert.equal((await rootMapping(page)).hash, root.zipHash);
        assert.equal(countDownloads(rootZip), before + 1, "The worker reused an obsolete cache entry");
        assert.equal(await page.evaluate('caches.has("xshell-sw-packages-apps-demo")'), true, "An ambiguous cache name was removed");
    });
    const loaded = countDownloads(rootZip);
    assert.ok(loaded > 0);
    await withChromiumPage(profile, async page => {
        const started = performance.now();
        await open(page);
        console.log(`Warm prefixed production startup after browser restart: ${Math.round(performance.now() - started)} ms`);
        assert.equal((await rootMapping(page)).hash, root.zipHash);
        assert.equal(await findCachedZip(page, rootZip), true);
        assert.equal(countDownloads(rootZip), loaded, "The valid current-format ZIP was downloaded again after restart");
        await corruptCache(page);
    });
    await withChromiumPage(profile, async page => {
        await open(page);
        assert.equal(countDownloads(rootZip), loaded + 1, "A corrupt cached ZIP was not recovered exactly once");
        const repaired = await page.evaluate(`caches.match(${JSON.stringify(rootKey)}, {cacheName: ${JSON.stringify(cacheName)}})
            .then(response => response.arrayBuffer()).then(bytes => crypto.subtle.digest("SHA-256", bytes))
            .then(digest => Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join(""))`);
        assert.equal(repaired, root.zipHash);
        assert.equal(await findCachedZip(page, frameworkZip), true);
        await corruptCache(page);
    });
    const archive = await readFile(root.archivePath);
    try {
        await writeFile(root.archivePath, await readFile(alternate.archivePath));
        await withChromiumPage(profile, async page => {
            await page.send("Page.navigate", {url: base});
            await waitFor(page, 'navigator.serviceWorker.controller', "The restarted worker did not control the application");
            assert.equal(await status(page, rootResource), 502);
            assert.equal(await findCachedZip(page, rootZip), false);
            assert.equal(await findCachedZip(page, frameworkZip), true);
        });
    } finally {
        await writeFile(root.archivePath, archive);
    }
    await withChromiumPage(profile, open);

    await withChromiumPage(join(workspace, "profile-zip-cross"), async page => {
        // Check activation cleanup in native Cache Storage with an unambiguous root deployment.
        site = {name: "root", prefix: ""};
        const catalogUrl = app + "/repository/index.json";
        await page.send("Page.navigate", {url: catalogUrl});
        await waitFor(page, `location.href === ${JSON.stringify(catalogUrl)}`, "The repository fixture did not load");
        await page.evaluate('Promise.all(["xshell-sw-packages", "xshell-sw-packages-other", "application-cache"].map(name => caches.open(name))).then(() => true)');
        site = {name: "cross", prefix: ""};
        await page.send("Page.navigate", {url: app + "/"});
        await waitForPage(page, home);
        assert.equal(await findCachedZip(page, archiveUrl(origin(repoServer), root)), true);
        const names = await page.evaluate("caches.keys()");
        assert.equal(names.includes("xshell-sw-packages"), false);
        for (const name of ["xshell-sw-packages-other", "application-cache", "xshell-sw-verified-packages"]) assert.ok(names.includes(name), name);
    });
    console.log("Verified ZIP integrity in Chromium with same-origin, cross-origin and restarted workers");
}

async function runSite(packages, name, prefix, {startupOnly = false} = {}) {
    site = {name, prefix};
    requests.length = 0;
    const app = localhostOrigin(appServer);
    const packageOrigin = name === "cross" ? origin(repoServer) : app;
    const base = app + prefix;
    const first = packages.get("x-demo");
    const zipUrl = (id, info) => `${packageOrigin}/repository/${id}/${info.version}.${info.hash}/module.zip`;
    const assets = (id, info) => `${prefix}/_assets/${id}/${info.version}.${info.hash}`;
    const profile = join(workspace, "profile-" + name);
    const firstZip = zipUrl("x-demo", first);
    await withChromiumPage(profile, async page => {
        await page.send("Page.navigate", {url: base + "/"});
        await waitForPage(page, home);
        const config = await effectiveConfig(page);
        assert.equal(config.app.id, "x-demo");
        assert.ok(!Object.hasOwn(config.modules, "x-identity"));
        assert.ok(!Object.hasOwn(config.xshell.services, "principal"));
        assert.equal(config.xshell.services.authenticatedFetch.contract, "authenticated-fetch");
        assert.equal(config.app.environment, "Production");
        assert.equal(config.app.basePath, prefix);
        assert.equal(config.app.params.integration, "packed + static");
        assert.ok(!requests.some(request => request.url === base + "/index.json"), "Startup must not request an application index");
        assert.ok(!requests.some(({url}) => /\/bootstrap\.[a-z0-9-]+\.zip$/.test(url)), "Startup must not request a deployment archive");
        assert.equal(Object.hasOwn(config.modules["x-demo"], "package"), false);
        if (startupOnly && name === "prefix") {
            const manifestUrl = base + "/manifest.webmanifest";
            assert.equal(await page.evaluate("document.querySelector('link[rel=manifest]')?.href"), manifestUrl);
            assert.equal(await page.evaluate(`fetch(${JSON.stringify(manifestUrl)}).then(response => response.json()).then(manifest => manifest.scope)`), prefix + "/");
            assert.equal(await page.evaluate(`fetch(${JSON.stringify(base + "/icons/x-demo.svg")}).then(response => response.ok)`), true);
        }
        const { type, modules, ...repositoryMetadata } = developmentCatalog;
        assert.deepEqual(config.app.repositories, [{ ...repositoryMetadata, url: packageOrigin + "/repository/index.json" }]);
        assert.equal(config.xshell.services.temp.options.providers.default.options.url, prefix + "/temp");
        assert.equal(config.xshell.services.areas.options.default, "cookbook");
        assert.ok(config.xshell.services.menus.options.definitions.cookbook);
        assert.equal(config.xshell.assets.basePath, "/_assets");
        assert.equal(await page.evaluate("isSecureContext"), true);
        const frameworkWorker = new URL(base + "/sw.js");
        const framework = packages.get("xshell");
        frameworkWorker.search = new URLSearchParams({ src: packageOrigin + "/repository/" + framework.entry.baseUrl + "bootstrap/sw.js",
            hash: physicalFile(framework.entry, "/bootstrap/sw.js").hash });
        assert.deepEqual(await page.evaluate("(async () => { const registration = await navigator.serviceWorker.ready; return [registration.scope, navigator.serviceWorker.controller.scriptURL]; })()"),
            [base + "/", frameworkWorker.href]);

        // Check the actual generations, resolver entry and mapping targets used by the browser.
        const ordered = new Set(["xshell"]);
        function visit(id) {
            if (ordered.has(id)) return;
            for (const dependency of Object.keys(packages.get(id).entry.dependencies)) visit(dependency);
            ordered.add(id);
        }
        visit("x-demo");
        assert.deepEqual(Object.keys(config.modules), [...ordered].slice(1));
        const physical = await activeModuleAssets(page, config);
        for (const id of ordered) {
            const info = packages.get(id);
            const definition = id === "xshell" ? config.xshell : config.modules[id];
            assert.equal(definition.hash, info.hash);
            assert.equal(definition.assets.path, assets(id, info).slice(prefix.length));
            assert.deepEqual(physical[id], { url: zipUrl(id, info), hash: info.zipHash, size: physicalFile(info.entry, "/module.zip").size });
            assert.equal(definition.configUrl, `${packageOrigin}/repository/${info.entry.baseUrl}index.json`);
            assert.ok(countDownloads(definition.configUrl), definition.configUrl);
            assert.equal(countDownloads(`${packageOrigin}/repository/${id}/index.json`), 0, id);
        }
        const virtualRequests = () => page.events.filter(event => event.method === "Network.responseReceived")
            .map(event => event.params.response).filter(response => response.url.startsWith(base + "/_assets/"));
        assert.ok(virtualRequests().some(response => response.url === app + assets("xshell", packages.get("xshell")) + "/xshell.js" && response.fromServiceWorker));
        assert.ok(virtualRequests().some(response => response.url.includes("/state-engines/")));
        assert.ok(virtualRequests().some(response => response.url.includes("/render-engines/")));
        assert.ok(virtualRequests().some(response => response.url.includes("/services/navigation.js")));
        const xPath = config.modules.x.assets.path;
        await verifyTimer(page, config);
        for (const path of ["/contracts/timer.json", "/services/timer.js"]) {
            assert.ok(config.modules.x.files.some(file => file.path === xPath + path), path);
            assert.ok(virtualRequests().some(response => response.url === base + xPath + path && response.fromServiceWorker), path);
        }
        const shortcuts = config.xshell.services.shortcuts;
        assert.deepEqual(shortcuts, {contract: "shortcuts", implementation: xPath + "/services/shortcuts.js", lifetime: "singleton"});
        assert.equal(config.xshell.resolver.contract.shortcuts.moduleId, "x");
        for (const path of ["/contracts/shortcuts.json", "/services/shortcuts.js"]) {
            assert.ok(config.modules.x.files.some(file => file.path === xPath + path), path);
            assert.ok(virtualRequests().some(response => response.url === base + xPath + path && response.fromServiceWorker), path);
        }
        assert.equal(virtualRequests().some(response => response.url.includes(".dev/")), false);
        const xshellAssets = assets("xshell", packages.get("xshell"));
        assert.ok(config.xshell.files.some(file => file.path === config.xshell.assets.path + "/utils/storage-names.js"));
        assert.ok(virtualRequests().some(response => response.url === app + xshellAssets + "/utils/storage-names.js" && response.fromServiceWorker));
        assertPhysicalBootstrap(page, config);
        if (startupOnly) {
            const deepUrl = base + "/cookbook/hello/Production";
            await page.send("Page.navigate", {url: deepUrl});
            await waitForPage(page, "Pages can expose public properties");
            await waitFor(page, `(${domMatches})("x-datafield", "Production")`, "The friendly route parameter did not render");
            await page.send("Page.reload");
            await waitForPage(page, "Pages can expose public properties");
            await waitFor(page, `(${domMatches})("x-datafield", "Production")`, "The friendly route parameter did not render");
            assert.equal((await effectiveConfig(page)).app.repositories[0].url, packageOrigin + "/repository/index.json");
            assertBrowserHealthy(page);
            return;
        }
        assert.equal(config.xshell.services.dialog.implementation, xPath + "/services/dialog.js");
        await verifyDialog(page, config);
        for (const path of ["/contracts/dialog.json", "/services/dialog.js", "/pages/dialog-confirm.js"]) {
            assert.ok(virtualRequests().some(response => response.url === base + xPath + path && response.fromServiceWorker), path);
        }
        await verifyVault(page, app + xshellAssets + "/xshell.js");
        assert.ok(virtualRequests().some(response => response.url === app + xshellAssets + "/services/vault/vault.js" && response.fromServiceWorker));
        assert.ok(virtualRequests().some(response => response.url === app + xshellAssets + "/services/authenticated-fetch.js" && response.fromServiceWorker));
        // The host never serves virtual asset files directly, including the worker and its imports.
        assert.equal(requests.some(request => request.url.startsWith(app + xshellAssets + "/services/vault/")), false);

        // Fetch multiple resources concurrently from the same package and verify Cache Storage contains its physical ZIP key.
        const xAssets = assets("x", packages.get("x"));
        const mime = await page.evaluate(`Promise.all(${JSON.stringify([xAssets + "/styles/shared.css", xAssets + "/icons/x-home.svg"])}
            .map(async url => { const response = await fetch(url); if (!response.ok) throw new Error(url + " " + response.status);
                return response.headers.get("Content-Type"); }))`);
        assert.match(mime[0], /^text\/css/);
        assert.match(mime[1], /^image\/svg\+xml/);
        assert.equal(countDownloads(zipUrl("x", packages.get("x"))), 1);
        assert.equal(await findCachedZip(page, firstZip), true);

        // Open a friendly route and a precompiled HTML Page through the normal application host.
        await page.send("Page.navigate", {url: base + "/cookbook/hello/Production"});
        await waitForPage(page, "Pages can expose public properties");
        await waitFor(page, `(${domMatches})("x-datafield", "Production")`, "The friendly route parameter did not render");
        await page.send("Page.navigate", {url: base + "/cookbook/pages/basic"});
        await waitForPage(page, "A Page defines the content displayed by XShell.");
        await waitFor(page, `(${clickHtmlPageLink})()`, "The Basic Page's HTML Page link did not render");
        await waitForPage(page, htmlPage);
        assert.ok(virtualRequests().some(response => response.url.endsWith("/02-html-page.js") && response.fromServiceWorker));
        assert.equal(countDownloads(firstZip), 1);
        assertBrowserHealthy(page);

        if (name === "root") {
            // Publish a changed resource at the same version and reload the same Chromium profile.
            const original = await snapshot([first.moduleIndexPath, first.archivePath]);
            const copy = join(workspace, "changed", "x-demo");
            await cp(join(resources, "x-demo"), copy, {recursive: true});
            const file = join(copy, "pages", "index.js");
            await writeFile(file, (await readFile(file, "utf8")).replaceAll(home, changedHome));
            const unicodeFile = "ma\u00f1ana.txt";
            await writeFile(join(copy, unicodeFile), "UTF-8 package resource");
            await writeFile(join(copy, "empty.txt"), "");
            const compiledPath = "pages/02-pages/02-html-page.js";
            const sourceManifest = join(copy, "index.jsonc");
            const changedManifest = JSON.parse((await readFile(sourceManifest, "utf8")).replace(/^\s*\/\/[^\r\n]*/gm, ""));
            changedManifest.package = {publish: ["/" + compiledPath, "/empty.txt"]};
            await writeFile(sourceManifest, JSON.stringify(changedManifest));
            await pack(copy, "--keep-generations");
            const updated = (await readJson(join(repository, "index.json"))).modules["x-demo"].versions[first.version];
            const updatedHash = updated.baseUrl.split("/").at(-2).slice(first.version.length + 1);
            assert.notEqual(updatedHash, first.hash);
            assert.deepEqual(await snapshot([first.moduleIndexPath, first.archivePath]), original);
            const next = {...first, entry: updated, hash: updatedHash};
            const physicalPath = "/repository/" + updated.baseUrl + compiledPath;
            publishedResources.set(physicalPath, join(repository, physicalPath.slice("/repository/".length)));
            await page.send("Page.navigate", {url: base + "/"});
            await waitForPage(page, changedHome);
            const effective = (await effectiveConfig(page)).modules["x-demo"];
            assert.equal(effective.assets.path, assets("x-demo", next));
            assert.equal(effective.package, undefined);
            const copies = await page.evaluate(`Promise.all(${JSON.stringify([physicalPath, assets("x-demo", next) + "/" + compiledPath])}
                .map(async url => { const response = await fetch(url); if (!response.ok) throw new Error(url + " " + response.status); return response.text(); }))`);
            assert.equal(copies[0], copies[1]);
            assert.match(copies[0], /export default/);
            const probe = await page.evaluate(`Promise.all(${JSON.stringify([assets("x-demo", next) + "/" + encodeURIComponent(unicodeFile), assets("x-demo", next) + "/empty.txt"])}
                .map(async url => { const response = await fetch(url); if (!response.ok) throw new Error(url + " " + response.status); return response.text(); }))`);
            assert.deepEqual(probe, ["UTF-8 package resource", ""]);
            const nextZip = zipUrl("x-demo", next);
            const cached = await Promise.all([findCachedZip(page, firstZip), findCachedZip(page, nextZip)]);
            assert.deepEqual(cached, [true, true]);
            const historicalContent = await page.evaluate(`fetch(${JSON.stringify(assets("x-demo", first) + "/pages/index.js")})
                .then(response => { if (!response.ok) throw new Error("Historical asset " + response.status); return response.text(); })`);
            assert.ok(historicalContent.includes(home));
            assert.equal(countDownloads(nextZip), 1);
            assert.equal(countDownloads(firstZip), 1);

            // Reselect the historical generation and render it from its existing cache entry.
            assert.deepEqual(await pack(join(resources, "x-demo"), "--keep-generations"), [first.moduleIndexPath]);
            await page.send("Page.reload");
            await waitForPage(page, home);
            assert.equal((await effectiveConfig(page)).modules["x-demo"].assets.path, assets("x-demo", first));
            assert.equal(countDownloads(firstZip), 1);
            assert.deepEqual(await snapshot([first.moduleIndexPath, first.archivePath]), original);
            assertBrowserHealthy(page);
            console.log("Verified catalog replacement, historical generation reuse and reload from ZIPs");
        }
        assert.ok(countDownloads(packageOrigin + "/repository/index.json"));
        assert.equal(requests.some(request => /\/_assets\//.test(request.url)), false, "Virtual assets must be served by the Service Worker");
        if (name === "root") {
            await verifyDatasets(page, base);
            for (const path of ["/schemas/dataset.schema.json", "/datasets/status-explorer.json"]) {
                assert.ok(virtualRequests().some(response => response.url.endsWith(path) && response.fromServiceWorker), path);
            }
            console.log("Verified DataSet processing from production ZIPs");
            await verifyDomainPicker(page, base);
            console.log("Verified searchable picker from production ZIPs");
        }
    });
    if (name === "root" && !startupOnly) {
        // Restart Chromium in the same profile to exercise persistent Cache Storage without the previous worker's memory.
        await withChromiumPage(profile, async page => {
            await page.send("Page.navigate", {url: base + "/"});
            await waitForPage(page, home);
            assert.equal(await findCachedZip(page, firstZip), true);
            assert.equal(countDownloads(firstZip), 1);
            assertBrowserHealthy(page);
        });
    }
    console.log("Verified " + name + " browser hosting");
}

try {
    await Promise.all([listen(appServer), listen(repoServer)]);
    console.log(origin(repoServer));
    const input = createInterface({input: process.stdin});
    const [ready] = await once(input, "line");
    input.close();
    assert.equal(ready, "ready");
    if (["development-filesystem", "development-temp", "development-without-temp"].includes(scenario)) await runHostedCookbook();
    else await runPackedScenarios();
} finally {
    for (const server of [appServer, repoServer]) {
        server.close();
        server.closeAllConnections();
    }
}

async function runPackedScenarios() {
    // Verify packaging and the scenario's browser behavior through the same repository servers.
    const usesBootstrapArchives = scenario === "bootstrap" || scenario === "bootstrap-firefox";
    const source = usesBootstrapArchives ? await prepareBootstrapSource() : scenario === "accounts" ? accountsSource : resources;
    if (scenario === "accounts") {
        // Install a fixture Provider in an independently versioned module without modifying the authored Cookbook.
        await cp(resources, source, {recursive:true});
        const providers = join(source, "x-demo", "providers");
        await mkdir(providers, {recursive:true});
        const fixture = await readFile(new URL("../fixtures/accounts-provider.mjs", import.meta.url));
        await writeFile(join(providers, "accounts-test.js"), fixture);
    }
    const first = await pack(source);
    const {files, packages} = await verifyRepository();
    assert.deepEqual(first, [...packages.keys()].sort().map(id => packages.get(id).moduleIndexPath));
    const original = await snapshot(files);
    assert.deepEqual(await pack(source), first);
    assert.deepEqual(await snapshot(files), original);
    console.log(`Verified ${packages.size} bundled archives and unchanged repack`);
    if (usesBootstrapArchives) await extractBootstrapSites(packages.get("x-demo"));
    if (scenario === "production-temp") {
        await runHostedCookbook({packed: true});
    } else if (scenario === "accounts") {
        await runHostedCookbook();
        await runHostedCookbook({packed:true});
        console.log("Verified Accounts in Development and Production");
    } else if (scenario === "zip-integrity") {
        await verifyZipIntegrity(packages);
    } else if (scenario === "module-index-integrity") {
        await verifyModuleIndexIntegrity(packages);
        await runHostedCookbook();
    } else if (scenario === "charts") {
        await verifyPackedCharts(packages, "root", "");
        await verifyPackedCharts(packages, "prefix", "/apps/demo");
        await runHostedCookbook();
        console.log("Verified packed Cookbook charts");
    } else if (scenario === "identity-preferences") {
        await verifyPackedIdentityPreferences(packages);
    } else if (scenario === "identity-preferences-firefox") {
        await verifyFirefoxIdentityPreferences(packages);
    } else if (scenario === "filesystem-authentication") {
        await verifyPackedFilesystemAuthentication();
    } else if (scenario === "profiles") {
        await verifyConcurrentProfiles(packages);
    } else if (scenario === "bootstrap-firefox") {
        for (const [name, prefix] of [["root", ""], ["prefix", "/apps/demo"], ["cross", ""]]) {
            site = {name, prefix};
            const base = localhostOrigin(appServer) + prefix;
            const since = requests.length;
            await withFirefoxPage(join(workspace, "archive-firefox-" + name), base + "/", async page => {
                await waitForPage(page, home);
                assert.equal(await page.evaluate("navigator.serviceWorker.ready.then(registration => registration.scope)"), base + "/");
            });
            const repositoryOrigin = name === "cross" ? origin(repoServer) : localhostOrigin(appServer);
            assert.ok(requests.slice(since).some(request => request.url === repositoryOrigin + "/repository/index.json"));
            assert.ok(!requests.slice(since).some(request => request.url === base + "/index.json" || /\/bootstrap\.[a-z0-9-]+\.zip$/.test(request.url)));
        }
        await verifyBootstrapIntegrity(packages, true);
        await verifyWorkerLifecycle(packages, true);
    } else if (scenario === "bootstrap") {
        await runSite(packages, "root", "", {startupOnly: true});
        await runSite(packages, "prefix", "/apps/demo", {startupOnly: true});
        await runSite(packages, "cross", "", {startupOnly: true});
        await verifyBootstrapIntegrity(packages);
        await verifyWorkerLifecycle(packages, false);
        console.log("Verified the versioned Bootstrap on all static Production mounts");
    } else {
        // Exercise packaged startup before the separate development hosting checks.
        await runSite(packages, "prefix", "/apps/demo");
        await runSite(packages, "cross", "");
        await runSite(packages, "root", "");
        await runHostedCookbook();
        console.log("Verified production browser scenarios");
    }
}

async function prepareBootstrapSource() {
    // Author deployment configurations against the fixture's assigned origins, then give the real CLI the source repository.
    const source = join(workspace, "bootstrap-source");
    await cp(resources, source, {recursive: true});
    const descriptor = join(source, "x-demo", "index.jsonc");
    const owner = JSON.parse((await readFile(descriptor, "utf8")).replace(/^\s*\/\/[^\r\n]*/gm, ""));
    const repositoryOrigin = origin(repoServer);
    for (const [name, basePath, url] of [
        ["root", "", "/repository/index.json"], ["prefix", "/apps/demo", "../../repository/index.json"],
        ["cross", "", repositoryOrigin + "/repository/index.json"]
    ]) {
        const config = {basePath, repositories: [url], params: {integration: "packed + static"}, xshell: {
            services: {temp: {options: {providers: {default: {implementation: "esm:x-temp:/providers/temp-http.js", options: {url: basePath + "/temp"}}}}}}
        }};
        if (name === "cross") config.contentSecurityPolicy = `default-src 'self'; script-src 'self' ${repositoryOrigin}; style-src 'self'; img-src 'self' data: blob:; connect-src 'self' ${repositoryOrigin}; object-src 'none'; base-uri 'self'; frame-src 'self' blob:`;
        if (name === "prefix") config.manifest = {name: "Cookbook", icons: [{src: "icons/x-demo.svg", type: "image/svg+xml"}]};
        owner.package.bootstraps[name] = config;
    }
    await writeFile(descriptor, JSON.stringify(owner));
    return source;
}

async function extractBootstrapSites({entry}) {
    // Extract the application files served by the static fixtures directly from the named archives.
    for (const name of ["root", "prefix", "cross"]) {
        const archive = await readFile(join(repository, entry.baseUrl, `bootstrap.${name}.zip`));
        const zip = createZipWorker({archive});
        assert.equal((await zip.register()).type, "registered");
        assert.equal((await zip.request("index.json")).status, 404);
        const paths = ["index.html", "index.js", "sw.js", "favicon.svg"];
        if (name === "prefix") paths.push("manifest.webmanifest", "icons/x-demo.svg");
        for (const path of paths) {
            const response = await zip.request(path);
            assert.equal(response.status, 200, path);
            const target = join(workspace, name, path);
            await mkdir(dirname(target), {recursive: true});
            await writeFile(target, Buffer.from(await response.arrayBuffer()));
        }
    }
}

async function verifyConcurrentProfiles(packages) {
    // Use real optional modules: make Cookbook's log and documentation contributions opt-in for this fixture.
    site = {name:"root", prefix:""};
    const base = localhostOrigin(appServer);
    const root = join(workspace, "profile-composition", "x-demo");
    await cp(join(resources, "x-demo"), root, {recursive:true});
    const moduleIndex = join(root, "index.jsonc");
    const rootDefinition = JSON.parse((await readFile(moduleIndex, "utf8")).replace(/^\s*\/\/[^\r\n]*/gm, ""));
    delete rootDefinition.dependencies["x-logs"];
    delete rootDefinition.dependencies["xshell-docs"];
    delete rootDefinition.xshell.services.logger;
    delete rootDefinition.xshell.services.logReader;
    await writeFile(moduleIndex, JSON.stringify(rootDefinition));
    await pack(root);

    // Publish a second compatible x-logs version so both generations are live under one Service Worker.
    const logs = join(workspace, "profile-composition", "x-logs");
    await cp(join(resources, "x-logs"), logs, {recursive:true});
    const logManifest = join(logs, "index.jsonc"), older = packages.get("x-logs").version;
    const newer = older.replace(/\d+$/, value => String(Number(value) + 1));
    await writeFile(logManifest, (await readFile(logManifest, "utf8")).replace(`"version": "${older}"`, `"version": "${newer}"`));
    await pack(logs);
    const framework = packages.get("xshell");
    const frameworkUrl = `${base}/_assets/xshell/${framework.version}.${framework.hash}/xshell.js`;

    const bindServices = async page => {
        const prototype = await page.send("Runtime.evaluate", {expression:`import(${JSON.stringify(frameworkUrl)}).then(module => module.default.prototype)`,
            awaitPromise:true});
        assert.equal(prototype.exceptionDetails, undefined);
        const {objects} = await page.send("Runtime.queryObjects", {prototypeObjectId:prototype.result.objectId});
        const result = await page.send("Runtime.callFunctionOn", {objectId:objects.objectId, returnByValue:true,
            functionDeclaration:`function () {
                globalThis.testServices = this.find(instance => instance._servicesInitialized)?._services;
                return !!globalThis.testServices;
            }`});
        assert.equal(result.result.value, true);
    };
    const observeWorkers = page => page.send("Page.addScriptToEvaluateOnNewDocument", {source:`
        globalThis.testVaultWorkers = [];
        const NativeWorker = globalThis.SharedWorker;
        globalThis.SharedWorker = class extends NativeWorker {
            constructor(url, options) {
                super(url, options);
                if (String(url).endsWith("/services/vault/worker.js")) testVaultWorkers.push(options.name);
            }
        };
    `});
    const navigate = async (page, action) => {
        // Chromium can pause rendering in the background even while that runtime remains admitted.
        await page.send("Page.bringToFront");
        const previous = await page.evaluate("performance.timeOrigin");
        await action();
        await waitFor(page, `performance.timeOrigin !== ${previous} && navigator.serviceWorker.controller &&
            document.querySelector("x-page")?.layout === "main"`, "Profile composition did not reload");
        await waitForPage(page, home);
        await bindServices(page);
    };

    await withChromiumPage(join(workspace, "browser-profile-composition"), async development => {
        const production = await development.createPage();
        await Promise.all([observeWorkers(development), observeWorkers(production)]);
        const start = page => navigate(page, () => page.send("Page.navigate", {url:base + "/"}));
        const reload = page => navigate(page, () => page.send("Page.reload"));
        const resolve = name => `testServices.resolve(${JSON.stringify(name)})`;
        const select = (page, id) => navigate(page, () => page.evaluate(`void ${resolve("profiles")}.select("${id}")`));
        // Seed the previous registry schema before the framework Bootstrap first opens this application.
        const fixture = base + "/profile-registry-fixture";
        await development.send("Page.navigate", {url:fixture});
        await waitFor(development, `location.href === ${JSON.stringify(fixture)}`, "Profile seed origin did not load");
        await development.evaluate(`new Promise((resolve, reject) => {
            const request = indexedDB.open("xshell-profiles", 1);
            request.onerror = () => reject(request.error);
            request.onupgradeneeded = () => {
                const store = request.result.createObjectStore("profiles", {keyPath: "id"});
                store.add({id: "default", label: "Default", description: "", color: "var(--x-color-primary)"});
                store.add({id: "legacy-work", label: "Legacy work", description: "Existing Profile", color: "#003366"});
            };
            request.onsuccess = () => { request.result.close(); resolve(true); };
        })`);
        await start(development);
        assert.equal(await development.evaluate(`${resolve("profiles")}.current.id`), "default");
        assert.deepEqual(await development.evaluate(`${resolve("profiles")}.get("legacy-work")`),
            {id:"legacy-work", label:"Legacy work", description:"Existing Profile", color:"#003366", createdAt:null, modifiedAt:null, lastUsedAt:null});
        assert.equal(await development.evaluate('indexedDB.databases().then(dbs => dbs.find(db => db.name === "xshell-profiles")?.version)'), 3);
        // Exercise the packed Preferences UI against Default before composing the other profiles.
        const version = packages.get("x-demo").version;
        const {versions} = (await readJson(join(repository, "index.json"))).modules["x-demo"];
        await verifyProfilesPreferences(development, `${base}/repository/${versions[version].baseUrl}module.zip`);
        assertBrowserHealthy(development);
        await bindServices(development);
        await start(production);
        assert.equal(await development.evaluate('testServices.has("logReader")'), false);
        assert.equal(await development.evaluate('Boolean(document.querySelector("x-profiles-selector"))'), false);
        await development.evaluate(`Promise.all([
            ${resolve("profiles")}.create({id:"development", label:"Development", icon:"x-settings", color:"#003366"}),
            ${resolve("profiles")}.create({id:"production", label:"Production", icon:"x-check", color:"#2563eb"})
        ])`);
        await select(development, "development");
        await select(production, "production");
        await Promise.all([
            development.evaluate(`${resolve("modules")}.install("module:x-logs:${newer}")`),
            production.evaluate(`${resolve("modules")}.install("module:x-logs:${older}")`)
        ]);
        await reload(development);
        await reload(production);
        await development.evaluate(`${resolve("modules")}.install("module:xshell-docs:${packages.get("xshell-docs").version}")`);
        await reload(development);

        const read = async (page, id, label, icon, color, version, withDocs, seed) => {
            await page.send("Page.bringToFront");
            const button = `(${vaultControl})(${JSON.stringify(`x-menuitem[tooltip="Active profile: ${label}"]`)}, "${label}", true)`;
            await waitFor(page, `${resolve("profiles")}.current.id === "${id}"`, `The browser did not start in Profile '${id}'`);
            await waitFor(page, `${button}?.icon === "${icon}"`, `The icon for active Profile '${id}' was not applied`);
            assert.equal(await page.evaluate('document.documentElement.style.getPropertyValue("--x-profile-color")'), color);
            const state = await page.evaluate(`(async () => {
                const {app, modules} = ${resolve("config")};
                const resolver = ${resolve("resolver")};
                const canResolve = resource => { try { return Boolean(resolver.resolve(resource)); } catch { return false; } };
                const identities = ${resolve("identities")};
                if (${seed}) await identities.create({name:"${id}", label:"${id}"});
                const identityRecords = await identities.list();
                const identityLabels = identityRecords.map(identity => identity.label);
                const identity = await identities.get(identityRecords[0].id);
                const prefs = ${resolve("preferences")}, vault = ${resolve("vault")};
                const password = "profile composition browser passphrase";
                if (${seed}) {
                    await prefs.set("profile-test", "${id}");
                    await vault.initialize({password});
                    const manage = (${manageManualFixture});
                    await manage({resolve:() => identities}, identity.id, async identity => {
                        await identity.secrets.set("profile-test", "${id}-owned");
                        await identity.connections.create("profile-test", {realm:"https://profile.test/",
                            authType:"httpBearer", authInfo:{token:"fixture"}});
                    });
                    const restriction = await identities.remove(identity.id).then(() => null, error => error.code);
                    if (restriction !== "identity-owned-resources") throw new Error("Packed Vault did not restrict Identity removal.");
                    const temporary = await identities.create({name:"temporary", label:"Temporary"});
                    await identities.remove(temporary.id, {expectedRevision:1});
                }
                if (await vault.ready() === "locked") await vault.unlock({password});
                return {id:${resolve("profiles")}.current.id, modules:app.installedModules, version:modules["x-logs"].version,
                    path:modules["x-logs"].assets.path, zip:${resolve("modules")}.getActiveModuleAssets("x-logs").url,
                    logs:canResolve("page:x-logs:/pages/logs.js"), docs:canResolve("page:xshell-docs:/pages/index.md"),
                    logService:Boolean(${resolve("logReader")}), preference:await prefs.get("profile-test"), identityLabels,
                    ownedSecret:await identity.secrets.get("profile-test", {interactive:false}), workers:testVaultWorkers,
                    connections:(await identity.connections.list()).map(({name, identityId}) => ({name, owns:identityId === identity.id})),
                    databases:(await indexedDB.databases()).map(db => db.name)};
            })()`);
            assert.equal(state.id, id);
            assert.equal(state.version, version);
            assert.deepEqual(state.modules, [
                `module:x-logs:${version}`, ...(withDocs ? [`module:xshell-docs:${packages.get("xshell-docs").version}`] : [])
            ]);
            assert.equal(state.logs, true);
            assert.equal(state.docs, withDocs);
            assert.equal(state.logService, true);
            assert.equal(state.preference, id);
            assert.deepEqual(state.identityLabels, [id]);
            assert.equal(state.ownedSecret, id + "-owned");
            assert.deepEqual(state.connections, [{name:"profile-test", owns:true}]);
            assert.ok(state.databases.includes(`xshell-preferences@${id}`));
            assert.ok(state.databases.includes(`xshell-identities@${id}`));
            assert.ok(state.databases.includes(`xshell-vault@${id}`));
            assert.deepEqual([...new Set(state.workers)], [`xshell-vault@${id}`]);
            assert.ok(await page.evaluate(`fetch("${state.path}/pages/logs.js").then(response => response.ok)`));
            assert.equal(await findCachedZip(page, state.zip), true);
            return state;
        };
        const specs = [[development, "development", "Development", "x-settings", "#003366", newer, true],
            [production, "production", "Production", "x-check", "#2563eb", older, false]];
        const first = [await read(...specs[0], true), await read(...specs[1], true)];
        assert.notEqual(first[0].path, first[1].path);

        // A fresh tab uses last active for real bootstrap composition and the same persistent runtime context.
        const inherited = await development.createPage();
        await observeWorkers(inherited);
        await development.send("Page.bringToFront");
        await waitFor(development, 'localStorage.getItem("xshell-profile-last-active") === "development"', "Development did not record focus");
        assert.equal(await development.evaluate('localStorage.getItem("xshell-profile")'), null);
        await start(inherited);
        const inheritedState = await read(inherited, ...specs[0].slice(1), false);
        assert.equal(inheritedState.path, first[0].path);
        assert.deepEqual(await inherited.evaluate('[sessionStorage.getItem("xshell-profile"), localStorage.getItem("xshell-profile")]'),
            ["development", null]);
        await development.browserCommand("Target.closeTarget", {targetId:inherited.targetId});

        await reload(development);
        await reload(production);
        const restored = [await read(...specs[0], false), await read(...specs[1], false)];
        assert.deepEqual(restored.map(state => state.path), first.map(state => state.path));

        // Safe mode omits optional modules without changing the remembered profile or its selections.
        await navigate(development, () => development.send("Page.navigate", {url:base + "/?xshell.safe=true"}));
        assert.deepEqual(await development.evaluate(`(async () => [
            ${resolve("profiles")}.current.id, ${resolve("config")}.app.safeMode,
            ${resolve("config")}.app.installedModules, await ${resolve("modules")}.getInstalledModules(), testServices.has("logReader")
        ])()`), ["development", true, [], first[0].modules, false]);
        await start(development);

        // Uninstall in one profile; the other profile and both shared generation mappings remain usable.
        await development.evaluate(`${resolve("modules")}.uninstall("x-logs")`);
        await reload(development);
        assert.equal(await development.evaluate('testServices.has("logReader")'), false);
        assert.ok(await development.evaluate(`fetch("${first[0].path}/pages/logs.js").then(response => response.ok)`));
        await read(...specs[1], false);
    });
    console.log("Verified concurrent packed profile compositions, shared generations, tab reload, and isolated Preferences and Vault");
}
