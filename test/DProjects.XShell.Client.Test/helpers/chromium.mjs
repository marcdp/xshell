import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";

const browser = process.env.XSHELL_TEST_BROWSER;
export const chromiumOnly = { skip: !browser && "Set XSHELL_TEST_BROWSER to a Chromium executable" };
const chromiumFlags = ["--headless", "--disable-gpu", "--disable-background-networking", "--no-first-run"];

export async function runInChromium(verify, scenarios, {realTime = false, handleRequest, csp, reloads = false} = {}) {
    // Serve the actual runtime modules to an isolated Chromium profile for each scenario.
    const root = new URL("../../../src/DProjects.XShell/Resources/DProjects.XShell/", import.meta.url);
    let ready;
    const script = `
        try {
            await (${verify})();
            document.body.dataset.result = "passed";
        } catch (error) {
            document.body.dataset.result = "failed";
            document.body.prepend(error.stack);
        }
        ${realTime ? 'await fetch("/app/ready", {method: "POST"});' : ""}
    `;
    const html = `<!doctype html><body data-result="pending">${realTime ? '<img hidden src="/app/ready">' : ""}<script type="module"${csp ? ' src="/app/test.js"' : ""}>${csp ? "" : script}</script>`;
    const server = createServer(async (request, response) => {
        const path = new URL(request.url, "http://localhost").pathname;
        const assetStyle = path.match(/^\/_assets\/([\w-]+)\/current(\/[\w./-]+\.css)$/);
        if (path === "/app/test") {
            response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", ...csp && {"Content-Security-Policy": csp} }).end(html);
        } else if (csp && path === "/app/test.js") {
            response.writeHead(200, {"Content-Type": "text/javascript"}).end(script);
        } else if (realTime && path === "/app/ready") {
            // Keep the document load pending while native asynchronous APIs run in real time.
            if (request.method === "POST") ready.resolve();
            else await ready.promise;
            response.writeHead(204).end();
        } else if (assetStyle || /^\/resources\/[\w./-]+\.(?:js|jsonc?|css)$/.test(path)) {
            try {
                const resource = assetStyle ? assetStyle[1] + assetStyle[2] : path.slice(11);
                const content = await readFile(new URL("./" + resource, root));
                const mime = path.endsWith(".css") ? "text/css" : path.endsWith(".js") ? "text/javascript" : "application/json";
                response.writeHead(200, { "Content-Type": mime }).end(content);
            } catch {
                response.writeHead(404).end();
            }
        } else if (!await handleRequest?.(request, response)) {
            response.writeHead(404).end();
        }
    });
    const temp = await mkdtemp(join(tmpdir(), "xshell-browser-"));
    try {
        await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
        for (const [index, params] of scenarios.entries()) {
            if (realTime) ready = Promise.withResolvers();
            const url = `http://127.0.0.1:${server.address().port}/app/test?${params}`;
            const profile = join(temp, "profile-" + index);
            if (reloads) {
                // Observe the result across document reloads, which can interrupt --dump-dom.
                await withChromiumPage(profile, async page => {
                    await page.send("Page.navigate", {url});
                    for (let attempt = 0; attempt < 150; attempt++) {
                        const result = await page.evaluate(`(() => {
                            const status = document.body?.dataset.result;
                            if (status && status !== "pending") return {status, message: document.body.firstChild?.textContent};
                        })()`).catch(error => {
                            if (!/context|navigated/i.test(error.message)) throw error;
                        });
                        if (result) {
                            assert.equal(result.status, "passed", params + " " + result.message);
                            return;
                        }
                        await delay(100);
                    }
                    assert.fail(params + " Browser did not complete checks");
                });
                continue;
            }
            const { stdout } = await promisify(execFile)(browser, [
                ...chromiumFlags,
                `--user-data-dir=${profile}`,
                realTime ? "--timeout=15000" : "--virtual-time-budget=1500", "--dump-dom", url
            ], { timeout: 30_000 });
            const status = stdout.match(/<body[^>]*data-result="([^"]+)"/)?.[1];
            const failure = stdout.match(/<body[^>]*>([\s\S]*?)<script/)?.[1];
            assert.equal(status, "passed", params + " " + (failure || "Browser did not complete checks"));
        }
    } finally {
        ready?.resolve();
        server.close();
        await rm(temp, { recursive: true, force: true, maxRetries: 3 });
    }
}

