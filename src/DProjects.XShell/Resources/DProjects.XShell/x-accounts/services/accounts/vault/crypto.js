const ENCODER = new TextEncoder();

function bytes(value, length) {
    // Normalize binary input and enforce an optional length.
    let result;
    if (value instanceof ArrayBuffer) result = new Uint8Array(value);
    else if (ArrayBuffer.isView(value)) result = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    else return null;
    return length === undefined || result.length === length ? result : null;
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

function base64urlDecode(value) {
    // Decode a URL-safe Base64 value.
    if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/u.test(value)) {
        throw new Error("Invalid passkey credential identifier.");
    }
    const padded = value.replaceAll("-", "+").replaceAll("_", "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
    const binary = atob(padded);
    return Uint8Array.from(binary, character => character.charCodeAt(0));
}

async function sha256Hex(data) {
    // Encode the digest of the original bytes as lowercase hexadecimal.
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
    try { return Array.from(digest, value => value.toString(16).padStart(2, "0")).join(""); }
    finally { digest.fill(0); }
}

function aad(purpose) {
    // Build authenticated encryption context for a purpose.
    return ENCODER.encode(`xshell-accounts-vault:v2:${purpose}`);
}

function randomBytes(length) {
    // Generate cryptographically secure random bytes.
    return crypto.getRandomValues(new Uint8Array(length));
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

export {ENCODER, bytes, sameBytes, base64urlEncode, base64urlDecode, sha256Hex, randomBytes, derivePasskeyKey, importDek, encrypt, decrypt};
