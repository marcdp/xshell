// Exclusive SharedWorker host for the application Vault.

import {watchStorageMaintenance} from "../../utils/storage-maintenance.js";
import {normalizeUrlPrefix} from "../../utils/urls.js";
import {indexedDBName} from "../../utils/storage-names.js";
import {isSlug} from "../../utils/slugs.js";
import {DEFAULT_PROFILE, validProfileId} from "../profiles/id.js";
import IdentitiesRegistry, {identityChangeChannelName} from "../identities/registry.js";
import ProfilesRegistry from "../profiles/registry.js";
import VaultCore, {checkNamedArguments} from "./core.js";
import VaultStorage from "./storage.js";
import {resetLockName} from "./reset.js";
import {checkConnectionArguments} from "./connections/options.js";
import {checkFetchMetadata, readBody, transferResponse} from "./connections/transport.js";
import {
    VERSION, STARTUP_TIMEOUT, REQUEST_TIMEOUT, INTERACTION_TIMEOUT, DISCONNECTED, AUTH_REQUIRED, STALE_SESSION, STALE_ACCESS, storageError,
    STATUS_EVENT, FETCH_BODY_TIMEOUT, CONNECTION_TEST_TIMEOUT, record, sequence, requiresSession, checkResourceOptions, binaryView, wireError, readError, timeout,
    REMOVE_INDEPENDENT_IDENTITY, DISCARD_PENDING_IDENTITY, checkIdentityRemoval, checkOrphanOptions, checkPasskeyArguments,
    checkFetchSelection, requireResourceManagement, resourceOptionSpecs
} from "./protocol.js";

// Dispatch only known methods. Entity-specific validation is performed by VaultCore before use.
const resourceOperations = Object.freeze({
    "secrets.set": (c, a, r) => c.secrets.set(a[0], a[1], creationOptions(a[2]), r),
    "secrets.has": (c, a, r) => c.secrets.has(a[0], r),
    "secrets.get": (c, a, r) => c.secrets.get(a[0], r),
    "secrets.getInfo": (c, a, r) => c.secrets.getInfo(a[0], r),
    "secrets.list": (c, a, r) => c.secrets.list(r),
    "secrets.remove": (c, a, r) => c.secrets.remove(a[0], r),
    "keys.create": (c, a, r) => c.keys.create(a[0], creationOptions(a[1]), r),
    "keys.has": (c, a, r) => c.keys.has(a[0], r),
    "keys.getInfo": (c, a, r) => c.keys.getInfo(a[0], r),
    "keys.list": (c, a, r) => c.keys.list(r),
    "keys.update": (c, a, r) => c.keys.update(a[0], a[1], r),
    "keys.remove": (c, a, r) => c.keys.remove(a[0], r),
    "keys.sign": (c, a, r) => c.keys.sign(a[0], a[1], r),
    "keys.verify": (c, a, r) => c.keys.verify(a[0], a[1], a[2], r),
    "certificates.import": (c, a, r) => c.certificates.import(a[0], a[1], creationOptions(a[2]), r),
    "certificates.has": (c, a, r) => c.certificates.has(a[0], r),
    "certificates.getInfo": (c, a, r) => c.certificates.getInfo(a[0], r),
    "certificates.list": (c, a, r) => c.certificates.list(r),
    "certificates.update": (c, a, r) => c.certificates.update(a[0], a[1], r),
    "certificates.remove": (c, a, r) => c.certificates.remove(a[0], r),
    "connections.create": (c, a, r) => c.connections.create(a[0], creationOptions(a[1]), r),
    "connections.has": (c, a, r) => c.connections.has(a[0], r),
    "connections.getInfo": (c, a, r) => c.connections.getInfo(a[0], r),
    "connections.list": (c, a, r) => c.connections.list(r),
    "connections.update": (c, a, r) => c.connections.update(a[0], a[1], r),
    "connections.remove": (c, a, r) => c.connections.remove(a[0], r)
});

