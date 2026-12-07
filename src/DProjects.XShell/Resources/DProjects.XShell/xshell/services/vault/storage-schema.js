// Owned by Vault storage; safe to load without starting the Service or its worker.
import {normalizeRealm} from "./connections/realm.js";
import {keyParameters} from "./crypto.js";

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

export function validVaultOwnership(contents) {
    // Validate the versioned record layout and references without needing to unlock the archive's Vault.
    const ids = new Set();
    const common = ["id", "version", "createdAt", "modifiedAt", "lastUsedAt", "revision", "label", "description"];
    const validUuid = value => typeof value === "string" && value.length === 36 && UUID_PATTERN.test(value);
    const timestamp = value => typeof value === "string" && Number.isFinite(Date.parse(value)) && value.endsWith("Z");
    const encrypted = value => value?.iv instanceof Uint8Array && value.iv.length === 12 &&
        value.ciphertext instanceof ArrayBuffer && value.ciphertext.byteLength >= 16;
    const valid = (value, extra, fields, version = OWNED_RECORD_VERSION) => {
        const keys = [...common, ...extra, ...fields];
        return value && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key)) &&
            validUuid(value.id) && value.version === version && timestamp(value.createdAt) && timestamp(value.modifiedAt) &&
            (value.lastUsedAt === null || timestamp(value.lastUsedAt)) && Number.isSafeInteger(value.revision) && value.revision >= 1 &&
            ["label", "description", ...fields].every(field => encrypted(value[field]));
    };
    for (const store of NAMED_STORES) {
        const names = new Set();
        for (const {value} of contents.get(store) ?? []) {
            const extra = ["identityId", "ownerScope", "name"];
            const fields = ["authenticatedName"];
            if (!value) return false;
            if (store === SECRET_STORE) {
                if (!encrypted(value)) return false;
                extra.push("iv", "ciphertext");
            } else {
                if (typeof value.fingerprint !== "string" || !/^[0-9a-f]{64}$/u.test(value.fingerprint)) return false;
                extra.push("fingerprint");
                if (store === KEY_STORE) {
                    if (typeof value.publicKey !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/u.test(value.publicKey)) return false;
                    try { extra.push("publicKey", ...Object.keys(keyParameters(value))); }
                    catch { return false; }
                    fields.push("privateKey");
                } else {
                    if (!((value.type === "public" && ["pem", "der"].includes(value.format)) ||
                        (value.type === "personal" && value.format === "pkcs12")) ||
                        !Number.isSafeInteger(value.size) || value.size < 1 || value.size > MAX_CERTIFICATE_SIZE) return false;
                    extra.push("type", "format", "size");
                    fields.push("fileName", "data");
                }
            }
            if (!valid(value, extra, fields, RESOURCE_RECORD_VERSION) || !validResourceScope(value) ||
                typeof value.name !== "string" || !value.name.trim()) return false;
            const name = JSON.stringify([value.ownerScope, value.name]);
            if (names.has(name)) return false;
            names.add(name);
        }
    }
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
