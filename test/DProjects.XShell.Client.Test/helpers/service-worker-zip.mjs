import { readFileSync } from "node:fs";
import vm from "node:vm";

const workerPath = new URL("../../../src/DProjects.XShell/Resources/DProjects.XShell/bootstrap/sw.js", import.meta.url);
const workerSource = readFileSync(workerPath, "utf8");
export const packageUrl = "https://cdn.test/orders/1.0.0.hash/module.zip";
export const virtualRoot = "https://example.test/app/_assets/orders/1.0.0.hash";

function clone(value) {
    return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function createIndexedDB(storage) {
    return {
        open() {
            const request = {};
            queueMicrotask(() => {
                const database = {
                    objectStoreNames: { contains() { return true; } },
                    createObjectStore() {},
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
                request.onupgradeneeded?.();
                request.onsuccess?.();
            });
            return request;
        }
    };
}

function createCacheStorage(storage = new Map()) {
    return {
        storage,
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
                }
            };
        }
    };
}

function cacheKey(requestOrUrl) {
    return requestOrUrl instanceof Request ? requestOrUrl.url : String(requestOrUrl);
}

export function createZipWorker({ archive, cacheStorage = createCacheStorage(), networkFetch } = {}) {
    const listeners = new Map();
    const indexedDBStorage = new Map();
    const fetches = [];
    const self = {
        location: { origin: "https://example.test", pathname: "/app/sw.js" },
        registration: { scope: "https://example.test/app/" },
        clients: { async claim() {} },
        async skipWaiting() {},
        addEventListener(type, listener) { listeners.set(type, listener); }
    };
    const fetchImplementation = networkFetch || (async input => {
        const url = input instanceof Request ? input.url : String(input);
        return url === packageUrl ? new Response(archive, { status: 200 }) : new Response("directory", { status: 200 });
    });
    const context = vm.createContext({
        URL, Headers, Request, Response, Blob, DecompressionStream, TextDecoder, queueMicrotask,
        console: { log() {} },
        indexedDB: createIndexedDB(indexedDBStorage),
        caches: cacheStorage,
        self,
        async fetch(input, init) {
            fetches.push(input instanceof Request ? input.url : String(input));
            return fetchImplementation(input, init);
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
        context,
        fetches,
        get parseCount() { return context.__parseCount; },
        clearZipMemory() { new vm.Script("assetHandlers[0].clearMemoryCache();").runInContext(context); },
        normalizePath(path) { return new vm.Script(`assetHandlers[0]._normalizeEntryPath(${JSON.stringify(path)})`).runInContext(context); },
        async register(rules = [{ src: virtualRoot, dst: packageUrl }]) {
            let waiting;
            let reply;
            listeners.get("message")({
                data: { type: "registerMappings", payload: { rules } },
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
