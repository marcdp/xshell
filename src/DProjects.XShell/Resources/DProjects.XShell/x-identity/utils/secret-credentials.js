const PREFIX = "x-identity:credentials:";

function prefix(type) {
    return PREFIX + type + ":";
}

export function isOwnedSecretName(name) {
    return name.startsWith(PREFIX);
}

export function requireOwnedSecret(type, name, legacyType) {
    // Restrict cleanup to the generated namespace and format for the owning provider.
    const namespace = typeof name === "string" && [type, legacyType].filter(Boolean).map(prefix).find(value => name.startsWith(value));
    if (!namespace ||
        !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(name.slice(namespace.length))) {
        throw new Error("Identity has an invalid owned credential reference.");
    }
    return name;
}

export async function createOwnedSecret(vault, type, value) {
    // Open the vault through its standard access flow and avoid taking over an existing entry.
    const name = prefix(type) + crypto.randomUUID();
    if (await vault.secrets.get(name) !== undefined) throw new Error("Identity credential reference already exists.");
    try {
        await vault.secrets.set(name, value);
    } catch {
        // A vault operation can fail after committing. Clean up the generated name before reporting failure.
        try { await removeOwnedSecret(vault, type, name); }
        catch { throw new Error("Identity credential write and cleanup failed."); }
        throw new Error("Identity credential could not be stored.");
    }
    return name;
}

export async function removeOwnedSecret(vault, type, name, legacyType) {
    // Skip absent entries so interrupted cleanup can safely retry without reading secret values.
    const owned = requireOwnedSecret(type, name, legacyType);
    if (await vault.secrets.has(owned)) await vault.secrets.remove(owned);
}
