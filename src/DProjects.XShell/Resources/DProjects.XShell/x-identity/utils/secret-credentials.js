function prefix(type) {
    return `x-identity:credentials:${type}:`;
}

export function requireOwnedSecret(type, name) {
    // Restrict cleanup to the generated namespace and format for the owning provider.
    const namespace = prefix(type);
    if (typeof name !== "string" || !name.startsWith(namespace) ||
        !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(name.slice(namespace.length))) {
        throw new Error("Identity has an invalid owned credential reference.");
    }
    return name;
}

export async function createOwnedSecret(secrets, type, value) {
    // Open the vault through its standard access flow and avoid taking over an existing entry.
    const name = prefix(type) + crypto.randomUUID();
    if (await secrets.get(name) !== undefined) throw new Error("Identity credential reference already exists.");
    try {
        await secrets.set(name, value);
    } catch {
        // A vault operation can fail after committing. Clean up the generated name before reporting failure.
        try { await removeOwnedSecret(secrets, type, name); }
        catch { throw new Error("Identity credential write and cleanup failed."); }
        throw new Error("Identity credential could not be stored.");
    }
    return name;
}

export async function removeOwnedSecret(secrets, type, name) {
    // Skip absent entries so interrupted cleanup can safely retry without reading secret values.
    const owned = requireOwnedSecret(type, name);
    if (await secrets.has(owned)) await secrets.delete(owned);
}
