const commands = {
    ready: [0, (core, _, request) => core.ready(request.signal)],
    initialize: [1, (core, [options], request) => core.initialize(options, request.signal)],
    unlock: [1, (core, [options], request) => core.unlock(options, request.signal)],
    unlockWithPasskey: [1, (core, [options], request) => core.unlockWithPasskey(options, request.authentication, request.signal)],
    lock: [0, (core) => core.lock()],
    changePassword: [1, (core, [options], request) => core.changePassword(options, request)],
    setSessionMinutes: [1, (core, [minutes], request) => core.setSessionMinutes(minutes, request)],
    "passkeys.add": [1, (core, [options], request) => core.passkeys.add(options, request)],
    "passkeys.list": [0, (core, _, request) => core.passkeys.list(request.signal)],
    "passkeys.update": [3, (core, [id, options, preconditions], request) => core.passkeys.update(id, options, preconditions, request)],
    "passkeys.remove": [2, (core, [id, preconditions], request) => core.passkeys.remove(id, preconditions, request)]
};

export function vaultCommand(method, count) {
    // Keep the worker dispatch allowlist independent of client-provided method paths.
    const name = typeof method === "string" && method.startsWith("vault.") && method.slice(6);
    if (!name || !Object.hasOwn(commands, name) || commands[name][0] !== count) return;
    return commands[name][1];
}

export function isVaultQuery(method) {
    // A lost query reply has no persistent mutation to reconcile.
    return method === "vault.ready" || method === "vault.passkeys.list";
}

export function hasVaultInteraction(method) {
    // Reserve the extended request deadline only for WebAuthn operations.
    return method === "vault.unlockWithPasskey" || method === "vault.passkeys.add";
}

export function hasPasswordCryptography(method) {
    // These password-only operations can perform several PBKDF2 derivations before replying.
    return method === "vault.initialize" || method === "vault.unlock" || method === "vault.changePassword";
}
