import {isSlug} from "./slugs.js";

export function parseConnectionReference(value) {
    const [identity, connection] = parseReference(value, "identity");
    return connection === undefined ? {identity} : {identity, connection};
}

export function parseAccountConnectionReference(value) {
    const [account, connection] = parseReference(value, "account");
    return connection === undefined ? {account} : {account, connection};
}

function parseReference(value, owner) {
    // Validate the full reference without trimming or interpreting UUID-shaped names as IDs.
    const invalid = () => new TypeError(`Connection reference must be '${owner}-name' or '${owner}-name:connection-name', using lowercase slugs.`);
    if (typeof value !== "string") throw invalid();
    const parts = value.split(":");
    if (parts.length > 2 || !parts.every(isSlug)) throw invalid();
    return parts;
}
