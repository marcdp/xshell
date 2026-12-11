// Vault state, authentication, and entity operations without document or XShell dependencies.

import {
    bytes, sameBytes, base64Encode, base64urlEncode, base64urlDecode, ENCODER, DECODER, KEY_USAGES,
    copySigningBytes, keyParameters, generateSigningKey, keySigningAlgorithms, exportSigningKey, importSigningKey, importVerificationKey, sign, verify,
    sha256Hex, encryptText, decryptText, randomBytes, derivePasskeyKey, importDek, encrypt, decrypt
} from "./crypto.js";
import {createPasswordKdf, validatePasswordKdf, derivePasswordKey, samePasswordKdf, createReplacementPasswordKdf} from "./password-kdf.js";
import {CERTIFICATE_STORE, CONNECTION_STORE, KEY_STORE, META_STORE, PASSKEY_STORE, SECRET_STORE, NAME_INDEX, OWNER_INDEX} from "./storage.js";
import {isSlug} from "../../utils/slugs.js";
import {AUTH_RECORD_VERSION, RESOURCE_RECORD_VERSION, CONNECTION_RECORD_VERSION, UUID_PATTERN, MAX_CERTIFICATE_SIZE,
    STORES, NAMED_STORES, VAULT_ID, LEGACY_CLEANUP_ID} from "./storage-schema.js";
import {identityProvisioningName, withIdentityLifecycle} from "../../utils/identity.js";
import {checkResourceName, binaryView, checkCredentials, checkPasskeyArguments, DEFAULT_SESSION_MINUTES, SETTINGS_EVENT, validSessionMinutes, checkIdentityId, routingError, storageError} from "./protocol.js";
import {getProvider, listProviders, validateData} from "./connections/registry.js";
import {checkRealmTransport, matchesRealm, normalizeRealm, requestTarget} from "./connections/realm.js";
import {ConnectionDiagnosticError, guardedFetch, isHttpResponse, makeRequest} from "./connections/transport.js";
import {ML_DSA_KEYS, MlDsaUnsupportedError} from "./ml-dsa.js";

const CERTIFICATE_IMPORT_FIELDS = ["type", "format", "fileName"];
const MIN_PASSWORD_LENGTH = 12;
const MAX_DIGEST_NONCE_ENTRIES = 1024;
const MAX_DIGEST_NONCE_COUNT = 0xffffffff;
const ORPHAN_COLLECTIONS = Object.freeze({
    secrets:[SECRET_STORE, "Secret", secretPurpose, secretNamePurpose],
    keys:[KEY_STORE, "Key", keyPurpose, keyNamePurpose],
    certificates:[CERTIFICATE_STORE, "Certificate", certificatePurpose, certificateNamePurpose],
    connections:[CONNECTION_STORE, "Connection", connectionPurpose, connectionNamePurpose]
});
const USAGE_TIMEOUT = 1000;
const PASSKEY_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const KEY_PARAMETER_FIELDS = ["algorithm", "namedCurve", "modulusLength", "hash"];

function checkPassword(password) {
    // Validate the master password input.
    if (typeof password !== "string" || !password.length) {
        throw new TypeError("A non-empty master password is required.");
    }
    return password;
}

function checkNewPassword(password) {
    // Apply the Unicode code-point minimum only when setting a new password.
    let length = 0;
    for (const character of checkPassword(password)) if (++length === MIN_PASSWORD_LENGTH) return password;
    throw new TypeError(`The master password must contain at least ${MIN_PASSWORD_LENGTH} Unicode code points.`);
}

function checkPasskeyId(id) {
    // Validate the application-level passkey identifier.
    if (typeof id !== "string" || !PASSKEY_ID_PATTERN.test(id)) {
        throw new TypeError("Passkey ID must be a non-empty slug with lowercase ASCII letters or digits separated by single hyphens.");
    }
    return id;
}

function checkLabel(label) {
    // Normalize optional passkey display text.
    if (typeof label !== "string") throw new TypeError("Passkey label must be a string.");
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
    return {
        ...(labelProvided && {label}),
        ...(descriptionProvided && {description})
    };
}

