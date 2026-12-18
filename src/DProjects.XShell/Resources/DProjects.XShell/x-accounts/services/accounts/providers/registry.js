import {checkAccountProvider, hasOnlyAccountFields} from "../metadata.js";
import {accountsError} from "../protocol.js";
import {isJsonValue} from "../resources/protocol.js";
import ManualAccountProvider from "./manual.js";
import normalizeRealm from "../connections/realm.js";

const text = {type:"string", pattern:"\\S"};
export const optionsSchema = {type:"object", additionalProperties:false, properties:{
    providers:{type:"object", propertyNames:{pattern:"^[a-z0-9]+(?:-[a-z0-9]+)*$(?![\\s\\S])", not:{const:"manual"}}, additionalProperties:{
        type:"object", additionalProperties:false, required:["label", "implementation"],
        properties:{label:text, description:{type:"string"}, icon:text, implementation:text, options:{type:"object"},
            page:{type:"string", pattern:"^page:[^:\\s]+:/[^?#\\s]+$(?![\\s\\S])"}}
    }}
}};

const manual = {id:"manual", label:"Manual", description:"Create and edit an Account using explicit values."};

export function resolveProviders(options, resolver, validator) {
    // Resolve effective registration references through the selected application's resolver.
    if (!isJsonValue(options) || !validator?.validate(options, optionsSchema).valid) throw new TypeError("Invalid Account Provider registration.");
    return Object.entries(options.providers ?? {}).map(([id, definition]) => {
        const {implementation, options = {}, ...metadata} = definition;
        const asset = resolver.resolve(implementation.startsWith("esm:") ? implementation : "esm:" + implementation);
        const url = asset?.url ? new URL(asset.url, location.href).href : null;
        return {id, ...metadata, url, options:structuredClone(options)};
    });
}

export function providerInfo(registrations) {
    return [structuredClone(manual), ...registrations.map(({id, label, description, icon, page}) =>
        ({id, label, ...(description !== undefined && {description}), ...(icon !== undefined && {icon}), ...(page !== undefined && {page})}))];
}

export function workerProviders(registrations, {frameworkUrl, development}) {
    // Admit only resolved same-origin module assets within the selected application mount.
    if (!Array.isArray(registrations) || !isJsonValue(registrations)) throw new TypeError("Invalid Account Provider registrations.");
    const root = new URL("../../", frameworkUrl);
    const deployment = Object.freeze({baseUrl:new URL("../", root).href, development});
    const providers = new Map([["manual", () => new ManualAccountProvider()]]);
    let dependencies;
    for (const registration of registrations) {
        if (!hasOnlyAccountFields(registration, ["id", "label", "description", "icon", "options", "url"])) throw new TypeError("Invalid Account Provider registration.");
        const id = checkAccountProvider(registration.id);
        if (providers.has(id)) throw new TypeError("Duplicate Account Provider registration.");
        if (registration.url === null) {
            providers.set(id, () => { throw accountsError("account-provider-unavailable", "Account Provider asset could not be resolved."); });
            continue;
        }
        const url = new URL(registration.url);
        const path = url.pathname.slice(root.pathname.length);
        const generation = /^[^/]+\/\d+\.\d+\.\d+\.(dev|[a-f0-9]{64})\/.+$/u.exec(path);
        if (url.origin !== root.origin || !url.pathname.startsWith(root.pathname) || url.search || url.hash ||
            url.username || url.password || !generation || (generation[1] === "dev") !== development) {
            throw new TypeError("Invalid Account Provider asset.");
        }
        let loaded;
        providers.set(id, () => loaded ??= (async () => {
            // Providers run in the worker and receive only worker-compatible dependencies.
            dependencies ??= import(new URL("services/json-validator.js", frameworkUrl)).then(({default:Validator}) => {
                const validator = new Validator();
                const dependencies = new Map([["jsonValidator", validator], ["normalizeRealm", normalizeRealm], ["deployment", deployment]]);
                return Object.freeze({has:id => dependencies.has(id), resolve(id) {
                    if (!dependencies.has(id)) throw new Error("Account Provider dependency is unavailable in the worker.");
                    return dependencies.get(id);
                }});
            });
            try {
                const [{default:Implementation}, services] = await Promise.all([import(url.href), dependencies]);
                const schema = Implementation?.optionsSchema;
                if (!schema || !services.resolve("jsonValidator").validate(registration.options, schema).valid) throw new Error();
                const instance = new Implementation(services, structuredClone(registration.options));
                if (typeof instance.create !== "function" || typeof instance.manage !== "function") throw new Error();
                return instance;
            } catch { throw accountsError("account-provider-unavailable", "Account Provider could not be loaded or configured."); }
        })());
    }
    return providers;
}