const operations = Object.freeze({
    ready: [0, 0, c => c.ready()],
    initialize: [0, 1, (c, a, r) => c.initialize(a[0], r.signal)],
    unlock: [0, 1, (c, a, r) => c.unlock(a[0], r.signal)],
    unlockWithPasskey: [0, 1, (c, a, r) => c.unlockWithPasskey(a[0], r.authentication, r.signal)],
    changePassword: [1, 1, (c, a, r) => c.changePassword(a[0], r)],
    lock: [0, 0, c => c.lock()],
    setSessionMinutes: [1, 1, (c, a, r) => c.setSessionMinutes(a[0], r)],
    [REMOVE_INDEPENDENT_IDENTITY]: [1, 2, (c, a, r) => c.removeIndependentIdentity(a[0], checkIdentityRemoval(a), r)],
    [DISCARD_PENDING_IDENTITY]: [1, 2, (c, a, r) => c.removeIndependentIdentity(a[0], {...checkIdentityRemoval(a), cascade:true}, r, true)],
    "passkeys.add": [1, 1, (c, a, r) => c.passkeys.add(a[0], r)],
    "passkeys.list": [0, 0, c => c.passkeys.list()],
    "passkeys.update": [2, 3, (c, a, r) => c.passkeys.update(a[0], a[1], a[2], r)],
    "passkeys.remove": [1, 2, (c, a, r) => c.passkeys.remove(a[0], a[1], r)],
    "connections.listProviders": [0, 0, c => c.connections.listProviders()],
    "connections.fetch": [2, 2, (c, a, r) => c.connections.fetch(a[0], a[1], r)],
    "connections.test": [1, 1, (c, a, r) => c.connections.test(a[0], r)],
    "orphans.list": [0, 1, (c, a, r) => c.listOrphans(a[0], r)],
    "orphans.remove": [1, 1, (c, a, r) => c.removeOrphan(a[0], r)]
});

function creationOptions(options) {
    // Core receives ownership only through the admitted request context.
    const {identityId, createOnly, expectedId, expectedRevision, ...metadata} = options ?? {};
    return metadata;
}

function notifyIdentityRemoved(name, id) {
    // Post after commit independently of the requesting port's lifetime.
    let channel;
    try {
        channel = new BroadcastChannel(identityChangeChannelName(name));
        channel.postMessage({id, action:"removed"});
    } catch { /* Notification failure cannot undo the deletion. */ }
    finally { channel?.close(); }
}

