import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";

import {checkProfileId, validProfileId} from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/utils/profile-id.js";
import {
    customProfileLogName, indexedDBName, lastActiveProfileKey, preferredProfileKey, profileLifecycleName
} from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/utils/urls.js";
import JsonValidator from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/json-validator.js";
import detail from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/pages/preferences/profiles-detail.js";
import preferences from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/pages/preferences/profiles.js";
import {profileColorStyle} from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/utils/profiles.js";

test("profile slugs and the Service contract accept the same exact identities", async () => {
    const root = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/", import.meta.url);
    const contract = JSON.parse(await readFile(new URL("contracts/profiles.json", root), "utf8"));
    const schema = JSON.parse(await readFile(new URL("schemas/contract.schema.json", root), "utf8"));
    const validator = new JsonValidator();
    assert.ok(validator.validate(contract, schema).valid);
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
    const profile = {...fields, description:"", createdAt:null, modifiedAt:null, lastUsedAt:null, revision:1};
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
        assert.equal(validator.validate(themeColor, schema).valid, schema === contract.types.profile.schema);
        for (const color of [null, 42, {}, [], "red", "#fff", "#000000ff", " #2563eb", "#2563eb\n", "var(--other)", "url(x)", "#2563eb;color:red"]) {
            assert.equal(validator.validate({...value, color}, schema).valid, false);
        }
        for (const icon of [null, 42, {}, []]) assert.equal(validator.validate({...value, icon}, schema).valid, false);
        assert.equal(validator.validate({...value, unexpected:true}, schema).valid, false);
    }
});

