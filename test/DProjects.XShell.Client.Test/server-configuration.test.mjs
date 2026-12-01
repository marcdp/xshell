import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { after, before, test } from "node:test";

const projectDirectory = dirname(fileURLToPath(new URL("../../src/DProjects.XShell/DProjects.XShell.csproj", import.meta.url)));
const assemblyPath = join(projectDirectory, "bin", "Release", "net10.0", "DProjects.XShell.dll");
const env = { ...process.env, ASPNETCORE_URLS: "http://127.0.0.1:0", DOTNET_ENVIRONMENT: "Production" };
let directory;

before(() => {
    const result = spawnSync("dotnet", ["build", join(projectDirectory, "DProjects.XShell.csproj"), "--configuration", "Release", "--no-restore", "-m:1",
        "-p:UseSharedCompilation=false"], { encoding: "utf8", maxBuffer: 2 * 1024 * 1024 });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    directory = mkdtempSync(join(projectDirectory, "obj", "server-config-"));
});

after(() => {
    if (directory) rmSync(directory, { recursive: true, force: true });
});

function command(args, options = {}) {
    return spawnSync("dotnet", [assemblyPath, "server", ...args], { encoding: "utf8", timeout: 15_000, env, ...options });
}

function writeConfig(filename, config) {
    const path = join(directory, filename);
    writeFileSync(path, JSON.stringify(config));
    return path;
}

function startServer(path, environment = env) {
    return new Promise((resolve, reject) => {
        const child = spawn("dotnet", [assemblyPath, "server", "--config", path], { env: environment, windowsHide: true });
        let output = "";
        const timeout = setTimeout(() => {
            child.kill();
            reject(new Error("Timed out waiting for the XShell server to listen.\n" + output));
        }, 15_000);
        const inspect = chunk => {
            output += chunk;
            const match = output.match(/Now listening on:\s+(http:\/\/[^\s]+)/);
            if (match) {
                clearTimeout(timeout);
                resolve({ child, url: match[1] });
            }
        };
        child.stdout.on("data", inspect);
        child.stderr.on("data", inspect);
        child.once("error", error => {
            clearTimeout(timeout);
            reject(error);
        });
        child.once("exit", code => {
            clearTimeout(timeout);
            reject(new Error(`XShell server exited with ${code}.\n${output}`));
        });
    });
}

async function stopServer(child) {
    if (child.exitCode !== null || child.signalCode !== null) return;
    await new Promise(resolve => {
        child.once("exit", resolve);
        child.kill();
        setTimeout(() => child.kill("SIGKILL"), 2000).unref();
    });
}

test("server requires one explicit configuration path and retains command help", () => {
    writeConfig("server.jsonc", { app: { module: "module:x-demo:0.9.0" } });
    const help = command(["--help"]);
    assert.equal(help.status, 0, help.stderr);
    assert.match(help.stdout, /server --config <file>/);

    for (const [args, error] of [
        [[], /--config.*required/],
        [["--config"], /--config.*value required/],
        [["--config", "server.jsonc", "--config", "server.jsonc"], /--config is invalid/],
        [["--config", "server.jsonc", "extra.jsonc"], /argument .* is not expected/],
        [["--config", "server.jsonc", "--environment", "legacy-value"], /--environment is invalid/],
        [["--config", "missing.jsonc"], /does not exist/],
        [["--config", "."], /readable file/],
        [["--config", " "], /requires a filesystem path/]
    ]) {
        const result = command(args, { cwd: directory });
        assert.equal(result.status, 126, result.error ?? result.stderr);
        assert.match(result.stderr, error);
        assert.doesNotMatch(result.stdout + result.stderr, /Now listening on:|legacy-value/);
    }
});

