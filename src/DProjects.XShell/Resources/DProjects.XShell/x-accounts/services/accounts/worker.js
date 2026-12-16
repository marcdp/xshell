import AccountsGeneration, {makeScope} from "./generation.js";
import AccountsStorage from "./storage.js";
import {createAccount, updateAccount, removeAccount} from "./registry.js";
import {accountsError, changeChannel, VERSION, wireError} from "./protocol.js";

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
        // Each document has its own admission and cancellation scope.
        const peer = {port, lifetime:new AbortController(), last:0};
        this.#peers.add(peer);
        port.onmessage = ({data}) => void this.#receive(peer, data);
        port.onmessageerror = () => this.#disconnect(peer);
        port.addEventListener("close", () => this.#disconnect(peer), {once:true, signal:peer.lifetime.signal});
        port.start();
    }

    // methods private
    async #receive(peer, message) {
        // Keep the handshake and mutations explicit. This protocol is internal to the Accounts client.
        try {
            if (message?.type === "disconnect") return this.#disconnect(peer);
            if (!peer.context) {
                if (peer.starting || message?.type !== "hello" || message.version !== VERSION ||
                    typeof message.frameworkUrl !== "string" || typeof message.profileId !== "string" ||
                    (message.incarnation !== undefined && typeof message.incarnation !== "string")) {
                    throw accountsError("accounts-protocol-incompatible", "Invalid Accounts worker handshake.");
                }
                peer.starting = true;
                const {frameworkUrl, profileId, incarnation} = message;
                this.#admission ??= this.#admit(frameworkUrl, profileId, incarnation).catch(error => {
                    this.#admission = undefined;
                    throw error;
                });
                const context = await this.#admission;
                peer.lifetime.signal.throwIfAborted();
                if (context.scope.frameworkUrl !== frameworkUrl || context.scope.profileId !== profileId ||
                    context.scope.incarnation !== incarnation) {
                    throw accountsError("accounts-context-invalid", "The Accounts worker belongs to a different Profile or framework generation.");
                }
                peer.context = context;
                this.#send(peer, {type:"ready", version:VERSION});
                return;
            }

            // Reject replays and unrecognized operations before entering a write transaction.
            const {id, method, args} = message ?? {};
            const spec = Object.hasOwn(operations, method) && operations[method];
            if (message?.type !== "request" || !Number.isSafeInteger(id) || id <= peer.last || !spec ||
                !Array.isArray(args) || args.length < spec[0] || args.length > spec[1]) throw new TypeError("Invalid Accounts worker request.");
            peer.last = id;
            const {generation, storage, notifications} = peer.context;
            const value = await generation.run(async signal => {
                const {account, change} = await spec[2](storage, signal, ...args);
                // Commit notification is independent of whether the initiating document can still receive its reply.
                if (change) try { notifications.postMessage(change); } catch { /* Notification failure cannot undo the write. */ }
                return account;
            }, peer.lifetime.signal);
            this.#send(peer, {type:"result", id, value});
        } catch (error) {
            if (peer.context && message?.type === "request" && Number.isSafeInteger(message.id)) {
                this.#send(peer, {type:"result", id:message.id, error:wireError(error)});
            } else {
                this.#send(peer, {type:"closed", error:wireError(error)});
                this.#disconnect(peer);
            }
        }
    }

    async #admit(frameworkUrl, profileId, incarnation) {
        // Exclude other Accounts worker script generations for the same database.
        const scope = await makeScope(import.meta.url, frameworkUrl, {id:profileId, incarnation});
        if (scope.name !== globalThis.name) throw accountsError("accounts-context-invalid", "The Accounts worker name does not match the Profile.");
        const ready = Promise.withResolvers();
        void navigator.locks.request("xshell:accounts-writer:" + scope.name, {ifAvailable:true}, async lock => {
            if (!lock) throw accountsError("accounts-worker-busy", "Another Accounts worker generation owns this database.");
            const generation = new AccountsGeneration(scope);
            const notifications = new BroadcastChannel(changeChannel(scope.name));
            const storage = new AccountsStorage(scope.name, generation);
            generation.signal.addEventListener("abort", () => {
                for (const peer of this.#peers) {
                    if (peer.context?.generation === generation) this.#send(peer, {type:"storage-invalidated"});
                }
            }, {once:true});
            try {
                await generation.run(() => undefined);
            } catch (error) {
                generation.invalidate();
                await generation.drained;
                notifications.close();
                throw error;
            }
            try {
                ready.resolve({scope, generation, storage, notifications});
                await generation.drained;
            } finally {
                generation.invalidate();
                await generation.drained;
                notifications.close();
                for (const peer of this.#peers) this.#disconnect(peer);
                globalThis.close();
            }
        }).catch(ready.reject);
        return ready.promise;
    }

    #send(peer, message) {
        // A disappearing port must never affect committed storage.
        if (peer.lifetime.signal.aborted) return;
        try { peer.port.postMessage(message); } catch { this.#disconnect(peer); }
    }

    #disconnect(peer) {
        // Cancel only this document's uncommitted operations.
        this.#peers.delete(peer);
        peer.lifetime.abort();
        peer.port.onmessage = peer.port.onmessageerror = null;
        peer.port.close();
    }
}

if (typeof SharedWorkerGlobalScope !== "undefined" && globalThis instanceof SharedWorkerGlobalScope) {
    // A SharedWorker global serves one Accounts storage context.
    const host = new AccountsWorker();
    globalThis.onconnect = event => host.connect(event.ports[0]);
}
