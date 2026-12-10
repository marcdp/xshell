export function identityGenerationName(databaseName) {
    // Keep handle lifetime admission separate from short ownership-changing operations.
    return `xshell:identity-generation:${databaseName}`;
}

export function identityLifecycleName(databaseName) {
    // The exact Identity database name already identifies the mount and admitted Profile.
    return `xshell:identity-lifecycle:${databaseName}`;
}

export function identityProvisioningName(databaseName, id) {
    return `xshell:identity-provisioning:${databaseName}:${id}`;
}

export async function withIdentityLifecycle(databaseName, mode, signal, operation) {
    // Shared owners and exclusive removal hold admission through their commit or confirmed abort.
    const locks = globalThis.navigator?.locks;
    if (typeof locks?.request !== "function") throw new Error("Identity lifecycle coordination requires Web Locks.");
    const deadline = AbortSignal.timeout(5000);
    const admission = signal ? AbortSignal.any([signal, deadline]) : deadline;
    try { return await locks.request(identityLifecycleName(databaseName), {mode, signal:admission}, operation); }
    catch (error) {
        if (error === deadline.reason) throw new Error("Timed out waiting for Identity lifecycle admission.");
        throw error;
    }
}
