import {isSlug} from "./slugs.js";

export function parseConnectionReference(value) {
    // Validate the full reference without trimming or interpreting UUID-shaped names as IDs.
    const invalid = () => new TypeError("Connection reference must be 'identity-name' or 'identity-name:connection-name', using lowercase slugs.");
    if (typeof value !== "string") throw invalid();
    const parts = value.split(":");
    if (parts.length > 2 || !parts.every(isSlug)) throw invalid();
    const [identity, connection] = parts;
    return connection === undefined ? {identity} : {identity, connection};
}