function secretJson(value) {
    // Apply the same JSON serialization rules before a challenge and during the write.
    let json;
    try { json = JSON.stringify(value); } catch { /* Report a sanitized input error below. */ }
    if (typeof json !== "string") throw new TypeError("Secret value must be JSON-serializable.");
    return json;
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
    const [, kind] = ORPHAN_COLLECTIONS[collection];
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

function connectionTestMetadata({lastTestedAt = null, lastTestSucceeded = null}) {
    // Older records omit both fields and begin with no recorded test.
    return {lastTestedAt, lastTestSucceeded};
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
    return JSON.stringify(["key", record.version, field, record.id, record.identityId, record.algorithm, parameters, record.publicKey, record.fingerprint]);
}

function secretPurpose(record, field) { return JSON.stringify(["secret", record.version, field, record.id, record.identityId]); }
function secretNamePurpose(record) { return secretPurpose(record, "name"); }
function keyNamePurpose(record) { return keyPurpose(record, "name"); }
function certificateNamePurpose(record) { return certificatePurpose(record, "name"); }
function connectionNamePurpose(record) { return connectionPurpose(record, "name"); }

function connectionPurpose({id, version, identityId, authType, realm}, field) {
    // Bind every encrypted field to the format and the exact independent owner and route.
    return JSON.stringify(["connection", version, field, id, identityId, authType, realm]);
}

function assertExpectedRecord(current, expected) {
    // An absent name is also a conflict when the caller supplied a snapshot.
    if (expected && (current?.id !== expected.expectedId || current.revision !== expected.expectedRevision)) {
        throw new Error("This Connection changed. Reload it before continuing.");
    }
}

function assertNamedPrecondition(current, scope) {
    // Conditional document operations must target the observed record, even inside the final write transaction.
    if (scope?.createOnly && current) throw new Error("A secret with this name already exists.");
    if (scope?.expectedId !== undefined && (current?.id !== scope.expectedId || current.revision !== scope.expectedRevision)) {
        throw routingError("vault-resource-conflict");
    }
}

function encryptName(key, name, purpose) {
    // Preserve exact JavaScript strings through UTF-8 encoding, including unpaired surrogates.
    return encryptText(key, JSON.stringify(name), purpose);
}

function certificatePurpose({id, version, identityId, type, format, size, fingerprint}, field) {
    // Bind each encrypted field to the immutable file identity.
    return JSON.stringify(["certificate", version, field, id, identityId, type, format, size, fingerprint]);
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

function validateMetadataDuration(metadata) {
    // Existing records must contain the current layout's bounded plaintext setting.
    if (!validSessionMinutes(metadata.sessionMinutes)) {
        throw storageError("vault-metadata-damaged", "Vault metadata contains an invalid session duration.");
    }
}

function validateMetadata(metadata, checkKdf = true) {
    // Validate the persisted vault metadata shape and cryptographic fields.
    if (!metadata || metadata.id !== VAULT_ID) throw new Error("Vault is not initialized.");
    if (metadata.version !== AUTH_RECORD_VERSION) {
        throw storageError("vault-format-unsupported", `Unsupported Vault format version; only version ${AUTH_RECORD_VERSION} is supported.`);
    }
    const wrappedDek = metadata.password?.wrappedDek;
    if (typeof metadata.vaultId !== "string" || !metadata.vaultId ||
        typeof metadata.user?.name !== "string" || !metadata.user.name ||
        typeof metadata.user?.displayName !== "string" || !metadata.user.displayName ||
        !bytes(metadata.user?.id, 32) ||
        !bytes(wrappedDek?.iv, 12) || !bytes(wrappedDek?.ciphertext, 48)) {
        throw storageError("vault-metadata-damaged");
    }
    validateMetadataDuration(metadata);
    if (checkKdf) validatePasswordKdf(metadata.password?.kdf);
    return metadata;
}

function samePasswordWrapper(original, current) {
    // Compare validated wrappers from independent IndexedDB reads by value.
    return samePasswordKdf(original.kdf, current.kdf) && sameBytes(original.wrappedDek.iv, current.wrappedDek.iv) &&
        sameBytes(original.wrappedDek.ciphertext, current.wrappedDek.ciphertext);
}

function validatePasskey(record) {
    // Validate a persisted passkey registration.
    if (!record || record.version !== AUTH_RECORD_VERSION || typeof record.id !== "string" || !PASSKEY_ID_PATTERN.test(record.id) ||
        typeof record.credentialId !== "string" || !/^[A-Za-z0-9_-]+$/u.test(record.credentialId) ||
        typeof record.label !== "string" || typeof record.createdAt !== "string" || !Number.isFinite(Date.parse(record.createdAt)) ||
        typeof record.description !== "string" || !validLastUsedAt(record.lastUsedAt) ||
        !bytes(record.prfSalt, 32) || !bytes(record.wrappedDek?.iv, 12) || !bytes(record.wrappedDek?.ciphertext, 48)) {
        throw new Error("A passkey registration is damaged.");
    }
    if (typeof record.modifiedAt !== "string" || !Number.isFinite(Date.parse(record.modifiedAt))) {
        throw new Error("Passkey modification timestamp is damaged.");
    }
    recordRevision(record, "Passkey");
    return record;
}

function samePasskeyRegistration(left, right) {
    // Compare immutable material from independent database reads, ignoring editable metadata and usage.
    return left.id === right.id && left.version === right.version && left.createdAt === right.createdAt && left.credentialId === right.credentialId &&
        sameBytes(left.prfSalt, right.prfSalt) && sameBytes(left.wrappedDek?.iv, right.wrappedDek.iv) &&
        sameBytes(left.wrappedDek?.ciphertext, right.wrappedDek.ciphertext);
}

function passkeyRegistration({id, version, createdAt, credentialId, prfSalt, wrappedDek}) {
    // A fresh wrap has a fresh IV even when another enrollment reuses the XShell ID and credential.
    return sha256Hex(ENCODER.encode(JSON.stringify(["xshell-passkey-registration", id, version, createdAt, credentialId,
        base64urlEncode(prfSalt), base64urlEncode(wrappedDek.iv), base64urlEncode(wrappedDek.ciphertext)])));
}

async function passkeyInfo(record) {
    // Expose public registration metadata without the credential ID or wrapping material.
    const {id, label, description, createdAt, modifiedAt, lastUsedAt, revision} = record;
    return {id, label, description, createdAt, modifiedAt, lastUsedAt, revision, registration:await passkeyRegistration(record)};
}

function getCredentialId(credential) {
    // Extract a stable URL-safe credential identifier.
    const rawId = bytes(credential?.rawId);
    if (rawId?.length) return base64urlEncode(rawId);
    if (!rawId && typeof credential?.id === "string" && /^[A-Za-z0-9_-]+$/u.test(credential.id)) return credential.id;
    throw new Error("WebAuthn returned a credential without an identifier.");
}

// class
export default class VaultCore {
    // fields
    #storage;
    #authentication;
    #notify;
    #invalidate;
    #attempt = null;
    #ready;
    #status = "locked";
    #metadata = null;
    #key = null;
    #expiresAt = null;
    #expirationTimer = null;
    #epoch = 0;
    #ownershipSession = new AbortController();
    #connectionRouting = 0;
    #connectionIdentities = new Map();
    #connectionScan = null;
    #connectionOperations = new Map();
    #digestNonceCounts = new Map();
    #allowHttpLocalhost;
    #ownerRegistry;
    #identityDatabase;
    #notifyIdentityRemoved;

    // Bind stable entity APIs to this vault's session-checked operations.
    #secrets = Object.freeze({
        set: (name, value, options, request) => this.#setSecret(name, value, options, request),
        has: (name, request) => this.#hasNamedRecord(SECRET_STORE, name, "Secret", request),
        get: (name, request) => this.#getSecret(name, request),
        getInfo: (name, request) => this.#getSecretInfo(name, request),
        list: request => this.#listNamedInfo(SECRET_STORE, request, (record, session) => this.#secretInfo(record, session)),
        remove: (name, request) => this.#removeSecret(name, request)
    });
    #keys = Object.freeze({
        create: (name, options, request) => this.#createKey(name, options, request),
        has: (name, request) => this.#hasNamedRecord(KEY_STORE, name, "Key", request),
        getInfo: (name, request) => this.#getKeyInfo(name, request),
        list: request => this.#listNamedInfo(KEY_STORE, request, (record, session) => this.#readKeyInfo(record, session)),
        update: (name, options, request) => this.#updateKey(name, options, request),
        remove: (name, request) => this.#deleteKey(name, request),
        sign: (name, data, request) => this.#signKey(name, data, request),
        verify: (name, data, signature, request) => this.#verifyKey(name, data, signature, request)
    });
    #certificates = Object.freeze({
        import: (name, data, options, request) => this.#importCertificate(name, data, options, request),
        has: (name, request) => this.#hasNamedRecord(CERTIFICATE_STORE, name, "Certificate", request),
        getInfo: (name, request) => this.#getCertificateInfo(name, request),
        list: request => this.#listNamedInfo(CERTIFICATE_STORE, request, async (record, session) =>
            this.#certificateInfo(record, await this.#readCertificateInfoFields(record, session))),
        update: (name, options, request) => this.#updateCertificate(name, options, request),
        remove: (name, request) => this.#removeCertificate(name, request)
    });
    #passkeys = Object.freeze({
        add: (options, request) => this.#addPasskey(options, request),
        list: () => this.#listPasskeys(),
        update: (id, options, preconditions, request) => this.#updatePasskey(id, options, preconditions, request),
        remove: (id, preconditions, request) => this.#removePasskey(id, preconditions, request)
    });
    #connections = Object.freeze({
        create: (name, options, request) => this.#createConnection(name, options, request),
        has: async (name, request) => !!await this.#getConnectionInfo(name, request, false),
        getInfo: (name, request) => this.#getConnectionInfo(name, request),
        list: request => this.#listConnections(request),
        update: (name, options, request) => this.#updateConnection(name, options, request),
        remove: (name, request) => this.#removeConnection(name, request),
        listProviders: async () => listProviders(),
        fetch: (metadata, selection, request) => this.#fetchConnection(metadata, selection, request),
        test: (options, request) => this.#testConnection(options, request)
    });

    // ctor
    constructor({storage, authentication, notify = () => {}, invalidate = () => {}, allowHttpLocalhost = false,
        ownerRegistry, identityDatabase, notifyIdentityRemoved = () => {}}) {
        // Discover the persistent Vault without authenticating.
        this.#storage = storage;
        this.#authentication = authentication;
        this.#notify = notify;
        this.#invalidate = invalidate;
        this.#allowHttpLocalhost = allowHttpLocalhost;
        this.#ownerRegistry = ownerRegistry;
        this.#identityDatabase = identityDatabase;
        this.#notifyIdentityRemoved = notifyIdentityRemoved;
        this.#ready = this.#discover();
    }

    // props
    get status() { return this.#status; }
    get sessionMinutes() { return this.#metadata ? this.#metadata.sessionMinutes : DEFAULT_SESSION_MINUTES; }
    get sessionExpiresAt() { return this.#expiresAt === null ? null : new Date(this.#expiresAt).toISOString(); }
    get secrets() { return this.#secrets; }
    get keys() { return this.#keys; }
    get certificates() { return this.#certificates; }
    get passkeys() { return this.#passkeys; }
    get connections() { return this.#connections; }
    // methods
    async ready() {
        // Wait for database opening and metadata discovery.
        await this.#ready;
        this.#lockIfExpired();
        return this.#status;
    }

    async initialize(options = {}, signal) {
        // Admit one authentication attempt without blocking unrelated requests.
        checkCredentials("initialize", options);
        const password = checkNewPassword(options.password);
        return this.#authenticate(signal, epoch => this.#initialize(password, epoch, signal));
    }

    async unlock(options = {}, signal) {
        // Validate the complete credential object before starting password authentication.
        checkCredentials("unlock", options);
        const password = checkPassword(options.password);
        return this.#authenticate(signal, epoch => this.#unlock(password, epoch, signal));
    }

    async unlockWithPasskey(options = {}, authentication = this.#authentication, signal) {
        // Use the authentication adapter of this specific request.
        checkCredentials("unlockWithPasskey", options);
        const id = options.id === undefined ? undefined : checkPasskeyId(options.id);
        return this.#authenticate(signal, epoch => this.#unlockWithPasskey(id, authentication, epoch, signal));
    }

    lock() { this.#lock(); }

    dispose() {
        // Maintenance has drained request handlers; discard all authentication state before releasing storage.
        this.#lock();
        this.#storage.close();
    }

    async changePassword(options = {}, request) {
        // Reauthenticate the current wrapper even in a passkey-authenticated session.
        checkCredentials("changePassword", options);
        const currentPassword = checkPassword(Object.hasOwn(options, "currentPassword") ? options.currentPassword : undefined);
        const newPassword = checkNewPassword(Object.hasOwn(options, "newPassword") ? options.newPassword : undefined);
        if (currentPassword === newPassword) throw new TypeError("The new master password must differ from the current password.");
        const session = await this.#session(request);
        const check = () => this.assertSession(session);
        const metadata = await this.#loadMetadata(check, session.signal);

        // Wrap the same DEK under a fresh password key before opening a write transaction.
        const purpose = `wrapped-dek:password:${metadata.vaultId}`;
        const rawDek = await this.#unwrapWithPassword(currentPassword, metadata, check);
        let password;
        try {
            check();
            const kdf = createReplacementPasswordKdf(metadata.password.kdf);
            const key = await derivePasswordKey(newPassword, kdf);
            check();
            const wrappedDek = await encrypt(key, rawDek, purpose);
            password = {kdf, wrappedDek};
        } finally {
            rawDek.fill(0);
        }

        // Test the current credential against the proposed wrapper with its own salt and KDF parameters.
        const {kdf, wrappedDek} = password;
        check();
        const currentKey = await derivePasswordKey(currentPassword, kdf);
        check();
        if (!bytes(wrappedDek.ciphertext, 48)) throw new Error("Invalid password-wrapped data encryption key.");
        let decrypted;
        try {
            decrypted = await decrypt(currentKey, wrappedDek, purpose);
        } catch (error) {
            // With a valid IV, tag length and ciphertext size, AES-GCM reports failed authentication as OperationError.
            if (!(error instanceof DOMException) || error.name !== "OperationError") throw error;
        } finally {
            decrypted?.fill(0);
        }
        check();
        if (decrypted) throw new TypeError("The new master password must be cryptographically different from the current password.");

        // Replace only the matching wrapper, merging unrelated changes in the latest record.
        let saved;
        await this.#writeRecord(META_STORE, session, store => store.get(VAULT_ID), (store, current) => {
            validateMetadata(current);
            if (current.vaultId !== metadata.vaultId || !samePasswordWrapper(metadata.password, current.password)) {
                throw new Error("Vault password metadata changed during the operation.");
            }
            saved = {...current, password};
            return store.put(saved);
        });

        // Commit is authoritative even when the request owner disconnected too late to abort it.
        this.#metadata = saved;
        this.#lock();
    }

    async setSessionMinutes(minutes, request) {
        // Compare and update the latest record in a single protected transaction.
        if (!validSessionMinutes(minutes)) throw new TypeError("Unsupported Vault session duration.");
        const session = await this.#session(request);
        let saved;
        await this.#writeRecord(META_STORE, session, store => store.get(VAULT_ID), (store, current) => {
            validateMetadata(current);
            if (current.sessionMinutes === minutes) return;
            saved = {...current, sessionMinutes:minutes};
            return store.put(saved);
        });

        // Publish only committed changes, even when the requesting port can no longer receive a response.
        if (saved) {
            this.#metadata = saved;
            this.#notify(SETTINGS_EVENT, {sessionMinutes:minutes});
        }
        this.assertSession(session);
    }

    sessionEpoch() {
        // Guard admissions against the current authoritative session.
        if (this.#lockIfExpired() || this.#status !== "unlocked" || !this.#key) return null;
        return this.#epoch;
    }

    assertSession({epoch, signal}) {
        // Check the admitted epoch, deadline and request ownership together.
        signal?.throwIfAborted();
        this.#assertCurrent(epoch);
    }

    async withResourceScope(scope, request, operation) {
        // Take shared admission only after authentication, and keep it through commit and publication.
        this.assertSession(request);
        const signal = request.signal ? AbortSignal.any([request.signal, this.#ownershipSession.signal]) : this.#ownershipSession.signal;
        const context = {...request, scope, signal};
        return withIdentityLifecycle(this.#identityDatabase, "shared", signal, async () => {
            this.assertSession(context);
            if (scope) {
                const management = request.management;
                const identity = await this.#ownerRegistry.get(checkIdentityId(scope.identityId), signal, management?.pending);
                if (!identity || Boolean(identity.pending) !== Boolean(management?.pending)) throw routingError("identity-not-found");
                if (management && identity.provider !== management.provider) throw routingError("identity-management-required");
            }
            this.assertSession(context);
            return operation(context);
        });
    }

    async recoverProvisioning(signal) {
        // A live provisioning workflow keeps its UUID lock until publication or rollback has settled.
        const owners = await this.#ownerRegistry.listExisting(signal);
        for (const {id, pending} of owners) {
            if (!pending) continue;
            signal.throwIfAborted();
            await navigator.locks.request(identityProvisioningName(this.#identityDatabase, id), {ifAvailable:true}, async lock => {
                const epoch = this.sessionEpoch();
                if (!lock || epoch === null || signal.aborted) return;
                try { await this.removeIndependentIdentity(id, {cascade:true}, {epoch, signal}, true); }
                catch { /* Retry in a later unlocked session. */ }
            });
        }
    }

    async removeIndependentIdentity(id, {cascade, expectedRevision}, request, pending = false) {
        // Require authentication for an initialized Vault before taking exclusive lifecycle admission.
        await this.ready();
        const signal = AbortSignal.any([request.signal, this.#ownershipSession.signal]);
        const context = {...request, signal};
        const uninitialized = request.epoch === null && this.#status === "uninitialized";
        const epoch = this.#epoch;
        const check = () => {
            if (!uninitialized) return this.assertSession(context);
            signal.throwIfAborted();
            this.#assertCurrent(epoch, false);
            if (this.#status !== "uninitialized" || this.#attempt) throw new Error("Vault initialization is in progress or its state has changed.");
        };
        if (request.epoch === null && !uninitialized) {
            // No Identity removal was admitted or attempted; the manager may explicitly authenticate and try again.
            throw Object.assign(new Error("Vault is locked."), {code:"identity-removal-locked"});
        }
        check();
        return withIdentityLifecycle(this.#identityDatabase, "exclusive", signal, async () => {
            check();
            const identity = await this.#ownerRegistry.get(id, signal, pending);
            check();
            if (!identity || Boolean(identity.pending) !== pending) throw routingError("identity-not-found");
            if (expectedRevision !== undefined && identity.revision !== expectedRevision) throw routingError("identity-conflict");

            // Prove absence using the primary stores, including records omitted by damaged ownership indexes.
            let removedResources = false;
            if (uninitialized) {
                const keys = await this.#storage.read(STORES, (_, transaction) =>
                    STORES.map(name => transaction.objectStore(name).getAllKeys()), check, signal);
                if (keys.some(store => store.length)) throw new Error("Uninitialized Vault storage is not empty.");
            } else {
                const session = await this.#session(context);
                const owned = Object.values(ORPHAN_COLLECTIONS).map(([store, kind, , namePurpose]) => ({store, kind, namePurpose, records:[]}));
                const records = await this.#readRecord(owned.map(group => group.store), (_, transaction) =>
                    owned.map(group => transaction.objectStore(group.store).getAll()), session);
                for (const [index, group] of owned.entries()) {
                    for (const record of records[index]) {
                        if (group.store === CONNECTION_STORE) await this.#authenticateConnection(record, session);
                        else await this.#authenticateResourceOwner(group.store, record, session);
                        if (record.identityId === id) group.records.push(record);
                    }
                }
                const affected = owned.filter(group => group.records.length);
                if (affected.length && !cascade) throw routingError("identity-owned-resources");
                if (affected.length) {
                    // A metadata edit during the ownership scan must fail before committing Vault deletions.
                    const current = await this.#ownerRegistry.get(id, signal, pending);
                    check();
                    if (!current) throw routingError("identity-not-found");
                    if (current.revision !== identity.revision) throw routingError("identity-conflict");
                    await this.#deleteIdentityResources(affected, session);
                    removedResources = true;
                }
            }

            // The Identity transaction follows the Vault commit while exclusive admission is still held.
            try {
                check();
                await this.#ownerRegistry.remove(id, identity.revision, signal, check, pending);
            } catch (error) {
                if (removedResources) throw routingError("identity-removal-partial");
                throw error;
            }
            for (const abort of this.#connectionOperations.get(`identity:${id}`) ?? []) abort();
            if (!pending) this.#notifyIdentityRemoved(id);
            return pending ? undefined : identity;
        });
    }

    async listOrphans({collection} = {}, request) {
        // Scan primary stores, including unindexed records, and authenticate before classifying absence.
        const collections = collection ? [collection] : Object.keys(ORPHAN_COLLECTIONS);
        const stores = collections.map(name => ORPHAN_COLLECTIONS[name][0]);
        return this.withResourceScope(undefined, request, async admitted => {
            const session = await this.#session(admitted);
            const inventories = await this.#readRecord(stores, (_, transaction) => stores.map(name => transaction.objectStore(name).getAll()), session);
            for (const [index, records] of inventories.entries()) {
                for (const record of records) await this.#authenticateOrphanCandidate(collections[index], record, session);
            }
            const owners = await this.#readOrphanOwners(session);
            const items = [];
            for (const [index, records] of inventories.entries()) {
                const collection = collections[index];
                const [, kind, purpose] = ORPHAN_COLLECTIONS[collection];
                for (const record of records) {
                    if (owners.has(record.identityId)) continue;
                    const [label, description] = await this.#readFields(record, session, purpose, ["label", "description"], kind);
                    const {id, identityId, name, createdAt, modifiedAt, lastUsedAt, revision} = record;
                    const test = collection === "connections" ? connectionTestMetadata(record) : {};
                    items.push({collection, id, identityId, name, label, description, createdAt, modifiedAt, lastUsedAt, ...test, revision});
                }
            }
            return items;
        });
    }

    async removeOrphan({collection, id, identityId, expectedRevision}, request) {
        // Hold exclusive admission through the final guarded delete, preventing cooperative owner changes.
        const [storeName, kind, , namePurpose] = ORPHAN_COLLECTIONS[collection];
        const signal = AbortSignal.any([request.signal, this.#ownershipSession.signal]);
        this.assertSession(request);
        await withIdentityLifecycle(this.#identityDatabase, "exclusive", signal, async () => {
            const session = await this.#session({...request, signal});
            const record = await this.#readRecord(storeName, store => store.get(id), session);
            if (!record) throw routingError("vault-orphan-not-found");
            await this.#authenticateOrphanCandidate(collection, record, session);
            if (record.identityId !== identityId || (await this.#readOrphanOwners(session)).has(identityId)) {
                throw routingError("vault-orphan-ineligible");
            }
            if (record.revision !== expectedRevision) throw routingError("vault-orphan-conflict");
            await this.#writeRecord(storeName, session, store => store.get(id), (store, current) => {
                if (!current) throw routingError("vault-orphan-not-found");
                this.#validateOrphanCandidate(collection, current);
                if (current.identityId !== identityId || current.revision !== expectedRevision) throw routingError("vault-orphan-conflict");
                if (storeName === CONNECTION_STORE) this.#assertConnectionSnapshot(current, record);
                else this.#assertNamedSnapshot(current, record, namePurpose, kind);
                return store.delete(id);
            });
            // A confirmed commit owns the notification and Connection invalidation, even after cancellation.
            if (storeName === CONNECTION_STORE) {
                this.#connectionIdentities.delete(id);
                this.#invalidateConnection(id);
            }
            this.#notifyChanged(kind.toLowerCase(), "removed");
        });
    }

    // methods private
    async #deleteIdentityResources(groups, session) {
        // Recheck authenticated snapshots by primary key and delete all selected resources in one transaction.
        const stores = groups.map(group => group.store);
        const selected = groups.flatMap(({store, kind, namePurpose, records}) => records.map(record => ({store, kind, namePurpose, record})));
        await this.#writeRecord(stores, session, (_, transaction) =>
            selected.map(({store, record}) => transaction.objectStore(store).get(record.id)),
        (_, current, transaction) => {
            for (const [index, {store, kind, namePurpose, record}] of selected.entries()) {
                if (store === CONNECTION_STORE) this.#assertConnectionSnapshot(current[index], record);
                else this.#assertNamedSnapshot(current[index], record, namePurpose, kind);
            }
            return selected.map(({store, record}) => transaction.objectStore(store).delete(record.id));
        });

        // A confirmed commit owns the notifications and Connection invalidation, even after cancellation.
        for (const {store, kind, records} of groups) {
            if (store === CONNECTION_STORE) {
                for (const {id} of records) {
                    this.#connectionIdentities.delete(id);
                    this.#invalidateConnection(id);
                }
            }
            this.#notifyChanged(kind.toLowerCase(), "removed");
        }
    }

    async #readOrphanOwners(session) {
        // An unavailable or incompatible registry cannot establish absence.
        const owners = await this.#ownerRegistry.listExisting(session.signal);
        this.assertSession(session);
        return new Set(owners.map(owner => owner.id));
    }

    #validateOrphanCandidate(collection, item, legacy = false) {
        // Check the encrypted payload envelope without decrypting credentials, keys, or file contents.
        const [, kind] = ORPHAN_COLLECTIONS[collection];
        if (collection === "connections") this.#validateConnectionRecord(item);
        else if (collection === "keys") this.#validateKeyRecord(item, legacy);
        else if (collection === "certificates") this.#validateCertificateRecord(item, legacy);
        else this.#validateNamedRecord(item, kind, RESOURCE_RECORD_VERSION, legacy);
        const payload = collection === "secrets" ? item : item[{keys:"privateKey", certificates:"data", connections:"authInfo"}[collection]];
        if (!bytes(payload?.iv, 12) || !(bytes(payload?.ciphertext)?.length > 16) ||
            (collection === "certificates" && payload.ciphertext.byteLength !== item.size + 16) ||
            !validLastUsedAt(item.createdAt) || item.createdAt === null || !validLastUsedAt(item.modifiedAt) || item.modifiedAt === null) {
            throw new Error(`${kind} record metadata or encrypted payload is damaged.`);
        }
    }

    async #authenticateOrphanCandidate(collection, item, session) {
        this.#validateOrphanCandidate(collection, item);
        const [, kind, , namePurpose] = ORPHAN_COLLECTIONS[collection];
        await this.#authenticateName(item, session, namePurpose, kind);
    }

    async #authenticate(signal, run) {
        // Release a cancelled attempt immediately; its eventual completion remains guarded.
        this.#lockIfExpired();
        if (this.#attempt) throw new Error("Vault authentication is already in progress.");
        if (signal?.aborted) throw signal.reason;
        const attempt = this.#attempt = {};
        const release = () => { if (this.#attempt === attempt) this.#attempt = null; };
        signal?.addEventListener("abort", release, {once:true});
        try { return await run(this.#epoch); }
        finally {
            signal?.removeEventListener("abort", release);
            release();
        }
    }

    async #initialize(password, epoch, signal) {
        // Create the Vault and wrap its initial data-encryption key.
        const check = () => this.#assertAuthentication(epoch, "initialization", signal);
        await this.#ready;
        check();
        if (this.#metadata) throw new Error("Vault is already initialized.");

        const kdf = createPasswordKdf();
        const vaultId = base64urlEncode(randomBytes(16));
        const rawDek = randomBytes(32);
        let dek;
        let passwordKey;
        let wrappedDek;
        try {
            [dek, passwordKey] = await Promise.all([
                importDek(rawDek),
                derivePasswordKey(password, kdf)
            ]);
            check();
            wrappedDek = await encrypt(passwordKey, rawDek, `wrapped-dek:password:${vaultId}`);
        } finally {
            rawDek.fill(0);
            passwordKey = null;
        }

        const metadata = {
            id: VAULT_ID,
            version: AUTH_RECORD_VERSION,
            vaultId,
            sessionMinutes: DEFAULT_SESSION_MINUTES,
            user: {
                id: randomBytes(32),
                name: "xshell-vault",
                displayName: "XShell Vault"
            },
            password: {
                kdf,
                wrappedDek
            }
        };

        check();
        await this.#storage.write(META_STORE, null, store => store.add(metadata), check, signal);
        this.#metadata = metadata;
        try { check(); }
        catch (error) {
            if (this.#status === "uninitialized") this.#setStatus("locked");
            throw error;
        }
        this.#startSession(dek);
    }

    async #unlock(password, epoch, signal) {
        // Unwrap the persisted DEK with the master password.
        const check = () => this.#assertAuthentication(epoch, "unlocking", signal);
        await this.#ready;
        const metadata = await this.#loadMetadata(check, signal);
        check();
        const rawDek = await this.#unwrapWithPassword(password, metadata, check);
        try {
            await this.#activate(rawDek, metadata, epoch, "unlocking", signal);
        } finally {
            rawDek.fill(0);
        }
    }

    async #unlockWithPasskey(id, authentication, epoch, signal) {
        // Load the registered credentials and prepare an assertion for the originating document.
        const check = () => this.#assertAuthentication(epoch, "passkey unlocking", signal);
        await this.#ready;
        check();
        authentication.requireSupport();
        const metadata = await this.#loadMetadata(check, signal);
        let registrations;
        if (id !== undefined) {
            const record = await this.#storage.read(PASSKEY_STORE, store => store.get(id), check, signal);
            if (!record) throw new Error("The selected passkey is not registered in this local vault.");
            registrations = [validatePasskey(record)];
        } else {
            registrations = await this.#loadPasskeys(check, signal);
            if (!registrations.length) throw new Error("No passkeys are registered in this local vault.");
        }
        check();

        // Build WebAuthn requests from the internal credential identities.
        const registrationsByCredentialId = new Map(registrations.map(record => [record.credentialId, record]));
        const allowCredentials = registrations.map(record => ({ type: "public-key", id: base64urlDecode(record.credentialId) }));
        const extensions = registrations.length === 1
            ? { prf: { eval: { first: bytes(registrations[0].prfSalt, 32) } } }
            : { prf: { evalByCredential: Object.fromEntries(registrations.map(record => [
                record.credentialId,
                { first: bytes(record.prfSalt, 32) }
            ])) } };

        // Match the assertion before deriving a wrapping key; clear PRF bytes on every exit.
        const assertion = await this.#requestAssertion(authentication, allowCredentials, extensions);
        let rawDek, registration, usageSession, usedAt;
        try {
            check();
            const credentialId = getCredentialId(assertion);
            registration = registrationsByCredentialId.get(credentialId);
            if (!registration) throw new Error("WebAuthn returned a credential that is not registered in this local vault.");
            if (!assertion.prfOutput) throw new Error("The passkey assertion did not return a WebAuthn PRF result.");
            const passkeyKey = await derivePasskeyKey(assertion.prfOutput, metadata, credentialId);
            check();
            try {
                rawDek = await decrypt(passkeyKey, registration.wrappedDek, `wrapped-dek:passkey:${metadata.vaultId}:${credentialId}`);
            } catch (error) {
                check();
                throw new Error("The passkey could not unlock this vault or its wrapped key is damaged.", {cause:error});
            }
            usageSession = await this.#activate(rawDek, metadata, epoch, "passkey unlocking", signal, registration);
            usedAt = Date.now();
        } finally {
            assertion.prfOutput?.fill(0);
            rawDek?.fill(0);
        }

        // Authentication installed a new epoch; only it can authorize the usage update.
        await this.#recordUsage(PASSKEY_STORE, registration, usedAt, usageSession);
        this.assertSession(usageSession);
    }

    async #discover() {
        // Check the cryptographic capability and open storage without authenticating.
        if (!globalThis.crypto?.subtle) {
            throw storageError("vault-coordination-unavailable", "Vault requires Web Crypto in a supported browser and secure context.");
        }
        await this.#storage.open(() => this.#lock());
        try {
            const metadata = await this.#storage.read(META_STORE, store => store.get(VAULT_ID));
            if (metadata !== undefined && metadata !== null) validateMetadata(metadata, false);
            else {
                // Only an empty supported database may be initialized when its authentication metadata is absent.
                const keys = await this.#storage.read(STORES, (_, transaction) =>
                    STORES.map(name => transaction.objectStore(name).getAllKeys(undefined, 1)));
                if (keys.some(store => store.length)) throw storageError("vault-metadata-damaged");
            }
            this.#metadata = metadata ?? null;
            this.#setStatus(metadata ? "locked" : "uninitialized");
        } catch (error) {
            // Release storage before the worker allows another startup attempt.
            this.#storage.close();
            throw error.code ? error : storageError("vault-storage-unavailable");
        }
    }

    #lock() {
        // Invalidate current work and abort active writes before the caller can yield.
        this.#epoch++;
        this.#cancelOwnershipSession();
        this.#attempt = null;
        this.#key = null;
        this.#clearConnectionIdentities();
        this.#digestNonceCounts.clear();
        this.#expiresAt = null;
        this.#stopExpirationTimer();
        this.#storage.abortProtected();
        const changed = Boolean(this.#metadata && this.#status !== "locked");
        this.#invalidate("lock", changed);
        if (changed) this.#setStatus("locked");
    }

    async #setSecret(name, value, options, request) {
        // Encrypt and atomically create or update one named secret.
        checkResourceName(name);
        const metadata = namedMetadata(options);
        const session = await this.#session(request);
        const plaintext = ENCODER.encode(secretJson(value));
        try {
            // Retry a concurrent creation by authenticating the newly committed record.
            let retry = false;
            do {
                const existing = await this.#findNamedRecord(SECRET_STORE, name, session);
                this.assertSession(session);
                assertNamedPrecondition(existing, session.scope);
                if (existing) {
                    this.#validateNamedRecord(existing);
                    await this.#authenticateName(existing, session, secretNamePurpose, "Secret");
                }
                this.assertSession(session);
                const identity = this.#resourceIdentity(session, existing?.id);
                const [encrypted, fields, authenticatedName] = await Promise.all([
                    encrypt(session.key, plaintext, secretPurpose(identity, "value")),
                    this.#encryptFields(session.key, identity, secretPurpose, this.#metadataFields(metadata, !existing)),
                    existing ? existing.authenticatedName : encryptName(session.key, name, secretNamePurpose(identity))
                ]);
                this.assertSession(session);
                const retried = retry;
                retry = false;
                await this.#writeRecord(SECRET_STORE, session, store => this.#namedIndex(store, name, session), (store, current) => {
                    this.assertSession(session);
                    assertNamedPrecondition(current, session.scope);
                    if (!existing && current) {
                        if (retried) throw new Error("Secret changed repeatedly during the operation.");
                        retry = true;
                        return;
                    }
                    const record = {...identity, name, authenticatedName, ...encrypted};
                    if (current) {
                        this.#validateNamedRecord(current);
                        this.#assertNamedSnapshot(current, existing, secretNamePurpose, "Secret");
                        Object.assign(record, {createdAt:current.createdAt, lastUsedAt:current.lastUsedAt}, this.#nextNamedRevision(current, "Secret"));
                    } else {
                        if (existing) this.#assertNamedSnapshot(current, existing, secretNamePurpose, "Secret");
                        Object.assign(record, this.#newNamedRevision());
                    }
                    Object.assign(record, {label:current?.label, description:current?.description}, fields);
                    return current ? store.put(record) : store.add(record);
                });
                if (retry) this.assertSession(session);
            } while (retry);
        } finally {
            plaintext.fill(0);
        }
        this.#notifyChanged("secret", "saved");
        this.assertSession(session);
    }

    async #getSecret(name, request) {
        // Retrieve and decrypt one named secret.
        checkResourceName(name);
        const session = await this.#session(request);
        const record = await this.#findNamedRecord(SECRET_STORE, name, session);
        this.assertSession(session);
        assertNamedPrecondition(record, session.scope);
        if (!record) return undefined;
        this.#validateNamedRecord(record);
        await this.#authenticateName(record, session, secretNamePurpose, "Secret");
        this.assertSession(session);
        let plaintext, value, usedAt;
        try {
            plaintext = await decrypt(session.key, record, secretPurpose(record, "value"));
            this.assertSession(session);
            value = JSON.parse(DECODER.decode(plaintext));
            usedAt = Date.now();
        } catch (error) {
            this.assertSession(session);
            throw new Error("Secret cannot be decrypted or is damaged.", { cause: error });
        } finally {
            plaintext?.fill(0);
        }

        // A decoded JSON null is a successful retrieval, just like any other value.
        await this.#recordAssociatedUsage(SECRET_STORE, record, usedAt, session);
        this.assertSession(session);
        return value;
    }

    async #getSecretInfo(name, request) {
        // Retrieve decrypted metadata for one named secret.
        checkResourceName(name);
        const session = await this.#session(request);
        const record = await this.#findNamedRecord(SECRET_STORE, name, session);
        this.assertSession(session);
        if (!record) return undefined;
        const info = await this.#secretInfo(record, session);
        this.assertSession(session);
        return info;
    }

    async #removeSecret(name, request) {
        // Delete one named secret from the vault.
        checkResourceName(name);
        const session = await this.#session(request);
        const record = await this.#findNamedRecord(SECRET_STORE, name, session);
        this.assertSession(session);
        assertNamedPrecondition(record, session.scope);
        if (!record) return;
        this.#validateNamedRecord(record);
        await this.#authenticateName(record, session, secretNamePurpose, "Secret");
        await this.#deleteNamedRecord(SECRET_STORE, record, secretNamePurpose, session, "Secret");
        this.#notifyChanged("secret", "removed");
        this.assertSession(session);
    }

    async #createKey(name, options = {}, request) {
        // Check the requested identity and key parameters before generating anything.
        checkResourceName(name, "Key");
        const metadata = this.#metadataFields(namedMetadata(options, "Key", KEY_PARAMETER_FIELDS), true);
        const {label, description} = metadata;
        const parameters = keyParameters(options, true);
        const session = await this.#session(request);
        const existing = await this.#findNamedRecord(KEY_STORE, name, session);
        this.assertSession(session);
        if (existing) {
            await this.#authenticateKeyName(existing, session);
            throw new Error(`A key named '${name}' already exists.`);
        }
        const record = {...this.#resourceIdentity(session), name, ...parameters};

        // Export the public identity, then encrypt and clear the temporary PKCS#8 bytes.
        let publicKey, privateKey;
        let privateBytes;
        try {
            ({ publicKey, privateKey } = await generateSigningKey(parameters));
            this.assertSession(session);
            const spki = await exportSigningKey("spki", publicKey);
            this.assertSession(session);
            record.publicKey = base64Encode(spki);
            record.fingerprint = await sha256Hex(spki);
            this.assertSession(session);
            privateBytes = new Uint8Array(await exportSigningKey("pkcs8", privateKey));
            privateKey = null;
            this.assertSession(session);
            record.privateKey = await encrypt(session.key, privateBytes, keyPurpose(record, "private"));
            this.assertSession(session);
        } catch (error) {
            this.assertSession(session);
            throw error;
        } finally {
            privateKey = null;
            privateBytes?.fill(0);
        }

        // Commit the complete encrypted record using the unique name index.
        const [fields, authenticatedName] = await Promise.all([
            this.#encryptFields(session.key, record, keyPurpose, metadata),
            encryptName(session.key, name, keyNamePurpose(record))
        ]);
        Object.assign(record, fields, {authenticatedName});
        this.assertSession(session);
        Object.assign(record, this.#newNamedRevision());
        await this.#saveIndexedName(name, () => this.#writeRecord(KEY_STORE, session, null, store => store.add(record)));
        this.#notifyChanged("key", "saved");
        this.assertSession(session);
        return this.#keyInfo(record, parameters, label, description);
    }

    async #getKeyInfo(name, request) {
        // Read a single Key's public and descriptive metadata in the current session.
        checkResourceName(name, "Key");
        const session = await this.#session(request);
        const record = await this.#findNamedRecord(KEY_STORE, name, session);
        this.assertSession(session);
        if (!record) return undefined;
        const info = await this.#readKeyInfo(record, session);
        this.assertSession(session);
        return info;
    }

    async #updateKey(name, options, request) {
        // Encrypt only the supplied fields for the selected immutable identity.
        checkResourceName(name, "Key");
        if (options === undefined) throw new TypeError("Key metadata must be an object.");
        const metadata = namedMetadata(options, "Key");
        const session = await this.#session(request);
        const record = await this.#findNamedRecord(KEY_STORE, name, session);
        this.assertSession(session);
        assertNamedPrecondition(record, session.scope);
        if (!record) throw new Error(`Key '${name}' was not found.`);
        await this.#authenticateKeyName(record, session);
        if (!Object.keys(metadata).length) return;
        await this.#readFields(record, session, keyPurpose, ["description"], "Key");
        this.assertSession(session);
        const fields = await this.#encryptFields(session.key, record, keyPurpose, metadata);
        this.assertSession(session);

        // Merge with the current revision so independent concurrent edits are preserved.
        await this.#updateNamedRecord(KEY_STORE, record, fields, keyNamePurpose, session, "Key", current => this.#validateKeyRecord(current));
        this.#notifyChanged("key", "saved");
        this.assertSession(session);
    }

    async #deleteKey(name, request) {
        // Delete the complete record, including its encrypted PKCS#8.
        checkResourceName(name, "Key");
        const session = await this.#session(request);
        const record = await this.#findNamedRecord(KEY_STORE, name, session);
        this.assertSession(session);
        assertNamedPrecondition(record, session.scope);
        if (!record) return;
        await this.#authenticateKeyName(record, session);
        await this.#deleteNamedRecord(KEY_STORE, record, keyNamePurpose, session, "Key");
        this.#notifyChanged("key", "removed");
        this.assertSession(session);
    }

    async #signKey(name, data, request) {
        // Snapshot the data before resolving the authenticated Key in the active session.
        checkResourceName(name, "Key");
        const message = copySigningBytes(data, "data");
        try {
            const session = await this.#session(request);
            const record = await this.#findNamedRecord(KEY_STORE, name, session);
            this.assertSession(session);
            if (!record) throw new Error(`Key '${name}' was not found.`);
            const parameters = await this.#authenticateKeyName(record, session);
            this.assertSession(session);
            const {keyAlgorithm, operation} = keySigningAlgorithms(parameters);

            // Import a signing-only handle and clear the decrypted PKCS#8 as soon as import finishes.
            const privateKey = await importSigningKey(session.key, record.privateKey, keyPurpose(record, "private"), keyAlgorithm,
                () => this.assertSession(session));
            this.assertSession(session);

            // Return the native signature only while the same session and named identity are current.
            const signature = await sign(operation, privateKey, message);
            const usedAt = Date.now();
            this.assertSession(session);
            const current = await this.#findNamedRecord(KEY_STORE, name, session);
            this.assertSession(session);
            this.#assertNamedSnapshot(current, record, keyNamePurpose, "Key");
            await this.#recordAssociatedUsage(KEY_STORE, current, usedAt, session);
            this.assertSession(session);
            return signature;
        } finally {
            message.fill(0);
        }
    }

    async #verifyKey(name, data, signature, request) {
        // Snapshot both inputs before resolving the authenticated Key in the active session.
        checkResourceName(name, "Key");
        const message = copySigningBytes(data, "data");
        let signatureBytes;
        try {
            signatureBytes = copySigningBytes(signature, "signature");
            const session = await this.#session(request);
            const record = await this.#findNamedRecord(KEY_STORE, name, session);
            this.assertSession(session);
            if (!record) throw new Error(`Key '${name}' was not found.`);
            const parameters = await this.#authenticateKeyName(record, session);
            this.assertSession(session);

            // Import only the authenticated public key and verify the native signature.
            const {keyAlgorithm, operation} = keySigningAlgorithms(parameters);
            const publicKey = await importVerificationKey(record.publicKey, keyAlgorithm);
            this.assertSession(session);
            const valid = await verify(operation, publicKey, signatureBytes, message);
            const usedAt = Date.now();

            // Guard either verification result against a stale session or named identity.
            this.assertSession(session);
            const current = await this.#findNamedRecord(KEY_STORE, name, session);
            this.assertSession(session);
            this.#assertNamedSnapshot(current, record, keyNamePurpose, "Key");
            if (valid) await this.#recordAssociatedUsage(KEY_STORE, current, usedAt, session);
            this.assertSession(session);
            return valid;
        } finally {
            message.fill(0);
            signatureBytes?.fill(0);
        }
    }

    async #importCertificate(name, data, options, request) {
        // Validate the selected metadata and copy the exact byte range before yielding.
        checkResourceName(name, "Certificate");
        const {metadata, type, format, fileName, source} = certificateImport(options, data);
        const plaintext = source.slice();
        let session, record;
        try {
            // Encrypt the original bytes with authenticated file identity.
            session = await this.#session(request);
            this.assertSession(session);
            const existing = await this.#findNamedRecord(CERTIFICATE_STORE, name, session);
            if (existing) {
                await this.#authenticateResourceOwner(CERTIFICATE_STORE, existing, session);
                throw new Error(`A certificate named '${name}' already exists.`);
            }
            const fingerprint = await sha256Hex(plaintext);
            this.assertSession(session);
            record = {...this.#resourceIdentity(session), name, type, format, size:plaintext.length, fingerprint};
            record.data = await encrypt(session.key, plaintext, certificatePurpose(record, "data"));
            this.assertSession(session);
        } finally {
            plaintext.fill(0);
        }

        // Store the file and independently encrypted metadata in one unique-index write.
        const fields = this.#metadataFields(metadata, true);
        const [encryptedFields, authenticatedName] = await Promise.all([
            this.#encryptFields(session.key, record, certificatePurpose, {fileName, ...fields}),
            encryptName(session.key, name, certificateNamePurpose(record))
        ]);
        Object.assign(record, encryptedFields, {authenticatedName});
        this.assertSession(session);
        Object.assign(record, this.#newNamedRevision());
        await this.#saveIndexedName(name, () => this.#writeRecord(CERTIFICATE_STORE, session, null, store => store.add(record)), "certificate");
        this.#notifyChanged("certificate", "saved");
        this.assertSession(session);
        return this.#certificateInfo(record, [fileName, fields.label, fields.description]);
    }

    async #getCertificateInfo(name, request) {
        // Read one certificate's metadata without decrypting the file.
        checkResourceName(name, "Certificate");
        const session = await this.#session(request);
        const record = await this.#findNamedRecord(CERTIFICATE_STORE, name, session);
        this.assertSession(session);
        if (!record) return undefined;
        const fields = await this.#readCertificateInfoFields(record, session);
        this.assertSession(session);
        return this.#certificateInfo(record, fields);
    }

    async #updateCertificate(name, options, request) {
        // Encrypt only the supplied fields, bound to the existing file identity.
        checkResourceName(name, "Certificate");
        if (options === undefined) throw new TypeError("Certificate metadata must be an object.");
        const metadata = namedMetadata(options, "Certificate");
        // Verify the indexed name and mandatory filename before editing.
        const session = await this.#session(request);
        const record = await this.#findNamedRecord(CERTIFICATE_STORE, name, session);
        this.assertSession(session);
        assertNamedPrecondition(record, session.scope);
        if (!record) throw new Error(`Certificate '${name}' was not found.`);
        this.#validateCertificateRecord(record);
        await this.#authenticateName(record, session, certificateNamePurpose, "Certificate");
        if (!Object.keys(metadata).length) return;
        await this.#readCertificateMetadata(record, session, ["fileName"]);
        this.assertSession(session);
        const fields = await this.#encryptFields(session.key, record, certificatePurpose, metadata);
        this.assertSession(session);

        // Merge with the current revision so independent concurrent edits are preserved.
        await this.#updateNamedRecord(CERTIFICATE_STORE, record, fields, certificateNamePurpose, session, "Certificate",
            current => this.#validateCertificateRecord(current));
        this.#notifyChanged("certificate", "saved");
        this.assertSession(session);
    }

    async #removeCertificate(name, request) {
        // Verify the name without opening the certificate file or other metadata.
        checkResourceName(name, "Certificate");
        const session = await this.#session(request);
        const record = await this.#findNamedRecord(CERTIFICATE_STORE, name, session);
        this.assertSession(session);
        assertNamedPrecondition(record, session.scope);
        if (!record) return;
        this.#validateCertificateRecord(record);
        await this.#authenticateName(record, session, certificateNamePurpose, "Certificate");
        await this.#deleteNamedRecord(CERTIFICATE_STORE, record, certificateNamePurpose, session, "Certificate");
        this.#notifyChanged("certificate", "removed");
        this.assertSession(session);
    }

    async #createConnection(name, options, request) {
        // Validate configuration before encrypting; the unique indexes arbitrate concurrent creation.
        const session = await this.#session(request);
        const {identityId} = session.scope;
        const {authType, realm:rawRealm, authInfo} = options;
        const provider = getProvider(authType);
        const realm = normalizeRealm(rawRealm);
        this.#checkConnectionTransport(realm, provider);
        const metadata = namedMetadata(options, "Connection", ["authType", "realm", "authInfo"]);
        await validateData(provider, authInfo, () => this.assertSession(session));
        const record = {id:newRecordId(), version:CONNECTION_RECORD_VERSION, identityId, name, authType, realm,
            ...this.#newNamedRevision(), ...connectionTestMetadata({})};
        const fields = this.#metadataFields(metadata, true);
        const [encrypted, authenticatedName] = await Promise.all([
            this.#encryptFields(session.key, record, connectionPurpose, {...fields, authInfo:JSON.stringify(authInfo)}),
            encryptName(session.key, name, connectionNamePurpose(record))
        ]);
        try {
            await this.#writeRecord(CONNECTION_STORE, session, null, store => store.add({...record, ...encrypted, authenticatedName}));
        } catch (error) {
            if (error?.name === "ConstraintError") throw new Error("A Connection with that name or realm already exists.");
            throw error;
        }
        this.#connectionRouting++;
        this.#notifyChanged("connection", "saved");
        this.assertSession(session);
        return this.#connectionInfo(record, [fields.label, fields.description]);
    }

    async #getConnectionInfo(name, request, includeMetadata = true) {
        // Check the exact authenticated name in the admitted owner scope.
        const session = await this.#session(request);
        const record = await this.#readOwnedConnections(session.scope.identityId, session, name);
        if (!record) return undefined;
        if (includeMetadata) return this.#readConnectionInfo(record, session);
        await this.#authenticateConnection(record, session);
        return true;
    }

    async #listConnections(request) {
        // Authenticate the admitted owner's Connections before returning metadata.
        const session = await this.#session(request);
        const records = await this.#readOwnedConnections(session.scope.identityId, session);
        const results = await Promise.allSettled(records.map(record => this.#readConnectionInfo(record, session)));
        this.assertSession(session);
        return results.map(result => {
            if (result.status === "rejected") throw result.reason;
            return result.value;
        }).sort((left, right) => left.name.localeCompare(right.name));
    }

    async #updateConnection(name, options, request) {
        // Prepare the full replacement against the provider of the authenticated record.
        const fields = namedMetadata(options, "Connection", ["authInfo"]);
        const session = await this.#session(request);
        const {identityId, expected} = session.scope;
        const record = await this.#requiredConnection(identityId, name, session, expected);
        const replacing = Object.hasOwn(options, "authInfo");
        if (replacing) {
            await validateData(getProvider(record.authType), options.authInfo, () => this.assertSession(session));
            fields.authInfo = JSON.stringify(options.authInfo);
        }
        if (!Object.keys(fields).length) {
            if (expected) await this.#writeConnection(record, session, expected);
            return;
        }

        // Replace the entire encrypted configuration, never merge it with existing credentials.
        const encrypted = await this.#encryptFields(session.key, record, connectionPurpose, fields);
        let previousGeneration;
        await this.#writeConnection(record, session, expected, (store, current) => {
            this.#validateConnectionRecord(current);
            if (replacing) previousGeneration = base64Encode(current.authInfo.iv);
            const test = replacing ? connectionTestMetadata({}) : {};
            return store.put({...current, ...encrypted, ...test, ...this.#nextNamedRevision(current, "Connection")});
        });
        if (replacing) this.#invalidateConnection(record.id, previousGeneration);
        this.#notifyChanged("connection", "saved");
        this.assertSession(session);
    }

    async #removeConnection(name, request) {
        // Resolve removal within the admitted scope and preserve conditional missing-record behavior.
        const session = await this.#session(request);
        const {identityId, expected} = session.scope;
        const record = await this.#readOwnedConnections(identityId, session, name);
        assertExpectedRecord(record, expected);
        if (!record) return;
        await this.#authenticateConnection(record, session);

        // Invalidate admitted requests only after the guarded deletion commits.
        await this.#writeConnection(record, session, expected, (store, current) => {
            this.#validateConnectionRecord(current);
            return store.delete(current.id);
        });
        this.#connectionIdentities.delete(record.id);
        this.#invalidateConnection(record.id);
        this.#notifyChanged("connection", "removed");
        this.assertSession(session);
    }

    #writeConnection(record, session, expected, mutate) {
        // Check the caller's snapshot and authenticated identity in the write transaction.
        return this.#writeRecord(CONNECTION_STORE, session, store => store.index(NAME_INDEX).get([record.identityId, record.name]), (store, current) => {
            assertExpectedRecord(current, expected);
            this.#assertNamedSnapshot(current, record, connectionNamePurpose, "Connection");
            return mutate?.(store, current);
        });
    }

    #invalidateConnection(id, generation) {
        // In-flight operations using obsolete credentials must stop even after returning response headers.
        this.#connectionRouting++;
        for (const abort of this.#connectionOperations.get(id) ?? []) abort();

        // Replacement retires the previous configuration. Removal retires the entire identity.
        for (const [key, state] of this.#digestNonceCounts) {
            if (state.id === id && (generation === undefined || state.generation === generation)) this.#digestNonceCounts.delete(key);
        }
    }

    #allocateDigestNonceCount(record, session, realm, nonce) {
        // Each draft test is a single exchange with its own client nonce.
        this.assertSession(session);
        if (!record) return "00000001";

        // The encrypted configuration IV identifies its generation across metadata edits and IndexedDB clones.
        const {id} = record;
        const generation = base64Encode(record.authInfo.iv);
        const key = JSON.stringify([id, generation, realm, nonce]);
        let state = this.#digestNonceCounts.get(key);
        if (!state) {
            // Retain every count until its generation or session ends, even after cancellation or failure.
            if (this.#digestNonceCounts.size >= MAX_DIGEST_NONCE_ENTRIES) {
                throw new ConnectionDiagnosticError("The Vault session has reached its HTTP Digest nonce limit.");
            }
            this.#digestNonceCounts.set(key, state = {id, generation, count:0});
        }
        if (state.count >= MAX_DIGEST_NONCE_COUNT) {
            throw new ConnectionDiagnosticError("The HTTP Digest nonce count is exhausted.");
        }
        return (++state.count).toString(16).padStart(8, "0");
    }

    #trackConnectionOperation(id, request) {
        // Release ownership through the same request cleanup on completion, failure, or cancellation.
        let operations = this.#connectionOperations.get(id);
        if (!operations) this.#connectionOperations.set(id, operations = new Set());
        operations.add(request.abort);
        request.onFinish(() => {
            operations.delete(request.abort);
            if (!operations.size) this.#connectionOperations.delete(id);
        });
    }

    #validateConnectionRecord(record) {
        // Keep previously saved realms manageable while applying the current transport policy at admission.
        this.#validateNamedRecord(record, "Connection", CONNECTION_RECORD_VERSION);
        checkIdentityId(record.identityId);
        getProvider(record.authType);
        if (normalizeRealm(record.realm) !== record.realm ||
            !bytes(record.authInfo?.iv, 12) || !(bytes(record.authInfo?.ciphertext)?.length >= 16)) {
            throw new Error("Connection identity or encrypted configuration is damaged.");
        }
        const {lastTestedAt, lastTestSucceeded} = connectionTestMetadata(record);
        if (!validLastUsedAt(lastTestedAt) || (lastTestedAt === null ? lastTestSucceeded !== null : typeof lastTestSucceeded !== "boolean")) {
            throw new Error("Connection test metadata is damaged.");
        }
    }

    #checkConnectionTransport(realm, provider) {
        // The provider or development generation can permit HTTP on the supported loopback hosts.
        checkRealmTransport(realm, provider.allowHttpLocalhost || this.#allowHttpLocalhost);
    }

    async #authenticateConnection(record, session) {
        // Authenticate the stored realm and provider identifier as part of the name's associated data.
        this.#validateConnectionRecord(record);
        await this.#authenticateName(record, session, connectionNamePurpose, "Connection");
        return record;
    }

    async #readOwnedConnections(identityId, session, name) {
        // Resolve records through their compound indexes after authoritative owner admission.
        const record = await this.#readRecord(CONNECTION_STORE, store => name === undefined ? store.index(OWNER_INDEX).getAll(identityId)
            : store.index(NAME_INDEX).get([identityId, name]), session);
        for (const item of [].concat(record ?? [])) {
            if (item.identityId !== identityId || (name !== undefined && item.name !== name)) throw new Error("Connection ownership is damaged.");
        }
        return record;
    }

    async #requiredConnection(identityId, name, session, expected) {
        const record = await this.#readOwnedConnections(identityId, session, name);
        assertExpectedRecord(record, expected);
        if (!record) throw routingError("connection-not-found");
        return this.#authenticateConnection(record, session);
    }

    async #readConnectionById(identityId, id, session) {
        // A primary-key lookup never admits a Connection belonging to a different owner.
        const record = await this.#readRecord(CONNECTION_STORE, store => store.get(id), session);
        if (record && record.id !== id) throw new Error("Connection identity is damaged.");
        return record?.identityId === identityId ? record : undefined;
    }

    async #selectExplicitConnection(target, identityId, connection, session) {
        // Resolve only the requested record and authenticate its persisted destination.
        const routing = this.#connectionRouting;
        const record = await this.#requiredConnection(identityId, connection, session);
        if (!matchesRealm(target, record.realm)) throw routingError("connection-realm-mismatch");
        return {record, routing};
    }

    async #readOwnerIds(session) {
        // Use one authoritative registry snapshot and discard it after this admission.
        const owners = await this.#ownerRegistry.list(session.signal);
        this.assertSession(session);
        return new Set(owners.map(owner => owner.id));
    }

    async #readConnectionInfo(record, session) {
        await this.#authenticateConnection(record, session);
        const fields = await this.#readFields(record, session, connectionPurpose, ["label", "description"], "Connection");
        return this.#connectionInfo(record, fields);
    }

    #connectionInfo(record, [label, description]) {
        // Keep invalid stored timestamps out of Connection metadata returned to callers.
        const {id, identityId, name, authType, realm, createdAt, modifiedAt, lastUsedAt, revision} = record;
        if (!Number.isFinite(Date.parse(createdAt)) || !Number.isFinite(Date.parse(modifiedAt))) {
            throw new Error("Connection timestamp metadata is damaged.");
        }
        return {id, identityId, name, label, description, authType, realm, createdAt, modifiedAt, lastUsedAt, ...connectionTestMetadata(record), revision};
    }

    #clearConnectionIdentities() {
        // Forget all verified identities and disown pending scans when the session changes.
        this.#connectionIdentities.clear();
        this.#connectionScan = null;
    }

    #routingIdentity(record, cached, session) {
        // Validate the fresh record even on a hit; only exact authenticated-name inputs may bypass crypto.
        this.#validateConnectionRecord(record);
        const {id, name, version, createdAt, authType, identityId, realm, authenticatedName} = record;
        const purpose = connectionNamePurpose(record);
        if (cached?.id === id && cached.name === name && cached.version === version && cached.createdAt === createdAt &&
            cached.identityId === identityId && cached.authType === authType && cached.realm === realm && cached.purpose === purpose &&
            sameBytes(cached.iv, authenticatedName?.iv) && sameBytes(cached.ciphertext, authenticatedName?.ciphertext)) return cached;

        // Retain only the authenticated identity, not the record or any credential ciphertext.
        return this.#authenticateName(record, session, connectionNamePurpose, "Connection").then(() => ({
            id, name, version, createdAt, authType, identityId, realm, purpose,
            iv:bytes(authenticatedName.iv).slice(), ciphertext:bytes(authenticatedName.ciphertext).slice()
        }));
    }

    async #selectConnection(target, identityId, session) {
        // Check the persisted inventory before filtering, so tampering cannot silently widen the selected scope.
        const routing = this.#connectionRouting;
        const scan = this.#connectionScan = {};
        const cached = this.#connectionIdentities;
        let records, identities, owners;
        try {
            records = await this.#readRecord(CONNECTION_STORE, store => store.getAll(), session);
            const results = await Promise.allSettled(records.map(async record => this.#routingIdentity(record, cached.get(record.id), session)));
            identities = results.map(result => {
                if (result.status === "rejected") throw result.reason;
                return result.value;
            });
            owners = await this.#readOwnerIds(session);
        } catch (error) {
            // Never publish a partial scan or let a failed or cancelled older request clear newer state.
            if (scan === this.#connectionScan && routing === this.#connectionRouting && !session.signal?.aborted) {
                this.#clearConnectionIdentities();
            }
            throw error;
        }
        if (routing !== this.#connectionRouting) throw new Error("Connection routing changed during admission.");
        if (scan === this.#connectionScan) this.#connectionIdentities = new Map(identities.map(identity => [identity.id, identity]));

        // Only the most specific whole-segment matches participate in ambiguity detection.
        if (identityId !== null && !owners.has(identityId)) throw routingError("identity-not-found");
        let record, ambiguous = false;
        for (const candidate of records) {
            if (!owners.has(candidate.identityId) || (identityId !== null && candidate.identityId !== identityId) ||
                !matchesRealm(target, candidate.realm)) continue;
            if (!record || candidate.realm.length > record.realm.length) {
                record = candidate;
                ambiguous = false;
            } else if (candidate.realm.length === record.realm.length) ambiguous = true;
        }
        if (!record) throw routingError("connection-not-found");
        if (ambiguous) throw routingError("connection-ambiguous");
        return {record, routing};
    }

    async #fetchConnection(metadata, {identity, connection, identityId}, request) {
        // Admit the route before requesting the one-shot body or reading credentials.
        const session = await this.#session(request);
        const target = requestTarget(metadata.url);
        const explicit = connection !== undefined;
        const admit = operation => this.withResourceScope(undefined, session, operation);
        const check = () => this.assertSession(session);
        const assertRouting = selected => {
            check();
            if (selected.routing !== this.#connectionRouting) throw new Error("Connection routing changed during admission.");
        };
        const {record, provider} = await admit(async admitted => {
            // A handle verifies its original UUID; only an unscoped reference resolves through the name index.
            if (identity !== undefined) {
                const owner = identityId === null ? await this.#ownerRegistry.getByName(identity, admitted.signal)
                    : await this.#ownerRegistry.get(identityId, admitted.signal);
                if (!owner || owner.name !== identity) throw routingError("identity-not-found");
                identityId ??= owner.id;
            }
            const selected = await (explicit ? this.#selectExplicitConnection(target, identityId, connection, admitted)
                : this.#selectConnection(target, identityId, admitted));
            assertRouting(selected);
            const {record} = selected;
            const provider = getProvider(record.authType);
            this.#checkConnectionTransport(record.realm, provider);
            provider.validateHeaders?.(new Headers(metadata.headers));
            provider.validateMethod?.(metadata.method);
            this.#trackConnectionOperation(record.id, request);
            this.#trackConnectionOperation("identity:" + record.identityId, request);
            return {record, provider};
        });
        const assertSelected = async admitted => {
            // Preserve automatic route checks; an explicit selection rechecks only its admitted UUIDs and snapshot.
            let selected;
            if (explicit) {
                const routing = this.#connectionRouting;
                if (!await this.#ownerRegistry.get(record.identityId, admitted.signal)) throw routingError("identity-not-found");
                selected = {record:await this.#readConnectionById(record.identityId, record.id, admitted), routing};
            } else selected = await this.#selectConnection(target, identityId, admitted);
            this.#assertConnectionSnapshot(selected.record, record);
            if (explicit) this.#validateConnectionRecord(selected.record);
            return selected;
        };
        const body = await request.body();
        try {
            // Revalidate after upload handoff and release admission before provider execution.
            const saved = await admit(async admitted => {
                const selected = await assertSelected(admitted);
                assertRouting(selected);
                const serialized = await this.#decryptConnectionConfiguration(record, admitted);
                assertRouting(selected);
                return serialized;
            });
            const native = makeRequest(metadata, body, session.signal);
            const data = await this.#prepareConnectionConfiguration(provider, saved, check, true);
            let usedRecord, usedAt, outboundResponse;
            const result = await provider.fetch(native, data, Object.freeze({realm:record.realm, signal:session.signal, check,
                allocateDigestNonceCount:(realm, nonce) => this.#allocateDigestNonceCount(record, session, realm, nonce),
                fetch:async outbound => {
                    // Box the network Promise so the lock callback settles at dispatch, before response headers.
                    const {pending, current} = await admit(async admitted => {
                        const selected = await assertSelected(admitted);
                        assertRouting(selected);
                        const pending = guardedFetch(outbound, record.realm, session.signal, check);
                        void pending.catch(() => {});
                        return {pending, current:selected.record};
                    });
                    const response = await pending;
                    usedRecord = current;
                    usedAt = Date.now();
                    outboundResponse = response;
                    return response;
                }}));
            if (usedRecord && result === outboundResponse && isHttpResponse(result)) {
                await this.#recordConnectionUsage(usedRecord, usedAt, session);
            }
            if (session.signal.aborted) void result?.body?.cancel().catch(() => {});
            check();
            return result;
        } finally {
            // Release an upload stream if execution failed before Fetch took ownership.
            if (body instanceof ReadableStream && !body.locked) void body.cancel().catch(() => {});
        }
    }

    async #testConnection(options, request) {
        // Admit a saved name or a draft under its explicit independent owner.
        const {identityId, name} = options;
        const session = await this.#session(request);
        const check = () => this.assertSession(session);
        const admit = operation => this.withResourceScope({identityId}, session, operation);
        const {record, provider, realm, target, configuration} = await admit(async admitted => {
            const expected = Object.hasOwn(options, "expectedId") ? options : undefined;
            const record = name === undefined ? undefined : await this.#requiredConnection(identityId, name, admitted, expected);
            const provider = getProvider(record?.authType ?? options.authType);
            const realm = record?.realm ?? normalizeRealm(options.realm);
            this.#checkConnectionTransport(realm, provider);
            const target = requestTarget(options.url ?? realm);
            if (!matchesRealm(target, realm)) throw new TypeError("Test URL must be within the Connection's realm.");
            this.#trackConnectionOperation("identity:" + identityId, request);
            if (record) this.#trackConnectionOperation(record.id, request);
            const configuration = record ? await this.#decryptConnectionConfiguration(record, admitted) : options.authInfo;
            return {record, provider, realm, target, configuration};
        });
        const data = await this.#prepareConnectionConfiguration(provider, configuration, check, !!record);

        // Recheck the admitted record at every dispatch without performing global routing.
        const native = makeRequest({url:target.href, method:"GET", mode:"cors"}, undefined, session.signal);
        const now = () => globalThis.performance?.now() ?? Date.now();
        let started, preflightError, response, duration, usedRecord, usedAt, outboundResponse;
        let dispatched = false;
        try {
            response = await provider.fetch(native, data, Object.freeze({realm, signal:session.signal, check,
                allocateDigestNonceCount:(realm, nonce) => this.#allocateDigestNonceCount(record, session, realm, nonce),
                fetch:async outbound => {
                    let dispatch;
                    try {
                        dispatch = await admit(async admitted => {
                            let current;
                            if (record) {
                                current = await this.#readOwnedConnections(identityId, admitted, record.name);
                                assertExpectedRecord(current, {expectedId:record.id, expectedRevision:record.revision});
                                this.#assertConnectionSnapshot(current, record);
                                this.#validateConnectionRecord(current);
                            }
                            check();
                            if (outbound?.method !== "GET" || outbound.body !== null) throw new TypeError("Invalid Connection test request.");
                            started ??= now();
                            const pending = guardedFetch(outbound, realm, session.signal, check);
                            dispatched = true;
                            void pending.catch(() => {});
                            return {pending, current};
                        });
                    } catch (error) { preflightError = error; throw error; }
                    const result = await dispatch.pending;
                    usedRecord = dispatch.current;
                    usedAt = Date.now();
                    outboundResponse = result;
                    return result;
                }}));

            // Release the body immediately and return only local diagnostics.
            duration = Math.max(0, Math.round(now() - started));
            if (response instanceof Response && response.body) void response.body.cancel().catch(() => {});
            check();
            if (!isHttpResponse(response) || response !== outboundResponse || !Number.isSafeInteger(duration)) {
                throw new TypeError("Unable to complete the connection test.");
            }
        } catch (error) {
            check();
            // A failed exchange records a test outcome without counting as operational use.
            if (record && dispatched && !preflightError) {
                await this.#recordConnectionUsage(record, undefined, session, {completedAt:Date.now(), succeeded:false});
                check();
            }
            if (error instanceof ConnectionDiagnosticError || error instanceof MlDsaUnsupportedError) throw error;
            throw preflightError ?? new TypeError("Unable to complete the connection test.");
        }
        if (usedRecord) await this.#recordConnectionUsage(usedRecord, usedAt, session, {completedAt:Date.now(), succeeded:response.ok});
        check();
        return {status:response.status, statusText:"", duration};
    }

    #assertConnectionSnapshot(current, record) {
        // Preserve the original authenticated name, owner and exact credential generation.
        this.#assertNamedSnapshot(current, record, connectionNamePurpose, "Connection");
        if (!sameBytes(current.authInfo?.iv, record.authInfo.iv) || !sameBytes(current.authInfo?.ciphertext, record.authInfo.ciphertext)) {
            throw new Error("Connection configuration changed during admission.");
        }
    }

    async #decryptConnectionConfiguration(record, session) {
        // Open only the selected credentials under admission and keep them operation-local.
        try {
            const text = await decryptText(session.key, record.authInfo, connectionPurpose(record, "authInfo"));
            this.assertSession(session);
            return JSON.parse(text);
        } catch (error) {
            this.assertSession(session);
            throw new Error("Connection configuration cannot be validated or is damaged.", {cause:error});
        }
    }

    async #prepareConnectionConfiguration(provider, configuration, check, saved) {
        // Provider validation may import signing keys. Run it outside lifecycle admission.
        try { return await validateData(provider, configuration, check); }
        catch (error) {
            check();
            if (error instanceof MlDsaUnsupportedError) throw error;
            if (saved) throw new Error("Connection configuration cannot be validated or is damaged.");
            throw new TypeError("Check the provider configuration.");
        }
    }

    async #addPasskey(options, request) {
        // Register a WebAuthn passkey that wraps the vault key.
        checkCredentials("passkeys.add", options);
        const id = checkPasskeyId(options?.id);
        const label = Object.hasOwn(options, "label") ? checkLabel(options.label) : "";
        const description = options?.description === undefined ? "" : checkDescription(options.description);
        const password = checkPassword(options.password);
        const session = await this.#session(request);
        const check = () => this.assertSession(session);
        const authentication = request?.authentication ?? this.#authentication;
        authentication.requireSupport(true);
        const metadata = await this.#loadMetadata(check, session.signal);
        check();

        const authenticatedDek = await this.#unwrapWithPassword(password, metadata, check);
        authenticatedDek.fill(0);
        check();

        // Reject an occupied ID before prompting and exclude enrolled credentials.
        const records = await this.#readRecord(PASSKEY_STORE, store => store.getAll(), session);
        check();
        if (records.some(record => record.id === id)) throw new Error(`Passkey ID '${id}' is already in use.`);
        const existing = records.map(validatePasskey);
        const prfSalt = randomBytes(32);
        const credential = await authentication.create({publicKey:{
            challenge: randomBytes(32),
            rp: {name:"XShell"},
            user: {id:bytes(metadata.user.id, 32), name:metadata.user.name, displayName:label || id},
            pubKeyCredParams: [{type:"public-key", alg:-7}, {type:"public-key", alg:-257}],
            timeout: 60_000,
            attestation: "none",
            authenticatorSelection: {residentKey:"preferred", userVerification:"required"},
            excludeCredentials: existing.map(record => ({type:"public-key", id:base64urlDecode(record.credentialId)})),
            extensions: {prf:{eval:{first:prfSalt}}}
        }});

        // Confirm PRF support and fall back to an assertion when creation does not return an evaluation.
        let prfOutput = credential.prfOutput;
        let credentialId, passkeyKey;
        try {
            check();
            credentialId = getCredentialId(credential);
            if (existing.some(record => record.credentialId === credentialId)) {
                throw new Error("This passkey is already registered for the local vault.");
            }
            if (!credential.prfEnabled) throw new Error("The new passkey does not support the WebAuthn PRF extension.");
            if (!prfOutput) {
                const assertion = await this.#requestAssertion(authentication, [{type:"public-key", id:base64urlDecode(credentialId)}],
                    {prf:{eval:{first:prfSalt}}});
                prfOutput = assertion.prfOutput;
                check();
                if (getCredentialId(assertion) !== credentialId) {
                    throw new Error("WebAuthn returned a different credential while confirming PRF support.");
                }
            }
            if (!prfOutput) throw new Error("The new passkey did not return a WebAuthn PRF result.");
            passkeyKey = await derivePasskeyKey(prfOutput, metadata, credentialId);
        } finally {
            prfOutput?.fill(0);
        }

        // Wrap the DEK in the newly authenticated credential's context.
        check();
        const rawDek = await this.#unwrapWithPassword(password, metadata, check);
        let wrappedDek;
        try {
            check();
            wrappedDek = await encrypt(passkeyKey, rawDek, `wrapped-dek:passkey:${metadata.vaultId}:${credentialId}`);
        } finally {
            passkeyKey = null;
            rawDek.fill(0);
        }
        check();

        const record = {
            id,
            credentialId,
            version: AUTH_RECORD_VERSION,
            label,
            description,
            prfSalt,
            wrappedDek,
            ...this.#newNamedRevision()
        };
        const info = await passkeyInfo(record);
        // Serialize enrollment with password changes as well as concurrent registrations.
        await this.#writeRecord([PASSKEY_STORE, META_STORE], session, (store, transaction) =>
            [store.getAll(), transaction.objectStore(META_STORE).get(VAULT_ID)], (store, [registrations, current]) => {
            validateMetadata(current);
            if (current.vaultId !== metadata.vaultId || !samePasswordWrapper(metadata.password, current.password)) {
                throw new Error("Vault password metadata changed during enrollment.");
            }
            if (registrations.some(item => item.id === id)) throw new Error(`Passkey ID '${id}' is already in use.`);
            if (registrations.some(item => item.credentialId === credentialId)) {
                throw new Error("This passkey is already registered for the local vault.");
            }
            return store.add(record);
        });
        this.#notifyChanged("passkey", "saved");
        check();
        return info;
    }

    async #listPasskeys() {
        // List non-sensitive metadata for registered passkeys.
        await this.#ready;
        if (!this.#metadata) return [];
        validateMetadata(this.#metadata);
        const records = await this.#loadPasskeys();
        const inventory = await Promise.all(records.map(passkeyInfo));
        return inventory.sort((left, right) => left.createdAt.localeCompare(right.createdAt));
    }

    async #updatePasskey(id, options, preconditions = {}, request) {
        // Validate the editable metadata without accepting identity or cryptographic fields.
        checkPasskeyId(id);
        checkPasskeyArguments("passkeys.update", [id, options, preconditions]);
        const metadata = {};
        if (Object.hasOwn(options, "label")) metadata.label = checkLabel(options.label);
        if (Object.hasOwn(options, "description")) metadata.description = checkDescription(options.description);

        // Merge with the current registration and advance its revision in the same transaction.
        const session = await this.#session(request);
        const observed = await this.#observePasskey(id, preconditions, session);
        await this.#writeRecord(PASSKEY_STORE, session, store => store.get(id), (store, existing) => {
            this.#requirePasskey(existing, observed);
            if (!existing) throw new Error("The selected passkey is not registered in this local vault.");
            const current = validatePasskey(existing);
            return store.put({...current, ...metadata, ...this.#nextNamedRevision(current, "Passkey")});
        });
        this.#notifyChanged("passkey", "saved");
        this.assertSession(session);
    }

    async #removePasskey(id, preconditions = {}, request) {
        // Remove a registered passkey from the vault.
        checkPasskeyId(id);
        checkPasskeyArguments("passkeys.remove", [id, preconditions]);
        const session = await this.#session(request);
        const observed = await this.#observePasskey(id, preconditions, session);
        let removed = false;
        await this.#writeRecord(PASSKEY_STORE, session, store => store.get(id), (store, existing) => {
            this.#requirePasskey(existing, observed);
            if (!existing) return;
            validatePasskey(existing);
            removed = true;
            return store.delete(id);
        });
        if (removed) this.#notifyChanged("passkey", "removed");
        this.assertSession(session);
    }

    async #observePasskey(id, {expectedRegistration, expectedRevision}, session) {
        // Derive the opaque identity outside IndexedDB, then carry the exact snapshot into the write transaction.
        if (expectedRegistration === undefined) return;
        const current = await this.#readRecord(PASSKEY_STORE, store => store.get(id), session);
        if (!current || validatePasskey(current).revision !== expectedRevision || await passkeyRegistration(current) !== expectedRegistration) {
            throw routingError("vault-passkey-conflict");
        }
        return current;
    }

    #requirePasskey(current, observed) {
        // Recheck the revision and the full immutable registration within the same transaction as the mutation.
        if (observed && (!current || validatePasskey(current).revision !== observed.revision || !samePasskeyRegistration(current, observed))) {
            throw routingError("vault-passkey-conflict");
        }
    }

    #validateNamedRecord(record, kind = "Secret", version = RESOURCE_RECORD_VERSION, legacy = false) {
        // Validate the UUID-backed record shape before using encrypted fields.
        if (!record || record.version !== version) throw storageError("vault-format-unsupported", `${kind} uses an unsupported encrypted format.`);
        if (typeof record.id !== "string" || !UUID_PATTERN.test(record.id) || typeof record.name !== "string" || !record.name.trim() ||
            typeof record.createdAt !== "string" || typeof record.modifiedAt !== "string" || !validLastUsedAt(record.lastUsedAt) ||
            !["label", "description"].every(field => bytes(record[field]?.iv, 12) && bytes(record[field]?.ciphertext)?.length >= 16)) {
            throw new Error(`${kind} identity metadata is damaged.`);
        }
        if (!isSlug(record.name)) throw storageError("vault-resource-name-incompatible");
        const {identityId, ownerScope} = record;
        if (legacy ? identityId !== null || ownerScope !== "" :
            typeof identityId !== "string" || !UUID_PATTERN.test(identityId) || (version === RESOURCE_RECORD_VERSION &&
                Object.hasOwn(record, "ownerScope") && ownerScope !== identityId)) {
            throw new Error(`${kind} ownership metadata is damaged.`);
        }
        recordRevision(record, kind);
        return record;
    }

    async #secretInfo(record, session) {
        // Authenticate the index entry and decrypt metadata for inspection.
        this.#validateNamedRecord(record);
        await this.#authenticateName(record, session, secretNamePurpose, "Secret");
        const [label, description] = await this.#readFields(record, session, secretPurpose, ["label", "description"], "Secret");
        return {
            id: record.id,
            identityId: record.identityId,
            name: record.name,
            label,
            description,
            createdAt: record.createdAt,
            modifiedAt: record.modifiedAt,
            lastUsedAt: record.lastUsedAt,
            revision: recordRevision(record)
        };
    }

    #resourceIdentity(session, id = newRecordId()) {
        // Persist only the validated selector and the independent encrypted record version.
        return {id, identityId:checkIdentityId(session.scope?.identityId), version:RESOURCE_RECORD_VERSION};
    }

    #namedIndex(store, name, session) {
        return store.index(NAME_INDEX).get([checkIdentityId(session.scope?.identityId), name]);
    }

    async #findNamedRecord(storeName, name, session) {
        // A hit must match the requested name and scope before any authenticated use.
        const record = await this.#readRecord(storeName, store => this.#namedIndex(store, name, session), session);
        if (record && (record.name !== name || record.identityId !== session.scope.identityId)) {
            throw new Error("Vault resource index returned an inconsistent name or ownership scope.");
        }
        return record;
    }

    async #listNamedInfo(storeName, request, project) {
        // Index and authenticate only the admitted owner's records.
        const session = await this.#session(request);
        const identityId = checkIdentityId(session.scope?.identityId);
        const records = await this.#readRecord(storeName, store => store.index(OWNER_INDEX).getAll(identityId), session);
        if (records.some(record => record.identityId !== identityId)) {
            throw new Error("Vault resource index returned an inconsistent ownership scope.");
        }
        // Settle all projections while admission is still held.
        const results = await Promise.allSettled(records.map(record => project(record, session)));
        return results.map(result => {
            if (result.status === "rejected") throw result.reason;
            return result.value;
        }).sort((left, right) => left.name.localeCompare(right.name));
    }

    async #hasNamedRecord(storeName, name, kind, request) {
        // Authenticate existence within the current Identity and Vault session.
        checkResourceName(name, kind);
        const session = await this.#session(request);
        const record = await this.#findNamedRecord(storeName, name, session);
        if (!record) return false;
        await this.#authenticateResourceOwner(storeName, record, session);
        return true;
    }

    async #authenticateResourceOwner(storeName, record, session) {
        // The encrypted name proves ownership without opening confidential payloads.
        if (storeName === KEY_STORE) return this.#authenticateKeyName(record, session);
        if (storeName === CERTIFICATE_STORE) {
            this.#validateCertificateRecord(record);
            return this.#authenticateName(record, session, certificateNamePurpose, "Certificate");
        }
        this.#validateNamedRecord(record);
        await this.#authenticateName(record, session, secretNamePurpose, "Secret");
    }

    async #authenticateName(record, session, purpose, kind) {
        // Authenticate the exact indexed name before relying on its identity.
        this.assertSession(session);
        try {
            const name = await decryptText(session.key, record.authenticatedName, purpose(record));
            if (name !== JSON.stringify(record.name)) throw new Error("Indexed name does not match.");
        } catch (error) {
            this.assertSession(session);
            throw new Error(`${kind} authenticated name cannot be decrypted or is damaged.`, {cause:error});
        }
        this.assertSession(session);
    }

    #assertNamedSnapshot(current, verified, purpose, kind) {
        // Match the authenticated name and owner while allowing independently committed metadata changes.
        if (!current || current.id !== verified.id || current.name !== verified.name || current.version !== verified.version ||
            current.createdAt !== verified.createdAt || current.ownerScope !== verified.ownerScope || purpose(current) !== purpose(verified) ||
            !sameBytes(verified.authenticatedName.iv, current.authenticatedName?.iv) ||
            !sameBytes(verified.authenticatedName.ciphertext, current.authenticatedName?.ciphertext)) {
            throw new Error(`${kind} '${verified.name}' changed during the operation.`);
        }
    }

    #newNamedRevision() {
        // Start new records with one shared creation and modification timestamp.
        const timestamp = new Date().toISOString();
        return {createdAt:timestamp, modifiedAt:timestamp, lastUsedAt:null, revision:1};
    }

    #nextNamedRevision(record, kind) {
        // Advance the persisted revision using the current record in the transaction.
        const revision = recordRevision(record, kind);
        if (revision === Number.MAX_SAFE_INTEGER) throw new RangeError(`${kind} revision cannot exceed the maximum safe integer.`);
        return {modifiedAt:new Date().toISOString(), revision:revision + 1};
    }

    #updateNamedRecord(storeName, record, fields, purpose, session, kind, validate) {
        // Merge with the current revision only after confirming the immutable identity.
        return this.#writeRecord(storeName, session, store => this.#namedIndex(store, record.name, session), (store, current) => {
            assertNamedPrecondition(current, session.scope);
            this.#assertNamedSnapshot(current, record, purpose, kind);
            validate(current);
            return store.put({...current, ...fields, ...this.#nextNamedRevision(current, kind)});
        });
    }

    #deleteNamedRecord(storeName, record, purpose, session, kind) {
        // Delete only the identity whose name was authenticated before this transaction.
        return this.#writeRecord(storeName, session, store => this.#namedIndex(store, record.name, session), (store, current) => {
            this.assertSession(session);
            assertNamedPrecondition(current, session.scope);
            this.#assertNamedSnapshot(current, record, purpose, kind);
            this.#validateNamedRecord(current, kind);
            return store.delete(current.id);
        });
    }

    async #saveIndexedName(name, write, kind = "key") {
        // Translate unique-index conflicts after the write transaction fails.
        try { await write(); }
        catch (error) {
            if (error?.name === "ConstraintError") throw new Error(`A ${kind} named '${name}' already exists.`, { cause:error });
            throw error;
        }
    }

    #metadataFields(metadata, creating) {
        // Default both fields on creation; an update carries only explicitly supplied fields.
        return creating ? {label:"", description:"", ...metadata} : metadata;
    }

    async #encryptFields(key, record, purpose, fields) {
        // Independently encrypt selected fields, even when explicitly cleared.
        return Object.fromEntries(await Promise.all(Object.entries(fields).map(async ([field, value]) =>
            [field, await encryptText(key, value, purpose(record, field))])));
    }

    async #readFields(record, session, purpose, fields, kind) {
        // Keep field-specific authentication and error context while sharing decryption and cleanup.
        this.assertSession(session);
        const values = await Promise.all(fields.map(async field => {
            try { return await decryptText(session.key, record[field], purpose(record, field)); }
            catch (error) {
                this.assertSession(session);
                const context = kind === "Secret" ? `Secret ${field}` : `${kind} metadata`;
                throw new Error(`${context} cannot be decrypted or is damaged.`, {cause:error});
            }
        }));
        this.assertSession(session);
        return values;
    }

    #keyInfo(record, parameters, label, description) {
        // Project only contract fields and return a fresh usages array.
        const { id, identityId, name, publicKey, fingerprint, createdAt, modifiedAt, lastUsedAt, revision } = record;
        return { id, identityId, name, label, description, ...parameters, usages:[...KEY_USAGES], publicKey, fingerprint, createdAt, modifiedAt, lastUsedAt, revision };
    }

    #validateKeyRecord(record, legacy = false) {
        // Require an explicit supported identity before using any persisted value as AAD.
        this.#validateNamedRecord(record, "Key", RESOURCE_RECORD_VERSION, legacy);
        if (typeof record.publicKey !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/u.test(record.publicKey) ||
            typeof record.fingerprint !== "string" || !/^[0-9a-f]{64}$/u.test(record.fingerprint)) {
            throw new Error("Key public metadata is damaged.");
        }
        try { return keyParameters(record); }
        catch (error) { throw new Error("Key algorithm parameters are damaged.", { cause:error }); }
    }

    async #authenticateKeyName(record, session) {
        // Validate the public key identity bound to the indexed name.
        const parameters = this.#validateKeyRecord(record);
        await this.#authenticateName(record, session, keyNamePurpose, "Key");
        return parameters;
    }

    async #readKeyInfo(record, session) {
        // Return only public identity and descriptive metadata.
        const parameters = await this.#authenticateKeyName(record, session);
        const [label, description] = await this.#readFields(record, session, keyPurpose, ["label", "description"], "Key");
        this.assertSession(session);
        return this.#keyInfo(record, parameters, label, description);
    }

    #validateCertificateRecord(record, legacy = false) {
        // Validate persisted fields before incorporating them into authenticated data.
        this.#validateNamedRecord(record, "Certificate", RESOURCE_RECORD_VERSION, legacy);
        if (!isCertificateFormat(record.type, record.format) || !Number.isSafeInteger(record.size) ||
            record.size < 1 || record.size > MAX_CERTIFICATE_SIZE ||
            typeof record.fingerprint !== "string" || !/^[0-9a-f]{64}$/u.test(record.fingerprint)) {
            throw new Error("Certificate file identity is damaged.");
        }
    }

    async #readCertificateMetadata(record, session, fields) {
        // Authenticate the selected metadata independently of the payload.
        const values = await this.#readFields(record, session, certificatePurpose, fields, "Certificate");
        try {
            if (fields[0] === "fileName") checkCertificateFileName(values[0]);
            return values;
        } catch (error) {
            this.assertSession(session);
            throw new Error("Certificate metadata cannot be decrypted or is damaged.", { cause:error });
        }
    }

    async #readCertificateInfoFields(record, session) {
        // Authenticate the selected name before reading the descriptive fields.
        this.#validateCertificateRecord(record);
        await this.#authenticateName(record, session, certificateNamePurpose, "Certificate");
        return this.#readCertificateMetadata(record, session, ["fileName", "label", "description"]);
    }

    #certificateInfo(record, [fileName, label, description]) {
        // Project metadata without exposing internal encrypted fields.
        const {id, identityId, name, type, format, size, fingerprint, createdAt, modifiedAt, lastUsedAt, revision} = record;
        return {id, identityId, name, label, description, type, format, fileName, size, fingerprint, createdAt, modifiedAt, lastUsedAt, revision};
    }

    #requestAssertion(authentication, allowCredentials, extensions) {
        // Require user verification for unlocking and fallback PRF evaluations alike.
        return authentication.get({publicKey:{challenge:randomBytes(32), allowCredentials, userVerification:"required", timeout:60_000, extensions}});
    }

    async #loadPasskeys(check, signal) {
        // Validate registrations before exposing metadata or using credentials.
        const records = await this.#storage.read(PASSKEY_STORE, store => store.getAll(), check, signal);
        return records.map(validatePasskey);
    }

    async #activate(rawDek, metadata, epoch, operation, signal, registration) {
        // Install a non-extractable DEK only if authentication is still current.
        const check = () => this.#assertAuthentication(epoch, operation, signal);
        check();
        const dek = await importDek(rawDek);
        rawDek.fill(0);
        check();

        // Complete the deferred version transition before rechecking the latest credentials and settings.
        await this.#cleanupLegacyResources(dek, check, signal);

        // Read the latest authentication records together, after any queued password or registration writes.
        const [current, passkey] = registration ? await this.#storage.read([META_STORE, PASSKEY_STORE], (store, transaction) =>
            [store.get(VAULT_ID), transaction.objectStore(PASSKEY_STORE).get(registration.id)], check, signal) :
            [await this.#loadMetadata(check, signal)];
        check();
        validateMetadata(current);
        if (current.vaultId !== metadata.vaultId) throw new Error("Vault identity changed during authentication.");
        if (registration && (!passkey || !samePasskeyRegistration(validatePasskey(passkey), registration))) throw routingError("vault-passkey-conflict");
        if (!registration && !samePasswordWrapper(metadata.password, current.password)) {
            throw new Error("Vault password metadata changed during authentication.");
        }
        this.#metadata = current;
        this.#startSession(dek);
        return {epoch:epoch + 1, signal};
    }

    async #cleanupLegacyResources(key, check, signal) {
        // The v5 schema fence leaves v4 candidates intact until their null owner can be authenticated.
        const marker = await this.#storage.read(META_STORE, store => store.getKey(LEGACY_CLEANUP_ID), check, signal);
        if (marker === undefined) return;
        const inventory = await this.#storage.read(NAMED_STORES, (_, transaction) =>
            NAMED_STORES.map(name => transaction.objectStore(name).getAll()), check, signal);
        const selected = [];
        for (const [index, records] of inventory.entries()) {
            const collection = NAMED_STORES[index];
            const [, kind, purpose] = ORPHAN_COLLECTIONS[collection];
            for (const record of records) {
                if (record.identityId !== null || record.ownerScope !== "") continue;
                try {
                    // Verify every encrypted field before treating the v4 representation as intentional.
                    this.#validateOrphanCandidate(collection, record, true);
                    if (await decryptText(key, record.authenticatedName, purpose(record, "name")) !== JSON.stringify(record.name)) {
                        throw new Error("Indexed name does not match.");
                    }
                    const fields = [["label", "label"], ["description", "description"],
                        ...(collection === CERTIFICATE_STORE ? [["fileName", "fileName"], ["data", "data"]]
                            : collection === KEY_STORE ? [["privateKey", "private"]] : [[null, "value"]])];
                    for (const [field, context] of fields) {
                        check();
                        const plaintext = await decrypt(key, field === null ? record : record[field], purpose(record, context));
                        plaintext.fill(0);
                    }
                    selected.push({collection, record, purpose, kind, fields});
                } catch (error) {
                    check();
                    throw Object.assign(storageError("vault-ownership-cleanup-damaged"), {cause:error});
                }
            }
        }

        // Recheck the authenticated snapshots and clear all selected records and the marker atomically.
        await this.#storage.write([META_STORE, ...NAMED_STORES], (store, transaction) =>
            [store.getKey(LEGACY_CLEANUP_ID), ...selected.map(({collection, record}) => transaction.objectStore(collection).get(record.id))],
        (store, [pending, ...current], transaction) => {
            if (pending === undefined) return;
            for (const [index, {record, purpose, kind, fields}] of selected.entries()) {
                const item = current[index];
                this.#assertNamedSnapshot(item, record, value => purpose(value, "name"), kind);
                if (item.revision !== record.revision || fields.some(([field]) => {
                    const before = field === null ? record : record[field], after = field === null ? item : item[field];
                    return !sameBytes(before.iv, after?.iv) || !sameBytes(before.ciphertext, after?.ciphertext);
                })) throw storageError("vault-ownership-cleanup-damaged");
            }
            return [...selected.map(({collection, record}) => transaction.objectStore(collection).delete(record.id)), store.delete(LEGACY_CLEANUP_ID)];
        }, check, signal);
    }

    #assertAuthentication(epoch, operation, signal) {
        // Cancellation is specific to the authentication operation even before there is an active key.
        if (signal?.aborted) throw signal.reason;
        try { this.#assertCurrent(epoch, false); }
        catch (error) { throw new Error(`Vault was locked during ${operation}.`, {cause:error}); }
    }

    #startSession(dek) {
        // Invalidate the old session and establish the new deadline when the key is installed.
        this.#epoch++;
        this.#cancelOwnershipSession();
        this.#clearConnectionIdentities();
        this.#digestNonceCounts.clear();
        this.#storage.abortProtected();
        this.#invalidate("session", true);
        this.#stopExpirationTimer();
        this.#key = dek;
        const minutes = this.sessionMinutes;
        this.#expiresAt = minutes === 0 ? null : Date.now() + minutes * 60_000;
        if (this.#expiresAt !== null) this.#scheduleExpiration();
        this.#setStatus("unlocked", true);
    }

    #lockIfExpired() {
        // Enforce the deadline even when the browser has suspended the timer.
        if (this.#expiresAt === null || this.#expiresAt > Date.now()) return false;
        this.#lock();
        return true;
    }

    #scheduleExpiration() {
        // Recheck the deadline when the timer fires, including after clock changes.
        this.#expirationTimer = globalThis.setTimeout(() => {
            this.#expirationTimer = null;
            if (!this.#lockIfExpired()) this.#scheduleExpiration();
        }, Math.min(this.#expiresAt - Date.now(), 2_147_483_647));
        this.#expirationTimer?.unref?.();
    }

    #stopExpirationTimer() {
        if (this.#expirationTimer !== null) globalThis.clearTimeout(this.#expirationTimer);
        this.#expirationTimer = null;
    }

    async #unwrapWithPassword(password, metadata, check) {
        // Unwrap the vault key with the persisted password-derived key.
        const { kdf, wrappedDek } = validateMetadata(metadata).password;
        const key = await derivePasswordKey(password, kdf);
        check();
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

    async #loadMetadata(check, signal) {
        // Load and validate the current vault metadata from IndexedDB.
        const metadata = await this.#storage.read(META_STORE, store => store.get(VAULT_ID), check, signal);
        check();
        if (!metadata) {
            this.#metadata = null;
            this.#setStatus("uninitialized");
            throw new Error("Vault is not initialized.");
        }
        return validateMetadata(metadata);
    }

    async #session(request) {
        // Capture the active epoch for internal callers and retain the admitted epoch for worker requests.
        const context = request ?? {epoch:this.sessionEpoch()};
        if (context.epoch === null) throw new Error("Vault is locked.");
        this.assertSession(context);
        await this.#ready;
        this.assertSession(context);
        return {...context, key:this.#key};
    }

    #assertCurrent(epoch, requireKey = true) {
        // Reject work that was invalidated by locking or a newer operation.
        if (epoch === this.#epoch) this.#lockIfExpired();
        if (epoch !== this.#epoch || (requireKey && (this.#status !== "unlocked" || !this.#key))) {
            throw new Error("Vault was locked during the operation.");
        }
    }

    #cancelOwnershipSession() {
        this.#ownershipSession.abort(new Error("Vault was locked during the operation."));
        this.#ownershipSession = new AbortController();
    }

    #readRecord(storeName, read, session) {
        // Make confidential reads abortable throughout their transaction.
        return this.#storage.read(storeName, read, () => this.assertSession(session), session.signal);
    }

    async #recordUsage(storeName, record, usedAt, session) {
        // Skip the transaction entirely when the available snapshot already covers this minute.
        if (!shouldUpdateLastUsedAt(record.lastUsedAt, usedAt)) return;
        try {
            await this.#writeRecord(storeName, session, store => store.get(record.id), (store, current) => {
                // Use the stable UUID, or match the original registration when the ID is caller-assigned.
                if (!current || current.id !== record.id || current.version !== record.version || current.createdAt !== record.createdAt) return;
                if (storeName === PASSKEY_STORE && !samePasskeyRegistration(current, record)) return;

                // Match the authenticated name and owner before applying usage to the current resource.
                if (storeName === SECRET_STORE) this.#assertNamedSnapshot(current, record, secretNamePurpose, "Secret");
                if (storeName === KEY_STORE) this.#assertNamedSnapshot(current, record, keyNamePurpose, "Key");

                // Recheck against committed data and preserve all current configuration and ciphertext.
                if (!validLastUsedAt(current.lastUsedAt) || !shouldUpdateLastUsedAt(current.lastUsedAt, usedAt)) return;
                return store.put({...current, lastUsedAt:new Date(usedAt).toISOString()});
            });
        } catch {
            // Usage is best effort; callers still enforce their original session and cancellation checks.
        }
    }

    #usageSession(session) {
        // Bound optional work without altering the caller's session or releasing an unsettled write.
        const deadline = AbortSignal.timeout(USAGE_TIMEOUT);
        return {...session, signal:session.signal ? AbortSignal.any([session.signal, deadline]) : deadline};
    }

    async #recordAssociatedUsage(storeName, record, usedAt, session) {
        // The resource and Identity transactions can fail and retry independently under the existing admission.
        await this.#recordUsage(storeName, record, usedAt, this.#usageSession(session));
        await this.#recordIdentityUsage(record.identityId, usedAt, this.#usageSession(session));
    }

    async #recordIdentityUsage(identityId, usedAt, session) {
        try {
            this.assertSession(session);
            await this.#ownerRegistry.recordUsage(identityId, usedAt, session.signal, () => this.assertSession(session));
        } catch { /* Informational usage never changes a valid operation's result. */ }
    }

    async #recordConnectionUsage(record, usedAt, session, test) {
        // Recheck owner and credentials before the best-effort write, after remote execution.
        try {
            await this.withResourceScope({identityId:record.identityId}, this.#usageSession(session), async admitted => {
                // Run independent writes with independent deadlines after authoritative owner admission.
                const work = {...admitted, signal:AbortSignal.any([session.signal, this.#ownershipSession.signal])};
                if (usedAt !== undefined && shouldUpdateLastUsedAt(record.lastUsedAt, usedAt)) try {
                    await this.#writeRecord(CONNECTION_STORE, this.#usageSession(work), store => store.get(record.id), (store, latest) => {
                        this.#assertConnectionSnapshot(latest, record);
                        this.#validateConnectionRecord(latest);
                        if (shouldUpdateLastUsedAt(latest.lastUsedAt, usedAt)) {
                            return store.put({...latest, lastUsedAt:new Date(usedAt).toISOString()});
                        }
                    });
                } catch { /* Resource usage can fail independently of Identity usage. */ }
                if (usedAt !== undefined) {
                    // A credential replacement is allowed under shared admission; verify the exact generation again.
                    const usage = this.#usageSession(work);
                    const current = await this.#readRecord(CONNECTION_STORE, store => store.get(record.id), usage);
                    this.#assertConnectionSnapshot(current, record);
                    this.#validateConnectionRecord(current);
                    await this.#recordIdentityUsage(record.identityId, usedAt, usage);
                }
                if (test) {
                    // Commit the test pair after usage so cancellation during usage still prevents a test write.
                    let tested = false;
                    await this.#writeRecord(CONNECTION_STORE, this.#usageSession(work), store => store.get(record.id), (store, latest) => {
                        this.#assertConnectionSnapshot(latest, record);
                        this.#validateConnectionRecord(latest);
                        // Keep newer completions and all independently committed metadata.
                        if (latest.lastTestedAt != null && test.completedAt < Date.parse(latest.lastTestedAt)) return;
                        tested = true;
                        return store.put({...latest, lastTestedAt:new Date(test.completedAt).toISOString(), lastTestSucceeded:test.succeeded});
                    });
                    if (tested) this.#notifyChanged("connection", "tested");
                }
            });
        } catch { /* Operational metadata is best effort and never restores deleted records. */ }
    }

    #writeRecord(storeName, session, read, write) {
        // Check the same authenticated request through the final abortable write.
        return this.#storage.write(storeName, read, write, () => this.assertSession(session), session.signal);
    }

    #setStatus(status, force = false) {
        // Publish the status and public deadline, never the active key or session token.
        if (this.#status === status && !force) return;
        this.#status = status;
        this.#notify("vault:status-changed", {status, sessionExpiresAt:this.sessionExpiresAt});
    }

    #notifyChanged(kind, action) {
        // Publish only the type of committed change.
        this.#notify("vault:changed", {kind, action});
    }
}
