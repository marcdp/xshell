// Vault-specific wire constants and structured-clone validation.

import {UUID_PATTERN} from "./storage-schema.js";
import {validIdentityId} from "../identity-metadata.js";

// Older worker generations use globally scoped resource names.
export const VERSION = 18;
export const STARTUP_TIMEOUT = 15_000;
export const REQUEST_TIMEOUT = 150_000;
export const INTERACTION_TIMEOUT = 65_000;
export const FETCH_BODY_TIMEOUT = 15_000;
export const CONNECTION_TEST_TIMEOUT = 15_000;
export const DEFAULT_SESSION_MINUTES = 60;
export const MAX_SESSION_MINUTES = 43_200;
export const INCOMPATIBLE = "Incompatible Vault worker. Close other application tabs and reload.";
export const UNAVAILABLE = "Vault SharedWorker could not be started. Check browser support, or close other application tabs and reload.";
export const DISCONNECTED = "Vault worker connection was lost. The operation was not retried.";
export const AUTH_REQUIRED = "authentication-required";
export const STALE_SESSION = "stale-session";
export const STALE_ACCESS = "Vault was locked during access or the session changed.";
export const STATUS_EVENT = "vault:status-changed";
export const CHANGE_EVENT = "vault:changed";
export const SETTINGS_EVENT = "vault:settings-changed";
export const REMOVE_INDEPENDENT_IDENTITY = "independentIdentity.remove";

const routingMessages = Object.freeze({
    "identity-not-found":"Identity not found.",
    "identity-conflict":"The Identity changed. Refresh its metadata and retry.",
    "identity-owned-resources":"Remove this Identity's Vault resources before deleting it.",
    "identity-record-invalid":"The Identity registry contains an invalid record.",
    "identity-schema-unsupported":"Unsupported Identity database schema.",
    "vault-orphaned-resource":"Vault inventory contains a resource whose owning Identity is missing.",
    "connection-not-found":"No Vault Connection matches this destination.",
    "connection-ambiguous":"Multiple Vault Connections match this destination equally."
});

export function checkIdentityId(id) {
    // Validate selectors before authentication or body admission.
    if (typeof id !== "string" || !UUID_PATTERN.test(id)) throw new TypeError("Vault Identity requires a UUID.");
    return id;
}

export function routingError(code) {
    return Object.assign(new Error(routingMessages[code]), {code});
}

export function validConnectionTestResult(value) {
    // Accept only local diagnostics. The remote reason phrase never crosses the port.
    return record(value, ["status", "statusText", "duration"]) && Number.isInteger(value.status) &&
        value.status >= 200 && value.status <= 599 && value.statusText === "" && sequence(value.duration);
}

export function isRecord(value) {
    return !!value && typeof value === "object" && [Object.prototype, null].includes(Object.getPrototypeOf(value));
}

export function record(value, required, optional = []) {
    // Match only the fields defined for this envelope.
    return isRecord(value) && required.every(key => Object.hasOwn(value, key)) &&
        Object.keys(value).every(key => required.includes(key) || optional.includes(key));
}

export function isJsonValue(value, ancestors = new Set()) {
    // Reject data that cloning or JSON encoding would drop, evaluate or silently normalize.
    if (value === null || typeof value === "boolean" || typeof value === "string" || Number.isFinite(value)) return true;
    const array = Array.isArray(value);
    if ((!array && !isRecord(value)) || ancestors.has(value)) return false;
    const keys = Reflect.ownKeys(value);
    if (array && keys.length !== value.length + 1) return false;
    ancestors.add(value);
    const valid = keys.every(key => {
        if (array && key === "length") return true;
        if (typeof key !== "string" || (array && (!/^(?:0|[1-9]\d*)$/.test(key) || Number(key) >= value.length))) return false;
        const field = Object.getOwnPropertyDescriptor(value, key);
        return field.enumerable && Object.hasOwn(field, "value") && isJsonValue(field.value, ancestors);
    });
    ancestors.delete(value);
    return valid;
}

export function sequence(value) { return Number.isSafeInteger(value) && value >= 0; }

const lockedEntityMethods = new Set(["secrets.has", "keys.has", "certificates.has", "passkeys.list", "identities.listConnectionProviders"]);

export function requiresSession(method, scope) {
    // Credential and settings changes, like protected entity operations, require the current session.
    if (lockedEntityMethods.has(method)) return scope?.identityId != null;
    return method === "changePassword" || method === "setSessionMinutes" || method.includes(".");
}

export function validSessionMinutes(minutes) {
    return Number.isInteger(minutes) && minutes >= 0 && minutes <= MAX_SESSION_MINUTES;
}

const credentials = Object.freeze({
    initialize:["Vault initialization", "password"],
    unlock:["Vault password unlock", "password"],
    changePassword:["Vault password change", "currentPassword", "newPassword"],
    unlockWithPasskey:["Vault passkey selection", "id"],
    "passkeys.add":["Passkey enrollment", "id", "label", "description", "password"]
});

