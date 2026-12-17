const prompts = new WeakMap();

export async function awaitVaultUnlockDialog(dialog, href, generation, signal) {
    // Share one prompt between Preferences and interactive resource requests in this worker generation.
    signal.throwIfAborted();
    generation.throwIfAborted();
    if (!prompts.has(generation)) {
        prompts.set(generation, Promise.resolve().then(() => dialog.open({href, context:{vaultGeneration:generation}}))
            .finally(() => prompts.delete(generation)));
    }

    // A caller can stop waiting without dismissing the prompt for other callers.
    const {promise, reject} = Promise.withResolvers();
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, {once:true});
    try { await Promise.race([prompts.get(generation), promise]); }
    finally { signal.removeEventListener("abort", abort); }
}
