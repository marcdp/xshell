import AccountsGeneration, {makeScope} from "./generation.js";
import {accountMetadata, accountRemovalOptions, checkAccountName, checkAccountProvider, hasOnlyAccountFields} from "./metadata.js";
import {accountsError, CHANGED, changeChannel, INVALIDATED, validChange} from "./protocol.js";
import {checkAccountId, readAccounts} from "./registry.js";
import AccountsStorage from "./storage.js";
import AccountsWorkerClient from "./worker-client.js";
import {accountsVault} from "./vault/facade.js";
import {vaultAuthentication} from "./vault/authentication.js";
import {checkReset, observeReset, resetStorage} from "./vault/reset.js";
import {makeAccountHandle} from "./resources/handle.js";
import {optionsSchema as providerOptionsSchema, providerInfo, resolveProviders} from "./providers/registry.js";
import {listProviders as listConnectionProviders} from "./connections/registry.js";
import {readResponse} from "./connections/transport.js";

const workerUrl = new URL("./worker.js", import.meta.url);
const vaultPage = {anyOf:[{type:"string", pattern:"^(?:page:[^:\\s]+:/\\S+|/\\S+|https?://\\S+)$(?![\\s\\S])"}, {type:"null"}]};

// class
export default class AccountsStorageClient {
    // options schema
    static optionsSchema = {
        ...providerOptionsSchema,
        properties:{...providerOptionsSchema.properties,
            vault:{type:"object", additionalProperties:false, properties:{pageUnlock:vaultPage, pageManager:vaultPage}}}
    };

    // fields
    #frameworkUrl;
    #profile;
    #bus;
    #context;
    #lifetime = new AbortController();
    #activity = new AbortController();
    #vault;
    #authentication;
    #providers;
    #services;
    #unlock;

