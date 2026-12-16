import {hasOnlyAccountFields, validAccountId, validRevision} from "../metadata.js";

export const DEFAULT_SESSION_MINUTES = 60;
export const STATUS_EVENT = "accounts:vault-status-changed";
export const SETTINGS_EVENT = "accounts:vault-settings-changed";
export const RESOURCES_EVENT = "accounts:resources-changed";
export const GENERATION_EVENT = "accounts:vault-generation-invalidated";
export const RESET_EVENT = "accounts:reset-changed";
export const INTERACTION_TIMEOUT = 65_000;
export const AUTH_REQUEST_TIMEOUT = 150_000;
export const PASSWORD_REQUEST_TIMEOUT = 120_000;
export const RESET_PHASES = ["preparing", "deleting", "blocked", "completed", "failed", "idle"];

const credentialFields = {
    initialize:["password"],
    unlock:["password"],
    changePassword:["currentPassword", "newPassword"],
    unlockWithPasskey:["id"],
    "passkeys.add":["id", "label", "description", "password"]
};

export function checkCredentials(method, options) {
    // Reject computed, hidden and unknown fields before cloning or reading credentials.
    if (!hasOnlyAccountFields(options, credentialFields[method])) throw new TypeError("Invalid Vault credentials or options.");
}

export function checkPasskeyArguments(method, args) {
    // Require exact conditional registration and revision pairs.
    if (method === "passkeys.update" && (!hasOnlyAccountFields(args[1], ["label", "description"]) || !Object.keys(args[1]).length)) {
        throw new TypeError("Passkey metadata must contain only a label, a description, or both.");
    }
    const options = args[method === "passkeys.update" ? 2 : 1];
    if (options === undefined) return;
    if (!hasOnlyAccountFields(options, ["expectedRegistration", "expectedRevision"]) ||
        (Object.keys(options).length && (!Object.hasOwn(options, "expectedRegistration") || !Object.hasOwn(options, "expectedRevision") ||
            typeof options.expectedRegistration !== "string" || !/^[0-9a-f]{64}$/u.test(options.expectedRegistration) ||
            !validRevision(options.expectedRevision)))) throw new TypeError("Invalid Vault passkey registration preconditions.");
}

export function validSessionMinutes(minutes) {
    // Match the Accounts contract's bounded minute setting.
    return Number.isInteger(minutes) && minutes >= 0 && minutes <= 43_200;
}

export function validInteraction(value) {
    // Accept only native-sized binary fields and the expected descriptive flag.
    return hasOnlyAccountFields(value, ["rawId", "prfEnabled", "prfOutput"]) &&
        value.rawId instanceof Uint8Array && value.rawId.buffer instanceof ArrayBuffer && value.rawId.length > 0 && value.rawId.length <= 1024 &&
        (value.prfEnabled === undefined || typeof value.prfEnabled === "boolean") &&
        (value.prfOutput === undefined || value.prfOutput instanceof Uint8Array && value.prfOutput.buffer instanceof ArrayBuffer &&
            value.prfOutput.length === 32);
}

export function validSnapshot(value) {
    // Validate public worker metadata before replacing the local session snapshot.
    return value && ["unknown", "uninitialized", "locked", "unlocked"].includes(value.status) &&
        validAccountId(value.instance) && Number.isSafeInteger(value.epoch) && value.epoch >= 0 && validSessionMinutes(value.sessionMinutes) &&
        (value.sessionExpiresAt === null || (value.status === "unlocked" && typeof value.sessionExpiresAt === "string" &&
            Number.isFinite(Date.parse(value.sessionExpiresAt))));
}