test("server hosts the demo catalog, temp storage, shares and SPA from private configuration", async () => {
    const sharePath = join(directory, "private-share-location");
    mkdirSync(sharePath);
    writeFileSync(join(sharePath, "sample.txt"), "shared content");
    const config = writeConfig("private-host.jsonc", {
        app: { module: "module:x-demo:0.9.0", basePath: "/demo", description: "Hosted demo", params: { tenant: "north" } },
        server: { environment: "Development", contentSecurityPolicy: "default-src 'self'", unhandledPrefixes: ["/private-api", "/_"] },
        shares: { shares: [{ urlPath: "/demo/shares/sample", filesystemUrl: pathToFileURL(sharePath).href, allowAnonymous: true }] },
        overrides: { "services.navigation.options.mode": "hash" },
        middlewares: [{
            implementation: "DProjects.XShell.Middlewares.TempMiddleware",
            path: "/demo/temp",
            options: { directory: "./private-storage-location", fileSizeLimit: 100 }
        }, {
            implementation: "DProjects.XShell.Middlewares.TempMiddleware",
            path: "/temp",
            options: { directory: "${env:XSHELL_TEST_SECOND_TEMP}/second", publishClientConfiguration: false }
        }, {
            implementation: "DProjects.Fs.Http.FilesystemHttpMiddleware, DProjects.Fs.Http",
            options: { urlPath: "/demo/configured", filesystemUrl: pathToFileURL(sharePath).href, allowAnonymous: true }
        }]
    });
    const { child, url } = await startServer(config, { ...env, XSHELL_TEST_SECOND_TEMP: directory });
    try {
        const base = url + "/demo";
        const redirect = await fetch(base, { redirect: "manual" });
        assert.equal(redirect.headers.get("location"), "/demo/");
        const index = await fetch(base + "/");
        assert.equal(index.status, 200);
        const html = await index.text();
        assert.match(html, /name="description" content="Hosted demo"/);
        assert.match(html, /name="xshell:app.module" content="module:x-demo:0.9.0"/);
        assert.match(html, /name="xshell:app.params" content="tenant=north"/);
        assert.match(html, /name="xshell:app.environment" content="Development"/);
        assert.ok(html.includes('http-equiv="Content-Security-Policy" content="default-src &#39;self&#39;"'));
        assert.match(html, /name="xshell:app.source" content="\/demo\/_resources\/DProjects.XShell\/index.json"/);
        assert.match(html, /name="xshell:services.navigation.options.mode" content="hash"/);
        assert.match(html, /name="xshell:services.temp.options.url" content="&quot;\/demo\/temp&quot;"/);
        assert.equal(html.match(/name="xshell:services.temp.options.url"/g).length, 1);
        assert.equal(await (await fetch(base + "/cookbook/route")).text(), html);
        assert.equal((await fetch(base + "/private-api/missing")).status, 404);

        const resources = base + "/_resources/DProjects.XShell";
        const catalog = await (await fetch(resources + "/index.json")).json();
        assert.ok(catalog.modules["x-demo"]);
        assert.equal((await fetch(resources + "/x-demo/0.9.0.dev/manifest.json")).status, 200);
        assert.equal((await fetch(resources + "/private-host.jsonc")).status, 404);
        for (const body of [html, await (await fetch(base + "/index.js")).text(), await (await fetch(base + "/sw.js")).text()]) {
            assert.doesNotMatch(body, /private-storage-location|private-share-location|private-host\.jsonc|fileSizeLimit|publishClientConfiguration/);
        }

        const payload = new FormData();
        payload.set("file", new Blob(["temporary content"]), "test.txt");
        const uploaded = await fetch(base + "/temp", { method: "POST", body: payload });
        assert.equal(uploaded.status, 201);
        const temp = new URL(await uploaded.text());
        assert.match(temp.pathname, /^\/[a-f0-9]{32}\/test\.txt$/);
        assert.equal(await (await fetch(base + "/temp" + temp.pathname)).text(), "temporary content");
        assert.equal(readFileSync(join(directory, "private-storage-location", temp.pathname.slice(1)), "utf8"), "temporary content");
        assert.equal((await fetch(url + "/temp" + temp.pathname)).status, 404);
        const second = await fetch(url + "/temp/", { method: "POST", body: payload });
        assert.equal(second.status, 201);
        const secondPath = new URL(await second.text()).pathname;
        assert.match(secondPath, /^\/[a-f0-9]{32}\/test\.txt$/);
        assert.equal(await (await fetch(url + "/temp" + secondPath)).text(), "temporary content");
        assert.equal((await fetch(base + "/temp" + secondPath)).status, 404);
        assert.equal(readFileSync(join(directory, "second", secondPath.slice(1)), "utf8"), "temporary content");
        const large = new FormData();
        large.set("file", new Blob([new Uint8Array(101)]), "large.bin");
        assert.equal((await fetch(base + "/temp", { method: "POST", body: large })).status, 413);
        const shared = await fetch(base + "/shares/sample/sample.txt");
        assert.equal(shared.status, 200);
        assert.equal(await shared.text(), "shared content");
        const configured = await fetch(base + "/configured/sample.txt");
        assert.equal(configured.status, 200);
        assert.equal(await configured.text(), "shared content");
    } finally {
        await stopServer(child);
    }
});

test("server preserves explicit sources and uses the deployed resources in Production", async () => {
    const config = writeConfig("production.jsonc", {
        app: { module: "module:x-demo:0.9.0", sources: ["/repository/index.json", "https://example.test/other/index.json"] },
    });
    const { child, url } = await startServer(config);
    try {
        const html = await (await fetch(url + "/")).text();
        assert.match(html, /name="xshell:app.environment" content="Production"/);
        assert.match(html, /name="xshell:app.source" content="\/repository\/index.json"/);
        assert.match(html, /name="xshell:app.source" content="https:\/\/example.test\/other\/index.json"/);
        assert.doesNotMatch(html, /xshell:services.temp.options.url/);
        assert.equal((await fetch(url + "/temp", { method: "POST" })).status, 404);
        assert.equal((await fetch(url + "/_resources/DProjects.XShell/xshell/xshell.js")).status, 200);
    } finally {
        await stopServer(child);
    }
});

