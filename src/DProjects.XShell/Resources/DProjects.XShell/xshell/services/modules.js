// class
export default class Modules {

    // static
    static #throwCleanupErrors(errors, message) {
        // preserve one cleanup failure and aggregate independent lifecycle failures
        if (errors.length === 1) throw errors[0];
        if (errors.length > 1) throw new AggregateError(errors, message);
    }

    // options schema
    static optionsSchema = {
        type: "object",
        additionalProperties: false
    };

    // fields
    #bus = null;
    #config = null;
    #loader = null;
    #resolver = null;
    #modules = null;
    #shadowStyleSheets = null;
    #document = null;
    #services = null;
    #controllerScopes = null;
    #logger;
    #moduleSelection;
    
    
    // ctor
    constructor(dependencies, options = {}) {
        // initialize injected dependencies
        const { bus, config, loader, resolver, services, document, logger } = dependencies;
        this.#bus = bus;
        this.#config = config;
        this.#loader = loader;
        this.#resolver = resolver;
        this.#document = document;
        this.#services = services;
        this.#logger = logger;
        // Read the optional named dependency only when the host registered it.
        if (services?.has?.("moduleSelection") !== false) this.#moduleSelection = dependencies.moduleSelection;
        this.#modules = [];
        this.#controllerScopes = new Map();
        this.#shadowStyleSheets = Object.freeze([]);
    }

    // props
    get registry() {
        // expose module metadata without returning controllers or mutable runtime records
        return Object.freeze(this.#modules.map(module => Object.freeze({
            id: module.id,
            label: module.label,
            description: module.description || "",
            path: module.path,
            version: module.config.version || "",
            tags: Object.freeze([...(module.config.tags || [])]),
            assets: Object.freeze({
                path: module.config.assets.path
            }),
            builtAt: module.config.builtAt || "",
            configUrl: module.config.configUrl || "",
            icon: module.config.icon || null,
            files: Object.freeze(module.config.files.map(file => {
                // Copy optional generated resource metadata without exposing mutable configuration records.
                const snapshot = { path: file.path, size: file.size };
                if (file.resource) snapshot.resource = Object.freeze({
                    ...file.resource,
                    ...(file.resource.tags ? { tags: Object.freeze([...file.resource.tags]) } : {})
                });
                return Object.freeze(snapshot);
            }))
        })));
    }
    get shadowStyleSheets() {
        // expose the shared sheets in deterministic module order without allowing collection changes
        return this.#shadowStyleSheets;
    }

    // methods
    async init() {
        // Measure the full initialization through startup and stylesheet adoption.
        const startedAt = performance.now();
        this.#logger.debug("Modules: initialization started");
        // validate service requirements before loading or starting any module controller
        for (const moduleId of Object.keys(this.#config.modules)) {
            const moduleConfig = this.#config.modules[moduleId];
            for (const serviceName of moduleConfig.requires || []) {
                if (!this.#services.has(serviceName)) {
                    const error = new Error(`Module '${moduleId}' requires unavailable service '${serviceName}'.`);
                    this.#logger.error("Modules: required service unavailable", {moduleId, serviceId: serviceName}, error);
                    throw error;
                }
            }
        }

        // create modules
        let tasks = [];
        const sharedStyleTasks = [];
        for(var moduleId of Object.keys(this.#config.modules)) {
            const moduleConfig = this.#config.modules[moduleId];
            // instance
            let module = {
                id: moduleId,
                config: moduleConfig,
                label: moduleConfig.label || moduleId,
                description: moduleConfig.description || "",
                path: moduleConfig.assets.path,
                params: moduleConfig.params,
                styles: [],
                controller: {
                    onCommand: function() {}
                }
            };
            // styles
            const moduleIndexCss = moduleConfig.assets.path + "/styles/index.css";
            if (moduleConfig.files.some(file => file.path == moduleIndexCss)) {
                tasks.push((async() => {
                    let styleSheet = await this.#loader.load("style:" + moduleIndexCss);
                    module.styles.push(styleSheet);
                })());
            }
            // shared document and Shadow DOM styles
            const moduleSharedCss = moduleConfig.assets.path + "/styles/shared.css";
            if (moduleConfig.files.some(file => file.path == moduleSharedCss)) {
                const task = this.#loader.load("style:" + moduleSharedCss);
                sharedStyleTasks.push(task);
                tasks.push(task);
            }
            // add module instance
            this.#modules.push(module);
            this.#logger.trace("Modules: instance prepared", {moduleId});
        }
        try {
            await Promise.all(tasks);
        } catch (error) {
            this.#logger.error("Modules: initialization failed", {stage: "stylesheet loading"});
            throw error;
        }

        // publish shared sheets before module controllers can instantiate Components or Pages
        this.#shadowStyleSheets = Object.freeze(await Promise.all(sharedStyleTasks));

        // load Module controllers and give each one an independent direct-root Services scope
        let initializingModuleId;
        try {
            for (const module of this.#modules) {
                const moduleId = module.id;
                initializingModuleId = moduleId;
                const moduleConfig = module.config;
                const moduleControllerJs = moduleConfig.assets.path + "/module.js";
                if (!moduleConfig.files.some(file => file.path == moduleControllerJs)) continue;
                const moduleClass = await this.#loader.load("esm:" + moduleControllerJs);
                this.#logger.trace("Modules: controller loaded", {moduleId});
                const moduleScope = this.#services.beginScope({context: {
                    invokeController(command, ...params) { return module.controller?.[command]?.(...params); }
                }});
                this.#controllerScopes.set(moduleId, moduleScope);
                const consumer = Object.freeze({type: "module", id: moduleId});
                const servicesProvider = new Proxy({}, {
                    get: (obj, prop) => {
                        if (prop == "moduleAssetsPath") {
                            // module assets path
                            return moduleConfig.assets.path;
                        } else if (prop == "moduleConfig") {
                            // module config
                            return { id: moduleId, ...moduleConfig };
                        } else if (prop == "services") {
                            // expose this Module controller's owning Services scope
                            return moduleScope;
                        } else if (typeof prop === "symbol") {
                            return undefined;
                        } else {
                            // resolve ordinary dependencies through the Module-owned scope
                            return moduleScope.resolve(prop, consumer);
                        }
                    }
                });
                module.controller = new moduleClass(servicesProvider);
                this.#logger.trace("Modules: controller constructed", {moduleId});
            }
        } catch (error) {
            // release every scope created during failed controller initialization and preserve the original error
            this.#logger.error("Modules: initialization failed", {moduleId: initializingModuleId, stage: "controller initialization"});
            await this.#disposeControllerScopes();
            throw error;
        }

        // dispatch module-load to all instances
        await this.start();

        // freeze modules
        for (let module of this.#modules) {
            Object.freeze(module);
        }

        // adopt shared sheets before document-only sheets while preserving prior adoption and object identity
        const documentStyleSheets = this.#modules.flatMap(module => module.styles);
        try {
            this.#document.adoptedStyleSheets = [
                ...this.#document.adoptedStyleSheets,
                ...this.#shadowStyleSheets,
                ...documentStyleSheets
            ].filter((styleSheet, index, styleSheets) => styleSheets.indexOf(styleSheet) === index);
        } catch (error) {
            this.#logger.error("Modules: initialization failed", {stage: "stylesheet adoption"});
            throw error;
        }
        this.#logger.info("Modules: initialization completed", {count: this.#modules.length, duration: performance.now() - startedAt});
    }

    async start() {
        // Roll back only modules reached by the existing startup sequence.
        const started = [];
        let moduleId, startedAt;
        try {
            for (const module of [...this.#modules]) {
                moduleId = module.id;
                startedAt = performance.now();
                if (module.controller?.start) {
                    this.#logger.debug("Modules: startup started", {moduleId});
                    await module.controller.start();
                    this.#logger.debug("Modules: module started", {moduleId, duration: performance.now() - startedAt});
                }
                started.push(module);
            }
        } catch (error) {
            this.#logger.error("Modules: startup failed", {moduleId, duration: performance.now() - startedAt});
            this.#logger.warn("Modules: startup rollback", {moduleId, count: started.length});
            // preserve existing rollback ordering while scopes remain active
            for (const module of [...started].reverse()) {
                try {
                    if (module.controller?.stop) {
                        await module.controller.stop();
                    }
                } catch {
                    this.#logger.error("Modules: rollback shutdown failed", {moduleId: module.id});
                }
            }

            // release every controller scope created for the failed initialization
            await this.#disposeControllerScopes();
            throw error;
        }
    } 
    async stop() {
        const errors = [];
        for (const module of [...this.#modules].reverse()) {
            const moduleScope = this.#controllerScopes.get(module.id);
            if (!moduleScope) continue;
            this.#controllerScopes.delete(module.id);

            // keep the scope active through controller shutdown, then dispose it regardless of stop failures
            const moduleId = module.id;
            const startedAt = performance.now();
            const errorCount = errors.length;
            this.#logger.debug("Modules: shutdown started", {moduleId});
            try {
                if (module.controller?.stop) await module.controller.stop();
            } catch (error) {
                errors.push(error);
                this.#logger.error("Modules: shutdown failed", {moduleId});
            }
            try {
                await moduleScope.dispose();
            } catch (error) {
                errors.push(error);
                this.#logger.error("Modules: scope disposal failed", {moduleId});
            }
            if (errors.length === errorCount) {
                this.#logger.debug("Modules: module stopped", {moduleId, duration: performance.now() - startedAt});
            }
        }
        Modules.#throwCleanupErrors(errors, "Multiple errors occurred while stopping Module controllers.");
    }


    async getInstalledModules() {
        // Read the active profile's explicit selection through the profile-bound host capability.
        return this.#getModuleSelection().getInstalledModules();
    }

    async getAvailableModules(options) {
        // Discover the configured catalogs through the host.
        return this.#getModuleSelection().getAvailableModules(options);
    }

    async getRepository(position, options) {
        // Inspect one configured catalog through the host.
        return this.#getModuleSelection().getRepository(position, options);
    }

    getActiveModuleAssets(id) {
        // Inspect the pinned generation without a repository lookup.
        return this.#moduleSelection ? this.#moduleSelection.getActiveModuleAssets(id) : null;
    }

    async getRepositoryModule(id, options) {
        // Inspect one configured repository descriptor without staging an installation.
        return this.#getModuleSelection().getRepositoryModule(id, options);
    }

    async resolveInstallation(id, options) {
        // Use the host's repository precedence and version rules.
        return this.#getModuleSelection().resolveInstallation(id, options);
    }

    async install(reference, candidate) {
        // Stage an addition for the active profile's next bootstrap.
        return this.#getModuleSelection().install(reference, candidate);
    }

    async uninstall(id) {
        // Stage removal of an explicit entry for the active profile's next bootstrap.
        return this.#getModuleSelection().uninstall(id);
    }

    resolveModuleId(src) {
        //get module name by src
        if (!src) return null;
        for (let module of this.#modules) {
            if (src.startsWith(module.path + "/")) {
                return module.id;
            }
        }
        return null;
    }
    getModuleById(id) {
        //get module by id
        for (let module of this.#modules) {
            if (module.id == id) {
                return module;
            }
        }
        return null;
    }

    // methods private
    #getModuleSelection() {
        // Report missing host support for callers that construct a standalone runtime.
        if (!this.#moduleSelection) throw new Error("The host did not provide module selection.");
        return this.#moduleSelection;
    }

    async #disposeControllerScopes() {
        // detach ownership first so repeated cleanup cannot dispose the same Module scope twice
        for (const module of [...this.#modules].reverse()) {
            const moduleScope = this.#controllerScopes.get(module.id);
            if (!moduleScope) continue;
            this.#controllerScopes.delete(module.id);
            try {
                await moduleScope.dispose();
            } catch {
                this.#logger.error("Modules: scope disposal failed", {moduleId: module.id});
            }
        }
    }
}

