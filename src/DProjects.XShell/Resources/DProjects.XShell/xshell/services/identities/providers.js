import {isSlug} from "../../utils/slugs.js";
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
    // Keep registrations independent even when their implementation is shared.
    const providers = new Map();
    for (const [id, definition] of Object.entries(options.providers ?? {})) {
        if (!isSlug(id) || !hasOnlyIdentityFields(definition, Object.keys(registration.properties)) ||
            typeof definition.label !== "string" || !definition.label.trim() ||
            typeof definition.implementation !== "string" || !definition.implementation.trim() ||
            (Object.hasOwn(definition, "description") && typeof definition.description !== "string") ||
            (Object.hasOwn(definition, "icon") && (typeof definition.icon !== "string" || !definition.icon.trim()))) {
            throw new TypeError("Invalid Identity Provider registration.");
        }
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
                if (typeof Implementation !== "function" || !Implementation.prototype ||
                    !Implementation.optionsSchema || typeof Implementation.optionsSchema !== "object" || Array.isArray(Implementation.optionsSchema)) {
                    throw new TypeError(`Invalid Identity Provider implementation '${id}'.`);
                }
                try {
                    if (!dependencies.jsonValidator.validate(settings, Implementation.optionsSchema).valid) throw new Error();
                } catch { throw new TypeError(`Invalid options for Identity Provider '${id}'.`); }
                let instance;
                try { instance = new Implementation(dependencies.services, structuredClone(settings)); }
                catch { throw new Error(`Unable to initialize Identity Provider '${id}'.`); }
                if (typeof instance.create !== "function" || typeof instance.manage !== "function" ||
                    (instance.remove !== undefined && typeof instance.remove !== "function")) {
                    throw new TypeError(`Invalid Identity Provider implementation '${id}'.`);
                }
                return instance;
            })()});
    }
    return providers;
}
