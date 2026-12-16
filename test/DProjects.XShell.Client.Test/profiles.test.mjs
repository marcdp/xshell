import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";

import {checkProfileId, validProfileId} from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/profiles/id.js";
import {
    historicalProfileLogName, indexedDBName, lastActiveProfileKey, tabProfileKey, profileLifecycleName, profileDatabaseOwner
} from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/utils/storage-names.js";
import {listProfileDatabases} from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/utils/storage-discovery.js";
import JsonValidator from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/json-validator.js";
import detail from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/pages/preferences/profiles-detail.js";
import CoreUi from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/module.js";
import Menus from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/menus.js";
import Events from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/events.js";
import preferences from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/pages/preferences/profiles.js";
import {profileColorStyle, switchProfile} from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/utils/profiles.js";

test("profile slugs and the Service contract accept the same exact identities", async () => {
    const root = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/", import.meta.url);
    const contract = JSON.parse(await readFile(new URL("contracts/profiles.json", root), "utf8"));
    const schema = JSON.parse(await readFile(new URL("schemas/contract.schema.json", root), "utf8"));
    const validator = new JsonValidator();
    assert.ok(validator.validate(contract, schema).valid);
    assert.deepEqual(Object.keys(contract.properties), ["current"]);
    for (const id of ["default", "x", "0", "client-42", "a".repeat(48)]) {
        assert.equal(checkProfileId(id), id);
        assert.ok(validator.validate(id, contract.types.profileId.schema).valid);
    }
    for (const id of ["", "A", "A-b", "-a", "a-", "a--b", "a:b", "a/b", "áll", " a", "a\n", "a".repeat(49), null]) {
        assert.equal(validProfileId(id), false);
        assert.throws(() => indexedDBName("vault", "", id), /profile ID/i);
        assert.equal(validator.validate(id, contract.types.profileId.schema).valid, false);
    }
});

test("the public Profile and metadata inputs validate optional icons and colors", async () => {
    const url = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/contracts/profiles.json", import.meta.url);
    const contract = JSON.parse(await readFile(url, "utf8"));
    const validator = new JsonValidator();
    const fields = {id:"work", label:"Work"};
    const profile = {...fields, description:"", createdAt:null, modifiedAt:null, lastUsedAt:null};
    for (const [schema, value] of [
        [contract.types.profile.schema, profile],
        [contract.methods.create.parameters[0].schema, fields],
        [contract.methods.update.parameters[1].schema, {label:"Work"}]
    ]) {
        assert.ok(validator.validate(value, schema).valid);
        assert.ok(validator.validate({...value, icon:"x-settings", color:"#2563eb"}, schema).valid);
        for (const color of ["#AB12CD", "", " \t\n"]) {
            assert.equal(validator.validate({...value, color}, schema).valid, schema !== contract.types.profile.schema);
        }
        const themeColor = {...value, color:"var(--x-color-primary)", ...(schema === contract.types.profile.schema ? {id:"default"} : {})};
        assert.equal(validator.validate(themeColor, schema).valid, false);
        for (const color of [null, 42, {}, [], "red", "#fff", "#000000ff", " #2563eb", "#2563eb\n", "var(--other)", "url(x)", "#2563eb;color:red"]) {
            assert.equal(validator.validate({...value, color}, schema).valid, false);
        }
        for (const icon of [null, 42, {}, []]) assert.equal(validator.validate({...value, icon}, schema).valid, false);
        assert.equal(validator.validate({...value, unexpected:true}, schema).valid, false);
    }
});

test("profile color presentation uses a theme fallback and chooses a contrasting foreground", () => {
    const fallback = {"--x-profile-background":"var(--x-profile-default-background)", "--x-profile-foreground":"light-dark(#fff, #000)"};
    for (const color of [undefined, "var(--x-color-primary)", "#abcdef;color:red"]) assert.deepEqual(profileColorStyle(color), fallback);
    assert.deepEqual(profileColorStyle("#ffffff"), {"--x-profile-background":"#ffffff", "--x-profile-foreground":"#000"});
    assert.deepEqual(profileColorStyle("#003366"), {"--x-profile-background":"#003366", "--x-profile-foreground":"#fff"});
    assert.equal(profileColorStyle("#777777")["--x-profile-foreground"], "#000");
});

