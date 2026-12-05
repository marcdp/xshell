export function takePasswordField(page, id) {
    // Native password fields avoid putting the secret in XShell reactive state or datafield event details.
    const field = page.host?.querySelector("#" + id);
    if (!field) return "";
    const value = field.value;
    field.value = "";
    return value;
}
