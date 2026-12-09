
// class
class ResourceError extends Error {
    // ctor
    constructor(resource, message, opts = {}) {
        // Keep the requested locator separate from the resolved location and underlying failure.
        super(message, { cause: opts.cause });
        this.name = this.constructor.name;
        this.resource = resource;
        this.path = opts.path;
        this.url = opts.url;
        this.code = opts.code;
        this.details = opts.details;
        if (opts.loader !== undefined) this.loader = opts.loader;
    }
}

// class
export default class Loader {

    // options schema
    static optionsSchema = {
        type: "object",
        properties: {
            appBasePath: { type: "string" },
            xshellAssetsPath: { type: "string" },
            componentLazy: { type: "string" }
        },
        additionalProperties: false
    }

    // fields
    #bus = null;
    #options = null;
    #resolver = null;
    #services = null;
    
    #handlers = new Map();
    #cache = {};
    #registry = [];

    // ctor
    constructor( {bus, resolver, services}, options ) {
        this.#bus = bus;
        this.#resolver = resolver;
        this.#services = services;
        this.#options = options;
    }

    // props
    get registry() { 
        // project load metadata without exposing the loaded value or mutable records
        return Object.freeze(this.#registry.map(item => Object.freeze({
            resource: item.resource, 
            url: item.url, 
            path: item.path, 
            status: item.status, 
            time: item.time, 
            moduleId: item.moduleId,
            description: item.description || ""
        })));
    }

    // methods
    async load(resources) {
        // Normalize supported request shapes without coercing empty collections.
        if (resources === undefined || resources === null || resources === "") return null;
        const isSingle = typeof resources === "string";
        const isArray = Array.isArray(resources);
        if (!isSingle && typeof resources !== "object") throw new TypeError("Expected a resource locator, array, or named object.");
        const requests = isSingle ? [[0, resources]] : isArray ? Array.from(resources.entries()) : Object.entries(resources);

        // Start independent operations together; every task observes its own failure.
        const tasks = await Promise.all(requests.map(([key, resource]) => this.#loadResource(key, resource)));
        const errors = [];
        for (const task of tasks) {
            if (task.error) {
                errors.push(task.error);
            } else {
                // Clone per caller, outside materialization and its cache and diagnostic boundaries.
                const {value} = task;
                if (value !== null && (typeof value === "object" || typeof value === "function")) {
                    if (typeof value.cloneNode === "function") task.value = value.cloneNode(true);
                    else if (typeof value.clone === "function") task.value = value.clone();
                }
            }
        }

        // Report failures in request order and preserve the original keys or array order on success.
        if (errors.length === 1) throw errors[0];
        if (errors.length > 1) {
            const message = errors.map(error => error.message + " (" + error.code + ")").join("; ");
            throw new AggregateError(errors, message);
        }
        if (isSingle) return tasks[0].value;
        return isArray ? tasks.map(task => task.value) : Object.fromEntries(tasks.map(({key, value}) => [key, value]));
    }

    // methods private
    async #loadResource(key, resource) {
        let location;
        let dispatching = false;
        let loader;
        try {
            // Resolve the original locator and select its handler before materialization.
            if (typeof resource !== "string") throw new TypeError("Expected a string resource locator.");
            location = this.#resolver.resolve(resource);
            if (!location) {
                return {key, error: new ResourceError(resource, `Resource not found: ${resource}`, {code: "RESOURCE_NOT_FOUND"})};
            }
            const cacheKey = this.#getCacheKey(resource, location.definition);
            dispatching = true;
            loader = location.definition.loader;
            const handler = await this.#getHandler(this.#getHandlerSpecifier(loader));
            dispatching = false;
            const value = await this.#materialize(resource, location, cacheKey, handler);
            return {key, value};
        } catch (cause) {
            // Associate failures with this request, not the shared handler or cache entry.
            const {url, path} = location ?? {};
            const detail = cause?.message ?? String(cause);
            const target = typeof loader === "string" ? ` to loader '${loader}'` : "";
            const message = dispatching ? `Cannot dispatch resource '${resource}'${target}: ${detail}` : detail;
            return {key, error: new ResourceError(resource, message, {
                url, path, code: cause?.code ?? 500, details: cause?.details, cause, loader: dispatching ? loader : undefined
            })};
        }
    }

    #getHandlerSpecifier(identifier) {
        // Expand built-in names and application paths, leaving scheme-qualified references intact.
        if (identifier === undefined || identifier === null) throw new TypeError("Missing loader handler identifier.");
        if (typeof identifier !== "string" || !identifier || identifier.trim() !== identifier) {
            throw new TypeError("Invalid loader handler identifier.");
        }
        if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(identifier)) return identifier;
        if (identifier.includes("/")) return this.#options.appBasePath + identifier;
        if (/^[A-Za-z0-9._-]+$/.test(identifier)) {
            return this.#options.appBasePath + this.#options.xshellAssetsPath + "/loaders/" + identifier + ".js";
        }
        throw new TypeError("Invalid loader handler identifier.");
    }

    #getHandler(specifier) {
        // Share initialization by implementation URL within this Loader, including while the import is pending.
        const url = import.meta.resolve?.(specifier) ?? new URL(specifier, import.meta.url).href;
        const existing = this.#handlers.get(url);
        if (existing) return existing;
        const pending = import(specifier).then(({default: Implementation}) => {
            if (Implementation === undefined) throw new TypeError("Loader implementation has no usable default export.");
            const handler = new Implementation();
            if (typeof handler.load !== "function") throw new TypeError("Loader implementation must provide a callable load() method.");
            return handler;
        }).catch(cause => {
            if (this.#handlers.get(url) === pending) this.#handlers.delete(url);
            throw cause;
        });
        this.#handlers.set(url, pending);
        return pending;
    }

    #materialize(resource, location, cacheKey, handler) {
        // Reuse a materialized value or an in-flight load before starting a concrete attempt.
        const cached = this.#cache[cacheKey];
        if (cached) return cached.promise ?? cached.value;
        let name = resource.split(":")[1];
        const {definition} = location;
        // Generated Component and Layout locators end with the element name before any logical suffix.
        if (definition.loader === "component-js") {
            if (resource.startsWith("component:") || resource.startsWith("layout:")) {
                name = resource.split(/[?#]/, 1)[0].split(":").at(-1);
            }
            const component = window.customElements.get(name);
            if (component) return component;
        }

        // A failed operation is not retained; successful values survive unrelated batch failures.
        const promise = this.#loadConcrete(resource, name, location, handler);
        if (!definition.cache) return promise;
        const entry = {value: null, promise: null};
        entry.promise = promise.then(value => {
            if (this.#cache[cacheKey] === entry) {
                entry.value = value;
                entry.promise = null;
            }
            return value;
        }, cause => {
            if (this.#cache[cacheKey] === entry) delete this.#cache[cacheKey];
            throw cause;
        });
        this.#cache[cacheKey] = entry;
        return entry.promise;
    }

    async #loadConcrete(resource, name, {definition, url, path}, handler) {
        // Keep only attempt metadata in the diagnostic history.
        const {moduleId} = definition;
        const item = {resource, url, path, moduleId, status: "pending", time: null};
        this.#registry.push(item);
        this.#bus.emit("xshell:loader:resource:fetch", {resource, url, path, moduleId});
        const context = {
            resource, resourceName: name, resourcePath: path, resourceDefinition: definition,
            appBasePath: this.#options.appBasePath, componentLazy: this.#options.componentLazy, services: this.#services
        };

        // Time only the handler's concrete resource operation, not its initialization.
        const start = performance.now();
        try {
            const value = await handler.load(url, context);
            item.time = performance.now() - start;
            item.status = "loaded";
            if (resource.startsWith("component:") || resource.startsWith("page:")) {
                const description = value?.contract?.description;
                if (typeof description === "string") item.description = description;
            }
            this.#bus.emit("xshell:loader:resource:loaded", {resource, url, path, time: item.time});
            return value;
        } catch (cause) {
            item.time = performance.now() - start;
            item.status = "error";
            this.#bus.emit("xshell:loader:resource:error", {
                resource, url, path, time: item.time, code: cause?.code, message: cause?.message ?? String(cause), details: cause?.details
            });
            throw cause;
        }
    }

    #removeQuery(resource) {
        // remove only the URL query while preserving the logical resource scheme and fragment
        const queryIndex = resource.indexOf("?");
        const fragmentIndex = resource.indexOf("#");
        if (queryIndex === -1 || (fragmentIndex !== -1 && queryIndex > fragmentIndex)) {
            return resource;
        }
        return resource.substring(0, queryIndex) + (fragmentIndex === -1 ? "" : resource.substring(fragmentIndex));
    }
    #getCacheKey(resource, definition) {
        // select cache identity without changing the resource passed through resolution and loading
        const cacheMode = definition.cacheMode ?? "full";
        switch (cacheMode) {
            case "full":
                return resource;
            case "path":
                return this.#removeQuery(resource);
            default:
                throw new Error(`Unsupported cache mode '${cacheMode}'.`);
        }
    }
};

