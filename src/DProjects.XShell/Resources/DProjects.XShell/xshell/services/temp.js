const providerName = "^(?!(?:__proto__|prototype|constructor)$)[A-Za-z0-9_-]{1,128}$(?![\\s\\S])";
const validName = new RegExp(providerName);
const referencePattern = /^(temp:\/(?!\/)[^\\?#]+)(?:\?([^#]*))?(#.*)?$/u;
const builtinImplementation = "/providers/temp-http.js";

// class
export default class Temp {

    // options schema
    static optionsSchema = {
        type: "object",
        required: ["default", "providers"],
        properties: {
            default: {type: "string", pattern: providerName},
            providers: {
                type: "object",
                propertyNames: {pattern: providerName},
                additionalProperties: {
                    type: "object",
                    required: ["implementation"],
                    properties: {
                        implementation: {type: "string", pattern: "^(?:esm:)?[^\\s]+$(?![\\s\\S])", not: {const: "esm:"}},
                        options: {type: "object"}
                    },
                    additionalProperties: false
                }
            }
        },
        additionalProperties: false
    };

    // fields
    #dependencies;
    #default;
    #registrations;
    #providers = new Map();

    // ctor
    constructor(dependencies, options) {
        // Validate registrations without resolving or constructing their providers.
        if (!dependencies.jsonValidator.validate(options, Temp.optionsSchema).valid)
            throw new TypeError("Invalid Temp provider configuration.");
        this.#dependencies = dependencies;
        this.#default = options.default;
        this.#registrations = new Map(Object.entries(structuredClone(options.providers)));
        if (this.#registrations.size > 0 && !this.#registrations.has(this.#default))
            throw new Error("The configured default Temp provider is not registered.");
    }

    // methods
    async upload(files, onProgress, options = {}) {
        // Share provider resolution across a batch while keeping each file's result independent.
        if (files instanceof File) files = [files];
        return await Promise.all([...files].map(async file => {
            try {
                if (!options || typeof options !== "object" || Array.isArray(options)) throw new TypeError("Invalid Temp upload options.");
                const name = Object.hasOwn(options, "provider") ? options.provider : this.#default;
                const provider = await this.#getProvider(name);
                const result = await provider.upload(file, onProgress);
                if (typeof result === "string" && result.startsWith("error: ")) return result;
                const {path, query, fragment, name: existing} = this.#readReference(result);
                if (existing !== undefined) throw new Error("The Temp provider returned an already qualified reference.");
                const separator = query === undefined ? "?" : query ? "&" : "";
                return path + (query === undefined ? "" : "?" + query) + separator + "provider=" + encodeURIComponent(name) + fragment;
            } catch (error) {
                return "error: " + (error?.message ?? String(error));
            }
        }));
    }
    async getAbsoluteUrl(url) {
        // Route existing unqualified references through the original named provider.
        const {path, query, fragment, name} = this.#readReference(url);
        const provider = await this.#getProvider(name ?? "default");
        return await provider.getAbsoluteUrl(path + (query === undefined ? "" : "?" + query) + fragment);
    }

    // methods private
    async #getProvider(name) {
        // Share pending construction by registration and retry after loading or construction fails.
        if (typeof name !== "string" || !validName.test(name)) throw new Error("Invalid Temp provider name.");
        const registration = this.#registrations.get(name);
        if (!registration) {
            if (this.#registrations.size === 0 && name === this.#default)
                throw new Error("Temporary storage has no configured provider.");
            throw new Error("Unknown Temp provider '" + name + "'.");
        }
        let pending = this.#providers.get(name);
        if (!pending) {
            pending = Promise.resolve().then(async () => {
                const {loader, jsonValidator} = this.#dependencies;
                const implementation = registration.implementation === builtinImplementation
                    ? this.#dependencies.config.xshell.assets.path + builtinImplementation : registration.implementation;
                const resource = implementation.startsWith("esm:") ? implementation : "esm:" + implementation;
                const Implementation = await loader.load(resource);
                const schema = Implementation?.optionsSchema;
                if (typeof Implementation !== "function" || !schema || typeof schema !== "object" || Array.isArray(schema))
                    throw new TypeError("Invalid Temp provider implementation '" + name + "'.");
                const options = structuredClone(registration.options ?? {});
                if (!jsonValidator.validate(options, schema).valid) throw new TypeError("Invalid options for Temp provider '" + name + "'.");
                const instance = new Implementation(this.#dependencies, options);
                if (typeof instance.upload !== "function" || typeof instance.getAbsoluteUrl !== "function")
                    throw new TypeError("Invalid Temp provider implementation '" + name + "'.");
                return instance;
            }).catch(error => {
                this.#providers.delete(name);
                throw error;
            });
            this.#providers.set(name, pending);
        }
        return await pending;
    }
    #readReference(url) {
        // Remove only the decoded routing key and preserve the original encoding of all other parameters.
        const match = typeof url === "string" && !/[\u0000-\u0020\u007f]/u.test(url) && referencePattern.exec(url);
        if (!match) throw new Error("Invalid temporary reference.");
        const [, path, query, fragment = ""] = match;
        if (query === undefined) return {path, fragment};
        let name;
        const remaining = [];
        for (const parameter of query.split("&")) {
            const [key, provider] = new URLSearchParams("?" + parameter).entries().next().value ?? [];
            if (key !== "provider") {
                remaining.push(parameter);
                continue;
            }
            if (name !== undefined || !parameter.includes("=")) throw new Error("Invalid or ambiguous Temp provider qualification.");
            if (!validName.test(provider)) throw new Error("Invalid Temp provider name in temporary reference.");
            name = provider;
        }
        return {path, query: remaining.length ? remaining.join("&") : undefined, fragment, name};
    }
}
