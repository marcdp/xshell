import Bus from "./services/bus.js";
import Contracts from "./services/contracts.js";
import Loader from "./services/loader.js";
import Page from "./page.js";
import Resolver from "./services/resolver.js";
import Runtime from "./services/runtime.js";
import Services from "./services.js";
import { createXPageClass } from "./x-page.js";
import JsonValidator from "./services/json-validator.js";
import {initializeProfile} from "./services/profile-startup.js";
import {DEFAULT_PROFILE} from "./utils/profile-id.js";
import {lastActiveProfileKey} from "./utils/storage-names.js";

// Host/runtime startup compatibility, independent of the application configuration.
export const profileStartupVersion = 1;

// class
export default class XShell {

    //fields
    _config = null;
    _bus = null;
    _runtime = null;
    _resolver = null;
    _loader = null;
    _contracts = null;
    _services = null;
    _servicesInitialized = false;
    
    //ctor
    constructor() {}

    //methods
    async init(config, timings, startupOptions) {
        // Reject legacy Backup against the destination's effective composition before loading services.
        let { moduleSelection, profileStartup } = startupOptions ?? {};
        if (Object.hasOwn(config.modules ?? {}, "x-backup") || config.xshell?.services?.backup?.contract === "backup") {
            const basePath = config.app.basePath ?? "";
            profileStartup ??= await initializeProfile(basePath);
            if (profileStartup.profile.id !== DEFAULT_PROFILE) {
                throw new Error(`The legacy x-backup module only supports the default profile. Remove x-backup from this application's modules, or clear '${profileStartup.key}' in this site's Session Storage and '${lastActiveProfileKey(basePath)}' in Local Storage and reload to use Default.`);
            }
        }
        this._servicesInitialized = false;
        // config
        this._config = config;        
        // bus
        this._bus = new Bus({
        }, {});
        // runtime
        this._runtime = new Runtime({ bus: this._bus, timings });
        // resolved
        this._resolver = new Resolver( { 
            config: config 
        }, {});
        // loader
        this._loader = new Loader({ 
            bus: this._bus, 
            resolver: this._resolver,
            services: new Proxy(Object.create(null), {
                get: (target, prop) => {
                    // Resolve registered services on demand
                    if (typeof prop !== "string") return undefined;
                    if (!this._services) throw new Error(`Cannot resolve service '${prop}' before Services initialization`);
                    return this._services.resolve(prop);
                }
            })
        }, {
            appBasePath: config.app.basePath,
            xshellAssetsPath: config.xshell.assets.path,
            componentLazy: config.xshell.ui.components.lazy
        });
        // validate
        await this.validateConfig(config);
        // contracts
        this._contracts = new Contracts( { config: config, loader: this._loader }, { 
            xshellAssetsPath: config.xshell.assets.path,
            xshellFiles: config.xshell.files
        });
        // services
        this._services = new Services( {
            config, 
            loader: this._loader, 
            contracts: this._contracts,
            resolver: this._resolver
        } );
        // compose contracts list in memory from modules             
        await this._contracts.init();
        // services
        this._services.register("document", window.document, {});
        this._services.register("bus", this._bus, { contractItem: this._contracts.getContractItemById("bus")});
        this._services.register("config", this._config, { contractItem: this._contracts.getContractItemById("config")});
        this._services.register("loader", this._loader, { contractItem: this._contracts.getContractItemById("loader")});
        this._services.register("resolver", this._resolver, { contractItem: this._contracts.getContractItemById("resolver")});
        this._services.register("contracts", this._contracts, { contractItem: this._contracts.getContractItemById("contracts")});
        this._services.register("services", this._services, { contractItem: this._contracts.getContractItemById("services")});
        // Inject host runtime context and capabilities through the root registry, not the frozen configuration.
        if (profileStartup) this._services.register("profileStartup", profileStartup);
        if (moduleSelection) this._services.register("moduleSelection", moduleSelection);
        this._services.register("runtime", this._runtime, { contractItem: this._contracts.getContractItemById("runtime")});
        await this._services.init();
        // Establish immutable profile admission before logging or any module controller can use persistent storage.
        const profiles = await this._services.initialize("profiles");
        this._services.addDisposable(profiles);
        if (profileStartup && profiles.current.id !== profileStartup.profile.id) {
            throw new Error("The runtime Profiles Service did not use the profile admitted by bootstrap.");
        }
        // Start Profile-scoped mutation notifications before application controllers subscribe.
        if (this._services.has("identities")) this._services.resolve("identities");
        // Initialize logging before module controllers can consume it.
        await this._services.initialize("logger");
        this._servicesInitialized = true;
        // Construct and validate Areas before module controllers execute
        const areas = this._services.resolve("areas");
        // Resolve Menus early so global menus are available to module controllers.
        this._services.resolve("menus");
        // Resolve and initialize Modules and their controllers
        await this._services.initialize("modules");
        // Contextualize menus after source registration, then derive Area homes before Navigation.
        const menus = await this._services.initialize("menus");
        areas.init({ menus });
        // initialize XPage custom element
        const services = this._services;
        const XPage = createXPageClass({
            get config() { return services.resolve("config"); },
            get loader() { return services.resolve("loader"); },
            get bus() { return services.resolve("bus"); },
            get logger() { return services.resolve("logger"); },
            get navigation() { return services.resolve("navigation"); },
            get areas() { return services.resolve("areas"); },
            get menus() { return services.resolve("menus"); },
            get modules() { return services.resolve("modules"); }
        });
        customElements.define("x-page", XPage);
        // initialize the declaratively registered Navigation service
        await this._services.initialize("navigation");
        // Start application shortcut handling after the effective Area is known.
        if (this._services.has("shortcuts")) {
            this._services.addDisposable(await this._services.initialize("shortcuts"));
        }
        
    }   
    async validateConfig(config) {
        // validate
        const configSchema = await this._loader.load("schema:config");
        const result = new JsonValidator().validate(config, configSchema);
        if (!result.valid) {
            console.error(`Invalid config:`, result.errors);
            const detail = result.errors.find(error => error.instanceLocation && error.error) ?? result.errors[0];
            const location = detail?.instanceLocation ?? "#";
            const message = detail?.error ?? "Schema validation failed.";
            throw new Error(`Invalid config at '${location}': ${message}`, { cause: result.errors });
        }
    }

}