function profilesPage() {
    // Model a nested click target distinct from the host that owns data-id.
    const click = id => ({event:{target:{dataset:{id:"nested"}}, currentTarget:{dataset:{id}}}});
    const state = structuredClone(preferences.state);
    const page = {};
    const calls = [];
    let records = [{id:"default"}, {id:"work"}], pending = [], notify;
    const profiles = {
        current:{id:"default"},
        async list() { return records; },
        async listPendingRemovals() { return pending; },
        async estimateStorage() { return {bytes:0, complete:true}; },
        async select(id) { calls.push(["select", id]); },
        async remove(id) { calls.push(["remove", id]); records = records.filter(record => record.id !== id); }
    };
    const dialog = {async confirm() { return "yes"; }};
    const controller = preferences.controller({state, page, profiles, dialog, bus:{},
        navigation:{async navigate(options) { calls.push(["navigate", options.params]); }},
        events:{on(_, type, method) {
            assert.equal(type, "profiles:changed");
            notify = () => controller[method]();
        }}});
    return {controller, calls, state, profiles, dialog, click, notify:() => notify(), setPending:ids => { pending = ids; }};
}

function profileMenus() {
    const bus = Object.assign(new EventTarget(), { emit(type) { this.dispatchEvent(new Event(type)); } });
    const events = new Events();
    const areas = { getAreas: () => [], getCurrentArea: () => null };
    const definition = { scope: "global", items: [{ source: "profiles" }] };
    const menus = new Menus({ areas, bus }, { definitions: { global: definition, preferences: definition } });
    const records = [{ id: "default", label: "Same" }, { id: "work", label: "Same", icon: "x-settings", color: "#003366" },
        { id: "other", label: "Other", icon: "x-missing" }];
    const profiles = { current: records[0], list: async () => records, select: async () => false };
    const notices = [];
    const dialog = { confirm: async () => "yes", message: async options => notices.push(options) };
    const errors = [];
    const logger = { error: (...args) => errors.push(args) };
    const services = { resolve: name => ({ profiles, dialog, logger })[name] };
    const ui = new CoreUi({ profiles, menus, bus, events, logger, loader: { load: async resource => resource === "icon:x-settings" } });
    return { ui, menus, services, profiles, dialog, notices, errors, records };
}

test("the shared profile inventory preserves identity and survives a failed refresh", async () => {
    const { ui, menus, profiles, errors, records } = profileMenus();
    await ui.start();
    menus.init();
    const preferences = menus.getMenu("preferences"), global = menus.getMenu("global");
    const snapshot = preferences.items;
    assert.deepEqual(global.items, snapshot);
    assert.deepEqual(snapshot.map(({ id, label, icon, suffix }) => [id, label, icon, suffix]),
        [["profile-default", "Same", "x-profile", "✓"], ["profile-work", "Same", "x-settings", ""], ["profile-other", "Other", "x-profile", ""]]);
    assert.deepEqual(snapshot.map(item => item.selected), [true, false, false]);
    assert.equal(snapshot[1].iconBackground, "#003366");

    profiles.list = async () => { throw new Error("read failed"); };
    await ui.refreshProfiles();
    assert.equal(errors.length, 1);
    assert.equal(preferences.items, snapshot);
    profiles.list = async () => records.slice(0, 1);
    await ui.refreshProfiles();
    assert.deepEqual(preferences.items.map(item => item.id), ["profile-default"]);
    assert.deepEqual(preferences.items, global.items);
});

test("profile menu commands allow separate confirmations and surface failures", async () => {
    const { ui, menus, profiles, services, dialog, notices } = profileMenus();
    await ui.start();
    menus.init();
    const [active, work, other] = menus.getMenu("preferences").items;
    const activate = item => switchProfile(item.command, services);
    const canceled = Promise.withResolvers();
    let confirmations = 0;
    dialog.confirm = options => {
        assert.match(options.message, /reload this tab/);
        confirmations++;
        return canceled.promise;
    };
    await activate(active);
    await activate({ command: "expand" });
    assert.equal(confirmations, 0);
    const choices = [activate(work), activate(other)];
    assert.equal(confirmations, 2);
    canceled.resolve("no");
    await Promise.all(choices);

    const saving = Promise.withResolvers();
    const calls = [];
    dialog.confirm = async () => "yes";
    profiles.select = id => { calls.push(id); return saving.promise; };
    const switching = activate(work);
    saving.reject(new Error("Could not save the selected profile."));
    await switching;
    assert.deepEqual(calls, ["work"]);
    assert.equal(notices[0].type, "error");
    assert.equal(notices[0].message, "Could not save the selected profile.");
    assert.equal(profiles.current.id, "default");

});

