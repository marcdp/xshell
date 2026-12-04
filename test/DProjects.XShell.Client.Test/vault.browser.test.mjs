import assert from "node:assert/strict";
import {once} from "node:events";
import {mkdtemp, readFile, rm} from "node:fs/promises";
import {createServer} from "node:http";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {setTimeout as delay} from "node:timers/promises";
import test from "node:test";

import {chromiumOnly, withChromiumPage} from "./helpers/chromium.mjs";

test("Chromium Vault requires fresh authentication after reload, honors trusted input, and manages Certificates", chromiumOnly, async () => {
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
            async function loadDocument(command, params = {}) {
                // Wait for this navigation, not a load event from the previous document.
                const priorLoads = events.filter(event => event.method === "Page.loadEventFired").length;
                await send(command, params);
                for (let attempt = 0; attempt < 100; attempt++) {
                    if (events.filter(event => event.method === "Page.loadEventFired").length > priorLoads) return;
                    await delay(20);
                }
                assert.fail("Chromium did not load the Vault test document.");
            }
            await loadDocument("Page.navigate", {url:"http://127.0.0.1:" + server.address().port});

            // Initialize through the real Page, then reload without locking first.
            assert.deepEqual(await evaluate(`(async () => {
                const {default: Vault} = await import("/xshell/services/vault.js");
                const {default: UnlockPage} = await import("/x/pages/preferences/vault-unlock.js");
                const listeners = new EventTarget();
                const bus = {emit(type, detail) { listeners.dispatchEvent(new CustomEvent(type, {detail})); }};
                const vault = new Vault({bus});
                const state = structuredClone(UnlockPage.state);
                const unlock = UnlockPage.controller({state, vault, bus, events:{on() {}}, page:{async close() {}}});
                await unlock.load();
                const password = "  browser synthetic passphrase 🗝️  ";
                state.password = state.confirmPassword = password;
                state.createPasskey = false;
                await unlock.initialize();
                if (state.error) throw new Error(state.error);
                await vault.secrets.set("token", "browser value");
                const request = indexedDB.open("xshell-vault", 1);
                const database = await new Promise((resolve, reject) => {
                    request.onsuccess = () => resolve(request.result);
                    request.onerror = () => reject(request.error);
                });
                const stores = [...database.objectStoreNames];
                database.close();
                return [vault.status, stores, sessionStorage.length];
            })()`), ["unlocked", ["certificates", "keys", "metadata", "passkeys", "secrets"], 0]);

            await loadDocument("Page.reload");
            assert.deepEqual(await evaluate(`(async () => {
                const {default: Vault} = await import("/xshell/services/vault.js");
                const vault = new Vault({}, {idleLockMinutes:1, maxSessionMinutes:60});
                const discovered = await vault.ready();
                if (discovered !== "locked" || vault.sessionExpiresAt !== null) throw new Error("Vault must start locked after reload.");
                const password = "  browser synthetic passphrase 🗝️  ";
                let start = Date.now(), now = start;
                Date.now = () => now;
                window.fixture = {vault, setTime(minutes) { now = start + minutes * 60_000; }};
                window.getInput = [];
                document.addEventListener("pointerdown", event => getInput.push(event.isTrusted));

                // Synthetic input must not prevent expiration.
                await vault.unlock({password});
                fixture.setTime(0.75);
                document.querySelector("button").dispatchEvent(new PointerEvent("pointerdown", {bubbles:true}));
                fixture.setTime(1);
                await vault.secrets.get("token", {interactive:false}).then(() => {
                    throw new Error("Synthetic input extended the inactivity deadline.");
                }, error => { if (!error.message.includes("locked")) throw error; });

                start = now;
                await vault.unlock({password});
                window.absoluteExpiry = vault.sessionExpiresAt;
                fixture.setTime(0.75);
                return [vault.status, absoluteExpiry === new Date(start + 60 * 60_000).toISOString()];
            })()`), ["unlocked", true]);

            // Native input is trusted. The protected operation checks the deadline with timers suspended.
            const point = await evaluate(`(() => {
                const {x, y, width, height} = document.querySelector("button").getBoundingClientRect();
                return {x:x + width / 2, y:y + height / 2};
            })()`);
            await send("Input.dispatchMouseEvent", {type:"mousePressed", button:"left", clickCount:1, ...point});
            await send("Input.dispatchMouseEvent", {type:"mouseReleased", button:"left", clickCount:1, ...point});
            assert.deepEqual(await evaluate("getInput"), [false, true]);
            assert.equal(await evaluate("fixture.vault.sessionExpiresAt === absoluteExpiry"), true);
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
                catch { return [fixture.vault.status, fixture.vault.sessionExpiresAt]; }
            })()`), ["locked", null]);
        });
    } finally {
        server.close();
        await rm(temp, {recursive:true, force:true, maxRetries:3});
    }
});