test("profile color presentation has neutral fallback and chooses a contrasting foreground", () => {
    assert.deepEqual(profileColorStyle(undefined), {});
    assert.deepEqual(profileColorStyle("var(--x-color-primary)"),
        {"--x-profile-background":"var(--x-color-primary)", "--x-profile-foreground":"light-dark(#fff, #000)"});
    assert.deepEqual(profileColorStyle("#abcdef;color:red"), {});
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

test("the Profiles Page serializes switching, handles cancellation and errors, and uses the button ID", async () => {
    const {controller, calls, state, profiles, dialog, click} = profilesPage();
    const confirmation = Promise.withResolvers();
    dialog.confirm = () => confirmation.promise;
    const switching = controller.switchProfile(click("work"));
    assert.equal(state.busy, true);
    await controller.switchProfile(click("other"));
    await controller.remove(click("other"));
    assert.deepEqual(calls, []);
    confirmation.resolve("yes");
    await switching;
    assert.deepEqual(calls, [["select", "work"]]);
    assert.equal(profiles.current.id, "default");
    assert.equal(state.busy, false);

    dialog.confirm = async () => "no";
    await controller.switchProfile(click("other"));
    assert.deepEqual(calls, [["select", "work"]]);
    assert.equal(state.busy, false);

    dialog.confirm = async () => "yes";
    profiles.select = async () => { throw new Error("Could not save the selected profile."); };
    profiles.list = async () => { throw new Error("Could not refresh the profiles."); };
    await controller.switchProfile(click("work"));
    assert.equal(state.error, "Could not save the selected profile.");
    assert.equal(state.busy, false);
});

test("the Profiles Page ignores confirmation and refresh completions after unload", async () => {
    for (const action of ["switchProfile", "remove"]) {
        const {controller, calls, state, profiles, dialog} = profilesPage();
        const confirmation = Promise.withResolvers(), inventory = Promise.withResolvers();
        dialog.confirm = () => confirmation.promise;
        profiles.list = () => inventory.promise;
        const actionResult = controller[action]({event:{currentTarget:{dataset:{id:"work"}}}});
        const refresh = controller.refresh();
        controller.unload();
        const snapshot = structuredClone(state);
        confirmation.resolve("yes");
        inventory.resolve([{id:"other"}]);
        await Promise.all([actionResult, refresh]);
        assert.deepEqual(state, snapshot);
        assert.deepEqual(calls, []);
    }
});

test("the Profiles Page serializes removal, handles errors, and refreshes the inventory", async () => {
    const {controller, calls, state, profiles, dialog, click} = profilesPage();
    await controller.load();
    dialog.confirm = async () => "no";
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
    await controller.switchProfile(click("other"));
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

test("the Profiles Page estimates in parallel and keeps results across metadata refreshes", async () => {
    const {controller, profiles, state, notify} = profilesPage();
    const pending = Promise.withResolvers();
    const calls = [];
    profiles.estimateStorage = async (id, {signal}) => {
        calls.push(id);
        assert.ok(signal instanceof AbortSignal);
        return id === "default" ? pending.promise : {bytes:null, complete:false};
    };
    await controller.load();
    assert.deepEqual(state.sizes, {"profile-work":"Unavailable"});
    assert.equal(state.estimating, true);
    assert.equal(state.busy, false);
    assert.deepEqual(calls, ["default", "work"]);
    await notify();
    assert.deepEqual(calls, ["default", "work"]);

    // A new profile can finish while the first estimate is still waiting.
    profiles.list = async () => [{id:"default"}, {id:"work"}, {id:"new"}];
    profiles.estimateStorage = async id => { calls.push(id); return {bytes:0, complete:true}; };
    await notify();
    assert.deepEqual(calls, ["default", "work", "new"]);
    assert.equal(state.sizes["profile-new"], "0 B");
    pending.resolve({bytes:2048, complete:false});
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(state.sizes, {"profile-default":"2.00 KiB (partial)", "profile-work":"Unavailable", "profile-new":"0 B"});
    assert.equal(state.estimating, false);
});

test("the Profiles Page aborts estimates on unload and before conflicting profile actions", async () => {
    for (const action of ["unload", "remove", "switchProfile"]) {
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
        assert.deepEqual(state.sizes, action === "unload" ? {}
            : action === "remove" ? {"profile-default":"0 B"} : {"profile-default":"0 B", "profile-work":"0 B"});
    }
});

test("profile storage identities separate services, slugs, mounts, and custom log options", () => {
    assert.equal(indexedDBName("preferences", ""), "xshell-preferences");
    assert.equal(indexedDBName("vault", "/", "default"), "xshell-vault");
    assert.equal(indexedDBName("logs", "/demo-app/shared/", "default"), "/demo-app/shared:xshell-logs");
    assert.equal(indexedDBName("profiles", "/demo-app/shared"), "/demo-app/shared:xshell-profiles");
    assert.equal(preferredProfileKey("/"), "xshell-profile");
    assert.equal(preferredProfileKey("/admin/"), "/admin:xshell-profile");
    assert.equal(preferredProfileKey("/apps/demo"), "/apps/demo:xshell-profile");
    assert.equal(preferredProfileKey("/demo-app/shared/"), "/demo-app/shared:xshell-profile");
    assert.equal(lastActiveProfileKey("/"), "xshell-profile-last-active");
    assert.equal(lastActiveProfileKey("/admin/"), "/admin:xshell-profile-last-active");
    assert.equal(lastActiveProfileKey("/apps/demo/"), "/apps/demo:xshell-profile-last-active");
    assert.equal(lastActiveProfileKey("https://example.test/a@b/?ignored#ignored"), "/a%40b:xshell-profile-last-active");
    assert.equal(lastActiveProfileKey("/a%40b/"), "/a%2540b:xshell-profile-last-active");
    assert.equal(profileLifecycleName("/app/", "work"), profileLifecycleName("/app", "work"));
    assert.notEqual(profileLifecycleName("/app", "work"), profileLifecycleName("/app", "worker"));
    assert.equal(customProfileLogName("/", "default", "old-log name"), "old-log name");
    assert.throws(() => customProfileLogName("/", "default", indexedDBName("vault", "/", "work")), /reserved/);
    assert.equal(customProfileLogName("/", "work", "custom logs"), ":logs:xshell-logs:custom logs@work");
    assert.equal(customProfileLogName("/admin/", "work", "customer-a"), ":logs:/admin:xshell-logs:customer-a@work");
    assert.equal(customProfileLogName("/a@b", "work", "team@home% 📝"), ":logs:/a%40b:xshell-logs:team%40home%25 📝@work");
    assert.equal(customProfileLogName("/", "work", "\uD800"), ":logs:xshell-logs:%D800@work");
    const names = new Set();
    const add = name => { assert.ok(!names.has(name), name); names.add(name); };
    for (const path of ["/", "/a-b", "/a/b", "/a//b", "/a/%2Fb", "/a%2Fb", "/xshell/vault", "/a@b", "/a%40b", "/a:xshell-logs", "/a%3Axshell-logs"]) {
        for (const id of ["default", "work", "work-dev", "dev"]) {
            for (const service of ["vault", "vault-work", "x-identity", "logs", "logs-custom", "vault-xshell-vault"]) add(indexedDBName(service, path, id));
            if (id === "default") continue;
            for (const name of ["logs", "vault@dev", "vault%40dev", "vault:dev", "vault%3Adev", "\uD800", "%D800", "/a:xshell-logs"]) {
                add(customProfileLogName(path, id, name));
            }
        }
    }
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
    Object.assign(editState, {profileId:"different", id:"forged", description:"Updated", icon:""});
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
