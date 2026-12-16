// Password wrapping policy for the browser-local Vault.

import {ENCODER, randomBytes, sameBytes} from "./crypto.js";
import {accountsError as storageError} from "../protocol.js";

const PBKDF2 = "PBKDF2-SHA-256";
const PBKDF2_LIMITS = Object.freeze({minIterations:600_000, maxIterations:5_000_000, saltLength:16});
const CREATION_POLICY = Object.freeze({algorithm:PBKDF2, iterations:600_000});

function dataField(record, name) {
    // Persisted records carry enumerable data fields, not inherited or computed values.
    const field = Object.getOwnPropertyDescriptor(record, name);
    if (field?.enumerable && Object.hasOwn(field, "value")) return field.value;
}

export function createPasswordKdf() {
    // Apply creation policy with an independent salt.
    return {...CREATION_POLICY, salt:randomBytes(PBKDF2_LIMITS.saltLength)};
}

export function validatePasswordKdf(kdf) {
    // Reject malformed records and unsupported identifiers without echoing their contents.
    const invalid = () => storageError("vault-metadata-damaged", "Vault password KDF metadata is damaged.");
    if (!kdf || typeof kdf !== "object" || ![Object.prototype, null].includes(Object.getPrototypeOf(kdf))) throw invalid();
    const algorithm = dataField(kdf, "algorithm");
    if (typeof algorithm !== "string" || !algorithm) throw invalid();
    if (algorithm !== PBKDF2) throw storageError("vault-format-unsupported", "Unsupported Vault password KDF algorithm.");

    // Require the exact PBKDF2 shape and limit cost before calling Web Crypto.
    const iterations = dataField(kdf, "iterations");
    const salt = dataField(kdf, "salt");
    const {minIterations, maxIterations, saltLength} = PBKDF2_LIMITS;
    if (Reflect.ownKeys(kdf).length !== 3 || !Number.isSafeInteger(iterations) || iterations < minIterations || iterations > maxIterations ||
        !(salt instanceof Uint8Array) || !(salt.buffer instanceof ArrayBuffer) || salt.byteLength !== saltLength) throw invalid();
    return {algorithm, iterations, salt:new Uint8Array(salt)};
}

export async function derivePasswordKey(password, kdf) {
    // Snapshot the persisted parameters before any native work, not the current creation policy.
    const {algorithm, salt, iterations} = validatePasswordKdf(kdf);
    if (algorithm !== PBKDF2) throw new Error("Unsupported Vault password KDF algorithm.");
    const passwordBytes = ENCODER.encode(password);
    try {
        const material = await crypto.subtle.importKey("raw", passwordBytes, "PBKDF2", false, ["deriveKey"]);
        return await crypto.subtle.deriveKey({name:"PBKDF2", hash:"SHA-256", salt, iterations}, material,
            {name:"AES-GCM", length:256}, false, ["encrypt", "decrypt"]);
    } catch (error) {
        if (error?.name === "NotSupportedError") throw new Error("Native Web Crypto does not support Vault password key derivation.");
        throw new Error("Vault password key derivation failed.");
    } finally {
        passwordBytes.fill(0);
    }
}

export function samePasswordKdf(left, right) {
    // Compare every validated parameter so new fields cannot silently escape snapshot checks.
    const expected = validatePasswordKdf(left);
    const actual = validatePasswordKdf(right);
    const fields = Object.keys(expected);
    return fields.length === Object.keys(actual).length && fields.every(field => Object.hasOwn(actual, field) &&
        (expected[field] instanceof Uint8Array ? actual[field] instanceof Uint8Array && sameBytes(expected[field], actual[field])
            : expected[field] === actual[field]));
}

export function createReplacementPasswordKdf(current) {
    // Keep an existing stronger PBKDF2 configuration while changing the salt.
    const {algorithm, iterations} = validatePasswordKdf(current);
    if (algorithm !== CREATION_POLICY.algorithm) throw new Error("Unsupported Vault password KDF replacement.");
    return {...createPasswordKdf(), iterations:Math.max(iterations, CREATION_POLICY.iterations)};
}
