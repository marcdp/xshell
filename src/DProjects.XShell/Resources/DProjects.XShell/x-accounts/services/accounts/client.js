import AccountsGeneration, {makeScope} from "./generation.js";
import {accountMetadata, accountRemovalOptions, accountRevisionPreconditions, checkAccountName, checkAccountProvider} from "./metadata.js";
import {accountsError, CHANGED, changeChannel, INVALIDATED, validChange} from "./protocol.js";
import {checkAccountId, readAccounts} from "./registry.js";
import AccountsStorage from "./storage.js";
import AccountsWorkerClient from "./worker-client.js";

const workerUrl = new URL("./worker.js", import.meta.url);

// class
export default class AccountsStorageClient {
    // fields
    #frameworkUrl;
    #profile;
    #bus;
    #context;
    #lifetime = new AbortController();

    // ctor
    constructor({config, resolver, services, bus}) {
        // The resolver supplies the framework generation independently of the Accounts module generation.
        const {url} = resolver.resolve("esm:" + config.xshell.assets.path + "/utils/storage-names.js");
        this.#frameworkUrl = new URL("../", url).href;
        this.#profile = services?.has?.("profiles") ? services.resolve("profiles").current : {id:"default"};
        this.#bus = bus;
        globalThis.addEventListener("pagehide", () => this.dispose(), {signal:this.generationSignal});
    }

    // props
    get generationSignal() { return this.#lifetime.signal; }

    // methods
    list() {
        // An uninitialized database has an empty Account inventory.
        return this.#read("list").then(accounts => accounts ?? []);
    }
    getInfo(id) {
        // Return a detached snapshot from the current readonly transaction.
        return this.#read("id", checkAccountId(id));
    }
    async has(id) {
        // Preserve storage failures while distinguishing a missing Account.
        return Boolean(await this.getInfo(id));
    }
    async get(id) {
        // Bind a handle to the immutable UUID found in this generation.
        const account = await this.getInfo(id);
        if (account) return this.#handle(account.id);
    }
    async getByName(name) {
        // Looking up a name binds the result to the original UUID.
        const account = await this.#read("name", checkAccountName(name));
        if (account) return this.#handle(account.id);
    }
    create(provider, options) {
        // The internal client submits validated creation metadata to the worker.
        return this.#mutate("create", [checkAccountProvider(provider), accountMetadata(options, true)]);
    }
    update(id, provider, options, preconditions) {
        // Internal Milestone A operation. A public management handle must obtain workflow-bound authority before invoking it.
        return this.#mutate("update", [checkAccountId(id), checkAccountProvider(provider), accountMetadata(options, false),
            accountRevisionPreconditions(preconditions)]);
    }
    remove(id, options) {
        // Ownership and any revision precondition are checked again by the worker.
        return this.#mutate("remove", [checkAccountId(id), accountRemovalOptions(options)]);
    }
    dispose() {
        // A restored BFCache document cannot resume a disposed storage generation.
        this.#lifetime.abort(accountsError("accounts-context-invalid", "The Accounts storage context is no longer active."));
    }

    // methods private
    #open() {
        // Open only the generation and notification channel. The worker starts on mutation.
        this.generationSignal.throwIfAborted();
        this.#context ??= this.#initialize().catch(error => {
            this.#context = undefined;
            throw error;
        });
        return this.#context;
    }
    async #initialize() {
        // Keep the worker port lifetime independent of metadata access.
        const scope = await makeScope(workerUrl, this.#frameworkUrl, this.#profile);
        this.generationSignal.throwIfAborted();
        const generation = new AccountsGeneration(scope);
        const storage = new AccountsStorage(scope.name, generation);
        const worker = new AccountsWorkerClient(scope, workerUrl, generation.invalidate);
        const channel = new BroadcastChannel(changeChannel(scope.name));
        channel.onmessage = ({data}) => {
            if (!this.generationSignal.aborted && validChange(data)) this.#notify(CHANGED, {id:data.id, action:data.action});
        };
        generation.signal.addEventListener("abort", () => this.#lifetime.abort(generation.signal.reason), {once:true});
        this.generationSignal.addEventListener("abort", () => {
            generation.invalidate();
            worker.dispose();
            channel.close();
            this.#notify(INVALIDATED, {});
        }, {once:true});
        return {storage, generation, worker};
    }
    async #read(lookup, key) {
        // Only the readonly connection participates in metadata reads.
        const {storage, generation} = await this.#open();
        const snapshot = await generation.run(signal => readAccounts(storage, signal, lookup, key));
        this.generationSignal.throwIfAborted();
        return snapshot;
    }
    async #mutate(method, args) {
        // Retire stale document clients without holding a document Profile lock across the RPC.
        const {generation, worker} = await this.#open();
        await generation.run(() => undefined);
        this.generationSignal.throwIfAborted();
        // Reconcile indeterminate results with a fresh name lookup for creation or UUID/revision lookup for updates and removal.
        return worker.request(method, args);
    }
    #handle(id) {
        // Only metadata is available on Milestone A's internal handle.
        return Object.freeze({id, getInfo:() => this.getInfo(id)});
    }
    #notify(event, detail) {
        // Listener failures cannot change committed state or prevent disposal.
        try { this.#bus?.emit(event, detail); } catch { /* Refresh hints are best effort. */ }
    }
}