test("an explicit override cannot hide conflicting Temp publications", () => {
    const config = writeConfig("conflicting-temp.jsonc", {
        app: { module: "module:x-demo:0.9.0" },
        middlewares: ["/temp", "/demo/uploads"].map(path => ({
            implementation: "DProjects.XShell.Middlewares.TempMiddleware",
            path,
            options: { directory: "./private-storage-marker" }
        })),
        overrides: { "services.temp.options.url": "/override" }
    });
    const result = command(["--config", config]);
    assert.equal(result.status, 126, result.error ?? result.stderr);
    assert.match(result.stderr, /middlewares\[1\].GetClientConfiguration: Conflicting contribution at 'services.temp.options.url' from middlewares\[0\]/);
    assert.doesNotMatch(result.stdout + result.stderr, /private-storage-marker|Now listening on:/);
});

test("root-mounted Temp accepts uploads and serves their downloads at the origin root", async () => {
    const config = writeConfig("root-temp.jsonc", {
        app: { module: "module:x-demo:0.9.0", basePath: "/demo" },
        middlewares: [{ implementation: "DProjects.XShell.Middlewares.TempMiddleware", path: "/", options: { directory: "./root-store" } }]
    });
    const { child, url } = await startServer(config);
    try {
        const payload = new FormData();
        payload.set("file", new Blob(["root-mounted content"]), "test.txt");
        const uploaded = await fetch(url + "/", { method: "POST", body: payload });
        assert.equal(uploaded.status, 201);
        const file = new URL(await uploaded.text());
        assert.equal(await (await fetch(url + file.pathname)).text(), "root-mounted content");
    } finally {
        await stopServer(child);
    }
});

test("server rejects invalid mount paths before listening", () => {
    const config = writeConfig("invalid-middleware.jsonc", {
        app: { module: "module:x-demo:0.9.0" },
        middlewares: [{ implementation: "DProjects.XShell.Middlewares.TempMiddleware", path: "private-options-marker", options: { directory: "./data" } }]
    });
    const result = command(["--config", config]);
    assert.equal(result.status, 126, result.error ?? result.stderr);
    assert.match(result.stderr, /middlewares\[0\]\.path: Expected a valid HTTP mount path/);
    assert.doesNotMatch(result.stdout + result.stderr, /private-options-marker|Now listening on:/);
});

test("server redacts errors during declarative middleware activation", () => {
    const config = writeConfig("invalid-middleware-options.jsonc", {
        app: { module: "module:x-demo:0.9.0" },
        middlewares: [{
            implementation: "DProjects.Fs.Http.FilesystemHttpMiddleware, DProjects.Fs.Http",
            options: { filesystemUrl: "private-provider-marker:", urlPath: "/share" }
        }]
    });
    const result = command(["--config", config]);
    assert.equal(result.status, 126, result.error ?? result.stderr);
    assert.match(result.stderr, /middlewares\[0\]\.implementation: Middleware initialization failed/);
    assert.doesNotMatch(result.stdout + result.stderr, /private-provider-marker|Now listening on:/);
});

test("server refuses Temp storage that contains the selected private configuration", () => {
    const storage = join(directory, "private-config-location");
    const uploadDirectory = join(storage, "0898cb9771744ff4852d6c8528deea420");
    mkdirSync(uploadDirectory, { recursive: true });
    const config = writeConfig(join("private-config-location", "0898cb9771744ff4852d6c8528deea420", "server.jsonc"), {
        app: { module: "module:x-demo:0.9.0" },
        middlewares: [{ implementation: "DProjects.XShell.Middlewares.TempMiddleware", path: "/temp", options: { directory: ".." } }]
    });
    const result = command(["--config", config]);
    assert.equal(result.status, 126, result.error ?? result.stderr);
    assert.match(result.stderr, /middlewares\[0\]\.implementation: Middleware initialization failed/);
    assert.doesNotMatch(result.stdout + result.stderr, /private-config-location|Now listening on:/);
});

test("server rejects unknown and obsolete Temp options without echoing their values", () => {
    for (const property of ["path", "basePath", "typo"]) {
        const config = writeConfig("unknown-temp-option.jsonc", {
            app: { module: "module:x-demo:0.9.0" },
            middlewares: [{
                implementation: "DProjects.XShell.Middlewares.TempMiddleware",
                path: "/temp",
                options: { directory: "./data", [property]: "private-options-marker" }
            }]
        });
        const result = command(["--config", config]);
        assert.equal(result.status, 126, result.error ?? result.stderr);
        assert.ok(result.stderr.includes(`middlewares[0].options.${property}`), result.stderr);
        assert.doesNotMatch(result.stdout + result.stderr, /private-options-marker|Now listening on:/);
    }
});

test("server redacts filesystem provider errors during startup", () => {
    const config = writeConfig("failed-startup.jsonc", {
        app: { module: "module:x-demo:0.9.0" },
        shares: { shares: [{ filesystemUrl: "${env:XSHELL_TEST_SHARE_URL}", urlPath: "/share" }] }
    });
    const result = command(["--config", config], { env: { ...env, XSHELL_TEST_SHARE_URL: "private-token-marker:share" } });
    assert.equal(result.status, 126, result.error ?? result.stderr);
    assert.match(result.stderr, /Could not initialize shares.shares\[0\]/);
    assert.doesNotMatch(result.stdout + result.stderr, /private-token-marker|Now listening on:/);
});
