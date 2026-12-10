import {registerHooks} from "node:module";
import {readFileSync} from "node:fs";
import {performance} from "node:perf_hooks";
import {withTestIdentityProvider} from "./fixtures/identity-provider.mjs";

// Run with node benchmark-vault-routing.mjs [--expanded] [path-to-compatible-core.js].
const coreUrl = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/vault/core.js", import.meta.url).href;
const args = process.argv.slice(2);
const originalPath = args.find(arg => arg !== "--expanded");
const original = originalPath ? readFileSync(originalPath, "utf8") : null;
const expanded = args.includes("--expanded");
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
const {default: IdentitiesRegistry} = await import(new URL("../identities/registry.js", coreUrl));
hook.deregister();

const read = VaultStorage.prototype.read;
VaultStorage.prototype.read = function(store, ...args) {
    if (metrics && store?.includes("connections")) {
        const start = performance.now();
        globalThis.measureVaultRouting("reads", 1);
        return read.call(this, store, ...args).finally(() => globalThis.measureVaultRouting("connectionReadMs", performance.now() - start));
    }
    return read.call(this, store, ...args);
};
const listOwners = IdentitiesRegistry.prototype.list;
IdentitiesRegistry.prototype.list = function(...args) {
    if (!metrics) return listOwners.apply(this, args);
    const start = performance.now();
    globalThis.measureVaultRouting("ownerReads", 1);
    return listOwners.apply(this, args).finally(() => globalThis.measureVaultRouting("ownerReadMs", performance.now() - start));
};
const password = "synthetic routing benchmark password";
const repeats = 20;
const rows = [];
const workloads = [1, 5, 20, 100].map(connections => ({connections, owners:1, orphans:0}));
if (expanded) workloads.push({connections:100, owners:24, orphans:4}, {connections:500, owners:120, orphans:20});
const setGlobal = (name, value) => Object.defineProperty(globalThis, name, {value, writable:true, configurable:true});
for (const {connections, owners, orphans} of workloads) {
    const realm = index => `https://routing.example/realm-${index}/`;
    const database = withIdentityDatabase(createIndexedDB());
    setGlobal("indexedDB", database.indexedDB);
    let started;
    // Time worker admission from delivery of the Fetch RPC until the controlled native Fetch stub.
    const environment = createWorkerEnvironment(setGlobal, (_, message) => {
        if (message.method === "connections.fetch") started = performance.now();
    });
    setGlobal("fetch", async () => {
        metrics.admissionMs += performance.now() - started;
        return new Response(null, {status:204});
    });
    let identities;
    try {
        const vault = new Vault();
        await vault.initialize({password});
        const runtime = withTestIdentityProvider(Identities, {bus:{emit() {}}, config:{app:{}}, services:{resolve:() => vault}});
        identities = runtime.service;
        const ids = [];
        for (let index = 0; index < owners; index++) ids.push((await identities.create({name:"benchmark-owner-" + index, label:"Benchmark owner " + index})).id);
        for (let index = 0; index < connections; index++) {
            await runtime.manage(ids[index % owners], identity => identity.connections.create("realm-" + index, {authType:"httpBearer",
                realm:realm(index), authInfo:{token:"synthetic-token"}}));
        }
        // Model unresolved authenticated owners by removing their independent metadata in the fixture.
        const eligible = owners - orphans;
        for (const id of ids.slice(eligible)) database.identities.deleteRecord("identities", id);

        // Every cold sample starts a fresh authenticated session. Warm samples use the same session.
        const phases = ["cold", "warm repeated", "warm distributed"];
        if (owners > 1) phases.push("warm Identity reference");
        for (const phase of phases) {
            const samples = phase === "cold" ? 5 : repeats;
            const totals = {reads:0, ownerReads:0, authentications:0, connectionReadMs:0, ownerReadMs:0, resolutionMs:0, admissionMs:0};
            for (let index = 0; index < samples; index++) {
                if (phase === "cold") {
                    await vault.lock();
                    await vault.unlock({password});
                }
                started = undefined;
                metrics = totals;
                const destination = phase === "warm repeated" ? 0 : index % (owners === 1 ? connections : eligible);
                await vault.connections.fetch(realm(destination), {
                    interactive:false, ...(phase === "warm Identity reference" && {connection:"benchmark-owner-" + destination % owners})
                });
                metrics = null;
                if (!Number.isFinite(totals.admissionMs)) throw new Error("Fetch RPC timing marker was not found.");
            }
            rows.push({connections, owners, orphanOwners:orphans, phase, ...Object.fromEntries(Object.entries(totals)
                .map(([key, value]) => [key, Number((value / samples).toFixed(3))]))});
        }
    } finally { identities?.dispose(); environment.close(); }
}
console.table(rows);

if (expanded) {
    const inventoryRows = [];
    for (const {count, bytes} of [{count:20, bytes:1024}, {count:80, bytes:128 * 1024}]) {
        const vaultDatabase = createIndexedDB(), database = withIdentityDatabase(vaultDatabase);
        setGlobal("indexedDB", database.indexedDB);
        const environment = createWorkerEnvironment(setGlobal);
        const vault = new Vault();
        const {service:identities, manage} = withTestIdentityProvider(Identities,
            {bus:{emit() {}}, config:{app:{}}, services:{resolve:() => vault}});
        const owner = await identities.create({name:"inventory-owner", label:"Inventory owner"});
        const payload = new Uint8Array(bytes).fill(42), value = "s".repeat(bytes);
        try {
            await vault.initialize({password});
            await manage(owner.id, async identity => {
                for (let index = 0; index < count; index++) {
                    await identity.secrets.set("token-" + index, value);
                    await identity.certificates.import("cert-" + index, payload, {type:"public", format:"der", fileName:"fixture.der"});
                }
            });
            const samples = 5, payloadMiB = parseFloat(((2 * count * bytes) / 2 ** 20).toFixed(3));
            let nextTarget = 0;
            const measure = async (operation, run) => {
                let milliseconds = 0, sampledArrayBuffers = 0;
                for (let sample = 0; sample < samples; sample++) {
                    const target = await identities.create({name:"empty-owner-" + ++nextTarget, label:"Empty owner"});
                    const before = process.memoryUsage().arrayBuffers;
                    let peak = before;
                    vaultDatabase.observeReads(() => { peak = Math.max(peak, process.memoryUsage().arrayBuffers); });
                    try {
                        const start = performance.now();
                        await run(target);
                        milliseconds += performance.now() - start;
                        sampledArrayBuffers = Math.max(sampledArrayBuffers, peak - before, process.memoryUsage().arrayBuffers - before);
                    } finally { vaultDatabase.observeReads(undefined); }
                }
                inventoryRows.push({recordsPerCollection:count, payloadMiB, operation, samples, meanMs:Number((milliseconds / samples).toFixed(3)),
                    sampledArrayBufferMiB:Number((sampledArrayBuffers / 2 ** 20).toFixed(3))});
            };
            await measure("Restricted deletion", target => identities.remove(target.id));
            await measure("Parallel all-owner inventories", () => Promise.all([
                vault.secrets.list({all:true}), vault.keys.list({all:true}), vault.certificates.list({all:true}), vault.connections.list({all:true})
            ]));
            database.identities.deleteRecord("identities", owner.id);
            await measure("Verified orphan inventory", () => vault.orphans.list());
        } finally { identities.dispose(); environment.close(); }
    }
    console.table(inventoryRows);
}
