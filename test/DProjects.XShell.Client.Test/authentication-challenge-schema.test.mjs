import assert from "node:assert/strict";
import test from "node:test";
import LoginClient from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-accounts-login-native/utils/login-client.js";
import JsonValidator from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/json-validator.js";
import {passwordSchema, verificationSchema} from "./fixtures/login-challenge-schemas.mjs";

const form = (field = {}) => ({
    type: "object", properties: {answer: {type: "string", maxLength: 64, ...field}}, additionalProperties: false
});
const unsupported = {code:"unsupported-challenge", message:"The login form schema is unsupported."};

async function admit(schema) {
    // Send the schema through the same response path as a LoginEndpoint challenge.
    const client = new LoginClient({endpoint:"https://login.example.test/account", fetch:async () =>
        Response.json({status:"challenge", challenge:{type:"form", schema}})});
    return (await client.exchange("Local")).challenge.schema;
}

test("admits a detached copy of the exact server password schema and the verification schema", async () => {
    const validator = new JsonValidator();
    const input = structuredClone(passwordSchema);
    const password = await admit(input);
    const verification = await admit(verificationSchema);
    assert.deepEqual(password, passwordSchema);
    assert.deepEqual(verification, verificationSchema);
    input.properties.password.writeOnly = false;
    input.required.length = 0;
    assert.deepEqual(password, passwordSchema);
    assert.equal(validator.validate({username: "  sample  ", password: "  demo only  "}, password).valid, true);
    assert.equal(validator.validate({username: "sample"}, password).valid, false);
    assert.equal(validator.validate({username: "sample", password: "a".repeat(513)}, password).valid, false);
    assert.equal(validator.validate({code: "001234"}, verification).valid, true);
    assert.equal(validator.validate({code: 1234}, verification).valid, false);
    assert.deepEqual(await admit(form({autocomplete: "username"})), form({autocomplete: "username"}));
    assert.deepEqual(await admit(form({writeOnly: true, autocomplete: "current-password"})), form({writeOnly: true, autocomplete: "current-password"}));
});

test("rejects invalid form envelopes, schema references, unsupported constraints and confidential initial values", async () => {
    for (const schema of [true, null, []]) await assert.rejects(admit(schema), {code:"invalid-response"});
    for (const schema of [
        {type: "object", properties: {}}, {...form(), additionalProperties: true},
        {...form(), $ref: "https://example.invalid/schema"}, {...form(), $id: "/example"}, {...form(), $defs: {}},
        {...form(), $schema: "https://example.invalid/draft"}, {...form(), required: [3]}, {...form(), required: ["other"]},
        form({type: ["null", "string"]}), form({type: "object", properties: {nested: {type: "string"}}}),
        form({type: "array", items: {type: "string"}}), form({type: "boolean"}), form({type: "integer"}),
        form({type: "number", minimum: 0}), form({enum: ["Example"]}), form({format: "email"}), form({allOf: []}),
        form({pattern: "^[0-9]{6}$"}), form({maxLength: 513}), form({maxLength: undefined}), form({minLength: 65}),
        form({writeOnly: true, default: "sample"}), form({writeOnly: true, examples: ["sample"]}),
        form({autocomplete: "current-password"}), form({writeOnly: true, autocomplete: "username"})
    ]) await assert.rejects(admit(schema), unsupported);
});

test("rejects unsafe model names and template text without echoing the rejected data", async () => {
    for (const name of ["__proto__", "prototype", "constructor", "toString", "first.name", "A".repeat(49), "Example Field"]) {
        const schema = {...form(), properties: {[name]: {type: "string", maxLength: 8}}};
        await assert.rejects(admit(schema), unsupported);
    }
    for (const text of ["{{ example }}", "<em>Sample</em>", "Display &amp; text", "Invisible\u202e text", "Line\nbreak"]) {
        await assert.rejects(admit(form({title: text})), unsupported);
        await assert.rejects(admit(form({description: text})), unsupported);
    }
});

test("enforces field count, annotation lengths and total size", async () => {
    const fields = count => Object.fromEntries(Array.from({length: count}, (_, i) =>
        ["field" + i, {type: "string", maxLength: 8}]));
    const boundary = {...form(), properties: fields(8)};
    assert.deepEqual(await admit(boundary), boundary);
    await assert.rejects(admit({...form(), properties: fields(9)}), unsupported);
    await assert.rejects(admit(form({title: "a".repeat(81)})), unsupported);
    await assert.rejects(admit(form({description: "a".repeat(241)})), unsupported);
    const large = Object.fromEntries(Object.entries(fields(8)).map(([name, field]) =>
        [name, {...field, description: "a".repeat(240)}]));
    await assert.rejects(admit({...form(), properties: large}), unsupported);
});
