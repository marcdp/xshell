// Vault-specific wire constants and structured-clone validation.

export const VERSION = 2;
export const STARTUP_TIMEOUT = 15_000;
export const REQUEST_TIMEOUT = 150_000;
export const INTERACTION_TIMEOUT = 65_000;
export const DEFAULT_IDLE_LOCK_MINUTES = 15;
export const DEFAULT_MAX_SESSION_MINUTES = 60;
export const MAX_IDLE_LOCK_MINUTES = 1_440;
export const MAX_SESSION_MINUTES = 43_200;
export const INCOMPATIBLE = "Incompatible Vault worker or session policy. Close other application tabs and reload.";
export const UNAVAILABLE = "Vault SharedWorker could not be started. Check browser support, or close other application tabs and reload.";
export const DISCONNECTED = "Vault worker connection was lost. The operation was not retried.";
export const AUTH_REQUIRED = "authentication-required";
export const STALE_SESSION = "stale-session";
export const STALE_ACCESS = "Vault was locked during access or the session changed.";
export const STATUS_EVENT = "vault:status-changed";
export const CHANGE_EVENT = "vault:changed";

export function isRecord(value) {
    return !!value && typeof value === "object" && [Object.prototype, null].includes(Object.getPrototypeOf(value));
}

export function record(value, required, optional = []) {
    // Match only the fields defined for this envelope.
    return isRecord(value) && required.every(key => Object.hasOwn(value, key)) &&
        Object.keys(value).every(key => required.includes(key) || optional.includes(key));
}

export function sequence(value) { return Number.isSafeInteger(value) && value >= 0; }

const lockedEntityMethods = new Set(["secrets.has", "keys.has", "certificates.has", "passkeys.list"]);

export function requiresSession(method) {
    // Only the listed entity operations can run while locked. Lifecycle methods manage their own admission.
    return method.includes(".") && !lockedEntityMethods.has(method);
}

export function sessionPolicy(idleLockMinutes, maxSessionMinutes) {
    // Validate the effective worker policy independently of the Service options schema.
    return sequence(idleLockMinutes) && idleLockMinutes <= MAX_IDLE_LOCK_MINUTES &&
        sequence(maxSessionMinutes) && maxSessionMinutes <= MAX_SESSION_MINUTES;
}

const credentials = Object.freeze({
    initialize:["Vault initialization", "password"],
    unlock:["Vault password unlock", "password"],
    unlockWithPasskey:["Vault passkey selection", "id"],
    "passkeys.add":["Passkey enrollment", "id", "label", "description", "password"]
});

export function checkCredentials(method, options = {}) {
    // Check full credential objects on both sides; cloning alone drops symbol and non-enumerable keys.
    const [label, ...fields] = credentials[method];
    if (!isRecord(options)) throw new TypeError(`${label} options must be an object.`);
    if (Reflect.ownKeys(options).some(key => !fields.includes(key))) throw new TypeError(`${label} options contain an unknown property.`);
}

export function interactiveAccess(options) {
    // Validate access options on both sides of the port.
    if (options === undefined) return true;
    if (!isRecord(options)) throw new TypeError("Secret access options must be an object.");
    if (!record(options, [], ["interactive"])) throw new TypeError("Secret access options contain an unknown property.");
    if (options.interactive !== undefined && typeof options.interactive !== "boolean") {
        throw new TypeError("Secret access interactive must be a boolean.");
    }
    return options.interactive !== false;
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
    return record(value, ["status", "sessionExpiresAt", "revision", "barrier"]) &&
        ["locked", "uninitialized", "unlocked"].includes(value.status) &&
        (value.sessionExpiresAt === null || (value.status === "unlocked" && typeof value.sessionExpiresAt === "string" &&
            Number.isFinite(Date.parse(value.sessionExpiresAt)))) &&
        sequence(value.revision) && sequence(value.barrier);
}

const errorTypes = {Error, TypeError, RangeError};

export function wireError(error) {
    // Preserve Vault's actionable messages, not native failure details, stacks, or causes.
    const name = error?.name;
    if (name === "AbortError") return {name, message:"Vault operation cancelled or interrupted."};
    if (typeof name === "string" && Object.hasOwn(errorTypes, name)) return {name, message:String(error.message).slice(0, 1000)};
    if (name === "ConstraintError") return {name:"Error", message:"A Vault record with that identity already exists."};
    return {name:"Error", message:"Vault operation failed."};
}

export function readError(value) {
    if (!record(value, ["name", "message"], ["code"]) || typeof value.name !== "string" ||
        typeof value.message !== "string" || value.message.length > 1000) return null;
    if (value.name === "AbortError") return new DOMException(value.message, "AbortError");
    if (!Object.hasOwn(errorTypes, value.name)) return null;
    return new errorTypes[value.name](value.message);
}

export function timeout(callback, ms) {
    const timer = setTimeout(callback, ms);
    timer?.unref?.();
    return timer;
}
