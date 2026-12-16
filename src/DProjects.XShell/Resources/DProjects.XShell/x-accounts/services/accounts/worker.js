import AccountsGeneration, {makeScope} from "./generation.js";
import AccountsStorage from "./storage.js";
import {createAccount, updateAccount, removeAccount} from "./registry.js";
import {accountsError, accountsPeerLock, accountsWorkerName, changeChannel, TIMEOUT, VERSION, wireError, writerLockName} from "./protocol.js";
import AccountsVaultCore from "./vault/core.js";
import vaultStorage from "./vault/storage.js";
import {vaultCommand} from "./vault/commands.js";
import {completeInteraction, workerAuthentication} from "./vault/interactions.js";

const operations = {
    create: [2, 2, createAccount],
    update: [3, 4, updateAccount],
    remove: [1, 2, removeAccount]
};

// class
class AccountsWorker {
    // fields
    #admission;
    #peers = new Set();

    // methods
    connect(port) {
        // Bound the entire handshake, including time spent waiting for storage admission.
        const peer = {port, lifetime:new AbortController(), last:0, interactions:new Map()};
        peer.timer = setTimeout(() => this.#close(peer,
            accountsError("accounts-worker-timeout", "The Accounts port did not complete admission in time.")), TIMEOUT);
        port.onmessage = ({data}) => void this.#receive(peer, data);
        port.onmessageerror = () => this.#disconnect(peer);
        port.addEventListener("close", () => this.#disconnect(peer), {once:true, signal:peer.lifetime.signal});
        port.start();
    }

