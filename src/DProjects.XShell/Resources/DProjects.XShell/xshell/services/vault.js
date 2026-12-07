// Document-side Service and entity proxies for the application Vault.

import {normalizeUrlPrefix} from "../utils/urls.js";
import {indexedDBName} from "../utils/storage-names.js";
import {activeProfileId} from "./profile-startup.js";
import {vaultAuthentication} from "./vault/authentication.js";
import {checkConnectionArguments} from "./vault/connections/options.js";
import {prepareFetch, readResponse} from "./vault/connections/transport.js";
import {
    VERSION, STARTUP_TIMEOUT, REQUEST_TIMEOUT, DEFAULT_SESSION_MINUTES, INCOMPATIBLE, UNAVAILABLE, DISCONNECTED,
    AUTH_REQUIRED, STALE_ACCESS, STATUS_EVENT, CHANGE_EVENT, SETTINGS_EVENT,
    record, sequence, requiresSession, checkCredentials, checkResourceOptions, checkOrphanOptions, binaryView, validSnapshot, validConnectionTestResult,
    wireError, readError, timeout, REMOVE_INDEPENDENT_IDENTITY
} from "./vault/protocol.js";

const workerUrl = new URL("./vault/worker.js", import.meta.url);
const identityRemovers = new WeakMap();
const identityAccessors = new WeakMap();
const identityBindings = new WeakMap();

export async function accessIdentityResource(vault, database, method, args, access) {
    // Keep generation-bearing access internal to the two Services and check their admitted storage scope.
    const invoke = identityAccessors.get(vault);
    if (!invoke) throw new Error("Identity resource access requires the Vault Service.");
    return invoke(database, method, args, access);
}

export async function removeIndependentIdentity(vault, id, revision, signal) {
    // The public Service surface exposes removal through the Identities Service.
    const remove = identityRemovers.get(vault);
    if (!remove) throw new Error("Identity removal requires the Vault Service.");
    await remove(id, revision, signal);
}

function effectiveOptions(options = {}) {
    // Accept canonical Page references and paths produced by manifest URL normalization.
    if (Object.keys(options).some(name => !["pageUnlock", "pageManager"].includes(name))) {
        throw new TypeError("xshell.services.vault.options contains an unknown option.");
    }
    for (const name of ["pageUnlock", "pageManager"]) {
        const page = options[name] ?? null;
        if (page !== null && (typeof page !== "string" || !page.trim() ||
            !(/^(?:page:[^:\s]+:\/\S+|\/\S+|https?:\/\/\S+)$/u).test(page))) {
            throw new TypeError(`xshell.services.vault.options.${name} must be a non-empty Page resource reference or null.`);
        }
    }
    return Object.freeze({pageUnlock:options.pageUnlock ?? null, pageManager:options.pageManager ?? null});
}

const entityMethods = Object.freeze({
    secrets:["set", "has", "get", "getInfo", "list", "rename", "remove"],
    keys:["create", "has", "getInfo", "list", "update", "rename", "remove", "sign", "verify"],
    certificates:["import", "has", "getInfo", "list", "update", "rename", "remove"],
    passkeys:["add", "list", "update", "remove"],
    connections:["create", "has", "getInfo", "list", "update", "remove", "listProviders", "fetch", "test"],
    orphans:["list", "remove"]
});

function snapshotArguments(method, args) {
    // Validate Connection fields before clone discards descriptors, and copy caller-owned binary ranges.
    checkConnectionArguments(method, args);
    const indexes = method === "keys.verify" ? [1, 2] : method === "keys.sign" || method === "certificates.import" ? [1] : [];
    const transfers = [];
    for (const index of indexes) {
        const view = binaryView(args[index]);
        if (view) {
            args[index] = view.slice().buffer;
            transfers.push(args[index]);
        }
    }
    try { return {args:structuredClone(args, {transfer:transfers}), indexes}; }
    catch {
        // A failed clone may leave temporary binary copies attached.
        for (const buffer of transfers) binaryView(buffer)?.fill(0);
        throw new TypeError("Vault request arguments must be serializable.");
    }
}

