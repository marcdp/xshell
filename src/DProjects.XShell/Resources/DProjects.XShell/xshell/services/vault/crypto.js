// Cryptography and binary conversions for the browser-local Vault.

import {ML_DSA_KEYS, runMlDsaOperation} from "../../utils/ml-dsa.js";

const ENCODER = new TextEncoder();
const DECODER = new TextDecoder("utf-8", { fatal: true });
const RSA_KEY_ALGORITHMS = ["RSA-PSS", "RSASSA-PKCS1-v1_5"];
const KEY_USAGES = ["sign", "verify"];
const ARRAY_BUFFER_BYTE_LENGTH = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, "byteLength").get;

function keyParameters(source, creating = false) {
    // Apply defaults only to omitted fields on creation. Persisted parameters must be explicit.
    const parameter = (name, fallback) => Object.hasOwn(source, name) ? source[name] : creating ? fallback : undefined;
    const algorithm = parameter("algorithm", "ECDSA");
    if (algorithm !== "ECDSA" && algorithm !== "Ed25519" && !RSA_KEY_ALGORITHMS.includes(algorithm) && !ML_DSA_KEYS.includes(algorithm)) {
        throw new TypeError("Key algorithm must be ECDSA, Ed25519, RSA-PSS, RSASSA-PKCS1-v1_5, ML-DSA-44, ML-DSA-65, or ML-DSA-87.");
    }

    // Reject fields that do not belong to this algorithm before constructing its effective parameters.
    const rsa = RSA_KEY_ALGORITHMS.includes(algorithm);
    for (const field of rsa ? ["namedCurve"] : algorithm === "ECDSA" ? ["modulusLength", "hash"] : ["namedCurve", "modulusLength", "hash"]) {
        if (Object.hasOwn(source, field)) throw new TypeError(`Key parameter '${field}' does not apply to ${algorithm}.`);
    }
    if (algorithm === "ECDSA") {
        const namedCurve = parameter("namedCurve", "P-256");
        if (!["P-256", "P-384", "P-521"].includes(namedCurve)) throw new TypeError("Key named curve must be P-256, P-384, or P-521.");
        return { algorithm, namedCurve };
    }
    if (rsa) {
        const modulusLength = parameter("modulusLength", 3072);
        const hash = parameter("hash", "SHA-256");
        if (![2048, 3072, 4096].includes(modulusLength)) throw new TypeError("RSA key size must be 2048, 3072, or 4096 bits.");
        if (!["SHA-256", "SHA-384", "SHA-512"].includes(hash)) throw new TypeError("RSA key hash must be SHA-256, SHA-384, or SHA-512.");
        return { algorithm, modulusLength, hash };
    }
    return { algorithm };
}

function runKeyOperation(algorithm, execute) {
    // Keep classical operations on their existing native error path.
    return ML_DSA_KEYS.includes(algorithm) ? runMlDsaOperation(algorithm, execute) : execute();
}

function exportSigningKey(format, key) {
    return runKeyOperation(key.algorithm.name, () => crypto.subtle.exportKey(format, key));
}

async function generateSigningKey({algorithm, ...parameters}) {
    // Use the effective parameters and keep the fixed RSA exponent internal.
    const generation = { name:algorithm, ...parameters };
    if (RSA_KEY_ALGORITHMS.includes(algorithm)) generation.publicExponent = new Uint8Array([1, 0, 1]);
    try { return await crypto.subtle.generateKey(generation, true, KEY_USAGES); }
    catch (error) {
        const message = error?.name === "NotSupportedError" ? `This browser does not support generating ${algorithm} keys.`
            : `Unable to generate a ${algorithm} key.`;
        throw new Error(message, { cause:error });
    }
}

function keySigningAlgorithms({algorithm, namedCurve, hash}) {
    // Derive import and operation parameters from the authenticated Key.
    const keyAlgorithm = {name:algorithm};
    const operation = {name:algorithm};
    if (algorithm === "ECDSA") {
        keyAlgorithm.namedCurve = namedCurve;
        operation.hash = {"P-256":"SHA-256", "P-384":"SHA-384", "P-521":"SHA-512"}[namedCurve];
    }
    if (hash) keyAlgorithm.hash = hash;
    if (algorithm === "RSA-PSS") operation.saltLength = {"SHA-256":32, "SHA-384":48, "SHA-512":64}[hash];
    return {keyAlgorithm, operation};
}

function bytes(value, length) {
    // Normalize binary input and enforce an optional length.
    let result;
    if (value instanceof ArrayBuffer) result = new Uint8Array(value);
    else if (ArrayBuffer.isView(value)) result = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    else return null;
    return length === undefined || result.length === length ? result : null;
}

function copySigningBytes(value, argument) {
    // Require ArrayBuffer backing and snapshot only the supplied view's bytes.
    const view = ArrayBuffer.isView(value);
    const buffer = view ? value.buffer : value;
    try {
        const length = ARRAY_BUFFER_BYTE_LENGTH.call(buffer);
        return new Uint8Array(buffer, view ? value.byteOffset : 0, view ? value.byteLength : length).slice();
    } catch (error) {
        throw new TypeError(`Key ${argument} must be an ArrayBuffer or an ArrayBuffer-backed typed array or DataView.`, {cause:error});
    }
}

function sameBytes(original, current) {
    // Compare IndexedDB clones by byte value.
    const expected = bytes(original);
    const actual = expected && bytes(current, expected.length);
    return actual && expected.every((value, index) => value === actual[index]);
}

