import assert from "node:assert/strict";
import {pbkdf2Sync} from "node:crypto";
import test from "node:test";

import {createPasswordKdf, validatePasswordKdf, derivePasswordKey, samePasswordKdf, createReplacementPasswordKdf}
    from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-accounts/services/accounts/vault/password-kdf.js";

const algorithm = "PBKDF2-SHA-256";
const defaultIterations = 600_000;
const strongerIterations = 1_200_000;
const maxIterations = 5_000_000;
const salt = Uint8Array.from({length:16}, (_, i) => i);
const kdf = {algorithm, iterations:defaultIterations, salt};

test("the password creation policy is independent of valid stored PBKDF2 configurations", () => {
    // Validate the bounds without executing their PBKDF2 workload.
    for (const iterations of [defaultIterations, defaultIterations + 1, strongerIterations, maxIterations]) {
        const stored = {...kdf, iterations};
        const validated = validatePasswordKdf(stored);
        assert.deepEqual(validated, stored);
        assert.notEqual(validated.salt, stored.salt);
        assert.ok(samePasswordKdf(stored, structuredClone(stored)));
    }

    // Independent salts and replacement strength do not affect future initialization.
    const first = createPasswordKdf(), second = createPasswordKdf();
    assert.equal(first.algorithm, algorithm);
    assert.equal(first.iterations, defaultIterations);
    assert.equal(first.salt.length, 16);
    assert.notDeepEqual(first.salt, second.salt);
    first.iterations = maxIterations;
    first.salt.fill(0);
    assert.equal(second.iterations, defaultIterations);
    const replacement = createReplacementPasswordKdf({...kdf, iterations:strongerIterations});
    assert.equal(replacement.iterations, strongerIterations);
    assert.notDeepEqual(replacement.salt, salt);
    assert.ok(!samePasswordKdf(kdf, {...kdf, iterations:strongerIterations}));
    assert.ok(!samePasswordKdf(kdf, {...kdf, salt:new Uint8Array(16)}));
});

test("invalid persisted KDFs reject before native key import or derivation", async t => {
    // Instrument both Web Crypto entry points to ensure validation happens first.
    const importKey = t.mock.method(crypto.subtle, "importKey", () => assert.fail("Imported a password for an invalid KDF"));
    const deriveKey = t.mock.method(crypto.subtle, "deriveKey", () => assert.fail("Derived a password key for an invalid KDF"));
    const hidden = Object.defineProperty({...kdf}, "unexpected", {value:true});
    const getter = Object.defineProperty({...kdf}, "iterations", {get:() => assert.fail("Read a KDF accessor")});
    const detached = new Uint8Array(16);
    structuredClone(detached.buffer, {transfer:[detached.buffer]});
    const malformed = [null, [], {iterations:defaultIterations, salt}, {algorithm, salt}, {algorithm, iterations:defaultIterations},
        {...kdf, algorithm:5}, {...kdf, version:1}, {...kdf, hash:"SHA-256"}, {...kdf, [Symbol()]:true}, hidden, getter,
        ...[-1, 0, defaultIterations - 1, maxIterations + 1, 600_000.1, "600000", NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]
            .map(iterations => ({...kdf, iterations})),
        ...[null, "0123456789abcdef", [...salt], salt.buffer, new DataView(salt.buffer), new Uint16Array(8), new Uint8Array(15),
            new Uint8Array(17), detached, new Uint8Array(new SharedArrayBuffer(16))].map(salt => ({...kdf, salt}))];
    for (const config of malformed) {
        await assert.rejects(derivePasswordKey("synthetic password", config), {message:"Vault password KDF metadata is damaged."});
    }
    for (const config of [{...kdf, algorithm:"pbkdf2-sha-256"}, {...kdf, algorithm:"PBKDF2-SHA-512"},
        {algorithm:"Argon2id", salt, memory:65_536, iterations:3, parallelism:1}]) {
        await assert.rejects(derivePasswordKey("synthetic password", config), {message:"Unsupported Vault password KDF algorithm."});
    }
    assert.equal(importKey.mock.callCount(), 0);
    assert.equal(deriveKey.mock.callCount(), 0);
});

test("password derivation matches independent PBKDF2 and clears UTF-8 bytes", async t => {
    // Encrypt identical data with the derived key and an independently calculated reference key.
    const originalImport = crypto.subtle.importKey.bind(crypto.subtle), captured = [];
    t.mock.method(crypto.subtle, "importKey", (format, bytes, algorithm, ...rest) => {
        if (algorithm === "PBKDF2") captured.push({bytes, before:bytes.slice()});
        return originalImport(format, bytes, algorithm, ...rest);
    });
    const password = "  e\u0301 🔑\uD800\u0000  ";
    const parameters = {name:"AES-GCM", iv:new Uint8Array(12)};
    const seal = key => crypto.subtle.encrypt(parameters, key, Uint8Array.of(42));
    const ciphertexts = [];
    for (const iterations of [defaultIterations, strongerIterations]) {
        const key = await derivePasswordKey(password, {...kdf, iterations});
        assert.deepEqual(key.algorithm, {name:"AES-GCM", length:256});
        assert.equal(key.extractable, false);
        assert.deepEqual(key.usages, ["encrypt", "decrypt"]);
        const raw = pbkdf2Sync(Buffer.from(password, "utf8"), salt, iterations, 32, "sha256");
        const reference = await originalImport("raw", raw, parameters.name, false, ["encrypt"]);
        ciphertexts.push(await seal(key));
        assert.deepEqual(ciphertexts.at(-1), await seal(reference));
    }
    assert.notDeepEqual(...ciphertexts);
    assert.equal(captured.length, 2);
    for (const {bytes, before} of captured) {
        assert.deepEqual(before, Uint8Array.from(Buffer.from(password, "utf8")));
        assert.ok(bytes.every(value => value === 0));
    }
});

for (const stage of ["importKey", "deriveKey"]) {
    test(`password derivation clears bytes and sanitizes a native ${stage} failure`, async t => {
        // A failed native operation must not expose the original diagnostic.
        const originalImport = crypto.subtle.importKey.bind(crypto.subtle);
        let captured;
        const fail = () => { throw new DOMException("native diagnostic", "NotSupportedError"); };
        t.mock.method(crypto.subtle, "importKey", (...args) => {
            captured = args[1];
            assert.ok(captured.some(value => value !== 0));
            return stage === "importKey" ? fail() : originalImport(...args);
        });
        if (stage === "deriveKey") t.mock.method(crypto.subtle, "deriveKey", fail);
        await assert.rejects(derivePasswordKey("synthetic password", kdf),
            {message:"Native Web Crypto does not support Vault password key derivation."});
        assert.ok(captured.every(value => value === 0));
    });
}
