import assert from "node:assert/strict";
import { test } from "node:test";
import JsonValidator from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/json-validator.js";
import Temp from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/temp.js";

const implementation = "/providers/temp-http.js";
const assets = "/_assets/xshell/generation";
const reference = "temp:/guid/literal%2520name.txt?size=3&type=text/plain&name=a+b&name=%20#fragment";
const qualified = provider => reference.replace("#", "&provider=" + provider + "#");
const settings = {default: "large", providers: {
    default: {implementation, options: {name: "default"}},
    large: {implementation, options: {name: "large"}}
}};

function dependencies(load) {
    return {jsonValidator: new JsonValidator(), config: {xshell: {assets: {path: assets}}}, loader: {load}, extra: "injected"};
}

function providerFixture(constructed, uploads) {
    return class Provider {
        static optionsSchema = {
            type: "object", properties: {name: {type: "string"}}, required: ["name"], additionalProperties: false
        };
        constructor(dependencies, {name}) {
            assert.equal(dependencies.extra, "injected");
            this.name = name;
            constructed.push(this);
        }
        async upload(file, progress) {
            uploads.push([this.name, file.name]);
            progress?.({name: file.name, loaded: file.size, total: file.size, percent: 100});
            if (file.name === "invalid") throw new Error("upload failed");
            if (file.name === "rejected") return "error: rejected";
            return reference;
        }
        async getAbsoluteUrl(unqualified) {
            return this.name + ":" + unqualified;
        }
    };
}

test("Temp lazily shares resolution per registration and routes qualified references and legacy references", async () => {
    const loads = [], constructed = [], uploads = [], progress = [];
    const Provider = providerFixture(constructed, uploads);
    let release;
    const loading = new Promise(resolve => { release = resolve; });
    const temp = new Temp(dependencies(async resource => {
        loads.push(resource);
        await loading;
        return Provider;
    }), settings);

    assert.deepEqual(loads, []);
    const legacy = temp.getAbsoluteUrl(reference);
    const sameProvider = temp.getAbsoluteUrl(qualified("default"));
    await Promise.resolve();
    assert.deepEqual(loads, ["esm:" + assets + implementation]);
    release();
    assert.deepEqual(await Promise.all([legacy, sameProvider]), ["default:" + reference, "default:" + reference]);
    assert.deepEqual(constructed.map(provider => provider.name), ["default"]);

    const files = new Set([new File(["x"], "first"), new File([], "invalid"), new File([], "rejected"), new File(["xy"], "last")]);
    assert.deepEqual(await temp.upload(files, event => progress.push(event)),
        [qualified("large"), "error: upload failed", "error: rejected", qualified("large")]);
    assert.deepEqual(progress.map(event => event.loaded), [1, 0, 0, 2]);
    assert.deepEqual(await temp.upload(new File([], "explicit"), undefined, {provider: "default"}), [qualified("default")]);
    assert.deepEqual(uploads.map(([name]) => name), ["large", "large", "large", "large", "default"]);
    assert.deepEqual(constructed.map(provider => provider.name), ["default", "large"]);
    assert.deepEqual(loads, ["esm:" + assets + implementation, "esm:" + assets + implementation]);
    assert.equal(await temp.getAbsoluteUrl(qualified("large").replace("provider=", "%70rovider=")), "large:" + reference);
    assert.equal(await temp.getAbsoluteUrl("temp:/x?provider=default"), "default:temp:/x");
    assert.equal(await temp.getAbsoluteUrl("temp:/x?raw%=a+b&provider=default"), "default:temp:/x?raw%=a+b");
    assert.deepEqual(Object.getOwnPropertyNames(Temp.prototype).sort(), ["constructor", "getAbsoluteUrl", "upload"]);
});

test("Temp evicts failed loading and construction and accepts ESM resolver references", async () => {
    const Provider = providerFixture([], []);
    let calls = 0;
    const temp = new Temp(dependencies(async resource => {
        assert.equal(resource, "esm:custom-temp-provider");
        if (++calls === 1) throw new Error("load temporarily failed");
        if (calls === 2) return class extends Provider { constructor() { throw new Error("construction failed"); } };
        return Provider;
    }), {default: "default", providers: {default: {implementation: "esm:custom-temp-provider", options: {name: "custom"}}}});

    const failures = await temp.upload([new File([], "one"), new File([], "two")]);
    assert.deepEqual(failures, ["error: load temporarily failed", "error: load temporarily failed"]);
    assert.equal(calls, 1);
    await assert.rejects(temp.getAbsoluteUrl(reference), /construction failed/);
    assert.equal(await temp.getAbsoluteUrl(reference), "custom:" + reference);
    assert.equal(calls, 3);
});

test("Temp validates registration and provider options, and rejects invalid selections and qualifications", async () => {
    let loads = 0;
    const dependency = dependencies(async () => { loads++; return providerFixture([], []); });
    for (const name of ["bad.name", "__proto__", "prototype", "constructor", "", "space name", "name\n"]) {
        assert.throws(() => new Temp(dependency, {default: "default", providers: {
            default: {implementation}, [name]: {implementation}
        }}), /Invalid Temp provider configuration/);
    }
    for (const registration of [{}, {implementation: "esm:"}, {implementation: " bad "}, {implementation, options: []}])
        assert.throws(() => new Temp(dependency, {default: "default", providers: {default: registration}}), /Invalid Temp provider configuration/);
    assert.throws(() => new Temp(dependency, {...settings, default: "missing"}), /default Temp provider is not registered/);
    const temp = new Temp(dependency, settings);
    for (const url of ["https://example.test", "temp://authority/x", "temp:/x?provider", "temp:/x?provider=",
        "temp:/x?provider=constructor", "temp:/x?provider=%ZZ", "temp:/x?provider=large&provider=large", "temp:/x?provider=large&%70rovider=default"])
        await assert.rejects(temp.getAbsoluteUrl(url), /Invalid or ambiguous|Invalid Temp provider|Invalid temporary reference/);
    await assert.rejects(temp.getAbsoluteUrl("temp:/x?provider=missing"), /Unknown Temp provider/);
    assert.deepEqual(await temp.upload(new File([], "x"), undefined, {provider: "missing"}), ["error: Unknown Temp provider 'missing'."]);
    assert.equal(loads, 0);

    const invalid = new Temp(dependency, {default: "default", providers: {default: {implementation, options: {name: 42}}}});
    await assert.rejects(invalid.getAbsoluteUrl(reference), /Invalid options for Temp provider/);
    assert.equal(loads, 1);
});

test("Temp starts without provider registrations and never falls back from an unqualified reference", async () => {
    const disabled = new Temp(dependencies(() => assert.fail("Loaded a provider")), {default: "default", providers: {}});
    assert.deepEqual(await disabled.upload([new File([], "one"), new File([], "two")]), [
        "error: Temporary storage has no configured provider.", "error: Temporary storage has no configured provider."
    ]);
    await assert.rejects(disabled.getAbsoluteUrl(reference), /no configured provider/);
    const largeOnly = new Temp(dependencies(() => assert.fail("Fell back to the upload default")), {
        default: "large", providers: {large: {implementation}}
    });
    await assert.rejects(largeOnly.getAbsoluteUrl(reference), /Unknown Temp provider 'default'/);
});
