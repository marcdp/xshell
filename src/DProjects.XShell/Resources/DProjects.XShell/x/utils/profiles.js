export function formatProfileTimestamp(value) {
    // Keep unavailable history distinct from a recorded timestamp.
    return value == null ? "Not recorded" : new Date(value).toLocaleString();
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
