import {bytes, sameBytes, encryptText, decryptText, keyParameters} from "../vault/crypto.js";
import {ML_DSA_KEYS} from "../vault/ml-dsa.js";
import {accountsError} from "../protocol.js";
import {binaryView, checkResourceName, isJsonValue} from "./protocol.js";

const KEY_PARAMETER_FIELDS = ["algorithm", "namedCurve", "modulusLength", "hash"];
const CERTIFICATE_IMPORT_FIELDS = ["type", "format", "fileName"];
const MAX_CERTIFICATE_SIZE = 10 * 1024 * 1024;
const UUID_PATTERN = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/u;
const kinds = {secrets:"Secret", keys:"Key", certificates:"Certificate"};

function checkDescription(value) {
    // Keep descriptive fields textual.
    if (typeof value !== "string") throw new TypeError("Description must be a string.");
    return value;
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
    return {
        ...(labelProvided && {label}),
        ...(descriptionProvided && {description})
    };
}

function secretJson(value) {
    // Apply the same JSON serialization rules before a challenge and during the write.
    if (!isJsonValue(value)) throw new TypeError("Secret value must be JSON-serializable.");
    return JSON.stringify(value);
}

function certificateImport(options, data) {
    // Validate the chosen file without opening or retaining its contents.
    const metadata = namedMetadata(options, "Certificate", CERTIFICATE_IMPORT_FIELDS);
    if (!options || !CERTIFICATE_IMPORT_FIELDS.every(field => Object.hasOwn(options, field))) {
        throw new TypeError("Certificate type, format, and original filename are required.");
    }
    const {type, format, fileName} = options;
    if (!isCertificateFormat(type, format)) throw new TypeError("Invalid certificate type and format combination.");
    checkCertificateFileName(fileName);
    const source = binaryView(data);
    if (!source?.length || source.length > MAX_CERTIFICATE_SIZE) {
        throw new RangeError("Certificate data must be binary and between 1 byte and 10 MiB.");
    }
    return {metadata, type, format, fileName, source};
}

export function checkNamedArguments(method, args, options) {
    // Reject malformed named requests before prompting; execution still checks its own inputs and session.
    const [collection, operation] = method.split(".");
    if (!["secrets", "keys", "certificates"].includes(collection) || operation === "list") return;
    const kind = kinds[collection];
    if (operation === "update") namedMetadata(args[1], kind);
    if (method === "secrets.set") {
        namedMetadata(options);
        secretJson(args[1]);
    }
    if (method === "keys.create") {
        namedMetadata(options, kind, KEY_PARAMETER_FIELDS);
        keyParameters(options, true);
    }
    if (method === "certificates.import") certificateImport(options, args[1]);
    if (method === "keys.sign" || method === "keys.verify") {
        if (!binaryView(args[1])) throw new TypeError("Key data must be an ArrayBuffer or an ArrayBuffer-backed typed array or DataView.");
        if (method === "keys.verify" && !binaryView(args[2])) {
            throw new TypeError("Key signature must be an ArrayBuffer or an ArrayBuffer-backed typed array or DataView.");
        }
    }
}

function recordRevision(record, kind = "Secret") {
    // Reject metadata that cannot be incremented safely.
    if (!Number.isSafeInteger(record.revision) || record.revision < 1) {
        throw new Error(`${kind} revision metadata must be a positive safe integer.`);
    }
    return record.revision;
}

function validLastUsedAt(value) {
    // Require null or a valid UTC timestamp; reject dates the parser would normalize.
    if (value === null) return true;
    const match = typeof value === "string" && /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.\d+)?Z$/u.exec(value);
    const time = match ? Date.parse(value) : NaN;
    return Number.isFinite(time) && new Date(time).toISOString().slice(0, 19) === match[1];
}

function shouldUpdateLastUsedAt(previous, now) {
    // Record the first qualifying usage in a newer UTC calendar minute.
    return previous === null || (typeof previous === "string" && Math.floor(now / 60_000) > Math.floor(Date.parse(previous) / 60_000));
}

function newRecordId() {
    // Generate the stable storage identity with the browser's secure UUID API.
    if (typeof crypto.randomUUID !== "function") throw new Error("Vault requires crypto.randomUUID().");
    const id = crypto.randomUUID();
    if (typeof id !== "string" || !UUID_PATTERN.test(id)) throw new Error("crypto.randomUUID() returned an invalid UUID.");
    return id;
}

function keyPurpose(record, field) {
    // Bind the effective parameters and public key identity to the resource and its owner.
    const parameters = record.algorithm === "ECDSA" ? [record.namedCurve]
        : record.algorithm === "Ed25519" || ML_DSA_KEYS.includes(record.algorithm) ? [] : [record.modulusLength, record.hash];
    return JSON.stringify(["key", record.version, field, record.id, record.accountId, record.algorithm, parameters, record.publicKey, record.fingerprint]);
}

function secretPurpose(record, field) { return JSON.stringify(["secret", record.version, field, record.id, record.accountId]); }
function secretNamePurpose(record) { return secretPurpose(record, "name"); }
function keyNamePurpose(record) { return keyPurpose(record, "name"); }
function certificateNamePurpose(record) { return certificatePurpose(record, "name"); }

function assertNamedPrecondition(current, scope) {
    // Conditional document operations must target the observed record, even inside the final write transaction.
    if (scope?.createOnly && current) throw new Error("A secret with this name already exists.");
    if (scope?.expectedId !== undefined && (current?.id !== scope.expectedId || current.revision !== scope.expectedRevision)) {
        throw accountsError("vault-resource-conflict", "The selected Vault resource changed. Refresh its metadata.");
    }
}