function base64Encode(value) {
    // Encode binary data using standard Base64.
    const valueBytes = bytes(value);
    if (!valueBytes) throw new TypeError("A binary value is required.");
    let binary = "";
    for (let offset = 0; offset < valueBytes.length; offset += 0x8000) {
        binary += String.fromCharCode(...valueBytes.subarray(offset, offset + 0x8000));
    }
    return btoa(binary);
}

function base64urlEncode(value) {
    // Encode binary data using URL-safe Base64.
    return base64Encode(value).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
}

async function sha256Hex(data) {
    // Encode the digest of the original bytes as lowercase hexadecimal.
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
    try { return Array.from(digest, value => value.toString(16).padStart(2, "0")).join(""); }
    finally { digest.fill(0); }
}

async function encryptText(key, value, purpose) {
    // Encrypt metadata with the vault DEK and discard its temporary UTF-8 bytes.
    const plaintext = ENCODER.encode(value);
    try { return await encrypt(key, plaintext, purpose); }
    finally { plaintext.fill(0); }
}

async function decryptText(key, payload, purpose) {
    // Decode one encrypted UTF-8 field and discard its temporary bytes.
    const plaintext = await decrypt(key, payload, purpose);
    try { return DECODER.decode(plaintext); }
    finally { plaintext.fill(0); }
}

function base64urlDecode(value) {
    // Decode a URL-safe Base64 value.
    if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/u.test(value)) {
        throw new Error("Invalid passkey credential identifier.");
    }
    const padded = value.replaceAll("-", "+").replaceAll("_", "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
    const binary = atob(padded);
    return Uint8Array.from(binary, character => character.charCodeAt(0));
}

function aad(purpose) {
    // Build authenticated encryption context for a purpose.
    return ENCODER.encode(`xshell-vault:v2:${purpose}`);
}

function randomBytes(length) {
    // Generate cryptographically secure random bytes.
    return crypto.getRandomValues(new Uint8Array(length));
}

async function derivePasswordKey(password, salt, iterations) {
    // Derive the password key used to wrap the vault key.
    const passwordBytes = ENCODER.encode(password);
    try {
        const material = await crypto.subtle.importKey("raw", passwordBytes, "PBKDF2", false, ["deriveKey"]);
        return await crypto.subtle.deriveKey(
            { name: "PBKDF2", hash: "SHA-256", salt, iterations },
            material,
            { name: "AES-GCM", length: 256 },
            false,
            ["encrypt", "decrypt"]
        );
    } finally {
        passwordBytes.fill(0);
    }
}

async function derivePasskeyKey(prfOutput, metadata, credentialId) {
    // Derive the passkey key used to wrap the vault key.
    const output = bytes(prfOutput, 32);
    if (!output) throw new Error("The passkey did not return a usable WebAuthn PRF result.");
    try {
        const material = await crypto.subtle.importKey("raw", output, "HKDF", false, ["deriveKey"]);
        return await crypto.subtle.deriveKey(
            {
                name: "HKDF",
                hash: "SHA-256",
                salt: bytes(metadata.user.id, 32),
                info: aad(`passkey-kek:${credentialId}`)
            },
            material,
            { name: "AES-GCM", length: 256 },
            false,
            ["encrypt", "decrypt"]
        );
    } finally {
        output.fill(0);
    }
}

async function importDek(rawDek) {
    // Import the vault data-encryption key for AES-GCM use.
    const raw = bytes(rawDek, 32);
    if (!raw) throw new Error("The Vault contains an invalid data encryption key.");
    return crypto.subtle.importKey("raw", raw, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

async function encrypt(key, plaintext, purpose) {
    // Encrypt plaintext with purpose-bound authenticated encryption.
    const iv = randomBytes(12);
    const ciphertext = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv, additionalData: aad(purpose), tagLength: 128 },
        key,
        plaintext
    );
    return { iv, ciphertext };
}

async function decrypt(key, record, purpose) {
    // Decrypt and validate a purpose-bound encrypted record.
    const iv = bytes(record?.iv, 12);
    const ciphertext = bytes(record?.ciphertext);
    if (!iv || !ciphertext) throw new Error("Invalid encrypted record.");
    return new Uint8Array(await crypto.subtle.decrypt(
        { name: "AES-GCM", iv, additionalData: aad(purpose), tagLength: 128 },
        key,
        ciphertext
    ));
}

async function importSigningKey(key, record, purpose, algorithm, checkCurrent) {
    // Limit the decrypted PKCS#8 lifetime to its import into a signing-only handle.
    let plaintext;
    try {
        plaintext = await decrypt(key, record, purpose);
        checkCurrent();
        return await runKeyOperation(algorithm.name, () => crypto.subtle.importKey("pkcs8", plaintext, algorithm, false, ["sign"]));
    } finally {
        plaintext?.fill(0);
    }
}

function importVerificationKey(encoded, algorithm) {
    // Import only the authenticated public key.
    const spki = Uint8Array.from(atob(encoded), character => character.charCodeAt(0));
    return runKeyOperation(algorithm.name, () => crypto.subtle.importKey("spki", spki, algorithm, false, ["verify"]));
}

function sign(operation, key, message) {
    return runKeyOperation(operation.name, () => crypto.subtle.sign(operation, key, message));
}

function verify(operation, key, signature, message) {
    return runKeyOperation(operation.name, () => crypto.subtle.verify(operation, key, signature, message));
}

export {
    bytes, sameBytes, base64Encode, base64urlEncode, base64urlDecode, ENCODER, DECODER, KEY_USAGES,
    copySigningBytes, keyParameters, generateSigningKey, keySigningAlgorithms, exportSigningKey, importSigningKey, importVerificationKey, sign, verify,
    sha256Hex, encryptText, decryptText, randomBytes, derivePasswordKey, derivePasskeyKey, importDek, encrypt, decrypt
};
