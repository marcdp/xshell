// Document-side Service and entity proxies for the application Vault.

import {indexedDBName} from "../utils/urls.js";
import {vaultAuthentication} from "./vault/authentication.js";
import {
    VERSION, STARTUP_TIMEOUT, REQUEST_TIMEOUT, DEFAULT_IDLE_LOCK_MINUTES, DEFAULT_MAX_SESSION_MINUTES, MAX_IDLE_LOCK_MINUTES,
    MAX_SESSION_MINUTES, INCOMPATIBLE, UNAVAILABLE, DISCONNECTED, AUTH_REQUIRED, STALE_ACCESS, STATUS_EVENT, CHANGE_EVENT,
    record, sequence, requiresSession, checkCredentials, interactiveAccess, binaryView, validSnapshot, wireError, readError, timeout
} from "./vault/protocol.js";

const workerUrl = new URL("./vault/worker.js", import.meta.url);

function effectiveOptions(options = {}) {
    // Accept canonical Page references and paths produced by manifest URL normalization.
    if (Object.keys(options).some(name => !["idleLockMinutes", "maxSessionMinutes", "pageUnlock", "pageManager"].includes(name))) {
        throw new TypeError("xshell.services.vault.options contains an unknown option.");
    }
    for (const name of ["pageUnlock", "pageManager"]) {
        const page = options[name] ?? null;
        if (page !== null && (typeof page !== "string" || !page.trim() ||
            !(/^(?:page:[^:\s]+:\/\S+|\/\S+|https?:\/\/\S+)$/u).test(page))) {
            throw new TypeError(`xshell.services.vault.options.${name} must be a non-empty Page resource reference or null.`);
        }
    }
    const maxSessionMinutes = options.maxSessionMinutes === undefined ? DEFAULT_MAX_SESSION_MINUTES : options.maxSessionMinutes;
    const idleLockMinutes = options.idleLockMinutes === undefined ? DEFAULT_IDLE_LOCK_MINUTES : options.idleLockMinutes;
    if (!Number.isSafeInteger(maxSessionMinutes) || maxSessionMinutes < 0 || maxSessionMinutes > MAX_SESSION_MINUTES) {
        throw new TypeError(`xshell.services.vault.options.maxSessionMinutes must be an integer from 0 through ${MAX_SESSION_MINUTES}.`);
    }
    if (!Number.isSafeInteger(idleLockMinutes) || idleLockMinutes < 0 || idleLockMinutes > MAX_IDLE_LOCK_MINUTES) {
        throw new TypeError(`xshell.services.vault.options.idleLockMinutes must be an integer from 0 through ${MAX_IDLE_LOCK_MINUTES}.`);
    }
    return Object.freeze({ idleLockMinutes, maxSessionMinutes,
        pageUnlock: options.pageUnlock ?? null, pageManager: options.pageManager ?? null });
}

const entityMethods = Object.freeze({
    secrets:["set", "has", "get", "getInfo", "list", "rename", "remove"],
    keys:["create", "has", "getInfo", "list", "update", "rename", "remove", "sign", "verify"],
    certificates:["import", "has", "getInfo", "list", "update", "rename", "remove"],
    passkeys:["add", "list", "update", "remove"]
});

function snapshotArguments(method, args) {
    // Capture only the supplied binary ranges; never transfer caller-owned memory.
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
    catch { throw new TypeError("Vault request arguments must be serializable."); }
}