function encryptName(key, name, purpose) {
    // Preserve exact JavaScript strings through UTF-8 encoding, including unpaired surrogates.
    return encryptText(key, JSON.stringify(name), purpose);
}

function certificatePurpose({id, version, accountId, type, format, size, fingerprint}, field) {
    // Bind each encrypted field to the immutable file identity.
    return JSON.stringify(["certificate", version, field, id, accountId, type, format, size, fingerprint]);
}

function isCertificateFormat(type, format) {
    // Validate the selected classification independently of the file bytes.
    return (type === "public" && (format === "pem" || format === "der")) || (type === "personal" && format === "pkcs12");
}

function checkCertificateFileName(fileName) {
    // Require a basename suitable for downloads across platforms.
    if (typeof fileName !== "string" || !fileName || fileName.trim() !== fileName || fileName.endsWith(".") ||
        /[<>:"/\\|?*\p{Cc}\p{Bidi_Control}]/u.test(fileName) ||
        /^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9\u00B9\u00B2\u00B3]|lpt[1-9\u00B9\u00B2\u00B3])\s*(?:\.|$)/iu.test(fileName)) {
        throw new TypeError("Certificate requires a safe original filename.");
    }
    return fileName;
}

export {KEY_PARAMETER_FIELDS, MAX_CERTIFICATE_SIZE, UUID_PATTERN, namedMetadata, secretJson, certificateImport, recordRevision,
    validLastUsedAt, shouldUpdateLastUsedAt, newRecordId, keyPurpose, secretPurpose, secretNamePurpose, keyNamePurpose,
    certificateNamePurpose, assertNamedPrecondition, encryptName, certificatePurpose, isCertificateFormat, checkCertificateFileName};

export function validateNamedRecord(record, kind = "Secret", version = 4) {
    // Validate the UUID-backed record shape before using encrypted fields.
    if (!record || record.version !== version) throw accountsError("vault-format-unsupported", `${kind} uses an unsupported encrypted format.`);
    if (typeof record.id !== "string" || !UUID_PATTERN.test(record.id) || typeof record.name !== "string" || !record.name.trim() ||
        record.createdAt === null || record.modifiedAt === null || !validLastUsedAt(record.createdAt) || !validLastUsedAt(record.modifiedAt) || !validLastUsedAt(record.lastUsedAt) ||
        !["label", "description"].every(field => bytes(record[field]?.iv, 12) && bytes(record[field]?.ciphertext)?.length >= 16)) {
        throw new Error(`${kind} identity metadata is damaged.`);
    }
    checkResourceName(record.name, kind);
    if (typeof record.accountId !== "string" || !UUID_PATTERN.test(record.accountId) || Object.hasOwn(record, "ownerScope") || Object.hasOwn(record, "identityId")) {
        throw new Error(`${kind} ownership metadata is damaged.`);
    }
    recordRevision(record, kind);
    return record;
}


export async function authenticateName(record, session, check, purpose, kind) {
    // Authenticate the exact indexed name before relying on its identity.
    check(session);
    try {
        const name = await decryptText(session.key, record.authenticatedName, purpose(record));
        if (name !== JSON.stringify(record.name)) throw new Error("Indexed name does not match.");
    } catch (error) {
        check(session);
        throw new Error(`${kind} authenticated name cannot be decrypted or is damaged.`, {cause:error});
    }
    check(session);
}


export function assertNamedSnapshot(current, verified, purpose, kind) {
    // Match the authenticated name and owner while allowing independently committed metadata changes.
    if (!current || current.id !== verified.id || current.name !== verified.name || current.version !== verified.version ||
        current.createdAt !== verified.createdAt || current.accountId !== verified.accountId || Object.hasOwn(current, "ownerScope") ||
        purpose(current) !== purpose(verified) ||
        !sameBytes(verified.authenticatedName.iv, current.authenticatedName?.iv) ||
        !sameBytes(verified.authenticatedName.ciphertext, current.authenticatedName?.ciphertext)) {
        throw new Error(`${kind} '${verified.name}' changed during the operation.`);
    }
}


export function newNamedRevision() {
    // Start new records with one shared creation and modification timestamp.
    const timestamp = new Date().toISOString();
    return {createdAt:timestamp, modifiedAt:timestamp, lastUsedAt:null, revision:1};
}


export function nextNamedRevision(record, kind) {
    // Advance the persisted revision using the current record in the transaction.
    const revision = recordRevision(record, kind);
    if (revision === Number.MAX_SAFE_INTEGER) throw new RangeError(`${kind} revision cannot exceed the maximum safe integer.`);
    return {modifiedAt:new Date().toISOString(), revision:revision + 1};
}


export function metadataFields(metadata, creating) {
    // Default both fields on creation; an update carries only explicitly supplied fields.
    return creating ? {label:"", description:"", ...metadata} : metadata;
}


export async function encryptFields(key, record, purpose, fields) {
    // Independently encrypt selected fields, even when explicitly cleared.
    return Object.fromEntries(await Promise.all(Object.entries(fields).map(async ([field, value]) =>
        [field, await encryptText(key, value, purpose(record, field))])));
}


export async function readFields(record, session, check, purpose, fields, kind) {
    // Keep field-specific authentication and error context while sharing decryption and cleanup.
    check(session);
    const values = await Promise.all(fields.map(async field => {
        try { return await decryptText(session.key, record[field], purpose(record, field)); }
        catch (error) {
            check(session);
            const context = kind === "Secret" ? `Secret ${field}` : `${kind} metadata`;
            throw new Error(`${context} cannot be decrypted or is damaged.`, {cause:error});
        }
    }));
    check(session);
    return values;
}
