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
