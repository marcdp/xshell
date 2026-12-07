// Vault state, authentication, and entity operations without document or XShell dependencies.

import {
    bytes, sameBytes, base64Encode, base64urlEncode, base64urlDecode, ENCODER, DECODER, KEY_USAGES,
    copySigningBytes, keyParameters, generateSigningKey, keySigningAlgorithms, exportSigningKey, importSigningKey, importVerificationKey, sign, verify,
    sha256Hex, encryptText, decryptText, randomBytes, derivePasskeyKey, importDek, encrypt, decrypt
} from "./crypto.js";
import {createPasswordKdf, validatePasswordKdf, derivePasswordKey, samePasswordKdf, createReplacementPasswordKdf} from "./password-kdf.js";
import {CERTIFICATE_STORE, CONNECTION_STORE, IDENTITY_STORE, KEY_STORE, META_STORE, PASSKEY_STORE, SECRET_STORE, NAME_INDEX, OWNER_INDEX} from "./storage.js";
import {AUTH_RECORD_VERSION, RESOURCE_RECORD_VERSION, OWNED_RECORD_VERSION, UUID_PATTERN, MAX_CERTIFICATE_SIZE,
    NAMED_STORES, STORES, RESOURCE_OWNER_INDEX, validResourceScope} from "./storage-schema.js";
import {withIdentityLifecycle} from "../../utils/identity-lifecycle.js";
import {validIdentityId, validRevision} from "../identity-metadata.js";
import {checkCredentials, DEFAULT_SESSION_MINUTES, SETTINGS_EVENT, validSessionMinutes, checkIdentityId, routingError, isJsonValue, record as isEnvelope} from "./protocol.js";
import {getProvider, listProviders, validateData} from "./connections/registry.js";
import {checkRealmTransport, matchesRealm, normalizeRealm, requestTarget} from "./connections/realm.js";
import {ConnectionDiagnosticError, guardedFetch, isHttpResponse, makeRequest} from "./connections/transport.js";
import {ML_DSA_KEYS, MlDsaUnsupportedError} from "../../utils/ml-dsa.js";

const UNASSOCIATED = Object.freeze({identityId:null, ownerScope:""});
const CERTIFICATE_IMPORT_FIELDS = ["type", "format", "fileName"];
const VAULT_ID = "vault";
const MIN_PASSWORD_LENGTH = 12;
const MAX_DIGEST_NONCE_ENTRIES = 1024;
const MAX_DIGEST_NONCE_COUNT = 0xffffffff;
const OWNERSHIP_STORES = [IDENTITY_STORE, CONNECTION_STORE];
const IDENTITY_FIELDS = ["label", "description", "claims"];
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

export function checkName(name, kind = "Secret") {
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
    return {
        ...(labelProvided && {label}),
        ...(descriptionProvided && {description})
    };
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
    return JSON.stringify(["key", record.version, field, record.id, record.identityId, record.algorithm, parameters, record.publicKey, record.fingerprint]);
}

function secretPurpose(record, field) { return JSON.stringify(["secret", record.version, field, record.id, record.identityId]); }
function secretNamePurpose(record) { return secretPurpose(record, "name"); }
function keyNamePurpose(record) { return keyPurpose(record, "name"); }
function certificateNamePurpose(record) { return certificatePurpose(record, "name"); }
function connectionNamePurpose(record) { return connectionPurpose(record, "name"); }

function connectionPurpose({id, identityId, authType, realm}, field) {
    // Encode the whole tuple without delimiter ambiguity, including for URLs containing colons.
    return JSON.stringify(["connection", OWNED_RECORD_VERSION, field, identityId, id, authType, realm]);
}

function identityPurpose({id}, field) {
    return JSON.stringify(["identity", OWNED_RECORD_VERSION, field, id]);
}

function checkIdentityOptions(options, creating) {
    // Keep the defining strings exact and accept only closed, informational claims.
    const required = creating ? ["realm", "subject"] : [];
    const optional = creating ? ["issuer", ...IDENTITY_FIELDS] : IDENTITY_FIELDS;
    if (!isEnvelope(options, required, optional) || !isJsonValue(options) ||
        (creating && (typeof options.realm !== "string" || !options.realm.length ||
            typeof options.subject !== "string" || !options.subject.length ||
            (Object.hasOwn(options, "issuer") && options.issuer !== null && typeof options.issuer !== "string"))) ||
        ["label", "description"].some(field => Object.hasOwn(options, field) && typeof options[field] !== "string") ||
        (Object.hasOwn(options, "claims") && (!Array.isArray(options.claims) || options.claims.some(claim =>
            !isEnvelope(claim, ["type", "value"]) || typeof claim.type !== "string" || typeof claim.value !== "string")))) {
        throw new TypeError("Invalid Identity options.");
    }
}

function checkConnectionOptions(options, creating) {
    // Reject fields that are not writable on this operation, before using provider configuration.
    const required = creating ? ["authType", "realm", "authInfo"] : [];
    const optional = creating ? ["label", "description"] : ["label", "description", "authInfo"];
    if (!isEnvelope(options, required, optional) || !isJsonValue(options)) {
        throw new TypeError("Invalid Connection options.");
    }
}

function checkPreconditions(expected, kind = "Connection") {
    // Both fields are required for an expected-record check.
    if (expected !== undefined && (!isEnvelope(expected, ["expectedId", "expectedRevision"]) || !isJsonValue(expected) ||
        typeof expected.expectedId !== "string" || !UUID_PATTERN.test(expected.expectedId) ||
        !Number.isSafeInteger(expected.expectedRevision) || expected.expectedRevision < 1)) {
        throw new TypeError(`${kind} preconditions require an expected UUID and positive safe integer revision.`);
    }
}

