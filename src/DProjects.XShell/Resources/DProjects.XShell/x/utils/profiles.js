export function formatProfileTimestamp(value) {
    // Keep unavailable history distinct from a recorded timestamp.
    return value == null ? "Not recorded" : new Date(value).toLocaleString();
}

export async function resolveProfileIcon(loader, icon) {
    // An icon can disappear with its module. Keep the saved identifier and fall back only in the UI.
    const name = icon?.trim();
    if (name && name !== "x-profile") {
        try {
            if (await loader.load("icon:" + name)) return name;
        } catch { /* The Resolver and Loader retain their normal diagnostics. */ }
    }
    return "x-profile";
}

export function profileColorStyle(color) {
    // Keep Default's initial color responsive to the active theme.
    if (color === "var(--x-color-primary)") return {"--x-profile-background":color, "--x-profile-foreground":"light-dark(#fff, #000)"};

    // Choose the higher-contrast foreground using relative luminance in linear sRGB.
    if (typeof color !== "string" || color.length !== 7 || !/^#[0-9a-f]{6}$/i.test(color)) return {};
    const [r, g, b] = [1, 3, 5].map(offset => {
        const channel = parseInt(color.slice(offset, offset + 2), 16) / 255;
        return channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4;
    });
    const luminance = .2126 * r + .7152 * g + .0722 * b;
    const foreground = (luminance + .05) / .05 >= 1.05 / (luminance + .05) ? "#000" : "#fff";
    return {"--x-profile-background":color, "--x-profile-foreground":foreground};
}

export async function confirmProfileSwitch(profiles, dialog, id, isActive) {
    // Both entry points confirm the reload and delegate preference persistence to the core Service.
    if (id === profiles.current.id) return;
    const choice = await dialog.confirm({
        title:"Switch profile?",
        message:`Switch to profile '${id}'? XShell will reload this tab. Save any pending changes before switching.`,
        variant:"yesno"
    });
    if (choice === "yes" && isActive()) await profiles.select(id);
}
