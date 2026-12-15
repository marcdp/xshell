import assert from "node:assert/strict";
import test from "node:test";
import {admitAuthenticationChallengeSchema as admit} from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-login/utils/authentication-challenge-schema.js";
import JsonValidator from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/json-validator.js";
import {passwordSchema, verificationSchema} from "./fixtures/login-challenge-schemas.mjs";

const form = (field = {}) => ({
    type: "object", properties: {answer: {type: "string", maxLength: 64, ...field}}, additionalProperties: false
});

test("admits a detached copy of the exact server password schema and the verification schema", () => {
    const validator = new JsonValidator();
    const input = structuredClone(passwordSchema);
    const password = admit(input);
    const verification = admit(verificationSchema);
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
    assert.deepEqual(admit(form({autocomplete: "username"})), form({autocomplete: "username"}));
    assert.deepEqual(admit(form({writeOnly: true, autocomplete: "current-password"})), form({writeOnly: true, autocomplete: "current-password"}));
});

test("rejects schema references, unsupported constraints and confidential initial values", () => {
    for (const schema of [
        true, null, [], {type: "object", properties: {}}, {...form(), additionalProperties: true},
        {...form(), $ref: "https://example.invalid/schema"}, {...form(), $id: "/example"}, {...form(), $defs: {}},
        {...form(), $schema: "https://example.invalid/draft"}, {...form(), required: [3]}, {...form(), required: ["other"]},
        form({type: ["null", "string"]}), form({type: "object", properties: {nested: {type: "string"}}}),
        form({type: "array", items: {type: "string"}}), form({type: "boolean"}), form({type: "integer"}),
        form({type: "number", minimum: 0}), form({enum: ["Example"]}), form({format: "email"}), form({allOf: []}),
        form({pattern: "^[0-9]{6}$"}), form({maxLength: 513}), form({maxLength: undefined}), form({minLength: 65}),
        form({writeOnly: true, default: "sample"}), form({writeOnly: true, examples: ["sample"]}),
        form({autocomplete: "current-password"}), form({writeOnly: true, autocomplete: "username"})
    ]) assert.throws(() => admit(schema), /authentication form/i);
});

test("rejects unsafe model names and template text without echoing the rejected data", () => {
    for (const name of ["__proto__", "prototype", "constructor", "toString", "first.name", "A".repeat(49), "Example Field"]) {
        const schema = {...form(), properties: {[name]: {type: "string", maxLength: 8}}};
        assert.throws(() => admit(schema), {message: "Unsupported authentication form field."});
    }
    for (const text of ["{{ example }}", "<em>Sample</em>", "Display &amp; text", "Invisible\u202e text", "Line\nbreak"]) {
        assert.throws(() => admit(form({title: text})), {message: "Unsupported authentication form field."});
        assert.throws(() => admit(form({description: text})), {message: "Unsupported authentication form field."});
    }
});

test("enforces field count, annotation lengths and total size", () => {
    const fields = count => Object.fromEntries(Array.from({length: count}, (_, i) =>
        ["field" + i, {type: "string", maxLength: 8}]));
    assert.doesNotThrow(() => admit({...form(), properties: fields(8)}));
    assert.throws(() => admit({...form(), properties: fields(9)}), /field count/);
    assert.throws(() => admit(form({title: "a".repeat(81)})), /form field/);
    assert.throws(() => admit(form({description: "a".repeat(241)})), /form field/);
    const large = Object.fromEntries(Object.entries(fields(8)).map(([name, field]) =>
        [name, {...field, description: "a".repeat(240)}]));
    assert.throws(() => admit({...form(), properties: large}), /too large/);
});
