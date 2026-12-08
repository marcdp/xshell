export const identityHref = "page:x:/pages/preferences/identities-identity.js";
export function isPreferenceUuid(value) {
    return typeof value === "string" && value.length === 36 && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/u.test(value);
}

export function displayDate(value) {
    return value == null ? "Never" : new Date(value).toLocaleString();
}

export function ownerLabel(identity) {
    // Show a distinct friendly label alongside the programmatic name.
    return identity.label && identity.label !== identity.name ? `${identity.name} — ${identity.label}` : identity.name;
}

export function identityError(error, fallback) {
    // Preserve actionable Service diagnostics without converting storage or coordination failures to authentication prompts.
    if (error?.code === "identity-owned-resources") return "Remove this Identity’s Secrets, Keys, Certificates, and Connections explicitly before deleting it.";
    if (error?.code === "identity-conflict") return "This Identity changed. Reopen it before making further changes.";
    if (error?.code === "identity-not-found") return "This Identity no longer exists.";
    return error?.message || fallback;
}