function assertExpectedRecord(current, expected, kind = "Connection") {
    // An absent name is also a conflict when the caller supplied a snapshot.
    if (expected && (current?.id !== expected.expectedId || current.revision !== expected.expectedRevision)) {
        throw new Error(`This ${kind} changed. Reload it before continuing.`);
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
    if (!validSessionMinutes(metadata.sessionMinutes)) throw new Error("Vault metadata contains an invalid session duration.");
}

function validateMetadata(metadata) {
    // Validate the persisted vault metadata shape and cryptographic fields.
    if (!metadata || metadata.id !== VAULT_ID) throw new Error("Vault is not initialized.");
    if (metadata.version !== AUTH_RECORD_VERSION) {
        const version = Number.isSafeInteger(metadata.version) ? metadata.version : "unknown";
        throw new Error(`Unsupported Vault format version ${version}; only version 2 is supported.`);
    }
    const wrappedDek = metadata.password?.wrappedDek;
    if (typeof metadata.vaultId !== "string" || !metadata.vaultId ||
        typeof metadata.user?.name !== "string" || !metadata.user.name ||
        typeof metadata.user?.displayName !== "string" || !metadata.user.displayName ||
        !bytes(metadata.user?.id, 32) ||
        !bytes(wrappedDek?.iv, 12) || !bytes(wrappedDek?.ciphertext, 48)) {
        throw new Error("Vault version 2 metadata is damaged.");
    }
    validateMetadataDuration(metadata);
    validatePasswordKdf(metadata.password?.kdf);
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
        typeof record.label !== "string" || !record.label || typeof record.createdAt !== "string" || !Number.isFinite(Date.parse(record.createdAt)) ||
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

function passkeyInfo({id, label, description, createdAt, modifiedAt, lastUsedAt, revision}) {
    // Expose public registration metadata without the credential ID or wrapping material.
    return {id, label, description, createdAt, modifiedAt, lastUsedAt, revision};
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
    #routingOwners = new Map();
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
        rename: (oldName, newName, request) => this.#renameSecret(oldName, newName, request),
        remove: (name, request) => this.#removeSecret(name, request)
    });
    #keys = Object.freeze({
        create: (name, options, request) => this.#createKey(name, options, request),
        has: (name, request) => this.#hasNamedRecord(KEY_STORE, name, "Key", request),
        getInfo: (name, request) => this.#getKeyInfo(name, request),
        list: request => this.#listNamedInfo(KEY_STORE, request, (record, session) => this.#readKeyInfo(record, session)),
        update: (name, options, request) => this.#updateKey(name, options, request),
        rename: (oldName, newName, request) => this.#renameKey(oldName, newName, request),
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
        rename: (oldName, newName, request) => this.#renameCertificate(oldName, newName, request),
        remove: (name, request) => this.#removeCertificate(name, request)
    });
    #passkeys = Object.freeze({
        add: (options, request) => this.#addPasskey(options, request),
        list: () => this.#listPasskeys(),
        update: (id, options, request) => this.#updatePasskey(id, options, request),
        remove: (id, request) => this.#removePasskey(id, request)
    });
    #identities = Object.freeze({
        create: (options, request) => this.#createIdentity(options, request),
        has: async (id, request) => !!await this.#getIdentity(id, request),
        get: (id, request) => this.#getIdentity(id, request),
        getInfo: (id, request) => this.#getIdentityInfo(id, request),
        list: request => this.#listIdentities(request),
        update: (id, options, expected, request) => this.#updateIdentity(id, options, expected, request),
        remove: (id, expected, request) => this.#removeIdentity(id, expected, request),
        listConnectionProviders: async () => listProviders(),
        fetch: (metadata, identityId, request) => this.#fetchConnection(metadata, identityId, request)
    });
    #connections = Object.freeze({
        create: (id, name, options, request) => this.#createConnection(id, name, options, request),
        has: async (id, name, request) => !!await this.#getConnectionInfo(id, name, request, false),
        getInfo: (id, name, request) => this.#getConnectionInfo(id, name, request),
        list: (id, request) => this.#listConnections(id, request),
        update: (id, name, options, expected, request) => this.#updateConnection(id, name, options, expected, request),
        remove: (id, name, expected, request) => this.#removeConnection(id, name, expected, request),
        test: (id, options, request) => this.#testConnection(id, options, request)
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
    get identities() { return this.#identities; }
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
        if (!scope.all && scope.identityId === null) return operation({...request, scope});
        this.assertSession(request);
        const signal = AbortSignal.any([request.signal, this.#ownershipSession.signal]);
        const context = {...request, scope, signal};
        return withIdentityLifecycle(this.#identityDatabase, "shared", signal, async () => {
            this.assertSession(context);
            if (!scope.all && !await this.#ownerRegistry.get(scope.identityId, signal)) {
                throw routingError("identity-not-found");
            }
            this.assertSession(context);
            return operation(context);
        });
    }

    async removeIndependentIdentity(id, revision, request) {
        // Require authentication for an initialized Vault before taking exclusive lifecycle admission.
        if (!validIdentityId(id) || (revision !== undefined && !validRevision(revision))) throw new TypeError("Invalid Identity removal arguments.");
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
        if (request.epoch === null && !uninitialized) throw new Error("Vault is locked.");
        check();
        await withIdentityLifecycle(this.#identityDatabase, "exclusive", signal, async () => {
            check();
            const identity = await this.#ownerRegistry.get(id, signal);
            check();
            if (!identity) throw routingError("identity-not-found");
            if (revision !== undefined && identity.revision !== revision) throw routingError("identity-conflict");

            // Prove absence using the primary stores, including records omitted by damaged ownership indexes.
            if (uninitialized) {
                const keys = await this.#storage.read(STORES, (_, transaction) =>
                    STORES.map(name => transaction.objectStore(name).getAllKeys()), check, signal);
                if (keys.some(store => store.length)) throw new Error("Uninitialized Vault storage is not empty.");
            } else {
                const session = await this.#session(context);
                const records = await this.#readRecord(NAMED_STORES, (_, transaction) =>
                    NAMED_STORES.map(name => transaction.objectStore(name).getAll()), session);
                let owned = false;
                for (const [index, store] of NAMED_STORES.entries()) {
                    for (const record of records[index]) {
                        await this.#authenticateResourceOwner(store, record, session);
                        if (record.identityId === id) owned = true;
                    }
                }
                if (owned) throw routingError("identity-owned-resources");
            }

            // Recheck the revision and session in the deleting transaction. Notify only after commit.
            check();
            await this.#ownerRegistry.remove(id, identity.revision, signal, check);
            this.#notifyIdentityRemoved(id);
        });
    }

    // methods private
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
            await this.#activate(rawDek, metadata, epoch, "unlocking", signal, true);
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
            usageSession = await this.#activate(rawDek, metadata, epoch, "passkey unlocking", signal);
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
        if (!globalThis.crypto?.subtle) throw new Error("Vault requires IndexedDB and Web Crypto.");
        await this.#storage.open(() => this.#lock());
        try {
            const metadata = await this.#storage.read(META_STORE, store => store.get(VAULT_ID));
            if (metadata) validateMetadataDuration(metadata);
            this.#metadata = metadata ?? null;
            this.#setStatus(metadata ? "locked" : "uninitialized");
        } catch (error) {
            // Release storage before the worker allows another startup attempt.
            this.#storage.close();
            throw error;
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
        checkName(name);
        const metadata = namedMetadata(options);
        const session = await this.#session(request);
        let json;
        try {
            json = JSON.stringify(value);
        } catch {
            throw new TypeError("Secret value must be JSON-serializable.");
        }
        if (typeof json !== "string") throw new TypeError("Secret value must be JSON-serializable.");
        const plaintext = ENCODER.encode(json);
        try {
            // Retry a concurrent creation by authenticating the newly committed record.
            let retry = false;
            do {
                const existing = await this.#findNamedRecord(SECRET_STORE, name, session);
                this.assertSession(session);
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
        checkName(name);
        const session = await this.#session(request);
        const record = await this.#findNamedRecord(SECRET_STORE, name, session);
        this.assertSession(session);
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
        await this.#recordUsage(SECRET_STORE, record, usedAt, session);
        this.assertSession(session);
        return value;
    }

    async #getSecretInfo(name, request) {
        // Retrieve decrypted metadata for one named secret.
        checkName(name);
        const session = await this.#session(request);
        const record = await this.#findNamedRecord(SECRET_STORE, name, session);
        this.assertSession(session);
        if (!record) return undefined;
        const info = await this.#secretInfo(record, session);
        this.assertSession(session);
        return info;
    }

    async #renameSecret(oldName, newName, request) {
        // Rename a secret while preserving its storage identity.
        checkName(oldName);
        checkName(newName);
        const session = await this.#session(request);
        const record = await this.#findNamedRecord(SECRET_STORE, oldName, session);
        this.assertSession(session);
        if (!record) throw new Error(`Secret '${oldName}' was not found.`);
        this.#validateNamedRecord(record);
        await this.#authenticateName(record, session, secretNamePurpose, "Secret");
        this.assertSession(session);
        if (oldName === newName) return;
        const authenticatedName = await encryptName(session.key, newName, secretNamePurpose(record));
        this.assertSession(session);

        // Commit the new index value and its authentication field together.
        await this.#saveIndexedName(newName, () => this.#updateNamedRecord(SECRET_STORE, record, {name:newName, authenticatedName},
            secretNamePurpose, session, "Secret", current => this.#validateNamedRecord(current)), "secret");
        this.#notifyChanged("secret", "saved");
        this.assertSession(session);
    }

    async #removeSecret(name, request) {
        // Delete one named secret from the vault.
        checkName(name);
        const session = await this.#session(request);
        const record = await this.#findNamedRecord(SECRET_STORE, name, session);
        this.assertSession(session);
        if (!record) return;
        this.#validateNamedRecord(record);
        await this.#authenticateName(record, session, secretNamePurpose, "Secret");
        await this.#deleteNamedRecord(SECRET_STORE, record, secretNamePurpose, session, "Secret");
        this.#notifyChanged("secret", "removed");
        this.assertSession(session);
    }

    async #createKey(name, options = {}, request) {
        // Check the requested identity and key parameters before generating anything.
        checkName(name, "Key");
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
        checkName(name, "Key");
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
        checkName(name, "Key");
        if (options === undefined) throw new TypeError("Key metadata must be an object.");
        const metadata = namedMetadata(options, "Key");
        const session = await this.#session(request);
        const record = await this.#findNamedRecord(KEY_STORE, name, session);
        this.assertSession(session);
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

    async #renameKey(oldName, newName, request) {
        // Authenticate the selected identity before changing its name.
        checkName(oldName, "Key");
        checkName(newName, "Key");
        const session = await this.#session(request);
        const record = await this.#findNamedRecord(KEY_STORE, oldName, session);
        this.assertSession(session);
        if (!record) throw new Error(`Key '${oldName}' was not found.`);
        await this.#authenticateKeyName(record, session);
        if (oldName === newName) return;
        await this.#readFields(record, session, keyPurpose, ["description"], "Key");
        this.assertSession(session);
        const authenticatedName = await encryptName(session.key, newName, keyNamePurpose(record));
        this.assertSession(session);

        // Preserve the key pair and reject a name collision in the write transaction.
        await this.#saveIndexedName(newName, () => this.#updateNamedRecord(KEY_STORE, record, {name:newName, authenticatedName},
            keyNamePurpose, session, "Key", current => this.#validateKeyRecord(current)));
        this.#notifyChanged("key", "saved");
        this.assertSession(session);
    }

    async #deleteKey(name, request) {
        // Delete the complete record, including its encrypted PKCS#8.
        checkName(name, "Key");
        const session = await this.#session(request);
        const record = await this.#findNamedRecord(KEY_STORE, name, session);
        this.assertSession(session);
        if (!record) return;
        await this.#authenticateKeyName(record, session);
        await this.#deleteNamedRecord(KEY_STORE, record, keyNamePurpose, session, "Key");
        this.#notifyChanged("key", "removed");
        this.assertSession(session);
    }

    async #signKey(name, data, request) {
        // Snapshot the data before resolving the authenticated Key in the active session.
        checkName(name, "Key");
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
            await this.#recordUsage(KEY_STORE, current, usedAt, session);
            this.assertSession(session);
            return signature;
        } finally {
            message.fill(0);
        }
    }

    async #verifyKey(name, data, signature, request) {
        // Snapshot both inputs before resolving the authenticated Key in the active session.
        checkName(name, "Key");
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
            if (valid) await this.#recordUsage(KEY_STORE, current, usedAt, session);
            this.assertSession(session);
            return valid;
        } finally {
            message.fill(0);
            signatureBytes?.fill(0);
        }
    }

    async #importCertificate(name, data, options, request) {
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
        checkName(name, "Certificate");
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
        checkName(name, "Certificate");
        if (options === undefined) throw new TypeError("Certificate metadata must be an object.");
        const metadata = namedMetadata(options, "Certificate");
        await this.#changeCertificate(name, !Object.keys(metadata).length, (key, record) =>
            this.#encryptFields(key, record, certificatePurpose, metadata), request);
    }

    async #renameCertificate(oldName, newName, request) {
        // Change only the indexed name, its authentication field, and the revision.
        checkName(oldName, "Certificate");
        checkName(newName, "Certificate");
        await this.#saveIndexedName(newName, () => this.#changeCertificate(oldName, oldName === newName, async (key, record) => ({
            name:newName, authenticatedName:await encryptName(key, newName, certificateNamePurpose(record))
        }), request), "certificate");
    }

    async #removeCertificate(name, request) {
        // Verify the name without opening the certificate file or other metadata.
        checkName(name, "Certificate");
        const session = await this.#session(request);
        const record = await this.#findNamedRecord(CERTIFICATE_STORE, name, session);
        this.assertSession(session);
        if (!record) return;
        this.#validateCertificateRecord(record);
        await this.#authenticateName(record, session, certificateNamePurpose, "Certificate");
        await this.#deleteNamedRecord(CERTIFICATE_STORE, record, certificateNamePurpose, session, "Certificate");
        this.#notifyChanged("certificate", "removed");
        this.assertSession(session);
    }

    async #createIdentity(options, request) {
        // Encrypt the immutable definition separately from independently writable metadata.
        checkIdentityOptions(options, true);
        const session = await this.#session(request);
        const {realm, subject, issuer = null, label = "", description = "", claims = []} = options;
        const record = {id:newRecordId(), version:OWNED_RECORD_VERSION, ...this.#newNamedRevision()};
        const fields = await this.#encryptFields(session.key, record, identityPurpose, {
            definition:JSON.stringify({realm, issuer, subject}), label:JSON.stringify(label),
            description:JSON.stringify(description), claims:JSON.stringify(claims)
        });
        await this.#writeRecord(IDENTITY_STORE, session, null, store => store.add({...record, ...fields}));
        this.#notifyChanged("identity", "saved");
        this.assertSession(session);
        return {id:record.id};
    }

    async #getIdentity(id, request) {
        const session = await this.#session(request);
        const record = await this.#findIdentity(id, session);
        if (!record) return undefined;
        await this.#authenticateIdentity(record, session);
        return {id:record.id};
    }

    async #getIdentityInfo(id, request) {
        const session = await this.#session(request);
        checkIdentityId(id);
        const [info] = await this.#readIdentityInfos(session, id);
        return info;
    }

    async #listIdentities(request) {
        const session = await this.#session(request);
        return this.#readIdentityInfos(session);
    }

    async #readIdentityInfos(session, id) {
        // Authenticate the Identity snapshots independently of the informational counts.
        const snapshots = await this.#storage.readIdentityMetadata(id, () => this.assertSession(session), session.signal);
        this.assertSession(session);
        return Promise.all(snapshots.map(([record, count]) => this.#readIdentityInfo(record, count, session)));
    }

    async #updateIdentity(id, options, expected, request) {
        checkIdentityOptions(options, false);
        checkPreconditions(expected, "Identity");
        const session = await this.#session(request);
        const record = await this.#findIdentity(id, session);
        assertExpectedRecord(record, expected, "Identity");
        if (!record) throw routingError("identity-not-found");
        await this.#authenticateIdentity(record, session);
        const fields = await this.#encryptFields(session.key, record, identityPurpose,
            Object.fromEntries(Object.entries(options).map(([field, value]) => [field, JSON.stringify(value)])));
        const editing = Object.keys(fields).length > 0;
        await this.#writeRecord(IDENTITY_STORE, session, store => store.get(id), (store, current) => {
            assertExpectedRecord(current, expected, "Identity");
            this.#assertIdentitySnapshot(current, record);
            if (editing) return store.put({...current, ...fields, ...this.#nextNamedRevision(current, "Identity")});
        });
        if (editing) this.#notifyChanged("identity", "saved");
        this.assertSession(session);
    }

    async #removeIdentity(id, expected, request) {
        // Authenticate the full inventory before filtering by the plaintext ownership index.
        checkIdentityId(id);
        checkPreconditions(expected, "Identity");
        const session = await this.#session(request);
        const [owner, records] = await this.#readRecord(OWNERSHIP_STORES, (store, transaction) =>
            [store.get(id), transaction.objectStore(CONNECTION_STORE).getAll()], session);
        this.assertSession(session);
        assertExpectedRecord(owner, expected, "Identity");
        if (!owner) return;
        await this.#authenticateIdentity(owner, session);
        await Promise.all(records.map(record => this.#routingIdentity(record, this.#connectionIdentities.get(record.id), session)));
        const owned = new Map(records.filter(record => record.identityId === id).map(record => [record.id, record]));

        // Compare the authenticated child set before committing the cascade.
        await this.#writeRecord(OWNERSHIP_STORES, session, (store, transaction) =>
            [store.get(id), transaction.objectStore(CONNECTION_STORE).index(OWNER_INDEX).getAll(id)], (store, [current, children], transaction) => {
            assertExpectedRecord(current, expected, "Identity");
            this.#assertIdentitySnapshot(current, owner);
            if (children.length !== owned.size) throw new Error("Identity Connections changed. Reload before continuing.");
            const connections = transaction.objectStore(CONNECTION_STORE);
            for (const child of children) {
                const verified = owned.get(child.id);
                if (!verified) throw new Error("Identity Connections changed. Reload before continuing.");
                this.#assertNamedSnapshot(child, verified, connectionNamePurpose, "Connection");
            }
            return [...children.map(child => connections.delete(child.id)), store.delete(id)];
        });
        this.#routingOwners.delete(id);
        this.#invalidateConnection(`identity:${id}`);
        for (const child of owned.keys()) {
            this.#connectionIdentities.delete(child);
            this.#invalidateConnection(child);
        }
        this.#notifyChanged("identity", "removed");
        if (owned.size) this.#notifyChanged("connection", "removed");
        this.assertSession(session);
    }

    async #findIdentity(id, session) {
        checkIdentityId(id);
        const record = await this.#readRecord(IDENTITY_STORE, store => store.get(id), session);
        this.assertSession(session);
        return record;
    }

    async #requireIdentity(id, session) {
        const record = await this.#findIdentity(id, session);
        if (!record) throw routingError("identity-not-found");
        await this.#authenticateIdentity(record, session);
        return record;
    }

    #assertIdentitySnapshot(current, verified) {
        // Mutable metadata and usage may advance independently of the immutable definition.
        if (!current) throw routingError("identity-not-found");
        if (current.id !== verified.id || current.version !== verified.version || current.createdAt !== verified.createdAt ||
            !sameBytes(current.definition?.iv, verified.definition.iv) ||
            !sameBytes(current.definition?.ciphertext, verified.definition.ciphertext)) {
            throw new Error("Identity changed during the operation.");
        }
    }

    async #authenticateIdentity(record, session, cached) {
        // Reuse verification only for the exact immutable ciphertext read in this inventory.
        checkIdentityId(record.id);
        if (record.version !== OWNED_RECORD_VERSION || !validLastUsedAt(record.lastUsedAt) ||
            !validLastUsedAt(record.createdAt) || !record.createdAt || !validLastUsedAt(record.modifiedAt) || !record.modifiedAt) {
            throw new Error("Identity metadata is damaged or uses an unsupported format.");
        }
        recordRevision(record, "Identity");
        if (cached && cached.version === record.version && sameBytes(cached.definition.iv, record.definition?.iv) &&
            sameBytes(cached.definition.ciphertext, record.definition?.ciphertext)) return;
        const [text] = await this.#readFields(record, session, identityPurpose, ["definition"], "Identity");
        const definition = JSON.parse(text);
        checkIdentityOptions(definition, true);
        if (!isEnvelope(definition, ["realm", "subject", "issuer"])) throw new Error("Identity definition is damaged.");
        return definition;
    }

    async #readIdentityInfo(record, connectionCount, session) {
        // Decode fresh JSON so no returned claim can mutate the persisted metadata.
        const definition = await this.#authenticateIdentity(record, session);
        const [label, description, claims] = (await this.#readFields(record, session, identityPurpose, IDENTITY_FIELDS, "Identity")).map(text => JSON.parse(text));
        checkIdentityOptions({label, description, claims}, false);
        const {id, createdAt, modifiedAt, lastUsedAt, revision} = record;
        return {id, ...definition, label, description, claims, connectionCount, createdAt, modifiedAt, lastUsedAt, revision};
    }

    async #createConnection(identityId, name, options, request) {
        // Validate configuration before encrypting; the unique indexes arbitrate concurrent creation.
        checkName(name, "Connection");
        checkConnectionOptions(options, true);
        const session = await this.#session(request);
        const owner = await this.#requireIdentity(identityId, session);
        const {authType, realm:rawRealm, authInfo} = options;
        const provider = getProvider(authType);
        const realm = normalizeRealm(rawRealm);
        this.#checkConnectionTransport(realm, provider);
        const metadata = namedMetadata(options, "Connection", ["authType", "realm", "authInfo"]);
        await validateData(provider, authInfo, () => this.assertSession(session));
        const record = {id:newRecordId(), version:OWNED_RECORD_VERSION, identityId, name, authType, realm, ...this.#newNamedRevision()};
        const fields = this.#metadataFields(metadata, true);
        const [encrypted, authenticatedName] = await Promise.all([
            this.#encryptFields(session.key, record, connectionPurpose, {...fields, authInfo:JSON.stringify(authInfo)}),
            encryptName(session.key, name, connectionNamePurpose(record))
        ]);
        try {
            await this.#writeRecord(OWNERSHIP_STORES, session, store => store.get(identityId), (_store, current, transaction) => {
                this.#assertIdentitySnapshot(current, owner);
                return transaction.objectStore(CONNECTION_STORE).add({...record, ...encrypted, authenticatedName});
            });
        } catch (error) {
            if (error?.name === "ConstraintError") throw new Error("A Connection with that name or realm already exists.");
            throw error;
        }
        this.#connectionRouting++;
        this.#notifyChanged("connection", "saved");
        this.assertSession(session);
        return this.#connectionInfo(record, [fields.label, fields.description]);
    }

    async #getConnectionInfo(identityId, name, request, includeMetadata = true) {
        checkName(name, "Connection");
        const session = await this.#session(request);
        const {record} = await this.#readOwnedConnections(identityId, session, name);
        if (!record) return undefined;
        if (includeMetadata) return this.#readConnectionInfo(record, session);
        await this.#authenticateConnection(record, session);
        return true;
    }

    async #listConnections(identityId, request) {
        // Decrypt descriptive fields without opening provider configurations.
        const session = await this.#session(request);
        const {record:records} = await this.#readOwnedConnections(identityId, session);
        const items = await Promise.all(records.map(record => this.#readConnectionInfo(record, session)));
        this.assertSession(session);
        return items.sort((left, right) => left.name.localeCompare(right.name));
    }

    async #updateConnection(identityId, name, options, expected, request) {
        checkName(name, "Connection");
        checkConnectionOptions(options, false);
        checkPreconditions(expected);
        const fields = namedMetadata(options, "Connection", ["authInfo"]);
        const session = await this.#session(request);
        const {record, owner} = await this.#requiredConnection(identityId, name, session, expected);
        const replacing = Object.hasOwn(options, "authInfo");
        if (replacing) {
            await validateData(getProvider(record.authType), options.authInfo, () => this.assertSession(session));
            fields.authInfo = JSON.stringify(options.authInfo);
        }
        if (!Object.keys(fields).length) {
            if (expected) await this.#writeConnection(record, owner, session, expected);
            return;
        }

        // Replace the entire encrypted configuration, never merge it with existing credentials.
        const encrypted = await this.#encryptFields(session.key, record, connectionPurpose, fields);
        let previousGeneration;
        await this.#writeConnection(record, owner, session, expected, (store, current) => {
            this.#validateConnectionRecord(current);
            if (replacing) previousGeneration = base64Encode(current.authInfo.iv);
            return store.put({...current, ...encrypted, ...this.#nextNamedRevision(current, "Connection")});
        });
        if (replacing) this.#invalidateConnection(record.id, previousGeneration);
        this.#notifyChanged("connection", "saved");
        this.assertSession(session);
    }

    async #removeConnection(identityId, name, expected, request) {
        checkName(name, "Connection");
        checkPreconditions(expected);
        const session = await this.#session(request);
        const {record, owner} = await this.#readOwnedConnections(identityId, session, name);
        assertExpectedRecord(record, expected);
        if (!record) return;
        await this.#authenticateConnection(record, session);

        // Invalidate admitted requests only after the guarded deletion commits.
        await this.#writeConnection(record, owner, session, expected, (store, current) => {
            this.#validateConnectionRecord(current);
            return store.delete(current.id);
        });
        this.#connectionIdentities.delete(record.id);
        this.#invalidateConnection(record.id);
        this.#notifyChanged("connection", "removed");
        this.assertSession(session);
    }

    #writeConnection(record, owner, session, expected, mutate) {
        // Check the caller's snapshot and authenticated identity in the write transaction.
        return this.#writeRecord(OWNERSHIP_STORES, session, (store, transaction) =>
            [store.get(owner.id), transaction.objectStore(CONNECTION_STORE).index(NAME_INDEX).get([owner.id, record.name])],
        (_store, [parent, current], transaction) => {
            this.#assertIdentitySnapshot(parent, owner);
            assertExpectedRecord(current, expected);
            this.#assertNamedSnapshot(current, record, connectionNamePurpose, "Connection");
            return mutate?.(transaction.objectStore(CONNECTION_STORE), current);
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
        this.#validateNamedRecord(record, "Connection", OWNED_RECORD_VERSION);
        checkIdentityId(record.identityId);
        getProvider(record.authType);
        if (normalizeRealm(record.realm) !== record.realm ||
            !bytes(record.authInfo?.iv, 12) || !(bytes(record.authInfo?.ciphertext)?.length >= 16)) {
            throw new Error("Connection identity or encrypted configuration is damaged.");
        }
    }

    #checkConnectionTransport(realm, provider) {
        // HTTP on localhost is available when the provider or worker generation allows it.
        checkRealmTransport(realm, provider.allowHttpLocalhost || this.#allowHttpLocalhost);
    }

    async #authenticateConnection(record, session) {
        // Authenticate the stored realm and provider identifier as part of the name's associated data.
        this.#validateConnectionRecord(record);
        await this.#authenticateName(record, session, connectionNamePurpose, "Connection");
        return record;
    }

    async #readOwnedConnections(identityId, session, name) {
        // Resolve the actual owner and its indexed records in one protected read.
        checkIdentityId(identityId);
        const [owner, record] = await this.#readRecord(OWNERSHIP_STORES, (store, transaction) => {
            const connections = transaction.objectStore(CONNECTION_STORE);
            return [store.get(identityId), name === undefined ? connections.index(OWNER_INDEX).getAll(identityId)
                : connections.index(NAME_INDEX).get([identityId, name])];
        }, session);
        this.assertSession(session);
        if (!owner) throw routingError("identity-not-found");
        await this.#authenticateIdentity(owner, session);
        for (const item of [].concat(record ?? [])) {
            if (item.identityId !== identityId || (name !== undefined && item.name !== name)) throw new Error("Connection ownership is damaged.");
        }
        return {owner, record};
    }

    async #requiredConnection(identityId, name, session, expected) {
        const found = await this.#readOwnedConnections(identityId, session, name);
        assertExpectedRecord(found.record, expected);
        if (!found.record) throw routingError("connection-not-found");
        await this.#authenticateConnection(found.record, session);
        return found;
    }

    async #readConnectionInfo(record, session) {
        await this.#authenticateConnection(record, session);
        const fields = await this.#readFields(record, session, connectionPurpose, ["label", "description"], "Connection");
        return this.#connectionInfo(record, fields);
    }

    #connectionInfo({id, identityId, name, authType, realm, createdAt, modifiedAt, lastUsedAt, revision}, [label, description]) {
        // Keep invalid stored timestamps out of Connection metadata returned to callers.
        if (!Number.isFinite(Date.parse(createdAt)) || !Number.isFinite(Date.parse(modifiedAt))) {
            throw new Error("Connection timestamp metadata is damaged.");
        }
        return {id, identityId, name, label, description, authType, realm, createdAt, modifiedAt, lastUsedAt, revision};
    }

    #clearConnectionIdentities() {
        // Forget all verified identities and disown pending scans when the session changes.
        this.#connectionIdentities.clear();
        this.#routingOwners.clear();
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
        const cachedOwners = this.#routingOwners;
        let records, identities, owners;
        try {
            let parents;
            [parents, records] = await this.#readRecord(OWNERSHIP_STORES, (store, transaction) =>
                [store.getAll(), transaction.objectStore(CONNECTION_STORE).getAll()], session);
            this.assertSession(session);
            owners = new Map(parents.map(parent => [parent.id, parent]));
            [identities] = await Promise.all([
                Promise.all(records.map(async record => this.#routingIdentity(record, cached.get(record.id), session))),
                Promise.all(parents.map(parent => this.#authenticateIdentity(parent, session, cachedOwners.get(parent.id))))
            ]);
            if (identities.some(connection => !owners.has(connection.identityId))) throw new Error("Connection ownership is damaged.");
            this.assertSession(session);
        } catch (error) {
            // Never publish a partial scan or let a failed/cancelled older request clear newer state.
            if (scan === this.#connectionScan && routing === this.#connectionRouting && !session.signal?.aborted) {
                this.#clearConnectionIdentities();
            }
            throw error;
        }
        if (routing !== this.#connectionRouting) return this.#selectConnection(target, identityId, session);
        if (scan === this.#connectionScan) {
            this.#connectionIdentities = new Map(identities.map(identity => [identity.id, identity]));
            this.#routingOwners = new Map(Array.from(owners, ([id, {version, definition}]) => [id, {version, definition}]));
        }

        // Only the most specific whole-segment matches participate in ambiguity detection.
        if (identityId !== null && !owners.has(identityId)) throw routingError("identity-not-found");
        let record, ambiguous = false;
        for (const candidate of records) {
            if ((identityId !== null && candidate.identityId !== identityId) || !matchesRealm(target, candidate.realm)) continue;
            if (!record || candidate.realm.length > record.realm.length) {
                record = candidate;
                ambiguous = false;
            } else if (candidate.realm.length === record.realm.length) ambiguous = true;
        }
        if (!record) throw routingError("connection-not-found");
        if (ambiguous) throw routingError("connection-ambiguous");
        this.#checkConnectionTransport(record.realm, getProvider(record.authType));
        return {record, owner:owners.get(record.identityId), routing};
    }

    async #fetchConnection(metadata, identityId, request) {
        // Admit against an authenticated realm before requesting a one-shot body or reading credentials.
        const session = await this.#session(request);
        const target = requestTarget(metadata.url);
        if (identityId !== null) checkIdentityId(identityId);
        const {record, owner, routing} = await this.#selectConnection(target, identityId, session);
        this.assertSession(session);
        if (routing !== this.#connectionRouting) throw new Error("Connection routing changed during admission.");
        const provider = getProvider(record.authType);
        provider.validateHeaders?.(new Headers(metadata.headers));
        this.#trackConnectionOperation(record.id, request);
        const body = await request.body();
        try {
            // Confirm the same Connection and ciphertext after body handoff and again at outbound Fetch.
            const check = () => this.assertSession(session);
            const assertSelected = async () => {
                const current = await this.#selectConnection(target, identityId, session);
                check();
                this.#assertIdentitySnapshot(current.owner, owner);
                if (current.routing !== this.#connectionRouting || current.record.id !== record.id ||
                    current.record.realm !== record.realm || current.record.authType !== record.authType ||
                    !sameBytes(current.record.authInfo.iv, record.authInfo.iv) || !sameBytes(current.record.authInfo.ciphertext, record.authInfo.ciphertext)) {
                    throw new Error("Connection changed during admission.");
                }
                return current;
            };
            const assertRouting = selected => {
                check();
                if (selected.routing !== this.#connectionRouting) throw new Error("Connection routing changed during admission.");
            };
            assertRouting(await assertSelected());
            const native = makeRequest(metadata, body, session.signal);
            let data;
            try {
                const serialized = await decryptText(session.key, record.authInfo, connectionPurpose(record, "authInfo"));
                check();
                data = await validateData(provider, JSON.parse(serialized), check);
            } catch (error) {
                check();
                if (error instanceof MlDsaUnsupportedError) throw error;
                throw new Error("Connection configuration cannot be validated or is damaged.", {cause:error});
            }
            let usedRecord, usedAt, outboundResponse;
            const result = await provider.fetch(native, data, Object.freeze({realm:record.realm, signal:session.signal, check,
                allocateDigestNonceCount:(realm, nonce) => this.#allocateDigestNonceCount(record, session, realm, nonce),
                fetch:async outbound => {
                    const selected = await assertSelected();
                    assertRouting(selected);
                    const response = await guardedFetch(outbound, record.realm, session.signal, check);
                    // Capture the headers-time event and reuse the freshest admission snapshot.
                    usedRecord = selected.record;
                    usedAt = Date.now();
                    outboundResponse = response;
                    return response;
                }}));
            data = undefined;
            if (usedRecord && result === outboundResponse && isHttpResponse(result)) {
                await this.#recordConnectionUsage(owner, usedRecord, usedAt, session);
            }
            if (session.signal.aborted) void result?.body?.cancel().catch(() => {});
            check();
            return result;
        } finally {
            // Release an upload stream if execution failed before Fetch took ownership.
            if (body instanceof ReadableStream && !body.locked) void body.cancel().catch(() => {});
        }
    }

    async #testConnection(identityId, options, request) {
        // Select an authenticated record by name, or validate a self-contained draft.
        checkIdentityId(identityId);
        const saved = isEnvelope(options, ["name"], ["url", "expectedId", "expectedRevision"]);
        if ((!saved && !isEnvelope(options, ["authType", "realm", "authInfo"], ["url"])) || !isJsonValue(options)) {
            throw new TypeError("Invalid Connection test options.");
        }
        const session = await this.#session(request);
        const check = () => this.assertSession(session);
        let record, owner;
        this.#trackConnectionOperation(`identity:${identityId}`, request);
        if (saved) {
            const {name, expectedId, expectedRevision} = options;
            checkName(name, "Connection");
            const expected = Object.hasOwn(options, "expectedId") || Object.hasOwn(options, "expectedRevision")
                ? {expectedId, expectedRevision} : undefined;
            checkPreconditions(expected);
            ({record, owner} = await this.#requiredConnection(identityId, name, session, expected));
        } else owner = await this.#requireIdentity(identityId, session);

        // Use the selected provider's transport policy and enforce the exact realm before opening credentials.
        const provider = getProvider(record?.authType ?? options.authType);
        const realm = record?.realm ?? normalizeRealm(options.realm);
        this.#checkConnectionTransport(realm, provider);
        let target;
        try {
            target = requestTarget(Object.hasOwn(options, "url") ? options.url : realm);
            if (!matchesRealm(target, realm)) throw new TypeError();
        } catch { throw new TypeError("Test URL must be within the Connection's realm."); }
        check();

        // Do not decrypt saved credentials until the test destination has passed validation.
        let data;
        if (record) {
            this.#trackConnectionOperation(record.id, request);
            try {
                const text = await decryptText(session.key, record.authInfo, connectionPurpose(record, "authInfo"));
                check();
                data = await validateData(provider, JSON.parse(text), check);
            } catch (error) {
                check();
                if (error instanceof MlDsaUnsupportedError) throw error;
                throw new Error("Connection configuration cannot be validated or is damaged.");
            }
        } else {
            try { data = await validateData(provider, options.authInfo, check); }
            catch (error) {
                check();
                if (error instanceof MlDsaUnsupportedError) throw error;
                throw new TypeError("Check the provider configuration.");
            }
        }

        // Recheck the selected record at the network boundary, without routing to another Connection.
        const native = makeRequest({url:target.href, method:"GET", mode:"cors"}, undefined, session.signal);
        const now = () => globalThis.performance?.now() ?? Date.now();
        let started, preflightError, response, usedRecord, usedAt, outboundResponse;
        try {
            response = await provider.fetch(native, data, Object.freeze({realm, signal:session.signal, check,
                allocateDigestNonceCount:(realm, nonce) => this.#allocateDigestNonceCount(record, session, realm, nonce),
                fetch:async outbound => {
                    try {
                        if (record) usedRecord = await this.#assertTestConnectionCurrent(record, owner, session);
                        else this.#assertIdentitySnapshot(await this.#requireIdentity(identityId, session), owner);
                    } catch (error) { preflightError = error; throw error; }
                    check();
                    if (outbound?.method !== "GET" || outbound.body !== null) throw new TypeError("Invalid Connection test request.");
                    started ??= now();
                    const result = await guardedFetch(outbound, realm, session.signal, check);
                    usedAt = Date.now();
                    outboundResponse = result;
                    return result;
                }}));
        } catch (error) {
            check();
            if (error instanceof ConnectionDiagnosticError || error instanceof MlDsaUnsupportedError) throw error;
            throw preflightError ?? new TypeError("Unable to complete the connection test.");
        } finally {
            data = undefined;
        }

        // Release the body immediately and return only local diagnostics.
        const duration = Math.max(0, Math.round(now() - started));
        if (response instanceof Response && response.body) void response.body.cancel().catch(() => {});
        check();
        if (!isHttpResponse(response) || response !== outboundResponse || !Number.isSafeInteger(duration)) {
            throw new TypeError("Unable to complete the connection test.");
        }
        // Draft tests never resolve or update a persisted Connection.
        if (usedRecord) await this.#recordConnectionUsage(owner, usedRecord, usedAt, session);
        check();
        return {status:response.status, statusText:"", duration};
    }

    async #assertTestConnectionCurrent(record, owner, session) {
        const {record:current, owner:parent} = await this.#readOwnedConnections(owner.id, session, record.name);
        this.#assertIdentitySnapshot(parent, owner);
        assertExpectedRecord(current, {expectedId:record.id, expectedRevision:record.revision});
        this.#assertNamedSnapshot(current, record, connectionNamePurpose, "Connection");
        if (!sameBytes(current.authInfo?.iv, record.authInfo.iv) || !sameBytes(current.authInfo?.ciphertext, record.authInfo.ciphertext)) {
            throw new Error("This Connection changed. Reload it before continuing.");
        }
        this.#validateConnectionRecord(current);
        return current;
    }

    async #addPasskey(options, request) {
        // Register a WebAuthn passkey that wraps the vault key.
        checkCredentials("passkeys.add", options);
        const id = checkPasskeyId(options?.id);
        const label = checkLabel(options?.label);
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
            user: {id:bytes(metadata.user.id, 32), name:metadata.user.name, displayName:metadata.user.displayName},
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
        return passkeyInfo(record);
    }

    async #listPasskeys() {
        // List non-sensitive metadata for registered passkeys.
        await this.#ready;
        if (!this.#metadata) return [];
        validateMetadata(this.#metadata);
        const records = await this.#loadPasskeys();
        return records.map(passkeyInfo).sort((left, right) => left.createdAt.localeCompare(right.createdAt));
    }

    async #updatePasskey(id, options, request) {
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

        // Merge with the current registration and advance its revision in the same transaction.
        const session = await this.#session(request);
        this.assertSession(session);
        await this.#writeRecord(PASSKEY_STORE, session, store => store.get(id), (store, existing) => {
            this.assertSession(session);
            if (!existing) throw new Error("The selected passkey is not registered in this local vault.");
            const current = validatePasskey(existing);
            return store.put({...current, ...metadata, ...this.#nextNamedRevision(current, "Passkey")});
        });
        this.#notifyChanged("passkey", "saved");
        this.assertSession(session);
    }

    async #removePasskey(id, request) {
        // Remove a registered passkey from the vault.
        checkPasskeyId(id);
        const session = await this.#session(request);
        this.assertSession(session);
        let removed = false;
        await this.#writeRecord(PASSKEY_STORE, session, store => store.get(id), (store, existing) => {
            this.assertSession(session);
            if (!existing) return;
            validatePasskey(existing);
            removed = true;
            return store.delete(id);
        });
        if (removed) this.#notifyChanged("passkey", "removed");
        this.assertSession(session);
    }

    #validateNamedRecord(record, kind = "Secret", version = RESOURCE_RECORD_VERSION) {
        // Validate the UUID-backed record shape before using encrypted fields.
        if (!record || record.version !== version) throw new Error(`${kind} uses an unsupported encrypted format.`);
        if (typeof record.id !== "string" || !UUID_PATTERN.test(record.id) || typeof record.name !== "string" || !record.name.trim() ||
            typeof record.createdAt !== "string" || typeof record.modifiedAt !== "string" || !validLastUsedAt(record.lastUsedAt) ||
            !["label", "description"].every(field => bytes(record[field]?.iv, 12) && bytes(record[field]?.ciphertext)?.length >= 16)) {
            throw new Error(`${kind} identity metadata is damaged.`);
        }
        if (version === RESOURCE_RECORD_VERSION && !validResourceScope(record)) throw new Error(`${kind} ownership metadata is damaged.`);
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
        const {identityId, ownerScope} = session.scope;
        return {id, identityId, ownerScope, version:RESOURCE_RECORD_VERSION};
    }

    #namedIndex(store, name, session) {
        return store.index(NAME_INDEX).get([session.scope.ownerScope, name]);
    }

    async #findNamedRecord(storeName, name, session) {
        // A hit must match the requested name and scope before any authenticated use.
        const record = await this.#readRecord(storeName, store => this.#namedIndex(store, name, session), session);
        if (record && (record.name !== name || record.identityId !== session.scope.identityId || record.ownerScope !== session.scope.ownerScope)) {
            throw new Error("Vault resource index returned an inconsistent name or ownership scope.");
        }
        return record;
    }

    async #listNamedInfo(storeName, request, project) {
        // Scan the full store for all-owner requests so malformed or unindexed records cannot be hidden.
        const session = await this.#session(request);
        const {all, ownerScope, identityId} = session.scope;
        const records = await this.#readRecord(storeName, store => all ? store.getAll() : store.index(RESOURCE_OWNER_INDEX).getAll(ownerScope), session);
        if (!all && records.some(record => record.ownerScope !== ownerScope || record.identityId !== identityId)) {
            throw new Error("Vault resource index returned an inconsistent ownership scope.");
        }

        // Settle all projections while admission is still held and preserve integrity errors.
        const results = await Promise.allSettled(records.map(record => project(record, session)));
        const items = results.map(result => {
            if (result.status === "rejected") throw result.reason;
            return result.value;
        });
        await this.#assertInventoryOwners(records, session);
        return items.sort((left, right) => left.name.localeCompare(right.name));
    }

    async #assertInventoryOwners(records, session) {
        // Take the owner snapshot after reading Vault so a concurrent new Identity cannot look orphaned.
        this.assertSession(session);
        if (!session.scope.all) return;
        const identities = await this.#ownerRegistry.list(session.signal);
        this.assertSession(session);
        const owners = new Set(identities.map(({id}) => id));
        if (records.some(record => record.identityId !== null && !owners.has(record.identityId))) {
            throw routingError("vault-orphaned-resource");
        }
    }

    async #hasNamedRecord(storeName, name, kind, request) {
        checkName(name, kind);
        if (request?.scope?.identityId == null) {
            // Unassociated existence is an informational index lookup, even while locked.
            await this.#ready;
            request?.signal?.throwIfAborted();
            return await this.#storage.read(storeName, store => store.index(NAME_INDEX).getKey(["", name]),
                undefined, request?.signal) !== undefined;
        }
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
        // Reject replacement or rename while allowing independently committed metadata changes.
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
            this.#assertNamedSnapshot(current, record, purpose, kind);
            validate(current);
            return store.put({...current, ...fields, ...this.#nextNamedRevision(current, kind)});
        });
    }

    #deleteNamedRecord(storeName, record, purpose, session, kind) {
        // Delete only the identity whose name was authenticated before this transaction.
        return this.#writeRecord(storeName, session, store => this.#namedIndex(store, record.name, session), (store, current) => {
            this.assertSession(session);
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

    #validateCertificateRecord(record) {
        // Validate persisted fields before incorporating them into authenticated data.
        this.#validateNamedRecord(record, "Certificate");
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

    async #changeCertificate(name, unchanged, change, request) {
        // Verify the indexed name and mandatory filename before editing.
        const session = await this.#session(request);
        const record = await this.#findNamedRecord(CERTIFICATE_STORE, name, session);
        this.assertSession(session);
        if (!record) throw new Error(`Certificate '${name}' was not found.`);
        this.#validateCertificateRecord(record);
        await this.#authenticateName(record, session, certificateNamePurpose, "Certificate");
        if (unchanged) return;
        await this.#readCertificateMetadata(record, session, ["fileName"]);
        this.assertSession(session);
        const fields = await change(session.key, record);
        this.assertSession(session);

        // Merge with the current revision so independent concurrent edits are preserved.
        await this.#updateNamedRecord(CERTIFICATE_STORE, record, fields, certificateNamePurpose, session, "Certificate",
            current => this.#validateCertificateRecord(current));
        this.#notifyChanged("certificate", "saved");
        this.assertSession(session);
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

    async #activate(rawDek, metadata, epoch, operation, signal, usedPassword = false) {
        // Install a non-extractable DEK only if authentication is still current.
        const check = () => this.#assertAuthentication(epoch, operation, signal);
        check();
        const dek = await importDek(rawDek);
        check();

        // Read after any queued metadata writes to select the duration at session installation.
        const current = await this.#loadMetadata(check, signal);
        check();
        if (current.vaultId !== metadata.vaultId) throw new Error("Vault identity changed during authentication.");
        if (usedPassword && !samePasswordWrapper(metadata.password, current.password)) {
            throw new Error("Vault password metadata changed during authentication.");
        }
        this.#metadata = current;
        this.#startSession(dek);
        return {epoch:epoch + 1, signal};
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
        return {...context, key:this.#key, scope:context.scope ?? UNASSOCIATED};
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
            if (storeName === SECRET_STORE) {
                // A concurrent rename preserves the UUID and owner. Authenticate the latest name before marking usage.
                const current = await this.#readRecord(storeName, store => store.get(record.id), session);
                if (!current || current.id !== record.id || current.createdAt !== record.createdAt || current.ownerScope !== record.ownerScope ||
                    secretPurpose(current, "name") !== secretPurpose(record, "name")) return;
                this.#validateNamedRecord(current);
                await this.#authenticateName(current, session, secretNamePurpose, "Secret");
                record = current;
            }
            await this.#writeRecord(storeName, session, store => store.get(record.id), (store, current) => {
                // Use the stable UUID, or match the original registration when the ID is caller-assigned.
                if (!current || current.id !== record.id || current.version !== record.version || current.createdAt !== record.createdAt) return;
                if (storeName === PASSKEY_STORE && (current.credentialId !== record.credentialId ||
                    !sameBytes(current.prfSalt, record.prfSalt) || !sameBytes(current.wrappedDek?.iv, record.wrappedDek.iv) ||
                    !sameBytes(current.wrappedDek?.ciphertext, record.wrappedDek.ciphertext))) return;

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

    async #recordConnectionUsage(owner, record, usedAt, session) {
        // Merge usage independently for the verified parent and child in one guarded transaction.
        if (![owner, record].some(item => shouldUpdateLastUsedAt(item.lastUsedAt, usedAt))) return;
        const timestamp = new Date(usedAt).toISOString();
        try {
            await this.#writeRecord(OWNERSHIP_STORES, session, (store, transaction) =>
                [store.get(owner.id), transaction.objectStore(CONNECTION_STORE).get(record.id)],
            (store, [parent, current], transaction) => {
                this.#assertIdentitySnapshot(parent, owner);
                this.#assertNamedSnapshot(current, record, connectionNamePurpose, "Connection");
                const connections = transaction.objectStore(CONNECTION_STORE);
                const writes = [];
                if (validLastUsedAt(parent.lastUsedAt) && shouldUpdateLastUsedAt(parent.lastUsedAt, usedAt)) {
                    writes.push(store.put({...parent, lastUsedAt:timestamp}));
                }
                if (validLastUsedAt(current.lastUsedAt) && shouldUpdateLastUsedAt(current.lastUsedAt, usedAt)) {
                    writes.push(connections.put({...current, lastUsedAt:timestamp}));
                }
                return writes;
            });
        } catch { /* Usage is best effort and never restores deleted records. */ }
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
