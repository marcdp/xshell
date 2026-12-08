import {storageMaintenanceAvailable, watchStorageMaintenance} from "../../utils/storage-maintenance.js";
import {identityGenerationName} from "../../utils/identity-lifecycle.js";

export function identityContextError() {
    return Object.assign(new Error("The Identity storage context is no longer active. Reload XShell to continue."), {code:"identity-context-invalid"});
}

// class
export default class IdentityGeneration {
    // fields
    #name;
    #controller = new AbortController();
    #ended = Promise.withResolvers();
    #ready;
    #pending = new Set();

    // ctor
    constructor(database) {
        this.#name = identityGenerationName(database);
    }

    // props
    get signal() { return this.#controller.signal; }

    // methods
    invalidate = () => {
        // Mark every reference stale before allowing the lifetime lock to drain.
        if (this.signal.aborted) return;
        this.#controller.abort(identityContextError());
        this.#ended.resolve();
    };

    async admit() {
        // A fresh Service may retry a busy admission, but an invalidated Service never acquires another generation.
        this.signal.throwIfAborted();
        if (!this.#ready) {
            if (!storageMaintenanceAvailable()) throw new Error("Identity generation coordination requires Web Locks and BroadcastChannel.");
            const ready = Promise.withResolvers();
            this.#ready = ready.promise;
            void this.#hold(ready).catch(error => {
                this.#ready = undefined;
                ready.reject(error);
            });
        }
        await this.#ready;
        this.signal.throwIfAborted();
    }

    async run(operation) {
        // Only local storage work is drained here; protected interactions use the generation signal without waiting on the UI.
        await this.admit();
        this.signal.throwIfAborted();
        const work = Promise.resolve().then(() => { this.signal.throwIfAborted(); return operation(); });
        this.#pending.add(work);
        try { return await work; }
        finally { this.#pending.delete(work); }
    }

    // methods private
    async #hold(ready) {
        await navigator.locks.request(this.#name, {mode:"shared", ifAvailable:true}, async lock => {
            this.signal.throwIfAborted();
            if (!lock) throw Object.assign(new Error("Identity storage maintenance is in progress."), {code:"identity-maintenance-busy"});
            const unwatch = watchStorageMaintenance(this.#name, this.invalidate);
            try {
                ready.resolve();
                await this.#ended.promise;
                await Promise.allSettled(this.#pending);
            } finally { unwatch(); }
        });
    }
}
