import {bytes, sameBytes, base64urlEncode, base64urlDecode, ENCODER, sha256Hex, randomBytes, derivePasskeyKey, importDek, encrypt, decrypt} from "./crypto.js";
import {createPasswordKdf, validatePasswordKdf, derivePasswordKey, samePasswordKdf, createReplacementPasswordKdf} from "./password-kdf.js";
import {accountsError as storageError} from "../protocol.js";
import {RESOURCE_STORES} from "../storage.js";
import {checkCredentials, checkPasskeyArguments, DEFAULT_SESSION_MINUTES, validSessionMinutes, STATUS_EVENT, SETTINGS_EVENT, RESOURCES_EVENT} from "./protocol.js";
import {hasOnlyAccountFields} from "../metadata.js";

const VAULT_ID = "vault";
const META_STORE = "metadata";
const PASSKEY_STORE = "passkeys";
const STORES = [META_STORE, PASSKEY_STORE, ...RESOURCE_STORES];
const AUTH_RECORD_VERSION = 2;
const MIN_PASSWORD_LENGTH = 12;
const PASSKEY_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$(?![\s\S])/u;

function routingError(code) {
    // Keep conflict diagnostics stable for conditional Passkey edits.
    return storageError(code, "The selected Vault passkey registration changed. Refresh its metadata.");
}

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

function validateMetadataDuration(metadata) {
    // Existing records must contain the current layout's bounded plaintext setting.
    if (!validSessionMinutes(metadata.sessionMinutes)) {
        throw storageError("vault-metadata-damaged", "Vault metadata contains an invalid session duration.");
    }
}

function validateMetadata(metadata) {
    // Validate the persisted vault metadata shape and cryptographic fields.
    if (!metadata || metadata.id !== VAULT_ID) throw new Error("Vault is not initialized.");
    if (metadata.version !== AUTH_RECORD_VERSION) {
        throw storageError("vault-format-unsupported", `Unsupported Vault format version; only version ${AUTH_RECORD_VERSION} is supported.`);
    }
    const wrappedDek = metadata.password?.wrappedDek;
    if (!hasOnlyAccountFields(metadata, ["id", "version", "vaultId", "sessionMinutes", "user", "password"]) ||
        !hasOnlyAccountFields(metadata.user, ["id", "name", "displayName"]) ||
        !hasOnlyAccountFields(metadata.password, ["kdf", "wrappedDek"]) ||
        !validEncodedId(metadata.vaultId, 16, 16) ||
        typeof metadata.user?.name !== "string" || !metadata.user.name ||
        typeof metadata.user?.displayName !== "string" || !metadata.user.displayName ||
        !(metadata.user?.id instanceof Uint8Array) || !bytes(metadata.user.id, 32) ||
        !validWrapper(wrappedDek)) {
        throw storageError("vault-metadata-damaged", "Vault authentication metadata is damaged.");
    }
    validateMetadataDuration(metadata);
    validatePasswordKdf(metadata.password.kdf);
    return metadata;
}

function validWrapper(wrapper) {
    // Accept the exact IV and ciphertext types emitted by the Accounts Web Crypto wrapper.
    return hasOnlyAccountFields(wrapper, ["iv", "ciphertext"]) && wrapper.iv instanceof Uint8Array &&
        wrapper.iv.length === 12 && wrapper.ciphertext instanceof ArrayBuffer && wrapper.ciphertext.byteLength === 48;
}

function validEncodedId(value, minimum, maximum) {
    // Bound and verify the canonical base64url representation before using it as AAD or a credential.
    if (typeof value !== "string" || value.length > Math.ceil(maximum * 4 / 3)) return false;
    try {
        const decoded = base64urlDecode(value);
        return minimum <= decoded.length && decoded.length <= maximum && base64urlEncode(decoded) === value;
    } catch { return false; }
}

function samePasswordWrapper(original, current) {
    // Compare validated wrappers from independent IndexedDB reads by value.
    return samePasswordKdf(original.kdf, current.kdf) && sameBytes(original.wrappedDek.iv, current.wrappedDek.iv) &&
        sameBytes(original.wrappedDek.ciphertext, current.wrappedDek.ciphertext);
}

