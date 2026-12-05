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
