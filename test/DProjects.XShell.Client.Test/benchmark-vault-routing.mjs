import {registerHooks} from "node:module";
import {readFileSync} from "node:fs";
import {performance} from "node:perf_hooks";

// Run with node benchmark-vault-routing.mjs [path-to-compatible-core.js].
const coreUrl = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/vault/core.js", import.meta.url).href;
const original = process.argv[2] ? readFileSync(process.argv[2], "utf8") : null;
let metrics;
// Instrument private boundaries in this process only, including when benchmarking a saved pre-change core.
const hook = registerHooks({load(url, context, next) {
    if (url !== coreUrl) return next(url, context);
    const source = original ?? readFileSync(new URL(url), "utf8");
    const select = "async #selectConnection(target, identityId, session) {";
    const authenticate = "async #authenticateName(record, session, purpose, kind) {";
    if (!source.includes(select) || !source.includes(authenticate)) throw new Error("Vault routing instrumentation no longer matches core.js.");
    const instrumented = source
        .replace(select,
            `async #selectConnection(target, identityId, session) {
                const started = performance.now();
                try { return await this.#measureSelection(target, identityId, session); }
                finally { globalThis.measureVaultRouting("resolutionMs", performance.now() - started); }
            }
            async #measureSelection(target, identityId, session) {`)
        .replace(authenticate,
            `async #authenticateName(record, session, purpose, kind) {
                if (kind === "Connection") globalThis.measureVaultRouting("authentications", 1);`);
    return {shortCircuit:true, format:"module", source:instrumented};
}});
globalThis.measureVaultRouting = (key, value) => { if (metrics) metrics[key] += value; };
const {createIndexedDB, createWorkerEnvironment, Identities, Vault, withIdentityDatabase} = await import("./fixtures/vault.mjs");
const {default: VaultStorage} = await import(new URL("./storage.js", coreUrl));
hook.deregister();

const read = VaultStorage.prototype.read;
VaultStorage.prototype.read = function(store, ...args) {
    if (store?.includes("connections")) globalThis.measureVaultRouting("reads", 1);
    return read.call(this, store, ...args);
};
const password = "synthetic routing benchmark password";
const repeats = 20;
const rows = [];
for (const connections of [1, 5, 20, 100]) {
    const realm = index => `https://routing.example/realm-${index}/`;
    const setGlobal = (name, value) => Object.defineProperty(globalThis, name, {value, writable:true, configurable:true});
    setGlobal("indexedDB", withIdentityDatabase(createIndexedDB()).indexedDB);
    let started;
    // Time worker admission from delivery of the Fetch RPC until the controlled native Fetch stub.
    const environment = createWorkerEnvironment(setGlobal, (_, message) => {
        if (message.method === "connections.fetch") started = performance.now();
    });
    setGlobal("fetch", async () => {
        metrics.admissionMs += performance.now() - started;
        return new Response(null, {status:204});
    });
    let disposable;
    try {
        const vault = new Vault();
        await vault.initialize({password});
        const identities = new Identities({bus:{emit() {}}, config:{app:{}}, services:{addDisposable:value => { disposable = value; }}});
        const {id:identityId} = await identities.create({label:"Benchmark"});
        for (let index = 0; index < connections; index++) {
            await vault.connections.create("realm-" + index, {identityId, authType:"httpBearer", realm:realm(index), authInfo:{token:"synthetic-token"}});
        }

        // Every cold sample starts a fresh authenticated session. Warm samples use the same session.
        for (const phase of ["cold", "warm repeated", "warm distributed"]) {
            const samples = phase === "cold" ? 5 : repeats;
            const totals = {reads:0, authentications:0, resolutionMs:0, admissionMs:0};
            for (let index = 0; index < samples; index++) {
                if (phase === "cold") {
                    await vault.lock();
                    await vault.unlock({password});
                }
                started = undefined;
                metrics = totals;
                await vault.connections.fetch(realm(phase === "warm repeated" ? 0 : index % connections), {interactive:false});
                metrics = null;
                if (!Number.isFinite(totals.admissionMs)) throw new Error("Fetch RPC timing marker was not found.");
            }
            rows.push({connections, phase, ...Object.fromEntries(Object.entries(totals)
                .map(([key, value]) => [key, Number((value / samples).toFixed(3))]))});
        }
    } finally { disposable?.dispose(); environment.close(); }
}
console.table(rows);
