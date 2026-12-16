export const selectProfileCommand = "x:select-profile:";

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

export function isProfileColor(color) {
    // Match the Profiles registry's six-digit RGB format.
    return typeof color === "string" && color.length === 7 && /^#[0-9a-f]{6}$/i.test(color);
}

export function profileColorStyle(color) {
    // Use the default identity color independently of the active Profile.
    if (!isProfileColor(color)) {
        return {"--x-profile-background":"var(--x-profile-default-background)", "--x-profile-foreground":"light-dark(#fff, #000)"};
    }

    // Choose the higher-contrast foreground using relative luminance in linear sRGB.
    const [r, g, b] = [1, 3, 5].map(offset => {
        const channel = parseInt(color.slice(offset, offset + 2), 16) / 255;
        return channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4;
    });
    const luminance = .2126 * r + .7152 * g + .0722 * b;
    const foreground = (luminance + .05) / .05 >= 1.05 / (luminance + .05) ? "#000" : "#fff";
    return {"--x-profile-background":color, "--x-profile-foreground":foreground};
}

export async function switchProfile(command, services) {
    // Handle Profile commands from either menu without routing other commands.
    if (typeof command !== "string" || !command.startsWith(selectProfileCommand)) return;
    const id = command.slice(selectProfileCommand.length);
    try {
        const profiles = services.resolve("profiles");
        if (id === profiles.current.id) return;
        const dialog = services.resolve("dialog");
        const choice = await dialog.confirm({
            title: "Switch profile?",
            message: `Switch to profile '${id}'? XShell will reload this tab.`,
            variant: "yesno"
        });
        if (choice !== "yes") return;

        // Leave profile persistence and reload to the Profiles Service.
        try {
            await profiles.select(id);
        } catch (error) {
            await dialog.message({ type: "error", title: "Could not switch profile", message: error.message });
        }
    } catch (error) {
        services.resolve("logger").error("Profiles: could not handle switch command", error);
    }
}