test("the Profiles Page ignores confirmation and refresh completions after unload", async () => {
    const {controller, calls, state, profiles, dialog, click} = profilesPage();
    const confirmation = Promise.withResolvers(), inventory = Promise.withResolvers();
    dialog.confirm = () => confirmation.promise;
    profiles.list = () => inventory.promise;
    const action = controller.remove(click("work"));
    const refresh = controller.refresh();
    controller.unload();
    const snapshot = structuredClone(state);
    confirmation.resolve("yes");
    inventory.resolve([{id:"other"}]);
    await Promise.all([action, refresh]);
    assert.deepEqual(state, snapshot);
    assert.deepEqual(calls, []);
});

test("the Profiles Page serializes removal, handles errors, and refreshes the inventory", async () => {
    const {controller, calls, state, profiles, dialog, click} = profilesPage();
    await controller.load();
    dialog.confirm = async ({message}) => {
        assert.match(message, /Permanently delete.*local data.*settings.*OPFS files.*cannot be undone/);
        return "no";
    };
    await controller.remove(click("work"));
    assert.deepEqual(calls, []);
    assert.equal(state.busy, false);

    dialog.confirm = async () => "yes";
    const removal = Promise.withResolvers();
    const remove = profiles.remove;
    profiles.remove = id => removal.promise.then(() => remove(id));
    const removing = controller.remove(click("work"));
    assert.equal(state.busy, true);
    await controller.remove(click("other"));
    removal.reject(new Error("Profile is in use by another XShell tab."));
    await removing;
    assert.deepEqual(calls, []);
    assert.equal(state.error, "Profile is in use by another XShell tab.");
    assert.equal(state.busy, false);
    assert.ok(state.profiles.some(profile => profile.id === "work"));

    profiles.remove = remove;
    await controller.remove(click("work"));
    assert.deepEqual(calls, [["remove", "work"]]);
    assert.deepEqual(state.profiles.map(profile => profile.id), ["default"]);
    assert.equal(state.error, "");
    assert.equal(state.busy, false);
});

test("pending removal stays visible, retries through confirmation, and clears on a registry notification", async () => {
    const {controller, calls, state, profiles, dialog, click, notify, setPending} = profilesPage();
    await controller.load();
    profiles.remove = async id => {
        calls.push(["remove", id]);
        setPending(["work"]);
        throw Object.assign(new Error("Profile removal is still pending."), {code:"profile-removal-pending"});
    };
    await controller.remove(click("work"));
    assert.equal(state.error, "Profile removal is still pending.");
    assert.deepEqual(state.pending, ["work"]);
    assert.equal(state.busy, false);

    dialog.confirm = async () => "no";
    await controller.remove(click("work"));
    assert.equal(calls.length, 1);
    assert.equal(state.error, "Profile removal is still pending.");
    dialog.confirm = async () => "yes";
    await controller.remove(click("work"));
    assert.deepEqual(calls, [["remove", "work"], ["remove", "work"]]);

    setPending([]);
    await notify();
    assert.deepEqual(state.pending, []);
    assert.equal(state.error, "");
});

test("profile editing uses the x-listview activation payload or the button's data-id", async () => {
    const {controller, calls, click} = profilesPage();
    await controller.edit({event:{detail:{value:"work"}, target:{value:"nested"}, currentTarget:{}}});
    await controller.edit(click("other"));
    assert.deepEqual(calls, [["navigate", {"profile-id":"work"}], ["navigate", {"profile-id":"other"}]]);
});

test("the Profiles Page bounds parallel scans and keeps results across metadata refreshes", async () => {
    const {controller, profiles, state, notify} = profilesPage();
    const pending = Promise.withResolvers(), work = Promise.withResolvers();
    const calls = [];
    profiles.list = async () => [{id:"default"}, {id:"work"}, {id:"new"}];
    profiles.estimateStorage = async (id, {signal}) => {
        calls.push(id);
        assert.ok(signal instanceof AbortSignal);
        if (id === "default") return pending.promise;
        if (id === "work") return work.promise;
        return {bytes:0, complete:true};
    };
    await controller.load();
    assert.deepEqual(state.sizes, {});
    assert.equal(state.busy, false);
    assert.deepEqual(calls, ["default", "work"]);
    await notify();
    assert.deepEqual(calls, ["default", "work"]);

    // A queued profile starts only after a slot frees, without waiting for the first scan.
    work.resolve({bytes:null, complete:false});
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls, ["default", "work", "new"]);
    assert.equal(state.sizes["profile-new"], "0 B");
    pending.resolve({bytes:2048, complete:false});
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(state.sizes, {"profile-default":"2.00 KiB (partial)", "profile-work":"Unavailable", "profile-new":"0 B"});
});

