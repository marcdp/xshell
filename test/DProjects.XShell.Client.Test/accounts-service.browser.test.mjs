import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import test from "node:test";
import {chromiumOnly, runInChromium} from "./helpers/chromium.mjs";
import {composeModuleIndexes, fillModuleDefaults, fillResolverRules, normalizeConfiguration} from "./helpers/module-index-composition.mjs";

const resources = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/", import.meta.url);
const mount = "/accounts-service";
const providerAsset = "/providers/accounts-fixture.js";

function select(id, paths) {
    // Compose the authored indexes and real contract inventories against their own asset generations.
    const index = JSON.parse(readFileSync(new URL(id + "/index.jsonc", resources), "utf8").replace(/^\s*\/\/[^\r\n]*/gm, ""));
    const assetsPath = "/_assets/" + id + "/" + index.version + ".dev";
    const selection = {name:id, assetsPath, dependencies:index.dependencies, indexUrl:"https://example.test/" + id + "/index.json"};
    const manifest = normalizeConfiguration(index, selection);
    manifest.files = paths.map(path => {
        const bytes = readFileSync(new URL(id + path, resources));
        return {path:assetsPath + path, size:bytes.length, hash:createHash("sha256").update(bytes).digest("hex")};
    });
    return {...selection, manifest};
}

const provider = readFileSync(new URL("./fixtures/accounts-provider.mjs", import.meta.url));

const framework = select("xshell", ["/contracts/json-validator.json", "/contracts/profiles.json",
    "/schemas/service.schema.json", "/schemas/contract.schema.json"]);
const core = select("x", []);
const accounts = select("x-accounts", ["/contracts/accounts.json"]);
const modules = [framework, core, accounts];

async function serve(request, response) {
    const path = new URL(request.url, "http://localhost").pathname;
    if (path === mount + "/frame") {
        response.writeHead(200, {"Content-Type":"text/html"}).end("<!doctype html>");
        return true;
    }
    if (path === mount + "/config") {
        const options = {providers:{
            fixture:{label:"Worker fixture", implementation:"esm:x:" + providerAsset, options:{label:"Private configuration"}},
            unavailable:{label:"Unavailable", implementation:"esm:x:/providers/absent.js"},
            invalid:{label:"Invalid", implementation:"esm:x:" + providerAsset, options:{label:false}}
        }, vault:{pageUnlock:"page:x-accounts:/unlock.js", pageManager:null}};
        const config = fillModuleDefaults(composeModuleIndexes(modules, accounts, {services:{accounts:{options}}}));
        config.app = {basePath:mount, baseUrl:"http://" + request.headers.host + mount + "/", environment:"Development"};
        // Keep this fixture focused on Accounts and its runtime dependencies.
        config.xshell.services = Object.fromEntries(["accounts", "jsonValidator", "profiles"].map(id => [id, config.xshell.services[id]]));
        fillResolverRules(config);
        response.writeHead(200, {"Content-Type":"application/json"}).end(JSON.stringify(config));
        return true;
    }
    const selected = modules.find(module => path.startsWith(mount + module.assetsPath + "/"));
    if (!selected) return false;
    const relative = path.slice((mount + selected.assetsPath).length);
    if (selected === core && relative === providerAsset) {
        response.writeHead(200, {"Content-Type":"text/javascript"}).end(provider);
        return true;
    }
    if (!/^\/[\w./-]+\.(?:js|json)$/u.test(relative)) return false;
    try {
        const bytes = readFileSync(new URL(selected.name + relative, resources));
        response.writeHead(200, {"Content-Type":relative.endsWith(".js") ? "text/javascript" : "application/json"})
            .end(bytes);
    } catch { response.writeHead(404).end(); }
    return true;
}

