export const identityHref = "page:x:/pages/preferences/identity.js";
export const identitiesHref = "page:x:/pages/preferences/identities.js";
export const uuidQuery = {type:"string", default:null, state:true, query:true, description:"Immutable UUID of the selected record or owner."};
export const invalidIdentityContext = "The Identity storage context is no longer active. Reload XShell to continue.";

export function observeIdentityGeneration(identities, events, invalidate, origin) {
    // A stacked editor can finish opening after the generation that authorized its route has ended.
    const signals = [...new Set([identities?.generationSignal, origin].filter(Boolean))];
    if (signals.some(signal => signal.aborted)) {
        invalidate();
        return false;
    }
    for (const signal of signals) events.on(signal, "abort", invalidate);
    return true;
}

export function isPreferenceUuid(value) {
    return typeof value === "string" && value.length === 36 && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/u.test(value);
}

export function displayDate(value) {
    return value == null ? "Never" : new Date(value).toLocaleString();
}

export function ownerLabel(identity) {
    // Include a distinguishing identifier even when descriptive data or labels repeat.
    return [identity.label, identity.subject, identity.issuer, identity.id.slice(0, 8)].filter(Boolean).join(" · ");
}

export function identityError(error, fallback) {
    // Preserve actionable Service diagnostics without converting storage or coordination failures to authentication prompts.
    if (error?.code === "identity-owned-resources") return "Remove this Identity’s Secrets, Keys, Certificates, and Connections explicitly before deleting it.";
    if (error?.code === "identity-conflict") return "This Identity changed. Reload it before making further changes.";
    if (error?.code === "identity-not-found") return "This Identity no longer exists.";
    return error?.message || fallback;
}