test("the Profiles Page aborts estimates on unload and before conflicting profile actions", async () => {
    for (const action of ["unload", "remove"]) {
        const {controller, profiles, state, click} = profilesPage();
        const pending = Promise.withResolvers();
        let signal;
        profiles.estimateStorage = (_, options) => {
            if (signal?.aborted) return {bytes:0, complete:true};
            signal = options.signal;
            return pending.promise;
        };
        await controller.load();
        await controller[action](click("work"));
        assert.ok(signal.aborted, action);
        pending.resolve({bytes:400, complete:true});
        await new Promise(resolve => setImmediate(resolve));
        assert.deepEqual(state.sizes, action === "unload" ? {} : {"profile-default":"0 B"});
    }
});

test("profile storage identities separate services, slugs, mounts, and historical log identities", () => {
    assert.equal(indexedDBName("preferences", ""), "xshell-preferences");
    assert.equal(indexedDBName("vault", "/", "default"), "xshell-vault");
    assert.equal(indexedDBName("logs", "/demo-app/shared/", "default"), "/demo-app/shared:xshell-logs");
    assert.equal(indexedDBName("profiles", "/demo-app/shared"), "/demo-app/shared:xshell-profiles");
    assert.equal(tabProfileKey("/"), "xshell-profile");
    assert.equal(tabProfileKey("/admin/"), "/admin:xshell-profile");
    assert.equal(tabProfileKey("/apps/demo"), "/apps/demo:xshell-profile");
    assert.equal(tabProfileKey("/demo-app/shared/"), "/demo-app/shared:xshell-profile");
    assert.equal(lastActiveProfileKey("/"), "xshell-profile-last-active");
    assert.equal(lastActiveProfileKey("/admin/"), "/admin:xshell-profile-last-active");
    assert.equal(lastActiveProfileKey("/apps/demo/"), "/apps/demo:xshell-profile-last-active");
    assert.equal(lastActiveProfileKey("https://example.test/a@b/?ignored#ignored"), "/a%40b:xshell-profile-last-active");
    assert.equal(lastActiveProfileKey("/a%40b/"), "/a%2540b:xshell-profile-last-active");
    assert.equal(profileLifecycleName("/app/", "work"), profileLifecycleName("/app", "work"));
    assert.notEqual(profileLifecycleName("/app", "work"), profileLifecycleName("/app", "worker"));
    assert.throws(() => historicalProfileLogName("/", "default", "old-log name"), /not profile-owned/);
    assert.equal(historicalProfileLogName("/", "work", "custom logs"), ":logs:xshell-logs:custom logs@work");
    assert.equal(historicalProfileLogName("/admin/", "work", "customer-a"), ":logs:/admin:xshell-logs:customer-a@work");
    assert.equal(historicalProfileLogName("/a@b", "work", "team@home% 📝"), ":logs:/a%40b:xshell-logs:team%40home%25 📝@work");
    assert.equal(historicalProfileLogName("/", "work", "\uD800"), ":logs:xshell-logs:%D800@work");
    const names = new Set();
    const add = name => { assert.ok(!names.has(name), name); names.add(name); };
    for (const path of ["/", "/a-b", "/a/b", "/a//b", "/a/%2Fb", "/a%2Fb", "/xshell/vault", "/a@b", "/a%40b", "/a:xshell-logs", "/a%3Axshell-logs"]) {
        for (const id of ["default", "work", "work-dev", "dev"]) {
            for (const service of ["vault", "vault-work", "x-identity", "logs", "logs-custom", "vault-xshell-vault"]) add(indexedDBName(service, path, id));
            if (id === "default") continue;
            for (const name of ["logs", "vault@dev", "vault%40dev", "vault:dev", "vault%3Adev", "\uD800", "%D800", "/a:xshell-logs"]) {
                add(historicalProfileLogName(path, id, name));
            }
        }
    }
});