function validatePasskey(record) {
    // Validate a persisted passkey registration.
    if (!hasOnlyAccountFields(record, ["id", "version", "credentialId", "label", "description", "createdAt", "modifiedAt", "lastUsedAt",
        "revision", "prfSalt", "wrappedDek"]) ||
        record.version !== AUTH_RECORD_VERSION || typeof record.id !== "string" || !PASSKEY_ID_PATTERN.test(record.id) ||
        !validEncodedId(record.credentialId, 1, 1024) ||
        typeof record.label !== "string" || typeof record.createdAt !== "string" || !Number.isFinite(Date.parse(record.createdAt)) ||
        typeof record.description !== "string" || !validLastUsedAt(record.lastUsedAt) ||
        !(record.prfSalt instanceof Uint8Array) || !bytes(record.prfSalt, 32) || !validWrapper(record.wrappedDek)) {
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
    throw new Error("WebAuthn returned a credential without an identifier.");
}

// class
export default class AccountsVaultCore {
    // fields
    #storage;
    #notify;
    #attempt;
    #ready;
    #status = "unknown";
    #metadata = null;
    #key = null;
    #expiresAt = null;
    #expirationTimer = null;
    #instance = crypto.randomUUID();
    #epoch = 0;
    #ownershipSession = new AbortController();
    #passkeys = Object.freeze({
        add: (options, request) => this.#addPasskey(options, request),
        list: signal => this.#listPasskeys(signal),
        update: (id, options, preconditions, request) => this.#updatePasskey(id, options, preconditions, request),
        remove: (id, preconditions, request) => this.#removePasskey(id, preconditions, request)
    });

    // ctor
    constructor(storage, notify) {
        this.#storage = storage;
        this.#notify = notify;
    }

    // props
    get sessionMinutes() { return this.#metadata?.sessionMinutes ?? DEFAULT_SESSION_MINUTES; }
    get sessionExpiresAt() { return this.#expiresAt === null ? null : new Date(this.#expiresAt).toISOString(); }
    get passkeys() { return this.#passkeys; }
    get snapshot() {
        return {status:this.#status, sessionMinutes:this.sessionMinutes, sessionExpiresAt:this.sessionExpiresAt,
            instance:this.#instance, epoch:this.#epoch};
    }

    // methods
    lock() {
        // Revoke access immediately, then wait for the already admitted native transactions.
        this.revoke();
        return this.#storage.drain();
    }

    revoke() {
        // Invalidate current work and abort active transactions before the caller can yield.
        this.#epoch++;
        this.#attempt = null;
        this.#key = null;
        this.#expiresAt = null;
        this.#stopExpirationTimer();
        this.#cancelOwnershipSession();
        if (this.#metadata) this.#setStatus("locked", true);
        else this.#notify(STATUS_EVENT);
    }

    async ready(signal) {
        // Wait for database opening and metadata discovery.
        await this.#establish(signal);
        this.#lockIfExpired();
        return this.#status;
    }

    async initialize(options = {}, signal) {
        // Admit one authentication attempt without blocking unrelated requests.
        checkCredentials("initialize", options);
        const password = checkNewPassword(options.password);
        return this.#authenticate(signal, (epoch, attempt) => this.#initialize(password, epoch, attempt));
    }

    async unlock(options = {}, signal) {
        // Validate the complete credential object before starting password authentication.
        checkCredentials("unlock", options);
        const password = checkPassword(options.password);
        return this.#authenticate(signal, (epoch, attempt) => this.#unlock(password, epoch, attempt));
    }

    async unlockWithPasskey(options = {}, authentication, signal) {
        // Use the authentication adapter of this specific request.
        checkCredentials("unlockWithPasskey", options);
        const id = options.id === undefined ? undefined : checkPasskeyId(options.id);
        return this.#authenticate(signal, (epoch, attempt) => this.#unlockWithPasskey(id, authentication(attempt), epoch, attempt, signal));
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
        await this.lock();
    }

    async setSessionMinutes(minutes, request) {
        // Compare and update the latest record in a single protected transaction.
        if (!validSessionMinutes(minutes)) throw new TypeError("Unsupported Vault session duration.");
        const session = await this.#session(request);
        let saved;
        await this.#writeRecord(META_STORE, session, store => store.get(VAULT_ID), (store, current) => {
            this.#checkMetadata(current, session.metadata);
            if (current.sessionMinutes === minutes) return;
            saved = {...current, sessionMinutes:minutes};
            return store.put(saved);
        });

        // Publish only committed changes, even when the requesting port can no longer receive a response.
        if (saved) {
            this.#metadata = saved;
            this.#notify(SETTINGS_EVENT, {sessionMinutes:minutes});
        }
    }

    sessionEpoch() {
        // Guard admissions against the current authoritative session.
        if (this.#lockIfExpired() || this.#status !== "unlocked" || !this.#key) return null;
        return this.#epoch;
    }

    async resourceSession(request) {
        // The encryption key stays in the worker and is never part of a protocol result.
        const session = await this.#session(request);
        return {...session, key:this.#key};
    }

    workflowContext(signal) {
        // Even a metadata-only workflow must retire if the Vault session changes.
        this.#lockIfExpired();
        return {...this.snapshot, signal:AbortSignal.any([signal, this.#ownershipSession.signal])};
    }

    assertSession({epoch, signal}) {
        // Check the admitted epoch, deadline and request ownership together.
        signal?.throwIfAborted();
        this.#assertCurrent(epoch);
    }

    // methods private
    #establish(signal) {
        // Discover storage on the first Vault operation, independently of Account metadata operations.
        if (!this.#ready) this.#ready = this.#discover(signal).catch(error => {
            this.#ready = undefined;
            throw error;
        });
        return this.#ready;
    }

    async #authenticate(signal, run) {
        // Release a cancelled attempt immediately; its eventual completion remains guarded.
        this.#lockIfExpired();
        if (this.#attempt) throw new Error("Vault authentication is already in progress.");
        if (signal?.aborted) throw signal.reason;
        const attempt = this.#attempt = {};
        const release = () => { if (this.#attempt === attempt) this.#attempt = null; };
        signal?.addEventListener("abort", release, {once:true});
        try { return await run(this.#epoch, AbortSignal.any([signal, this.#ownershipSession.signal])); }
        finally {
            signal?.removeEventListener("abort", release);
            release();
        }
    }

    async #initialize(password, epoch, signal) {
        // Create the Vault and wrap its initial data-encryption key.
        const check = () => this.#assertAuthentication(epoch, "initialization", signal);
        await this.#establish(signal);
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
                name: "xshell-accounts-vault",
                displayName: "XShell Accounts Vault"
            },
            password: {
                kdf,
                wrappedDek
            }
        };

        check();
        await this.#storage.write(STORES, (_, transaction) =>
            STORES.map(name => transaction.objectStore(name).count()), (store, counts) => {
            if (counts.some(Boolean)) throw storageError("vault-metadata-damaged", "Vault storage changed before initialization.");
            return store.add(metadata);
        }, check, signal);
        this.#metadata = metadata;
        try { check(); }
        catch {
            if (this.#status === "uninitialized") this.#setStatus("locked");
            // The committed metadata remains authoritative, but this request did not establish a session.
            throw storageError("vault-initialization-interrupted", "Vault initialization committed, but authentication was interrupted. Unlock with the master password.");
        }
        this.#startSession(dek);
    }

    async #unlock(password, epoch, signal) {
        // Unwrap the persisted DEK with the master password.
        const check = () => this.#assertAuthentication(epoch, "unlocking", signal);
        await this.#establish(signal);
        const metadata = await this.#loadMetadata(check, signal);
        check();
        const rawDek = await this.#unwrapWithPassword(password, metadata, check);
        try {
            await this.#activate(rawDek, metadata, epoch, "unlocking", signal);
        } finally {
            rawDek.fill(0);
        }
    }

    async #unlockWithPasskey(id, authentication, epoch, signal, requestSignal) {
        // Load the registered credentials and prepare an assertion for the originating document.
        const check = () => this.#assertAuthentication(epoch, "passkey unlocking", signal);
        await this.#establish(signal);
        check();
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
            const activeEpoch = await this.#activate(rawDek, metadata, epoch, "passkey unlocking", signal, registration);
            usageSession = {epoch:activeEpoch, metadata:this.#metadata, signal:AbortSignal.any([requestSignal, this.#ownershipSession.signal])};
            usedAt = Date.now();
        } finally {
            assertion.prfOutput?.fill(0);
            rawDek?.fill(0);
        }

        // Authentication installed a new epoch; only it can authorize the usage update.
        await this.#recordUsage(PASSKEY_STORE, registration, usedAt, usageSession);
        this.assertSession(usageSession);
    }

    async #discover(signal) {
        // Check the cryptographic capability and open storage without authenticating.
        if (!globalThis.crypto?.subtle) {
            throw storageError("vault-coordination-unavailable", "Vault requires Web Crypto in a supported browser and secure context.");
        }
        try {
            // The metadata store permits one authentication record and no other entries.
            const [metadata, metadataKeys] = await this.#storage.read(META_STORE, store => [store.get(VAULT_ID), store.getAllKeys(undefined, 2)],
                undefined, signal, [undefined, []]);
            if (metadataKeys.some(key => key !== VAULT_ID)) {
                throw storageError("vault-schema-incompatible", "Vault metadata store contains unsupported records.");
            }
            if (metadata !== undefined) validateMetadata(metadata);
            else {
                // Only an empty supported database may be initialized when its authentication metadata is absent.
                const keys = await this.#storage.read(STORES, (_, transaction) =>
                    STORES.map(name => transaction.objectStore(name).getAllKeys(undefined, 1)), undefined, signal, []);
                if (keys.some(store => store.length)) throw storageError("vault-metadata-damaged");
            }
            signal.throwIfAborted();
            this.#metadata = metadata ?? null;
            this.#setStatus(metadata ? "locked" : "uninitialized");
        } catch (error) {
            throw error.code ? error : storageError("vault-storage-unavailable");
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
        const authentication = request.authentication(session.signal);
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

    async #listPasskeys(signal) {
        // List non-sensitive metadata for registered passkeys.
        await this.#establish(signal);
        if (!this.#metadata) return [];
        validateMetadata(this.#metadata);
        const records = await this.#loadPasskeys(undefined, signal);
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

        // Read the latest authentication records together, after any queued password or registration writes.
        const [current, passkey] = registration ? await this.#storage.read([META_STORE, PASSKEY_STORE], (store, transaction) =>
            [store.get(VAULT_ID), transaction.objectStore(PASSKEY_STORE).get(registration.id)], check, signal) :
            [await this.#loadMetadata(check, signal)];
        check();
        validateMetadata(current);
        if (current.vaultId !== metadata.vaultId || !sameBytes(current.user.id, metadata.user.id)) {
            throw new Error("Vault identity changed during authentication.");
        }
        if (registration && (!passkey || !samePasskeyRegistration(validatePasskey(passkey), registration))) throw routingError("vault-passkey-conflict");
        if (!registration && !samePasswordWrapper(metadata.password, current.password)) {
            throw new Error("Vault password metadata changed during authentication.");
        }
        this.#metadata = current;
        this.#startSession(dek);
        return this.#epoch;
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
        this.revoke();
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
            this.revoke();
            this.#setStatus("uninitialized");
            throw new Error("Vault is not initialized.");
        }
        return validateMetadata(metadata);
    }

    async #session(request) {
        // Capture the active epoch for internal callers and retain the admitted epoch for worker requests.
        const context = request;
        if (context.instance !== this.#instance) throw storageError("stale-session", "The Vault worker generation changed during the operation.");
        if (context.epoch === null) throw new Error("Vault is locked.");
        this.assertSession(context);
        await this.#establish(context.signal);
        this.assertSession(context);
        return {...context, metadata:this.#metadata, signal:AbortSignal.any([context.signal, this.#ownershipSession.signal])};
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
                if (!samePasskeyRegistration(validatePasskey(current), record)) return;

                // Recheck against committed data and preserve all current configuration and ciphertext.
                if (!validLastUsedAt(current.lastUsedAt) || !shouldUpdateLastUsedAt(current.lastUsedAt, usedAt)) return;
                return store.put({...current, lastUsedAt:new Date(usedAt).toISOString()});
            });
        } catch {
            // Usage is best effort; callers still enforce their original session and cancellation checks.
        }
    }

    #writeRecord(storeName, session, read, write) {
        // Check the same authenticated request through the final abortable write.
        const check = () => this.assertSession(session);
        if (storeName !== PASSKEY_STORE) return this.#storage.write(storeName, read, write, check, session.signal);
        return this.#storage.write([PASSKEY_STORE, META_STORE], (store, transaction) =>
            [read(store), transaction.objectStore(META_STORE).get(VAULT_ID)], (store, [current, metadata]) => {
            this.#checkMetadata(metadata, session.metadata);
            return write(store, current);
        }, check, session.signal);
    }

    #checkMetadata(current, expected) {
        // Tie protected writes to the authenticated Vault and wrapper, allowing independent settings changes.
        validateMetadata(current);
        if (current.vaultId !== expected?.vaultId || !sameBytes(current.user.id, expected.user.id) ||
            !samePasswordWrapper(current.password, expected.password)) throw new Error("Vault authentication metadata changed during the operation.");
    }

    #setStatus(status, force = false) {
        // Publish the status and public deadline, never the active key or session token.
        if (this.#status === status && !force) return;
        this.#status = status;
        this.#notify(STATUS_EVENT);
    }

    #notifyChanged(kind, action) {
        // Publish only the type of committed change.
        this.#notify(RESOURCES_EVENT, {kind, action});
    }
}
