import {accountsError, accountsPeerLock, accountsWorkerName, TIMEOUT, VERSION} from "./protocol.js";

// class
export default class AccountsWorkerClient {
    // fields
    #connection;
    #scope;
    #url;
    #invalidate;

    // ctor
    constructor(scope, url, invalidate) {
        this.#scope = scope;
        this.#url = url;
        this.#invalidate = invalidate;
    }

    // methods
    async request(method, args) {
        // Wait for worker admission before submitting a mutation.
        const connection = this.#connection ?? this.#connect();
        await connection.ready.promise;
        if (this.#connection !== connection) throw this.#disconnected();
        const id = ++connection.sequence;
        return new Promise((resolve, reject) => {
            // A synchronous send failure is known to precede submission. Port replies arrive on a later task.
            try { connection.port.postMessage({type:"request", id, method, args}); }
            catch (error) { reject(error); return; }
            const timer = setTimeout(() => this.#close(connection,
                accountsError("accounts-worker-timeout", "The Accounts worker did not answer the mutation in time.")), TIMEOUT);
            connection.pending.set(id, {resolve, reject, timer});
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
        const connection = {worker, port:worker.port, ready:Promise.withResolvers(), ended, sequence:0, pending:new Map(), lifetime:new AbortController()};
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
            const {frameworkUrl, profileId, incarnation} = this.#scope;
            port.postMessage({type:"hello", version:VERSION, frameworkUrl, profileId, incarnation, peerId});
            return ended.promise;
        }).catch(error => this.#close(connection, error));
        return connection;
    }

    #receive(connection, message) {
        // Correlate results to a single pending request in this worker generation.
        if (message?.type === "ready" && message.version === VERSION) {
            clearTimeout(connection.timer);
            connection.ready.resolve();
        } else if (message?.type === "storage-invalidated") {
            // Only explicit worker storage invalidation retires the document generation.
            this.#invalidate();
        } else if (message?.type === "closed") {
            this.#close(connection, Object.assign(new Error(message.error?.message), message.error));
        } else if (message?.type === "result") {
            const pending = connection.pending.get(message.id);
            if (!pending) return;
            connection.pending.delete(message.id);
            clearTimeout(pending.timer);
            if (message.error) pending.reject(Object.assign(new Error(message.error.message), message.error));
            else pending.resolve(message.value);
        }
    }

    #close(connection, error) {
        // Admission failure is known. Every submitted request without a reply has an uncertain outcome and is never replayed.
        if (this.#connection !== connection) return;
        this.#connection = undefined;
        clearTimeout(connection.timer);
        connection.ready.reject(error);
        for (const pending of connection.pending.values()) {
            clearTimeout(pending.timer);
            const indeterminate = accountsError("accounts-mutation-indeterminate",
                "The Accounts mutation was submitted, but its commit outcome is unknown. Read current Account metadata before submitting another mutation.");
            indeterminate.cause = error;
            pending.reject(indeterminate);
        }
        connection.pending.clear();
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
