import {hasOnlyIdentityFields} from "./metadata.js";

const slug = "^[a-z0-9]+(?:-[a-z0-9]+)*$(?![\\s\\S])";
const text = {type:"string", pattern:"\\S"};
const registration = {type:"object", additionalProperties:false, required:["label", "implementation"], properties:{
    label:text, description:{type:"string"}, icon:text, implementation:text, options:{type:"object"}
}};

export const optionsSchema = {type:"object", additionalProperties:false, properties:{
    providers:{type:"object", propertyNames:{pattern:slug}, additionalProperties:registration}
}};

export function identityProviders(options, dependencies) {
    // Use the same registration schema for Services composition and direct construction.
    const definitions = Object.entries(options.providers ?? {});
    const fields = Object.keys(registration.properties);
    if (definitions.some(([, definition]) => !hasOnlyIdentityFields(definition, fields)) ||
        (options.providers !== undefined && !dependencies.jsonValidator.validate(options, optionsSchema).valid)) {
        throw new TypeError("Invalid Identity Provider registration.");
    }

    // Keep registrations independent even when their implementation is shared.
    const providers = new Map();
    for (const [id, definition] of definitions) {
        const {label, description, icon, implementation} = definition;
        const settings = structuredClone(definition.options ?? {});
        let loaded;
        providers.set(id, {metadata:{id, label, ...(description !== undefined && {description}), ...(icon !== undefined && {icon})},
            load:() => loaded ??= (async () => {
                // Follow the ESM resolver with the normalized contribution URL or resource reference.
                const resource = implementation.startsWith("esm:") ? implementation : "esm:" + implementation;
                let Implementation;
                try { Implementation = await dependencies.loader.load(resource); }
                catch { throw new Error(`Unable to load Identity Provider '${id}'.`); }
                const schema = Implementation?.optionsSchema;
                if (typeof Implementation !== "function" || !schema || typeof schema !== "object" || Array.isArray(schema)) {
                    throw new TypeError(`Invalid Identity Provider implementation '${id}'.`);
                }
                try {
                    if (!dependencies.jsonValidator.validate(settings, schema).valid) throw new Error();
                } catch { throw new TypeError(`Invalid options for Identity Provider '${id}'.`); }
                let instance;
                try { instance = new Implementation(dependencies.services, structuredClone(settings)); }
                catch { throw new Error(`Unable to initialize Identity Provider '${id}'.`); }
                if (typeof instance.create !== "function" || typeof instance.manage !== "function") {
                    throw new TypeError(`Invalid Identity Provider implementation '${id}'.`);
                }
                return instance;
            })()});
    }
    return providers;
}
