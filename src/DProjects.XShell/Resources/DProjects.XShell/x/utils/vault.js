import {displayDate, isPreferenceUuid, ownerLabel} from "./identity.js";

// Mirror the worker policy without importing across independently versioned modules.
export const MIN_PASSWORD_LENGTH = 12;

export function connectionTestDisplay({lastTestedAt, lastTestSucceeded}, formatDate = displayDate) {
    // Present the stored outcome of a test of the saved configuration.
    return {lastTested:formatDate(lastTestedAt), lastTestSucceeded,
        lastTestResult:lastTestSucceeded === true ? "Successful" : lastTestSucceeded === false ? "Failed" : "Not tested"};
}

export function meetsPasswordMinimum(password) {
    // Count Unicode code points without transforming the password or allocating a copy.
    let length = 0;
    for (const character of password) if (++length === MIN_PASSWORD_LENGTH) return true;
    return false;
}

export async function readVaultResource(collection, id, identityId) {
    // Resolve the immutable route ID within its owning scope.
    const record = (await collection.list({identityId})).find(item => item.id === id);
    if (!record) throw new Error("Vault resource not found.");
    return record;
}

export function vaultResourceOptions(record) {
    // Pass the observed identity and revision to the Service's transactional checks.
    return {identityId:record.identityId, expectedId:record.id, expectedRevision:record.revision};
}

export async function vaultIdentityOptions(identities, required = false) {
    // Keep UI selection values separate from the ownership options used by the Service.
    const items = await identities.list();
    return [...(required ? [] : [{value:"unassociated", label:"Unassociated"}]),
        ...items.map(item => ({value:item.id, label:ownerLabel(item), icon:"x-profile", description:item.description}))];
}

export async function requireVaultIdentity(identities, id, signal) {
    // A fixed-owner route must resolve to a live Identity in its original generation.
    signal?.throwIfAborted();
    if (!isPreferenceUuid(id)) throw new Error("A valid Identity UUID is required.");
    const identity = await identities.getInfo(id);
    signal?.throwIfAborted();
    if (!identity) throw new Error("This Identity no longer exists.");
    return identity;
}

export async function vaultIdentityName(identities, id) {
    // Display the associated Identity while keeping ownership read-only.
    if (id === null) return "Unassociated";
    const identity = await identities.getInfo(id);
    return identity ? ownerLabel(identity) : id;
}

export function passkeyEnrollmentSupported() {
    // Registration and subsequent authentication both require browser credential support.
    const credentials = globalThis.navigator?.credentials;
    return globalThis.isSecureContext === true && typeof credentials?.create === "function" && typeof credentials?.get === "function";
}