export function checkCredentials(method, options = {}) {
    // Check full credential objects on both sides; cloning alone drops symbol and non-enumerable keys.
    const [label, ...fields] = credentials[method];
    if (!isRecord(options)) throw new TypeError(`${label} options must be an object.`);
    if (Reflect.ownKeys(options).some(key => !fields.includes(key))) throw new TypeError(`${label} options contain an unknown property.`);
}

const resourceOptions = Object.freeze({
    "secrets.set":[2, ["label", "description"]], "secrets.get":[1, ["interactive"]], "secrets.has":[1],
    "secrets.getInfo":[1], "secrets.list":[0, ["all"]], "secrets.rename":[2], "secrets.remove":[1],
    "keys.create":[1, ["label", "description", "algorithm", "namedCurve", "modulusLength", "hash"]], "keys.has":[1],
    "keys.getInfo":[1], "keys.list":[0, ["all"]], "keys.update":[2], "keys.rename":[2], "keys.remove":[1], "keys.sign":[2], "keys.verify":[3],
    "certificates.import":[2, ["label", "description", "type", "format", "fileName"]], "certificates.has":[1],
    "certificates.getInfo":[1], "certificates.list":[0, ["all"]], "certificates.update":[2], "certificates.rename":[2], "certificates.remove":[1]
});

export function checkResourceOptions(method, args) {
    // Validate before document cloning and independently before worker admission.
    if (!Object.hasOwn(resourceOptions, method)) return;
    const [index, fields = []] = resourceOptions[method];
    if (args.length < index || args.length > index + 1) throw new TypeError("Invalid Vault request arguments.");
    if (method === "keys.update" || method === "certificates.update") {
        if (!record(args[1], [], ["label", "description"]) || !isJsonValue(args[1])) {
            throw new TypeError("Resource metadata contains invalid or unknown properties.");
        }
    }
    const options = args[index] === undefined ? {} : args[index];
    if (!isRecord(options)) throw new TypeError("Vault resource options must be an object.");
    if (!record(options, [], ["identityId", ...fields]) || !isJsonValue(options)) {
        throw new TypeError("Vault resource options contain an invalid or unknown property.");
    }
    const identityId = Object.hasOwn(options, "identityId") ? options.identityId : null;
    const all = Object.hasOwn(options, "all") ? options.all : false;
    const interactive = Object.hasOwn(options, "interactive") ? options.interactive : true;
    if (identityId !== null && !validIdentityId(identityId)) throw new TypeError("Vault resource owner must be an Identity UUID or null.");
    if (typeof interactive !== "boolean") throw new TypeError("Secret access interactive must be a boolean.");
    if (typeof all !== "boolean" || (all && Object.hasOwn(options, "identityId"))) {
        throw new TypeError("Vault inventory requires a single ownership selector.");
    }
    return {identityId, ownerScope:identityId ?? "", all, interactive};
}

export function binaryView(value) {
    // Return only the specified range and exclude shared or detached buffers.
    try {
        if (value instanceof ArrayBuffer) return new Uint8Array(value);
        if (ArrayBuffer.isView(value) && value.buffer instanceof ArrayBuffer) {
            return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
        }
    } catch { /* A detached buffer is not valid binary input. */ }
    return null;
}

export function validSnapshot(value) {
    return record(value, ["status", "sessionExpiresAt", "sessionMinutes", "revision", "barrier"]) &&
        ["locked", "uninitialized", "unlocked"].includes(value.status) && validSessionMinutes(value.sessionMinutes) &&
        (value.sessionExpiresAt === null || (value.status === "unlocked" && typeof value.sessionExpiresAt === "string" &&
            Number.isFinite(Date.parse(value.sessionExpiresAt)))) && sequence(value.revision) && sequence(value.barrier);
}

const errorTypes = {Error, TypeError, RangeError};

export function wireError(error) {
    // Preserve Vault's actionable messages, not native failure details, stacks, or causes.
    const name = error?.name;
    if (name === "AbortError") return {name, message:"Vault operation cancelled or interrupted."};
    if (Object.hasOwn(routingMessages, error?.code)) return {name:"Error", message:routingMessages[error.code], code:error.code};
    if (typeof name === "string" && Object.hasOwn(errorTypes, name)) return {name, message:String(error.message).slice(0, 1000)};
    if (name === "ConstraintError") return {name:"Error", message:"A Vault record with that identity already exists."};
    return {name:"Error", message:"Vault operation failed."};
}

export function readError(value) {
    if (!record(value, ["name", "message"], ["code"]) || typeof value.name !== "string" ||
        typeof value.message !== "string" || value.message.length > 1000) return null;
    if (value.name === "AbortError") return new DOMException(value.message, "AbortError");
    if (!Object.hasOwn(errorTypes, value.name)) return null;
    if (Object.hasOwn(routingMessages, value.code)) return routingError(value.code);
    return new errorTypes[value.name](value.message);
}

export function timeout(callback, ms) {
    const timer = setTimeout(callback, ms);
    timer?.unref?.();
    return timer;
}
