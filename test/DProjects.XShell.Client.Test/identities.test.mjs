import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";

import Services from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services.js";
import Contracts from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/contracts.js";
import Identities from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/identities/identities.js";
import JsonValidator from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/json-validator.js";
import contract from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/contracts/identities.json" with {type:"json"};
import vaultContract from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/contracts/vault.json" with {type:"json"};
import contractSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/contract.schema.json" with {type:"json"};
import serviceSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/service.schema.json" with {type:"json"};
import {profileDatabaseNames} from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/profiles/storage.js";
import {parseConnectionReference} from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/utils/connection-reference.js";

const id = "918983c6-40ea-4cfd-a6a2-78f915d6191c";

test("the authored singleton is discovered and injected through production Contracts and Services", async () => {
    const root = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/", import.meta.url);
    const source = await readFile(new URL("manifest.jsonc", root), "utf8");
    const registration = JSON.parse(source.replace(/^\s*\/\/[^\r\n]*/gm, "")).xshell.services.identities;
    assert.deepEqual(registration, {contract:"identities", implementation:"/services/identities/identities.js", lifetime:"singleton"});
    const path = "/_assets/xshell";
    const files = [{path:path + "/contracts/identities.json", size:1}, {path:registration.implementation, size:1}];
    const config = {app:{basePath:"/", baseUrl:"https://example.test/"}, modules:{}, xshell:{files, services:{identities:registration,
        vault:{contract:"vault", implementation:"/vault.js", lifetime:"singleton"}}}};

    // Resolve through a consumer scope with Vault registered but unavailable for construction.
    let vaults = 0;
    class Vault {
        static optionsSchema = {type:"object"};
        constructor() { vaults++; throw new Error("Vault must be lazy."); }
    }
    const loader = {async load(key) {
        const values = {"schema:service":{...serviceSchema, $defs:{...serviceSchema.$defs, [contractSchema.$id]:contractSchema}},
            "contract:identities":structuredClone(contract), "contract:vault":structuredClone(vaultContract),
            "esm:/services/identities/identities.js":Identities, "esm:/vault.js":Vault};
        return values[key];
    }};
    files.push({path:path + "/contracts/vault.json", size:1});
    const contracts = new Contracts({config, loader}, {xshellAssetsPath:path, xshellFiles:files});
    await contracts.init();
    const services = new Services({config, loader, contracts, resolver:{resolve:() => ({definition:{moduleId:"xshell"}})}});
    services.register("config", config);
    services.register("bus", {emit() {}});
    let instance;
    try {
        await services.init();
        instance = services.resolve("identities");
        const controller = ({identities}) => ({identities});
        assert.equal(controller({identities:services.beginScope().resolve("identities", {type:"page", id:"fixture"})}).identities, instance);
        assert.deepEqual(Object.getOwnPropertyNames(Object.getPrototypeOf(instance)).filter(name => !["constructor", "dispose"].includes(name)).sort(),
            [...Object.keys(contract.methods), ...Object.keys(contract.properties)].sort());
        assert.equal(Object.hasOwn(contract.methods, "dispose"), false);
        assert.equal(vaults, 0);
    } finally { await services.dispose(); }
    // Root disposal invalidates the service without calling any of its business operations.
    await assert.rejects(instance.list(), {code:"identity-context-invalid"});
    instance.dispose();
    await assert.rejects(instance.list(), {code:"identity-context-invalid"});
});

test("scoped contract options prohibit owner overrides and orphan removal requires an exact observation", () => {
    const validator = new JsonValidator();
    const types = contract.types;
    for (const [type, example] of [
        ["secretWrite", {label:"Token"}], ["resourceAccess", {}], ["keyCreation", {algorithm:"ML-DSA-65"}],
        ["certificateImport", {type:"public", format:"der", fileName:"fixture.der"}],
        ["connectionCreate", {realm:"https://example.test/", authType:"httpBearer", authInfo:{token:"fixture"}}],
        ["connectionPreconditions", {expectedId:id, expectedRevision:1}], ["connectionFetchOptions", {method:"GET"}],
        ["connectionTestOptions", {name:"connection"}], ["connectionTestAccess", {}]
    ]) {
        const schema = types[type].schema;
        assert.ok(validator.validate(example, schema).valid, type);
        for (const [key, value] of Object.entries({identityId:id, identity:id, all:true, ownerScope:id})) {
            assert.equal(validator.validate({...example, [key]:value}, schema).valid, false, type + ": " + key);
        }
    }
    const options = {collection:"keys", id, identityId:id, expectedRevision:1};
    const schema = vaultContract.types.orphanRemoval.schema;
    assert.ok(validator.validate(options, schema).valid);
    for (const [key, value] of Object.entries({collection:"passkeys", id:"name", identityId:null, expectedRevision:0})) {
        assert.equal(validator.validate({...options, [key]:value}, schema).valid, false, key);
    }
});

