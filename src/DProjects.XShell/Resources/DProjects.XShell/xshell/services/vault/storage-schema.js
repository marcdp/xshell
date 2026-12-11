// Owned by Vault storage; safe to load without starting the Service or its worker.
export const META_STORE = "metadata";
export const SECRET_STORE = "secrets";
export const KEY_STORE = "keys";
export const CERTIFICATE_STORE = "certificates";
export const PASSKEY_STORE = "passkeys";
export const CONNECTION_STORE = "connections";
export const NAME_INDEX = "name";
export const REALM_INDEX = "realm";
export const OWNER_INDEX = "identityId";
export const AUTH_RECORD_VERSION = 2;
export const CONNECTION_RECORD_VERSION = 5;
export const RESOURCE_RECORD_VERSION = 4;
export const MAX_CERTIFICATE_SIZE = 10 * 1024 * 1024;
export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

export const NAMED_STORES = [SECRET_STORE, KEY_STORE, CERTIFICATE_STORE];
export const STORES = [META_STORE, ...NAMED_STORES, PASSKEY_STORE, CONNECTION_STORE];

export const VAULT_ID = "vault";
export const LEGACY_CLEANUP_ID = "v4-ownership-cleanup";

export const vaultSchema = {
    version: 5,
    stores: STORES.map(name => ({
        name, keyPath: "id", autoIncrement: false,
        indexes: (name === CONNECTION_STORE || NAMED_STORES.includes(name)
            ? [[OWNER_INDEX, OWNER_INDEX, false], [NAME_INDEX, [OWNER_INDEX, NAME_INDEX], true],
                ...(name === CONNECTION_STORE ? [[REALM_INDEX, [OWNER_INDEX, REALM_INDEX], true]] : [])] : [])
            .map(([name, keyPath, unique]) => ({name, keyPath, unique, multiEntry:false}))
    }))
};

// Recognize precisely the layout that supported explicitly unassociated named records.
export const legacyVaultStores = vaultSchema.stores.map(layout => NAMED_STORES.includes(layout.name) ? {
    ...layout,
    indexes: layout.indexes.map(index => index.name === OWNER_INDEX
        ? {...index, name:"ownerScope", keyPath:"ownerScope"}
        : {...index, keyPath:["ownerScope", NAME_INDEX]})
} : layout);
