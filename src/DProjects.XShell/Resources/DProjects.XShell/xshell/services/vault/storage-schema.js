// Owned by Vault storage; safe to load without starting the Service or its worker.
export const META_STORE = "metadata";
export const SECRET_STORE = "secrets";
export const KEY_STORE = "keys";
export const CERTIFICATE_STORE = "certificates";
export const PASSKEY_STORE = "passkeys";
export const IDENTITY_STORE = "identities";
export const CONNECTION_STORE = "connections";
export const NAME_INDEX = "name";
export const REALM_INDEX = "realm";
export const OWNER_INDEX = "identityId";
export const RESOURCE_OWNER_INDEX = "ownerScope";
export const AUTH_RECORD_VERSION = 2;
export const OWNED_RECORD_VERSION = 3;
export const RESOURCE_RECORD_VERSION = 4;
export const MAX_CERTIFICATE_SIZE = 10 * 1024 * 1024;
export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

export const NAMED_STORES = [SECRET_STORE, KEY_STORE, CERTIFICATE_STORE];
export const STORES = [META_STORE, ...NAMED_STORES, PASSKEY_STORE, IDENTITY_STORE, CONNECTION_STORE];

export function validResourceScope({identityId, ownerScope}) {
    // The empty string is the IndexedDB key for the explicit null owner.
    return identityId === null ? ownerScope === "" : typeof identityId === "string" && identityId.length === 36 &&
        UUID_PATTERN.test(identityId) && ownerScope === identityId;
}

export const vaultSchema = {
    version: 3,
    stores: STORES.map(name => ({
        name, keyPath: "id", autoIncrement: false,
        indexes: (name === CONNECTION_STORE
            ? [[OWNER_INDEX, OWNER_INDEX, false], [NAME_INDEX, [OWNER_INDEX, NAME_INDEX], true], [REALM_INDEX, [OWNER_INDEX, REALM_INDEX], true]]
            : NAMED_STORES.includes(name) ? [[RESOURCE_OWNER_INDEX, RESOURCE_OWNER_INDEX, false],
                [NAME_INDEX, [RESOURCE_OWNER_INDEX, NAME_INDEX], true]] : [])
            .map(([name, keyPath, unique]) => ({name, keyPath, unique, multiEntry:false}))
    }))
};
