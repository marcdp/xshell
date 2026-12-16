import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {chromiumOnly, runInChromium} from "./helpers/chromium.mjs";
import {composeModuleIndexes, normalizeConfiguration} from "./helpers/module-index-composition.mjs";
import Identities from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/identities/identities.js";
import JsonValidator from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/json-validator.js";
import Manual from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/providers/identity-manual.js";

test("ordinary modules contribute distinct Identity Providers and duplicate identifiers are rejected", async () => {
    const root = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/", import.meta.url);
    const manifest = async name => JSON.parse((await readFile(new URL(name + "/index.jsonc", root), "utf8"))
        .replace(/^\s*\/\/[^\r\n]*/gm, ""));
    const xshell = await manifest("xshell"), x = await manifest("x");
    const fixture = id => ({modules:{extra:{}}, xshell:{services:{identities:{options:{providers:{
        [id]:{label:"Extra", implementation:"/provider.js"}
    }}}}}});
    const make = (name, manifest) => {
        const module = {name, version:"1.0.0", hash:"dev", assetsPath:"/_assets/" + name + "/1.0.0.dev",
            indexUrl:`https://example.test/${name}/index.json`,
            dependencies:name === "extra" ? {x:"*"} : {}};
        return {...module, manifest:normalizeConfiguration(manifest, module)};
    };
    const framework = make("xshell", xshell), core = make("x", x), module = make("extra", fixture("secondary"));
    const config = composeModuleIndexes([framework, core, module], module);
    assert.deepEqual(Object.keys(config.xshell.services.identities.options.providers), ["manual", "secondary"]);
    assert.equal(config.xshell.services.identities.options.providers.manual.implementation, "/_assets/x/1.0.0.dev/providers/identity-manual.js");
    const duplicate = make("extra", fixture("manual"));
    assert.throws(() => composeModuleIndexes([framework, core, duplicate], duplicate), /Duplicate Identity Provider registration 'manual'/);
});

test("Identity Provider discovery validates distinct registrations and returns detached metadata", async () => {
    const jsonValidator = new JsonValidator(), config = {app:{}}, bus = {emit() {}};
    const loads = [];
    class Configured {
        static optionsSchema = {type:"object", required:["value"], additionalProperties:false, properties:{value:{type:"integer"}}};
        constructor(_, {value}) { loads.push(value); }
        create() {}
        manage() {}
    }
    const loader = {load:async ref => ({"esm:/manual.js":Manual, "esm:/configured.js":Configured, "esm:/invalid.js":{}})[ref]};
    const settings = {providers:{
        manual:{label:"Manual", icon:"x-profile", implementation:"/manual.js"},
        first:{label:"First", description:"One", implementation:"/configured.js", options:{value:1}},
        second:{label:"Second", implementation:"/configured.js", options:{value:2}},
        unknown:{label:"Missing", implementation:"/missing.js"},
        invalid:{label:"Invalid", implementation:"/invalid.js"},
        "invalid-options":{label:"Invalid options", implementation:"/configured.js", options:{value:"wrong"}}
    }};
    assert.equal(jsonValidator.validate(settings, Identities.optionsSchema).valid, true);
    for (const invalid of [{providers:{"Not-slug":settings.providers.manual}}, {providers:{manual:{...settings.providers.manual, credentials:{}}}}, {unknown:true}]) {
        assert.equal(jsonValidator.validate(invalid, Identities.optionsSchema).valid, false);
    }
    assert.throws(() => new Identities({bus, config, loader, jsonValidator}, {providers:{manual:{...settings.providers.manual, options:[]}}}),
        /Invalid Identity Provider registration/u);
    const service = new Identities({bus, config, loader, jsonValidator}, settings);
    try {
        const options = await service.listProviders();
        assert.deepEqual(options, [{id:"manual", label:"Manual", icon:"x-profile"}, {id:"first", label:"First", description:"One"}, {id:"second", label:"Second"}]);
        options[0].label = "Changed";
        assert.equal((await service.listProviders())[0].label, "Manual");
        assert.deepEqual(loads, [1, 2]);
        for (const id of ["unknown", "invalid", "invalid-options"]) await assert.rejects(service.createWithProvider(id), /Identity Provider/);
        await assert.rejects(service.createWithProvider("absent"), {code:"identity-provider-unavailable"});
        await assert.rejects(service.createWithProvider("Not-slug"), TypeError);
    } finally { service.dispose(); }
});

