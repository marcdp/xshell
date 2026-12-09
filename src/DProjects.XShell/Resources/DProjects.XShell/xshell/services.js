
import JsonValidator from "./services/json-validator.js";
import optionsMetaSchema from "./schemas/service-options-meta-schema.js";
import { deepFreeze } from "./utils/object.js";

// consts
export const serviceForConsumer = Symbol("serviceForConsumer");

// class
export default class Services {

    // static
    static #lifetimes = new Set(["singleton", "scoped", "transient"]);
    static #emptyOptions = Object.freeze({});

    // fields
    #config = null;
    #loader = null;
    #contracts = null;
    #items = null;
    #registryState = null;
    #resolver = null;
    #creationPath = [];
    #jsonValidator = null;
    #parent = null;
    #root = null;
    #context = null;
    #children = [];
    #disposables = [];
    #disposableSet = new Set();
    #scopedInstances = new Map();
    #lifecycleState = "active";
    #disposalPromise = null;

    // ctor
    constructor( {config, loader, contracts, resolver, context} = {}, parent = null ) {
        // associate child scopes with their direct parent and shared root container
        if (parent) {
            this.#parent = parent;
            this.#root = parent.#root;
            this.#context = context ?? null;
            return;
        }

        // initialize registration and singleton state only for the root container
        this.#root = this;
        this.#items = new Map();
        this.#registryState = "created";
        this.#jsonValidator = new JsonValidator();
        this.#config = config;
        this.#loader = loader;
        this.#contracts = contracts;
        this.#resolver = resolver;
    }

    // props
    get registry() {
        // expose the root registration metadata only while this scope is active
        this.#assertActive();
        return this.#root.#getRegistrySnapshot();
    }