async function waitForAccess(promise, signal) {
    // Cancel only this caller's wait, not the shared authentication dialog.
    const aborted = Promise.withResolvers();
    const cancel = () => aborted.reject(signal.reason);
    signal.addEventListener("abort", cancel, {once:true});
    if (signal.aborted) cancel();
    try { return await Promise.race([promise, aborted.promise]); }
    finally { signal.removeEventListener("abort", cancel); }
}

// class
export default class Vault {
    // options schema
    static optionsSchema = {
        type: "object",
        properties: {
            pageUnlock: {anyOf:[{type:"string", pattern:"^(?:page:[^:\\s]+:/\\S+|/\\S+|https?://\\S+)$"}, {type:"null"}]},
            pageManager: {anyOf:[{type:"string", pattern:"^(?:page:[^:\\s]+:/\\S+|/\\S+|https?://\\S+)$"}, {type:"null"}]}
        },
        additionalProperties: false
    };

    // fields
    #dialog;
    #bus;
    #logger;
    #options;
    #basePath;
    #profileId;
    #databaseName;
    #entities;
    #connection = null;
    #state = null;
    #lastSessionMinutes = DEFAULT_SESSION_MINUTES;
    #unlock = null;
    #openDialog = null;
    #suspended = false;

    // ctor
    constructor({bus, dialog, config, logger, services} = {}, options) {
        // Keep document integrations and the stable Service surface outside the worker.
        this.#bus = bus;
        this.#dialog = dialog;
        this.#logger = logger;
        this.#options = effectiveOptions(options);
        this.#basePath = normalizeUrlPrefix(config?.app?.basePath ?? "").slice(0, -1);
        this.#profileId = activeProfileId(services);
        this.#databaseName = indexedDBName("vault", this.#basePath, this.#profileId);
        identityRemovers.set(this, (id, revision, signal) => this.#invoke(REMOVE_INDEPENDENT_IDENTITY, [id, revision], signal));
        identityAccessors.set(this, (database, method, args, access) => {
            if (database !== indexedDBName("identities", this.#basePath, this.#profileId)) {
                throw Object.assign(new Error("Vault and Identities do not share the same storage context."), {code:"identity-context-invalid"});
            }
            if (method === "connections.fetch") return this.#fetchConnection(args[0], args[1], access);
            if (method === "connections.test") return this.#testConnection(args[0], {}, access);
            return this.#invoke(method, args, access.signal, access);
        });
        this.#entities = Object.fromEntries(Object.entries(entityMethods).map(([entity, methods]) => [entity,
            Object.freeze(Object.fromEntries(methods.map(method => {
                const operation = entity + "." + method;
                if (operation === "connections.fetch") return [method, (...args) => this.#fetchConnection(...args)];
                if (operation === "connections.test") return [method, (...args) => this.#testConnection(...args)];
                return [method, (...args) => this.#invoke(operation, args)];
            })))]));
        globalThis.addEventListener?.("pagehide", () => {
            this.#suspended = true;
            if (this.#connection) this.#disconnect(this.#connection, new Error(DISCONNECTED));
        });
        globalThis.addEventListener?.("pageshow", event => {
            if (!event.persisted) return;
            this.#suspended = false;
            void this.#connect().catch(() => {});
        });
        void this.#connect().catch(() => {});
    }

    // props
    get status() { return this.#state?.status ?? "locked"; }
    get options() { return this.#options; }
    get sessionMinutes() { return this.#state?.sessionMinutes ?? this.#lastSessionMinutes; }
    get sessionExpiresAt() { return this.#state?.sessionExpiresAt ?? null; }
    get secrets() { return this.#entities.secrets; }
    get keys() { return this.#entities.keys; }
    get certificates() { return this.#entities.certificates; }
    get passkeys() { return this.#entities.passkeys; }
    get connections() { return this.#entities.connections; }
    get orphans() { return this.#entities.orphans; }

    // methods
    async ready() { return this.#invoke("ready", []); }
    async initialize(options) { return this.#invoke("initialize", [options]); }
    async unlock(options) { return this.#invoke("unlock", [options]); }
    async changePassword(options) { return this.#invoke("changePassword", [options]); }
    async unlockWithPasskey(options) { return this.#invoke("unlockWithPasskey", [options]); }
    async lock() { return this.#invoke("lock", []); }
    async setSessionMinutes(minutes) { return this.#invoke("setSessionMinutes", [minutes]); }

    // methods private
    async #connect() {
        // A new connection always starts with a handshake; prior requests are never replayed.
        if (this.#suspended) throw new Error(DISCONNECTED);
        if (this.#connection) return this.#connection.startup.promise;
        try {
            if (typeof globalThis.SharedWorker !== "function") throw new Error("Vault requires browser support for module SharedWorker.");
            if (!["http:", "https:"].includes(workerUrl.protocol) || workerUrl.origin !== globalThis.location?.origin) throw new Error(UNAVAILABLE);
            const worker = new SharedWorker(workerUrl, {type:"module", name:this.#databaseName, extendedLifetime:true});
            const connection = {worker, port:worker.port, startup:Promise.withResolvers(), sequence:0, highestInteraction:0,
                instance:null, requests:new Map(), interactions:new Map()};
            this.#connection = connection;
            const onError = connection.onError = () => this.#disconnect(connection, new Error(connection.instance ? DISCONNECTED : UNAVAILABLE));
            connection.timer = timeout(onError, STARTUP_TIMEOUT);
            worker.addEventListener("error", onError);
            connection.port.onmessage = event => this.#receive(connection, event.data);
            connection.port.onmessageerror = onError;
            connection.port.addEventListener("close", onError);
            connection.port.start();
            try {
                connection.port.postMessage({type:"hello", version:VERSION, url:workerUrl.href, basePath:this.#basePath, profileId:this.#profileId});
            } catch { onError(); }
            return connection.startup.promise;
        } catch (error) {
            if (this.#connection) {
                const connection = this.#connection;
                this.#disconnect(connection, new Error(UNAVAILABLE));
                return connection.startup.promise;
            }
            this.#diagnostic("error", "Vault: SharedWorker startup failed");
            throw new Error(typeof globalThis.SharedWorker !== "function" ? error.message : UNAVAILABLE);
        }
    }

    #disconnect(connection, error) {
        // Invalidate only this tab's snapshot and reject all unsettled work.
        if (connection !== this.#connection) return;
        this.#connection = null;
        const wasUnlocked = this.status === "unlocked";
        this.#lastSessionMinutes = this.sessionMinutes;
        this.#state = null;
        this.#cancelUnlock(error);
        clearTimeout(connection.timer);
        connection.startup.reject(error);
        for (const {reject, timer, dispose} of connection.requests.values()) {
            clearTimeout(timer);
            dispose?.();
            reject(error);
        }
        connection.requests.clear();
        for (const {controller} of connection.interactions.values()) controller.abort();
        connection.interactions.clear();
        try { connection.port.postMessage({type:"disconnect"}); } catch { /* The connection may already be gone. */ }
        connection.worker.removeEventListener("error", connection.onError);
        connection.port.removeEventListener("close", connection.onError);
        connection.port.onmessage = connection.port.onmessageerror = null;
        connection.port.close();
        if (wasUnlocked) this.#emit(STATUS_EVENT, {status:"locked", sessionExpiresAt:null});
        if (!this.#suspended) this.#diagnostic("error", connection.instance ? "Vault: worker connection lost" : "Vault: SharedWorker startup failed");
    }

    async #invoke(method, args, signal, access) {
        // Capture the session and port before cloning inputs or yielding to any worker messages.
        const observed = this.#connection;
        const revision = this.#state?.revision;
        if (["initialize", "unlock", "unlockWithPasskey", "changePassword", "passkeys.add"].includes(method)) checkCredentials(method, args[0]);
        if (method === "orphans.list" || method === "orphans.remove") checkOrphanOptions(method, args);
        const scope = checkResourceOptions(method, args);
        const interactive = access?.interactive ?? (method === "secrets.get" && scope.interactive);
        const input = snapshotArguments(method, args);
        input.signal = signal;
        return (await this.#admit(observed, revision, method, input, interactive, access, requiresSession(method, scope))).value;
    }

    async #admit(observed, revision, method, input, interactive, access, protectedOperation = true) {
        // Keep a single operation snapshot and only resume on a worker-issued pre-execution challenge.
        const signal = input.signal ?? input.network?.signal;
        try {
            signal?.throwIfAborted();
            const startup = observed?.startup.promise ?? this.#connect();
            const connection = await (signal ? waitForAccess(startup, signal) : startup);
            if (access) {
                // Only the handshake establishes the worker generation associated with the opaque handle binding.
                const instance = identityBindings.get(access.binding);
                if (!instance) identityBindings.set(access.binding, connection.instance);
                else if (instance !== connection.instance) {
                    throw Object.assign(new Error("The Identity handle's Vault generation is no longer active."), {code:"identity-context-invalid"});
                }
            }
            const expected = protectedOperation ? revision ?? connection.initialRevision : undefined;
            const scoped = access?.interactive;
            const canChallenge = interactive && !(this.status === "unlocked" && this.#state?.revision === expected);
            const response = await this.#request(connection, method, input, expected, scoped, undefined, canChallenge);
            signal?.throwIfAborted();
            if (!response.challenge) return response;
            if (!interactive) throw new Error("Vault is locked.");
            if (this.#options.pageUnlock === null) throw new Error("Vault is locked. No Vault authentication Page is configured.");
            const {barrier} = response.state;
            if (this.#connection !== connection || this.#state?.barrier !== barrier) throw new Error(STALE_ACCESS);
            const flight = this.status === "unlocked" ? Promise.resolve(this.#state.revision) : this.#authenticate(connection, barrier);
            const unlocked = await (signal ? waitForAccess(flight, signal) : flight);
            signal?.throwIfAborted();
            if (this.#connection !== connection || this.#state?.barrier !== barrier) throw new Error(STALE_ACCESS);
            const resumed = await this.#request(connection, method, input, unlocked, scoped, response.challenge);
            signal?.throwIfAborted();
            return resumed;
        } finally {
            // A request eligible for a challenge copies binary input; only a non-resumable request may transfer it.
            for (const index of input.indexes ?? []) binaryView(input.args[index])?.fill(0);
        }
    }

    #request(connection, method, {args, indexes = [], network, signal = network?.signal}, revision, scoped, resume, retain = false) {
        // Correlate results with this connection and do not replay on a timeout or transport failure.
        if (this.#connection !== connection) return Promise.reject(new Error(DISCONNECTED));
        const id = ++connection.sequence;
        return new Promise((resolve, reject) => {
            signal?.throwIfAborted();
            const cancel = error => {
                if (!connection.requests.delete(id)) return;
                dispose();
                reject(error);
                try { connection.port.postMessage({type:network ? "fetch-cancel" : "request-cancel", instance:connection.instance, id}); }
                catch { this.#disconnect(connection, new Error(DISCONNECTED)); }
            };
            const abort = () => cancel(signal.reason);
            const timer = timeout(() => network ? cancel(new Error("Connection request admission timed out."))
                : this.#disconnect(connection, new Error(DISCONNECTED)), REQUEST_TIMEOUT);
            const dispose = () => { clearTimeout(timer); signal?.removeEventListener("abort", abort); };
            connection.requests.set(id, {resolve, reject, timer, method, network, revision, cancel, dispose, canChallenge:retain});
            signal?.addEventListener("abort", abort, {once:true});
            try {
                connection.port.postMessage({type:"request", instance:connection.instance, id, method, args,
                    ...(revision !== undefined && {revision}), ...(scoped !== undefined && {scoped}), ...(resume && {resume})},
                    retain ? [] : indexes.map(index => args[index]).filter(value => value instanceof ArrayBuffer));
            } catch (error) {
                if (error?.name === "DataCloneError") {
                    connection.requests.delete(id);
                    dispose();
                    reject(new TypeError("Vault request arguments must be serializable."));
                } else this.#disconnect(connection, new Error(DISCONNECTED));
            }
        });
    }

    #receive(connection, message) {
        // Reject stale instance messages and settle only known request identifiers.
        if (connection !== this.#connection) return;
        if (!connection.instance) {
            if (message?.type === "hello-error") return this.#disconnect(connection, readError(message.error) ?? new Error(INCOMPATIBLE));
            if (!record(message, ["type", "version", "instance", "state"]) || message.type !== "welcome" || message.version !== VERSION ||
                typeof message.instance !== "string" || !message.instance || !validSnapshot(message.state)) {
                return this.#disconnect(connection, new Error(INCOMPATIBLE));
            }
            clearTimeout(connection.timer);
            connection.instance = message.instance;
            connection.initialRevision = message.state.revision;
            this.#apply(message.state, STATUS_EVENT);
            connection.startup.resolve(connection);
            return;
        }
        if (message?.instance !== connection.instance) return;
        switch (message.type) {
            case "closed": this.#disconnect(connection, readError(message.error) ?? new Error(DISCONNECTED)); break;
            case "result":
            case "failure": this.#complete(connection, message); break;
            case "fetch-body-required": this.#sendFetchBody(connection, message); break;
            case "fetch-done": {
                const pending = connection.requests.get(message.id);
                if (pending?.received && record(message, ["type", "instance", "id"])) {
                    connection.requests.delete(message.id);
                    pending.dispose();
                }
                break;
            }
            case "event":
                if (!validSnapshot(message.state) || (this.#state && message.state.revision < this.#state.revision)) return;
                const settings = message.event === SETTINGS_EVENT;
                if (settings && (!record(message.detail, ["sessionMinutes"]) || message.detail.sessionMinutes !== message.state.sessionMinutes)) return;
                this.#apply(message.state, message.event);
                if (message.event === CHANGE_EVENT && record(message.detail, ["kind", "action"]) &&
                    ["secret", "key", "certificate", "passkey", "connection"].includes(message.detail.kind) &&
                    ["saved", "removed"].includes(message.detail.action)) this.#emit(CHANGE_EVENT, message.detail);
                break;
            case "interaction": void this.#interact(connection, message); break;
            case "interaction-cancel":
                const interaction = connection.interactions.get(message.id);
                if (interaction?.request === message.request) interaction.controller.abort();
                break;
            default: this.#disconnect(connection, new Error(DISCONNECTED));
        }
    }

    #complete(connection, message) {
        const pending = connection.requests.get(message.id);
        if (!pending) {
            if (message.value?.body instanceof ReadableStream) void message.value.body.cancel().catch(() => {});
            return;
        }
        if (pending.received) return;
        clearTimeout(pending.timer);
        for (const {request, controller} of connection.interactions.values()) if (request === message.id) controller.abort();

        // Even lifecycle acknowledgements update properties before resolving the Service call.
        const success = message.type === "result";
        if (!record(message, ["type", "instance", "id", "state", success ? "value" : "error"]) || !validSnapshot(message.state)) {
            const error = new Error(DISCONNECTED);
            pending.reject(error);
            return this.#disconnect(connection, error);
        }
        if (this.#state && message.state.revision < this.#state.revision) {
            if (pending.network) return pending.cancel(new Error(STALE_ACCESS));
            connection.requests.delete(message.id);
            pending.dispose();
            return pending.reject(new Error(STALE_ACCESS));
        }
        this.#apply(message.state);
        if (connection.requests.get(message.id) !== pending) {
            if (pending.network && message.value?.body instanceof ReadableStream) void message.value.body.cancel().catch(() => {});
            return;
        }
        if (success && pending.method === "connections.fetch") {
            try {
                if (!pending.handedOff || message.state.revision !== pending.revision) throw new Error(STALE_ACCESS);
                const value = readResponse(message.value);
                pending.received = true;
                pending.resolve({value, state:message.state});
            } catch (error) {
                if (message.value?.body instanceof ReadableStream) void message.value.body.cancel().catch(() => {});
                pending.cancel(error);
            }
            return;
        }
        connection.requests.delete(message.id);
        pending.dispose();
        if (success) {
            // This mutation acknowledges only a committed change and the resulting newer locked state.
            if (pending.method === "changePassword" && (message.value !== undefined || message.state.status !== "locked" ||
                message.state.sessionExpiresAt !== null || message.state.revision <= pending.revision)) {
                return pending.reject(new Error("Invalid Vault password change acknowledgement."));
            }
            if (pending.method === "connections.test") {
                if (pending.revision !== message.state.revision) return pending.reject(new Error(STALE_ACCESS));
                if (!validConnectionTestResult(message.value)) return pending.reject(new Error("Invalid Connection test result."));
            }
            pending.resolve({value:pending.method === "ready" ? message.state.status : message.value, state:message.state});
        } else {
            const error = readError(message.error) ?? new Error(DISCONNECTED);
            if (message.error?.code === AUTH_REQUIRED && pending.canChallenge && !pending.handedOff &&
                message.state.status !== "unlocked" && message.state.revision === pending.revision) {
                pending.resolve({challenge:message.id, state:message.state});
            } else pending.reject(error);
        }
    }

    #sendFetchBody(connection, message) {
        // Transfer or clone the body exactly once, only for the admitted port and revision.
        const {id, ticket, revision} = message;
        const pending = connection.requests.get(id);
        if (pending?.method !== "connections.fetch" || pending.handedOff || !record(message, ["type", "instance", "id", "ticket", "revision"]) ||
            typeof ticket !== "string" || revision !== pending.revision) return;
        if (this.#state?.revision !== revision) return pending.cancel(new Error(STALE_ACCESS));
        pending.handedOff = true;
        clearTimeout(pending.timer);
        try {
            const {body, transfer} = pending.network.handoff();
            connection.port.postMessage({type:"fetch-body", instance:connection.instance, id, ticket, revision, body}, transfer);
        } catch {
            pending.cancel(new TypeError("Connection request body could not be transferred."));
        } finally {
            pending.network.handoff = null;
        }
    }

    #apply(next, event) {
        // Allow ordered settings events within a revision to update only the duration.
        const previous = this.#state;
        if (previous && (next.revision < previous.revision || next.barrier < previous.barrier)) return;
        if (previous && next.revision === previous.revision) {
            if (event !== SETTINGS_EVENT || previous.sessionMinutes === next.sessionMinutes ||
                previous.barrier !== next.barrier || previous.status !== next.status || previous.sessionExpiresAt !== next.sessionExpiresAt) return;
            this.#state = {...previous, sessionMinutes:next.sessionMinutes};
            this.#emit(SETTINGS_EVENT, {sessionMinutes:next.sessionMinutes});
            return;
        }

        // Apply lifecycle snapshots before notifying consumers of the session or its settings.
        this.#state = next;
        if (previous && previous.barrier !== next.barrier) this.#cancelUnlock(new Error(STALE_ACCESS));
        if (this.#unlock && next.status === "unlocked") this.#unlock.revision ??= next.revision;
        if (event === STATUS_EVENT || previous?.status !== next.status || previous?.sessionExpiresAt !== next.sessionExpiresAt) {
            this.#emit(STATUS_EVENT, {status:next.status, sessionExpiresAt:next.sessionExpiresAt});
        }
        if (event === SETTINGS_EVENT && previous?.sessionMinutes !== next.sessionMinutes) {
            this.#emit(SETTINGS_EVENT, {sessionMinutes:next.sessionMinutes});
        }
    }

    async #fetchConnection(input, init, access) {
        // Submit metadata first; only a locked pre-admission result can lead to another admission request.
        const observed = this.#connection;
        const revision = this.#state?.revision;
        const network = prepareFetch(input, init);
        const {metadata, identityId} = network;
        if (access) network.signal = AbortSignal.any([network.signal, access.signal]);
        const interactive = access?.interactive ?? metadata.interactive;
        return (await this.#admit(observed, revision, "connections.fetch", {args:[metadata, identityId], network},
            interactive, access)).value;
    }

    async #testConnection(options, init = {}, access) {
        // Snapshot the options and session at call entry. The signal stays local to the initiating document.
        const observed = this.#connection;
        const revision = this.#state?.revision;
        if (!record(init, [], ["signal"]) || Reflect.ownKeys(init).some(key => {
            const field = Object.getOwnPropertyDescriptor(init, key);
            return key !== "signal" || !field.enumerable || !Object.hasOwn(field, "value");
        }) ||
            (init.signal !== undefined && !(init.signal instanceof AbortSignal))) {
            throw new TypeError("Connection test cancellation requires an AbortSignal.");
        }
        const signal = access?.signal ?? init.signal ?? new AbortController().signal;
        const input = {...snapshotArguments("connections.test", [options]), network:{signal}};
        signal.throwIfAborted();
        return (await this.#admit(observed, revision, "connections.test", input, access?.interactive ?? false, access)).value;
    }

    #authenticate(connection, barrier) {
        // Share the dialog step only; each waiting operation has its own guarded worker request.
        if (this.#unlock) return this.#unlock.promise;
        const cancelled = Promise.withResolvers();
        const flight = {reject:cancelled.reject};
        const open = async () => {
            if (this.#connection !== connection || this.#state?.barrier !== barrier) throw new Error(STALE_ACCESS);
            if (this.status === "unlocked") return this.#state.revision;
            if (typeof this.#dialog?.open !== "function") throw new Error("Vault authentication requires the Dialog service.");
            // An invalidated waiter does not create a second dialog while the first is still visible.
            if (!this.#openDialog) {
                this.#openDialog = Promise.resolve().then(() => {
                    if (this.#connection !== connection || this.#state?.barrier !== barrier) throw new Error(STALE_ACCESS);
                    if (this.status === "unlocked") return;
                    return this.#dialog.open({href:this.#options.pageUnlock, context:{}});
                }).finally(() => { this.#openDialog = null; });
            }
            const result = await this.#openDialog;
            if (this.#connection !== connection || this.#state?.barrier !== barrier) throw new Error(STALE_ACCESS);
            if (result === null || this.status !== "unlocked") throw new DOMException("Vault access cancelled.", "AbortError");
            return flight.revision ?? this.#state.revision;
        };
        flight.promise = Promise.race([Promise.resolve().then(open), cancelled.promise]).finally(() => {
            if (this.#unlock === flight) this.#unlock = null;
        });
        this.#unlock = flight;
        return flight.promise;
    }

    #cancelUnlock(error) {
        this.#unlock?.reject(error);
        this.#unlock = null;
    }

    async #interact(connection, message) {
        // Use the browser credential API only for a live request from this worker instance.
        const {id, request, operation, options} = message;
        const pending = connection.requests.get(request);
        if (!record(message, ["type", "instance", "id", "request", "operation", "options"]) || !sequence(id) || id <= connection.highestInteraction || !pending || !["create", "get"].includes(operation) ||
            !record(options, ["publicKey"]) || !["passkeys.add", "unlockWithPasskey"].includes(pending.method) ||
            (operation === "create" && pending.method !== "passkeys.add")) return;
        connection.highestInteraction = id;
        const controller = new AbortController();
        connection.interactions.set(id, {request, controller});
        let value, error;
        try {
            vaultAuthentication.requireSupport(operation === "create");
            value = await vaultAuthentication[operation]({...options, signal:controller.signal});
        } catch (failure) { error = wireError(failure); }
        try {
            if (connection !== this.#connection || controller.signal.aborted || !connection.requests.has(request)) return;
            const transfers = [value?.rawId?.buffer, value?.prfOutput?.buffer].filter(Boolean);
            connection.port.postMessage({type:"interaction-result", instance:connection.instance, id, request,
                ...(error ? {error} : {value})}, transfers);
        } catch { this.#disconnect(connection, new Error(DISCONNECTED)); }
        finally {
            connection.interactions.delete(id);
            if (value?.prfOutput?.byteLength) value.prfOutput.fill(0);
        }
    }

    #emit(type, detail) {
        try { this.#bus?.emit(type, detail); }
        catch { this.#diagnostic("warn", type === CHANGE_EVENT ? "Vault: change notification failed" :
            type === SETTINGS_EVENT ? "Vault: settings notification failed" : "Vault: status notification failed"); }
    }

    #diagnostic(level, message) {
        try { this.#logger?.[level](message); } catch { /* Diagnostics cannot fail Vault operations. */ }
    }
}
