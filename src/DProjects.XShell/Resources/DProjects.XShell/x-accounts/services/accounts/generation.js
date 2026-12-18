import {accountsError, TIMEOUT} from "./protocol.js";

const generation = "[0-9]+\\.[0-9]+\\.[0-9]+\\.(?:dev|[0-9a-f]{64})";
const workerPath = new RegExp("/_assets/x-accounts/(" + generation + ")/services/accounts/worker\\.js$", "u");
const frameworkPath = new RegExp("^" + generation + "/$", "u");

export async function makeScope(workerUrl, frameworkUrl, profile) {
    // Resolve only the framework utilities for this mount's selected generation.
    const worker = new URL(workerUrl), framework = new URL(frameworkUrl);
    const match = workerPath.exec(worker.pathname);
    const basePath = match && worker.pathname.slice(0, match.index);
    const prefix = basePath + "/_assets/xshell/";
    const frameworkGeneration = framework.pathname.slice(prefix.length);
    if (!match || worker.origin !== framework.origin || worker.origin !== globalThis.location.origin ||
        worker.search || worker.hash || framework.username || framework.password || framework.search || framework.hash ||
        !framework.pathname.startsWith(prefix) || !frameworkPath.test(frameworkGeneration)) {
        throw accountsError("accounts-context-invalid", "Invalid Accounts framework or worker URL.");
    }
    // The executing worker's generation determines the mode. Its selected framework must agree.
    const development = match[1].endsWith(".dev");
    if (development !== frameworkGeneration.endsWith(".dev/")) {
        throw accountsError("accounts-context-invalid", "Accounts worker and framework generation types differ.");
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
    const requireCurrent = async () => {
        const current = await profiles.get(profileId, {existingOnly:true});
        if (!current || current.status || current.incarnation !== incarnation) throw invalidContext();
    };
    const inProfile = async (operation, signal) => {
        signal.throwIfAborted();
        if (profileId === ids.DEFAULT_PROFILE) return operation();
        return navigator.locks.request(profileLock, {mode:"shared", ifAvailable:true}, async lock => {
            if (!lock) throw invalidContext();
            signal.throwIfAborted();
            await requireCurrent();
            signal.throwIfAborted();
            return operation();
        });
    };
    const watchProfile = (signal, invalidate) => {
        // A Profile change prompts an authoritative check even when no storage operation is active.
        if (profileId === ids.DEFAULT_PROFILE) return () => {};
        const channel = new BroadcastChannel("xshell:profiles:" + names.tabProfileKey(basePath));
        channel.onmessage = ({data}) => {
            if (data === "profiles:changed" && !signal.aborted) void requireCurrent().catch(error => {
                if (!signal.aborted && error?.code === "accounts-context-invalid") invalidate();
            });
        };
        return () => channel.close();
    };
    return {name, profileId, incarnation, frameworkUrl:framework.href, development, maintenance, inProfile, watchProfile};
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
        // Validate the Profile at request entry, then run external work under generation cancellation.
        const signal = await this.useProfile(signal => signal, requestSignal);
        signal.throwIfAborted();
        return operation(signal);
    }

    async useProfile(operation, requestSignal) {
        // Consult the authoritative incarnation under a short shared admission.
        const {signal} = this;
        const request = requestSignal ? AbortSignal.any([signal, requestSignal]) : signal;
        request.throwIfAborted();
        await this.#admit();
        request.throwIfAborted();
        try { return await this.#context.inProfile(() => operation(request), request); }
        catch (error) {
            if (error?.code === "accounts-context-invalid") this.invalidate();
            throw error;
        }
    }

    async useStorage(operation, signal) {
        // Keep the generation barrier through native open and transaction settlement only.
        const work = this.useProfile(operation, signal);
        this.#pending.add(work);
        try { return await work; }
        finally { this.#pending.delete(work); }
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
                let unwatchProfile;
                try {
                    unwatchProfile = this.#context.watchProfile(this.signal, this.invalidate);
                    ready.resolve();
                    await this.#ended.promise;
                    await Promise.allSettled(this.#pending);
                } finally { unwatch(); unwatchProfile?.(); }
            }).catch(error => {
                this.#ready = undefined;
                ready.reject(error);
            });
        }
        return this.#ready;
    }
}
