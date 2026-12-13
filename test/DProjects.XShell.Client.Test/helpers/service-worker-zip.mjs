import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import vm from "node:vm";

const workerPath = new URL("../../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/bootstrap/sw.js", import.meta.url);
const workerSource = readFileSync(workerPath, "utf8");
export const packageUrl = "https://cdn.test/orders/1.0.0.hash/module.zip";
export const virtualRoot = "https://example.test/app/_assets/orders/1.0.0." + "a".repeat(64);
export const zipHash = bytes => createHash("sha256").update(bytes).digest("hex");
export const zipIntegrity = bytes => "sha256-" + createHash("sha256").update(bytes).digest("base64");
export const obsoleteCacheName = "xshell-sw-packages-app";
export const verifiedCacheName = "xshell-sw-verified-packages-app";

function clone(value) {
    return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function createIndexedDB(storage) {
    return {
        open() {
            const request = {};
            queueMicrotask(() => {
                const database = {
                    close() {},
                    transaction() {
                        const transaction = { oncomplete: null, onerror: null, error: null };
                        transaction.objectStore = () => ({
                            put(value, key) {
                                queueMicrotask(() => {
                                    storage.set(key, clone(value));
                                    transaction.oncomplete?.();
                                });
                            },
                            get(key) {
                                const getRequest = {};
                                queueMicrotask(() => {
                                    getRequest.result = clone(storage.get(key));
                                    getRequest.onsuccess?.();
                                });
                                return getRequest;
                            }
                        });
                        return transaction;
                    }
                };
                request.result = database;
                request.onsuccess?.();
            });
            return request;
        }
    };
}

function createCacheStorage(storage = new Map()) {
    return {
        storage,
        async delete(name) { return storage.delete(name); },
        async open(name) {
            if (!storage.has(name)) storage.set(name, new Map());
            const entries = storage.get(name);
            return {
                async match(requestOrUrl) {
                    const response = entries.get(cacheKey(requestOrUrl));
                    return response?.clone();
                },
                async put(requestOrUrl, response) {
                    entries.set(cacheKey(requestOrUrl), response.clone());
                },
                async delete(requestOrUrl) {
                    return entries.delete(cacheKey(requestOrUrl));
                }
            };
        }
    };
}

function cacheKey(requestOrUrl) {
    return requestOrUrl instanceof Request ? requestOrUrl.url : String(requestOrUrl);
}

export function createZipWorker({ archive, cacheStorage = createCacheStorage(), networkFetch, indexedDBStorage = new Map(),
    scope = "https://example.test/app/", scriptPath = new URL("sw.js", scope).pathname } = {}) {
    const listeners = new Map();
    const fetches = [], requests = [], warnings = [];
    let digestCount = 0;
    const self = {
        location: { origin: "https://example.test", pathname: scriptPath },
        registration: { scope },
        clients: { async claim() {} },
        async skipWaiting() {},
        addEventListener(type, listener) { listeners.set(type, listener); }
    };
    const fetchImplementation = networkFetch || (async input => {
        const url = input instanceof Request ? input.url : String(input);
        return url === packageUrl ? new Response(archive, { status: 200 }) : new Response("directory", { status: 200 });
    });
    const context = vm.createContext({
        URL, URLSearchParams, Headers, Request, Response, Blob, DecompressionStream, TextDecoder, queueMicrotask, btoa,
        crypto: { subtle: { digest(...args) { digestCount++; return crypto.subtle.digest(...args); } } },
        console: { log() {}, warn(...args) { warnings.push(args); } },
        indexedDB: createIndexedDB(indexedDBStorage),
        caches: cacheStorage,
        self,
        async fetch(input, init) {
            const url = input instanceof Request ? input.url : String(input);
            fetches.push(url);
            requests.push({url, init});
            const response = await fetchImplementation(input, init);
            // Model native Fetch SRI for unit tests. Chromium separately exercises real enforcement.
            if (init?.integrity && response.ok && zipIntegrity(Buffer.from(await response.clone().arrayBuffer())) !== init.integrity) {
                throw new TypeError("Failed to fetch");
            }
            return response;
        }
    });
    new vm.Script(workerSource, { filename: workerPath.pathname }).runInContext(context);
    new vm.Script(`
        globalThis.__parseCount = 0;
        if (!globalThis.__zipParseInstrumented) {
            const originalParse = ZipHandler.prototype._parse;
            ZipHandler.prototype._parse = function (...args) {
                globalThis.__parseCount++;
                return originalParse.apply(this, args);
            };
            globalThis.__zipParseInstrumented = true;
        }
    `).runInContext(context);

    return {
        cacheStorage,
        indexedDBStorage,
        context,
        fetches, requests, warnings,
        get digestCount() { return digestCount; },
        get parseCount() { return context.__parseCount; },
        activate() {
            let waiting;
            listeners.get("activate")({ waitUntil(promise) { waiting = promise; } });
            return waiting;
        },
        normalizePath(path) { return new vm.Script(`assetHandlers[0]._normalizeEntryPath(${JSON.stringify(path)})`).runInContext(context); },
        async register(rules = [{ src: virtualRoot, dst: packageUrl, hash: zipHash(archive) }]) {
            let waiting;
            let reply;
            listeners.get("message")({
                source: { url: scope },
                data: { type: "registerMappings", mappingVersion: 2, payload: { rules } },
                ports: [{ postMessage(message) { reply = clone(message); } }],
                waitUntil(promise) { waiting = promise; }
            });
            await waiting;
            return reply;
        },
        async request(path, method = "GET") {
            let responsePromise;
            const url = path.startsWith("https:") ? path : virtualRoot + "/" + path;
            listeners.get("fetch")({
                request: new Request(url, { method }),
                respondWith(promise) { responsePromise = promise; }
            });
            return responsePromise;
        }
    };
}
