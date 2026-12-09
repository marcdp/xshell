
// class
export default class Resolver {

    // options schema
    static optionsSchema = {
        type: "object",
        properties: {
        },
        additionalProperties: false
    };


    // fields
    #definitions = [];
    #appBaseUrl;
    #appRootUrl;
    

    // ctor
    constructor( { config }, options) {
        // Compile the configured global resource categories into one deterministic rule list.
        this.#appBaseUrl = new URL(".", config.app.baseUrl).href;
        this.#appRootUrl = new URL("/", this.#appBaseUrl).href;
        for (const [type, patterns] of Object.entries(config.xshell.resolver)) {
            for (const [pattern, definition] of Object.entries(patterns)) this.addDefinition(`${type}:${pattern}`, definition);
        }
        this.#definitions.sort((a, b) => a.resource.localeCompare(b.resource));
    }

    // props
    get registry() {
        // Expose rule metadata without sharing mutable definitions or regular expressions.
        return Object.freeze(this.#definitions.map(({definition}) => Object.freeze({
            resource: definition.resource,
            src: definition.src,
            loader: definition.loader,
            cache: definition.cache,
            cacheMode: definition.cacheMode
        })));
    }

    // methods
    addDefinition(resource, value) {
        // Compile literal text and validated placeholders without exposing regular expression syntax.
        let regexp = "^";
        let index = 0;
        let previousTokenWasPlaceholder = false;
        const placeholders = new Set();
        while (index < resource.length) {
            const literalStart = index;
            while (index < resource.length && resource[index] !== "{" && resource[index] !== "}") index++;
            if (index > literalStart) {
                regexp += resource.substring(literalStart, index).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
                previousTokenWasPlaceholder = false;
            }
            if (index === resource.length) break;
            if (resource[index] === "}") throw new Error(`Invalid resolver pattern '${resource}': unmatched '}'.`);
            if (previousTokenWasPlaceholder) throw new Error(`Invalid resolver pattern '${resource}': adjacent placeholders are not supported.`);

            // Validate each placeholder before compiling its named capture.
            const end = resource.indexOf("}", index + 1);
            if (end === -1) throw new Error(`Invalid resolver pattern '${resource}': unmatched '{'.`);
            const name = resource.substring(index + 1, end);
            if (name.length === 0) throw new Error(`Invalid resolver pattern '${resource}': empty placeholder name.`);
            if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error(`Invalid resolver pattern '${resource}': invalid placeholder name '${name}'.`);
            if (placeholders.has(name)) throw new Error(`Invalid resolver pattern '${resource}': duplicate placeholder '${name}'.`);
            placeholders.add(name);
            regexp += name === "name"
                ? `(?<name>[^/\\\\?#%]+?)`
                : name === "path"
                    ? `(?<path>[^/\\\\?#%]+(?:/[^/\\\\?#%]+)*?)`
                    : `(?<${name}>.+?)`;
            index = end + 1;
            previousTokenWasPlaceholder = true;
        }

        // Snapshot rule metadata independently of the caller and keep the matcher private.
        const definition = this.#snapshotMetadata({...value, resource});
        this.#definitions.push({resource, regexp: new RegExp(regexp + "$"), definition});
    }
    has(resource) {
        // Match the logical value without query or fragment suffixes.
        resource = this.#removeSuffix(resource);
        return this.#definitions.some(definition => this.#matches(resource, definition));
    }
    resolve(resource) {
        // Prefer an exact definition before considering generic patterns.
        resource = this.#removeSuffix(resource);
        for (const rule of this.#definitions) {
            if (rule.resource === resource) return this.#createResult(rule.definition);
        }

        // Resolve generic patterns in the established deterministic precedence order.
        for (let index = this.#definitions.length - 1; index >= 0; index--) {
            const rule = this.#definitions[index];
            const match = resource.match(rule.regexp);
            if (!match || !this.#isSafe(match.groups)) continue;
            return this.#createResult(rule.definition, match.groups);
        }
        console.error(`resolver.resolveDefinition('${resource}'): unable to resolve`);
        return null;
    }

    // methods private
    #snapshotMetadata(value, copies = new WeakMap()) {
        // Copy data records and arrays without dropping primitive values or sharing mutable objects.
        if (typeof value !== "function" && (value === null || typeof value !== "object")) return value;
        if (copies.has(value)) return copies.get(value);
        const prototype = Object.getPrototypeOf(value);
        const isArray = Array.isArray(value);
        const supported = isArray ? Array.isArray(prototype) : typeof value === "object" && (prototype === null ||
            (Object.getPrototypeOf(prototype) === null && Object.getOwnPropertyDescriptor(prototype, "constructor")?.value?.name === "Object"));
        if (!supported) throw new TypeError("Resolver metadata must contain only primitive values, plain objects, and arrays.");
        const copy = isArray ? [] : Object.create(prototype === null ? null : Object.prototype);
        copies.set(value, copy);
        for (const key of Reflect.ownKeys(value)) {
            const descriptor = Object.getOwnPropertyDescriptor(value, key);
            if (!Object.hasOwn(descriptor, "value")) throw new TypeError("Resolver metadata must contain data properties.");
            Object.defineProperty(copy, key, {...descriptor, value: this.#snapshotMetadata(descriptor.value, copies)});
        }
        return Object.freeze(copy);
    }

    #removeSuffix(resource) {
        // Preserve the existing Resolver behavior of removing fragments before queries.
        if (resource.indexOf("#") !== -1) resource = resource.split("#")[0];
        if (resource.indexOf("?") !== -1) resource = resource.split("?")[0];
        return resource;
    }
    #matches(resource, rule) {
        // Apply traversal restrictions after regular expression matching.
        const match = resource.match(rule.regexp);
        return Boolean(match && this.#isSafe(match.groups));
    }
    #isSafe(groups = {}) {
        // Restrict the special name and path placeholders while leaving generic captures compatible.
        return !Object.entries(groups ?? {}).some(([key, value]) => key === "name"
            ? value === "." || value === ".." || /[/\\?#%]/.test(value)
            : key === "path" && (/[\\?#%]/.test(value) || value.split("/").some(segment => !segment || segment === "." || segment === "..")));
    }
    #createResult(definition, groups = null) {
        // Expand only captured placeholders in the original source.
        const {src} = definition;
        const isAbsolute = /^[A-Za-z][A-Za-z0-9+.-]*:/.test(src);
        const source = groups ? src.replace(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (placeholder, key) => groups[key] ?? placeholder) : src;
        if (isAbsolute && !/^(?:https?|file):\/\//i.test(source)) return {definition, url: source, path: null};

        // Preserve trailing literal spaces that the URL parser would otherwise trim.
        const urlSource = source.replace(/ +$/, spaces => "%20".repeat(spaces.length));
        if (isAbsolute) return {definition, url: URL.parse(urlSource)?.href ?? source, path: null};

        // Remove authored leading slashes only. Resolve at the virtual root before applying the application mount.
        const leadingSlashes = src.match(/^\/*/)[0].length;
        const rootedUrl = new URL("./" + urlSource.slice(leadingSlashes), this.#appRootUrl).href;
        return {definition, url: this.#appBaseUrl + rootedUrl.slice(this.#appRootUrl.length), path: source};
    }
};
