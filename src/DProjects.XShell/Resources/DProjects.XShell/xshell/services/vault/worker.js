// Exclusive SharedWorker host for the application Vault.

import {indexedDBName} from "../../utils/urls.js";
import VaultCore, {checkName} from "./core.js";
import VaultStorage from "./storage.js";
import {
    VERSION, STARTUP_TIMEOUT, REQUEST_TIMEOUT, INTERACTION_TIMEOUT, INCOMPATIBLE, DISCONNECTED, AUTH_REQUIRED, STALE_SESSION, STALE_ACCESS,
    STATUS_EVENT, CHANGE_EVENT, record, sequence, requiresSession, sessionPolicy, interactiveAccess, binaryView, wireError, readError, timeout
} from "./protocol.js";

// Dispatch only known methods. Entity-specific validation is performed by VaultCore before use.
const operations = Object.freeze({
    ready: [0, 0, c => c.ready()],
    initialize: [0, 1, (c, a, r) => c.initialize(a[0], r.signal)],
    unlock: [0, 1, (c, a, r) => c.unlock(a[0], r.signal)],
    unlockWithPasskey: [0, 1, (c, a, r) => c.unlockWithPasskey(a[0], r.authentication, r.signal)],
    lock: [0, 0, c => c.lock()],
    "secrets.set": [2, 3, (c, a, r) => c.secrets.set(a[0], a[1], a[2], r)],
    "secrets.has": [1, 1, (c, a) => c.secrets.has(...a)],
    "secrets.get": [1, 2, (c, a, r) => c.secrets.get(a[0], r)],
    "secrets.getInfo": [1, 1, (c, a, r) => c.secrets.getInfo(a[0], r)],
    "secrets.list": [0, 0, (c, a, r) => c.secrets.list(r)],
    "secrets.rename": [2, 2, (c, a, r) => c.secrets.rename(a[0], a[1], r)],
    "secrets.remove": [1, 1, (c, a, r) => c.secrets.remove(a[0], r)],
    "keys.create": [1, 2, (c, a, r) => c.keys.create(a[0], a[1], r)],
    "keys.has": [1, 1, (c, a) => c.keys.has(...a)],
    "keys.getInfo": [1, 1, (c, a, r) => c.keys.getInfo(a[0], r)],
    "keys.list": [0, 0, (c, a, r) => c.keys.list(r)],
    "keys.update": [2, 2, (c, a, r) => c.keys.update(a[0], a[1], r)],
    "keys.rename": [2, 2, (c, a, r) => c.keys.rename(a[0], a[1], r)],
    "keys.remove": [1, 1, (c, a, r) => c.keys.remove(a[0], r)],
    "keys.sign": [2, 2, (c, a, r) => c.keys.sign(a[0], a[1], r)],
    "keys.verify": [3, 3, (c, a, r) => c.keys.verify(a[0], a[1], a[2], r)],
    "certificates.import": [3, 3, (c, a, r) => c.certificates.import(a[0], a[1], a[2], r)],
    "certificates.has": [1, 1, (c, a) => c.certificates.has(...a)],
    "certificates.getInfo": [1, 1, (c, a, r) => c.certificates.getInfo(a[0], r)],
    "certificates.list": [0, 0, (c, a, r) => c.certificates.list(r)],
    "certificates.update": [2, 2, (c, a, r) => c.certificates.update(a[0], a[1], r)],
    "certificates.rename": [2, 2, (c, a, r) => c.certificates.rename(a[0], a[1], r)],
    "certificates.remove": [1, 1, (c, a, r) => c.certificates.remove(a[0], r)],
    "passkeys.add": [1, 1, (c, a, r) => c.passkeys.add(a[0], r)],
    "passkeys.list": [0, 0, c => c.passkeys.list()],
    "passkeys.update": [2, 2, (c, a, r) => c.passkeys.update(a[0], a[1], r)],
    "passkeys.remove": [1, 1, (c, a, r) => c.passkeys.remove(a[0], r)]
});

