// Browser-local Vault for Secrets, Passkeys, Keys, and Certificates.
// A random DEK encrypts values, private keys, and certificate files, and is wrapped by password- or passkey-derived KEKs.

import {indexedDBName} from "../utils/urls.js";

const DB_VERSION = 1;
const FORMAT_VERSION = 2;
const SESSION_FORMAT_VERSION = 1;
const MAX_REMEMBER_MINUTES = 43_200;
const DEFAULT_IDLE_LOCK_MINUTES = 15;
const MAX_IDLE_LOCK_MINUTES = 1_440;
const MAX_CERTIFICATE_SIZE = 10 * 1024 * 1024;
const CERTIFICATE_STORE = "certificates";
const CERTIFICATE_IMPORT_FIELDS = ["type", "format", "fileName"];
const KEY_STORE = "keys";
const META_STORE = "metadata";
const PASSKEY_STORE = "passkeys";
const SECRET_STORE = "secrets";
const NAME_INDEX = "name";
const SESSION_STORE = "sessions";
const SESSION_STORAGE_KEY = "xshell-vault:session:v1";
const VAULT_ID = "vault";
const KDF_ITERATIONS = 600_000;
const MIN_PASSWORD_LENGTH = 12;
const ENCODER = new TextEncoder();
const DECODER = new TextDecoder("utf-8", { fatal: true });
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const PASSKEY_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const RSA_KEY_ALGORITHMS = ["RSA-PSS", "RSASSA-PKCS1-v1_5"];
const KEY_PARAMETER_FIELDS = ["algorithm", "namedCurve", "modulusLength", "hash"];
const KEY_USAGES = ["sign", "verify"];
const ARRAY_BUFFER_BYTE_LENGTH = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, "byteLength").get;

function checkPassword(options) {
    // Validate the master password input.
    const password = options?.password;
    if (typeof password !== "string" || !password.length) {
        throw new TypeError("A non-empty master password is required.");
    }
    return password;
}

function checkInitializationPassword(options) {
    // Apply the minimum only when creating a master password.
    const password = checkPassword(options);
    let length = 0;
    for (const character of password) {
        if (++length === MIN_PASSWORD_LENGTH) return password;
    }
    throw new TypeError(`The master password must contain at least ${MIN_PASSWORD_LENGTH} Unicode code points.`);
}

function checkPasskeyId(id) {
    // Validate the application-level passkey identifier.
    if (typeof id !== "string" || !PASSKEY_ID_PATTERN.test(id)) {
        throw new TypeError("Passkey ID must be a non-empty slug with lowercase ASCII letters or digits separated by single hyphens.");
    }
    return id;
}

function checkName(name, kind = "Secret") {
    // Validate a user-facing vault record name.
    if (typeof name !== "string" || !name.trim()) throw new TypeError(`${kind} name must be a non-empty string.`);
    return name;
}

function checkLabel(label) {
    // Validate a passkey label.
    if (typeof label !== "string" || !label.trim()) {
        throw new TypeError("A non-empty passkey label is required.");
    }
    return label.trim();
}

function checkDescription(description) {
    // Validate passkey description text.
    if (typeof description !== "string") throw new TypeError("Description must be a string.");
    return description;
}

function namedMetadata(options, kind = "Secret", parameterFields = []) {
    // Validate writable metadata without accepting service-managed fields.
    if (options !== undefined && (!options || typeof options !== "object" || Array.isArray(options) ||
        (kind !== "Secret" && ![null, Object.prototype].includes(Object.getPrototypeOf(options))))) {
        throw new TypeError(`${kind} metadata must be an object.`);
    }
    const fields = ["label", "description", ...parameterFields];
    if (options && (kind === "Certificate" ? Reflect.ownKeys(options) : Object.keys(options)).some(key => !fields.includes(key))) {
        throw new TypeError(`${kind} metadata contains an unknown property.`);
    }
    const descriptionProvided = options !== undefined && Object.hasOwn(options, "description");
    const labelProvided = options !== undefined && Object.hasOwn(options, "label");
    const description = descriptionProvided ? checkDescription(options.description) : "";
    const label = labelProvided ? options.label : "";
    if (typeof label !== "string") throw new TypeError(`${kind} label must be a string.`);
    return { descriptionProvided, description, labelProvided, label };
}

