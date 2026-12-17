import {bytes, base64Encode, ENCODER, DECODER, KEY_USAGES, copySigningBytes, keyParameters, generateSigningKey,
    keySigningAlgorithms, exportSigningKey, importSigningKey, importVerificationKey, sign, verify, sha256Hex,
    encrypt, decrypt} from "../vault/crypto.js";
import {accountsError as storageError} from "../protocol.js";
import {OWNER_INDEX} from "../storage.js";
import {checkAccountId} from "../registry.js";
import {resourceArguments, resourceOptionSpecs, checkResourceName, isJsonValue} from "./protocol.js";
import {KEY_PARAMETER_FIELDS, MAX_CERTIFICATE_SIZE, namedMetadata, secretJson, certificateImport, recordRevision,
    validLastUsedAt, shouldUpdateLastUsedAt, newRecordId, keyPurpose, secretPurpose, secretNamePurpose, keyNamePurpose,
    certificateNamePurpose, assertNamedPrecondition, encryptName, certificatePurpose, isCertificateFormat, checkCertificateFileName, validateNamedRecord,
    authenticateName, assertNamedSnapshot, newNamedRevision, nextNamedRevision, metadataFields, encryptFields, readFields} from "./records.js";

const SECRET_STORE = "secrets", KEY_STORE = "keys", CERTIFICATE_STORE = "certificates";
const NAME_INDEX = "name", RESOURCE_RECORD_VERSION = 4;
const RESOURCE_COLLECTIONS = {
    secrets:[SECRET_STORE, "Secret", secretPurpose, secretNamePurpose],
    keys:[KEY_STORE, "Key", keyPurpose, keyNamePurpose],
    certificates:[CERTIFICATE_STORE, "Certificate", certificatePurpose, certificateNamePurpose]
};

