import {accountsError, TIMEOUT} from "./protocol.js";

const generation = "[0-9]+\\.[0-9]+\\.[0-9]+\\.(?:dev|[0-9a-f]{64})";
const workerPath = new RegExp("/_assets/x-accounts/" + generation + "/services/accounts/worker\\.js$", "u");
const frameworkPath = new RegExp("^" + generation + "/$", "u");

export async function makeScope(workerUrl, frameworkUrl, profile) {
    // Resolve only the framework utilities for this mount's selected generation.
    const worker = new URL(workerUrl), framework = new URL(frameworkUrl);
    const match = workerPath.exec(worker.pathname);
    const basePath = match && worker.pathname.slice(0, match.index);
    const prefix = basePath + "/_assets/xshell/";
    if (!match || worker.origin !== framework.origin || worker.origin !== globalThis.location.origin ||
        worker.search || worker.hash || framework.username || framework.password || framework.search || framework.hash ||
        !framework.pathname.startsWith(prefix) || !frameworkPath.test(framework.pathname.slice(prefix.length))) {
        throw accountsError("accounts-context-invalid", "Invalid Accounts framework or worker URL.");
    }
    const [names, maintenance, registry, ids] = await Promise.all([
        import(new URL("utils/storage-names.js", framework)),
        import(new URL("utils/storage-maintenance.js", framework)),
        import(new URL("services/profiles/registry.js", framework)),
        import(new URL("services/profiles/id.js", framework))
    ]);

    // Bind both realms to the same admitted Profile incarnation and database name.
    const profileId = profile.id;
    const incarnation = registry.profileIncarnation(profile) ?? profile.incarnation;
    const name = names.indexedDBName("accounts", basePath, profileId);
    if (profileId === ids.DEFAULT_PROFILE && incarnation !== undefined) throw invalidContext();
    const profileLock = names.profileLifecycleName(basePath, profileId);
    const profiles = new registry.default(basePath);
    const inProfile = async (operation, signal) => {
        signal.throwIfAborted();
        if (profileId === ids.DEFAULT_PROFILE) return operation();
        return navigator.locks.request(profileLock, {mode:"shared", ifAvailable:true}, async lock => {
            if (!lock) throw invalidContext();
            const current = await profiles.get(profileId, {existingOnly:true});
            if (!current || current.status || current.incarnation !== incarnation) throw invalidContext();
            signal.throwIfAborted();
            return operation();
        });
    };
    return {name, profileId, incarnation, frameworkUrl:framework.href, maintenance, inProfile};
}

function invalidContext() {
    // Require a fresh Profile admission after removal or incarnation replacement.
    return accountsError("accounts-context-invalid", "The Accounts storage context is no longer active.");
}

// class
export default class AccountsGeneration {
    // fields
    #context;
    #controller = new AbortController();
    #ended = Promise.withResolvers();
    #ready;
    #drained;
    #pending = new Set();

    // ctor
    constructor(context) {
        this.#context = context;
    }

    // props
    get signal() { return this.#controller.signal; }
    get drained() { return this.#drained; }

    // methods
    invalidate = () => {
        // Abort active operations before releasing maintenance admission.
        this.#controller.abort(invalidContext());
        this.#ended.resolve();
    };

    retireWorker = () => {
        // Vault maintenance retires the worker and its sessions while keeping document metadata admission valid.
        this.#controller.abort(accountsError("accounts-worker-disconnected", "The Accounts worker generation ended."));
        this.#ended.resolve();
    };

    async run(operation, requestSignal) {
        // Hold both generation and Profile admission until the IndexedDB work settles.
        const {signal} = this;
        const request = requestSignal ? AbortSignal.any([signal, requestSignal]) : signal;
        request.throwIfAborted();
        await this.#admit();
        request.throwIfAborted();
        const work = this.#context.inProfile(() => operation(request), request);
        this.#pending.add(work);
        try { return await work; }
        catch (error) {
            if (error.code === "accounts-context-invalid") this.invalidate();
            throw error;
        } finally { this.#pending.delete(work); }
    }

    // methods private
    #admit() {
        // Keep a lifetime barrier even before the first database creation.
        if (!this.#ready) {
            const {maintenance, name} = this.#context;
            if (!maintenance.storageMaintenanceAvailable()) throw accountsError("accounts-storage-unavailable", "Accounts storage coordination is unavailable.");
            const ready = Promise.withResolvers();
            this.#ready = ready.promise;
            const signal = AbortSignal.any([this.signal, AbortSignal.timeout(TIMEOUT)]);
            this.#drained = navigator.locks.request(name, {mode:"shared", signal}, async () => {
                this.signal.throwIfAborted();
                const unwatch = maintenance.watchStorageMaintenance(name, this.invalidate);
                try {
                    ready.resolve();
                    await this.#ended.promise;
                    await Promise.allSettled(this.#pending);
                } finally { unwatch(); }
            }).catch(error => {
                this.#ready = undefined;
                ready.reject(error);
            });
        }
        return this.#ready;
    }
}
