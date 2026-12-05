// Owned by Vault storage; safe to load without starting the Service or its worker.
import {normalizeRealm} from "./connections/realm.js";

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
export const OWNED_RECORD_VERSION = 3;
export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

const NAMED_STORES = [SECRET_STORE, KEY_STORE, CERTIFICATE_STORE];
export const STORES = [META_STORE, ...NAMED_STORES, PASSKEY_STORE, IDENTITY_STORE, CONNECTION_STORE];

export const vaultSchema = {
    version: 2,
    stores: STORES.map(name => ({
        name, keyPath: "id", autoIncrement: false,
        indexes: (name === CONNECTION_STORE
            ? [[OWNER_INDEX, OWNER_INDEX, false], [NAME_INDEX, [OWNER_INDEX, NAME_INDEX], true], [REALM_INDEX, [OWNER_INDEX, REALM_INDEX], true]]
            : NAMED_STORES.includes(name) ? [[NAME_INDEX, NAME_INDEX, true]] : [])
            .map(([name, keyPath, unique]) => ({name, keyPath, unique, multiEntry:false}))
    }))
};

export function validVaultOwnership(contents) {
    // Validate the versioned record layout and references without needing to unlock the archive's Vault.
    const ids = new Set();
    const common = ["id", "version", "createdAt", "modifiedAt", "lastUsedAt", "revision", "label", "description"];
    const validUuid = value => typeof value === "string" && UUID_PATTERN.test(value);
    const timestamp = value => typeof value === "string" && Number.isFinite(Date.parse(value)) && value.endsWith("Z");
    const encrypted = value => value?.iv instanceof Uint8Array && value.iv.length === 12 &&
        value.ciphertext instanceof ArrayBuffer && value.ciphertext.byteLength >= 16;
    const valid = (value, extra, fields) => {
        const keys = [...common, ...extra, ...fields];
        return value && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key)) &&
            validUuid(value.id) && value.version === OWNED_RECORD_VERSION && timestamp(value.createdAt) && timestamp(value.modifiedAt) &&
            (value.lastUsedAt === null || timestamp(value.lastUsedAt)) && Number.isSafeInteger(value.revision) && value.revision >= 1 &&
            ["label", "description", ...fields].every(field => encrypted(value[field]));
    };
    for (const {value} of contents.get(IDENTITY_STORE) ?? []) {
        if (!valid(value, [], ["definition", "claims"]) || ids.has(value.id)) return false;
        ids.add(value.id);
    }
    for (const {value} of contents.get(CONNECTION_STORE) ?? []) {
        if (!valid(value, ["identityId", "name", "realm", "authType"], ["authenticatedName", "authInfo"]) ||
            !ids.has(value.identityId) || typeof value.name !== "string" || !value.name.trim() ||
            typeof value.authType !== "string" || !value.authType) return false;
        try { if (normalizeRealm(value.realm) !== value.realm) return false; }
        catch { return false; }
    }
    return true;
}
