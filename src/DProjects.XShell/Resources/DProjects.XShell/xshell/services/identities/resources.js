import {hasOnlyIdentityFields} from "./metadata.js";
import {accessIdentityResource} from "../vault/vault.js";
import {isResourceMutation, resourceOptionSpecs} from "../vault/protocol.js";
import {prepareFetch} from "../vault/connections/transport.js";

const connectionOptions = Object.freeze({
    "connections.create":[1, ["realm", "authType", "authInfo", "label", "description"]],
    "connections.has":[1], "connections.getInfo":[1], "connections.list":[0],
    "connections.update":[2, ["expectedId", "expectedRevision"]],
    "connections.remove":[1, ["expectedId", "expectedRevision"]]
});

function scopedOptions(options, fields) {
    // Check descriptors before reading or copying fields, including matching owner selectors.
    if (!hasOnlyIdentityFields(options, fields)) throw new TypeError("Invalid Identity resource options; ownership selectors are not allowed.");
    if (Object.hasOwn(options, "interactive") && typeof options.interactive !== "boolean") {
        throw new TypeError("Identity resource interactive must be a boolean.");
    }
    return options;
}

export function identityResources(resolve, database, id, signal, permit, provisioning) {
    let vault;
    const binding = {};
    const invoke = async (method, args, interactive, cancellation = signal) => {
        // Pin the original Service on first use and never resolve it during metadata operations.
        cancellation.throwIfAborted();
        vault ??= resolve();
        provisioning?.check?.();
        const result = await accessIdentityResource(vault, database, method, args, {interactive, signal:cancellation, binding, identityId:id, permit});
        cancellation.throwIfAborted();
        provisioning?.observe(vault);
        return result;
    };

    // Only named methods with explicit option positions and fields can enter Vault.
    const groups = {secrets:{}, keys:{}, certificates:{}, connections:{}};
    for (const [operation, [index, fields = []]] of Object.entries({...resourceOptionSpecs, ...connectionOptions})) {
        if (!permit && isResourceMutation(operation)) continue;
        const [collection, method] = operation.split(".");
        const allowed = [...fields.filter(field => field !== "all" && field !== "interactive"), "interactive", "signal"];
        groups[collection][method] = async (...args) => {
            if (args.length < index || args.length > index + 1) throw new TypeError("Invalid Identity resource arguments.");
            const {interactive = true, signal:caller, ...options} = scopedOptions(args[index] === undefined ? {} : args[index], allowed);
            if (caller !== undefined && !(caller instanceof AbortSignal)) throw new TypeError("Identity resource cancellation requires an AbortSignal.");
            args[index] = {...options, identityId:id};
            const work = invoke(operation, args, interactive, caller ? AbortSignal.any([signal, caller]) : signal);
            return provisioning ? provisioning.track(work) : work;
        };
    }

    // Fetch keeps the native body handoff; tests keep their separate saved and draft envelopes.
    if (!provisioning) groups.connections.fetch = async (...args) => {
        if (args.length < 1 || args.length > 2) throw new TypeError("Invalid Identity Connection Fetch arguments.");
        const network = prepareFetch(args[0], args[1], true);
        return invoke("connections.fetch", [network], network.metadata.interactive);
    };
    if (!provisioning) groups.connections.test = async (...args) => {
        if (args.length < 1 || args.length > 2) throw new TypeError("Invalid Identity Connection test arguments.");
        const [options, init = {}] = args;
        const definition = scopedOptions(options, ["name", "url", "expectedId", "expectedRevision", "realm", "authType", "authInfo"]);
        const {interactive = true, signal:caller} = scopedOptions(init, ["interactive", "signal"]);
        if (caller !== undefined && !(caller instanceof AbortSignal)) throw new TypeError("Connection test cancellation requires an AbortSignal.");
        return invoke("connections.test", [{...definition, identityId:id}], interactive, caller ? AbortSignal.any([signal, caller]) : signal);
    };
    for (const group of Object.values(groups)) Object.freeze(group);
    return groups;
}