export async function withChromiumPage(profile, run, extraFlags = []) {
    // Use the ordinary Chromium security settings and an isolated profile for real navigation.
    const child = spawn(browser, [...chromiumFlags, ...extraFlags, "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"],
        { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
    const closed = once(child, "close").catch(error => [null, error.message]);
    let browserLog = "";
    child.stderr.setEncoding("utf8").on("data", chunk => { browserLog += chunk; });
    let socket;
    const events = [];
    try {
        let target, browserSocket;
        for (let attempt = 0; attempt < 150 && !target; attempt++) {
            const exit = await Promise.race([closed, delay(100)]);
            assert.equal(exit, undefined, `Chromium stopped before debugging was ready: ${exit}`);
            // Read the new process's endpoint without racing its profile file on Windows restarts.
            browserSocket = /DevTools listening on (ws:\/\/[^\s]+)/.exec(browserLog)?.[1];
            if (!browserSocket) continue;
            try {
                const endpoint = new URL(browserSocket);
                const targets = await (await fetch(`http://${endpoint.host}/json/list`)).json();
                target = targets.find(item => item.type === "page");
            } catch (error) {
                if (!(error instanceof TypeError)) throw error;
            }
        }
        assert.ok(target, "Chromium did not expose a page");
        socket = new WebSocket(browserSocket);
        const pending = new Map();
        let sequence = 0;
        socket.addEventListener("message", event => {
            const message = JSON.parse(event.data);
            if (message.method) events.push(message);
            else pending.get(message.id)?.(message);
        });
        socket.addEventListener("close", () => {
            for (const complete of pending.values()) complete({error: {message: "Chromium debugger connection closed"}});
        });
        await Promise.race([once(socket, "open"), delay(10000, null, {ref: false}).then(() => { throw new Error("Chromium debugger connection timed out"); })]);
        const sendTo = (sessionId, method, params = {}) => new Promise((resolve, reject) => {
            const id = ++sequence;
            const timeout = setTimeout(() => {
                pending.delete(id);
                reject(new Error(`Chromium ${method} timed out`));
            }, 20000);
            pending.set(id, message => {
                clearTimeout(timeout);
                pending.delete(id);
                if (message.error) reject(new Error(`${method}: ${message.error.message}`));
                else resolve(message.result);
            });
            socket.send(JSON.stringify({id, method, params, ...(sessionId && {sessionId})}));
        });
        const commands = (sessionId, targetId) => {
            const send = (method, params) => sendTo(sessionId, method, params);
            const evaluate = async expression => {
                const response = await send("Runtime.evaluate", {expression, awaitPromise: true, returnByValue: true});
                if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text);
                return response.result.value;
            };
            return {send, evaluate, targetId};
        };
        const browserCommand = (method, params) => sendTo(undefined, method, params);
        const enable = (page, domains) => Promise.all(domains.map(domain => page.send(domain + ".enable")));
        const attach = async targetId => {
            const {sessionId} = await browserCommand("Target.attachToTarget", {targetId, flatten:true});
            return commands(sessionId, targetId);
        };
        const root = await attach(target.id);
        await enable(root, ["Page", "Runtime", "Network", "Log"]);
        const createPage = async () => {
            const {targetId} = await browserCommand("Target.createTarget", {url:"about:blank"});
            const page = await attach(targetId);
            await enable(page, ["Page", "Runtime"]);
            return page;
        };
        try {
            await run({...root, events, attach, createPage, browserCommand});
        } finally {
            await browserCommand("Browser.close").catch(() => {});
        }
    } catch (error) {
        const diagnostic = events.filter(({method, params}) => method === "Runtime.exceptionThrown" ||
            (method === "Runtime.consoleAPICalled" && params.type === "error") ||
            (method === "Log.entryAdded" && params.entry.level === "error")).slice(-20)
            .map(({params}) => params.entry?.text ?? params.exceptionDetails?.exception?.description ??
                params.args?.map(arg => arg.value ?? arg.description).join(" ")).join("\n");
        throw new Error([error.message, diagnostic, browserLog.slice(-4000)].filter(Boolean).join("\n"), {cause: error});
    } finally {
        socket?.close();
        if (await Promise.race([closed, delay(3000, null, {ref: false})]) === null) {
            child.kill();
            await closed;
        }
    }
}
