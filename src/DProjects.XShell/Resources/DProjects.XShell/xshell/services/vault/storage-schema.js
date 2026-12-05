// Owned by Vault storage; safe to load without starting the Service or its worker.
export const META_STORE = "metadata";
export const SECRET_STORE = "secrets";
export const KEY_STORE = "keys";
export const CERTIFICATE_STORE = "certificates";
export const PASSKEY_STORE = "passkeys";
export const CONNECTION_STORE = "connections";
export const NAME_INDEX = "name";
export const REALM_INDEX = "realm";

const NAMED_STORES = [SECRET_STORE, KEY_STORE, CERTIFICATE_STORE, CONNECTION_STORE];
export const STORES = [META_STORE, ...NAMED_STORES, PASSKEY_STORE];

export const vaultSchema = {
    version: 1,
    stores: STORES.map(name => ({
        name, keyPath: "id", autoIncrement: false,
        indexes: [...(NAMED_STORES.includes(name) ? [NAME_INDEX] : []), ...(name === CONNECTION_STORE ? [REALM_INDEX] : [])]
            .map(index => ({name: index, keyPath: index, unique: true, multiEntry: false}))
    }))
};
