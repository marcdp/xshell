import {isJsonValue, resourceArguments, resourceOptionSpecs} from "./protocol.js";
import {checkFetchMetadata, prepareFetch} from "../connections/transport.js";
import {hasOnlyAccountFields} from "../metadata.js";
import {checkNamedArguments} from "./records.js";

export function makeAccountHandle(id, getInfo, call, {management, pending, update} = {}) {
    // Bind each facade to this UUID without taking a caller-provided ownership selector.
    const collections = {secrets:{}, keys:{}, certificates:{}, connections:{}};
    for (const [command, spec] of Object.entries(resourceOptionSpecs)) {
        if (spec[2] && !management) continue;
        const [collection, method] = command.split(".");
        collections[collection][method] = async (...input) => {
            const {args, signal, interactive, metadata} = resourceArguments(command, input);
            signal?.throwIfAborted();
            if (method === "update" && !isJsonValue(args[1])) throw new TypeError("Invalid JSON resource input.");
            checkNamedArguments(command, args, metadata);
            return call(command, structuredClone(args), signal, interactive);
        };
    }
    if (!pending) {
        collections.connections.fetch = async (input, init) => {
            const {metadata, connection, handoff, signal} = prepareFetch(input, init);
            checkFetchMetadata(metadata);
            return call("connections.fetch", [metadata, connection], signal, metadata.interactive, handoff);
        };
        collections.connections.test = async (options, init = {}) => {
            if (!isJsonValue(options) || !hasOnlyAccountFields(init, ["signal", "interactive"]) ||
                (Object.hasOwn(init, "signal") && !(init.signal instanceof AbortSignal)) ||
                (Object.hasOwn(init, "interactive") && typeof init.interactive !== "boolean")) throw new TypeError("Invalid Connection test options.");
            init.signal?.throwIfAborted();
            return call("connections.test", [structuredClone(options)], init.signal, init.interactive);
        };
    }
    for (const facade of Object.values(collections)) Object.freeze(facade);
    return Object.freeze({id, getInfo, ...collections, ...(management && !pending && {update})});
}