    // methods
    beginScope(options = {}) {
        // create and track a distinct child without constructing any services
        this.#assertActive();
        if (!options || typeof options !== "object" || Array.isArray(options)) throw new TypeError("Services scope options must be an object.");
        const unexpected = Object.keys(options).find(name => name !== "context");
        if (unexpected) throw new TypeError(`Unknown Services scope option '${unexpected}'.`);
        if (options.context !== undefined && (!options.context || typeof options.context !== "object" || Array.isArray(options.context))) {
            throw new TypeError("Services scope context must be an object.");
        }
        const scope = new Services({context: options.context}, this);
        this.#children.push(scope);
        return scope;
    }
    addDisposable(resource) {
        // retain each valid resource at most once within this scope
        this.#assertActive();
        if (typeof resource?.dispose !== "function") throw new TypeError("Disposable resource must expose a callable dispose() method.");
        if (!this.#disposableSet.has(resource)) {
            this.#disposableSet.add(resource);
            this.#disposables.push(resource);
        }
        return resource;
    }
    dispose() {
        // mark synchronously and retain one shared cleanup operation
        if (this.#disposalPromise) return this.#disposalPromise;
        this.#lifecycleState = "disposing";
        this.#disposalPromise = Promise.resolve().then(() => this.#disposeScope());
        return this.#disposalPromise;
    }
    async init() {
        // restrict application registration initialization to the root container
        if (this !== this.#root) throw new Error("Only the root Services instance can initialize the service registry.");
        this.#assertActive();
        if (this.#registryState !== "created") throw new Error(`Cannot initialize service registry while ${this.#registryState}.`);
        this.#registryState = "initializing";

        try {
            // validate contract references before loading any implementations
            const definitions = Object.entries(this.#config.xshell.services ?? {});
            const serviceContractItems = new Map();
            for (const [serviceName, service] of definitions) {
                if (!Object.hasOwn(service, "lifetime")) throw new Error(`Configured service '${serviceName}' must declare a lifetime.`);
                if (!Services.#lifetimes.has(service.lifetime)) throw new Error(`Invalid lifetime '${service.lifetime}' for configured service '${serviceName}'.`);
                const serviceContractItem = this.#contracts.getContractItemById(service.contract);
                if (!serviceContractItem) throw new Error(`Service '${serviceName}' references unknown contract '${service.contract}'.`);
                serviceContractItems.set(serviceName, serviceContractItem);
            }

            // load implementations concurrently and register each as it becomes available
            await Promise.all(definitions.map(([name, service]) => this.#registerConfigured(name, service, serviceContractItems.get(name))));
            this.#registryState = "initialized";
        } catch (error) {
            // close registration to pending loads before propagating the startup error
            this.#registryState = "failed";
            throw error;
        }
    }
    register(name, instance, { contractItem, implementationItem, lifetime = "singleton" } =  {}) {
        // keep registration topology exclusively owned by the root container
        this.#register(name, instance, { contractItem, implementationItem, lifetime });
    }
    has(name) {
        // check the shared root registry without constructing a configured service
        this.#assertActive();
        return this.#root.#items.has(name);
    }
    resolve(name, consumer) {
        // select root, scope-local, or per-resolution ownership by registration lifetime
        this.#assertActive();
        const instance = this.#root.#resolve(name, this);

        // Adapt only the returned dependency after ordinary lifetime resolution.
        return consumer && typeof instance?.[serviceForConsumer] === "function" ? instance[serviceForConsumer](consumer) : instance;
    }
    initialize(name) {
        // initialize cached singleton or scoped instances through their owning context
        this.#assertActive();
        return this.#root.#initialize(name, this);
    }
    getServiceInfo(id) {
        // project shared root metadata without exposing mutable registration records
        this.#assertActive();
        return this.#root.#getServiceInfo(id);
    }

    // methods private
    async #registerConfigured(name, service, contractItem) {
        try {
            // resolve the implementation's module ownership without losing resolver or loader failures
            const resource = "esm:" + service.implementation;
            let resolved;
            try {
                resolved = this.#resolver.resolve(resource);
            } catch (cause) {
                throw new Error(`Service '${name}' implementation could not be resolved: ${resource}`, { cause });
            }
            if (!resolved) throw new Error(`Service '${name}' implementation could not be resolved: ${resource}`);
            const {definition, path, url} = resolved;
            const moduleId = definition?.moduleId;
            if (!moduleId) throw new Error(`Service '${name}' implementation has no module ownership: ${resource}`);

            // measure only the load before validating this implementation and its private options
            const start = performance.now();
            const implementation = await this.#loader.load(resource);
            const time = performance.now() - start;
            this.#assertRegistrationOpen();

            // Use the resolved location for diagnostics and inventory lookup, including logical aliases.
            const owner = moduleId === "xshell" ? this.#config.xshell : this.#config.modules[moduleId];
            const implementationFile = path === null ? undefined : owner?.files?.find(file => file.path === path);
            const implementationItem = {class: implementation, moduleId, size: implementationFile?.size ?? 0, time, path, url};
            // A proxy only supports construction if its target does; the probe never invokes the service constructor.
            try {
                Reflect.construct(new Proxy(implementation, { construct: () => ({}) }), []);
            } catch (cause) {
                throw new Error(`Service '${name}' implementation is not constructible: ${resource}`, { cause });
            }
            const options = service.options ?? Services.#emptyOptions;
            const optionsSchema = this.#readOptionsSchema(name, implementation);
            this.#validateOptions(name, options, optionsSchema);
            const configured = { options, optionsSchema, immutableOptions: this.#isImmutableOptions(options) };
            this.#register(name, null, { contractItem, implementationItem, lifetime: service.lifetime }, configured);
        } catch (error) {
            // Close registration in the failing continuation before another load can register.
            this.#registryState = "failed";
            throw error;
        }
    }
    #assertRegistrationOpen() {
        // reject all further registration attempts after finalization or failure
        if (this !== this.#root) throw new Error("Only the root Services instance can register services.");
        this.#assertActive();
        if (this.#registryState === "initialized") throw new Error("Service registry is immutable after initialization.");
        if (this.#registryState === "failed") throw new Error("Service registry is immutable after failed initialization.");
    }
    #register(name, instance, { contractItem, implementationItem, lifetime }, configured) {
        // validate registration metadata separately from any preconstructed instance
        this.#assertRegistrationOpen();
        if (this.#items.has(name)) throw new Error(`Service already exists: ${name}`);
        if (!Services.#lifetimes.has(lifetime)) throw new Error(`Invalid lifetime '${lifetime}' for service '${name}'.`);
        if (instance != null && lifetime !== "singleton") throw new Error(`Preconstructed service '${name}' must use the singleton lifetime.`);
        if (instance != null && contractItem) this.#validateInstance(name, instance, contractItem);
        const initializationDependencies = this.#readInitializationDependencies(name, implementationItem?.class);
        this.#items.set(name, {
            instance, contractItem, implementationItem, lifetime, configured, initializationDependencies,
            state: instance == null ? "" : "created",
            initializationState: "not-initialized",
            initializationPromise: null
        });
    }
    #getRegistrySnapshot() {
        // project the current mutable records into independent inspection data
        return Object.freeze(Array.from(this.#items.entries(), ([id, item]) => this.#projectServiceInfo(id, item)));
    }
    #resolve(name, context) {
        const result = this.#items.get(name);
        if (result == undefined) {
            throw new Error(`Service not found: ${name}`); 
        }
        this.#validateLifetimeResolution(name, result, context);

        // return or construct the instance through its lifetime owner
        switch (result.lifetime) {
            case "singleton":
                return this.#resolveCached(name, result, result, this);
            case "scoped": {
                const scopedRecord = context.#getScopedRecord(name);
                return this.#resolveCached(name, result, scopedRecord, context);
            }
            case "transient":
                return this.#construct(name, result, null, context);
        }
    }
    #initialize(name, context) {
        const registration = this.#items.get(name);
        if (registration == undefined) return this.#resolve(name, context);
        if (registration.lifetime === "transient") {
            throw new Error(`Transient service '${name}' cannot be initialized by name; resolve and initialize a specific instance instead.`);
        }
        this.#validateLifetimeResolution(name, registration, context);
        const owner = registration.lifetime === "singleton" ? this : context;
        const record = this.#getInitializationRecord(name, registration, owner);
        if (record.initializationPromise) return record.initializationPromise;
        if (record.initializationState === "initialized") return Promise.resolve(record.instance);

        // Check the complete declared graph before starting or awaiting any initialization.
        try {
            if (registration.initializationDependencies.length) this.#validateInitializationGraph(name, registration, [], new Set());
        } catch (error) {
            return this.#initializeRecord(record, () => { throw error; });
        }
        return this.#initializeValidated(name, registration, owner);
    }
    #getInitializationRecord(name, registration, owner) {
        return registration.lifetime === "singleton" ? registration : owner.#getScopedRecord(name);
    }
    #validateInitializationGraph(name, registration, path, visited) {
        // Only the current traversal path denotes a cycle; other callers have separate traversals.
        if (path.includes(name)) {
            throw new Error(`Circular service initialization dependency detected: ${[...path, name].join(" -> ")}`);
        }
        if (visited.has(name)) return;
        path.push(name);
        for (const dependencyName of registration.initializationDependencies) {
            const dependency = this.#items.get(dependencyName);
            const chain = () => [...path, dependencyName].join(" -> ");
            if (!dependency) throw new Error(`Service '${name}' initialization dependency not found: ${dependencyName} (dependency chain: ${chain()}).`);
            if (dependency.lifetime === "transient") {
                throw new Error(`Transient service '${dependencyName}' cannot be initialized by name (dependency chain: ${chain()}).`);
            }
            if (registration.lifetime === "singleton" && dependency.lifetime === "scoped") {
                throw new Error(`Invalid service initialization lifetime dependency: singleton service '${name}' cannot depend on scoped service '${dependencyName}' (dependency chain: ${chain()}).`);
            }
            this.#validateInitializationGraph(dependencyName, dependency, path, visited);
        }
        path.pop();
        visited.add(name);
    }
    #initializeValidated(name, registration, owner) {
        // Reuse the lifetime-owned operation, but keep construction errors synchronous for the caller's requested instance.
        const record = this.#getInitializationRecord(name, registration, owner);
        if (record.initializationPromise) return record.initializationPromise;
        if (record.initializationState === "initialized") return Promise.resolve(record.instance);
        const instance = this.#resolve(name, owner);

        // Schedule dependencies before returning so an immediate scope disposal can track all scoped operations.
        const dependencies = [];
        const operation = this.#initializeRecord(record, async () => {
            if (dependencies.length) await Promise.all(dependencies);
            if (typeof instance?.init !== "function") throw new Error(`Service '${name}' does not implement init().`);
            await instance.init.call(instance);
            return instance;
        });
        try {
            for (const dependencyName of registration.initializationDependencies) {
                const dependency = this.#items.get(dependencyName);
                dependencies.push(this.#initializeValidated(dependencyName, dependency, dependency.lifetime === "singleton" ? this : owner));
            }
        } catch (error) {
            dependencies.push(Promise.reject(error));
        }
        return operation;
    }
    #initializeRecord(record, initialize) {
        // Establish one shared operation before invoking service code and retain the original failure.
        record.initializationState = "initializing";
        record.initializationPromise = Promise.resolve().then(initialize).then(instance => {
            record.initializationState = "initialized";
            record.initializationPromise = null;
            return instance;
        }, error => {
            record.initializationState = "failed";
            throw error;
        });
        return record.initializationPromise;
    }
    #resolveCached(name, registration, runtime, context) {
        // reuse a completed lifetime-owned instance or construct it once
        if (runtime.instance != null || !registration.implementationItem) return runtime.instance;
        return this.#construct(name, registration, runtime, context);
    }
    #construct(name, registration, runtime, context) {
        // detect cycles coherently across singleton, scoped, and transient construction
        const cycleStart = this.#creationPath.findIndex(frame => frame.name === name);
        if (cycleStart !== -1) {
            const cycle = [...this.#creationPath.slice(cycleStart).map(frame => frame.name), name].join(" -> ");
            throw new Error(`Circular service dependency detected: ${cycle}`);
        }
        if (!registration.implementationItem) return null;

        // validate and construct with dependencies resolving through the owning context
        if (runtime) runtime.state = "creating";
        this.#creationPath.push({ name, lifetime: registration.lifetime });
        try {
            const consumer = Object.freeze({type: "service", id: name});
            const dependencies = new Proxy({}, {
                get: (target, prop) => prop === "services" ? context
                    : prop === "scopeContext" ? context.#context
                    : typeof prop === "string" ? context.resolve(prop, consumer) : undefined
            });
            const implementation = registration.implementationItem.class;
            const configured = registration.configured;
            const options = configured?.options ?? {};
            if (!configured?.immutableOptions) {
                this.#validateOptions(name, options, configured?.optionsSchema ?? this.#readOptionsSchema(name, implementation));
            }
            const instance = new implementation(dependencies, options);
            this.#validateInstance(name, instance, registration.contractItem);
            if (runtime) {
                runtime.instance = instance;
                runtime.state = "created";
            }
            if (typeof instance?.dispose === "function") context.addDisposable(instance);
            return instance;
        } catch (error) {
            if (runtime) {
                runtime.instance = null;
                runtime.state = "registered";
            }
            throw error;
        } finally {
            this.#creationPath.pop();
        }
    }
    #validateLifetimeResolution(name, registration, context) {
        if (registration.lifetime !== "scoped") return;

        // reject scoped capture anywhere beneath an active singleton construction
        const singleton = this.#creationPath.find(frame => frame.lifetime === "singleton");
        const chain = [...this.#creationPath.map(frame => frame.name), name].join(" -> ");
        if (singleton) {
            throw new Error(`Invalid service lifetime dependency: singleton service '${singleton.name}' cannot depend on scoped service '${name}' (dependency chain: ${chain}).`);
        }

        // require an explicit child scope for every scoped instance
        if (context === this) {
            const suffix = this.#creationPath.length ? ` (dependency chain: ${chain})` : "";
            throw new Error(`Scoped service '${name}' requires an explicit child Services scope${suffix}.`);
        }
    }
    #getScopedRecord(name) {
        // create only scope-local runtime state while definitions remain root-owned
        let record = this.#scopedInstances.get(name);
        if (!record) {
            record = { instance: null, state: "registered", initializationState: "not-initialized", initializationPromise: null };
            this.#scopedInstances.set(name, record);
        }
        return record;
    }
    #getServiceInfo(id) {
        const item = this.#items.get(id);
        return item ? this.#projectServiceInfo(id, item) : undefined;
    }
    #assertActive() {
        // reject operations when this scope or any ancestor has begun disposal
        let current = this;
        while (current) {
            if (current.#lifecycleState !== "active") {
                const owner = current === this ? "Services scope" : "Ancestor Services scope";
                throw new Error(`${owner} is ${current.#lifecycleState}.`);
            }
            current = current.#parent;
        }
    }
    async #disposeScope() {
        // continue reverse-order cleanup while retaining every failure
        const errors = [];
        try {
            for (const child of [...this.#children].reverse()) {
                try {
                    await child.dispose();
                } catch (error) {
                    errors.push(error);
                }
            }

            // wait for scope-owned initialization before disposing its instances
            for (const record of this.#scopedInstances.values()) {
                if (record.initializationState === "initializing" && record.initializationPromise) {
                    try {
                        await record.initializationPromise;
                    } catch {
                        // initialization callers retain the original failure independently of cleanup
                    }
                }
            }
            for (const resource of [...this.#disposables].reverse()) {
                try {
                    await resource.dispose();
                } catch (error) {
                    errors.push(error);
                }
            }
        } finally {
            // release owned references and detach this completed scope from its parent
            this.#children.length = 0;
            this.#disposables.length = 0;
            this.#disposableSet.clear();
            this.#scopedInstances.clear();
            this.#context = null;
            this.#parent?.#removeChild(this);
            this.#lifecycleState = "disposed";
        }

        // preserve a single failure and aggregate independent cleanup failures
        if (errors.length === 1) throw errors[0];
        if (errors.length > 1) throw new AggregateError(errors, "Multiple errors occurred while disposing a Services scope.");
    }
    #removeChild(child) {
        // remove only the completed direct child while preserving sibling order
        const index = this.#children.indexOf(child);
        if (index !== -1) this.#children.splice(index, 1);
    }
    #projectServiceInfo(id, item) {
        // expose scalar metadata without retaining references to runtime objects
        const contractId = item.contractItem?.id;
        const contractUrl = item.contractItem?.url;
        const description = item.contractItem?.contract?.description;
        const label = item.contractItem?.contract?.label;
        const icon = item.contractItem?.contract?.icon;
        const tags = item.contractItem?.contract?.tags;
        const moduleId = item.implementationItem?.moduleId;
        const isSingleton = item.lifetime === "singleton";
        return Object.freeze({
            id,
            lifetime: item.lifetime,
            state: isSingleton ? item.state : "registered",
            initializationState: isSingleton ? item.initializationState : "not-initialized",
            contractId: typeof contractId === "string" ? contractId : null,
            contractUrl: typeof contractUrl === "string" ? contractUrl : null,
            label: typeof label === "string" ? label : null,
            description: typeof description === "string" ? description : null,
            icon: typeof icon === "string" ? icon : null,
            tags: Object.freeze(Array.isArray(tags) ? [...tags] : []),
            moduleId: typeof moduleId === "string" ? moduleId : null,
            implementationName: item.implementationItem?.class?.name ?? null,
            url: item.implementationItem?.url ?? null,
            size: item.implementationItem?.size ?? null,
            time: item.implementationItem?.time ?? null
        });
    }
    #readInitializationDependencies(name, implementation) {
        // Snapshot implementation metadata without resolving or constructing any dependencies.
        let declared;
        try {
            declared = implementation?.initializationDependencies;
        } catch (cause) {
            throw new Error(`Service '${name}' has invalid static initializationDependencies.`, { cause });
        }
        if (declared === undefined) return [];
        if (!Array.isArray(declared)) throw new Error(`Service '${name}' static initializationDependencies must be an array of service names.`);
        const dependencies = [...declared];
        for (const [index, dependency] of dependencies.entries()) {
            if (typeof dependency !== "string" || !dependency.trim() || dependency !== dependency.trim()) {
                throw new Error(`Service '${name}' static initializationDependencies has an invalid service name at index ${index}.`);
            }
        }
        return Object.freeze(dependencies);
    }
    #isImmutableOptions(value, visited = new WeakSet()) {
        // Only deeply frozen JSON data can reuse the registration-time validation result.
        if (value === null || typeof value !== "object") return typeof value !== "function";
        if (visited.has(value)) return true;
        if (!Object.isFrozen(value)) return false;
        const prototype = Object.getPrototypeOf(value);
        if (prototype !== Object.prototype && prototype !== Array.prototype && prototype !== null) return false;
        visited.add(value);
        return Object.values(Object.getOwnPropertyDescriptors(value)).every(descriptor =>
            Object.hasOwn(descriptor, "value") && this.#isImmutableOptions(descriptor.value, visited));
    }
    #readOptionsSchema(serviceName, implementation) {
        // Capture a private schema so validation cannot annotate the implementation's declaration or use stale mutable data.
        let schema;
        try {
            schema = implementation?.optionsSchema;
        } catch (cause) {
            throw new Error(`Service '${serviceName}' has an invalid static optionsSchema: ${cause?.message ?? String(cause)}`, { cause });
        }
        if (schema === undefined) {
            throw new Error(`Service '${serviceName}' implementation must define a static optionsSchema object.`);
        }
        if (!schema || typeof schema !== "object" || Array.isArray(schema)) {
            throw new Error(`Service '${serviceName}' has an invalid static optionsSchema: expected a JSON Schema object.`);
        }

        let snapshot;
        try {
            snapshot = deepFreeze(structuredClone(schema));
            const prototype = Object.getPrototypeOf(snapshot);
            if (prototype !== Object.prototype && prototype !== null) throw new TypeError("Expected a JSON Schema object.");
            const result = this.#jsonValidator.validate(snapshot, optionsMetaSchema);
            if (!result.valid) {
                throw new Error(`Invalid JSON Schema${this.#formatValidationFailure(result.errors)}.`, { cause: result.errors });
            }
        } catch (cause) {
            throw new Error(`Service '${serviceName}' has an invalid static optionsSchema: ${cause.message}`, { cause });
        }
        return snapshot;
    }
    #validateOptions(serviceName, options, schema) {
        // Validate instance data using the same Draft 2020-12 validator as other runtime configuration.
        let optionsResult;
        try {
            optionsResult = this.#jsonValidator.validate(options, schema);
        } catch (cause) {
            throw new Error(`Service '${serviceName}' has an invalid static optionsSchema: ${cause.message}`, { cause });
        }
        if (!optionsResult.valid) {
            throw new Error(`Invalid options for service '${serviceName}'${this.#formatValidationFailure(optionsResult.errors)}.`, {
                cause: optionsResult.errors
            });
        }
    }
    #formatValidationFailure(errors) {
        const wrappers = new Set(["$ref", "anyOf", "oneOf", "allOf", "properties", "items", "false"]);
        const detail = errors?.findLast(error => error.instanceLocation && error.error && !wrappers.has(error.keyword)) ?? errors?.at(-1);
        if (!detail) return "";
        return ` at '${detail.instanceLocation ?? "#"}': ${detail.error}`;
    }
    #validateInstance(serviceName, instance, contractItem) {
        // validate the reliable callable surface declared by the contract
        for (const methodName of Object.keys(contractItem?.contract?.methods || {})) {
            if (typeof instance?.[methodName] !== "function") {
                throw new Error(`Service '${serviceName}' does not implement required method '${methodName}'.`);
            }
        }
        // validate declared properties without reading values or invoking accessors
        for (const propertyName of Object.keys(contractItem?.contract?.properties || {})) {
            if (!this.#findPropertyDescriptor(instance, propertyName)) {
                throw new Error(`Service '${serviceName}' does not implement required property '${propertyName}'.`);
            }
        }
    }
    #findPropertyDescriptor(instance, propertyName) {
        // walk the instance and prototype chain so getters remain unexecuted
        let current = instance;
        while (current && current !== Object.prototype) {
            const descriptor = Object.getOwnPropertyDescriptor(current, propertyName);
            if (descriptor) return descriptor;
            current = Object.getPrototypeOf(current);
        }
        return undefined;
    }

};