test("providers enforce native Identity and Vault ownership and recover incomplete provisioning", {...chromiumOnly, timeout:45_000}, async () => {
    await runInChromium(async () => {
        const {default: Identities} = await import("/resources/xshell/services/identities/identities.js");
        const {default: Vault} = await import("/resources/xshell/services/vault/vault.js");
        const {default: JsonValidator} = await import("/resources/xshell/services/json-validator.js");
        const {default: Manual} = await import("/resources/x/providers/identity-manual.js");
        const {indexedDBName} = await import("/resources/xshell/utils/storage-names.js");
        const check = (condition, message) => { if (!condition) throw new Error(message); };
        async function rejects(work, pattern) {
            try { await work; } catch (error) {
                if (pattern.test([error.code, error.name, error.message].join(" "))) return;
                throw error;
            }
            throw new Error("Expected " + pattern);
        }
        const config = {app:{basePath:"/workflow"}}, password = "native Identity Provider fixture";
        const vault = new Vault({config}), bus = {emit() {}};
        const name = indexedDBName("identities", "/workflow", "default");
        const request = pending => new Promise((resolve, reject) => {
            pending.onsuccess = () => resolve(pending.result);
            pending.onerror = () => reject(pending.error);
        });
        const uuid = crypto.randomUUID(), date = new Date().toISOString();
        const storedOwner = {id:uuid, name:"stored-owner", label:"Stored owner", description:"", issuer:null, subject:null,
            claims:[{type:"team", value:"original"}], createdAt:date, modifiedAt:date, lastUsedAt:null, revision:1, provider:"manual"};
        async function seedRegistry(version, record) {
            const open = indexedDB.open(name, version);
            open.onupgradeneeded = () => {
                const store = open.result.createObjectStore("identities", {keyPath:"id"});
                store.createIndex("name", "name", {unique:true});
                store.add(record);
            };
            (await request(open)).close();
        }
        await seedRegistry(3, storedOwner);

        const observed = {};
        class Fixture {
            static optionsSchema = {type:"object", additionalProperties:false, required:["id"], properties:{id:{type:"string"}}};
            constructor(services, {id}) { this.id = id; }
            async create({input, providerId}) {
                check(providerId === this.id, "Creation did not receive the selected registration ID");
                if (!input) return;
                if (typeof input !== "string") return input;
                return {metadata:{name:input}, provision:async identity => {
                    observed.pending = identity.id;
                    await identity.secrets.set("token", "synthetic-only", {createOnly:true});
                    check(!(await identities.has(identity.id)), "Pending metadata leaked");
                    check(!await identities.get(identity.id), "Pending resources were exposed by an ordinary Identity handle");
                    check(!(await vault.orphans.list({collection:"secrets"})).some(row => row.identityId === identity.id), "Pending inventory leaked");
                    if (input === "failure") throw new Error("sensitive fixture error");
                    if (input === "failed-write") await identity.secrets.set("token", "duplicate", {createOnly:true}).catch(() => {});
                    if (input === "session-loss") await vault.lock();
                }};
            }
            async manage(identity, {providerId}) {
                check(providerId === this.id && providerId === (await identity.getInfo()).provider,
                    "Management did not receive the recorded registration ID");
                observed.handle = identity;
                observed.registration = this.id;
                if (observed.work) await observed.work(identity);
            }
            get remove() { observed.removalHookRead = true; throw new Error("obsolete hook"); }
        }
        let manualAction;
        const services = {resolve:key => key === "vault" ? vault : {navigate:args => {
            check(args.open === "stack" && args.waitForClose, "Manual did not use an awaited stack editor");
            return manualAction(args);
        }}};
        const loader = {load:ref => ref === "esm:/manual.js" ? Manual : Fixture};
        const providers = {manual:{label:"Manual", implementation:"/manual.js"},
            first:{label:"First", implementation:"/fixture.js", options:{id:"first"}},
            second:{label:"Second", implementation:"/fixture.js", options:{id:"second"}}};
        const dependencies = {config, bus, services, loader, jsonValidator:new JsonValidator()};
        const identities = new Identities(dependencies, {providers});
        const openedOwner = await identities.getInfo(uuid);
        check(Object.keys(openedOwner).length === Object.keys(storedOwner).length && Object.keys(storedOwner).every(key =>
            JSON.stringify(openedOwner[key]) === JSON.stringify(storedOwner[key])), "The current-schema Identity changed");
        const obsolete = indexedDB.open(name, 2);
        try { (await request(obsolete)).close(); throw new Error("The old schema reopened"); }
        catch (error) { check(error.name === "VersionError", error.message); }

        manualAction = ({context}) => {
            check(context.creationSignal instanceof AbortSignal && !context.creationSignal.aborted && Object.keys(context).length === 1,
                "The Manual creation form was not admitted with a workflow signal");
            return {name:"local"};
        };
        const local = await identities.createWithProvider("manual");
        check((await local.getInfo()).provider === "manual", "Manual creation did not set ownership");
        manualAction = ({context, params}) => {
            check(context === undefined && params["identity-id"] === local.id, "Manual editor did not open by UUID alone");
        };
        await identities.manage(local.id);
        const edit = async (id, method, args, collection) => {
            const result = await identities.manage(id, {edit:{collection, method, args}}, {provider:"manual"});
            if (!result.ok) throw result.error;
            return result.value;
        };
        await edit(local.id, "update", [{label:"Changed"}, {expectedRevision:1}]);
        check((await local.getInfo()).label === "Changed", "Manual management did not update metadata");
        await rejects(edit(local.id, "update", [{label:"Stale"}, {expectedRevision:1}]), /identity-conflict/);
        await rejects(identities.manage(local.id, {edit:{method:"update", args:[{label:"Aborted"}]}},
            {provider:"manual", signal:AbortSignal.abort(new Error("Editor closed"))}), /Editor closed/);
        await vault.initialize({password});

        check(await identities.createWithProvider("first") === undefined, "Provider cancellation persisted");
        await rejects(identities.createWithProvider("first", {metadata:{name:"invalid", provider:"second"}}), /unknown fields/);
        await rejects(identities.createWithProvider("first", {metadata:{name:"invalid"}, provision:"invalid"}), /provisioning function/);
        check(!await identities.getByName("invalid"), "Invalid drafts were written");
        const item = await identities.createWithProvider("first", "successful");
        await rejects(edit(item.id, "update", [{label:"Wrong provider"}]), /belongs to provider/);
        const second = await identities.createWithProvider("second", "second");
        check((await item.getInfo()).provider === "first" && (await second.getInfo()).provider === "second", "Provider registration switched");
        check(item.secrets.set === undefined && await item.secrets.get("token") === "synthetic-only", "Ordinary handle authority or consumption is wrong");
        check(vault.secrets === undefined && vault.keys === undefined && vault.certificates === undefined &&
            vault.connections.create === undefined, "Vault exposed a parallel resource management API");
        observed.work = async identity => {
            await rejects(identity.update({provider:"second"}), /unknown fields/);
            await rejects(identity.secrets.set("token", "wrong", {identityId:second.id}), /ownership selectors/);
            await identity.secrets.set("token", "managed");
            await identity.keys.create("signature", {algorithm:"ECDSA", namedCurve:"P-256"});
            await identity.certificates.import("public-cert", Uint8Array.of(48, 0), {type:"public", format:"der", fileName:"fixture.der"});
            await identity.connections.create("custom-auth", {realm:"https://example.test/", authType:"httpBasic",
                authInfo:{username:"test", password:"fixture-connection-password"}});
        };
        await identities.manage(item.id);
        check(observed.registration === "first" && await item.secrets.get("token") === "managed", "Management dispatch failed");
        await rejects(observed.handle.secrets.set("token", "stale"), /abort/i);
        check(await second.secrets.get("token") === "synthetic-only", "A different registration was modified");
        const data = Uint8Array.of(1, 2, 3), signature = await item.keys.sign("signature", data);
        check(await item.keys.verify("signature", data, signature), "Provider-managed Key cannot be used");
        check((await item.certificates.list()).length === 1, "The provider's Certificate did not persist");
        check((await item.connections.getInfo("custom-auth")).authType === "httpBasic", "Connection mechanism depended on the Identity Provider");
        const vaultDb = await request(indexedDB.open(indexedDBName("vault", "/workflow", "default")));
        const read = vaultDb.transaction(["secrets", "connections"]);
        const persisted = await Promise.all(["secrets", "connections"].map(store => request(read.objectStore(store).getAll())));
        vaultDb.close();
        check(!/synthetic-only|fixture-connection-password/u.test(JSON.stringify(persisted)), "Confidential values were stored in plaintext");

        const current = await item.getInfo(), writes = [];
        observed.work = identity => {
            writes.push(identity.update({description:"Edit " + writes.length}, {expectedRevision:current.revision}));
            return writes.at(-1).catch(() => {});
        };
        await Promise.all([identities.manage(item.id), identities.manage(item.id)]);
        const saved = await Promise.allSettled(writes);
        check(saved.filter(result => result.status === "fulfilled").length === 1 &&
            saved.some(result => result.reason?.code === "identity-conflict"), "Concurrent metadata edits lost their revision precondition");

        await rejects(identities.createWithProvider("first", "failure"), /could not provision resources/);
        check(!await identities.getByName("failure"), "Partial provisioning became visible");
        await rejects(identities.createWithProvider("first", "failed-write"), /could not provision resources/);
        check(!await identities.getByName("failed-write"), "A failed Vault write was ignored");
        check((await vault.orphans.list()).length === 0, "Provisioning rollback created an orphan");
        const retry = await identities.createWithProvider("first", "failure-ok");
        check(await retry.secrets.get("token") === "synthetic-only", "Rollback disrupted later provisioning");
        await rejects(identities.createWithProvider("first", "session-loss"), /locked|stale|session/i);
        check(!await identities.getByName("session-loss"), "Session loss published credentials");
        await vault.unlock({password});
        for (let i = 0; i < 80; i++) {
            const db = await request(indexedDB.open(name, 3));
            const pending = await request(db.transaction("identities").objectStore("identities").get(observed.pending));
            db.close();
            if (!pending) break;
            if (i === 79) throw new Error("Pending record was not recovered");
            await new Promise(resolve => setTimeout(resolve, 25));
        }
        check((await vault.orphans.list()).length === 0, "Recovery left a Vault orphan");
        const unavailable = new Identities(dependencies, {providers:{manual:providers.manual}});
        check((await unavailable.getInfo(second.id)).provider === "second", "Missing provider changed ownership");
        await rejects(unavailable.manage(second.id), /identity-provider-unavailable/);
        check(await (await unavailable.get(second.id)).secrets.get("token") === "synthetic-only", "Missing provider disabled consumption");
        const reached = Promise.withResolvers(), resume = Promise.withResolvers();
        observed.work = async identity => {
            reached.resolve();
            await resume.promise;
            await rejects(identity.secrets.set("token", "late"), /identity-not-found/);
        };
        const managing = identities.manage(second.id);
        await reached.promise;
        await unavailable.remove(second.id, {cascade:true});
        check(!await identities.has(second.id), "Missing provider blocked removal");
        resume.resolve();
        await managing;
        await identities.remove(item.id, {cascade:true});
        check(!await identities.has(item.id) && !observed.removalHookRead, "Local removal reached a provider hook");
        check(!((await vault.orphans.list({collection:"keys"})).some(row => row.identityId === item.id)), "Cascade left a managed resource behind");

        // A historical registry cannot be opened, migrated, or used to classify existing Vault ownership.
        await edit(uuid, "set", ["stored-token", "persisted-vault-value"], "secrets");
        const {provider, ...historical} = storedOwner;
        unavailable.dispose();
        identities.dispose();
        await request(indexedDB.deleteDatabase(name));
        await seedRegistry(2, historical);
        const rejected = new Identities(dependencies, {providers});
        await rejects(rejected.get(uuid), /identity-schema-unsupported/);
        await rejects(vault.orphans.list(), /identity-schema-unsupported/);
        const preserved = await request(indexedDB.open(name, 2));
        try {
            check(JSON.stringify(await request(preserved.transaction("identities").objectStore("identities").getAll())) ===
                JSON.stringify([historical]), "The unsupported registry changed");
        } finally { preserved.close(); }
        rejected.dispose();

        // Restore the exact current-schema fixture record and verify the Vault resource survived.
        await request(indexedDB.deleteDatabase(name));
        await seedRegistry(3, storedOwner);
        const reopened = new Identities(dependencies, {providers});
        const restored = await reopened.get(uuid);
        check(restored.id === storedOwner.id && (await restored.getInfo()).provider === "manual", "Current ownership changed");
        check(await restored.secrets.get("stored-token") === "persisted-vault-value", "Rejecting the registry changed Vault resources");
        reopened.dispose();
        vault.dispose();
    }, ["provider-workflows"], {realTime:true});
});
