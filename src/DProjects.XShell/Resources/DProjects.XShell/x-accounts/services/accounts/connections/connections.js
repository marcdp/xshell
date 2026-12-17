import {bytes, sameBytes, base64Encode, decryptText} from "../vault/crypto.js";
import {MlDsaUnsupportedError} from "../vault/ml-dsa.js";
import {accountsError} from "../protocol.js";
import {OWNER_INDEX} from "../storage.js";
import {resourceArguments, resourceOptionSpecs, checkResourceName, routingError} from "../resources/protocol.js";
import {assertNamedSnapshot, authenticateName, encryptFields, encryptName, metadataFields, namedMetadata, newNamedRevision,
    newRecordId, nextNamedRevision, readFields, shouldUpdateLastUsedAt, validLastUsedAt, validateNamedRecord} from "../resources/records.js";
import {getProvider, validateData} from "./registry.js";
import {checkConnectionArguments} from "./options.js";
import {checkRealmTransport, matchesRealm, normalizeRealm, requestTarget} from "./realm.js";
import {checkFetchMetadata, ConnectionDiagnosticError, guardedFetch, isHttpResponse, makeRequest} from "./transport.js";

const CONNECTION_STORE = "connections", NAME_INDEX = "name", CONNECTION_RECORD_VERSION = 5;
const MAX_DIGEST_NONCE_ENTRIES = 1024, MAX_DIGEST_NONCE_COUNT = 0xffffffff;

function connectionPurpose({id, version, accountId, authType, realm}, field) {
    // Bind every encrypted field to its owner, exact realm, and provider.
    return JSON.stringify(["connection", version, field, id, accountId, authType, realm]);
}

function connectionNamePurpose(record) { return connectionPurpose(record, "name"); }

function assertExpectedRecord(current, expected, renewing = false) {
    // A missing Connection conflicts with a precondition just like a changed revision.
    if (expected && (current?.id !== expected.expectedId || current.revision !== expected.expectedRevision)) {
        throw renewing ? routingError("vault-resource-conflict") :
            accountsError("vault-resource-conflict", "This Connection changed. Reload it before continuing.");
    }
}

// class
export default class Connections {
    // fields
    #storage;
    #vault;
    #notify;
    #framework;
    #database;
    #generation;
    #validator;
    #connectionOperations = new Map();
    #digestNonceCounts = new Map();
    #nonceEpoch;
    #check = session => this.#vault.assertSession(session);

    // ctor
    constructor(storage, vault, framework, database, generation, notify) {
        this.#storage = storage;
        this.#vault = vault;
        this.#notify = notify;
        this.#framework = new URL(framework);
        this.#database = database;
        this.#generation = generation;
    }

    // methods
    async run(accountId, method, args, request, workflow) {
        // A management handle is worker-local. Public tests and Fetch never receive write authority.
        const context = {...request, accountId, workflow};
        this.#validator ??= import(new URL("services/json-validator.js", this.#framework)).then(({default:Validator}) => new Validator());
        const validator = await this.#validator;
        if (method === "connections.fetch") {
            if (workflow?.pending || args.length !== 2 || typeof request.body !== "function") throw new TypeError("Invalid Connection Fetch.");
            checkFetchMetadata(args[0]);
            if (args[1] !== undefined) checkResourceName(args[1], "Connection");
            return this.#fetchConnection(args[0], args[1], context);
        }
        if (method === "connections.test") {
            if (workflow?.pending) throw new TypeError("A pending Account cannot test Connections.");
            checkConnectionArguments(method, args, validator);
            context.signal = AbortSignal.any([request.signal, AbortSignal.timeout(15000)]);
            return this.#testConnection(args[0], context);
        }
        if (!Object.hasOwn(resourceOptionSpecs, method) || !method.startsWith("connections.")) throw new TypeError("Unknown Connection operation.");
        if (resourceOptionSpecs[method][2] && !workflow) throw accountsError("account-management-required", "Account Provider management is required.");
        const {args:values, metadata} = resourceArguments(method, args);
        const {expected} = checkConnectionArguments(method, values, validator);
        context.expected = expected;
        if (method === "connections.create") return this.#createConnection(args[0], metadata, context);
        if (method === "connections.update") return this.#updateConnection(args[0], args[1], context);
        if (method === "connections.remove") return this.#removeConnection(args[0], context);
        if (method === "connections.list") return this.#listConnections(context);
        const info = await this.#getConnectionInfo(args[0], context, method === "connections.getInfo");
        return method === "connections.has" ? Boolean(info) : info;
    }