test("published Fetch option schemas use the shared Connection reference syntax", () => {
    const validator = new JsonValidator();
    const schemas = [contract, vaultContract].map(({types}) => types.connectionFetchOptions.schema);
    for (const [value, parsed] of [
        ["work", {identity:"work"}], ["work:company-files", {identity:"work", connection:"company-files"}],
        [id + ":" + id, {identity:id, connection:id}]
    ]) {
        assert.deepEqual(parseConnectionReference(value), parsed);
        for (const schema of schemas) assert.ok(validator.validate({connection:value}, schema).valid);
    }
    for (const value of ["", "work:", ":files", "work:files:archive", "Work:files", " work", "work:files\n", "work:api--2", null, 2, {}]) {
        assert.throws(() => parseConnectionReference(value), TypeError);
        for (const schema of schemas) assert.equal(validator.validate({connection:value}, schema).valid, false, JSON.stringify(value));
    }
    for (const schema of schemas) {
        assert.ok(validator.validate({}, schema).valid);
        for (const removed of [{identity:"work"}, {identityId:id}, {connectionId:id}]) {
            assert.equal(validator.validate({connection:"work:files", ...removed}, schema).valid, false);
        }
    }
});

test("invalid metadata and preconditions reject before any persistence admission", async () => {
    const validator = new JsonValidator();
    const {createOptions, updateOptions, revisionPreconditions, removalOptions, identityId, identityName, identityInfo} = contract.types;
    const identities = new Identities({config:{app:{}}, bus:{emit() { assert.fail("Unexpected Identity event."); }}});
    try {
        for (const options of [{}, {label:"X"}, ...[{label:null}, {label:1}, {label:"X", issuer:""}, {label:"X", subject:1},
            ...["id", "realm", "createdAt", "modifiedAt", "lastUsedAt", "revision", "credentials", "unknown"].map(key => ({label:"X", [key]:1})),
            ...[null, {}, [{type:" ", value:""}], [{type:"t"}], [{type:"t", value:{}}], [{type:"t", value:"", extra:1}]]
                .map(claims => ({label:"X", claims}))].map(options => ({name:"work", ...options}))]) {
            assert.equal(validator.validate(options, createOptions.schema).valid, false);
            await assert.rejects(identities.create(options), TypeError);
        }
        for (const name of ["", "Work", " work", "work\n", "-work", "work-", "company--admin", "company_admin", "café", null, 2]) {
            const options = {name, label:"Work"};
            assert.equal(validator.validate(options, createOptions.schema).valid, false);
            assert.equal(validator.validate(name, identityName.schema).valid, false);
            await assert.rejects(identities.create(options), TypeError);
            await assert.rejects(identities.getByName(name), TypeError);
        }
        for (const name of ["work", "personal", "company-admin", "account-2"]) {
            assert.ok(validator.validate({name}, createOptions.schema).valid);
            assert.ok(validator.validate({name, label:""}, createOptions.schema).valid);
            assert.ok(validator.validate({name, label:"Work"}, createOptions.schema).valid);
            assert.ok(validator.validate(name, identityName.schema).valid);
        }
        const time = "2026-01-01T00:00:00.000Z";
        const record = {id, label:"", description:"", issuer:null, subject:null, claims:[], createdAt:time, modifiedAt:time,
            lastUsedAt:null, revision:1};
        for (const schema of [identityInfo.schema, contract.methods.list.returns.schema.items]) {
            assert.equal(validator.validate(record, schema).valid, false);
            assert.ok(validator.validate({...record, name:"work"}, schema).valid);
        }
        await assert.rejects(identities.create({name:"work", label:"X", claims:new Array(1)}), TypeError);
        const getter = () => assert.fail("Validation executed an accessor.");
        const hidden = Object.defineProperty({name:"work", label:"X"}, "description", {value:"hidden"});
        const accessor = Object.defineProperty({label:"X"}, "name", {enumerable:true, get:getter});
        const claimAccessor = Object.defineProperty({type:"team"}, "value", {enumerable:true, get:getter});
        const arrayAccessor = Object.defineProperty([], 0, {enumerable:true, get:getter});
        for (const options of [hidden, accessor, {name:"work", label:"X", [Symbol()]:true},
            {name:"work", label:"X", claims:[claimAccessor]}, {name:"work", label:"X", claims:arrayAccessor}]) {
            await assert.rejects(identities.create(options), TypeError);
        }
        assert.ok(validator.validate({label:""}, updateOptions.schema).valid);
        for (const options of [{id}, {name:"work"}, {label:null}, {label:1}, {description:null}, {claims:[{type:null,value:""}]}]) {
            assert.equal(validator.validate(options, updateOptions.schema).valid, false);
            await assert.rejects(identities.update(id, options), TypeError);
        }
        for (const options of [null, {expectedRevision:0}, {expectedRevision:1.5}, {expectedRevision:Number.MAX_SAFE_INTEGER + 1},
            {expectedRevision:1, extra:1}, {expectedId:id}]) {
            assert.equal(validator.validate(options, revisionPreconditions.schema).valid, false);
            await assert.rejects(identities.update(id, {}, options), TypeError);
            assert.equal(validator.validate(options, removalOptions.schema).valid, false);
            await assert.rejects(identities.remove(id, options), TypeError);
        }
        assert.ok(validator.validate({cascade:true, expectedRevision:1}, removalOptions.schema).valid);
        assert.ok(validator.validate({cascade:false}, removalOptions.schema).valid);
        await assert.rejects(identities.update(id, {}, {}), TypeError);
        for (const cascade of [1, "true", null, undefined, {}, []]) await assert.rejects(identities.remove(id, {cascade}), TypeError);
        await assert.rejects(identities.update(id, {}, {cascade:true}), TypeError);
        for (const descriptor of [{value:1}, {enumerable:true, get:getter}]) {
            const options = Object.defineProperty({}, "expectedRevision", descriptor);
            await assert.rejects(identities.update(id, {}, options), TypeError);
            await assert.rejects(identities.remove(id, options), TypeError);
        }
        for (const value of ["", "invalid", null, id + "\n"]) {
            assert.equal(validator.validate(value, identityId.schema).valid, false);
            for (const method of ["get", "getInfo", "has", "update", "remove"]) {
                await assert.rejects(identities[method](value, {}), /UUID/);
            }
        }
        assert.ok(validator.validate(id, identityId.schema).valid);
    } finally { identities.dispose(); }
});