function keyParameters(source, creating = false) {
    // Apply defaults only to omitted fields on creation. Persisted parameters must be explicit.
    const parameter = (name, fallback) => Object.hasOwn(source, name) ? source[name] : creating ? fallback : undefined;
    const algorithm = parameter("algorithm", "ECDSA");
    if (algorithm !== "ECDSA" && algorithm !== "Ed25519" && !RSA_KEY_ALGORITHMS.includes(algorithm)) {
        throw new TypeError("Key algorithm must be ECDSA, Ed25519, RSA-PSS, or RSASSA-PKCS1-v1_5.");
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

function recordRevision(record, kind = "Secret") {
    // Reject metadata that cannot be incremented safely.
    if (!Number.isSafeInteger(record.revision) || record.revision < 1) {
        throw new Error(`${kind} revision metadata must be a positive safe integer.`);
    }
    return record.revision;
}

function newRecordId() {
    // Generate the stable storage identity with the browser's secure UUID API.
    if (typeof crypto.randomUUID !== "function") throw new Error("Vault requires crypto.randomUUID().");
    const id = crypto.randomUUID();
    if (typeof id !== "string" || !UUID_PATTERN.test(id)) throw new Error("crypto.randomUUID() returned an invalid UUID.");
    return id;
}

function checkRememberMinutes(value, fallback, maximum) {
    // Validate remembered-session duration limits.
    const minutes = value === undefined ? fallback : value;
    if (!Number.isSafeInteger(minutes) || minutes < 0) throw new TypeError("Remembered session duration must be a nonnegative integer.");
    if (minutes > maximum) throw new RangeError(`Remembered session duration cannot exceed ${maximum} minutes.`);
    return minutes;
}

function effectiveOptions(options = {}) {
    // Accept canonical Page references and paths produced by manifest URL normalization.
    if (Object.keys(options).some(name => !["rememberMinutes", "maxRememberMinutes", "idleLockMinutes", "pageUnlock", "pageManager"].includes(name))) {
        throw new TypeError("xshell.services.vault.options contains an unknown option.");
    }
    for (const name of ["pageUnlock", "pageManager"]) {
        const page = options[name] ?? null;
        if (page !== null && (typeof page !== "string" || !page.trim() ||
            !(/^(?:page:[^:\s]+:\/\S+|\/\S+|https?:\/\/\S+)$/u).test(page))) {
            throw new TypeError(`xshell.services.vault.options.${name} must be a non-empty Page resource reference or null.`);
        }
    }
    const maximum = options.maxRememberMinutes ?? 0;
    const fallback = options.rememberMinutes ?? 0;
    const idleLockMinutes = options.idleLockMinutes === undefined ? DEFAULT_IDLE_LOCK_MINUTES : options.idleLockMinutes;
    if (!Number.isSafeInteger(maximum) || maximum < 0 || maximum > MAX_REMEMBER_MINUTES) {
        throw new TypeError(`xshell.services.vault.options.maxRememberMinutes must be an integer from 0 through ${MAX_REMEMBER_MINUTES}.`);
    }
    if (!Number.isSafeInteger(fallback) || fallback < 0 || fallback > MAX_REMEMBER_MINUTES) {
        throw new TypeError(`xshell.services.vault.options.rememberMinutes must be an integer from 0 through ${MAX_REMEMBER_MINUTES}.`);
    }
    if (fallback > maximum) throw new RangeError("xshell.services.vault.options.rememberMinutes cannot exceed maxRememberMinutes.");
    if (!Number.isSafeInteger(idleLockMinutes) || idleLockMinutes < 0 || idleLockMinutes > MAX_IDLE_LOCK_MINUTES) {
        throw new TypeError(`xshell.services.vault.options.idleLockMinutes must be an integer from 0 through ${MAX_IDLE_LOCK_MINUTES}.`);
    }
    return Object.freeze({ rememberMinutes: fallback, maxRememberMinutes: maximum, idleLockMinutes,
        pageUnlock: options.pageUnlock ?? null, pageManager: options.pageManager ?? null });
}

function interactiveAccess(options) {
    // Validate the interactive access preference.
    if (options === undefined) return true;
    if (!options || typeof options !== "object" || Array.isArray(options)) {
        throw new TypeError("Secret access options must be an object.");
    }
    if (Object.keys(options).some(key => key !== "interactive")) {
        throw new TypeError("Secret access options contain an unknown property.");
    }
    if (options.interactive !== undefined && typeof options.interactive !== "boolean") {
        throw new TypeError("Secret access interactive must be a boolean.");
    }
    return options.interactive !== false;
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

function keyPurpose(record, field) {
    // Keep the original ECDSA purpose and bind the effective parameters for each algorithm.
    const parameters = record.algorithm === "ECDSA" ? [record.namedCurve] : record.algorithm === "Ed25519" ? [] : [record.modulusLength, record.hash];
    return [`key-${field}`, record.id, record.algorithm, ...parameters, record.publicKey, record.fingerprint].join(":");
}

function secretNamePurpose(record) { return `secret-name:${record.id}`; }
function keyNamePurpose(record) { return keyPurpose(record, "name"); }
function certificateNamePurpose(record) { return certificatePurpose(record, "name"); }

function encryptName(key, name, purpose) {
    // Preserve exact JavaScript strings through UTF-8 encoding, including unpaired surrogates.
    return encryptText(key, JSON.stringify(name), purpose);
}

function certificatePurpose({id, type, format, size, fingerprint}, field) {
    // Bind each encrypted field to the immutable file identity.
    return `certificate-${field.toLowerCase()}:${id}:${type}:${format}:${size}:${fingerprint}`;
}

function isCertificateFormat(type, format) {
    // Validate the selected classification independently of the file bytes.
    return (type === "public" && (format === "pem" || format === "der")) || (type === "personal" && format === "pkcs12");
}

function checkCertificateFileName(fileName) {
    // Require a basename suitable for downloads across platforms.
    if (typeof fileName !== "string" || !fileName || fileName.trim() !== fileName || fileName.endsWith(".") ||
        /[<>:"/\\|?*\p{Cc}\p{Bidi_Control}]/u.test(fileName) ||
        /^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])\s*(?:\.|$)/iu.test(fileName)) {
        throw new TypeError("Certificate requires a safe original filename.");
    }
    return fileName;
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

function sessionBytes(value, length) {
    // Decode session metadata while converting malformed values to null.
    try {
        const result = base64urlDecode(value);
        return result.length === length ? result : null;
    } catch {
        return null;
    }
}

function validSessionId(value) {
    // Require the canonical Base64url representation of a 16-byte identifier.
    const id = sessionBytes(value, 16);
    return id !== null && base64urlEncode(id) === value;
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

function sessionPurpose(record) {
    // Build the authenticated context for a remembered session.
    return `session-wrapped-dek:${record.sessionId}:${record.vaultId}:${record.createdAt}:${record.expiresAt}`;
}

function sessionLifetime(record, maximum, now) {
    // Accept only canonical UTC timestamps and a supported absolute lifetime.
    const createdAt = typeof record?.createdAt === "string" ? Date.parse(record.createdAt) : NaN;
    const expiresAt = typeof record?.expiresAt === "string" ? Date.parse(record.expiresAt) : NaN;
    if (!Number.isFinite(createdAt) || !Number.isFinite(expiresAt) ||
        new Date(createdAt).toISOString() !== record.createdAt || new Date(expiresAt).toISOString() !== record.expiresAt ||
        createdAt > now || expiresAt <= createdAt || expiresAt <= now || expiresAt - createdAt > maximum * 60_000) return null;
    return {createdAt, expiresAt};
}

function validSessionRecord(record, vaultId, now) {
    // Validate the structured-cloned wrapping key and its database identity.
    const key = record?.key;
    return Boolean(typeof vaultId === "string" && vaultId && record?.vaultId === vaultId && validSessionId(record.id) &&
        sessionLifetime(record, MAX_REMEMBER_MINUTES, now) && key instanceof CryptoKey &&
        key.type === "secret" && key.algorithm.name === "AES-GCM" && key.algorithm.length === 256 &&
        !key.extractable && key.usages.length === 2 && key.usages.includes("encrypt") && key.usages.includes("decrypt"));
}

function validateSessionMetadata(record, metadata, {maxRememberMinutes, idleLockMinutes}, now = Date.now()) {
    // Check lifetime fields before using them as authenticated data, and enforce local inactivity policy.
    const lifetime = sessionLifetime(record, maxRememberMinutes, now);
    if (!record || record.version !== SESSION_FORMAT_VERSION || !validSessionId(record.sessionId) ||
        record.vaultId !== metadata.vaultId || !lifetime || !sessionBytes(record.wrappedDek?.iv, 12) ||
        !sessionBytes(record.wrappedDek?.ciphertext, 48)) {
        throw new Error("Remembered Vault session metadata is invalid or expired.");
    }
    const { lastActivityAt } = record;
    if (idleLockMinutes && (!Number.isSafeInteger(lastActivityAt) || lastActivityAt < lifetime.createdAt ||
        lastActivityAt > now || lastActivityAt + idleLockMinutes * 60_000 <= now)) {
        throw new Error("Remembered Vault session activity is invalid or expired.");
    }
}

function validateMetadata(metadata) {
    // Validate the persisted vault metadata shape and cryptographic fields.
    if (!metadata || metadata.id !== VAULT_ID) throw new Error("Vault is not initialized.");
    if (metadata.version !== FORMAT_VERSION) {
        const version = Number.isSafeInteger(metadata.version) ? metadata.version : "unknown";
        throw new Error(`Unsupported Vault format version ${version}; only version 2 is supported.`);
    }
    const kdf = metadata.password?.kdf;
    const wrappedDek = metadata.password?.wrappedDek;
    if (typeof metadata.vaultId !== "string" || !metadata.vaultId ||
        typeof metadata.user?.name !== "string" || !metadata.user.name ||
        typeof metadata.user?.displayName !== "string" || !metadata.user.displayName ||
        !bytes(metadata.user?.id, 32) ||
        kdf?.algorithm !== "PBKDF2-SHA-256" ||
        kdf.iterations !== KDF_ITERATIONS ||
        !bytes(kdf.salt, 16) ||
        !bytes(wrappedDek?.iv, 12) || !bytes(wrappedDek?.ciphertext, 48)) {
        throw new Error("Vault version 2 metadata is damaged.");
    }
    return metadata;
}

function validatePasskey(record) {
    // Validate a persisted passkey registration.
    if (!record || record.version !== FORMAT_VERSION || typeof record.id !== "string" || !PASSKEY_ID_PATTERN.test(record.id) ||
        typeof record.credentialId !== "string" || !/^[A-Za-z0-9_-]+$/u.test(record.credentialId) ||
        typeof record.label !== "string" || !record.label || typeof record.createdAt !== "string" ||
        typeof record.description !== "string" ||
        !bytes(record.prfSalt, 32) || !bytes(record.wrappedDek?.iv, 12) || !bytes(record.wrappedDek?.ciphertext, 48)) {
        throw new Error("A passkey registration is damaged.");
    }
    return record;
}

function getCredentialId(credential) {
    // Extract a stable URL-safe credential identifier.
    if (bytes(credential?.rawId)) return base64urlEncode(credential.rawId);
    if (typeof credential?.id === "string" && credential.id) return credential.id;
    throw new Error("WebAuthn returned a credential without an identifier.");
}

function passkeyError(error, operation) {
    // Translate browser passkey errors into user-facing service errors.
    if (error?.name === "NotAllowedError") {
        const action = operation === "registration" ? "registration" : "authentication";
        return new Error(`Passkey ${action} was cancelled, timed out, or no eligible credential was available.`, { cause: error });
    }
    if (error?.name === "SecurityError") {
        return new Error("Passkeys are unavailable for this origin or relying-party configuration.", { cause: error });
    }
    if (error?.name === "InvalidStateError") {
        return new Error("This passkey is already registered for the local vault.", { cause: error });
    }
    return error;
}

// class
export default class Vault {

    // options schema
    static optionsSchema = {
        type: "object",
        properties: {
            pageUnlock: { anyOf: [{ type: "string", pattern: "^(?:page:[^:\\s]+:/\\S+|/\\S+|https?://\\S+)$" }, { type: "null" }] },
            pageManager: { anyOf: [{ type: "string", pattern: "^(?:page:[^:\\s]+:/\\S+|/\\S+|https?://\\S+)$" }, { type: "null" }] },
            maxRememberMinutes: { type: "integer", minimum: 0, maximum: MAX_REMEMBER_MINUTES },
            idleLockMinutes: { type: "integer", minimum: 0, maximum: MAX_IDLE_LOCK_MINUTES, default: DEFAULT_IDLE_LOCK_MINUTES },
            rememberMinutes: { type: "integer", minimum: 0, maximum: MAX_REMEMBER_MINUTES }
        },
        additionalProperties: false
    };

    // fields
    #bus;
    #dialog;
    #logger;
    #database;
    #databaseName;
    #ready;
    #options;
    #status = "locked";
    #metadata = null;
    #key = null;
    #sessionId = null;
    #sessionExpiresAt = null;
    #storedSessionValue = null;
    #lastActivityAt = null;
    #removeActivityListeners = null;
    #expirationTimer = null;
    #epoch = 0;
    #writeTransactions = new Set();
    #unlockPromise = null;

    // Bind stable entity APIs to this vault's session-checked operations.
    #secrets = Object.freeze({
        set: (name, value, options) => this.#setSecret(name, value, options),
        has: name => this.#hasSecret(name),
        get: (name, options) => this.#getSecret(name, options),
        getInfo: name => this.#getSecretInfo(name),
        list: () => this.#listSecrets(),
        rename: (oldName, newName) => this.#renameSecret(oldName, newName),
        remove: name => this.#removeSecret(name)
    });
    #keys = Object.freeze({
        create: (name, options) => this.#createKey(name, options),
        has: name => this.#hasKey(name),
        getInfo: name => this.#getKeyInfo(name),
        list: () => this.#listKeys(),
        update: (name, options) => this.#updateKey(name, options),
        rename: (oldName, newName) => this.#renameKey(oldName, newName),
        remove: name => this.#deleteKey(name),
        sign: (name, data) => this.#signKey(name, data),
        verify: (name, data, signature) => this.#verifyKey(name, data, signature)
    });
    #certificates = Object.freeze({
        import: (name, data, options) => this.#importCertificate(name, data, options),
        has: name => this.#hasCertificate(name),
        getInfo: name => this.#getCertificateInfo(name),
        list: () => this.#listCertificates(),
        update: (name, options) => this.#updateCertificate(name, options),
        rename: (oldName, newName) => this.#renameCertificate(oldName, newName),
        remove: name => this.#removeCertificate(name),
        export: name => this.#exportCertificate(name)
    });
    #passkeys = Object.freeze({
        add: options => this.#addPasskey(options),
        list: () => this.#listPasskeys(),
        update: (id, options) => this.#updatePasskey(id, options),
        remove: id => this.#removePasskey(id)
    });

    // ctor
    constructor({ bus, dialog, config, logger } = {}, options) {
        // Initialize services, options, and asynchronous vault recovery.
        this.#bus = bus;
        this.#dialog = dialog;
        this.#logger = logger;
        this.#databaseName = indexedDBName("vault", config?.app?.basePath ?? "");
        this.#options = effectiveOptions(options);
        const epoch = this.#epoch;
        this.#ready = this.#open().then(async () => {
            try { this.#metadata = await this.#cleanupSessions() || null; }
            catch {
                this.#warn("Vault: remembered session cleanup failed");
                this.#metadata = await this.#request(META_STORE, "readonly", store => store.get(VAULT_ID)) || null;
            }
            this.#setStatus(this.#metadata ? "locked" : "uninitialized");
            if (this.#metadata) await this.#restore(epoch);
            else await this.#discardStoredSession(this.#readStoredSession());
        });
        void this.#ready.catch(() => {
            // Report the boundary only: vault recovery errors can contain authentication or storage details.
            try { this.#logger?.error("Vault: storage initialization failed"); } catch { /* Diagnostics cannot fail startup. */ }
        });
    }

    // props
    get status() { return this.#status; }
    get options() { return this.#options; }
    get sessionExpiresAt() { return this.#sessionExpiresAt; }
    get secrets() { return this.#secrets; }
    get keys() { return this.#keys; }
    get certificates() { return this.#certificates; }
    get passkeys() { return this.#passkeys; }

    // methods
    async ready() {
        // Wait for database opening and stored-session recovery.
        await this.#ready;
        this.#lockIfExpired();
        return this.#status;
    }

    async initialize(options) {
        // Create the vault and wrap its initial data-encryption key.
        const password = checkInitializationPassword(options);
        const epoch = this.#epoch;
        await this.#ready;
        if (this.#metadata) throw new Error("Vault is already initialized.");

        const rawDek = randomBytes(32);
        const salt = randomBytes(16);
        const vaultId = base64urlEncode(randomBytes(16));
        let dek;
        let passwordKey;
        let wrappedDek;
        try {
            [dek, passwordKey] = await Promise.all([
                importDek(rawDek),
                derivePasswordKey(password, salt, KDF_ITERATIONS)
            ]);
            this.#assertCurrent(epoch, false);
            wrappedDek = await encrypt(passwordKey, rawDek, `wrapped-dek:password:${vaultId}`);
        } finally {
            rawDek.fill(0);
            passwordKey = null;
        }

        const metadata = {
            id: VAULT_ID,
            version: FORMAT_VERSION,
            vaultId,
            user: {
                id: randomBytes(32),
                name: "xshell-vault",
                displayName: "XShell Vault"
            },
            password: {
                kdf: { algorithm: "PBKDF2-SHA-256", iterations: KDF_ITERATIONS, salt },
                wrappedDek
            }
        };

        this.#assertCurrent(epoch, false);
        await this.#request(META_STORE, "readwrite", store => store.add(metadata));
        this.#metadata = metadata;
        if (epoch !== this.#epoch) {
            this.#setStatus("locked");
            throw new Error("Vault was locked during initialization; unlock it again.");
        }
        this.#clearStoredSession();
        this.#startSession(dek);
    }

    async unlock(options) {
        // Unlock the vault with the configured master password.
        const password = checkPassword(options);
        const rememberMinutes = checkRememberMinutes(options?.rememberMinutes, this.#options.rememberMinutes, this.#options.maxRememberMinutes);
        const epoch = ++this.#epoch;
        await this.#ready;
        const metadata = await this.#loadMetadata();
        const rawDek = await this.#unwrapWithPassword(password, metadata);
        try {
            await this.#activate(rawDek, metadata, rememberMinutes, epoch, "unlocking");
        } finally {
            rawDek.fill(0);
        }
    }

    async unlockWithPasskey(options = {}) {
        // Unlock the vault through a registered WebAuthn passkey.
        const id = options?.id === undefined ? undefined : checkPasskeyId(options.id);
        const rememberMinutes = checkRememberMinutes(options?.rememberMinutes, this.#options.rememberMinutes, this.#options.maxRememberMinutes);
        const epoch = ++this.#epoch;
        await this.#ready;
        this.#requirePasskeys();
        const metadata = await this.#loadMetadata();
        let registrations;
        if (id !== undefined) {
            const record = await this.#request(PASSKEY_STORE, "readonly", store => store.get(id));
            if (!record) throw new Error("The selected passkey is not registered in this local vault.");
            registrations = [validatePasskey(record)];
        } else {
            registrations = await this.#loadPasskeys();
            if (!registrations.length) throw new Error("No passkeys are registered in this local vault.");
        }
        this.#assertCurrent(epoch, false);

        // Build WebAuthn requests from the internal credential identities.
        const registrationsByCredentialId = new Map(registrations.map(record => [record.credentialId, record]));
        const allowCredentials = registrations.map(record => ({ type: "public-key", id: base64urlDecode(record.credentialId) }));
        const extensions = registrations.length === 1
            ? { prf: { eval: { first: bytes(registrations[0].prfSalt, 32) } } }
            : { prf: { evalByCredential: Object.fromEntries(registrations.map(record => [
                record.credentialId,
                { first: bytes(record.prfSalt, 32) }
            ])) } };

        let credential;
        try {
            credential = await navigator.credentials.get({
                publicKey: {
                    challenge: randomBytes(32),
                    allowCredentials,
                    userVerification: "required",
                    timeout: 60_000,
                    extensions
                }
            });
        } catch (error) {
            throw passkeyError(error, "authentication");
        }
        this.#assertCurrent(epoch, false);

        // Match the assertion and unwrap the DEK in the credential's cryptographic context.
        const credentialId = getCredentialId(credential);
        const registration = registrationsByCredentialId.get(credentialId);
        if (!registration) throw new Error("WebAuthn returned a credential that is not registered in this local vault.");
        const prfOutput = credential.getClientExtensionResults?.()?.prf?.results?.first;
        if (!prfOutput) throw new Error("The passkey assertion did not return a WebAuthn PRF result.");

        const passkeyKey = await derivePasskeyKey(prfOutput, metadata, credentialId);
        let rawDek;
        try {
            rawDek = await decrypt(passkeyKey, registration.wrappedDek,
                `wrapped-dek:passkey:${metadata.vaultId}:${credentialId}`);
        } catch (error) {
            throw new Error("The passkey could not unlock this vault or its wrapped key is damaged.", { cause: error });
        }
        try {
            await this.#activate(rawDek, metadata, rememberMinutes, epoch, "passkey unlocking");
        } finally {
            rawDek?.fill(0);
        }
    }

    async restoreSession() {
        // Restore a remembered session when the vault is still locked.
        const startEpoch = this.#epoch;
        await this.#ready;
        this.#lockIfExpired();
        if (this.#status === "unlocked") {
            return { restored: false, status: this.#status, sessionExpiresAt: this.#sessionExpiresAt, reason: "already-unlocked" };
        }
        if (startEpoch !== this.#epoch) {
            return { restored: false, status: this.#status, sessionExpiresAt: null, reason: "interrupted" };
        }
        return this.#restore(++this.#epoch);
    }

    lock() {
        // Invalidate active keys, sessions, and write transactions.
        this.#epoch++;
        this.#key = null;
        const stored = this.#sessionId ? null : this.#readStoredSession();
        const sessionId = this.#sessionId ?? stored?.record?.sessionId;
        this.#sessionId = null;
        this.#sessionExpiresAt = null;
        this.#storedSessionValue = null;
        this.#stopSessionTracking();
        this.#removeStoredMetadata(sessionId, stored?.value);
        for (const transaction of this.#writeTransactions) {
            try { transaction.abort(); } catch { /* The transaction might already be complete. */ }
        }
        this.#writeTransactions.clear();
        if (sessionId) this.#deleteSessionRecordWhenReady(sessionId);
        if (this.#metadata && this.#status !== "locked") this.#setStatus("locked");
    }

    // methods private
    async #setSecret(name, value, options) {
        // Encrypt and atomically create or update one named secret.
        checkName(name);
        const metadata = namedMetadata(options);
        const { key, epoch } = await this.#session();
        let json;
        try {
            json = JSON.stringify(value);
        } catch {
            throw new TypeError("Secret value must be JSON-serializable.");
        }
        if (typeof json !== "string") throw new TypeError("Secret value must be JSON-serializable.");
        const plaintext = ENCODER.encode(json);
        const descriptionPlaintext = ENCODER.encode(metadata.description);
        const labelPlaintext = metadata.labelProvided && metadata.label ? ENCODER.encode(metadata.label) : null;
        try {
            // Retry a concurrent creation by authenticating the newly committed record.
            let retry;
            do {
                const existing = await this.#findSecret(name);
                this.#assertCurrent(epoch);
                if (existing) {
                    this.#validateNamedRecord(existing);
                    await this.#authenticateName(existing, key, epoch, secretNamePurpose, "Secret");
                }
                const id = existing?.id ?? newRecordId();
                const [encrypted, encryptedDescription, encryptedLabel, authenticatedName] = await Promise.all([
                    encrypt(key, plaintext, `secret:${id}`),
                    encrypt(key, descriptionPlaintext, `secret-description:${id}`),
                    labelPlaintext ? encrypt(key, labelPlaintext, `secret-label:${id}`) : null,
                    existing ? existing.authenticatedName : encryptName(key, name, secretNamePurpose({id}))
                ]);
                this.#assertCurrent(epoch);
                retry = false;
                await this.#writeRecord(SECRET_STORE, store => store.index(NAME_INDEX).get(name), (store, current) => {
                    this.#assertCurrent(epoch);
                    if (!existing && current) {
                        retry = true;
                        return;
                    }
                    const record = { id, name, version: FORMAT_VERSION, authenticatedName, ...encrypted };
                    if (current) {
                        this.#validateNamedRecord(current);
                        this.#assertNamedSnapshot(current, existing, secretNamePurpose, "Secret");
                        Object.assign(record, {createdAt:current.createdAt}, this.#nextNamedRevision(current, "Secret"));
                    } else {
                        if (existing) this.#assertNamedSnapshot(current, existing, secretNamePurpose, "Secret");
                        const timestamp = new Date().toISOString();
                        record.createdAt = timestamp;
                        record.modifiedAt = timestamp;
                        record.revision = 1;
                    }
                    record.description = !current || metadata.descriptionProvided ? encryptedDescription : current.description;
                    if (metadata.labelProvided) {
                        if (encryptedLabel) record.label = encryptedLabel;
                    } else if (current?.label !== undefined) {
                        record.label = current.label;
                    }
                    return current ? store.put(record) : store.add(record);
                });
                this.#assertCurrent(epoch);
            } while (retry);
        } finally {
            plaintext.fill(0);
            descriptionPlaintext.fill(0);
            labelPlaintext?.fill(0);
        }
        this.#assertCurrent(epoch);
        this.#notifyChanged("secret", "saved");
    }

    async #hasSecret(name) {
        // Check the plaintext name index without decrypting or unlocking the vault.
        checkName(name);
        await this.#ready;
        return await this.#request(SECRET_STORE, "readonly", store => store.index(NAME_INDEX).getKey(name)) !== undefined;
    }

    async #getSecret(name, options) {
        // Retrieve and decrypt one named secret.
        checkName(name);
        await this.#ensureUnlocked(interactiveAccess(options));
        const { key, epoch } = await this.#session();
        const record = await this.#findSecret(name);
        this.#assertCurrent(epoch);
        if (!record) return undefined;
        this.#validateNamedRecord(record);
        await this.#authenticateName(record, key, epoch, secretNamePurpose, "Secret");
        let plaintext;
        try {
            plaintext = await decrypt(key, record, `secret:${record.id}`);
            this.#assertCurrent(epoch);
            return JSON.parse(DECODER.decode(plaintext));
        } catch (error) {
            if (epoch !== this.#epoch) throw error;
            throw new Error("Secret cannot be decrypted or is damaged.", { cause: error });
        } finally {
            plaintext?.fill(0);
        }
    }

    async #getSecretInfo(name) {
        // Retrieve decrypted metadata for one named secret.
        checkName(name);
        const { key, epoch } = await this.#session();
        const record = await this.#findSecret(name);
        this.#assertCurrent(epoch);
        if (!record) return undefined;
        const info = await this.#secretInfo(record, key, epoch);
        this.#assertCurrent(epoch);
        return info;
    }

    async #listSecrets() {
        // List decrypted metadata for every stored secret.
        const { key, epoch } = await this.#session();
        const records = await this.#request(SECRET_STORE, "readonly", store => store.getAll());
        this.#assertCurrent(epoch);
        const items = await Promise.all(records.map(record => this.#secretInfo(record, key, epoch)));
        this.#assertCurrent(epoch);
        return items.sort((left, right) => left.name.localeCompare(right.name));
    }

    async #renameSecret(oldName, newName) {
        // Rename a secret while preserving its storage identity.
        checkName(oldName);
        checkName(newName);
        const { key, epoch } = await this.#session();
        const record = await this.#findSecret(oldName);
        this.#assertCurrent(epoch);
        if (!record) throw new Error(`Secret '${oldName}' was not found.`);
        this.#validateNamedRecord(record);
        await this.#authenticateName(record, key, epoch, secretNamePurpose, "Secret");
        if (oldName === newName) return;
        const authenticatedName = await encryptName(key, newName, secretNamePurpose(record));
        this.#assertCurrent(epoch);

        // Commit the new index value and its authentication field together.
        await this.#saveIndexedName(newName, () => this.#writeRecord(SECRET_STORE, store => store.index(NAME_INDEX).get(oldName), (store, current) => {
            this.#assertCurrent(epoch);
            this.#assertNamedSnapshot(current, record, secretNamePurpose, "Secret");
            this.#validateNamedRecord(current);
            return store.put({...current, name:newName, authenticatedName, ...this.#nextNamedRevision(current, "Secret")});
        }), "secret");
        this.#assertCurrent(epoch);
        this.#notifyChanged("secret", "saved");
    }

    async #removeSecret(name) {
        // Delete one named secret from the vault.
        checkName(name);
        const { key, epoch } = await this.#session();
        const record = await this.#findSecret(name);
        this.#assertCurrent(epoch);
        if (record) {
            this.#validateNamedRecord(record);
            await this.#authenticateName(record, key, epoch, secretNamePurpose, "Secret");
            await this.#deleteNamedRecord(SECRET_STORE, record, secretNamePurpose, epoch, "Secret");
        }
        this.#assertCurrent(epoch);
        this.#notifyChanged("secret", "removed");
    }

    async #createKey(name, options = {}) {
        // Check the requested identity and key parameters before generating anything.
        checkName(name, "Key");
        const { label, description } = namedMetadata(options, "Key", KEY_PARAMETER_FIELDS);
        const parameters = keyParameters(options, true);
        const { key, epoch } = await this.#keySession();
        const existing = await this.#keyId(name);
        this.#assertCurrent(epoch);
        if (existing !== undefined) throw new Error(`A key named '${name}' already exists.`);
        const record = { id:newRecordId(), name, version:FORMAT_VERSION, ...parameters };

        // Export the public identity, then encrypt and clear the temporary PKCS#8 bytes.
        let publicKey, privateKey;
        let privateBytes;
        try {
            ({ publicKey, privateKey } = await generateSigningKey(parameters));
            this.#assertCurrent(epoch);
            const spki = await crypto.subtle.exportKey("spki", publicKey);
            this.#assertCurrent(epoch);
            record.publicKey = base64Encode(spki);
            record.fingerprint = await sha256Hex(spki);
            this.#assertCurrent(epoch);
            privateBytes = new Uint8Array(await crypto.subtle.exportKey("pkcs8", privateKey));
            privateKey = null;
            this.#assertCurrent(epoch);
            record.privateKey = await encrypt(key, privateBytes, keyPurpose(record, "private"));
            this.#assertCurrent(epoch);
        } catch (error) {
            this.#assertCurrent(epoch);
            throw error;
        } finally {
            privateKey = null;
            privateBytes?.fill(0);
        }

        // Commit the complete encrypted record using the unique name index.
        const [fields, authenticatedName] = await Promise.all([
            this.#encryptKeyMetadata(key, record, { label, description, labelProvided:true, descriptionProvided:true }),
            encryptName(key, name, keyNamePurpose(record))
        ]);
        Object.assign(record, fields, {authenticatedName});
        this.#assertCurrent(epoch);
        if (record.label === undefined) delete record.label;
        record.createdAt = record.modifiedAt = new Date().toISOString();
        record.revision = 1;
        await this.#saveIndexedName(name, () => this.#request(KEY_STORE, "readwrite", store => store.add(record)));
        this.#notifyChanged("key", "saved");
        this.#assertCurrent(epoch);
        return this.#keyInfo(record, parameters, label, description);
    }

    async #hasKey(name) {
        // Check the name index without reading or decrypting a Key record.
        checkName(name, "Key");
        await this.#ready;
        return await this.#keyId(name) !== undefined;
    }

    async #getKeyInfo(name) {
        // Read a single Key's public and descriptive metadata in the current session.
        checkName(name, "Key");
        const { key, epoch } = await this.#keySession();
        const record = await this.#findKey(name);
        this.#assertCurrent(epoch);
        if (!record) return undefined;
        const info = await this.#readKeyInfo(record, key, epoch);
        this.#assertCurrent(epoch);
        return info;
    }

    async #listKeys() {
        // Read metadata for all Keys and sort using the same ordering as Secrets.
        const { key, epoch } = await this.#keySession();
        const records = await this.#request(KEY_STORE, "readonly", store => store.getAll());
        this.#assertCurrent(epoch);
        const items = await Promise.all(records.map(record => this.#readKeyInfo(record, key, epoch)));
        this.#assertCurrent(epoch);
        return items.sort((left, right) => left.name.localeCompare(right.name));
    }

    async #updateKey(name, options) {
        // Encrypt only the supplied fields for the selected immutable identity.
        checkName(name, "Key");
        if (options === undefined) throw new TypeError("Key metadata must be an object.");
        const metadata = namedMetadata(options, "Key");
        const { key, epoch } = await this.#keySession();
        const record = await this.#findKey(name);
        this.#assertCurrent(epoch);
        if (!record) throw new Error(`Key '${name}' was not found.`);
        await this.#authenticateKeyName(record, key, epoch);
        if (!metadata.labelProvided && !metadata.descriptionProvided) return;
        await this.#readKeyMetadata(record, key, epoch, ["description"]);
        const fields = await this.#encryptKeyMetadata(key, record, metadata);
        this.#assertCurrent(epoch);

        // Merge with the current revision so independent concurrent edits are preserved.
        await this.#writeRecord(KEY_STORE, store => store.index(NAME_INDEX).get(name), (store, current) => {
            this.#assertCurrent(epoch);
            this.#assertNamedSnapshot(current, record, keyNamePurpose, "Key");
            this.#validateKeyRecord(current);
            const updated = {...current, ...fields, ...this.#nextNamedRevision(current, "Key")};
            if (updated.label === undefined) delete updated.label;
            return store.put(updated);
        });
        this.#notifyChanged("key", "saved");
        this.#assertCurrent(epoch);
    }

    async #renameKey(oldName, newName) {
        // Authenticate the selected identity before changing its name.
        checkName(oldName, "Key");
        checkName(newName, "Key");
        const { key, epoch } = await this.#keySession();
        const record = await this.#findKey(oldName);
        this.#assertCurrent(epoch);
        if (!record) throw new Error(`Key '${oldName}' was not found.`);
        await this.#authenticateKeyName(record, key, epoch);
        if (oldName === newName) return;
        await this.#readKeyMetadata(record, key, epoch, ["description"]);
        const authenticatedName = await encryptName(key, newName, keyNamePurpose(record));
        this.#assertCurrent(epoch);

        // Preserve the key pair and reject a name collision in the write transaction.
        await this.#saveIndexedName(newName, () => this.#writeRecord(KEY_STORE, store => store.index(NAME_INDEX).get(oldName), (store, current) => {
            this.#assertCurrent(epoch);
            this.#assertNamedSnapshot(current, record, keyNamePurpose, "Key");
            this.#validateKeyRecord(current);
            return store.put({...current, name:newName, authenticatedName, ...this.#nextNamedRevision(current, "Key")});
        }));
        this.#notifyChanged("key", "saved");
        this.#assertCurrent(epoch);
    }

    async #deleteKey(name) {
        // Delete the complete record, including its encrypted PKCS#8.
        checkName(name, "Key");
        const { key, epoch } = await this.#keySession();
        const record = await this.#findKey(name);
        this.#assertCurrent(epoch);
        if (!record) return;
        await this.#authenticateKeyName(record, key, epoch);
        await this.#deleteNamedRecord(KEY_STORE, record, keyNamePurpose, epoch, "Key");
        this.#notifyChanged("key", "removed");
        this.#assertCurrent(epoch);
    }

    async #signKey(name, data) {
        // Snapshot the data before resolving the authenticated Key in the active session.
        checkName(name, "Key");
        const message = copySigningBytes(data, "data");
        const {key, epoch} = await this.#keySession();
        const record = await this.#findKey(name);
        this.#assertCurrent(epoch);
        if (!record) throw new Error(`Key '${name}' was not found.`);
        const parameters = await this.#authenticateKeyName(record, key, epoch);
        this.#assertCurrent(epoch);
        const {keyAlgorithm, operation} = keySigningAlgorithms(parameters);

        // Import a signing-only handle and clear the decrypted PKCS#8 as soon as import finishes.
        let privateBytes, privateKey;
        try {
            privateBytes = await decrypt(key, record.privateKey, keyPurpose(record, "private"));
            this.#assertCurrent(epoch);
            privateKey = await crypto.subtle.importKey("pkcs8", privateBytes, keyAlgorithm, false, ["sign"]);
        } finally {
            privateBytes?.fill(0);
        }
        this.#assertCurrent(epoch);

        // Return the native signature only while the same session and named identity are current.
        const signature = await crypto.subtle.sign(operation, privateKey, message);
        this.#assertCurrent(epoch);
        const current = await this.#findKey(name);
        this.#assertCurrent(epoch);
        this.#assertNamedSnapshot(current, record, keyNamePurpose, "Key");
        return signature;
    }

    async #verifyKey(name, data, signature) {
        // Snapshot both inputs before resolving the authenticated Key in the active session.
        checkName(name, "Key");
        const message = copySigningBytes(data, "data");
        const signatureBytes = copySigningBytes(signature, "signature");
        const {key, epoch} = await this.#keySession();
        const record = await this.#findKey(name);
        this.#assertCurrent(epoch);
        if (!record) throw new Error(`Key '${name}' was not found.`);
        const parameters = await this.#authenticateKeyName(record, key, epoch);
        this.#assertCurrent(epoch);

        // Import only the authenticated public key and verify the native signature.
        const {keyAlgorithm, operation} = keySigningAlgorithms(parameters);
        const spki = Uint8Array.from(atob(record.publicKey), character => character.charCodeAt(0));
        const publicKey = await crypto.subtle.importKey("spki", spki, keyAlgorithm, false, ["verify"]);
        this.#assertCurrent(epoch);
        const valid = await crypto.subtle.verify(operation, publicKey, signatureBytes, message);

        // Guard either verification result against a stale session or named identity.
        this.#assertCurrent(epoch);
        const current = await this.#findKey(name);
        this.#assertCurrent(epoch);
        this.#assertNamedSnapshot(current, record, keyNamePurpose, "Key");
        return valid;
    }

    async #importCertificate(name, data, options) {
        // Validate the selected metadata and copy the exact byte range before yielding.
        checkName(name, "Certificate");
        const metadata = namedMetadata(options, "Certificate", CERTIFICATE_IMPORT_FIELDS);
        if (!options || !CERTIFICATE_IMPORT_FIELDS.every(field => Object.hasOwn(options, field))) {
            throw new TypeError("Certificate type, format, and original filename are required.");
        }
        const { type, format, fileName } = options;
        if (!isCertificateFormat(type, format)) throw new TypeError("Invalid certificate type and format combination.");
        checkCertificateFileName(fileName);
        const source = bytes(data);
        if (!source?.length || source.length > MAX_CERTIFICATE_SIZE) {
            throw new RangeError("Certificate data must be binary and between 1 byte and 10 MiB.");
        }
        const plaintext = source.slice();
        let key, epoch, record;
        try {
            // Encrypt the original bytes with authenticated file identity.
            ({ key, epoch } = await this.#session());
            this.#assertCurrent(epoch);
            const fingerprint = await sha256Hex(plaintext);
            this.#assertCurrent(epoch);
            record = {id:newRecordId(), name, version:FORMAT_VERSION, type, format, size:plaintext.length, fingerprint};
            record.data = await encrypt(key, plaintext, certificatePurpose(record, "data"));
            this.#assertCurrent(epoch);
        } finally {
            plaintext.fill(0);
        }

        // Store the file and independently encrypted metadata in one unique-index write.
        const {label, description} = metadata;
        [record.fileName, record.label, record.description, record.authenticatedName] = await Promise.all([
            ...Object.entries({fileName, label, description}).map(([field, value]) => encryptText(key, value, certificatePurpose(record, field))),
            encryptName(key, name, certificateNamePurpose(record))
        ]);
        this.#assertCurrent(epoch);
        record.createdAt = record.modifiedAt = new Date().toISOString();
        record.revision = 1;
        const checkSession = () => this.#assertCurrent(epoch);
        await this.#saveIndexedName(name, () => this.#writeRecord(
            CERTIFICATE_STORE, store => store.index(NAME_INDEX).getKey(name), (store, existing) => {
                checkSession();
                if (existing !== undefined) throw new DOMException("Duplicate certificate name.", "ConstraintError");
                return store.add(record);
            }, checkSession), "certificate");
        this.#notifyChanged("certificate", "saved");
        this.#assertCurrent(epoch);
        return this.#certificateInfo(record, [fileName, label, description]);
    }

    async #hasCertificate(name) {
        // Read only the indexed primary key, including while locked.
        checkName(name, "Certificate");
        await this.#ready;
        return await this.#request(CERTIFICATE_STORE, "readonly", store => store.index(NAME_INDEX).getKey(name)) !== undefined;
    }

    async #getCertificateInfo(name) {
        // Read one certificate's metadata without decrypting the file.
        checkName(name, "Certificate");
        const { key, epoch } = await this.#session();
        const record = await this.#findCertificate(name);
        this.#assertCurrent(epoch);
        if (!record) return undefined;
        const fields = await this.#readCertificateInfoFields(record, key, epoch);
        this.#assertCurrent(epoch);
        return this.#certificateInfo(record, fields);
    }

    async #listCertificates() {
        // Read certificate metadata and sort it by name.
        const { key, epoch } = await this.#session();
        const records = await this.#request(CERTIFICATE_STORE, "readonly", store => store.getAll());
        this.#assertCurrent(epoch);
        const items = await Promise.all(records.map(async record => this.#certificateInfo(record,
            await this.#readCertificateInfoFields(record, key, epoch))));
        this.#assertCurrent(epoch);
        return items.sort((left, right) => left.name.localeCompare(right.name));
    }

    async #updateCertificate(name, options) {
        // Encrypt only the supplied fields, bound to the existing file identity.
        checkName(name, "Certificate");
        if (options === undefined) throw new TypeError("Certificate metadata must be an object.");
        const metadata = namedMetadata(options, "Certificate");
        await this.#changeCertificate(name, !metadata.labelProvided && !metadata.descriptionProvided, async (key, record) => {
            const fields = ["label", "description"].filter(field => metadata[field + "Provided"]);
            return Object.fromEntries(await Promise.all(fields.map(async field =>
                [field, await encryptText(key, metadata[field], certificatePurpose(record, field))])));
        });
    }

    async #renameCertificate(oldName, newName) {
        // Change only the indexed name, its authentication field, and the revision.
        checkName(oldName, "Certificate");
        checkName(newName, "Certificate");
        await this.#saveIndexedName(newName, () => this.#changeCertificate(oldName, oldName === newName, async (key, record) => ({
            name:newName, authenticatedName:await encryptName(key, newName, certificateNamePurpose(record))
        })), "certificate");
    }

    async #removeCertificate(name) {
        // Verify the name without opening the certificate file or other metadata.
        checkName(name, "Certificate");
        const { key, epoch } = await this.#session();
        const record = await this.#findCertificate(name);
        this.#assertCurrent(epoch);
        if (!record) return;
        this.#validateCertificateRecord(record);
        await this.#authenticateName(record, key, epoch, certificateNamePurpose, "Certificate");
        await this.#deleteNamedRecord(CERTIFICATE_STORE, record, certificateNamePurpose, epoch, "Certificate",
            () => this.#assertCurrent(epoch));
        this.#notifyChanged("certificate", "removed");
        this.#assertCurrent(epoch);
    }

    async #exportCertificate(name) {
        // Authenticate the filename and file identity before opening the payload.
        checkName(name, "Certificate");
        const { key, epoch } = await this.#session();
        const record = await this.#findCertificate(name);
        this.#assertCurrent(epoch);
        if (!record) return undefined;
        this.#validateCertificateRecord(record);
        await this.#authenticateName(record, key, epoch, certificateNamePurpose, "Certificate");
        const [fileName] = await this.#readCertificateMetadata(record, key, epoch, ["fileName"]);
        this.#assertCurrent(epoch);
        if (!bytes(record.data?.ciphertext, record.size + 16)) throw new Error("Certificate data size is damaged.");

        // Verify the exact plaintext bytes and clear them if anything prevents disclosure.
        let plaintext;
        try {
            plaintext = await decrypt(key, record.data, certificatePurpose(record, "data"));
            this.#assertCurrent(epoch);
            if (plaintext.length !== record.size || await sha256Hex(plaintext) !== record.fingerprint) {
                throw new Error("Certificate data does not match its stored size or file fingerprint.");
            }
            this.#assertCurrent(epoch);
            const data = plaintext.buffer;
            plaintext = null;
            return {fileName, data};
        } catch (error) {
            this.#assertCurrent(epoch);
            throw error;
        } finally {
            plaintext?.fill(0);
        }
    }

    async #addPasskey(options) {
        // Register a WebAuthn passkey that wraps the vault key.
        const id = checkPasskeyId(options?.id);
        const label = checkLabel(options?.label);
        const description = options?.description === undefined ? "" : checkDescription(options.description);
        const password = checkPassword(options);
        const { epoch } = await this.#session();
        this.#requirePasskeys(true);
        const metadata = await this.#loadMetadata();

        const authenticatedDek = await this.#unwrapWithPassword(password, metadata);
        authenticatedDek.fill(0);
        this.#assertCurrent(epoch);

        // Reject an occupied ID before prompting and exclude enrolled credentials.
        const records = await this.#request(PASSKEY_STORE, "readonly", store => store.getAll());
        this.#assertCurrent(epoch);
        if (records.some(record => record.id === id)) throw new Error(`Passkey ID '${id}' is already in use.`);
        const existing = records.map(validatePasskey);
        const prfSalt = randomBytes(32);
        let credential;
        try {
            credential = await navigator.credentials.create({
                publicKey: {
                    challenge: randomBytes(32),
                    rp: { name: "XShell" },
                    user: {
                        id: bytes(metadata.user.id, 32),
                        name: metadata.user.name,
                        displayName: metadata.user.displayName
                    },
                    pubKeyCredParams: [
                        { type: "public-key", alg: -7 },
                        { type: "public-key", alg: -257 }
                    ],
                    timeout: 60_000,
                    attestation: "none",
                    authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
                    excludeCredentials: existing.map(record => ({ type: "public-key", id: base64urlDecode(record.credentialId) })),
                    extensions: { prf: { eval: { first: prfSalt } } }
                }
            });
        } catch (error) {
            throw passkeyError(error, "registration");
        }
        this.#assertCurrent(epoch);

        // Confirm PRF support and obtain an evaluation from the newly created credential.
        const credentialId = getCredentialId(credential);
        if (existing.some(record => record.credentialId === credentialId)) {
            throw new Error("This passkey is already registered for the local vault.");
        }
        const registrationPrf = credential.getClientExtensionResults?.()?.prf;
        if (registrationPrf?.enabled !== true) {
            throw new Error("The new passkey does not support the WebAuthn PRF extension.");
        }

        let prfOutput = registrationPrf.results?.first;
        if (!prfOutput) {
            let assertion;
            try {
                assertion = await navigator.credentials.get({
                    publicKey: {
                        challenge: randomBytes(32),
                        allowCredentials: [{ type: "public-key", id: base64urlDecode(credentialId) }],
                        userVerification: "required",
                        timeout: 60_000,
                        extensions: { prf: { eval: { first: prfSalt } } }
                    }
                });
            } catch (error) {
                throw passkeyError(error, "authentication");
            }
            this.#assertCurrent(epoch);
            if (getCredentialId(assertion) !== credentialId) {
                throw new Error("WebAuthn returned a different credential while confirming PRF support.");
            }
            prfOutput = assertion.getClientExtensionResults?.()?.prf?.results?.first;
        }
        if (!prfOutput) throw new Error("The new passkey did not return a WebAuthn PRF result.");

        // Wrap the DEK using the same credential identity for key derivation and authentication.
        const passkeyKey = await derivePasskeyKey(prfOutput, metadata, credentialId);
        this.#assertCurrent(epoch);
        const rawDek = await this.#unwrapWithPassword(password, metadata);
        let wrappedDek;
        try {
            this.#assertCurrent(epoch);
            wrappedDek = await encrypt(passkeyKey, rawDek, `wrapped-dek:passkey:${metadata.vaultId}:${credentialId}`);
        } finally {
            rawDek.fill(0);
        }
        this.#assertCurrent(epoch);

        const record = {
            id,
            credentialId,
            version: FORMAT_VERSION,
            label,
            description,
            prfSalt,
            wrappedDek,
            createdAt: new Date().toISOString()
        };
        // Check both identities and insert atomically across concurrent registrations.
        await this.#writeRecord(PASSKEY_STORE, store => store.getAll(), (store, current) => {
            this.#assertCurrent(epoch);
            if (current.some(item => item.id === id)) throw new Error(`Passkey ID '${id}' is already in use.`);
            if (current.some(item => item.credentialId === credentialId)) {
                throw new Error("This passkey is already registered for the local vault.");
            }
            return store.add(record);
        });
        this.#assertCurrent(epoch);
        this.#notifyChanged("passkey", "saved");
        return { id, label, description, createdAt: record.createdAt };
    }

    async #listPasskeys() {
        // List non-sensitive metadata for registered passkeys.
        await this.#ready;
        if (!this.#metadata) return [];
        validateMetadata(this.#metadata);
        const records = await this.#loadPasskeys();
        return records
            .map(({ id, label, description, createdAt }) => ({ id, label, description, createdAt }))
            .sort((left, right) => left.createdAt.localeCompare(right.createdAt));
    }

    async #updatePasskey(id, options) {
        // Validate the editable metadata without accepting identity or cryptographic fields.
        checkPasskeyId(id);
        if (!options || typeof options !== "object" || Array.isArray(options)) {
            throw new TypeError("Passkey metadata must be an object.");
        }
        const fields = Object.keys(options);
        if (!fields.length || fields.some(key => key !== "label" && key !== "description")) {
            throw new TypeError("Passkey metadata must contain only a label, a description, or both.");
        }
        const metadata = {};
        if (Object.hasOwn(options, "label")) metadata.label = checkLabel(options.label);
        if (Object.hasOwn(options, "description")) metadata.description = checkDescription(options.description);

        // Keep omitted metadata and immutable fields from the current registration.
        const { epoch } = await this.#session();
        this.#assertCurrent(epoch);
        await this.#writeRecord(PASSKEY_STORE, store => store.get(id), (store, existing) => {
            this.#assertCurrent(epoch);
            if (!existing) throw new Error("The selected passkey is not registered in this local vault.");
            return store.put({ ...validatePasskey(existing), ...metadata });
        });
        this.#assertCurrent(epoch);
        this.#notifyChanged("passkey", "saved");
    }

    async #removePasskey(id) {
        // Remove a registered passkey from the vault.
        checkPasskeyId(id);
        const { epoch } = await this.#session();
        this.#assertCurrent(epoch);
        await this.#writeRecord(PASSKEY_STORE, store => store.get(id), (store, existing) => {
            this.#assertCurrent(epoch);
            if (!existing) return;
            validatePasskey(existing);
            return store.delete(id);
        });
        this.#assertCurrent(epoch);
        this.#notifyChanged("passkey", "removed");
    }

    #validateNamedRecord(record, kind = "Secret") {
        // Validate the UUID-backed record shape before using encrypted fields.
        if (!record || record.version !== FORMAT_VERSION) throw new Error(`${kind} uses an unsupported encrypted format.`);
        if (typeof record.id !== "string" || !UUID_PATTERN.test(record.id) || typeof record.name !== "string" || !record.name.trim() ||
            typeof record.createdAt !== "string" || typeof record.modifiedAt !== "string" || !record.description) {
            throw new Error(`${kind} identity metadata is damaged.`);
        }
        recordRevision(record, kind);
        return record;
    }

    async #secretInfo(record, key, epoch) {
        // Authenticate the index entry and decrypt metadata for inspection.
        this.#validateNamedRecord(record);
        await this.#authenticateName(record, key, epoch, secretNamePurpose, "Secret");
        let description;
        let customLabel = "";
        let descriptionPlaintext;
        let labelPlaintext;
        try {
            descriptionPlaintext = await decrypt(key, record.description, `secret-description:${record.id}`);
            this.#assertCurrent(epoch);
            description = DECODER.decode(descriptionPlaintext);
        } catch (error) {
            if (epoch !== this.#epoch) throw error;
            throw new Error("Secret description cannot be decrypted or is damaged.", { cause: error });
        } finally {
            descriptionPlaintext?.fill(0);
        }
        if (record.label !== undefined) {
            try {
                labelPlaintext = await decrypt(key, record.label, `secret-label:${record.id}`);
                this.#assertCurrent(epoch);
                customLabel = DECODER.decode(labelPlaintext);
            } catch (error) {
                if (epoch !== this.#epoch) throw error;
                throw new Error("Secret label cannot be decrypted or is damaged.", { cause: error });
            } finally {
                labelPlaintext?.fill(0);
            }
        }
        return {
            id: record.id,
            name: record.name,
            label: customLabel,
            description,
            createdAt: record.createdAt,
            modifiedAt: record.modifiedAt,
            revision: recordRevision(record)
        };
    }

    #findSecret(name) {
        // Resolve the exact case-sensitive name through the unique index.
        return this.#request(SECRET_STORE, "readonly", store => store.index(NAME_INDEX).get(name));
    }

    async #authenticateName(record, key, epoch, purpose, kind) {
        // Authenticate the exact indexed name before relying on its identity.
        try {
            const name = await decryptText(key, record.authenticatedName, purpose(record));
            if (name !== JSON.stringify(record.name)) throw new Error("Indexed name does not match.");
        } catch (error) {
            this.#assertCurrent(epoch);
            throw new Error(`${kind} authenticated name cannot be decrypted or is damaged.`, {cause:error});
        }
        this.#assertCurrent(epoch);
    }

    #assertNamedSnapshot(current, verified, purpose, kind) {
        // Reject replacement or rename while allowing independently committed metadata changes.
        if (!current || current.id !== verified.id || current.name !== verified.name || current.version !== verified.version ||
            current.createdAt !== verified.createdAt || purpose(current) !== purpose(verified) ||
            !sameBytes(verified.authenticatedName.iv, current.authenticatedName?.iv) ||
            !sameBytes(verified.authenticatedName.ciphertext, current.authenticatedName?.ciphertext)) {
            throw new Error(`${kind} '${verified.name}' changed during the operation.`);
        }
    }

    #nextNamedRevision(record, kind) {
        // Advance the persisted revision using the current record in the transaction.
        const revision = recordRevision(record, kind);
        if (revision === Number.MAX_SAFE_INTEGER) throw new RangeError(`${kind} revision cannot exceed the maximum safe integer.`);
        return {modifiedAt:new Date().toISOString(), revision:revision + 1};
    }

    #deleteNamedRecord(storeName, record, purpose, epoch, kind, checkCommit) {
        // Delete only the identity whose name was authenticated before this transaction.
        return this.#writeRecord(storeName, store => store.index(NAME_INDEX).get(record.name), (store, current) => {
            this.#assertCurrent(epoch);
            this.#assertNamedSnapshot(current, record, purpose, kind);
            return store.delete(current.id);
        }, checkCommit);
    }

    async #keySession() {
        // Apply the shared vault session policy before accessing the Keys collection.
        const session = await this.#session();
        this.#assertCurrent(session.epoch);
        return session;
    }

    #keyId(name) {
        // Read only the indexed primary key for existence checks.
        return this.#request(KEY_STORE, "readonly", store => store.index(NAME_INDEX).getKey(name));
    }

    #findKey(name) {
        return this.#request(KEY_STORE, "readonly", store => store.index(NAME_INDEX).get(name));
    }

    async #saveIndexedName(name, write, kind = "key") {
        // Translate unique-index conflicts after the write transaction fails.
        try { await write(); }
        catch (error) {
            if (error?.name === "ConstraintError") throw new Error(`A ${kind} named '${name}' already exists.`, { cause:error });
            throw error;
        }
    }

    async #encryptKeyMetadata(key, record, metadata) {
        // Distinguish omitted fields from a cleared label or description.
        const [label, description] = await Promise.all([
            metadata.labelProvided && metadata.label ? encryptText(key, metadata.label, keyPurpose(record, "label")) : undefined,
            metadata.descriptionProvided ? encryptText(key, metadata.description, keyPurpose(record, "description")) : undefined
        ]);
        const fields = {};
        if (metadata.labelProvided) fields.label = label;
        if (metadata.descriptionProvided) fields.description = description;
        return fields;
    }

    #keyInfo(record, parameters, label, description) {
        // Project only contract fields and return a fresh usages array.
        const { id, name, publicKey, fingerprint, createdAt, modifiedAt, revision } = record;
        return { id, name, label, description, ...parameters, usages:[...KEY_USAGES], publicKey, fingerprint, createdAt, modifiedAt, revision };
    }

    #validateKeyRecord(record) {
        // Require an explicit supported identity before using any persisted value as AAD.
        this.#validateNamedRecord(record, "Key");
        if (typeof record.publicKey !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/u.test(record.publicKey) ||
            typeof record.fingerprint !== "string" || !/^[0-9a-f]{64}$/u.test(record.fingerprint)) {
            throw new Error("Key public metadata is damaged.");
        }
        try { return keyParameters(record); }
        catch (error) { throw new Error("Key algorithm parameters are damaged.", { cause:error }); }
    }

    async #authenticateKeyName(record, key, epoch) {
        // Validate the public key identity bound to the indexed name.
        const parameters = this.#validateKeyRecord(record);
        await this.#authenticateName(record, key, epoch, keyNamePurpose, "Key");
        return parameters;
    }

    async #readKeyMetadata(record, key, epoch, fields) {
        // Authenticate and decrypt the requested descriptive fields in the current session.
        let values;
        try {
            values = await Promise.all(fields.map(field =>
                field === "label" && record.label === undefined ? "" : decryptText(key, record[field], keyPurpose(record, field))));
        } catch (error) {
            this.#assertCurrent(epoch);
            throw new Error("Key metadata cannot be decrypted or is damaged.", { cause:error });
        }
        this.#assertCurrent(epoch);
        return values;
    }

    async #readKeyInfo(record, key, epoch) {
        // Return only public identity and descriptive metadata.
        const parameters = await this.#authenticateKeyName(record, key, epoch);
        const [label, description] = await this.#readKeyMetadata(record, key, epoch, ["label", "description"]);
        this.#assertCurrent(epoch);
        return this.#keyInfo(record, parameters, label, description);
    }

    #findCertificate(name) {
        // Look up a certificate by its case-sensitive indexed name.
        return this.#request(CERTIFICATE_STORE, "readonly", store => store.index(NAME_INDEX).get(name));
    }

    #validateCertificateRecord(record) {
        // Validate persisted fields before incorporating them into authenticated data.
        this.#validateNamedRecord(record, "Certificate");
        if (!isCertificateFormat(record.type, record.format) || !Number.isSafeInteger(record.size) ||
            record.size < 1 || record.size > MAX_CERTIFICATE_SIZE ||
            typeof record.fingerprint !== "string" || !/^[0-9a-f]{64}$/u.test(record.fingerprint)) {
            throw new Error("Certificate file identity is damaged.");
        }
    }

    async #readCertificateMetadata(record, key, epoch, fields) {
        // Authenticate the selected metadata independently of the payload.
        try {
            const values = await Promise.all(fields.map(field => decryptText(key, record[field], certificatePurpose(record, field))));
            this.#assertCurrent(epoch);
            if (fields[0] === "fileName") checkCertificateFileName(values[0]);
            return values;
        } catch (error) {
            this.#assertCurrent(epoch);
            throw new Error("Certificate metadata cannot be decrypted or is damaged.", { cause:error });
        }
    }

    async #readCertificateInfoFields(record, key, epoch) {
        // Authenticate the selected name before reading the descriptive fields.
        this.#validateCertificateRecord(record);
        await this.#authenticateName(record, key, epoch, certificateNamePurpose, "Certificate");
        return this.#readCertificateMetadata(record, key, epoch, ["fileName", "label", "description"]);
    }

    #certificateInfo(record, [fileName, label, description]) {
        // Project metadata without exposing internal encrypted fields.
        const {id, name, type, format, size, fingerprint, createdAt, modifiedAt, revision} = record;
        return {id, name, label, description, type, format, fileName, size, fingerprint, createdAt, modifiedAt, revision};
    }

    async #changeCertificate(name, unchanged, change) {
        // Verify the indexed name and mandatory filename before editing.
        const { key, epoch } = await this.#session();
        const record = await this.#findCertificate(name);
        this.#assertCurrent(epoch);
        if (!record) throw new Error(`Certificate '${name}' was not found.`);
        this.#validateCertificateRecord(record);
        await this.#authenticateName(record, key, epoch, certificateNamePurpose, "Certificate");
        if (unchanged) return;
        await this.#readCertificateMetadata(record, key, epoch, ["fileName"]);
        this.#assertCurrent(epoch);
        const fields = await change(key, record);
        this.#assertCurrent(epoch);
        const checkSession = () => this.#assertCurrent(epoch);

        // Merge with the current revision so independent concurrent edits are preserved.
        await this.#writeRecord(CERTIFICATE_STORE, store => store.index(NAME_INDEX).get(name), (store, current) => {
            checkSession();
            this.#assertNamedSnapshot(current, record, certificateNamePurpose, "Certificate");
            this.#validateCertificateRecord(current);
            return store.put({...current, ...fields, ...this.#nextNamedRevision(current, "Certificate")});
        }, checkSession);
        this.#notifyChanged("certificate", "saved");
        this.#assertCurrent(epoch);
    }

    async #loadPasskeys() {
        // Validate registrations before exposing metadata or using credentials.
        const records = await this.#request(PASSKEY_STORE, "readonly", store => store.getAll());
        return records.map(validatePasskey);
    }

    #writeRecord(name, read, write, checkCommit) {
        // Read and write a record in a single transaction that can be aborted when the vault locks.
        return new Promise((resolve, reject) => {
            let transaction;
            let failure;
            try {
                transaction = this.#database.transaction(name, "readwrite");
                this.#writeTransactions.add(transaction);
                const cleanup = () => this.#writeTransactions.delete(transaction);
                transaction.oncomplete = () => { cleanup(); resolve(); };
                transaction.onabort = () => { cleanup(); reject(failure || transaction.error || new Error("IndexedDB transaction aborted.")); };
                transaction.onerror = () => { cleanup(); reject(failure || transaction.error || new Error("IndexedDB transaction failed.")); };
                const store = transaction.objectStore(name);
                const request = read(store);
                request.onsuccess = () => {
                    try {
                        const result = write(store, request.result);
                        if (!result) return;
                        if (checkCommit) result.onsuccess = () => {
                            // Recheck expiry while a successful write can still be aborted.
                            try { checkCommit(); }
                            catch (error) {
                                failure = error;
                                try { transaction.abort(); } catch { /* The transaction might already be inactive. */ }
                            }
                        };
                        result.onerror = () => {
                            failure = result.error;
                            try { transaction.abort(); } catch { /* The transaction might already be inactive. */ }
                        };
                    } catch (error) {
                        failure = error;
                        try { transaction.abort(); } catch { /* The transaction might already be inactive. */ }
                    }
                };
                request.onerror = () => {
                    failure = request.error;
                    try { transaction.abort(); } catch { /* The transaction might already be inactive. */ }
                };
            } catch (error) {
                if (transaction) this.#writeTransactions.delete(transaction);
                try { transaction?.abort(); } catch { /* The transaction might already be inactive. */ }
                reject(error);
            }
        });
    }

    async #activate(rawDek, metadata, rememberMinutes, epoch, operation) {
        // Install the decrypted key and optionally persist a remembered session.
        let stored;
        const dek = await importDek(rawDek);
        if (epoch !== this.#epoch) throw new Error(`Vault was locked during ${operation}.`);
        try {
            if (rememberMinutes > 0) stored = await this.#persistSession(rawDek, metadata, rememberMinutes, epoch);
            else await this.#revokeRememberedSession();
            this.#assertCurrent(epoch, false);
            if (stored) {
                this.#assertStoredSession(stored);
                validateSessionMetadata(stored.record, metadata, this.#options);
            }
            this.#metadata = metadata;
            this.#startSession(dek, stored);
        } catch (error) {
            if (stored) {
                if (epoch === this.#epoch && this.#key) this.lock();
                await this.#discardStoredSession(stored);
            }
            if (epoch !== this.#epoch) throw new Error(`Vault was locked during ${operation}.`, { cause: error });
            throw error;
        }
    }

    async #persistSession(rawDek, metadata, rememberMinutes, epoch) {
        // Wrap and persist the DEK separately from the non-extractable wrapping key.
        if (!globalThis.sessionStorage) throw new Error("Remembered Vault sessions require sessionStorage.");
        const sessionId = base64urlEncode(randomBytes(16));
        const now = Date.now();
        const createdAt = new Date(now).toISOString();
        const expiresAt = new Date(now + rememberMinutes * 60_000).toISOString();
        const { vaultId } = metadata;
        const record = { version: SESSION_FORMAT_VERSION, sessionId, vaultId, createdAt, expiresAt };
        const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
        this.#assertCurrent(epoch, false);
        const wrappedDek = await encrypt(key, rawDek, sessionPurpose(record));
        record.wrappedDek = { iv: base64urlEncode(wrappedDek.iv), ciphertext: base64urlEncode(wrappedDek.ciphertext) };
        let previous, stored;
        try {
            this.#assertCurrent(epoch, false);
            await this.#request(SESSION_STORE, "readwrite", store => store.add({ id:sessionId, key, vaultId, createdAt, expiresAt }));
            record.lastActivityAt = Date.now();
            stored = {record, value:JSON.stringify(record)};
            this.#assertCurrent(epoch, false);
            previous = this.#readStoredSession()?.record?.sessionId;
            this.#storeSessionValue(stored.value);
        } catch (error) {
            await this.#discardStoredSession(stored);
            throw new Error("Remembered Vault session could not be persisted.", { cause: error });
        }
        if (previous !== sessionId) this.#deleteSessionRecordWhenReady(previous);
        return stored;
    }

    async #restore(epoch) {
        // Match the database record to the authenticated tab-local wrapping context.
        const stored = this.#readStoredSession();
        if (!stored) return { restored: false, status: this.#status, sessionExpiresAt: null, reason: "not-found" };
        const { record } = stored;
        try {
            validateMetadata(this.#metadata);
            validateSessionMetadata(record, this.#metadata, this.#options);
            const wrapping = await this.#request(SESSION_STORE, "readonly", store => store.get(record.sessionId));
            if (!validSessionRecord(wrapping, record.vaultId, Date.now()) || wrapping.id !== record.sessionId ||
                wrapping.createdAt !== record.createdAt || wrapping.expiresAt !== record.expiresAt) {
                throw new Error("Remembered Vault session key is missing or invalid.");
            }
            const rawDek = await decrypt(wrapping.key, {
                iv: sessionBytes(record.wrappedDek.iv, 12),
                ciphertext: sessionBytes(record.wrappedDek.ciphertext, 48)
            }, sessionPurpose(record));
            let dek;
            try {
                dek = await importDek(rawDek);
            } finally {
                rawDek.fill(0);
            }

            // Recheck storage ownership and both deadlines after asynchronous key import.
            this.#assertCurrent(epoch, false);
            this.#assertStoredSession(stored);
            validateSessionMetadata(record, this.#metadata, this.#options);
            this.#startSession(dek, stored);
            return { restored: true, status: this.#status, sessionExpiresAt: this.#sessionExpiresAt };
        } catch (error) {
            await this.#discardStoredSession(stored);
            if (epoch !== this.#epoch) {
                return { restored: false, status: this.#status, sessionExpiresAt: this.#sessionExpiresAt, reason: "interrupted" };
            }
            if (this.#key) this.lock();
            else this.#setStatus(this.#metadata ? "locked" : "uninitialized");
            return { restored: false, status: this.#status, sessionExpiresAt: null, reason: "invalid" };
        }
    }

    #cleanupSessions() {
        // Inspect vault identity and remove invalid keys in the same transaction.
        return new Promise((resolve, reject) => {
            const transaction = this.#database.transaction([META_STORE, SESSION_STORE], "readwrite");
            const store = transaction.objectStore(SESSION_STORE);
            let metadata;
            transaction.oncomplete = () => resolve(metadata);
            transaction.onabort = () => reject(transaction.error || new Error("Vault session cleanup aborted."));
            const metadataRequest = transaction.objectStore(META_STORE).get(VAULT_ID);
            metadataRequest.onsuccess = () => {
                metadata = metadataRequest.result;
                const sessionsRequest = store.getAll();
                sessionsRequest.onsuccess = () => {
                    const now = Date.now();
                    for (const record of sessionsRequest.result) {
                        if (!validSessionRecord(record, metadata?.vaultId, now)) store.delete(record.id);
                    }
                };
            };
        });
    }

    #readStoredSession() {
        // Retain the exact stored value so cleanup can identify malformed metadata safely.
        let value;
        try { value = globalThis.sessionStorage?.getItem(SESSION_STORAGE_KEY); }
        catch { return null; }
        if (value == null) return null;
        let record;
        try { record = JSON.parse(value); } catch { /* Invalid metadata is discarded during restoration. */ }
        return {value, record};
    }

    #storeSessionValue(value) {
        // Detect blocked or ineffective storage writes.
        sessionStorage.setItem(SESSION_STORAGE_KEY, value);
        if (sessionStorage.getItem(SESSION_STORAGE_KEY) !== value) throw new Error("Remembered Vault session storage could not be verified.");
    }

    #assertStoredSession(stored) {
        // Require the tab-local record that was read or written by this operation.
        if (globalThis.sessionStorage?.getItem(SESSION_STORAGE_KEY) !== stored.value) {
            throw new Error("Remembered Vault session metadata changed.");
        }
    }

    #removeStoredMetadata(sessionId, value) {
        // Remove only the tab-local metadata owned by the session being revoked.
        try {
            const current = this.#readStoredSession();
            if (current && (value !== undefined ? current.value === value : sessionId && current.record?.sessionId === sessionId)) {
                globalThis.sessionStorage.removeItem(SESSION_STORAGE_KEY);
            }
        } catch { this.#warn("Vault: remembered session metadata removal failed"); }
    }

    #clearStoredSession() {
        // Clear this tab's session metadata and queue deletion of its wrapping key.
        const stored = this.#readStoredSession();
        if (!stored) return;
        this.#removeStoredMetadata(stored.record?.sessionId, stored.value);
        this.#deleteSessionRecordWhenReady(stored.record?.sessionId);
    }

    async #revokeRememberedSession() {
        // Revoke remembered access before switching to memory-only access.
        const stored = this.#sessionId ? null : this.#readStoredSession();
        const sessionId = this.#sessionId ?? stored?.record?.sessionId;
        this.#removeStoredMetadata(sessionId, stored?.value);
        try { await this.#deleteSessionRecord(sessionId); }
        catch (error) { throw new Error("Existing remembered Vault session could not be revoked.", { cause: error }); }
    }

    async #discardStoredSession(stored) {
        // Revoke an invalid or superseded remembered session.
        if (!stored) return;
        const sessionId = stored.record?.sessionId;
        this.#removeStoredMetadata(sessionId, stored.value);
        await this.#deleteSessionRecord(sessionId).catch(() => {});
    }

    async #deleteSessionRecord(sessionId) {
        // Make failed revocation observable without disclosing the underlying storage error.
        if (!validSessionId(sessionId)) return;
        try { await this.#request(SESSION_STORE, "readwrite", store => store.delete(sessionId), false); }
        catch (error) {
            this.#warn("Vault: remembered session key deletion failed");
            throw error;
        }
    }

    #deleteSessionRecordWhenReady(sessionId) {
        // Delete a session key immediately or after database startup completes.
        if (!sessionId) return;
        if (this.#database) void this.#deleteSessionRecord(sessionId).catch(() => {});
        else void this.#ready.then(() => this.#deleteSessionRecord(sessionId)).catch(() => {});
    }

    #startSession(dek, stored) {
        // Replace the previous tracking state and listen only for intentional document interaction.
        this.#stopSessionTracking();
        const record = stored?.record;
        this.#key = dek;
        this.#sessionId = record?.sessionId ?? null;
        this.#sessionExpiresAt = record?.expiresAt ?? null;
        this.#storedSessionValue = stored?.value ?? null;
        if (this.#options.idleLockMinutes) {
            this.#lastActivityAt = record ? record.lastActivityAt : Date.now();
            const document = globalThis.document;
            if (document) {
                const types = typeof globalThis.PointerEvent === "function" ? ["keydown", "pointerdown"] : ["keydown", "mousedown", "touchstart"];
                const onActivity = event => this.#recordActivity(event);
                for (const type of types) document.addEventListener(type, onActivity, {capture:true, passive:true});
                this.#removeActivityListeners = () => {
                    for (const type of types) document.removeEventListener(type, onActivity, true);
                };
            }
        }
        this.#scheduleExpiration();
        this.#setStatus("unlocked", true);
    }

    #recordActivity(event) {
        // Ignore synthetic input and lock a session that expired before the interaction.
        if (!event.isTrusted || !this.#key || this.#lockIfExpired()) return;
        const lastActivityAt = Date.now();
        if (lastActivityAt <= this.#lastActivityAt) return;
        if (this.#sessionId) {
            try {
                // Refuse to overwrite any tab metadata that has changed since our last write.
                this.#assertStoredSession({value:this.#storedSessionValue});
                const value = JSON.stringify({...JSON.parse(this.#storedSessionValue), lastActivityAt});
                this.#storeSessionValue(value);
                this.#storedSessionValue = value;
            } catch {
                this.#warn("Vault: remembered session activity persistence failed");
                this.lock();
                return;
            }
        }
        this.#lastActivityAt = lastActivityAt;
    }

    #sessionDeadline() {
        // Keep the public absolute expiry independent of the inactivity deadline.
        const absolute = this.#sessionExpiresAt ? Date.parse(this.#sessionExpiresAt) : Infinity;
        const idle = this.#lastActivityAt === null ? Infinity : this.#lastActivityAt + this.#options.idleLockMinutes * 60_000;
        return Math.min(absolute, idle);
    }

    #lockIfExpired() {
        // Enforce deadlines even when the browser has suspended timers.
        if (this.#sessionDeadline() > Date.now()) return false;
        this.lock();
        return true;
    }

    #scheduleExpiration() {
        // Wake at the earlier deadline, rechecking activity before locking.
        const delay = this.#sessionDeadline() - Date.now();
        if (!Number.isFinite(delay)) return;
        this.#expirationTimer = globalThis.setTimeout(() => {
            this.#expirationTimer = null;
            if (!this.#lockIfExpired()) this.#scheduleExpiration();
        }, Math.min(delay, 2_147_483_647));
        this.#expirationTimer?.unref?.();
    }

    #stopSessionTracking() {
        // Release document listeners and the pending deadline timer.
        this.#removeActivityListeners?.();
        this.#removeActivityListeners = null;
        this.#lastActivityAt = null;
        if (this.#expirationTimer !== null) globalThis.clearTimeout(this.#expirationTimer);
        this.#expirationTimer = null;
    }

    async #unwrapWithPassword(password, metadata) {
        // Unwrap the vault key with the persisted password-derived key.
        const { kdf, wrappedDek } = validateMetadata(metadata).password;
        const key = await derivePasswordKey(password, bytes(kdf.salt, 16), kdf.iterations);
        let rawDek;
        try {
            rawDek = await decrypt(key, wrappedDek, `wrapped-dek:password:${metadata.vaultId}`);
            if (rawDek.length !== 32) throw new Error("Invalid data encryption key length.");
            return rawDek;
        } catch (error) {
            rawDek?.fill(0);
            throw new Error("Invalid master password or damaged Vault.", { cause: error });
        }
    }

    async #loadMetadata() {
        // Load and validate the current vault metadata from IndexedDB.
        const metadata = await this.#request(META_STORE, "readonly", store => store.get(VAULT_ID));
        if (!metadata) {
            this.#metadata = null;
            this.#setStatus("uninitialized");
            throw new Error("Vault is not initialized.");
        }
        validateMetadata(metadata);
        this.#metadata = metadata;
        return metadata;
    }

    async #ensureUnlocked(interactive) {
        // Ensure the vault is unlocked, opening authentication when permitted.
        await this.#ready;
        this.#lockIfExpired();
        if (this.#status === "unlocked" && this.#key) return;
        if (!interactive || this.#options.pageUnlock === null) throw new Error("Vault is locked.");
        if (!this.#dialog || typeof this.#dialog.open !== "function") {
            throw new Error("Vault authentication requires the Dialog service.");
        }

        if (!this.#unlockPromise) {
            const pending = this.#openUnlockDialog();
            this.#unlockPromise = pending;
            void pending.then(
                () => { if (this.#unlockPromise === pending) this.#unlockPromise = null; },
                () => { if (this.#unlockPromise === pending) this.#unlockPromise = null; }
            );
        }

        await this.#unlockPromise;
        this.#lockIfExpired();
        if (this.#status !== "unlocked" || !this.#key) {
            throw new DOMException("Vault access cancelled.", "AbortError");
        }
    }

    async #openUnlockDialog() {
        // Open the configured authentication Page and await its result.
        await this.#dialog.open({
            href: this.#options.pageUnlock,
            context: {}
        });
        if (this.#status !== "unlocked" || !this.#key) {
            throw new DOMException("Vault access cancelled.", "AbortError");
        }
    }

    async #session() {
        // Return the active key and epoch for a guarded operation.
        await this.#ready;
        this.#lockIfExpired();
        if (this.#status !== "unlocked" || !this.#key) throw new Error("Vault is locked.");
        return { key: this.#key, epoch: this.#epoch };
    }

    #assertCurrent(epoch, requireKey = true) {
        // Reject work that was invalidated by locking or a newer operation.
        if (requireKey && epoch === this.#epoch) this.#lockIfExpired();
        if (epoch !== this.#epoch || (requireKey && !this.#key)) {
            throw new Error("Vault was locked during the operation.");
        }
    }

    #requirePasskeys(registration = false) {
        // Verify secure-context and WebAuthn support before passkey use.
        if (globalThis.isSecureContext !== true || !globalThis.navigator?.credentials ||
            typeof navigator.credentials.get !== "function" ||
            (registration && typeof navigator.credentials.create !== "function")) {
            throw new Error("WebAuthn passkeys require a secure context and browser credential support.");
        }
    }

    #setStatus(status, force = false) {
        // Update status and publish the corresponding service event.
        if (this.#status === status && !force) return;
        this.#status = status;
        this.#bus?.emit("vault:status-changed", { status, sessionExpiresAt: this.#sessionExpiresAt });
    }

    #notifyChanged(kind, action) {
        // Keep committed vault mutations successful when a notification listener fails.
        try { this.#bus?.emit("vault:changed", {kind, action}); }
        catch { this.#warn("Vault: change notification failed"); }
    }

    #warn(message) {
        // Keep diagnostics independent of the Vault operation.
        try { this.#logger?.warn(message); } catch { /* Diagnostics cannot fail the operation. */ }
    }

    #request(name, mode, operation, trackWrite = true) {
        // Execute one IndexedDB request with transaction cleanup and tracking.
        return new Promise((resolve, reject) => {
            let transaction;
            try {
                transaction = this.#database.transaction(name, mode);
                const tracked = mode === "readwrite" && trackWrite;
                if (tracked) this.#writeTransactions.add(transaction);
                let result, failure;
                const cleanup = () => { if (tracked) this.#writeTransactions.delete(transaction); };
                transaction.oncomplete = () => {
                    cleanup();
                    resolve(result);
                };
                transaction.onabort = () => {
                    cleanup();
                    reject(failure || transaction.error || new Error("IndexedDB transaction aborted."));
                };
                transaction.onerror = () => {
                    cleanup();
                    reject(failure || transaction.error || new Error("IndexedDB transaction failed."));
                };
                const request = operation(transaction.objectStore(name));
                request.onsuccess = () => { result = request.result; };
                request.onerror = () => {
                    failure = request.error;
                    try { transaction.abort(); } catch { /* The transaction might already be inactive. */ }
                };
            } catch (error) {
                if (mode === "readwrite" && trackWrite && transaction) this.#writeTransactions.delete(transaction);
                try { transaction?.abort(); } catch { /* The transaction might already be inactive. */ }
                reject(error);
            }
        });
    }

    #open() {
        // Open the vault database and create its stores on first use.
        return new Promise((resolve, reject) => {
            if (!globalThis.indexedDB || !globalThis.crypto?.subtle) {
                reject(new Error("Vault requires IndexedDB and Web Crypto."));
                return;
            }
            const request = indexedDB.open(this.#databaseName, DB_VERSION);
            request.onupgradeneeded = () => {
                const database = request.result;
                database.createObjectStore(META_STORE, { keyPath: "id" });
                database.createObjectStore(PASSKEY_STORE, { keyPath: "id" });
                const secretStore = database.createObjectStore(SECRET_STORE, { keyPath: "id" });
                secretStore.createIndex(NAME_INDEX, "name", { unique:true });
                database.createObjectStore(SESSION_STORE, { keyPath: "id" });
                const keys = database.createObjectStore(KEY_STORE, { keyPath: "id" });
                keys.createIndex(NAME_INDEX, "name", { unique:true });
                const certificates = database.createObjectStore(CERTIFICATE_STORE, { keyPath: "id" });
                certificates.createIndex(NAME_INDEX, "name", { unique:true });
            };
            request.onerror = () => reject(request.error || new Error("Vault database could not be opened."));
            request.onblocked = () => reject(new Error("Opening the Vault database is blocked by another tab."));
            request.onsuccess = () => {
                // Reject damaged databases before opening a vault session.
                const database = request.result;
                if (![META_STORE, SECRET_STORE, PASSKEY_STORE, KEY_STORE, SESSION_STORE, CERTIFICATE_STORE].every(name => database.objectStoreNames.contains(name))) {
                    database.close();
                    reject(new Error("Vault database is missing a required store."));
                    return;
                }
                this.#database = database;
                this.#database.onversionchange = () => {
                    this.lock();
                    this.#database.close();
                };
                resolve(this.#database);
            };
        });
    }
}