    // methods private
    async #receive(peer, message) {
        // Keep the handshake and mutations explicit. This protocol is internal to the Accounts client.
        if (peer.lifetime.signal.aborted) return;
        try {
            if (message?.type === "disconnect") return this.#disconnect(peer);
            if (!peer.context) {
                if (peer.starting || message?.type !== "hello" || message.version !== VERSION ||
                    typeof message.frameworkUrl !== "string" || typeof message.profileId !== "string" ||
                    (message.incarnation !== undefined && typeof message.incarnation !== "string")) {
                    throw accountsError("accounts-protocol-incompatible", "Invalid Accounts worker handshake.");
                }
                peer.starting = true;
                const {frameworkUrl, profileId, incarnation, peerId} = message;
                await this.#watchPeer(peer, accountsPeerLock(globalThis.name, peerId));
                peer.lifetime.signal.throwIfAborted();
                const context = await this.#admit(peer, frameworkUrl, profileId, incarnation);
                peer.lifetime.signal.throwIfAborted();
                context.generation.signal.throwIfAborted();
                if (context.scope.frameworkUrl !== frameworkUrl || context.scope.profileId !== profileId ||
                    context.scope.incarnation !== incarnation) {
                    throw accountsError("accounts-context-invalid", "The Accounts worker belongs to a different Profile or framework generation.");
                }
                // Only a fully admitted port keeps the active writer alive.
                clearTimeout(peer.timer);
                peer.admission.waiting.delete(peer);
                peer.context = context;
                this.#peers.add(peer);
                this.#send(peer, {type:"ready", version:VERSION, vault:context.vault.snapshot});
                return;
            }

            if (message?.type === "vault-interaction-result") return completeInteraction(peer, message);

            // This internal protocol checks dispatch and consistency. Provider workflow authority belongs at the future public boundary.
            const {id, method, args, session} = message ?? {};
            const spec = typeof method === "string" && Object.hasOwn(operations, method) && operations[method];
            const vaultOperation = vaultCommand(method, args?.length);
            if (message?.type !== "request" || !Number.isSafeInteger(id) || id <= peer.last || !Array.isArray(args) ||
                !(vaultOperation || spec && spec[0] <= args.length && args.length <= spec[1])) throw new TypeError("Invalid Accounts worker request.");
            peer.last = id;
            const {generation, storage, notifications, vault} = peer.context;
            const value = await generation.run(async signal => {
                if (vaultOperation) return vaultOperation(vault, args, {epoch:session?.epoch, instance:session?.instance, signal,
                    authentication:session => workerAuthentication(peer, id, session, reply => this.#send(peer, reply))});
                const {account, change} = await spec[2](storage, signal, ...args);
                // Commit notification is independent of whether the initiating document can still receive its reply.
                if (change) try { notifications.postMessage(change); } catch { /* Notification failure cannot undo the write. */ }
                return account;
            }, peer.lifetime.signal);
            this.#send(peer, {type:"result", id, value});
        } catch (error) {
            if (peer.context && message?.type === "request" && Number.isSafeInteger(message.id)) {
                const diagnostic = wireError(error);
                if (typeof message.method === "string" && message.method.startsWith("vault.") &&
                    diagnostic.code === "accounts-operation-failed" && error instanceof Error) {
                    diagnostic.code = "vault-operation-failed";
                    diagnostic.message = error.message;
                }
                this.#send(peer, {type:"result", id:message.id, error:diagnostic});
            } else {
                this.#close(peer, error);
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

    async #admit(peer, frameworkUrl, profileId, incarnation) {
        // A new connection can join an active lease or wait for the retiring lease to release its locks.
        while (this.#admission?.stop.signal.aborted) {
            await this.#admission.done;
            peer.lifetime.signal.throwIfAborted();
        }
        if (!this.#admission) {
            const ready = Promise.withResolvers();
            const admission = {stop:new AbortController(), ready:ready.promise, waiting:new Set()};
            this.#admission = admission;
            // Retire admission independently of the worker realm so a queued connection can still handshake.
            admission.done = this.#own(frameworkUrl, profileId, incarnation, admission.stop, ready.resolve)
                .catch(ready.reject).finally(() => { this.#admission = undefined; });
        }
        peer.admission = this.#admission;
        peer.admission.waiting.add(peer);
        return peer.admission.ready;
    }

    async #own(frameworkUrl, profileId, incarnation, stop, ready) {
        // Exclude other Accounts worker script generations for the same database.
        const scope = await makeScope(import.meta.url, frameworkUrl, {id:profileId, incarnation});
        stop.signal.throwIfAborted();
        if (accountsWorkerName(scope.name, import.meta.url) !== globalThis.name) {
            throw accountsError("accounts-context-invalid", "The Accounts worker name does not match the Profile and script generation.");
        }
        const writer = writerLockName(scope.name);
        await navigator.locks.request(writer, {ifAvailable:true}, async lock => {
            stop.signal.throwIfAborted();
            if (!lock) throw accountsError("accounts-worker-busy", "Another Accounts worker generation owns this database.");
            const generation = new AccountsGeneration(scope);
            const notifications = new BroadcastChannel(changeChannel(scope.name));
            const storage = new AccountsStorage(scope.name, generation);
            const vault = new AccountsVaultCore(vaultStorage(storage), (event, detail) => {
                for (const peer of this.#peers) {
                    if (peer.context?.generation === generation) this.#send(peer, {type:"vault-state", vault:vault.snapshot, event, detail});
                }
            });
            // Writer maintenance can drain the worker without interrupting readonly Account metadata.
            const unwatch = scope.maintenance.watchStorageMaintenance(writer, () => stop.abort());
            stop.signal.addEventListener("abort", generation.retireWorker, {once:true});
            generation.signal.addEventListener("abort", () => {
                stop.abort(generation.signal.reason);
                // Generation shutdown already drains all admitted operations.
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
                ready({scope, generation, storage, notifications, vault});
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

    #send(peer, message) {
        // A disappearing port must never affect committed storage.
        if (peer.lifetime.signal.aborted) return;
        try { peer.port.postMessage(message); } catch { this.#disconnect(peer); }
    }

    #close(peer, error) {
        // Handshake failures and lifetime loss use the same port cleanup.
        this.#send(peer, {type:"closed", error:wireError(error)});
        this.#disconnect(peer);
    }

    #disconnect(peer) {
        // A pending hello may sustain startup. It cannot keep the writer alive after the last admitted peer leaves.
        if (peer.lifetime.signal.aborted) return;
        const admitted = this.#peers.delete(peer);
        const waiting = peer.admission?.waiting.delete(peer);
        clearTimeout(peer.timer);
        peer.lifetime.abort();
        peer.port.onmessage = peer.port.onmessageerror = null;
        peer.port.close();
        const admission = this.#admission;
        if (admission && peer.admission === admission && !this.#peers.size &&
            (admitted || (waiting && !admission.waiting.size))) admission.stop.abort();
    }
}

if (typeof SharedWorkerGlobalScope !== "undefined" && globalThis instanceof SharedWorkerGlobalScope) {
    // A SharedWorker global serves one Accounts storage context.
    const host = new AccountsWorker();
    globalThis.onconnect = event => host.connect(event.ports[0]);
}
