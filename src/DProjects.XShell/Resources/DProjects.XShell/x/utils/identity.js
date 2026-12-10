export const identityHref = "page:x:/pages/preferences/identities-detail.js";
export function isPreferenceUuid(value) {
    return typeof value === "string" && value.length === 36 && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/u.test(value);
}

export function displayDate(value, options) {
    return value == null ? "Never" : new Date(value).toLocaleString(undefined, options);
}

export function ownerLabel(identity) {
    // Show a distinct friendly label alongside the programmatic name.
    return identity.label && identity.label !== identity.name ? `${identity.name} — ${identity.label}` : identity.name;
}

export function identityError(error, fallback) {
    // Preserve actionable Service diagnostics without converting storage or coordination failures to authentication prompts.
    if (error?.code === "identity-owned-resources") return 'This Identity owns Vault resources. Remove them first or select "Remove all associated Vault resources" when deleting the Identity.';
    if (error?.code === "identity-removal-locked") return "Unlock Vault before removing this Identity.";
    if (error?.code === "identity-removal-partial") return "The associated Vault resources were removed, but the Identity could not be deleted. Refresh and retry.";
    if (error?.code === "identity-conflict") return "This Identity changed. Reopen it before making further changes.";
    if (error?.code === "identity-not-found") return "This Identity no longer exists.";
    return error?.message || fallback;
}
