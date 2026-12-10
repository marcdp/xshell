import {displayDateTime, editManualIdentity, isPreferenceUuid, manualIdentityProvider, ownerLabel} from "./identity.js";

// Mirror the worker policy without importing across independently versioned modules.
export const MIN_PASSWORD_LENGTH = 12;

export function connectionTestDisplay({lastTestedAt, lastTestSucceeded}, formatDate = displayDateTime) {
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

export async function readVaultResource(collection, id, options) {
    // Resolve the immutable route ID within its owning scope.
    const record = (await collection.list(options)).find(item => item.id === id);
    if (!record) throw new Error("Vault resource not found.");
    return record;
}

export function vaultResourceOptions(record) {
    // Pass the observed identity and revision to the Service's transactional checks.
    return {expectedId:record.id, expectedRevision:record.revision};
}

export async function vaultEditorAccess(vault, identities, collection, id, lifetime) {
    // Bind the editor to the Vault session that admitted its draft.
    const signal = AbortSignal.any([lifetime, vault.generationSignal, vault.sessionSignal, id === null ? null : identities.generationSignal].filter(Boolean));
    signal.throwIfAborted();
    if (id === null && collection !== "connections") {
        const resources = vault[collection];
        return {resources, write:(method, ...args) => resources[method](...args),
            identityDisplay:"Unassociated", signal, options:(fields = {}) => ({identityId:null, ...fields})};
    }
    if (!isPreferenceUuid(id)) throw new Error("The resource route must include a valid Identity UUID.");

    // Read through the owner from the URL and submit each write through its registered provider.
    const identity = await identities.get(id);
    const info = await identity?.getInfo();
    signal.throwIfAborted();
    if (!info) throw new Error("This Identity no longer exists.");
    if (info.provider !== manualIdentityProvider) throw new Error("Open the Identity's provider to edit this resource.");
    return {resources:identity[collection], write:(method, ...args) => editManualIdentity(identities, id, {collection, method, args}, signal),
        identityDisplay:ownerLabel(info) + " · " + info.provider, signal,
        options:(fields = {}) => ({...fields, interactive:false, signal})};
}

export function passkeyEnrollmentSupported() {
    // Registration and subsequent authentication both require browser credential support.
    const credentials = globalThis.navigator?.credentials;
    return globalThis.isSecureContext === true && typeof credentials?.create === "function" && typeof credentials?.get === "function";
}