// class
export default class Vault {
    // options schema
    static optionsSchema = {
        type: "object",
        properties: {
            idleLockMinutes: {type:"integer", minimum:0, maximum:MAX_IDLE_LOCK_MINUTES, default:DEFAULT_IDLE_LOCK_MINUTES},
            maxSessionMinutes: {type:"integer", minimum:0, maximum:MAX_SESSION_MINUTES, default:DEFAULT_MAX_SESSION_MINUTES},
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
    #entities;
    #connection = null;
    #state = null;
    #unlock = null;
    #openDialog = null;
    #suspended = false;
    #removeActivityListeners = null;

    // ctor
    constructor({bus, dialog, config, logger} = {}, options) {
        // Keep document integrations and the stable Service surface outside the worker.
        this.#bus = bus;
        this.#dialog = dialog;
        this.#logger = logger;
        this.#options = effectiveOptions(options);
        this.#basePath = config?.app?.basePath ?? "";
        this.#entities = Object.fromEntries(Object.entries(entityMethods).map(([entity, methods]) => [entity,
            Object.freeze(Object.fromEntries(methods.map(method => [method, entity === "secrets" && method === "get"
                ? (...args) => this.#getSecret(args) : (...args) => this.#invoke(entity + "." + method, args)])))]));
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
    get sessionExpiresAt() { return this.#state?.sessionExpiresAt ?? null; }
    get secrets() { return this.#entities.secrets; }
    get keys() { return this.#entities.keys; }
    get certificates() { return this.#entities.certificates; }
    get passkeys() { return this.#entities.passkeys; }

    // methods
    async ready() { return this.#invoke("ready", []); }
    async initialize(options) { return this.#invoke("initialize", [options]); }
    async unlock(options) { return this.#invoke("unlock", [options]); }
    async unlockWithPasskey(options) { return this.#invoke("unlockWithPasskey", [options]); }
    async lock() { return this.#invoke("lock", []); }

    // methods private
    async #connect() {
        // A new connection always starts with a handshake; prior requests are never replayed.
        if (this.#suspended) throw new Error(DISCONNECTED);
        if (this.#connection) return this.#connection.startup.promise;
        try {
            if (typeof globalThis.SharedWorker !== "function") throw new Error("Vault requires browser support for module SharedWorker.");
            if (!["http:", "https:"].includes(workerUrl.protocol) || workerUrl.origin !== globalThis.location?.origin) throw new Error(UNAVAILABLE);
            const worker = new SharedWorker(workerUrl, {type:"module", name:indexedDBName("vault", this.#basePath)});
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
                const {idleLockMinutes, maxSessionMinutes} = this.#options;
                connection.port.postMessage({type:"hello", version:VERSION, url:workerUrl.href, basePath:this.#basePath,
                    idleLockMinutes, maxSessionMinutes});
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
        this.#state = null;
        this.#trackActivity(false);
        this.#cancelUnlock(error);
        clearTimeout(connection.timer);
        connection.startup.reject(error);
        for (const {reject, timer} of connection.requests.values()) {
            clearTimeout(timer);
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

    async #invoke(method, args) {
        return (await this.#submit(method, args)).response.value;
    }

    async #submit(method, args) {
        // Capture the session and port before cloning inputs or yielding to any worker messages.
        const observed = this.#connection;
        const revision = this.#state?.revision;
        if (["initialize", "unlock", "unlockWithPasskey", "passkeys.add"].includes(method)) checkCredentials(method, args[0]);
        const interactive = method === "secrets.get" && interactiveAccess(args[1]);
        const input = snapshotArguments(method, args);
        const connection = await (observed ? observed.startup.promise : this.#connect());
        const expected = requiresSession(method) ? revision ?? connection.initialRevision : undefined;
        const response = await this.#request(connection, method, input, expected);
        return {connection, input, interactive, response};
    }

    #request(connection, method, {args, indexes = []}, revision, resume = false) {
        // Correlate results with this connection and do not replay on a timeout or transport failure.
        if (this.#connection !== connection) return Promise.reject(new Error(DISCONNECTED));
        const id = ++connection.sequence;
        return new Promise((resolve, reject) => {
            const timer = timeout(() => this.#disconnect(connection, new Error(DISCONNECTED)), REQUEST_TIMEOUT);
            connection.requests.set(id, {resolve, reject, timer, method});
            try {
                connection.port.postMessage({type:"request", instance:connection.instance, id, method, args,
                    ...(revision !== undefined && {revision}), ...(resume && {resume})}, indexes.map(index => args[index]).filter(value => value instanceof ArrayBuffer));
            } catch (error) {
                if (error?.name === "DataCloneError") {
                    connection.requests.delete(id);
                    clearTimeout(timer);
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
            this.#apply(message.state, true);
            connection.startup.resolve(connection);
            return;
        }
        if (message?.instance !== connection.instance) return;
        switch (message.type) {
            case "closed": this.#disconnect(connection, readError(message.error) ?? new Error(DISCONNECTED)); break;
            case "result":
            case "failure": this.#complete(connection, message); break;
            case "event":
                if (!validSnapshot(message.state) || (this.#state && message.state.revision < this.#state.revision)) return;
                this.#apply(message.state, message.event === STATUS_EVENT);
                if (message.event === CHANGE_EVENT && record(message.detail, ["kind", "action"]) &&
                    ["secret", "key", "certificate", "passkey"].includes(message.detail.kind) &&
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
        if (!pending) return;
        connection.requests.delete(message.id);
        clearTimeout(pending.timer);
        for (const {request, controller} of connection.interactions.values()) if (request === message.id) controller.abort();

        // Even lifecycle acknowledgements update properties before resolving the Service call.
        const success = message.type === "result";
        if (!record(message, ["type", "instance", "id", "state", success ? "value" : "error"]) || !validSnapshot(message.state)) {
            const error = new Error(DISCONNECTED);
            pending.reject(error);
            return this.#disconnect(connection, error);
        }
        if (this.#state && message.state.revision < this.#state.revision) return pending.reject(new Error(STALE_ACCESS));
        this.#apply(message.state);
        if (success) {
            pending.resolve({value:pending.method === "ready" ? message.state.status : message.value, state:message.state});
        } else {
            const error = readError(message.error) ?? new Error(DISCONNECTED);
            if (message.error?.code === AUTH_REQUIRED && pending.method === "secrets.get") {
                pending.resolve({required:true, state:message.state});
            } else pending.reject(error);
        }
    }

    #apply(next, statusEvent = false) {
        // Synchronize the snapshot and activity listeners before invoking any Bus listener.
        const previous = this.#state;
        if (previous && (next.revision <= previous.revision || next.barrier < previous.barrier)) return;
        this.#state = next;
        this.#trackActivity(next.status === "unlocked");
        if (previous && previous.barrier !== next.barrier) this.#cancelUnlock(new Error(STALE_ACCESS));
        if (this.#unlock && next.status === "unlocked") this.#unlock.revision ??= next.revision;
        if (statusEvent || previous?.status !== next.status || previous?.sessionExpiresAt !== next.sessionExpiresAt) {
            this.#emit(STATUS_EVENT, {status:next.status, sessionExpiresAt:next.sessionExpiresAt});
        }
    }

    async #getSecret(args) {
        // Ask the worker to distinguish a pre-admission authentication requirement from an interrupted read.
        const {connection, input, interactive, response:first} = await this.#submit("secrets.get", args);
        if (!first.required) return first.value;
        if (!interactive || this.#options.pageUnlock === null) throw new Error("Vault is locked.");
        const {barrier} = first.state;
        if (this.#connection !== connection || this.#state?.barrier !== barrier) throw new Error(STALE_ACCESS);

        // A remote unlock may have arrived before the dialog was needed.
        const revision = this.status === "unlocked" ? this.#state.revision : await this.#authenticate(connection, barrier);
        if (this.#connection !== connection || this.#state?.barrier !== barrier) throw new Error(STALE_ACCESS);
        return (await this.#request(connection, "secrets.get", input, revision, true)).value;
    }

    #authenticate(connection, barrier) {
        // Share the dialog step only; each waiting retrieval has its own guarded worker request.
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
            await this.#openDialog;
            if (this.#connection !== connection || this.#state?.barrier !== barrier) throw new Error(STALE_ACCESS);
            if (this.status !== "unlocked") throw new DOMException("Vault access cancelled.", "AbortError");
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

    #trackActivity(unlocked) {
        // Trust only native input from this document and tag it with the observed session revision.
        if (!unlocked) {
            this.#removeActivityListeners?.();
            this.#removeActivityListeners = null;
            return;
        }
        const document = globalThis.document;
        if (!this.#options.idleLockMinutes || !document || this.#removeActivityListeners) return;
        const types = typeof globalThis.PointerEvent === "function" ? ["keydown", "pointerdown"] : ["keydown", "mousedown", "touchstart"];
        const onActivity = event => {
            const connection = this.#connection;
            if (!event.isTrusted || !connection?.instance || this.status !== "unlocked") return;
            try { connection.port.postMessage({type:"activity", instance:connection.instance, revision:this.#state.revision}); }
            catch { this.#disconnect(connection, new Error(DISCONNECTED)); }
        };
        for (const type of types) document.addEventListener(type, onActivity, {capture:true, passive:true});
        this.#removeActivityListeners = () => {
            for (const type of types) document.removeEventListener(type, onActivity, true);
        };
    }

    #emit(type, detail) {
        try { this.#bus?.emit(type, detail); }
        catch { this.#diagnostic("warn", type === CHANGE_EVENT ? "Vault: change notification failed" : "Vault: status notification failed"); }
    }

    #diagnostic(level, message) {
        try { this.#logger?.[level](message); } catch { /* Diagnostics cannot fail Vault operations. */ }
    }
}
