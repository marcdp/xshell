const profileColor = /^#[0-9a-f]{6}$/i;

export function validProfileColor(value) {
    // Accept exactly six RGB digits, including no trailing line break.
    return typeof value === "string" && value.length === 7 && profileColor.test(value);
}
