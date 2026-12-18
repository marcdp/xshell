import {accountsError, accountsPeerLock, accountsWorkerName, TIMEOUT, VERSION} from "./protocol.js";
import {hasPasswordCryptography, hasVaultInteraction, isVaultQuery} from "./vault/commands.js";
import {AUTH_REQUEST_TIMEOUT, PASSWORD_REQUEST_TIMEOUT} from "./vault/protocol.js";
import {documentInteraction} from "./vault/interactions.js";
import {resourceOptionSpecs} from "./resources/protocol.js";

// class
export default class AccountsWorkerClient {
    // fields
    #connection;
    #scope;
    #url;
    #invalidate;
    #vault;
    #providers;

    // ctor
    constructor(scope, url, invalidate, vault, providers = []) {
        this.#scope = scope;
        this.#url = url;
        this.#invalidate = invalidate;
        this.#vault = vault;
        this.#providers = providers;
    }

    // methods
    async request(method, args, session, signal, handoff) {
        // Wait for worker admission before submitting a mutation.
        const connection = this.#connection ?? this.#connect();
        await connection.ready.promise;
        signal?.throwIfAborted();
        if (this.#connection !== connection) throw this.#disconnected();
        const id = ++connection.sequence;
        return new Promise((resolve, reject) => {
            // A synchronous send failure is known to precede submission. Port replies arrive on a later task.
            try { connection.port.postMessage({type:"request", id, method, args, session}); }
            catch (error) { reject(error); return; }
            const timer = setTimeout(() => this.#close(connection,
                accountsError("accounts-worker-timeout", "The Accounts worker did not answer the request in time.")),
                hasVaultInteraction(method) || method === "manage" || (method === "create" && args[0] !== "manual") ? AUTH_REQUEST_TIMEOUT :
                    hasPasswordCryptography(method) ? PASSWORD_REQUEST_TIMEOUT :
                    method === "resource" && (handoff || args[1] === "connections.test") ? AUTH_REQUEST_TIMEOUT : TIMEOUT);
            const abort = () => {
                try { connection.port.postMessage({type:"cancel", id}); } catch (error) { this.#close(connection, error); }
            };
            signal?.addEventListener("abort", abort, {once:true});
            const fetch = method === "resource" && args[1] === "connections.fetch";
            const query = !fetch &&
                (isVaultQuery(method) || (method === "resource" && args[1] !== "connections.test" && !resourceOptionSpecs[args[1]]?.[2]));
            connection.pending.set(id, {resolve, reject, timer, method, signal, abort, handoff, fetch, query});
        });
    }

    dispose() {
        // Release the port on page disposal or storage invalidation.
        if (this.#connection) this.#close(this.#connection, this.#disconnected());
    }

    // methods private
    #connect() {
        // Open the module-owned worker at its resolved generation URL.
        if (typeof globalThis.SharedWorker !== "function") throw accountsError("accounts-worker-unavailable", "Accounts mutations require a module SharedWorker.");
        if (typeof globalThis.navigator?.locks?.request !== "function") {
            throw accountsError("accounts-storage-unavailable", "Accounts mutations require Web Locks.");
        }
        const name = accountsWorkerName(this.#scope.name, this.#url);
        const peerId = crypto.randomUUID();
        const worker = new SharedWorker(this.#url, {type:"module", name, extendedLifetime:true});
        const ended = Promise.withResolvers();
        const connection = {worker, port:worker.port, ready:Promise.withResolvers(), ended, sequence:0,
            pending:new Map(), streams:new Map(), interactions:new Map(), lifetime:new AbortController()};
        this.#connection = connection;
        const {port, lifetime} = connection;
        const closed = () => this.#close(connection, this.#disconnected());
        connection.timer = setTimeout(() => this.#close(connection,
            accountsError("accounts-worker-timeout", "The Accounts worker did not complete admission in time.")), TIMEOUT);
        worker.addEventListener("error", closed, {signal:lifetime.signal});
        port.addEventListener("close", closed, {signal:lifetime.signal});
        port.onmessageerror = closed;
        port.onmessage = ({data}) => this.#receive(connection, data);
        port.start();
        // The browser releases this lock on document teardown, even if neither pagehide nor port close is delivered.
        void navigator.locks.request(accountsPeerLock(name, peerId), {signal:lifetime.signal}, () => {
            lifetime.signal.throwIfAborted();
            const {frameworkUrl, profileId, incarnation, development = false} = this.#scope;
            port.postMessage({type:"hello", version:VERSION, frameworkUrl, profileId, incarnation, development, peerId, providers:this.#providers});
            return ended.promise;
        }).catch(error => this.#close(connection, error));
        return connection;
    }

    #receive(connection, message) {
        // Correlate results to a single pending request in this worker generation.
        if (this.#connection !== connection) return;
        if (message?.type === "ready" && message.version === VERSION) {
            clearTimeout(connection.timer);
            this.#vault?.observe(message.vault);
            connection.ready.resolve();
        } else if (message?.type === "vault-state") {
            this.#vault?.observe(message.vault, message.event, message.detail);
        } else if (message?.type === "vault-interaction") {
            if (this.#vault) void documentInteraction(connection, message, this.#vault.authentication, this.#vault.unlock);
        } else if (message?.type === "vault-interaction-cancel") {
            const interaction = connection.interactions.get(message.id);
            if (interaction?.request === message.request) interaction.controller.abort();
        } else if (message?.type === "storage-invalidated") {
            // Only explicit worker storage invalidation retires the document generation.
            this.#invalidate();
        } else if (message?.type === "closed") {
            this.#close(connection, Object.assign(new Error(message.error?.message), message.error));
        } else if (message?.type === "resource-body-required") {
            const pending = connection.pending.get(message.id);
            if (!pending?.handoff) return;
            const handoff = pending.handoff;
            pending.handoff = undefined;
            try {
                pending.signal?.throwIfAborted();
                const {body, transfer} = handoff();
                connection.port.postMessage({type:"resource-body", id:message.id, body}, transfer);
            } catch {
                connection.port.postMessage({type:"resource-body", id:message.id, failed:true});
            }
        } else if (message?.type === "resource-stream-ended") {
            const stream = connection.streams.get(message.id);
            stream?.signal?.removeEventListener("abort", stream.abort);
            connection.streams.delete(message.id);
        } else if (message?.type === "result") {
            const pending = connection.pending.get(message.id);
            if (!pending) return;
            connection.pending.delete(message.id);
            clearTimeout(pending.timer);
            if (message.stream === true) connection.streams.set(message.id, pending);
            else pending.signal?.removeEventListener("abort", pending.abort);
            for (const interaction of connection.interactions.values()) {
                if (interaction.request === message.id) interaction.controller.abort();
            }
            if (message.error) pending.reject(Object.assign(new Error(message.error.message), message.error));
            else pending.resolve(message.value);
        }
    }

    #close(connection, error) {
        // Resolve lost replies by operation type. Admission failures and delivered responses are outside the pending map.
        if (this.#connection !== connection) return;
        this.#connection = undefined;
        clearTimeout(connection.timer);
        connection.ready.reject(error);
        for (const pending of connection.pending.values()) {
            clearTimeout(pending.timer);
            pending.signal?.removeEventListener("abort", pending.abort);
            if (pending.fetch) {
                const indeterminate = accountsError("connection-outcome-indeterminate",
                    "The Connection response was lost. The remote server may already have processed the request.");
                indeterminate.cause = error;
                pending.reject(indeterminate);
                continue;
            }
            if (pending.query) { pending.reject(error); continue; }
            const reconcile = typeof pending.method === "string" && pending.method.startsWith("vault.") ? "Refresh Vault state before issuing another operation."
                : "Read current Account metadata before submitting another mutation.";
            const indeterminate = accountsError("accounts-mutation-indeterminate",
                "The Accounts mutation was submitted, but its commit outcome is unknown. " + reconcile);
            indeterminate.cause = error;
            pending.reject(indeterminate);
        }
        connection.pending.clear();
        for (const stream of connection.streams.values()) stream.signal?.removeEventListener("abort", stream.abort);
        connection.streams.clear();
        for (const interaction of connection.interactions.values()) interaction.controller.abort();
        this.#vault?.invalidate();
        connection.lifetime.abort();
        try { connection.port.postMessage({type:"disconnect"}); } catch { /* The other end may have closed. */ }
        connection.ended.resolve();
        connection.port.onmessage = connection.port.onmessageerror = null;
        connection.port.close();
    }

    #disconnected() {
        // The metadata generation is independent of the worker connection.
        return accountsError("accounts-worker-disconnected", "The Accounts worker connection ended.");
    }
}