function ownDatabase(name, start) {
    // Named SharedWorkers may be distinguished by URL. Hold a non-persistent, storage-partitioned lock before opening IndexedDB.
    if (!globalThis.navigator?.locks) throw new Error("Vault requires Web Locks to coordinate worker generations.");
    return new Promise((resolve, reject) => {
        navigator.locks.request(name, {ifAvailable:true}, async lock => {
            if (!lock) return reject(new Error(INCOMPATIBLE));
            // The browser releases this lock when the worker dies; no watch or keepalive is installed.
            resolve(await start());
            await new Promise(() => {});
        }).catch(reject);
    });
}

function clearInteraction(message) {
    // Zero any received PRF output, including data carried on an invalid or late response.
    binaryView(message?.value?.prfOutput)?.fill(0);
}

function interactionValue(value) {
    const id = binaryView(value?.rawId);
    return record(value, ["rawId"], ["prfEnabled", "prfOutput"]) && id?.length > 0 && id.length <= 1024 &&
        (value.prfEnabled === undefined || typeof value.prfEnabled === "boolean") &&
        (value.prfOutput === undefined || (value.prfOutput instanceof Uint8Array && binaryView(value.prfOutput)?.length === 32));
}

// class
export class VaultWorkerHost {
    // fields
    #url;
    #name;
    #claimDatabase;
    #instance = crypto.randomUUID();
    #clients = new Set();
    #core;
    #startup;
    #config;
    #revision = 0;
    #barrier = 0;
    #interactionId = 0;

    // ctor
    constructor(url, name, claimDatabase = ownDatabase) {
        this.#url = url;
        this.#name = name;
        this.#claimDatabase = claimDatabase;
    }

    // methods
    connect(port) {
        // Require a handshake before admitting requests or broadcasting application data.
        const client = {port, connected:false, opening:false, highest:0, requests:new Map(), interactions:new Map()};
        this.#clients.add(client);
        client.timer = timeout(() => this.#close(client), STARTUP_TIMEOUT);
        port.onmessage = event => this.#receive(client, event.data);
        port.onmessageerror = () => this.#close(client, true);
        client.onClose = () => this.#close(client);
        port.addEventListener("close", client.onClose);
        port.start();
    }

    // methods private
    #receive(client, message) {
        // Receipt order is per port; do not make lock or interaction results wait behind asynchronous operations.
        if (message?.type === "disconnect" && record(message, ["type"])) return this.#close(client);
        if (!client.connected) {
            if (client.opening || message?.type !== "hello") {
                clearInteraction(message);
                return this.#close(client, true);
            }
            void this.#hello(client, message);
            return;
        }
        if (message?.instance !== this.#instance) {
            clearInteraction(message);
            return;
        }
        switch (message.type) {
            case "request": void this.#request(client, message); break;
            case "activity":
                if (record(message, ["type", "instance", "revision"]) && message.revision === this.#revision) {
                    const epoch = this.#core.sessionEpoch();
                    if (epoch !== null) this.#core.recordActivity(epoch);
                }
                break;
            case "interaction-result": this.#interactionResult(client, message); break;
            default: this.#close(client, true);
        }
    }

