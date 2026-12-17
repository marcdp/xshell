import Page, { pageUnloaded } from "../page.js"
import JsonValidator from "../services/json-validator.js"
import { processStyle } from "../utils/style.js";
import { deepFreeze } from "../utils/object.js";
import { moduleResourcePath } from "../utils/urls.js";


// utils
function camelToKebab(str) {
    // convert camelCase to kebab-case
    return str.replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase();                      
}
function throwCleanupErrors(errors, message) {
    // preserve one cleanup failure and aggregate independent lifecycle failures
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) throw new AggregateError(errors, message);
}
function areDeclarativeValuesEqual(left, right) {
    // compare declarative values by structure and value
    if (left === right) {
        return true;
    }
    if (left === null || right === null || typeof(left) !== "object" || typeof(right) !== "object") {
        return false;
    }
    if (Array.isArray(left) || Array.isArray(right)) {
        if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) {
            return false;
        }
        return left.every((value, index) => areDeclarativeValuesEqual(value, right[index]));
    }
    if (!isPlainObject(left) || !isPlainObject(right)) {
        return false;
    }
    const leftKeys = Object.keys(left);
    const rightKeys = Object.keys(right);
    if (leftKeys.length !== rightKeys.length) {
        return false;
    }
    return leftKeys.every(key => Object.prototype.hasOwnProperty.call(right, key) && areDeclarativeValuesEqual(left[key], right[key]));
}
function createStateSkeleton(src, definition) {
    // build state with contract defaults as the canonical values for public properties
    const stateSkeleton = {};
    const properties = definition.contract?.properties || {};
    const state = definition.state || {};
    const name = definition.meta?.name || src;
    for (const [propName, property] of Object.entries(properties)) {
        if (property.state === true) {
            stateSkeleton[propName] = property.default;
        }
    }
    for (const [stateName, value] of Object.entries(state)) {
        const property = properties[stateName];
        if (!property) {
            stateSkeleton[stateName] = value;
            continue;
        }
        if (property.state !== true) {
            throw new Error(`Page '${name}' declares public property '${stateName}' in implementation.state, but the definition.contract property is not state-backed.`);
        }
        if (!areDeclarativeValuesEqual(property.default, value)) {
            throw new Error(`Page '${name}' declares different defaults for public property '${stateName}' in definition.contract.properties and implementation.state.`);
        }
    }
    return stateSkeleton;
}
function isPlainObject(value) {
    // check that a value is a JSON-style plain object
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
}
function escapeCssString(value) {
    return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\A ");
}
function validateSlots(slots, pageName) {
    for (const slotName of slots) {
        const displayName = slotName || "(default)";
        throw new Error(`Page '${pageName}' template declares slot '${displayName}', but pages cannot declare slots.`);
    }
}
function validateQueryProperties(definition, pageName) {
    // validate Page-specific query metadata
    const supportedTypes = new Set(["string", "number", "integer", "boolean"]);
    const jsonTypes = new Set(["object", "array", "any"]);
    for (const [propertyName, property] of Object.entries(definition.contract.properties || {})) {
        if (typeof(property.queryParser) !== "undefined") {
            if (property.query !== true) {
                throw new Error(`Page property '${propertyName}' declares queryParser but does not declare query:true.`);
            }
            if (property.state !== true) {
                throw new Error(`Page property '${propertyName}' declares queryParser but is not state-backed.`);
            }
            if (property.queryParser !== "json") {
                throw new Error(`Page property '${propertyName}' declares unsupported queryParser '${property.queryParser}'.`);
            }
            if (!jsonTypes.has(property.type)) {
                throw new Error(`Page property '${propertyName}' declares queryParser:'json' with unsupported type '${property.type}'.`);
            }
            continue;
        }
        if (property.query !== true) {
            continue;
        }
        if (property.state !== true) {
            throw new Error(`Page property '${propertyName}' declares query:true but is not state-backed.`);
        }
        if (!supportedTypes.has(property.type)) {
            throw new Error(`Page property '${propertyName}' declares query:true with unsupported type '${property.type}'.`);
        }
    }
}
function parseQueryPropertyValue(propertyName, property, value) {
    // convert one query-string value according to its contract type
    if (property.queryParser === "json") {
        let parsed;
        try {
            parsed = JSON.parse(value);
        } catch {
            throw new Error(`Page property '${propertyName}' has an invalid JSON query value.`);
        }
        if (!matchesJsonQueryType(property.type, parsed)) {
            throw new Error(`Page property '${propertyName}' has a JSON query value that does not match type '${property.type}'.`);
        }
        return parsed;
    }
    switch (property.type) {
        case "string":
            return value;
        case "number": {
            if (value.trim() === "") {
                throw new Error(`Page property '${propertyName}' has an invalid number query value.`);
            }
            const parsed = Number(value);
            if (!Number.isFinite(parsed)) {
                throw new Error(`Page property '${propertyName}' has an invalid number query value.`);
            }
            return parsed;
        }
        case "integer": {
            if (value.trim() === "") {
                throw new Error(`Page property '${propertyName}' has an invalid integer query value.`);
            }
            const parsed = Number(value);
            if (!Number.isInteger(parsed)) {
                throw new Error(`Page property '${propertyName}' has an invalid integer query value.`);
            }
            return parsed;
        }
        case "boolean": {
            switch (value.toLowerCase()) {
                case "true":
                case "1":
                    return true;
                case "false":
                case "0":
                    return false;
                default:
                    throw new Error(`Page property '${propertyName}' has an invalid boolean query value.`);
            }
        }
        default:
            throw new Error(`Page property '${propertyName}' declares query:true with unsupported type '${property.type}'.`);
    }
}
async function validatePage(src, definition, context) {
    // validate
    const componentSchema = await context.services.loader.load("schema:page");
    const definitionObject = Object.fromEntries(Object.entries(definition).map(([key, value]) => [key, typeof value === "function" ? {} : value]));
    const result = new JsonValidator().validate(definitionObject, componentSchema);
    if (!result.valid) {
        throw new Error(`Invalid component: ${src}`, { cause: result.errors });
    }
}
function serializeQueryPropertyValue(propertyName, property, value) {
    // serialize one reflected query value according to its contract type
    if (property.queryParser === "json") {
        if (!matchesJsonQueryType(property.type, value)) {
            throw new Error(`Page property '${propertyName}' has a value that does not match query type '${property.type}'.`);
        }
        if (!isJsonValue(value)) {
            throw new Error(`Page property '${propertyName}' has a value that cannot be serialized losslessly as JSON.`);
        }
        return JSON.stringify(value);
    }
    if (value === null || typeof(value) === "undefined") {
        return null;
    }
    switch (property.type) {
        case "string":
            if (typeof(value) !== "string") {
                throw new Error(`Page property '${propertyName}' has an invalid string query value.`);
            }
            return value;
        case "number":
            if (typeof(value) !== "number" || !Number.isFinite(value)) {
                throw new Error(`Page property '${propertyName}' has an invalid number query value.`);
            }
            return String(value);
        case "integer":
            if (typeof(value) !== "number" || !Number.isInteger(value)) {
                throw new Error(`Page property '${propertyName}' has an invalid integer query value.`);
            }
            return String(value);
        case "boolean":
            if (typeof(value) !== "boolean") {
                throw new Error(`Page property '${propertyName}' has an invalid boolean query value.`);
            }
            return value ? "true" : "false";
        default:
            throw new Error(`Page property '${propertyName}' declares query:true with unsupported type '${property.type}'.`);
    }
}
function matchesJsonQueryType(type, value) {
    return type === "any"
        || type === "array" && Array.isArray(value)
        || type === "object" && value !== null && !Array.isArray(value) && isPlainObject(value);
}
function isJsonValue(value, ancestors = new Set()) {
    // accept only values represented by JSON.stringify without omission or coercion
    if (value === null || typeof(value) === "string" || typeof(value) === "boolean") {
        return true;
    }
    if (typeof(value) === "number") {
        return Number.isFinite(value);
    }
    if (typeof(value) !== "object" || ancestors.has(value)) {
        return false;
    }
    ancestors.add(value);
    let valid;
    if (Array.isArray(value)) {
        const keys = Object.keys(value);
        valid = keys.length === value.length
            && keys.every((key, index) => key === String(index))
            && value.every(item => isJsonValue(item, ancestors));
    } else if (isPlainObject(value)) {
        valid = Reflect.ownKeys(value).length === Object.keys(value).length
            && Object.values(value).every(item => isJsonValue(item, ancestors));
    } else {
        valid = false;
    }
    ancestors.delete(value);
    return valid;
}
function getPageQueryParams(src) {
    // parse query parameters from the Page source without using browser location
    const queryStart = src.indexOf("?");
    if (queryStart < 0) {
        return new URLSearchParams();
    }
    const fragmentStart = src.indexOf("#", queryStart);
    const query = src.slice(queryStart + 1, fragmentStart < 0 ? undefined : fragmentStart);
    return new URLSearchParams(query);
}


