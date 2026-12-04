import {bytes} from "./crypto.js";

function passkeyError(error, operation) {
    // Translate browser passkey errors into user-facing service errors.
    if (error?.name === "NotAllowedError") {
        const action = operation === "registration" ? "registration" : "authentication";
        return new Error(`Passkey ${action} was cancelled, timed out, or no eligible credential was available.`, { cause: error });
    }
    if (error?.name === "SecurityError") {
        return new Error("Passkeys are unavailable for this origin or relying-party configuration.", { cause: error });
    }
    if (error?.name === "InvalidStateError") {
        return new Error("This passkey is already registered for the local vault.", { cause: error });
    }
    return error;
}

async function interact(requestCredential, operation) {
    // Keep browser credential objects on the document side of the authentication boundary.
    let credential;
    try { credential = await requestCredential(); }
    catch (error) { throw passkeyError(error, operation); }
    const rawId = bytes(credential?.rawId);
    const prf = credential?.getClientExtensionResults?.()?.prf;
    const output = bytes(prf?.results?.first);
    try {
        return {
            ...(rawId ? {rawId:rawId.slice()} : typeof credential?.id === "string" ? {id:credential.id} : {}),
            ...(operation === "registration" && {prfEnabled:prf?.enabled === true}),
            ...(output && {prfOutput:output.slice()})
        };
    } finally {
        output?.fill(0);
    }
}

export const vaultAuthentication = Object.freeze({
    requireSupport(registration = false) {
        // WebAuthn requires the browser credential API and a secure context.
        if (globalThis.isSecureContext !== true || typeof globalThis.navigator?.credentials?.get !== "function" ||
            (registration && typeof navigator.credentials.create !== "function")) {
            throw new Error("WebAuthn passkeys require a secure context and browser credential support.");
        }
    },
    create: options => interact(() => navigator.credentials.create(options), "registration"),
    get: options => interact(() => navigator.credentials.get(options), "authentication")
});