    async #hello(client, message) {
        // The worker has one startup operation, database identity and immutable session policy.
        client.opening = true;
        try {
            if (!record(message, ["type", "version", "url", "basePath", "idleLockMinutes", "maxSessionMinutes"]) || message.version !== VERSION ||
                message.url !== this.#url || typeof message.basePath !== "string" || !sessionPolicy(message.idleLockMinutes, message.maxSessionMinutes)) {
                throw new Error(INCOMPATIBLE);
            }
            const database = indexedDBName("vault", message.basePath);
            const {idleLockMinutes, maxSessionMinutes} = message;
            if (database !== this.#name || (this.#config && (this.#config.idleLockMinutes !== idleLockMinutes ||
                this.#config.maxSessionMinutes !== maxSessionMinutes))) throw new Error(INCOMPATIBLE);
            if (!this.#startup) {
                this.#config = Object.freeze({idleLockMinutes, maxSessionMinutes});
                this.#startup = this.#claimDatabase(database, async () => {
                    this.#core = new VaultCore({
                        storage:new VaultStorage(database), notify:(event, detail) => this.#publish(event, detail),
                        invalidate:(reason, changed) => this.#invalidate(reason, changed)
                    }, this.#config);
                    await this.#core.ready();
                });
            }
            await this.#startup;
            await this.#core.ready();
            if (!this.#clients.has(client)) return;
            clearTimeout(client.timer);
            client.connected = true;
            this.#send(client, {type:"welcome", version:VERSION, state:this.#snapshot()});
        } catch (error) {
            this.#send(client, {type:"hello-error", error:wireError(error)});
            this.#close(client);
        }
    }

    async #request(client, message) {
        // Never execute a replay and never traverse request-supplied property paths.
        const {id, method, args, revision, resume} = message;
        if (!sequence(id) || id === 0 || id <= client.highest) return;
        client.highest = id;
        const controller = new AbortController();
        const timer = timeout(() => this.#close(client, true), REQUEST_TIMEOUT);
        client.requests.set(id, {controller, timer});
        let code;
        try {
            if (!record(message, ["type", "instance", "id", "method", "args"], ["revision", "resume"]) || typeof method !== "string" ||
                !Object.hasOwn(operations, method)) throw new TypeError("Unsupported Vault request.");
            const [minimum, maximum, dispatch] = operations[method];
            const protectedOperation = requiresSession(method);
            if (!Array.isArray(args) || args.length < minimum || args.length > maximum ||
                (Object.hasOwn(message, "resume") && (method !== "secrets.get" || resume !== true))) {
                throw new TypeError("Invalid Vault request arguments.");
            }
            if (protectedOperation ? !sequence(revision) : Object.hasOwn(message, "revision")) {
                throw new TypeError("Invalid Vault request session revision.");
            }

            // Expiration can advance the revision. Reject old observations before dispatching any protected work.
            const epoch = protectedOperation ? this.#core.sessionEpoch() : null;
            if (protectedOperation && (revision !== this.#revision || (resume && epoch === null))) {
                code = STALE_SESSION;
                throw new Error(STALE_ACCESS);
            }

            // Only initial Secret retrieval in the observed locked state can ask for authentication.
            if (method === "secrets.get") {
                checkName(args[0]);
                const interactive = interactiveAccess(args[1]);
                if (epoch === null && interactive) code = AUTH_REQUIRED;
            }
            if (protectedOperation && epoch === null) throw new Error("Vault is locked.");
            const authentication = method === "passkeys.add" || method === "unlockWithPasskey" ? {
                requireSupport() { /* Browser capability is checked by the initiating document. */ },
                create: options => this.#interact(client, id, controller, "create", options),
                get: options => this.#interact(client, id, controller, "get", options)
            } : undefined;
            const request = {epoch, authentication, signal:controller.signal};
            const value = await dispatch(this.#core, args, request);
            if (controller.signal.aborted) return;
            if (protectedOperation) this.#core.assertSession(request);
            this.#send(client, {type:"result", id, value, state:this.#snapshot()}, value instanceof ArrayBuffer ? [value] : []);
        } catch (error) {
            if (!controller.signal.aborted) this.#send(client, {type:"failure", id, state:this.#snapshot(),
                error:{...wireError(error), ...(code && {code})}});
        } finally {
            clearTimeout(timer);
            client.requests.delete(id);
        }
    }

    #interact(client, request, controller, operation, options) {
        // Capture the initiating port and the concrete attempt for each WebAuthn round trip.
        if (!this.#clients.has(client) || controller.signal.aborted) throw new DOMException("Vault connection closed.", "AbortError");
        const id = ++this.#interactionId;
        return new Promise((resolve, reject) => {
            const finish = (error, value, cancel = false) => {
                if (!client.interactions.delete(id)) return;
                clearTimeout(timer);
                if (cancel) this.#send(client, {type:"interaction-cancel", id, request});
                if (error) reject(error);
                else resolve(value);
            };
            const timer = timeout(() => finish(new Error("Vault WebAuthn interaction timed out."), undefined, true), INTERACTION_TIMEOUT);
            client.interactions.set(id, {request, controller, revision:this.#revision, finish});
            this.#send(client, {type:"interaction", id, request, operation, options});
        });
    }

    #interactionResult(client, message) {
        // Accept at most one result for the correct request on the original connection.
        const {id, request, value, error} = message;
        const interaction = client.interactions.get(id);
        if (!interaction || interaction.request !== request || interaction.controller !== client.requests.get(request)?.controller ||
            interaction.controller.signal.aborted || interaction.revision !== this.#revision ||
            !record(message, ["type", "instance", "id", "request"], ["value", "error"]) ||
            Object.hasOwn(message, "value") === Object.hasOwn(message, "error")) {
            clearInteraction(message);
            return;
        }
        if (error) {
            interaction.finish(readError(error) ?? new Error("Vault WebAuthn interaction failed."));
        } else if (interactionValue(value)) {
            interaction.finish(null, value);
        } else {
            clearInteraction(message);
            interaction.finish(new Error("WebAuthn returned an invalid Vault credential result."));
        }
    }

    #invalidate(reason, statusChanged) {
        // Reject stale authentication responses as soon as the core invalidates the session.
        if (reason === "lock") this.#barrier++;
        for (const client of this.#clients) {
            for (const {finish} of client.interactions.values()) {
                finish(new Error("Vault was locked during WebAuthn."), undefined, true);
            }
        }
        if (!statusChanged) this.#publish(null);
    }

    #snapshot() {
        return {revision:this.#revision, barrier:this.#barrier, status:this.#core.status, sessionExpiresAt:this.#core.sessionExpiresAt};
    }

    #publish(event, detail) {
        // Use an ordered status revision even when a lock only invalidates a pending authentication.
        if (event === STATUS_EVENT || event === null) this.#revision++;
        const state = this.#snapshot();
        for (const client of this.#clients) if (client.connected) this.#send(client, {type:"event", event, detail, state});
    }

    #send(client, data, transfers = []) {
        if (!this.#clients.has(client)) return;
        try { client.port.postMessage({...data, instance:this.#instance}, transfers); }
        catch { this.#close(client, true); }
    }

    #close(client, notify = false) {
        // Cancel only this port's work. Other documents keep their shared session.
        if (!this.#clients.delete(client)) return;
        clearTimeout(client.timer);
        for (const {controller, timer} of client.requests.values()) {
            clearTimeout(timer);
            controller.abort();
        }
        client.requests.clear();
        for (const {finish} of client.interactions.values()) finish(new DOMException("Vault connection closed.", "AbortError"));
        if (notify) {
            try { client.port.postMessage({type:"closed", instance:this.#instance, error:{name:"Error", message:DISCONNECTED}}); }
            catch { /* There is no usable port for diagnostics. */ }
        }
        client.port.removeEventListener("close", client.onClose);
        client.port.onmessage = client.port.onmessageerror = null;
        client.port.close();
    }
}

if (typeof SharedWorkerGlobalScope !== "undefined" && globalThis instanceof SharedWorkerGlobalScope) {
    // Each native SharedWorker global hosts exactly one Vault.
    const host = new VaultWorkerHost(import.meta.url, globalThis.name);
    globalThis.onconnect = event => host.connect(event.ports[0]);
}
