export const DEFAULT_PROFILE = "default";
export const PROFILE_ID_MAX_LENGTH = 48;

export function validProfileId(id) {
    // Validate the exact supplied identity; never lowercase, trim, or rewrite it.
    return typeof id === "string" && id.length <= PROFILE_ID_MAX_LENGTH && /^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(id) && id === id.trim();
}

export function checkProfileId(id) {
    if (!validProfileId(id)) throw new TypeError("Profile ID must be 1–48 lowercase ASCII letters or digits, with optional single separating hyphens.");
    return id;
}