// class
export default class NamedResources {
    // fields
    #storage;
    #vault;
    #notify;
    #operations = {
        "secrets.set": ([name, value], options, request) => this.#setSecret(name, value, options, request),
        "secrets.get": ([name], options, request) => this.#getSecret(name, request),
        "keys.create": ([name], options, request) => this.#createKey(name, options, request),
        "keys.update": ([name, changes], options, request) => this.#updateKey(name, changes, request),
        "keys.sign": ([name, data], options, request) => this.#signKey(name, data, request),
        "keys.verify": ([name, data, signature], options, request) => this.#verifyKey(name, data, signature, request),
        "certificates.import": ([name, data], options, request) => this.#importCertificate(name, data, options, request),
        "certificates.update": ([name, changes], options, request) => this.#updateCertificate(name, changes, request)
    };

    // ctor
    constructor(storage, vault, notify) {
        this.#storage = storage;
        this.#vault = vault;
        this.#notify = notify;
    }

    // methods
    async run(accountId, method, args, request, workflow) {
        // Only worker-local Provider workflows may dispatch mutation methods.
        const [collection, operation] = method.split(".");
        if (!Object.hasOwn(RESOURCE_COLLECTIONS, collection) || !Object.hasOwn(resourceOptionSpecs, method)) throw new TypeError("Unknown Account resource operation.");
        if (resourceOptionSpecs[method][2] && !workflow) throw storageError("account-management-required", "Account Provider management is required.");
        const {metadata, scope} = resourceArguments(method, args);
        if (operation === "update" && !isJsonValue(args[1])) throw new TypeError("Invalid resource metadata.");
        const context = {...request, accountId:checkAccountId(accountId), scope, workflow};
        if (Object.hasOwn(this.#operations, method)) return this.#operations[method](args, metadata, context);
        if (operation === "getInfo") return this.#getNamedInfo(collection, args[0], context);
        if (operation === "has") return this.#hasNamedRecord(collection, args[0], context);
        if (operation === "list") return this.#listNamedInfo(collection, context);
        return this.#removeNamedResource(collection, args[0], context);
    }

    // methods private
    #session(request) { return this.#vault.resourceSession(request); }
    #assertSession(session) { this.#vault.assertSession(session); }
    #readRecord(store, read, session) { return this.#storage.readOwned(store, read, () => this.#assertSession(session), session); }
    #writeRecord(store, session, read, write, usedAt) {
        return this.#storage.writeOwned(store, read, write, () => this.#assertSession(session), session, usedAt);
    }
    #changed(kind, action, session) { this.#notify(kind, action, session.accountId, session.workflow); }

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
                this.#assertSession(session);
                assertNamedPrecondition(existing, session.scope);
                if (existing) {
                    this.#validateSecretRecord(existing);
                    await authenticateName(existing, session, session => this.#assertSession(session), secretNamePurpose, "Secret");
                }
                this.#assertSession(session);
                const identity = this.#resourceIdentity(session, existing?.id);
                const [encrypted, fields, authenticatedName] = await Promise.all([
                    encrypt(session.key, plaintext, secretPurpose(identity, "value")),
                    encryptFields(session.key, identity, secretPurpose, metadataFields(metadata, !existing)),
                    existing ? existing.authenticatedName : encryptName(session.key, name, secretNamePurpose(identity))
                ]);
                this.#assertSession(session);
                const retried = retry;
                retry = false;
                await this.#writeRecord(SECRET_STORE, session, store => this.#namedIndex(store, name, session), (store, current) => {
                    this.#assertSession(session);
                    assertNamedPrecondition(current, session.scope);
                    if (!existing && current) {
                        if (retried) throw new Error("Secret changed repeatedly during the operation.");
                        retry = true;
                        return;
                    }
                    const record = {...identity, name, authenticatedName, ...encrypted};
                    if (current) {
                        this.#validateSecretRecord(current);
                        assertNamedSnapshot(current, existing, secretNamePurpose, "Secret");
                        Object.assign(record, {createdAt:current.createdAt, lastUsedAt:current.lastUsedAt}, nextNamedRevision(current, "Secret"));
                    } else {
                        if (existing) assertNamedSnapshot(current, existing, secretNamePurpose, "Secret");
                        Object.assign(record, newNamedRevision());
                    }
                    Object.assign(record, {label:current?.label, description:current?.description}, fields);
                    return current ? store.put(record) : store.add(record);
                });
                if (retry) this.#assertSession(session);
            } while (retry);
        } finally {
            plaintext.fill(0);
        }
        this.#changed("secret", "saved", session);
        this.#assertSession(session);
    }

    async #getSecret(name, request) {
        // Retrieve and decrypt one named secret.
        checkResourceName(name);
        const session = await this.#session(request);
        const record = await this.#findNamedRecord(SECRET_STORE, name, session);
        this.#assertSession(session);
        assertNamedPrecondition(record, session.scope);
        if (!record) return undefined;
        this.#validateSecretRecord(record);
        await authenticateName(record, session, session => this.#assertSession(session), secretNamePurpose, "Secret");
        this.#assertSession(session);
        let plaintext, value, usedAt;
        try {
            plaintext = await decrypt(session.key, record, secretPurpose(record, "value"));
            this.#assertSession(session);
            value = JSON.parse(DECODER.decode(plaintext));
            usedAt = Date.now();
        } catch (error) {
            this.#assertSession(session);
            throw new Error("Secret cannot be decrypted or is damaged.", { cause: error });
        } finally {
            plaintext?.fill(0);
        }

        // Confirm the Account and named record still exist before releasing decrypted data.
        const current = await this.#findNamedRecord(SECRET_STORE, name, session);
        assertNamedPrecondition(current, session.scope);
        assertNamedSnapshot(current, record, secretNamePurpose, "Secret");
        await this.#recordUsage(SECRET_STORE, current, usedAt, session);
        this.#assertSession(session);
        return value;
    }

    async #createKey(name, options = {}, request) {
        // Check the requested identity and key parameters before generating anything.
        checkResourceName(name, "Key");
        const metadata = metadataFields(namedMetadata(options, "Key", KEY_PARAMETER_FIELDS), true);
        const {label, description} = metadata;
        const parameters = keyParameters(options, true);
        const session = await this.#session(request);
        const existing = await this.#findNamedRecord(KEY_STORE, name, session);
        this.#assertSession(session);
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
            this.#assertSession(session);
            const spki = await exportSigningKey("spki", publicKey);
            this.#assertSession(session);
            record.publicKey = base64Encode(spki);
            record.fingerprint = await sha256Hex(spki);
            this.#assertSession(session);
            privateBytes = new Uint8Array(await exportSigningKey("pkcs8", privateKey));
            privateKey = null;
            this.#assertSession(session);
            record.privateKey = await encrypt(session.key, privateBytes, keyPurpose(record, "private"));
            this.#assertSession(session);
        } catch (error) {
            this.#assertSession(session);
            throw error;
        } finally {
            privateKey = null;
            privateBytes?.fill(0);
        }

        // Commit the complete encrypted record using the unique name index.
        const [fields, authenticatedName] = await Promise.all([
            encryptFields(session.key, record, keyPurpose, metadata),
            encryptName(session.key, name, keyNamePurpose(record))
        ]);
        Object.assign(record, fields, {authenticatedName});
        this.#assertSession(session);
        Object.assign(record, newNamedRevision());
        await this.#saveIndexedName(name, () => this.#writeRecord(KEY_STORE, session, null, store => store.add(record)));
        this.#changed("key", "saved", session);
        this.#assertSession(session);
        return this.#keyInfo(record, parameters, label, description);
    }

    async #updateKey(name, options, request) {
        // Encrypt only the supplied fields for the selected immutable identity.
        checkResourceName(name, "Key");
        if (options === undefined) throw new TypeError("Key metadata must be an object.");
        const metadata = namedMetadata(options, "Key");
        const session = await this.#session(request);
        const record = await this.#findNamedRecord(KEY_STORE, name, session);
        this.#assertSession(session);
        assertNamedPrecondition(record, session.scope);
        if (!record) throw new Error(`Key '${name}' was not found.`);
        await this.#authenticateKeyName(record, session);
        if (!Object.keys(metadata).length) return;
        await readFields(record, session, session => this.#assertSession(session), keyPurpose, ["description"], "Key");
        this.#assertSession(session);
        const fields = await encryptFields(session.key, record, keyPurpose, metadata);
        this.#assertSession(session);

        // Merge with the current revision so independent concurrent edits are preserved.
        await this.#updateNamedRecord(KEY_STORE, record, fields, keyNamePurpose, session, "Key", current => this.#validateKeyRecord(current));
        this.#changed("key", "saved", session);
        this.#assertSession(session);
    }

    async #signKey(name, data, request) {
        // Snapshot the data before resolving the authenticated Key in the active session.
        checkResourceName(name, "Key");
        const message = copySigningBytes(data, "data");
        try {
            const session = await this.#session(request);
            const record = await this.#findNamedRecord(KEY_STORE, name, session);
            this.#assertSession(session);
            if (!record) throw new Error(`Key '${name}' was not found.`);
            const parameters = await this.#authenticateKeyName(record, session);
            this.#assertSession(session);
            const {keyAlgorithm, operation} = keySigningAlgorithms(parameters);

            // Import a signing-only handle and clear the decrypted PKCS#8 as soon as import finishes.
            const privateKey = await importSigningKey(session.key, record.privateKey, keyPurpose(record, "private"), keyAlgorithm,
                () => this.#assertSession(session));
            this.#assertSession(session);

            // Return the native signature only while the same session and named identity are current.
            const signature = await sign(operation, privateKey, message);
            const usedAt = Date.now();
            this.#assertSession(session);
            const current = await this.#findNamedRecord(KEY_STORE, name, session);
            this.#assertSession(session);
            assertNamedSnapshot(current, record, keyNamePurpose, "Key");
            await this.#recordUsage(KEY_STORE, current, usedAt, session);
            this.#assertSession(session);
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
            this.#assertSession(session);
            if (!record) throw new Error(`Key '${name}' was not found.`);
            const parameters = await this.#authenticateKeyName(record, session);
            this.#assertSession(session);

            // Import only the authenticated public key and verify the native signature.
            const {keyAlgorithm, operation} = keySigningAlgorithms(parameters);
            const publicKey = await importVerificationKey(record.publicKey, keyAlgorithm);
            this.#assertSession(session);
            const valid = await verify(operation, publicKey, signatureBytes, message);
            const usedAt = Date.now();

            // Guard either verification result against a stale session or named identity.
            this.#assertSession(session);
            const current = await this.#findNamedRecord(KEY_STORE, name, session);
            this.#assertSession(session);
            assertNamedSnapshot(current, record, keyNamePurpose, "Key");
            if (valid) await this.#recordUsage(KEY_STORE, current, usedAt, session);
            this.#assertSession(session);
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
            this.#assertSession(session);
            const existing = await this.#findNamedRecord(CERTIFICATE_STORE, name, session);
            if (existing) {
                await this.#authenticateResourceOwner(CERTIFICATE_STORE, existing, session);
                throw new Error(`A certificate named '${name}' already exists.`);
            }
            const fingerprint = await sha256Hex(plaintext);
            this.#assertSession(session);
            record = {...this.#resourceIdentity(session), name, type, format, size:plaintext.length, fingerprint};
            record.data = await encrypt(session.key, plaintext, certificatePurpose(record, "data"));
            this.#assertSession(session);
        } finally {
            plaintext.fill(0);
        }

        // Store the file and independently encrypted metadata in one unique-index write.
        const fields = metadataFields(metadata, true);
        const [encryptedFields, authenticatedName] = await Promise.all([
            encryptFields(session.key, record, certificatePurpose, {fileName, ...fields}),
            encryptName(session.key, name, certificateNamePurpose(record))
        ]);
        Object.assign(record, encryptedFields, {authenticatedName});
        this.#assertSession(session);
        Object.assign(record, newNamedRevision());
        await this.#saveIndexedName(name, () => this.#writeRecord(CERTIFICATE_STORE, session, null, store => store.add(record)), "certificate");
        this.#changed("certificate", "saved", session);
        this.#assertSession(session);
        return this.#certificateInfo(record, [fileName, fields.label, fields.description]);
    }

    async #updateCertificate(name, options, request) {
        // Encrypt only the supplied fields, bound to the existing file identity.
        checkResourceName(name, "Certificate");
        if (options === undefined) throw new TypeError("Certificate metadata must be an object.");
        const metadata = namedMetadata(options, "Certificate");
        // Verify the indexed name and mandatory filename before editing.
        const session = await this.#session(request);
        const record = await this.#findNamedRecord(CERTIFICATE_STORE, name, session);
        this.#assertSession(session);
        assertNamedPrecondition(record, session.scope);
        if (!record) throw new Error(`Certificate '${name}' was not found.`);
        this.#validateCertificateRecord(record);
        await authenticateName(record, session, session => this.#assertSession(session), certificateNamePurpose, "Certificate");
        if (!Object.keys(metadata).length) return;
        await this.#readCertificateMetadata(record, session, ["fileName"]);
        this.#assertSession(session);
        const fields = await encryptFields(session.key, record, certificatePurpose, metadata);
        this.#assertSession(session);

        // Merge with the current revision so independent concurrent edits are preserved.
        await this.#updateNamedRecord(CERTIFICATE_STORE, record, fields, certificateNamePurpose, session, "Certificate",
            current => this.#validateCertificateRecord(current));
        this.#changed("certificate", "saved", session);
        this.#assertSession(session);
    }

    async #secretInfo(record, session) {
        // Authenticate the index entry and decrypt metadata for inspection.
        this.#validateSecretRecord(record);
        await authenticateName(record, session, session => this.#assertSession(session), secretNamePurpose, "Secret");
        const [label, description] = await readFields(record, session, session => this.#assertSession(session), secretPurpose, ["label", "description"], "Secret");
        return {
            id: record.id,
            accountId: record.accountId,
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
        return {id, accountId:checkAccountId(session.accountId), version:RESOURCE_RECORD_VERSION};
    }

    #namedIndex(store, name, session) {
        return store.index(NAME_INDEX).get([checkAccountId(session.accountId), name]);
    }

    async #findNamedRecord(storeName, name, session) {
        // A hit must match the requested name and scope before any authenticated use.
        const record = await this.#readRecord(storeName, store => this.#namedIndex(store, name, session), session);
        if (record && (record.name !== name || record.accountId !== session.accountId)) {
            throw new Error("Vault resource index returned an inconsistent name or ownership scope.");
        }
        return record;
    }

    async #readNamedInfo(storeName, record, session) {
        // Authenticate and project metadata without decrypting the resource payload.
        if (storeName === SECRET_STORE) return this.#secretInfo(record, session);
        if (storeName === KEY_STORE) return this.#readKeyInfo(record, session);
        return this.#certificateInfo(record, await this.#readCertificateInfoFields(record, session));
    }

    async #getNamedInfo(collection, name, request) {
        // Read descriptive metadata within the admitted owner and session.
        const [storeName, kind] = RESOURCE_COLLECTIONS[collection];
        checkResourceName(name, kind);
        const session = await this.#session(request);
        const record = await this.#findNamedRecord(storeName, name, session);
        this.#assertSession(session);
        if (!record) return undefined;
        const info = await this.#readNamedInfo(storeName, record, session);
        this.#assertSession(session);
        return info;
    }

    async #removeNamedResource(collection, name, request) {
        // Check the caller's snapshot, then authenticate and delete the exact record.
        const [storeName, kind, , namePurpose] = RESOURCE_COLLECTIONS[collection];
        checkResourceName(name, kind);
        const session = await this.#session(request);
        const record = await this.#findNamedRecord(storeName, name, session);
        this.#assertSession(session);
        assertNamedPrecondition(record, session.scope);
        if (!record) return;
        await this.#authenticateResourceOwner(storeName, record, session);
        await this.#deleteNamedRecord(storeName, record, namePurpose, session, kind);
        this.#changed(kind.toLowerCase(), "removed", session);
        this.#assertSession(session);
    }

    async #listNamedInfo(collection, request) {
        // Index and authenticate only the admitted owner's records.
        const [storeName] = RESOURCE_COLLECTIONS[collection];
        const session = await this.#session(request);
        const accountId = checkAccountId(session.accountId);
        const records = await this.#readRecord(storeName, store => store.index(OWNER_INDEX).getAll(accountId), session);
        if (records.some(record => record.accountId !== accountId)) {
            throw new Error("Vault resource index returned an inconsistent ownership scope.");
        }
        // Settle all projections while admission is still held.
        const results = await Promise.allSettled(records.map(record => this.#readNamedInfo(storeName, record, session)));
        return results.map(result => {
            if (result.status === "rejected") throw result.reason;
            return result.value;
        }).sort((left, right) => left.name.localeCompare(right.name));
    }

    async #hasNamedRecord(collection, name, request) {
        // Authenticate existence within the current Identity and Vault session.
        const [storeName, kind] = RESOURCE_COLLECTIONS[collection];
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
            return authenticateName(record, session, session => this.#assertSession(session), certificateNamePurpose, "Certificate");
        }
        this.#validateSecretRecord(record);
        await authenticateName(record, session, session => this.#assertSession(session), secretNamePurpose, "Secret");
    }

    #validateSecretRecord(record) {
        validateNamedRecord(record);
        if (!bytes(record.iv, 12) || !(bytes(record.ciphertext)?.length > 16)) throw new Error("Secret payload is damaged.");
    }

    #updateNamedRecord(storeName, record, fields, purpose, session, kind, validate) {
        // Merge with the current revision only after confirming the immutable identity.
        return this.#writeRecord(storeName, session, store => this.#namedIndex(store, record.name, session), (store, current) => {
            assertNamedPrecondition(current, session.scope);
            assertNamedSnapshot(current, record, purpose, kind);
            validate(current);
            return store.put({...current, ...fields, ...nextNamedRevision(current, kind)});
        });
    }

    #deleteNamedRecord(storeName, record, purpose, session, kind) {
        // Delete only the identity whose name was authenticated before this transaction.
        return this.#writeRecord(storeName, session, store => this.#namedIndex(store, record.name, session), (store, current) => {
            this.#assertSession(session);
            assertNamedPrecondition(current, session.scope);
            assertNamedSnapshot(current, record, purpose, kind);
            validateNamedRecord(current, kind);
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

    #keyInfo(record, parameters, label, description) {
        // Project only contract fields and return a fresh usages array.
        const { id, accountId, name, publicKey, fingerprint, createdAt, modifiedAt, lastUsedAt, revision } = record;
        return { id, accountId, name, label, description, ...parameters, usages:[...KEY_USAGES], publicKey, fingerprint, createdAt, modifiedAt, lastUsedAt, revision };
    }

    #validateKeyRecord(record) {
        // Require an explicit supported identity before using any persisted value as AAD.
        validateNamedRecord(record, "Key");
        if (typeof record.publicKey !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/u.test(record.publicKey) ||
            !bytes(record.privateKey?.iv, 12) || !(bytes(record.privateKey?.ciphertext)?.length > 16) ||
            typeof record.fingerprint !== "string" || !/^[0-9a-f]{64}$/u.test(record.fingerprint)) {
            throw new Error("Key public metadata is damaged.");
        }
        try { return keyParameters(record); }
        catch (error) { throw new Error("Key algorithm parameters are damaged.", { cause:error }); }
    }

    async #authenticateKeyName(record, session) {
        // Validate the public key identity bound to the indexed name.
        const parameters = this.#validateKeyRecord(record);
        await authenticateName(record, session, session => this.#assertSession(session), keyNamePurpose, "Key");
        return parameters;
    }

    async #readKeyInfo(record, session) {
        // Return only public identity and descriptive metadata.
        const parameters = await this.#authenticateKeyName(record, session);
        const [label, description] = await readFields(record, session, session => this.#assertSession(session), keyPurpose, ["label", "description"], "Key");
        this.#assertSession(session);
        return this.#keyInfo(record, parameters, label, description);
    }

    #validateCertificateRecord(record) {
        // Validate persisted fields before incorporating them into authenticated data.
        validateNamedRecord(record, "Certificate");
        if (!isCertificateFormat(record.type, record.format) || !Number.isSafeInteger(record.size) ||
            record.size < 1 || record.size > MAX_CERTIFICATE_SIZE ||
            !bytes(record.data?.iv, 12) || !bytes(record.data?.ciphertext, record.size + 16) ||
            typeof record.fingerprint !== "string" || !/^[0-9a-f]{64}$/u.test(record.fingerprint)) {
            throw new Error("Certificate file identity is damaged.");
        }
    }

    async #readCertificateMetadata(record, session, fields) {
        // Authenticate the selected metadata independently of the payload.
        const values = await readFields(record, session, session => this.#assertSession(session), certificatePurpose, fields, "Certificate");
        try {
            if (fields[0] === "fileName") checkCertificateFileName(values[0]);
            return values;
        } catch (error) {
            this.#assertSession(session);
            throw new Error("Certificate metadata cannot be decrypted or is damaged.", { cause:error });
        }
    }

    async #readCertificateInfoFields(record, session) {
        // Authenticate the selected name before reading the descriptive fields.
        this.#validateCertificateRecord(record);
        await authenticateName(record, session, session => this.#assertSession(session), certificateNamePurpose, "Certificate");
        return this.#readCertificateMetadata(record, session, ["fileName", "label", "description"]);
    }

    #certificateInfo(record, [fileName, label, description]) {
        // Project metadata without exposing internal encrypted fields.
        const {id, accountId, name, type, format, size, fingerprint, createdAt, modifiedAt, lastUsedAt, revision} = record;
        return {id, accountId, name, label, description, type, format, fileName, size, fingerprint, createdAt, modifiedAt, lastUsedAt, revision};
    }

    async #recordUsage(storeName, record, usedAt, session) {
        // Skip the transaction entirely when the available snapshot already covers this minute.
        if (!shouldUpdateLastUsedAt(record.lastUsedAt, usedAt)) return;
        try {
            const bounded = {...session, signal:AbortSignal.any([session.signal, AbortSignal.timeout(1000)])};
            await this.#writeRecord(storeName, bounded, store => store.get(record.id), (store, current) => {
                // Use the same authenticated resource and preserve concurrent metadata edits.
                if (!current || current.id !== record.id || current.version !== record.version || current.createdAt !== record.createdAt) return;
                if (storeName === SECRET_STORE) assertNamedSnapshot(current, record, secretNamePurpose, "Secret");
                if (storeName === KEY_STORE) assertNamedSnapshot(current, record, keyNamePurpose, "Key");

                // Recheck against committed data and preserve all current configuration and ciphertext.
                if (!validLastUsedAt(current.lastUsedAt) || !shouldUpdateLastUsedAt(current.lastUsedAt, usedAt)) return;
                return store.put({...current, lastUsedAt:new Date(usedAt).toISOString()});
            }, usedAt);
        } catch {
            // Usage is best effort; callers still enforce their original session and cancellation checks.
        }
    }
}
