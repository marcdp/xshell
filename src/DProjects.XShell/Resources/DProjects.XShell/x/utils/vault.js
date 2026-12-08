// Mirror the worker policy without importing across independently versioned modules.
export const MIN_PASSWORD_LENGTH = 12;

export function vaultGenerationSignal(vault, ...signals) {
    // Capture the current Service generation together with any originating Page lifetime.
    const active = [vault.generationSignal, ...signals].filter(Boolean);
    return active.length ? AbortSignal.any(active) : undefined;
}

export function vaultSessionSignal(vault, ...signals) {
    return vaultGenerationSignal(vault, vault.sessionSignal, ...signals);
}

export function currentVaultSession(vault, signal) {
    // Check the signal directly as well as the acknowledged status and deadline.
    return !!vault && !signal?.aborted && !vault.resetProgress && vault.status === "unlocked" &&
        (!vault.sessionExpiresAt || Date.parse(vault.sessionExpiresAt) > Date.now());
}

export function observeVaultGeneration(page, vault, bus, events, invalidate, signal = vaultGenerationSignal(vault, page.context?.vaultGeneration)) {
    // An editor can arrive after the generation or session that opened it has already ended.
    if (signal?.aborted || vault.resetProgress) {
        invalidate();
        return false;
    }

    if (signal) events.on(signal, "abort", invalidate);
    events.on(bus, "vault:generation-invalidated", invalidate);
    events.on(bus, "vault:reset-changed", ({detail}) => {
        if (["preparing", "deleting", "blocked"].includes(detail.phase)) invalidate();
    });
    return true;
}

export function meetsPasswordMinimum(password) {
    // Count Unicode code points without transforming the password or allocating a copy.
    let length = 0;
    for (const character of password) if (++length === MIN_PASSWORD_LENGTH) return true;
    return false;
}