    // ctor
    constructor(dependencies, configuredOptions) {
        // The resolver supplies the framework generation independently of the Accounts module generation.
        const {config, resolver, services, bus} = dependencies;
        const {url} = resolver.resolve("esm:" + config.xshell.assets.path + "/utils/storage-names.js");
        this.#frameworkUrl = new URL("../", url).href;
        this.#profile = services?.has?.("profiles") ? services.resolve("profiles").current : {id:"default"};
        this.#bus = bus;
        this.#services = services;

        // Configured services receive a lazy dependency proxy. Direct internal construction also supports browser fixtures.
        const direct = configuredOptions === undefined ? dependencies : undefined;
        const settings = configuredOptions ?? direct?.options ?? config.xshell.services?.accounts?.options;
        this.#authentication = direct?.authentication ?? vaultAuthentication;
        this.#providers = settings && Object.hasOwn(settings, "providers") ? resolveProviders({providers:settings.providers}, resolver,
            direct?.jsonValidator ?? services?.resolve("jsonValidator")) : [];
        this.#vault = accountsVault((method, args, session) => this.#mutate(method, args, session),
            (scope, options) => this.#reset(scope, options), (event, detail) => this.#notify(event, detail), settings?.vault ?? direct?.vaultOptions);
        globalThis.addEventListener("pagehide", () => this.dispose(), {signal:this.#activity.signal});
    }

    // props
    get generationSignal() { return this.#lifetime.signal; }
    get vault() { return this.#vault.api; }

    // methods
    async init() {
        // Services initialization starts document observers without opening IndexedDB or connecting to the worker.
        await this.#open();
    }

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
    listProviders() {
        this.generationSignal.throwIfAborted();
        return providerInfo(this.#providers);
    }
    listConnectionProviders() {
        this.generationSignal.throwIfAborted();
        return listConnectionProviders();
    }
    create(options) {
        return this.createWithProvider("manual", {metadata:accountMetadata(options, true)});
    }
    async createWithProvider(provider, input) {
        const account = await this.#mutate("create", [checkAccountProvider(provider), structuredClone(input)]);
        if (account) return this.#handle(account.id);
    }
    manage(id, input, options = {}) {
        if (!hasOnlyAccountFields(options, ["provider", "signal"]) ||
            (options.signal !== undefined && !(options.signal instanceof AbortSignal))) throw new TypeError("Invalid Account management options.");
        const provider = options.provider === undefined ? undefined : checkAccountProvider(options.provider);
        return this.#mutate("manage", [checkAccountId(id), structuredClone(input), provider], undefined, options.signal);
    }
    remove(id, options) {
        // Ownership and any revision precondition are checked again by the worker.
        return this.#mutate("remove", [checkAccountId(id), accountRemovalOptions(options)]);
    }
    reset(options) {
        // Full reset retires the entire Accounts storage generation.
        return this.#reset("accounts", options);
    }
    dispose() {
        // A restored BFCache document cannot resume a disposed storage generation.
        this.#lifetime.abort(accountsError("accounts-context-invalid", "The Accounts storage context is no longer active."));
        this.#activity.abort();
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
        const worker = new AccountsWorkerClient(scope, workerUrl, generation.invalidate,
            {...this.#vault, authentication:this.#authentication, unlock:signal => this.#admitResource(true, signal)}, this.#providers);
        const channel = new BroadcastChannel(changeChannel(scope.name));
        channel.onmessage = ({data}) => {
            if (!this.generationSignal.aborted && validChange(data)) this.#notify(CHANGED, {id:data.id, action:data.action});
        };
        observeReset(scope, this.#activity.signal, this.#vault.progress);
        generation.signal.addEventListener("abort", () => this.#lifetime.abort(generation.signal.reason), {once:true});
        this.generationSignal.addEventListener("abort", () => {
            generation.invalidate();
            worker.dispose();
            channel.close();
            this.#notify(INVALIDATED, {});
        }, {once:true});
        return {storage, generation, worker, scope};
    }
    async #read(lookup, key) {
        // Only the readonly connection participates in metadata reads.
        const {storage, generation} = await this.#open();
        const snapshot = await readAccounts(storage, generation.signal, lookup, key);
        this.generationSignal.throwIfAborted();
        return snapshot;
    }
    async #mutate(method, args, session, signal, handoff) {
        // Retire stale document clients without holding a document Profile lock across the RPC.
        signal?.throwIfAborted();
        const {generation, worker} = await this.#open();
        await generation.run(() => undefined, signal);
        this.generationSignal.throwIfAborted();
        // Reconcile indeterminate results with a fresh name lookup for creation or UUID/revision lookup for updates and removal.
        return worker.request(method, args, session, signal, handoff);
    }
    async #reset(kind, options) {
        // Validate intent before opening coordination. Physical maintenance may invalidate the caller during reset.
        checkReset(options);
        const {scope, generation} = await this.#open();
        this.generationSignal.throwIfAborted();
        return resetStorage(scope, kind, this.#activity.signal, this.#vault.progress, generation.invalidate);
    }
    #handle(id) {
        return makeAccountHandle(id, () => this.getInfo(id), async (method, args, signal, interactive, handoff) => {
            const session = await this.#admitResource(interactive, signal);
            const value = await this.#mutate("resource", [id, method, args], session, signal, handoff);
            return handoff ? readResponse(value) : value;
        });
    }
    async #admitResource(interactive, signal) {
        // Share the configured prompt while retaining each caller's own cancellation and worker generation.
        this.generationSignal.throwIfAborted();
        signal?.throwIfAborted();
        let session = await this.#vault.admission();
        if (session.status === "unlocked") return session;
        const href = this.vault.options.pageUnlock;
        const dialog = href && this.#services?.has?.("dialog") && this.#services.resolve("dialog");
        if (interactive === false || !dialog?.open) throw accountsError("authentication-required", "Vault is locked.");
        const vaultGeneration = this.vault.generationSignal;
        signal?.throwIfAborted();
        this.#unlock ??= Promise.resolve().then(() => dialog.open({href, context:{vaultGeneration}})).finally(() => { this.#unlock = undefined; });
        if (signal) {
            const {promise, reject} = Promise.withResolvers();
            const abort = () => reject(signal.reason);
            signal.addEventListener("abort", abort, {once:true});
            try { await Promise.race([this.#unlock, promise]); }
            finally { signal.removeEventListener("abort", abort); }
        } else await this.#unlock;
        vaultGeneration.throwIfAborted();
        this.generationSignal.throwIfAborted();
        signal?.throwIfAborted();
        session = await this.#vault.admission();
        if (session.status !== "unlocked") throw accountsError("authentication-required", "Vault is locked.");
        return session;
    }
    #notify(event, detail) {
        // Listener failures cannot change committed state or prevent disposal.
        try { this.#bus?.emit(event, detail); } catch { /* Refresh hints are best effort. */ }
    }
}