test("Configured Accounts uses the XShell Services lifecycle, scoped Providers and cross-document Bus", {...chromiumOnly, timeout:35000}, async () => {
    await runInChromium(async () => {
        const mount = "/accounts-service";
        const config = await (await fetch(mount + "/config")).json();
        const framework = mount + config.xshell.assets.path + "/";
        const accountsPath = mount + config.modules["x-accounts"].assets.path + "/services/accounts/";
        async function start(config, profile) {
            // Use the real framework constructors and the generation-qualified configuration assembled by Bootstrap's helpers.
            const base = config.app.basePath + config.xshell.assets.path + "/";
            const [{default:Services}, {default:Resolver}, {default:Loader}, {default:Contracts}, {default:Bus}] = await Promise.all([
                import(base + "services.js"), import(base + "services/resolver.js"), import(base + "services/loader.js"),
                import(base + "services/contracts.js"), import(base + "services/bus.js")
            ]);
            const bus = new Bus({}, {});
            const resolver = new Resolver({config}, {});
            let services;
            const loader = new Loader({bus, resolver, services:new Proxy({}, {get:(_, id) => services.resolve(id)})},
                {appBasePath:config.app.basePath, xshellAssetsPath:config.xshell.assets.path});
            const contracts = new Contracts({config, loader}, {xshellAssetsPath:config.xshell.assets.path, xshellFiles:config.xshell.files});
            await contracts.init();
            services = new Services({config, loader, contracts, resolver});
            for (const [id, value] of Object.entries({bus, config, resolver, loader, contracts})) services.register(id, value);
            if (profile) {
                const {tabProfileKey} = await import(base + "utils/storage-names.js");
                services.register("profileStartup", {key:tabProfileKey(config.app.basePath), profile});
            }
            await services.init();
            await services.initialize("profiles");
            const events = [];
            bus.addEventListener("*", event => { if (event.type.startsWith("accounts:")) events.push(event); });
            return {services, bus, events, contracts};
        }

        const {indexedDBName} = await import(framework + "utils/storage-names.js");
        const database = indexedDBName("accounts", mount, "default");
        const check = (condition, message) => { if (!condition) throw new Error(message); };
        const failed = async operation => {
            try { await operation(); } catch (error) { return error; }
            throw new Error("Expected Accounts rejection");
        };
        const wait = async (probe, label) => {
            const deadline = AbortSignal.timeout(4500);
            for (let value; !(value = await probe());) {
                if (deadline.aborted) throw new Error("Timed out waiting for " + label);
                await new Promise(resolve => setTimeout(resolve, 15));
            }
        };
        const first = await start(config);
        const frame = document.createElement("iframe");
        frame.src = mount + "/frame";
        await new Promise(resolve => { frame.addEventListener("load", resolve, {once:true}); document.body.append(frame); });
        // Construct the second container in its own document realm while retaining handles for assertions.
        const second = await frame.contentWindow.Function("config", "return (" + start + ")(config)")(frame.contentWindow.structuredClone(config));
        const firstAccounts = first.services.resolve("accounts");
        const peer = second.services.resolve("accounts");
        const providerSettings = config.xshell.services.accounts.options.providers.fixture.options;
        providerSettings.label = "Caller mutation";
        const password = "native configured Accounts fixture";
        const channel = new BroadcastChannel("accounts-service-provider");
        const requested = Promise.withResolvers();
        channel.onmessage = ({data}) => requested.resolve(data.id);
        const originalWorker = globalThis.SharedWorker;
        let workerCount = 0, scoped, replacement, raw;
        globalThis.SharedWorker = new Proxy(originalWorker, {construct(target, args) {
            workerCount++;
            return Reflect.construct(target, args);
        }});
        try {
            const info = first.services.getServiceInfo("accounts");
            check(info.contractId === "accounts" && info.moduleId === "x-accounts" && info.lifetime === "singleton", "compiled Services registration");
            const scope = first.services.beginScope();
            check(firstAccounts === scope.resolve("accounts") && firstAccounts === await first.services.initialize("accounts"), "singleton or lifecycle failure");
            await scope.dispose();
            check((await firstAccounts.list()).length === 0 && !await firstAccounts.getByName("unknown") && workerCount === 0 &&
                !(await indexedDB.databases()).some(entry => entry.name === database), "construction or readonly access opened Accounts storage or worker");
            check(Object.isFrozen(firstAccounts.vault) && Object.isFrozen(firstAccounts.vault.options) &&
                firstAccounts.vault.options.pageUnlock === "page:x-accounts:/unlock.js" && firstAccounts.vault.options.pageManager === null,
                "effective Vault options absent or mutable");

            const contract = first.contracts.getContractById("accounts");
            const vaultType = contract.types.vaultApi;
            check(Object.keys(firstAccounts.vault).sort().join() === [...Object.keys(vaultType.methods), ...Object.keys(vaultType.schema.properties)].sort().join(),
                "unexpected Vault surface");
            for (const key of ["identities", "secrets", "keys", "certificates", "connections", "fetch"]) check(!(key in firstAccounts), "unexpected root " + key);
            check(!("orphans" in firstAccounts.vault) && firstAccounts.vault.generationSignal instanceof AbortSignal &&
                firstAccounts.vault.sessionSignal instanceof AbortSignal, "invalid Vault readonly surface");
            const registrations = firstAccounts.listProviders();
            check(registrations.map(item => item.id).join() === "manual,fixture,unavailable,invalid" &&
                registrations.every(item => !item.options && !item.implementation), "Provider discovery exposed configuration");
            for (const id of ["unavailable", "invalid"]) {
                const error = await failed(() => firstAccounts.createWithProvider(id, {name:id}));
                check(error.code === "account-provider-unavailable", "unavailable Provider ran");
            }

            const brokenListener = () => {
                first.bus.removeEventListener("accounts:changed", brokenListener);
                throw new Error("Injected Bus listener failure");
            };
            first.bus.addEventListener("accounts:changed", brokenListener);
            const account = await firstAccounts.create({name:"work"});
            await firstAccounts.manage(account.id, {edit:{method:"update", args:[{label:"Edited manually"}]}});
            check((await peer.getByName("work")).id === account.id && (await account.getInfo()).label === "Edited manually",
                "public manual Account workflow failed");
            check(Object.isFrozen(account) && [account.secrets, account.keys, account.certificates, account.connections].every(Object.isFrozen) &&
                !account.update && !account.secrets.set && !account.connections.create, "ordinary Account obtained management privileges");
            check((await failed(() => account.secrets.get("no-secret", {interactive:false}))).code === "authentication-required",
                "protected API accepted an unauthenticated request");
            await firstAccounts.vault.initialize({password});
            await peer.vault.ready();

            // Validate scoped Provider workflows and check that raw worker messages confer no authority.
            const creating = firstAccounts.createWithProvider("fixture", {name:"provisioned", pause:true});
            const pendingId = await Promise.race([requested.promise, new Promise((_, reject) => setTimeout(() => reject(new Error("Provider did not start")), 4500))]);
            check(!(await peer.has(pendingId)) && !await peer.getByName("provisioned"), "pending Account visible");
            channel.postMessage(pendingId);
            const provisioned = await creating;
            check((await provisioned.getInfo()).label === "Private configuration" &&
                await provisioned.secrets.get("example") === "private fixture value", "configured Provider or private options did not survive resolution");
            check(await firstAccounts.manage(provisioned.id, "check-retired") === "account-management-required", "retired Provider could write");
            check((await failed(() => firstAccounts.manage(provisioned.id, {label:"wrong"}, {provider:"manual"}))).code === "account-provider-mismatch",
                "stored Provider was not authoritative");
            check((await firstAccounts.manage(provisioned.id, {label:"Managed"}, {provider:"fixture"})).label === "Managed", "configured management failed");
            const {default:WorkerClient} = await import(accountsPath + "worker-client.js");
            const registrars = Object.entries(config.xshell.services.accounts.options.providers).map(([id, definition]) => {
                const {label, implementation, options = {}} = definition;
                return {id, label, url:first.services.resolve("resolver").resolve(implementation).url,
                    options:id === "fixture" ? {label:"Private configuration"} : options};
            });
            raw = new WorkerClient({name:database, frameworkUrl:location.origin + framework, profileId:"default"},
                new URL(accountsPath + "worker.js", location.href), () => {}, undefined, registrars);
            check((await failed(() => raw.request("resource", [provisioned.id, "secrets.set", ["forged", true, {}]],
                {providerId:"fixture", accountId:provisioned.id}))).code === "account-management-required", "direct mutation bypassed Provider");

            // Supply a synthetic WebAuthn credential to the real document adapter, worker, and Bus.
            const {create, get} = navigator.credentials;
            try {
                const rawId = Uint8Array.of(9, 8, 7);
                navigator.credentials.create = async () => ({rawId, getClientExtensionResults:() => ({prf:{enabled:true}})});
                navigator.credentials.get = async () => ({rawId, getClientExtensionResults:() => ({prf:{results:{first:new Uint8Array(32).fill(13)}}})});
                await firstAccounts.vault.passkeys.add({id:"fixture", password});
                await firstAccounts.vault.setSessionMinutes(9);
                await firstAccounts.vault.lock();
                check(await peer.getInfo(provisioned.id), "locked Vault blocked metadata");
                await firstAccounts.vault.unlockWithPasskey({id:"fixture"});
            } finally { navigator.credentials.create = create; navigator.credentials.get = get; }
            await wait(() => second.events.some(({type, detail}) => type === "accounts:resources-changed" && detail.kind === "passkey") &&
                second.events.some(({type, detail}) => type === "accounts:vault-settings-changed" && detail.sessionMinutes === 9) &&
                second.events.some(({type, detail}) => type === "accounts:resources-changed" && detail.accountId === provisioned.id), "resource and settings Bus events");

            // Validate all observed detail fields against the real contract and retain the two reset lifetimes.
            const validator = first.services.resolve("jsonValidator");
            const validateEvents = events => {
                for (const {type, detail} of events) {
                    const fields = contract.events[type]?.detail;
                    check(fields && detail && Object.keys(detail).every(key => Object.hasOwn(fields, key)), "unexpected event detail " + type);
                    for (const [key, field] of Object.entries(fields)) {
                        if (!Object.hasOwn(detail, key)) {
                            check(!field.required, "missing event field " + key);
                            continue;
                        }
                        const schema = field.schema ?? contract.types[field.ref]?.schema ?? {type:field.type};
                        check(validator.validate(detail[key], schema).valid, "invalid event field " + type + " " + key);
                    }
                    if (type === "accounts:resources-changed") check(Object.hasOwn(detail, "accountId") === (detail.kind !== "passkey"), "Passkey ownership leak");
                }
            };
            const oldVault = firstAccounts.vault.generationSignal, oldAccounts = firstAccounts.generationSignal;
            await firstAccounts.vault.reset({confirm:true});
            check(oldVault.aborted && !oldAccounts.aborted && await firstAccounts.has(provisioned.id), "Vault-only reset retired Account metadata");
            const changedConfig = structuredClone(config);
            delete changedConfig.xshell.services.accounts.options.providers.fixture;
            const withoutProvider = await start(changedConfig);
            try {
                const unavailable = withoutProvider.services.resolve("accounts");
                check((await failed(() => unavailable.manage(provisioned.id, {label:"Unavailable"}))).code === "account-provider-unavailable",
                    "Account with unavailable Provider could be managed");
            } finally { await withoutProvider.services.dispose(); }
            await firstAccounts.reset({confirm:true});
            check(oldAccounts.aborted && (await failed(() => provisioned.getInfo())).code === "accounts-context-invalid" &&
                !(await indexedDB.databases()).some(entry => entry.name === database), "full reset did not retire storage");
            await wait(() => [
                "accounts:changed", "accounts:resources-changed", "accounts:vault-status-changed", "accounts:vault-settings-changed",
                "accounts:generation-invalidated", "accounts:vault-generation-invalidated", "accounts:reset-changed"
            ].every(type => first.events.some(event => event.type === type)) &&
                second.events.some(({type, detail}) => type === "accounts:reset-changed" && detail.scope === "accounts" && detail.phase === "completed"),
                "reset and invalidation events");
            validateEvents(first.events);
            validateEvents(second.events);

            // Exercise Profile retirement and ID reuse through a separate public Services instance.
            const profiles = first.services.resolve("profiles");
            const profile = await profiles.create({id:"test-accounts", label:"Accounts Profile"});
            scoped = await start(config, profile);
            const old = await scoped.services.resolve("accounts").create({name:"scoped"});
            await profiles.remove(profile.id);
            check((await failed(() => old.getInfo())).code === "accounts-context-invalid", "Profile retirement kept an old handle");
            const fresh = await profiles.create({id:profile.id, label:"Fresh Profile"});
            replacement = await start(config, fresh);
            const freshAccounts = replacement.services.resolve("accounts");
            check((await freshAccounts.list()).length === 0, "replacement Profile inherited Account storage");
            const next = await freshAccounts.create({name:"scoped"});
            dispatchEvent(new PageTransitionEvent("pagehide", {persisted:true}));
            dispatchEvent(new PageTransitionEvent("pageshow", {persisted:true}));
            check(freshAccounts.generationSignal.aborted && (await failed(() => next.getInfo())).code === "accounts-context-invalid",
                "BFCache restore reactivated a retired instance");
            await replacement.services.dispose();

            // Profile maintenance still owns the Accounts database when this application no longer selects Accounts.
            const withoutAccounts = structuredClone(config);
            delete withoutAccounts.modules["x-accounts"];
            delete withoutAccounts.xshell.services.accounts;
            const maintenance = await start(withoutAccounts);
            try {
                check(!maintenance.services.has("accounts") && !maintenance.contracts.getContractById("accounts"), "unselected Accounts registered");
                await maintenance.services.resolve("profiles").remove(fresh.id);
                const retired = indexedDBName("accounts", mount, fresh.id);
                check(!(await indexedDB.databases()).some(entry => entry.name === retired), "unselected Accounts storage was not cleaned");
            } finally { await maintenance.services.dispose(); }
        } finally {
            raw?.dispose();
            channel.close();
            globalThis.SharedWorker = originalWorker;
            await Promise.all([replacement?.services.dispose(), scoped?.services.dispose(), first.services.dispose(), second.services.dispose()]);
            frame.remove();
        }
    }, [""], {realTime:true, handleRequest:serve});
});
