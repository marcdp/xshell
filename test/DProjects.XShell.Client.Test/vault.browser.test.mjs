import assert from "node:assert/strict";
import {once} from "node:events";
import {mkdtemp, readFile, rm} from "node:fs/promises";
import {createServer} from "node:http";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {setTimeout as delay} from "node:timers/promises";
import test from "node:test";

import {chromiumOnly, withChromiumPage} from "./helpers/chromium.mjs";

test("Chromium Vault uses trusted input and manages Certificate metadata", chromiumOnly, async () => {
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

    try {
        server.listen(0, "127.0.0.1");
        await once(server, "listening");
        await withChromiumPage(join(temp, "profile"), async ({send, evaluate, events}) => {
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

            // Import an opaque file and manage its metadata through the native browser-backed API.
            const certificate = await evaluate(`(async () => {
                const {certificates} = fixture.vault;
                const bytes = Uint8Array.of(9, 0, 255, 7);
                await certificates.import("public", bytes, {type:"public", format:"der", fileName:"original.der"});
                await certificates.update("public", {label:"Browser certificate"});
                await certificates.rename("public", "renamed");
                const info = await certificates.getInfo("renamed");
                const listed = (await certificates.list()).map(item => item.name);
                await certificates.remove("renamed");
                return {
                    label:info.label, fileName:info.fileName, size:info.size, revision:info.revision, listed,
                    hasBytes:"data" in info, hasExport:"export" in certificates, removed:!await certificates.has("renamed")
                };
            })()`);
            assert.deepEqual(certificate, {
                label:"Browser certificate", fileName:"original.der", size:4, revision:3, listed:["renamed"],
                hasBytes:false, hasExport:false, removed:true
            });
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
