import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";

import {checkProfileId, validProfileId} from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/utils/profile-id.js";
import {
    customProfileLogName, indexedDBName, preferredProfileKey, profileLifecycleName
} from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/utils/urls.js";
import JsonValidator from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/json-validator.js";
import detail from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/pages/preferences/profiles-detail.js";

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

test("profile storage identities separate legacy names, services, slugs, mounts, and custom log options", () => {
    assert.equal(indexedDBName("preferences", ""), "xshell-preferences");
    assert.equal(indexedDBName("vault", "/", "default"), "xshell-vault");
    assert.equal(indexedDBName("logs", "/demo-app/shared/", "default"), "demo%2Dapp-shared-xshell-logs");
    assert.equal(indexedDBName("profiles", "/demo-app/shared"), "demo%2Dapp-shared-xshell-profiles");
    assert.equal(preferredProfileKey("/"), "xshell-profile");
    assert.equal(preferredProfileKey("/demo-app/shared/"), "demo%2Dapp-shared-xshell-profile");
    assert.equal(profileLifecycleName("/app/", "work"), profileLifecycleName("/app", "work"));
    assert.notEqual(profileLifecycleName("/app", "work"), profileLifecycleName("/app", "worker"));
    assert.equal(indexedDBName("vault", "/", "work"), ':profile:%2F:work:db:%22vault%22');
    assert.equal(customProfileLogName("/", "default", "old-log name"), "old-log name");
    assert.throws(() => customProfileLogName("/", "default", indexedDBName("vault", "/", "work")), /reserved/);
    const names = new Set();
    const add = name => { assert.ok(!names.has(name), name); names.add(name); };
    for (const path of ["/", "/a-b", "/a/b", "/a//b", "/a/%2Fb", "/a%2Fb", "/xshell/vault", "/a:profile:b"]) {
        for (const id of ["work", "work-dev", "dev"]) {
            for (const service of ["vault", "vault-work", "x-identity", "logs", "logs:custom", "db:%22vault%22", ":profile:vault"]) {
                add(indexedDBName(service, path, id));
                add(customProfileLogName(path, id, service));
            }
        }
    }
    for (const legacy of [indexedDBName("vault-work", "/"), indexedDBName("vault", "/profile:work")]) add(legacy);
});

test("profile editor submits the displayed ID on create and updates only the original profile metadata", async () => {
    const calls = [];
    const profiles = {
        async get(id) { return {id, label:"Work", description:""}; },
        async update(...args) { calls.push(["update", ...args]); },
        async create(...args) { calls.push(["create", ...args]); }
    };
    const page = {async close() { calls.push(["close"]); }};
    const editState = {...detail.state, profileId:"work"};
    const editing = detail.controller({state:editState, page, profiles});
    await editing.load();
    assert.equal(editState.editing, true);
    assert.equal(editState.id, "work");
    Object.assign(editState, {profileId:"different", id:"forged", description:"Updated"});
    await editing.save();
    const newState = {...detail.state, profileId:""};
    const creating = detail.controller({state:newState, page, profiles});
    await creating.load();
    Object.assign(newState, {id:"new-work", label:"Work"});
    await creating.save();
    creating.unload();
    await creating.save();
    assert.deepEqual(calls, [
        ["update", "work", {label:"Work", description:"Updated"}], ["close"],
        ["create", {id:"new-work", label:"Work", description:""}], ["close"]
    ]);
});
