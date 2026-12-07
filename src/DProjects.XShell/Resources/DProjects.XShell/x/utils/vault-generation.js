export function observeVaultGeneration(page, vault, bus, events, invalidate) {
    // A delayed navigation can carry the generation of its original management action.
    if (page.context?.vaultGeneration?.aborted || vault.resetProgress) {
        invalidate();
        return false;
    }

    events.on(bus, "vault:generation-invalidated", invalidate);
    events.on(bus, "vault:reset-changed", ({detail}) => {
        if (["preparing", "deleting", "blocked"].includes(detail.phase)) invalidate();
    });
    return true;
}