test("database ownership follows the exact mount, Profile suffix and legacy log encoding", () => {
    // Cover canonical service names, root and mounted Profile identities, and ambiguous origin names.
    const mounted = "/apps/a:b@c/%40/";
    const historical = historicalProfileLogName(mounted, "work", "custom:@%\u0000\uD800/😀");
    for (const [name, path, owner] of [
        ["xshell-custom", "", "default"], ["xshell-custom@work", "/", "work"],
        ["/apps/demo:xshell-uninstalled@work", "https://example.test/apps/demo/?a#b", "work"],
        ["/apps/demo:xshell-x-identity", "/apps/demo", "default"],
        ["/apps/demo:xshell-custom@workshop", "/apps/demo", "workshop"],
        ["/apps/demo:xshell-custom@work", "/apps-demo", null],
        ["/apps/demo:xshell-custom@work", "/apps/demo-child", null],
        ["/apps/a%3Ab%40c/%2540:xshell-custom@work", mounted, "work"],
        ["/apps/a%3Ab%40c/%2540:xshell-custom@work", "/apps/a%3Ab%40c/%40/", null],
        [historical, mounted, "work"], [historical, "/apps", null],
        [":logs:xshell-logs:custom@work", "/", "work"], [":logs:xshell-logs:custom", "/", null],
        [":logs:xshell-logs:raw%40@work", "", "work"], [":logs:xshell-logs:raw%41@work", "", null],
        [":logs:xshell-logs:raw%4a@work", "", null], [":logs:xshell-logs:raw@@work", "", null],
        ["unrelated@work", "", null], ["xshell-foreign/name@work", "", null],
        ["xshell-custom@other@work", "", null], ["xshell-custom@default", "", null],
        ["xshell-custom@Work", "", null], ["xshell-custom@work\n", "", null], ["xshell-@work", "", null],
        ["xshell-profiles", "", null], ["/admin:xshell-profiles", "/admin", null],
        ["xshell-sw", "", null], ["xshell-team%2Dadmin-xshell-sw", "", null],
        ["/admin:xshell-sw", "/admin", "default"], ["xshell-sw@work", "", "work"]
    ]) assert.equal(profileDatabaseOwner(name, path), owner, name);
});

test("Profile discovery uses the catalog only and propagates incomplete enumeration and cancellation", async t => {
    // Supply duplicate, unrelated and malformed catalog entries without an open method.
    const factory = {};
    const previous = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
    Object.defineProperty(globalThis, "indexedDB", {configurable:true, value:factory});
    t.after(() => previous ? Object.defineProperty(globalThis, "indexedDB", previous) : delete globalThis.indexedDB);
    await assert.rejects(listProfileDatabases("/admin", "work"), /enumeration is unavailable/);
    factory.databases = async () => ["z", "a", "z"].map(service => ({name:indexedDBName(service, "/admin", "work")}))
        .concat([{name:"/admin:xshell-a@workshop"}, {name:"/admin:xshell-profiles"}, {name:"unrelated@work"}]);
    assert.deepEqual(await listProfileDatabases("/admin", "work"), ["/admin:xshell-a@work", "/admin:xshell-z@work"]);
    factory.databases = async () => [{}];
    await assert.rejects(listProfileDatabases("/admin", "work"), /did not report every name/);
    const inaccessible = new Error("catalog inaccessible");
    factory.databases = async () => { throw inaccessible; };
    await assert.rejects(listProfileDatabases("/admin", "work"), error => error === inaccessible);

    // Cancel a pending native enumeration and allow its late failure to settle independently.
    const pending = Promise.withResolvers(), started = Promise.withResolvers(), controller = new AbortController();
    factory.databases = () => { started.resolve(); return pending.promise; };
    const discovery = listProfileDatabases("/admin", "work", {signal:controller.signal});
    await started.promise;
    controller.abort();
    await assert.rejects(discovery, error => error === controller.signal.reason);
    pending.reject(inaccessible);
    await assert.rejects(listProfileDatabases("/admin", "work", {signal:controller.signal}), error => error === controller.signal.reason);
});

test("profile editor loads and submits icons while preserving the original profile ID", async () => {
    const calls = [];
    const profiles = {
        async get(id) { return {id, label:"Work", description:"", icon:"x-settings"}; },
        async update(...args) { calls.push(["update", ...args]); },
        async create(...args) { calls.push(["create", ...args]); }
    };
    const page = {async close() { calls.push(["close"]); }};
    const editState = {...detail.state, profileId:"work"};
    const events = {on() {}};
    const editing = detail.controller({state:editState, page, profiles, events});
    await editing.load();
    assert.equal(editState.editing, true);
    assert.equal(editState.id, "work");
    assert.equal(editState.icon, "x-settings");
    Object.assign(editState, {profileId:"different", id:"forged", description:"Updated", icon:null});
    await editing.save();
    const newState = {...detail.state, profileId:""};
    const creating = detail.controller({state:newState, page, profiles, events});
    await creating.load();
    Object.assign(newState, {id:"new-work", label:"Work", icon:"x-check"});
    await creating.save();
    creating.unload();
    await creating.save();
    assert.deepEqual(calls, [
        ["update", "work", {label:"Work", description:"Updated", icon:""}], ["close"],
        ["create", {id:"new-work", label:"Work", description:"", icon:"x-check"}], ["close"]
    ]);
});