// create page class from js implementation
export async function createPageClassFromJsDefinition(src, context, definition) {
    // defaults
    const moduleId = context.resourceDefinition.moduleId;
    const moduleConfig = context.services.config.modules[moduleId];
    if (!definition.contract) definition.contract = {};
    if (!definition.contract.properties) definition.contract.properties = {};
    if (!definition.contract.events) definition.contract.events = {};
    if (!definition.contract.slots) definition.contract.slots = {};
    if (!definition.contract.methods) definition.contract.methods = {};
    if (!definition.meta) definition.meta = {};
    if (!definition.meta.stateEngine) definition.meta.stateEngine = moduleConfig.defaults.page.stateEngine;
    if (!definition.meta.renderEngine) definition.meta.renderEngine = moduleConfig.defaults.page.renderEngine;
    if (!definition.dependencies) definition.dependencies = {};
    if (!definition.state) definition.state = {};
    if (!definition.style) definition.style = "";
    if (!definition.template) definition.template = "";
    if (!definition.controller) definition.controller = () => ({});
    // freeze implementation and contract
    definition = deepFreeze(definition);
    // Reuse the injected logger and keep diagnostic identity independent of the Page's URL and query.
    const logger = context.services.logger;
    const pageId = typeof definition.meta.id === "string" && /^[\w.-]+$/.test(definition.meta.id) ? definition.meta.id : undefined;
    // Use the canonical module-qualified path even when navigation loaded the Page via an asset path.
    const identity = moduleResourcePath(context.resourcePath, context.resourceDefinition.modulePath) ?? definition.meta.id;
    const consumer = identity ? Object.freeze({type: "page", id: `${moduleId}:${identity}`}) : undefined;
    try {
        validateQueryProperties(definition, definition.meta?.name || src);
        await validatePage(src, definition, context);
    } catch (error) {
        logger.error("Pages: contract validation failed", {pageId, moduleId});
        throw error;
    }
    // process definition CSS before Page scoping and instance construction
    const style = definition.style ? await processStyle({ src, context, css: definition.style }) : "";
    // state skeleton
    const stateSkeleton = createStateSkeleton(src, definition);
    const queryProperties = [];
    let contextProperties = []; 
    for (const [propName, property] of Object.entries(definition.contract.properties)) {
        if (property.query === true) {
            queryProperties.push({ name: propName, property });
        }
        if (property.context === true) {
            contextProperties.push({ name: propName, property });
        }
    }
    // state engine
    const stateEngineFactoryCreator = await context.services.loader.load("state-engine:" + definition.meta.stateEngine);
    const stateEngineFactory = new stateEngineFactoryCreator(stateSkeleton, context);
    // render engine
    const renderEngineFactoryCreator = await context.services.loader.load("render-engine:" + definition.meta.renderEngine);
    const renderContext = {
        resourceName: context.resourceName,
        resourcePath: context.resourcePath,
        resourceDefinition: context.resourceDefinition,
        appBasePath: context.appBasePath,
        componentLazy: context.componentLazy,
        get i18n() {return context.services.i18n;},
        get navigationMode() {return context.services.navigation.mode;}
    };
    const renderEngineFactory = new renderEngineFactoryCreator(definition.template, renderContext, definition.templateRenderer);
    // validate compiled template slots through the render-engine factory contract
    try {
        validateSlots(renderEngineFactory.slots, definition.meta?.name || "unknown");
    } catch (error) {
        logger.error("Pages: contract validation failed", {pageId, moduleId});
        throw error;
    }
    // load render engine dependencies
    if (renderEngineFactory.dependencies.length) {
        await context.services.loader.load(renderEngineFactory.dependencies);
    }    
    // load page dependencies
    let dependencies = {};
    if (definition.dependencies && Object.keys(definition.dependencies).length) {
        dependencies = await context.services.loader.load(definition.dependencies);
    }
    // init 
    await renderEngineFactory.init();
    // definition context
    const definitionContext = context;
    // returns a class that extends base class Page
    const PageClass = class extends Page {
        // vars
        #controller = null;
        _state = null;
        _stateChanges = [];
        _renderEngine = null;
        _renderPending = false;
        _styleSheets = [];
        _servicesScope = null;
        _initializingQuery = true;
        _postRenderPending = [];
        // ctor
        constructor({ src, context, bus, navigation }) {
            super({ src, context, bus, navigation });
            const self = this;
            // create this Page's independent direct child of the application root scope
            const rootServices = definitionContext.services.services;
            this._servicesScope = rootServices.beginScope({context: {
                invokeController(command, ...params) { return self.#controller[command]?.(...params); }
            }});
            let stage = "construction";
            try {
            // meta
            this.label = definition.meta.title || "";
            this.description = definition.meta.description || "";
            this.icon = definition.meta.icon || "";
            // state
            this._state = stateEngineFactory.create({
                stateChange(prop, oldValue, newValue) {
                    // state changed
                    self.stateChange(prop, oldValue, newValue);
                }, invalidate(path) {
                    // invalidate
                    self.invalidate(path);
                }
            });
            // query-string initialization
            if (queryProperties.length) {
                const queryParams = getPageQueryParams(src);
                for (const { name, property } of queryProperties) {
                    const queryName = camelToKebab(name);
                    if (queryParams.has(queryName)) {
                        self._state[name] = parseQueryPropertyValue(name, property, queryParams.get(queryName));
                    }
                }
            }
            // contextProperties
            if (contextProperties.length) {
                for (const { name, property } of contextProperties) {
                    if (typeof context[name] != "undefined") {
                        self._state[name] = context[name];
                    }
                }
            }
            this._initializingQuery = false;
            // services provider
            const servicesProvider = new Proxy({}, {
                get: (obj, prop) => {
                    if (prop == "definition") {
                        // page definition
                        return definition;
                    } else if (prop == "state") {
                        // state
                        return self._state;
                    } else if (prop == "context") {
                        // context
                        return self.context;
                    } else if (prop == "page") {
                        // get current page
                        return self;
                    } else if (prop == "dependencies") {
                        // get dependencies
                        return dependencies;
                    } else if (prop == "query") {
                        // get query
                        return getPageQueryParams(self.src);
                    } else if (prop == "postRender") {
                        // queue a controller method for execution after the next render
                        return (methodName, ...args) => {
                            self._postRenderPending.push({ methodName, args: [...args] });
                        };
                    } else if (prop == "moduleInstance") {
                        // Resolve the owning Module from the loader's services.
                        return definitionContext.services.modules.getModuleById(moduleId);
                    } else if (prop == "moduleController") {
                        // Navigation context contains Page inputs.
                        return definitionContext.services.modules.getModuleById(moduleId).controller;
                    } else if (prop == "services") {
                        // expose this Page's owning Services scope
                        return self._servicesScope;
                    } else if (typeof prop === "symbol") {
                        // symbols are not handled, return undefined
                        return undefined;
                    } else {
                        // resolve ordinary services through this Page's scope
                        return self._servicesScope.resolve(prop, consumer);
                    }
                }
            });            
            // controller
            stage = "controller initialization";
            this.#controller = definition.controller(servicesProvider) ?? {};
            // validate public contract methods
            for (const methodName of Object.keys(definition.contract.methods ?? {})) {
                const method = this.#controller[methodName];
                if (typeof(method) !== "function") {
                    throw new Error(`Page '${definition.meta.id}' declares public method '${methodName}' in definition.contract.methods but controller.${methodName} is not a function.`);
                }
            }
            logger.trace("Pages: controller initialized", {pageId, moduleId});
            } catch (error) {
                // initiate asynchronous cleanup while preserving synchronous constructor behavior
                const scope = this._servicesScope;
                this._servicesScope = null;
                scope.dispose().catch(() => {
                    logger.error("Pages: scope disposal failed", {pageId, moduleId, stage: "construction"});
                });
                logger.error("Pages: lifecycle operation failed", {pageId, moduleId, stage});
                throw error;
            }
            logger.trace("Pages: instance constructed", {pageId, moduleId});
        }
        // props
        static get definition() {return definition;}

        hasCommand(command) {
            // Let Page hosts check for an optional handler without exposing the controller.
            return typeof this.#controller?.[command] === "function";
        }

        async onCommand(command, params = {}) {
            // Dispatch Page lifecycle and public commands with the controller as their receiver.
            const handler = this.#controller[command];
            if (typeof handler === "function") return await handler.call(this.#controller, params);
        }

        // mount/unmount
        async mount({ host }) {
            if (this[pageUnloaded]) return;
            // style
            const cssPageSelector = `${host.nodeName.toLowerCase()}[src="${escapeCssString(host.getAttribute("src"))}"]`;
            if (style) {
                const cssStyleSheet = new CSSStyleSheet();
                cssStyleSheet.replaceSync(`@scope (${cssPageSelector}) {${style};}`);
                this._styleSheets.push(cssStyleSheet);        
            }
            host.getRootNode().adoptedStyleSheets = [...host.getRootNode().adoptedStyleSheets,...this._styleSheets];
            // render engine
            this._renderEngine = renderEngineFactory.create({ host, state: this._state, handler:(command, ...params) => {
                this.#controller[command](...params);
            }, invalidate: () => { 
                this.invalidate(); 
            } })
            this._renderEngine.mount();
            // mount
            await super.mount({ host });
            // invalidate
            this.invalidate();
        }
        async unmount() {
            if (this[pageUnloaded]) return;
            // detach this mount's resources immediately
            const renderEngine = this._renderEngine;
            const styleSheets = this._styleSheets;
            // capture the current render engine and style sheets for cleanup after unmount
            this._renderEngine = null;
            this._styleSheets = [];
            this._renderPending = false;
            // remove this mount's style sheets from the host's adopted style sheets
            if (styleSheets.length && this.host) {
                const rootNode = this.host.getRootNode();
                if (rootNode && rootNode.adoptedStyleSheets) {
                    rootNode.adoptedStyleSheets = rootNode.adoptedStyleSheets.filter(stylesheet => !styleSheets.includes(stylesheet));
                }
            }
            // controller may be async
            await super.unmount();
            // clean only resources captured from this mount
            if (renderEngine) {
                renderEngine.unmount();
            }
        }
        async unload() {
            if (this[pageUnloaded]) return;
            const errors = [];
            let result;

            // invoke controller unload before releasing existing runtime resources
            try {
                result = await super.unload();
            } catch (error) {
                errors.push(error);
            }

            // perform the existing Page cleanup even when controller unload fails
            const renderEngine = this._renderEngine;
            this._renderEngine = null;
            if (renderEngine) {
                try {
                    renderEngine.unmount();
                } catch (error) {
                    errors.push(error);
                }
            }
            this._renderPending = false;
            this._styleSheets = [];
            this._stateChanges = [];
            if (errors.length) {
                logger.error("Pages: lifecycle operation failed", {pageId, moduleId, stage: "unload"});
            }

            // dispose the owner scope and its transient helpers after existing cleanup
            const servicesScope = this._servicesScope;
            try {
                if (servicesScope) await servicesScope.dispose();
            } catch (error) {
                errors.push(error);
                logger.error("Pages: scope disposal failed", {pageId, moduleId, stage: "unload"});
            } finally {
                this.#controller = null;
                this._servicesScope = null;
            }

            throwCleanupErrors(errors, `Multiple errors occurred while unloading Page '${definition.meta.id ?? src}'.`);
            logger.trace("Pages: unloaded", {pageId, moduleId});
            return result;
        }
        // statechange
        stateChange(prop, oldValue, newValue) {
            // state changed
            this._stateChanges.push({prop, oldValue, newValue});
            const queryProperty = queryProperties.find(item => item.name === prop);
            if (this._initializingQuery || !queryProperty || queryProperty.property.reflect !== true) {
                return;
            }
            const queryValue = areDeclarativeValuesEqual(newValue, queryProperty.property.default)
                ? null
                : serializeQueryPropertyValue(prop, queryProperty.property, newValue);
            this.replaceQuery({ [camelToKebab(prop)]: queryValue });
        }
        // invalidate
        invalidate(path) {
            const renderEngine = this._renderEngine;
            if (!renderEngine) return;
            if (this._renderPending) return;
            this._renderPending = true;
            requestAnimationFrame(() => {
                if (this._renderEngine !== renderEngine) return;
                this.onCommand("stateChange", {changes: this._stateChanges});
                this._stateChanges = [];
                this._renderPending = false;
                renderEngine.render();
                // notify the host after its first completed render
                if (!this._firstRenderReported) {
                    this._firstRenderReported = true;
                    this.host.dispatchEvent(new CustomEvent("first-render", {
                        detail: { page: this }
                    }));
                }
                // post-render callbacks
                while (this._postRenderPending.length > 0) {
                    const pending = this._postRenderPending.shift();
                    const handler = this.#controller[pending.methodName];
                    if (typeof(handler) === "function") {
                        handler.apply(this.#controller, pending.args);
                    }
                }
            });
        }
    };
    // add methods
    for (const methodName of Object.keys(definition.contract.methods)) {
        if (methodName in PageClass.prototype) {
            throw new Error(`Page '${definition.meta.id}' cannot expose public method '${methodName}' because it would overwrite a framework or Page method.`);
        }
        Object.defineProperty(PageClass.prototype, methodName, {
            value: function(...args) {
                return this.onCommand(methodName, ...args);
            },
            enumerable: true,
            configurable: false
        });
    }
    logger.trace("Pages: definition loaded", {pageId, moduleId});
    return PageClass;
}

//export 
export default class LoaderPageJs {
    async load(src, context) {
        // import
        let module = null;
        try {
            module = await import(src);
        } catch (error) {
            try {
                const response = await fetch(src, { cache: "no-store" });
                if (!response.ok) {
                    error.code = response.status;
                    error.message = `Failed to fetch ${src}:`;
                    error.details = await response.text();
                }
            } catch {
                // Network or CORS error
            }
            throw error;
        }
        // proccess
        let definition = module.default;
        // check if its a promise
        if (typeof(definition) === "object" && typeof(definition.then) === "function") {
            definition = await definition;
        }
        // check if its a class
        if (typeof(definition) === "function"  && /^class\s/.test(Function.prototype.toString.call(definition))) {
            return definition;
        }
        // The same module export can be loaded through both module-qualified and asset URLs.
        // Copy the objects that receive defaults before freezing the prepared definition.
        if (definition && isPlainObject(definition)) {
            const { meta, contract } = definition;
            definition = {
                ...definition,
                meta: meta && isPlainObject(meta) ? { ...meta } : meta,
                contract: contract && isPlainObject(contract) ? { ...contract } : contract
            };
        }
        if (!definition.meta) definition.meta = {};
        if (!definition.meta.id) {
            let aux = src.split("?")[0];
            aux = aux.substring(aux.lastIndexOf("/")+1).split(".")[0];
            definition.meta.id = aux;
        }
        // create class implementation
        return await createPageClassFromJsDefinition(src, context, definition);        
    }
};