test("the standard Profile inventory identifies the Identity database at the exact mount", () => {
    assert.ok(profileDatabaseNames("/", {id:"default"}).includes("xshell-identities"));
    assert.ok(profileDatabaseNames("/", {id:"work"}).includes("xshell-identities@work"));
    assert.ok(profileDatabaseNames("/apps/demo/", {id:"default"}).includes("/apps/demo:xshell-identities"));
    assert.ok(profileDatabaseNames("/apps/demo/", {id:"work"}).includes("/apps/demo:xshell-identities@work"));
    assert.ok(profileDatabaseNames("/apps/a:b@c/", {id:"work"}).includes("/apps/a%3Ab%40c:xshell-identities@work"));
});

test("Identity admission fails closed without coordination and never resolves Vault", async () => {
    const native = Object.getOwnPropertyDescriptor(navigator, "locks");
    Object.defineProperty(navigator, "locks", {configurable:true, value:undefined});
    const identities = new Identities({config:{app:{}}, services:{has:() => false, resolve() { assert.fail("Unexpected Service resolution."); }}});
    try {
        await assert.rejects(identities.ready(), /requires Web Locks/);
        await assert.rejects(identities.get(id), /requires Web Locks/);
        assert.equal(Object.getOwnPropertyDescriptor(Identities.prototype, "generationSignal").set, undefined);
        assert.equal(identities.replace, undefined);
    } finally {
        identities.dispose();
        if (native) Object.defineProperty(navigator, "locks", native);
        else delete navigator.locks;
    }
    await assert.rejects(identities.ready(), {code:"identity-context-invalid"});
});
