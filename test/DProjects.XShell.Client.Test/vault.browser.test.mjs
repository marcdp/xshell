import assert from "node:assert/strict";
import {once} from "node:events";
import {mkdir, mkdtemp, readFile, readdir, rm} from "node:fs/promises";
import {createServer} from "node:http";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {setTimeout as delay} from "node:timers/promises";
import test from "node:test";

import {chromiumOnly, withChromiumPage} from "./helpers/chromium.mjs";

test("Chromium Vault uses trusted input and downloads certificates only after confirmation", chromiumOnly, async () => {
    // Serve the production Vault and Preferences modules to a real, isolated browser.
    const resources = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/", import.meta.url);
    const server = createServer(async (request, response) => {
        if (request.url === "/") {
            response.writeHead(200, {"Content-Type":"text/html"}).end('<!doctype html><button id="activity">Activity</button>');
        } else if (/^\/(?:xshell|x)\/(?:[\w-]+\/)*[\w-]+\.js$/u.test(request.url)) {
            try {
                const source = await readFile(new URL(request.url.slice(1), resources));
                response.writeHead(200, {"Content-Type":"text/javascript"}).end(source);
            } catch {
                response.writeHead(404).end();
            }
        } else response.writeHead(404).end();
    });
    const temp = await mkdtemp(join(tmpdir(), "xshell-vault-browser-"));
    const downloads = join(temp, "downloads");

    try {
        await mkdir(downloads);
        server.listen(0, "127.0.0.1");
        await once(server, "listening");
        await withChromiumPage(join(temp, "profile"), async ({send, evaluate, events}) => {
            await send("Browser.setDownloadBehavior", {behavior:"allow", downloadPath:downloads});
            await send("Page.navigate", {url:"http://127.0.0.1:" + server.address().port});
            for (let attempt = 0; attempt < 100 && !events.some(event => event.method === "Page.loadEventFired"); attempt++) await delay(20);

            // Authenticate using the real Service, Web Crypto, and native IndexedDB.
            assert.equal(await evaluate(`(async () => {
                const {default: Vault} = await import("/xshell/services/vault.js");
                const {default: UnlockPage} = await import("/x/pages/preferences/vault-unlock.js");
                const listeners = new EventTarget();
                const bus = {emit(type, detail) { listeners.dispatchEvent(new CustomEvent(type, {detail})); }};
                const vault = new Vault({bus}, {idleLockMinutes:1, maxRememberMinutes:60});
                const state = structuredClone(UnlockPage.state);
                const unlock = UnlockPage.controller({state, vault, bus, events:{on() {}}, page:{async close() {}}});
                await unlock.load();
                const password = "  browser synthetic passphrase 🗝️  ";
                state.password = state.confirmPassword = password;
                state.createPasskey = false;
                await unlock.initialize();
                if (state.error) throw new Error(state.error);
                await vault.secrets.set("token", "browser value");
                vault.lock();

                const start = Date.now();
                let now = start;
                Date.now = () => now;
                await vault.unlock({password, rememberMinutes:60});
                window.fixture = {vault, bus, setTime(minutes) { now = start + minutes * 60_000; }};
                window.readActivity = () => JSON.parse(sessionStorage.getItem("xshell-vault:session:v1")).lastActivityAt;
                window.getInput = [];
                document.addEventListener("pointerdown", event => getInput.push(event.isTrusted));
                fixture.setTime(0.75);
                document.querySelector("button").dispatchEvent(new PointerEvent("pointerdown", {bubbles:true}));
                if (readActivity() !== start) throw new Error("Synthetic input extended the inactivity deadline.");
                return vault.status;
            })()`), "unlocked");

            // Native input is trusted. The protected operation checks the deadline with timers suspended.
            const point = await evaluate(`(() => {
                const {x, y, width, height} = document.querySelector("button").getBoundingClientRect();
                return {x:x + width / 2, y:y + height / 2};
            })()`);
            await send("Input.dispatchMouseEvent", {type:"mousePressed", button:"left", clickCount:1, ...point});
            await send("Input.dispatchMouseEvent", {type:"mouseReleased", button:"left", clickCount:1, ...point});
            assert.deepEqual(await evaluate("getInput"), [false, true]);
            assert.equal(await evaluate("readActivity() === Date.now()"), true);
            assert.equal(await evaluate('fixture.setTime(1.25); fixture.vault.secrets.get("token")'), "browser value");

            // Drive the real manager controller and its native local download.
            const result = await evaluate(`(async () => {
                const {default: Manager} = await import("/x/pages/preferences/vault.js");
                const {vault, bus} = fixture;
                const bytes = Uint8Array.of(9, 0, 255, 7);
                const item = await vault.certificates.import("public", bytes, {type:"public", format:"der", fileName:"original.der"});
                const state = structuredClone(Manager.state);
                const confirmations = [];
                let allow = false;
                const controller = Manager.controller({state, vault, bus, events:{on() {}},
                    dialog:{async confirm(options) { confirmations.push(options.title); return allow ? "yes" : "no"; }}});
                await controller.load();
                const button = {event:{currentTarget:{dataset:{id:item.id}}}};
                await controller.exportCertificate(button);
                window.confirmDownload = async () => {
                    allow = true;
                    await controller.exportCertificate(button);
                    return confirmations;
                };
                return {confirmations, error:state.error};
            })()`);
            assert.deepEqual(result, {confirmations:["Export certificate"], error:""});
            assert.deepEqual(await readdir(downloads), []);
            assert.deepEqual(await evaluate("confirmDownload()"), ["Export certificate", "Export certificate"]);
            let exported;
            for (let attempt = 0; attempt < 100 && !exported; attempt++) {
                try { exported = await readFile(join(downloads, "original.der")); }
                catch (error) {
                    if (!["ENOENT", "EBUSY"].includes(error.code)) throw error;
                    await delay(20);
                }
            }
            assert.deepEqual(exported, Buffer.from([9, 0, 255, 7]));
            assert.deepEqual(await evaluate(`(async () => {
                fixture.setTime(1.75);
                try { await fixture.vault.secrets.get("token"); }
                catch { return [fixture.vault.status, sessionStorage.getItem("xshell-vault:session:v1")]; }
            })()`), ["locked", null]);
        });
    } finally {
        server.close();
        await rm(temp, {recursive:true, force:true, maxRetries:3});
    }
});