    retireAccount(id) {
        // Cascade removal retires any still-streaming request for the removed owner.
        for (const abort of this.#connectionOperations.get("account:" + id) ?? []) abort();
    }

    // methods private
    #session(request) { return this.#vault.resourceSession(request); }
    #readRecord(store, read, session) { return this.#storage.readOwned(store, read, () => this.#check(session), session); }
    #writeRecord(store, session, read, write, usedAt) {
        return this.#storage.writeOwned(store, read, write, () => this.#check(session), session, usedAt);
    }
    #changed(action, session) { this.#notify("connection", action, session.accountId, session.workflow); }

    #dispatch(request, realm, signal, check, before) {
        // Start Fetch under Profile admission and release it before awaiting the remote response.
        return this.#generation.useProfile(() => {
            before?.();
            const pending = guardedFetch(request, realm, signal, check);
            void pending.catch(() => {});
            return {pending};
        }, signal);
    }

    async #select(target, name, session) {
        // Every candidate comes from the same authoritative owner index.
        if (name !== undefined) {
            const record = await this.#requiredConnection(session.accountId, name, session);
            if (!matchesRealm(target, record.realm)) throw routingError("connection-realm-mismatch");
            return record;
        }
        const records = await this.#readOwnedConnections(session.accountId, session);
        let selected, ambiguous = false;
        for (const record of records) {
            await this.#authenticateConnection(record, session);
            if (!matchesRealm(target, record.realm)) continue;
            if (!selected || record.realm.length > selected.realm.length) {
                selected = record;
                ambiguous = false;
            } else if (record.realm.length === selected.realm.length) ambiguous = true;
        }
        if (!selected) throw routingError("connection-not-found");
        if (ambiguous) throw routingError("connection-ambiguous");
        return selected;
    }

    async #fetchConnection(metadata, name, request) {
        // Authenticate routing before asking the document to hand off a potentially one-shot body.
        const session = await this.#session(request);
        const target = requestTarget(metadata.url);
        let record = await this.#select(target, name, session);
        const provider = getProvider(record.authType);
        this.#checkConnectionTransport(record.realm, provider);
        provider.validateHeaders?.(new Headers(metadata.headers));
        provider.validateMethod?.(metadata.method);
        this.#trackConnectionOperation(record.id, request);
        this.#trackConnectionOperation("account:" + record.accountId, request);
        const check = () => this.#check(session);
        const current = async (exact = true) => {
            // Repeat owner and route admission before dispatch, including each challenge response.
            const candidate = name === undefined ? await this.#select(target, undefined, session)
                : await this.#readConnectionById(record.accountId, record.id, session);
            if (exact) this.#assertConnectionSnapshot(candidate, record);
            else assertNamedSnapshot(candidate, record, connectionNamePurpose, "Connection");
            this.#validateConnectionRecord(candidate);
            check();
            return candidate;
        };
        const body = await request.body();
        try {
            const fresh = await current();
            const configuration = await this.#decryptConnectionConfiguration(fresh, session);
            let data = await this.#prepareConnectionConfiguration(provider, configuration, check, true, record.realm);
            const renew = async () => ({record, data} = await this.#renew(record, provider, session, current));
            const expired = provider.accessExpired?.(data);
            if (expired) await renew();
            const native = makeRequest(metadata, body, session.signal);
            let outboundResponse, usedRecord, usedAt, dispatched = false, response;
            const execute = () => provider.fetch(native, data, Object.freeze({realm:record.realm, signal:session.signal, check,
                allocateDigestNonceCount:(realm, nonce) => this.#allocateDigestNonceCount(record, session, realm, nonce),
                fetch:async outbound => {
                    usedRecord = await current();
                    const {pending} = await this.#dispatch(outbound, record.realm, session.signal, check, () => provider.assertAccess?.(data));
                    dispatched = true;
                    outboundResponse = await pending;
                    usedAt = Date.now();
                    return outboundResponse;
                }}));
            try { response = await execute(); }
            catch (error) {
                if (expired || dispatched || error?.code !== "connection-authentication-required" || !provider.accessExpired?.(data)) throw error;
                await renew();
                response = await execute();
            }
            if (response !== outboundResponse || !isHttpResponse(response)) {
                void response?.body?.cancel().catch(() => {});
                throw new TypeError("Unsupported Connection response.");
            }
            try {
                await this.#recordConnectionUsage(usedRecord, usedAt, session);
                await this.#generation.useProfile(check, session.signal);
                return response;
            } catch (error) {
                void response.body?.cancel().catch(() => {});
                throw error;
            }
        } finally {
            // Release an upload stream when Fetch did not take ownership.
            if (body instanceof ReadableStream && !body.locked) void body.cancel().catch(() => {});
        }
    }

    async #renew(record, provider, session, current) {
        // Serialize renewal per immutable Connection and recheck before saving the replacement.
        const check = () => this.#check(session);
        const name = "xshell:accounts-connection-renewal:" + this.#database + ":" + record.id;
        return navigator.locks.request(name, {signal:session.signal}, async () => {
            const latest = await current(false);
            const saved = await this.#decryptConnectionConfiguration(latest, session);
            const data = await this.#prepareConnectionConfiguration(provider, saved, check, true, latest.realm);
            if (!provider.accessExpired(data)) return {record:latest, data};
            const expected = {expectedId:latest.id, expectedRevision:latest.revision};
            const verify = async () => {
                const candidate = await current(false);
                assertExpectedRecord(candidate, expected, true);
                this.#assertConnectionSnapshot(candidate, latest);
            };
            await verify();
            const replacement = await provider.renew(data, Object.freeze({realm:latest.realm, signal:session.signal, check,
                fetch:async (request, realm, signal, check) => {
                    const {pending} = await this.#dispatch(request, realm, signal, check);
                    return pending;
                }}));
            await verify();
            provider.assertAccess(replacement);
            try {
                const committed = await this.#saveConnection(latest, session, expected, {authInfo:JSON.stringify(replacement)},
                    () => provider.assertAccess(replacement));
                return {record:committed, data:replacement};
            } catch (error) {
                check();
                if (error?.code === "vault-resource-conflict" || error?.code === "connection-authentication-required") throw error;
                throw routingError("connection-refresh-unavailable");
            }
        });
    }

    async #createConnection(name, options, request) {
        // Validate configuration before encrypting; the unique indexes arbitrate concurrent creation.
        const session = await this.#session(request);
        const {accountId} = session;
        const {authType, realm:rawRealm, authInfo} = options;
        const provider = getProvider(authType);
        const realm = normalizeRealm(rawRealm);
        this.#checkConnectionTransport(realm, provider);
        const metadata = namedMetadata(options, "Connection", ["authType", "realm", "authInfo"]);
        await validateData(provider, authInfo, () => this.#check(session), realm, await this.#validator);
        const record = {id:newRecordId(), version:CONNECTION_RECORD_VERSION, accountId, name, authType, realm,
            ...newNamedRevision(), lastTestedAt:null, lastTestSucceeded:null};
        const fields = metadataFields(metadata, true);
        const [encrypted, authenticatedName] = await Promise.all([
            encryptFields(session.key, record, connectionPurpose, {...fields, authInfo:JSON.stringify(authInfo)}),
            encryptName(session.key, name, connectionNamePurpose(record))
        ]);
        try {
            await this.#writeRecord(CONNECTION_STORE, session, null, store => store.add({...record, ...encrypted, authenticatedName}));
        } catch (error) {
            if (error?.name === "ConstraintError") throw new Error("A Connection with that name or realm already exists.");
            throw error;
        }

        this.#changed("saved", session);
        this.#check(session);
        return this.#connectionInfo(record, [fields.label, fields.description]);
    }

    async #getConnectionInfo(name, request, includeMetadata = true) {
        // Check the exact authenticated name in the admitted owner scope.
        const session = await this.#session(request);
        const record = await this.#readOwnedConnections(session.accountId, session, name);
        if (!record) return undefined;
        if (includeMetadata) return this.#readConnectionInfo(record, session);
        await this.#authenticateConnection(record, session);
        return true;
    }

    async #listConnections(request) {
        // Authenticate the admitted owner's Connections before returning metadata.
        const session = await this.#session(request);
        const records = await this.#readOwnedConnections(session.accountId, session);
        const results = await Promise.allSettled(records.map(record => this.#readConnectionInfo(record, session)));
        this.#check(session);
        return results.map(result => {
            if (result.status === "rejected") throw result.reason;
            return result.value;
        }).sort((left, right) => left.name.localeCompare(right.name));
    }

    async #updateConnection(name, options, request) {
        // Prepare the full replacement against the provider of the authenticated record.
        const fields = namedMetadata(options, "Connection", ["authInfo"]);
        const session = await this.#session(request);
        const {accountId, expected} = session;
        const record = await this.#requiredConnection(accountId, name, session, expected);
        const replacing = Object.hasOwn(options, "authInfo");
        if (replacing) {
            await validateData(getProvider(record.authType), options.authInfo, () => this.#check(session), record.realm, await this.#validator);
            fields.authInfo = JSON.stringify(options.authInfo);
        }
        if (!Object.keys(fields).length) {
            if (expected) await this.#writeConnection(record, session, expected);
            return;
        }

        await this.#saveConnection(record, session, expected, fields);
    }

    async #saveConnection(record, session, expected, fields, assertRenewedAccess) {
        // Use the same encrypted replacement and revision checks for editing and renewal.
        const renewing = assertRenewedAccess !== undefined;
        const explicitReplacement = !renewing && Object.hasOwn(fields, "authInfo");
        const encrypted = await encryptFields(session.key, record, connectionPurpose, fields);
        let previousGeneration, saved;
        await this.#writeConnection(record, session, expected, (store, current) => {
            this.#validateConnectionRecord(current);
            assertRenewedAccess?.();
            if (explicitReplacement) previousGeneration = base64Encode(current.authInfo.iv);
            const test = explicitReplacement ? {lastTestedAt:null, lastTestSucceeded:null} : {};
            saved = {...current, ...encrypted, ...test, ...nextNamedRevision(current, "Connection")};
            return store.put(saved);
        }, renewing);
        // Renewal leaves active requests alone. Final admission checks the saved snapshot before any new dispatch.
        if (explicitReplacement) this.#invalidateConnection(record.id, previousGeneration);
        this.#changed("saved", session);
        this.#check(session);
        return saved;
    }

    async #removeConnection(name, request) {
        // Resolve removal within the admitted scope and preserve conditional missing-record behavior.
        const session = await this.#session(request);
        const {accountId, expected} = session;
        const record = await this.#readOwnedConnections(accountId, session, name);
        assertExpectedRecord(record, expected);
        if (!record) return;
        await this.#authenticateConnection(record, session);

        // Invalidate admitted requests only after the guarded deletion commits.
        await this.#writeConnection(record, session, expected, (store, current) => {
            this.#validateConnectionRecord(current);
            return store.delete(current.id);
        });
        this.#invalidateConnection(record.id);
        this.#changed("removed", session);
        this.#check(session);
    }

    #writeConnection(record, session, expected, mutate, renewing = false) {
        // Check the caller's snapshot and authenticated identity in the write transaction.
        return this.#writeRecord(CONNECTION_STORE, session, store => store.index(NAME_INDEX).get([record.accountId, record.name]), (store, current) => {
            assertExpectedRecord(current, expected, renewing);
            assertNamedSnapshot(current, record, connectionNamePurpose, "Connection");
            return mutate?.(store, current);
        });
    }

    #invalidateConnection(id, generation) {
        // Explicit replacement and deletion retire admitted operations, including active response streams.
        for (const abort of this.#connectionOperations.get(id) ?? []) abort();

        // Replacement retires the previous configuration. Removal retires the entire identity.
        for (const [key, state] of this.#digestNonceCounts) {
            if (state.id === id && (generation === undefined || state.generation === generation)) this.#digestNonceCounts.delete(key);
        }
    }

    #allocateDigestNonceCount(record, session, realm, nonce) {
        // Each draft test is a single exchange with its own client nonce.
        this.#check(session);
        if (!record) return "00000001";
        if (this.#nonceEpoch !== session.epoch) {
            this.#digestNonceCounts.clear();
            this.#nonceEpoch = session.epoch;
        }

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
        validateNamedRecord(record, "Connection", CONNECTION_RECORD_VERSION);
        getProvider(record.authType);
        if (normalizeRealm(record.realm) !== record.realm ||
            !bytes(record.authInfo?.iv, 12) || !(bytes(record.authInfo?.ciphertext)?.length >= 16)) {
            throw new Error("Connection identity or encrypted configuration is damaged.");
        }
        const {lastTestedAt, lastTestSucceeded} = record;
        if (!Object.hasOwn(record, "lastTestedAt") || !Object.hasOwn(record, "lastTestSucceeded") ||
            !validLastUsedAt(lastTestedAt) || (lastTestedAt === null ? lastTestSucceeded !== null : typeof lastTestSucceeded !== "boolean")) {
            throw new Error("Connection test metadata is damaged.");
        }
    }

    #checkConnectionTransport(realm, provider) {
        // The provider or development generation can permit HTTP on the supported loopback hosts.
        checkRealmTransport(realm, provider.allowHttpLocalhost || this.#framework.pathname.endsWith(".dev/"));
    }

    async #authenticateConnection(record, session) {
        // Authenticate the stored realm and provider identifier as part of the name's associated data.
        this.#validateConnectionRecord(record);
        await authenticateName(record, session, this.#check, connectionNamePurpose, "Connection");
        return record;
    }

    async #readOwnedConnections(accountId, session, name) {
        // Resolve records through their compound indexes after authoritative owner admission.
        const record = await this.#readRecord(CONNECTION_STORE, store => name === undefined ? store.index(OWNER_INDEX).getAll(accountId)
            : store.index(NAME_INDEX).get([accountId, name]), session);
        for (const item of [].concat(record ?? [])) {
            if (item.accountId !== accountId || (name !== undefined && item.name !== name)) throw new Error("Connection ownership is damaged.");
        }
        return record;
    }

    async #requiredConnection(accountId, name, session, expected) {
        const record = await this.#readOwnedConnections(accountId, session, name);
        assertExpectedRecord(record, expected);
        if (!record) throw routingError("connection-not-found");
        return this.#authenticateConnection(record, session);
    }

    async #readConnectionById(accountId, id, session) {
        // A primary-key lookup never admits a Connection belonging to a different owner.
        const record = await this.#readRecord(CONNECTION_STORE, store => store.get(id), session);
        if (record && record.id !== id) throw new Error("Connection identity is damaged.");
        if (record && record.accountId !== accountId) throw new Error("Connection ownership is damaged.");
        return record;
    }

    async #readConnectionInfo(record, session) {
        await this.#authenticateConnection(record, session);
        const fields = await readFields(record, session, this.#check, connectionPurpose, ["label", "description"], "Connection");
        return this.#connectionInfo(record, fields);
    }

    #connectionInfo(record, [label, description]) {
        // Keep invalid stored timestamps out of Connection metadata returned to callers.
        const {id, accountId, name, authType, realm, createdAt, modifiedAt, lastUsedAt, lastTestedAt, lastTestSucceeded, revision} = record;
        if (!Number.isFinite(Date.parse(createdAt)) || !Number.isFinite(Date.parse(modifiedAt))) {
            throw new Error("Connection timestamp metadata is damaged.");
        }
        return {id, accountId, name, label, description, authType, realm, createdAt, modifiedAt, lastUsedAt, lastTestedAt, lastTestSucceeded, revision};
    }

    async #testConnection(options, request) {
        // Admit a saved name or a draft under its explicit independent owner.
        const {name} = options;
        const session = await this.#session(request);
        const {accountId} = session;
        const check = () => this.#check(session);
        const admit = operation => operation(session);
        const {record, provider, realm, target, configuration} = await admit(async admitted => {
            const expected = Object.hasOwn(options, "expectedId") ? options : undefined;
            const record = name === undefined ? undefined : await this.#requiredConnection(accountId, name, admitted, expected);
            const provider = getProvider(record?.authType ?? options.authType);
            const realm = record?.realm ?? normalizeRealm(options.realm);
            this.#checkConnectionTransport(realm, provider);
            const target = requestTarget(options.url ?? realm);
            if (!matchesRealm(target, realm)) throw new TypeError("Test URL must be within the Connection's realm.");
            this.#trackConnectionOperation("account:" + accountId, request);
            if (record) this.#trackConnectionOperation(record.id, request);
            const configuration = record ? await this.#decryptConnectionConfiguration(record, admitted) : options.authInfo;
            return {record, provider, realm, target, configuration};
        });
        const data = await this.#prepareConnectionConfiguration(provider, configuration, check, !!record, realm);
        // A diagnostic does not change saved credentials or send an expired token.
        provider.assertAccess?.(data);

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
                                current = await this.#readOwnedConnections(accountId, admitted, record.name);
                                assertExpectedRecord(current, {expectedId:record.id, expectedRevision:record.revision});
                                this.#assertConnectionSnapshot(current, record);
                                this.#validateConnectionRecord(current);
                            } else await this.#readOwnedConnections(accountId, admitted, "");
                            check();
                            if (outbound?.method !== "GET" || outbound.body !== null) throw new TypeError("Invalid Connection test request.");
                            const {pending} = await this.#dispatch(outbound, realm, session.signal, check, () => {
                                provider.assertAccess?.(data);
                                started ??= now();
                            });
                            dispatched = true;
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
        await this.#generation.useProfile(check, session.signal);
        return {status:response.status, statusText:"", duration};
    }

    async #recordConnectionUsage(record, usedAt, session, test) {
        // Keep usage and diagnostics tied to the exact authenticated configuration, without replacing metadata.
        if (!test && !shouldUpdateLastUsedAt(record.lastUsedAt, usedAt)) return;
        const bounded = {...session, signal:AbortSignal.any([session.signal, AbortSignal.timeout(1000)])};
        let tested = false;
        try {
            await this.#writeRecord(CONNECTION_STORE, bounded, store => store.get(record.id), (store, latest) => {
                this.#assertConnectionSnapshot(latest, record);
                this.#validateConnectionRecord(latest);
                const usage = usedAt !== undefined && shouldUpdateLastUsedAt(latest.lastUsedAt, usedAt);
                tested = Boolean(test && (latest.lastTestedAt === null || test.completedAt >= Date.parse(latest.lastTestedAt)));
                if (!tested && !usage) return;
                return store.put({...latest, ...(usage && {lastUsedAt:new Date(usedAt).toISOString()}),
                    ...(tested && {lastTestedAt:new Date(test.completedAt).toISOString(), lastTestSucceeded:test.succeeded})});
            }, usedAt);
            if (tested) this.#changed("tested", session);
        } catch { /* Optional metadata never revives a deleted or superseded resource. */ }
    }

    #assertConnectionSnapshot(current, record) {
        // Preserve the original authenticated name, owner and exact credential generation.
        assertNamedSnapshot(current, record, connectionNamePurpose, "Connection");
        if (!sameBytes(current.authInfo?.iv, record.authInfo.iv) || !sameBytes(current.authInfo?.ciphertext, record.authInfo.ciphertext)) {
            throw new Error("Connection configuration changed during admission.");
        }
    }

    async #decryptConnectionConfiguration(record, session) {
        // Open only the selected credentials under admission and keep them operation-local.
        try {
            const text = await decryptText(session.key, record.authInfo, connectionPurpose(record, "authInfo"));
            this.#check(session);
            return JSON.parse(text);
        } catch (error) {
            this.#check(session);
            throw new Error("Connection configuration cannot be validated or is damaged.", {cause:error});
        }
    }

    async #prepareConnectionConfiguration(provider, configuration, check, saved, realm) {
        // Provider validation may import signing keys. Run it outside lifecycle admission.
        try { return await validateData(provider, configuration, check, realm, await this.#validator); }
        catch (error) {
            check();
            if (error instanceof MlDsaUnsupportedError) throw error;
            if (saved) throw new Error("Connection configuration cannot be validated or is damaged.");
            throw new TypeError("Check the provider configuration.");
        }
    }
}
