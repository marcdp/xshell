import {BackupError, checkpoint, limits, requireBackup} from "./limits.js";

const MAGIC = new TextEncoder().encode("XBACKUP\0");
const HEADER = 44, TAG = 16, ITERATIONS = 600_000;

export const envelopeLimit = HEADER + limits.zip + TAG;

export function cryptoAvailable() {
    return !!globalThis.crypto?.subtle && typeof globalThis.crypto.getRandomValues === "function";
}

export function validatePassword(password) {
    // Preserve all password code units, even isolated surrogates, without normalization.
    requireBackup(typeof password === "string" && password.length > 0 && password.length <= 1024,
        "password", "Enter a backup password between 1 and 1024 characters.");
    requireBackup(cryptoAvailable(), "crypto-unavailable", "Web Crypto requires a supported browser and secure context.");
}

async function derive(password, header, usage) {
    // Import raw UTF-16BE bytes and derive a non-extractable operation-specific key.
    const raw = new Uint8Array(password.length * 2);
    const view = new DataView(raw.buffer);
    for (let i = 0; i < password.length; i++) view.setUint16(i * 2, password.charCodeAt(i));
    password = null;
    let base;
    try { base = await crypto.subtle.importKey("raw", raw, "PBKDF2", false, ["deriveKey"]); }
    finally { raw.fill(0); }
    return crypto.subtle.deriveKey({
        name: "PBKDF2", hash: "SHA-256", salt: header.subarray(16, 32),
        iterations: new DataView(header.buffer, header.byteOffset, HEADER).getUint32(12)
    }, base, {name: "AES-GCM", length: 256}, false, [usage]);
}

function algorithm(header) {
    return {name: "AES-GCM", iv: header.subarray(32, 44), additionalData: header, tagLength: 128};
}

export async function encrypt(zip, password, signal) {
    // Authenticate the entire fixed-length header and ZIP as a single message.
    validatePassword(password);
    requireBackup(zip.byteLength <= limits.zip, "limit", "Compressed backup exceeds the size limit.");
    checkpoint(signal);
    const header = new Uint8Array(HEADER);
    header.set(MAGIC);
    header.set([1, 1, 1, 0], 8);
    new DataView(header.buffer).setUint32(12, ITERATIONS);
    crypto.getRandomValues(header.subarray(16, 32));
    crypto.getRandomValues(header.subarray(32, 44));
    const keyPromise = derive(password, header, "encrypt");
    password = null;
    const key = await keyPromise;
    checkpoint(signal);
    const ciphertext = await crypto.subtle.encrypt(algorithm(header), key, zip);
    checkpoint(signal);
    return new Blob([header, ciphertext], {type: "application/octet-stream"});
}

export async function decrypt(file, password, signal) {
    // Bound the file and validate algorithms and derivation parameters before work.
    validatePassword(password);
    const fail = condition => requireBackup(condition, "envelope", "Invalid or unsupported .xbackup envelope.");
    fail(file instanceof Blob && file.size >= HEADER + TAG + 22 && file.size <= envelopeLimit);
    checkpoint(signal);
    const header = new Uint8Array(await file.slice(0, HEADER).arrayBuffer());
    fail(MAGIC.every((byte, i) => byte === header[i]));
    fail(header[8] === 1 && header[9] === 1 && header[10] === 1 && header[11] === 0);
    fail(new DataView(header.buffer).getUint32(12) === ITERATIONS);
    checkpoint(signal);

    // Keep platform CryptoErrors and their causes out of externally visible failures.
    const keyPromise = derive(password, header, "decrypt");
    password = null;
    const key = await keyPromise;
    checkpoint(signal);
    const ciphertext = await file.slice(HEADER).arrayBuffer();
    checkpoint(signal);
    let result;
    try { result = await crypto.subtle.decrypt(algorithm(header), key, ciphertext); }
    catch { throw new BackupError("authentication", "Backup authentication failed. The password may be incorrect or the file may be damaged."); }
    checkpoint(signal);
    return new Uint8Array(result);
}
