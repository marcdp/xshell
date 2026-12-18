import AccountsGeneration, {makeScope} from "./generation.js";
import AccountsStorage from "./storage.js";
import {checkAccountId} from "./registry.js";
import {accountsError, accountsPeerLock, accountsWorkerName, changeChannel, TIMEOUT, VERSION, wireError, writerLockName} from "./protocol.js";
import AccountsVaultCore from "./vault/core.js";
import vaultStorage from "./vault/storage.js";
import {vaultCommand} from "./vault/commands.js";
import {completeInteraction, workerAuthentication} from "./vault/interactions.js";
import {RESOURCES_EVENT} from "./vault/protocol.js";
import NamedResources from "./resources/named.js";
import {workerProviders} from "./providers/registry.js";
import AccountWorkflows from "./providers/workflows.js";
import Connections from "./connections/connections.js";
import {awaitUpload, connectionOperation} from "./connections/operation.js";
import {transferResponse} from "./connections/transport.js";

const RECONNECT_GRACE = 5000;

const operations = {
    create:[2, 2],
    manage:[3, 3],
    remove:[1, 2],
    resource:[3, 3]
};

// class
class AccountsWorker {
    // fields
    #admission;
    #peers = new Set();

    // methods
    connect(port) {
        // Bound the entire handshake, including time spent waiting for storage admission.
        const peer = {port, lifetime:new AbortController(), last:0, interactions:new Map(), requests:new Map(), uploads:new Map()};
        peer.timer = setTimeout(() => this.#close(peer,
            accountsError("accounts-worker-timeout", "The Accounts port did not complete admission in time.")), TIMEOUT);
        port.onmessage = ({data}) => void this.#receive(peer, data);
        port.onmessageerror = () => this.#disconnect(peer, false);
        port.addEventListener("close", () => this.#disconnect(peer), {once:true, signal:peer.lifetime.signal});
        port.start();
    }