function ownDatabase(name, start, stop) {
    // Hold admission for the entire worker generation, not merely its IndexedDB transactions.
    if (!globalThis.navigator?.locks) throw storageError("vault-coordination-unavailable");
    const ready = Promise.withResolvers(), stopped = Promise.withResolvers();
    navigator.locks.request(name, {ifAvailable:true}, async lock => {
        if (!lock) {
            const {held} = await navigator.locks.query();
            return ready.reject(storageError(held.some(lock => lock.name === resetLockName(name) && lock.mode === "exclusive")
                ? "vault-reset-busy" : "vault-worker-incompatible"));
        }
        let stopping = false;
        const unwatch = watchStorageMaintenance(name, () => {
            if (stopping) return;
            stopping = true;
            // Do not release admission unless all work drained and the old core was disposed.
            void stop().then(stopped.resolve).catch(() => {});
        });
        try {
            try { ready.resolve(await start()); }
            catch (error) {
                ready.reject(error);
                if (!stopping) return;
            }
            await stopped.promise;
            globalThis.close();
        } finally { unwatch(); }
    }).catch(ready.reject);
    return ready.promise;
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
    #ownerRegistry;
    #startup;
    #revision = 0;
    #barrier = 0;
    #interactionId = 0;
    #active = new Set();
    #stopping = false;
    #ownerGeneration = new AbortController();

    // ctor
    constructor(url, name, claimDatabase = ownDatabase) {
        this.#url = url;
        this.#name = name;
        this.#claimDatabase = claimDatabase;
    }

    // methods
    connect(port) {
        // Require a handshake before admitting requests or broadcasting application data.
        if (this.#stopping) return port.close();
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
    async #stop() {
        // Close admission, cancel interactions and wait for startup and admitted work before closing storage.
        this.#stopping = true;
        this.#ownerGeneration.abort();
        for (const client of this.#clients) this.#close(client, true);
        this.#core?.lock();
        await Promise.allSettled(this.#active);
        this.#core?.dispose();
        this.#core = undefined;
    }

    #track(work) {
        this.#active.add(work);
        void work.then(() => this.#active.delete(work), () => this.#active.delete(work));
    }

    #receive(client, message) {
        if (this.#stopping) return;
        // Receipt order is per port; do not make lock or interaction results wait behind asynchronous operations.
        if (message?.type === "disconnect" && record(message, ["type"])) return this.#close(client);
        if (!client.connected) {
            if (client.opening || message?.type !== "hello") {
                clearInteraction(message);
                return this.#close(client, true);
            }
            this.#track(this.#hello(client, message));
            return;
        }
        if (message?.instance !== this.#instance) {
            clearInteraction(message);
            if (message?.type === "fetch-body") this.#discardBody(message);
            return;
        }
        switch (message.type) {
            case "request": this.#track(this.#request(client, message)); break;
            case "interaction-result": this.#interactionResult(client, message); break;
            case "fetch-body": this.#fetchBody(client, message); break;
            case "request-cancel":
            case "fetch-cancel":
                if (record(message, ["type", "instance", "id"])) {
                    const pending = client.requests.get(message.id);
                    if (pending && (message.type === "fetch-cancel" ? pending.network : pending.cancellable)) pending.controller.abort();
                    client.challenges?.delete(message.id);
                }
                break;
            default: this.#close(client, true);
        }
    }

    async #hello(client, message) {
        // Validate the worker identity before starting the database and discovering Vault metadata.
        client.opening = true;
        try {
            if (!record(message, ["type", "version", "url", "basePath", "profileId"], ["profileIncarnation"]) || message.version !== VERSION ||
                message.url !== this.#url || typeof message.basePath !== "string" || !validProfileId(message.profileId) ||
                (message.basePath !== "" && (!/^\/(?!\/)[^?#\\\s]*$/u.test(message.basePath) ||
                    normalizeUrlPrefix(message.basePath).slice(0, -1) !== message.basePath.replace(/\/+$/, "")))) {
                throw storageError("vault-worker-incompatible");
            }
            const {basePath, profileId, profileIncarnation} = message;
            const database = indexedDBName("vault", basePath, profileId);
            if (database !== this.#name) throw storageError("vault-worker-incompatible");
            if (!this.#startup) {
                this.#startup = this.#claimDatabase(database, async () => {
                    // Reject stale first handshakes under the generation lock, before opening any Profile-owned storage.
                    if (profileId !== DEFAULT_PROFILE) {
                        const profile = await new ProfilesRegistry(basePath).get(profileId, {existingOnly:true});
                        if (!profile || profile.status || profile.incarnation !== profileIncarnation) throw storageError("vault-context-invalid");
                    } else if (profileIncarnation !== undefined) {
                        throw storageError("vault-context-invalid");
                    }
                    // Derive the localhost exception from the worker's own framework generation, never from a port message.
                    const allowHttpLocalhost = /\/_assets\/xshell\/[^/]+\.dev\/services\/vault\/worker\.js$/u.test(new URL(this.#url).pathname);
                    const identityDatabase = indexedDBName("identities", basePath, profileId);
                    const ownerRegistry = this.#ownerRegistry = new IdentitiesRegistry(identityDatabase, this.#ownerGeneration.signal, () => {
                        // An unexpected version change invalidates every owner admission from this generation.
                        this.#ownerGeneration.abort();
                        this.#core?.lock();
                    });
                    this.#core = new VaultCore({
                        storage:new VaultStorage(database), notify:(event, detail) => this.#publish(event, detail),
                        invalidate:(reason, changed) => this.#invalidate(reason, changed), allowHttpLocalhost, identityDatabase, ownerRegistry,
                        notifyIdentityRemoved:id => notifyIdentityRemoved(identityDatabase, id)
                    });
                    // Release partial startup resources before releasing the generation lock.
                    try { await this.#core.ready(); }
                    catch (error) {
                        this.#core.dispose();
                        throw error;
                    }
                    return profileIncarnation;
                }, () => this.#stop());
            }
            // Share only the current startup attempt. A later handshake can reopen storage after a failed attempt.
            const startup = this.#startup;
            let incarnation;
            try {
                incarnation = await startup;
            } catch (error) {
                if (this.#startup === startup) {
                    this.#startup = null;
                    this.#core = undefined;
                }
                throw error;
            }
            // A live replacement worker must also reject late ports before advertising its session.
            if (incarnation !== profileIncarnation) throw storageError("vault-context-invalid");
            await this.#core.ready();
            if (!this.#clients.has(client)) return;
            clearTimeout(client.timer);
            client.connected = true;
            this.#send(client, {type:"welcome", version:VERSION, state:this.#snapshot()});
            if (this.#core.sessionEpoch() !== null) this.#track(this.#recoverProvisioning());
        } catch (error) {
            this.#send(client, {type:"hello-error", error:wireError(error)});
            this.#close(client);
        }
    }

    async #request(client, message) {
        // Never execute a replay and never traverse request-supplied property paths.
        const {id, method, args, revision, resume, scoped, management} = message;
        if (!sequence(id) || id === 0 || id <= client.highest) return;
        client.highest = id;
        const fetch = method === "connections.fetch";
        const testing = method === "connections.test";
        const network = fetch || testing;
        const removal = method === REMOVE_INDEPENDENT_IDENTITY || method === DISCARD_PENDING_IDENTITY;
        const controller = new AbortController();
        const fail = (error, code) => this.#send(client, {type:"failure", id, state:this.#snapshot(),
            error:{...wireError(error), ...(code && {code})}});
        const timer = testing ? timeout(() => controller.abort(new Error("Connection test timed out.")), CONNECTION_TEST_TIMEOUT)
            : timeout(() => network ? controller.abort() : this.#close(client, true), REQUEST_TIMEOUT);
        const pending = {controller, timer, network, cancellable:removal || typeof scoped === "boolean"};
        client.requests.set(id, pending);
        const cleanup = new Set();
        const finish = () => {
            if (!client.requests.delete(id)) return;
            clearTimeout(timer);
            controller.signal.removeEventListener("abort", cancel);
            for (const dispose of cleanup) dispose();
            cleanup.clear();
            if (pending.sent) this.#send(client, {type:"fetch-done", id});
        };
        const cancel = () => {
            if (!pending.sent && this.#clients.has(client)) fail(controller.signal.reason);
            finish();
        };
        if (network) controller.signal.addEventListener("abort", cancel, {once:true});
        let code;
        let response;
        try {
            if (!record(message, ["type", "instance", "id", "method", "args"], ["revision", "resume", "scoped", "management"]) || typeof method !== "string" ||
                !(Object.hasOwn(resourceOperations, method) || Object.hasOwn(operations, method))) throw new TypeError("Unsupported Vault request.");
            // Scoped operations require their owner envelope at the shared option position.
            const count = Object.hasOwn(resourceOptionSpecs, method) ? resourceOptionSpecs[method][0] + 1 : undefined;
            const [minimum, maximum, dispatch] = count === undefined ? operations[method] : [count, count, resourceOperations[method]];
            if (!Array.isArray(args) || args.length < minimum || args.length > maximum ||
                (Object.hasOwn(message, "resume") && (!sequence(resume) || resume === 0 || resume >= id)) ||
                (Object.hasOwn(message, "scoped") && typeof scoped !== "boolean")) {
                throw new TypeError("Invalid Vault request arguments.");
            }
            const scope = checkResourceOptions(method, args) ?? checkConnectionArguments(method, args);
            const protectedOperation = requiresSession(method);
            if (protectedOperation ? !sequence(revision) : Object.hasOwn(message, "revision")) {
                throw new TypeError("Invalid Vault request session revision.");
            }

            // Validate the request envelope before offering any authentication interaction.
            checkPasskeyArguments(method, args);
            const selection = fetch ? checkFetchSelection(args[1], scoped !== undefined) : undefined;
            if (fetch) checkFetchMetadata(args[0]);
            if (method === "orphans.list" || method === "orphans.remove") checkOrphanOptions(method, args);
            const owner = fetch ? selection.identityId : (scope?.identityId ?? (method === "connections.test" ? args[0].identityId : undefined));
            if (scoped !== undefined && (!protectedOperation || !owner)) throw new TypeError("Unsupported scoped Vault operation.");
            if (Object.hasOwn(message, "management") && (scoped === undefined || !owner ||
                !record(management, ["id", "provider", "pending"]) || management.id !== owner || !isSlug(management.provider) ||
                typeof management.pending !== "boolean" || (management.pending && !scope))) {
                throw new TypeError("Invalid Identity management scope.");
            }
            requireResourceManagement(method, management);
            const interactive = scoped ?? (fetch && args[0].interactive);

            // Expiration can advance the revision. A resume is single-use, scoped to this port, owner and barrier.
            const epoch = protectedOperation ? this.#core.sessionEpoch() : null;
            const grant = resume && client.challenges?.get(resume);
            if (resume) client.challenges?.delete(resume);
            if (resume && (!interactive || !grant || grant.method !== method || grant.owner !== owner ||
                grant.scoped !== scoped || grant.management?.provider !== management?.provider || grant.management?.pending !== management?.pending ||
                grant.barrier !== this.#barrier || grant.revision + 1 !== revision || grant.deadline < Date.now() ||
                (fetch && grant.reference !== args[1].reference))) {
                throw new Error(STALE_ACCESS);
            }
            if (protectedOperation && (revision !== this.#revision || (resume && epoch === null))) {
                code = STALE_SESSION;
                throw new Error(STALE_ACCESS);
            }

            // No dispatch, storage admission, confidential execution or upload handoff has occurred here.
            if (protectedOperation && !removal && epoch === null) {
                if (scoped !== undefined) checkNamedArguments(method, args, creationOptions(args[method === "keys.create" ? 1 : 2]));
                if (interactive && !resume) {
                    const challenges = client.challenges ??= new Map();
                    const now = Date.now();
                    // Bound inactive challenges without invalidating earlier requests already waiting on the dialog.
                    for (const [challenge, grant] of challenges) if (grant.deadline < now) challenges.delete(challenge);
                    if (challenges.size >= 256) throw new Error("Too many pending Vault authentication requests.");
                    challenges.set(id, {method, owner, scoped, management, revision, barrier:this.#barrier, deadline:now + REQUEST_TIMEOUT,
                        ...(fetch && {reference:args[1].reference})});
                    code = AUTH_REQUIRED;
                }
                throw new Error("Vault is locked.");
            }
            const authentication = method === "passkeys.add" || method === "unlockWithPasskey" ? {
                requireSupport() { /* Browser capability is checked by the initiating document. */ },
                create: options => this.#interact(client, id, controller, "create", options),
                get: options => this.#interact(client, id, controller, "get", options)
            } : undefined;
            const orphanOperation = method === "orphans.list" || method === "orphans.remove";
            if (owner || removal || fetch || orphanOperation) await this.#ownerRegistry.prepare(!orphanOperation);
            const request = {epoch, authentication, management, signal:controller.signal, ...(network && {
                abort:() => controller.abort(), onFinish:dispose => cleanup.add(dispose)
            }), ...(fetch && {body:() => this.#requestBody(client, id, pending, revision)})};
            const run = async admitted => {
                const value = await dispatch(this.#core, fetch ? [args[0], selection] : args, admitted);
                admitted.signal.throwIfAborted();
                // Password change can return only after commit and its own global lock.
                if (protectedOperation && !removal && method !== "changePassword") this.#core.assertSession(admitted);
                if (fetch) {
                    // Keep the request owner and cancellation signal until the transferred stream finishes.
                    response = transferResponse(value, controller.signal, () => this.#core.assertSession(request), finish, args[0].method === "HEAD");
                    try {
                        client.port.postMessage({type:"result", instance:this.#instance, id, value:response, state:this.#snapshot()},
                            response.body ? [response.body] : []);
                    } catch {
                        throw new TypeError("Connection response stream transfer is not supported.");
                    }
                    pending.sent = true;
                } else {
                    this.#send(client, {type:"result", id, value, state:this.#snapshot()}, value instanceof ArrayBuffer ? [value] : []);
                }
            };
            if (scope) await this.#core.withResourceScope(scope, request, run);
            else await run(request);
            if (["initialize", "unlock", "unlockWithPasskey"].includes(method) && this.#core.sessionEpoch() !== null) {
                // Recovery is best effort and independent of the authentication result.
                this.#track(this.#recoverProvisioning());
            }
        } catch (error) {
            if (!controller.signal.aborted) fail(error, code);
            if (response?.body && !pending.sent) void response.body.cancel().catch(() => {});
        } finally {
            // Interactive probes may carry a cloned, non-transferred binary snapshot even before execution.
            if (method === "keys.sign" || method === "keys.verify" || method === "certificates.import") {
                binaryView(args?.[1])?.fill(0);
                if (method === "keys.verify") binaryView(args?.[2])?.fill(0);
            }
            if (!pending.sent || !response?.body) finish();
        }
    }

    async #recoverProvisioning() {
        try {
            await this.#ownerRegistry.prepare(false);
            await this.#core.recoverProvisioning(this.#ownerGeneration.signal);
        } catch { /* Leave unverified pending records hidden for a later unlocked session. */ }
    }

    #requestBody(client, id, pending, revision) {
        // Issue a one-use capability that cannot be replayed against another port or session.
        const signal = pending.controller.signal;
        signal.throwIfAborted();
        if (this.#revision !== revision) throw new Error(STALE_ACCESS);
        clearTimeout(pending.timer);
        const ticket = crypto.randomUUID();
        return new Promise((resolve, reject) => {
            const finish = (error, value) => {
                if (!pending.handoff) return;
                pending.handoff = null;
                clearTimeout(timer);
                signal.removeEventListener("abort", cancel);
                if (error) reject(error);
                else resolve(value);
            };
            const cancel = () => finish(signal.reason);
            const timer = timeout(() => finish(new Error("Connection request body handoff timed out.")), FETCH_BODY_TIMEOUT);
            pending.handoff = {ticket, revision, finish};
            signal.addEventListener("abort", cancel, {once:true});
            this.#send(client, {type:"fetch-body-required", id, ticket, revision});
        });
    }

    #fetchBody(client, message) {
        // Discard unsolicited, stale, duplicate and wrong-port messages, including any transferred stream.
        const {id, ticket, revision, body} = message;
        const pending = client.requests.get(id);
        const handoff = pending?.handoff;
        if (!handoff || ticket !== handoff.ticket || revision !== handoff.revision || revision !== this.#revision ||
            pending.controller.signal.aborted || !record(message, ["type", "instance", "id", "ticket", "revision", "body"])) {
            this.#discardBody(message);
            return;
        }
        try { handoff.finish(null, readBody(body)); }
        catch (error) { this.#discardBody(message); handoff.finish(error); }
    }

    #discardBody(message) {
        const stream = message?.body?.value;
        if (stream instanceof ReadableStream && !stream.locked) void stream.cancel().catch(() => {});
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
            if (reason === "lock") client.challenges?.clear();
            for (const {finish} of client.interactions.values()) {
                finish(new Error("Vault was locked during WebAuthn."), undefined, true);
            }
            for (const {network, controller} of client.requests.values()) if (network) controller.abort();
        }
        if (!statusChanged) this.#publish(null);
    }

    #snapshot() {
        return {revision:this.#revision, barrier:this.#barrier, status:this.#core.status,
            sessionExpiresAt:this.#core.sessionExpiresAt, sessionMinutes:this.#core.sessionMinutes};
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
        client.challenges?.clear();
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