    // methods private
    async #receive(peer, message) {
        // Keep the handshake and mutations explicit. This protocol is internal to the Accounts client.
        if (peer.lifetime.signal.aborted) return;
        let cancellation, network, streaming = false;
        try {
            if (message?.type === "disconnect") return this.#disconnect(peer);
            if (!peer.context) {
                if (peer.starting || message?.type !== "hello" || message.version !== VERSION ||
                    typeof message.frameworkUrl !== "string" || typeof message.profileId !== "string" ||
                    (message.development !== undefined && typeof message.development !== "boolean") ||
                    (message.incarnation !== undefined && typeof message.incarnation !== "string")) {
                    throw accountsError("accounts-protocol-incompatible", "Invalid Accounts worker handshake.");
                }
                peer.starting = true;
                const {frameworkUrl, profileId, incarnation, peerId, providers = [], development = false} = message;
                await this.#watchPeer(peer, accountsPeerLock(globalThis.name, peerId));
                peer.lifetime.signal.throwIfAborted();
                const context = await this.#admit(peer, frameworkUrl, profileId, incarnation, providers, development);
                if (context.scope.frameworkUrl !== frameworkUrl || context.scope.profileId !== profileId ||
                    context.scope.incarnation !== incarnation || context.development !== development ||
                    context.providerConfiguration !== JSON.stringify(providers)) {
                    throw accountsError("accounts-context-invalid", "The Accounts worker belongs to a different Profile or framework generation.");
                }
                // Recheck the Profile before reusing a lease, then commit admission without yielding to retirement.
                await context.generation.run(() => undefined, peer.lifetime.signal);
                peer.lifetime.signal.throwIfAborted();
                const admission = peer.admission;
                // Honor the deadline even if the worker has not run the timer callback yet.
                if (admission.idleUntil && performance.now() >= admission.idleUntil) admission.stop.abort();
                context.generation.signal.throwIfAborted();
                peer.port.postMessage({type:"ready", version:VERSION, vault:context.vault.snapshot});
                clearTimeout(admission.idleTimer);
                admission.idleTimer = undefined;
                admission.idleUntil = undefined;
                clearTimeout(peer.timer);
                admission.waiting.delete(peer);
                peer.context = context;
                this.#peers.add(peer);
                return;
            }

            if (message?.type === "vault-interaction-result") return completeInteraction(peer, message);
            if (message?.type === "cancel") return peer.requests.get(message.id)?.abort();
            if (message?.type === "resource-body") {
                const resolve = peer.uploads.get(message.id);
                if (resolve) {
                    peer.uploads.delete(message.id);
                    resolve(message);
                } else if (message.body?.value instanceof ReadableStream) void message.body.value.cancel().catch(() => {});
                return;
            }

            // Mutation authority never crosses this protocol. A request may only invoke a registered workflow.
            const {id, method, args, session} = message ?? {};
            const spec = typeof method === "string" && Object.hasOwn(operations, method) && operations[method];
            const vaultOperation = vaultCommand(method, args?.length);
            if (message?.type !== "request" || !Number.isSafeInteger(id) || id <= peer.last || !Array.isArray(args) ||
                !(vaultOperation || spec && spec[0] <= args.length && args.length <= spec[1])) throw new TypeError("Invalid Accounts worker request.");
            peer.last = id;
            cancellation = new AbortController();
            peer.requests.set(id, cancellation);
            const {generation, vault, resources, workflows} = peer.context;
            const value = await generation.run(async signal => {
                const request = {epoch:session?.epoch, instance:session?.instance, signal};
                const authentication = signal => workerAuthentication(peer, id, signal, reply => this.#send(peer, reply));
                if (vaultOperation) {
                    const result = await vaultOperation(vault, args, {...request, authentication});
                    if (["vault.ready", "vault.initialize", "vault.unlock", "vault.unlockWithPasskey"].includes(method)) await workflows.recover(signal);
                    return result;
                }
                if (method === "create") return workflows.create(args[0], args[1], signal, signal => authentication(signal).unlock());
                if (method === "manage") return workflows.manage(args[0], args[1], args[2], signal, signal => authentication(signal).unlock());
                if (method === "remove") return workflows.remove(args[0], args[1], signal);
                const [owner, command, input] = args;
                if (command === "connections.fetch" || command === "connections.test") {
                    network = connectionOperation({...request, signal:vault.workflowContext(signal).signal});
                    network.body = () => awaitUpload(peer, id, network, reply => this.#send(peer, reply));
                }
                return resources(checkAccountId(owner), command, input, network ?? request);
            }, AbortSignal.any([peer.lifetime.signal, cancellation.signal]));
            if (method === "resource" && args[1] === "connections.fetch") {
                const finish = () => {
                    network.finish();
                    peer.requests.delete(id);
                    this.#send(peer, {type:"resource-stream-ended", id});
                };
                const check = () => vault.assertSession(network);
                if (network.signal.aborted) void value.body?.cancel().catch(() => {});
                check();
                const response = transferResponse(value, network.signal, check, finish, args[2][0].method === "HEAD");
                streaming = Boolean(response.body);
                this.#send(peer, {type:"result", id, value:response, stream:streaming}, streaming ? [response.body] : []);
                return;
            }
            this.#send(peer, {type:"result", id, value});
        } catch (error) {
            if (peer.context && message?.type === "request" && Number.isSafeInteger(message.id)) {
                const diagnostic = error?.name === "AbortError" ? {name:"AbortError", message:"The operation was canceled."} : wireError(error);
                if (typeof message.method === "string" && message.method.startsWith("vault.") &&
                    diagnostic.code === "accounts-operation-failed" && error instanceof Error) {
                    diagnostic.code = "vault-operation-failed";
                    diagnostic.message = error.message;
                }
                this.#send(peer, {type:"result", id:message.id, error:diagnostic});
            } else {
                this.#close(peer, error, false);
            }
        } finally {
            if (cancellation && !streaming) {
                network?.finish();
                peer.requests.delete(message.id);
            }
        }
    }

    async #watchPeer(peer, name) {
        // Queue behind the document's lock. A frozen document can retain it without sending heartbeats.
        const {signal} = peer.lifetime;
        const {held} = await navigator.locks.query();
        signal.throwIfAborted();
        const disconnected = accountsError("accounts-worker-disconnected", "The Accounts port lost its document lifetime lock.");
        if (!held.some(lock => lock.name === name && lock.mode === "exclusive")) throw disconnected;
        void navigator.locks.request(name, {signal}, () => this.#close(peer, disconnected))
            .catch(error => { if (!signal.aborted) this.#close(peer, error); });
    }

    async #admit(peer, frameworkUrl, profileId, incarnation, providers, development) {
        // A new connection can join an active lease or wait for the retiring lease to release its locks.
        while (this.#admission?.stop.signal.aborted) {
            await this.#admission.done;
            peer.lifetime.signal.throwIfAborted();
        }
        if (!this.#admission) {
            const ready = Promise.withResolvers();
            const admission = {stop:new AbortController(), ready:ready.promise, waiting:new Set()};
            this.#admission = admission;
            admission.stop.signal.addEventListener("abort", () => clearTimeout(admission.idleTimer), {once:true});
            // Retire admission independently of the worker realm so a queued connection can still handshake.
            admission.done = this.#own(frameworkUrl, profileId, incarnation, providers, development, admission.stop, ready.resolve)
                .catch(ready.reject).finally(() => { this.#admission = undefined; });
        }
        peer.admission = this.#admission;
        peer.admission.waiting.add(peer);
        return peer.admission.ready;
    }

    async #own(frameworkUrl, profileId, incarnation, providers, development, stop, ready) {
        // Exclude other Accounts worker script generations for the same database.
        const scope = await makeScope(import.meta.url, frameworkUrl, {id:profileId, incarnation});
        stop.signal.throwIfAborted();
        if (accountsWorkerName(scope.name, import.meta.url) !== globalThis.name) {
            throw accountsError("accounts-context-invalid", "The Accounts worker name does not match the Profile and script generation.");
        }
        const providerRegistry = workerProviders(providers, frameworkUrl, development);
        const writer = writerLockName(scope.name);
        await navigator.locks.request(writer, {ifAvailable:true}, async lock => {
            stop.signal.throwIfAborted();
            if (!lock) throw accountsError("accounts-worker-busy", "Another Accounts worker generation owns this database.");
            const generation = new AccountsGeneration(scope);
            const notifications = new BroadcastChannel(changeChannel(scope.name));
            const storage = new AccountsStorage(scope.name, generation);
            const protectedStorage = vaultStorage(storage);
            const notify = (event, detail) => {
                for (const peer of this.#peers) {
                    if (peer.context?.generation === generation) this.#send(peer, {type:"vault-state", vault:vault.snapshot, event, detail});
                }
            };
            const vault = new AccountsVaultCore(protectedStorage, notify);
            const resourceEvent = (kind, action, accountId, workflow) => {
                const detail = {kind, action, accountId};
                if (workflow?.pending) workflow.changes.push(detail);
                else notify(RESOURCES_EVENT, detail);
            };
            const named = new NamedResources(protectedStorage, vault, resourceEvent);
            const connections = new Connections(protectedStorage, vault, frameworkUrl, scope.name, generation, resourceEvent);
            const resources = (owner, command, args, request, workflow) => {
                if (typeof command !== "string" || !Array.isArray(args)) throw new TypeError("Invalid resource request.");
                return (command.startsWith("connections.") ? connections : named).run(owner, command, args, request, workflow);
            };
            const workflows = new AccountWorkflows(storage, vault, providerRegistry, resources, change => {
                if (change.action === "removed") connections.retireAccount(change.id);
                try { notifications.postMessage(change); } catch { /* Notification failure cannot undo a write. */ }
            }, generation, detail => notify(RESOURCES_EVENT, detail), protectedStorage.track);
            // Writer maintenance and worker failures bypass the reconnect window.
            const unwatch = scope.maintenance.watchStorageMaintenance(writer, () => stop.abort());
            stop.signal.addEventListener("abort", generation.retireWorker, {once:true});
            globalThis.addEventListener("error", generation.retireWorker, {signal:stop.signal});
            generation.signal.addEventListener("abort", () => {
                stop.abort(generation.signal.reason);
                // Generation shutdown drains storage while revocation cancels externally waiting operations.
                vault.revoke();
                for (const peer of this.#peers) {
                    if (peer.context?.generation !== generation) continue;
                    if (generation.signal.reason.code === "accounts-context-invalid") this.#send(peer, {type:"storage-invalidated"});
                    else this.#send(peer, {type:"closed", error:wireError(generation.signal.reason)});
                }
            }, {once:true});
            try {
                await generation.run(() => undefined);
                generation.signal.throwIfAborted();
                ready({scope, generation, vault, resources, workflows, development, providerConfiguration:JSON.stringify(providers)});
                await generation.drained;
            } finally {
                // The generation waits for each native transaction to settle before the writer lock can be released.
                generation.invalidate();
                await generation.drained;
                unwatch();
                notifications.close();
                for (const peer of this.#peers) {
                    if (peer.context?.generation === generation) this.#disconnect(peer);
                }
            }
        });
    }

    #send(peer, message, transfer = []) {
        // A disappearing port must never affect committed storage.
        if (peer.lifetime.signal.aborted) return;
        try { peer.port.postMessage(message, transfer); } catch { this.#disconnect(peer); }
    }

    #close(peer, error, allowReconnect) {
        // Handshake failures and lifetime loss use the same port cleanup.
        if (peer.lifetime.signal.aborted) return;
        try { peer.port.postMessage({type:"closed", error:wireError(error)}); }
        catch { /* The other end may have closed. */ }
        this.#disconnect(peer, allowReconnect);
    }

    #disconnect(peer, allowReconnect = true) {
        // Release the departing port and cancel its operations immediately.
        if (peer.lifetime.signal.aborted) return;
        const admitted = this.#peers.delete(peer);
        const waiting = peer.admission?.waiting.delete(peer);
        clearTimeout(peer.timer);
        peer.lifetime.abort();
        peer.port.onmessage = peer.port.onmessageerror = null;
        peer.port.close();
        const admission = this.#admission;
        if (!admission || peer.admission !== admission || admission.stop.signal.aborted || this.#peers.size) return;

        // Only a valid reconnect can cancel the deadline. Pending hellos can sustain startup only.
        if (admitted && allowReconnect) {
            admission.idleUntil = performance.now() + RECONNECT_GRACE;
            admission.idleTimer = setTimeout(() => admission.stop.abort(), RECONNECT_GRACE);
        } else if (admitted || (waiting && !admission.idleUntil && !admission.waiting.size)) admission.stop.abort();
    }
}

if (typeof SharedWorkerGlobalScope !== "undefined" && globalThis instanceof SharedWorkerGlobalScope) {
    // A SharedWorker global serves one Accounts storage context.
    const host = new AccountsWorker();
    globalThis.onconnect = event => host.connect(event.ports[0]);
}
