// Vault-specific wire constants and structured-clone validation.

import {isSlug} from "../../utils/slugs.js";
import {UUID_PATTERN} from "./storage-schema.js";
import {checkIdentityName, identityRemovalOptions, validIdentityId, validRevision} from "../identities/metadata.js";

// Connection Fetch uses a selector object instead of a nullable Identity UUID.
export const VERSION = 27;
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
export const GENERATION_EVENT = "vault:generation-invalidated";
export const RESET_EVENT = "vault:reset-changed";
export const REMOVE_INDEPENDENT_IDENTITY = "independentIdentity.remove";

const routingMessages = Object.freeze({
    "identity-removal-locked":"Vault is locked.",
    "identity-not-found":"Identity not found.",
    "identity-conflict":"The Identity changed. Refresh its metadata and retry.",
    "identity-removal-partial":"The associated Vault resources were removed, but the Identity could not be deleted. Refresh Identities and retry its removal.",
    "identity-owned-resources":"Remove this Identity's Vault resources before deleting it.",
    "identity-record-invalid":"The Identity registry contains an invalid record.",
    "identity-schema-unsupported":"Unsupported Identity database schema.",
    "identity-registry-unavailable":"The authoritative Identity registry is unavailable.",
    "vault-resource-conflict":"The selected Vault resource changed. Reopen it or refresh the inventory.",
    "vault-passkey-conflict":"The selected Vault passkey registration changed. Reopen it or refresh the inventory.",
    "vault-orphaned-resource":"Vault inventory contains a resource whose owning Identity is missing.",
    "vault-orphan-not-found":"The selected Vault orphan record was not found.",
    "vault-orphan-ineligible":"The selected Vault record is not an orphan of that Identity.",
    "vault-orphan-conflict":"The selected Vault record changed. Refresh the orphan inventory and retry.",
    "connection-not-found":"No Vault Connection matches this request in the selected Identity scope.",
    "connection-realm-mismatch":"Request destination is outside the selected Vault Connection's realm.",
    "connection-ambiguous":"Multiple Vault Connections match this destination equally."
});

const storageMessages = Object.freeze({
    "vault-schema-incompatible":"Vault database uses an incompatible storage version, store layout, or index layout.",
    "vault-format-unsupported":"Unsupported Vault format version.",
    "vault-resource-name-incompatible":"Vault contains a Secret, Key, or Certificate whose name is not a lowercase slug. Use a fresh Profile or explicitly reset Vault.",
    "vault-metadata-damaged":"Vault authentication metadata is damaged.",
    "vault-storage-blocked":"Opening the Vault database is blocked. Close tabs or tools holding the database open.",
    "vault-storage-unavailable":"Vault storage is unavailable. Check this site's browser storage access.",
    "vault-worker-incompatible":INCOMPATIBLE,
    "vault-worker-unavailable":UNAVAILABLE,
    "vault-coordination-unavailable":"Vault storage coordination requires a supported browser and secure context.",
    "vault-context-invalid":"This application's Vault context is no longer active.",
    "vault-reset-busy":"Vault storage maintenance is already in progress. Wait for it to finish.",
    "vault-reset-blocked":"Vault reset is still pending. Close tabs or tools holding its database open.",
    "vault-reset-preparation-failed":"Could not prepare Vault storage for reset. Close other application tabs or restart the browser before trying again.",
    "vault-reset-failed":"Vault database deletion failed. The reset could not be confirmed."
});

export function storageError(code, message = storageMessages[code]) {
    return Object.assign(new Error(message), {code});
}

export function checkIdentityRemoval(args) {
    // Both ends of the worker connection enforce the same UUID and options contract.
    if (args.length < 1 || args.length > 2 || !validIdentityId(args[0])) throw new TypeError("Invalid Identity removal arguments.");
    return identityRemovalOptions(args[1]);
}

export function checkIdentityId(id) {
    // Validate selectors before authentication or body admission.
    if (typeof id !== "string" || !UUID_PATTERN.test(id)) throw new TypeError("Vault Identity requires a UUID.");
    return id;
}

export function checkConnectionName(value) {
    if (typeof value !== "string" || !value.trim()) throw new TypeError("Connection name must be a non-empty string.");
}

export const fetchSelectorFields = Object.freeze(["identity", "identityId", "connection", "connectionId"]);

export function checkFetchSelectors(selectors) {
    // Validate the same selector envelope before native Request construction and before worker admission.
    if (!record(selectors, [], fetchSelectorFields) || !isJsonValue(selectors)) throw new TypeError("Invalid Connection Fetch selectors.");
    const has = field => Object.hasOwn(selectors, field);
    if (has("identity") && has("identityId")) throw new TypeError("Choose either identity or identityId.");
    if (has("connection") && has("connectionId")) throw new TypeError("Choose either connection or connectionId.");
    if ((has("connection") || has("connectionId")) && !has("identity") && !has("identityId")) {
        throw new TypeError("A Connection selector requires identity or identityId.");
    }
    if (has("identity")) checkIdentityName(selectors.identity);
    if (has("identityId") && !validIdentityId(selectors.identityId)) throw new TypeError("Identity selector identityId requires a UUID.");
    if (has("connection")) checkConnectionName(selectors.connection);
    if (has("connectionId") && !validIdentityId(selectors.connectionId)) throw new TypeError("Connection selector connectionId requires a UUID.");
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

const lockedEntityMethods = new Set(["secrets.has", "keys.has", "certificates.has", "passkeys.list", "connections.listProviders"]);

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

const expectedPasskey = ["expectedRegistration", "expectedRevision"];

export function checkPasskeyPreconditions(options = {}) {
    // Both fields are required for an exact observation. Validate descriptors before reading values.
    if (!record(options, [], expectedPasskey) || !isJsonValue(options) ||
        (Object.keys(options).length && (typeof options.expectedRegistration !== "string" ||
            !/^[0-9a-f]{64}$/u.test(options.expectedRegistration) || !validRevision(options.expectedRevision)))) {
        throw new TypeError("Invalid Vault passkey registration preconditions.");
    }
}

export function checkPasskeyArguments(method, args) {
    // Check mutation envelopes before sending them or making a worker admission decision.
    if (method === "passkeys.update") {
        if (!record(args[1], [], ["label", "description"]) || !isJsonValue(args[1]) || !Object.keys(args[1]).length) {
            throw new TypeError("Passkey metadata must contain only a label, a description, or both.");
        }
        checkPasskeyPreconditions(args[2]);
    } else if (method === "passkeys.remove") checkPasskeyPreconditions(args[1]);
}

const expectedRecord = ["expectedId", "expectedRevision"];

export const resourceOptionSpecs = Object.freeze({
    "secrets.set":[2, ["label", "description", "createOnly", ...expectedRecord]], "secrets.get":[1, ["interactive", ...expectedRecord]], "secrets.has":[1],
    "secrets.getInfo":[1], "secrets.list":[0, ["all"]], "secrets.remove":[1, expectedRecord],
    "keys.create":[1, ["label", "description", "algorithm", "namedCurve", "modulusLength", "hash"]], "keys.has":[1],
    "keys.getInfo":[1], "keys.list":[0, ["all"]], "keys.update":[2, expectedRecord], "keys.remove":[1, expectedRecord], "keys.sign":[2], "keys.verify":[3],
    "certificates.import":[2, ["label", "description", "type", "format", "fileName"]], "certificates.has":[1],
    "certificates.getInfo":[1], "certificates.list":[0, ["all"]], "certificates.update":[2, expectedRecord], "certificates.remove":[1, expectedRecord]
});
for (const spec of Object.values(resourceOptionSpecs)) {
    if (spec[1]) Object.freeze(spec[1]);
    Object.freeze(spec);
}

const resourceKinds = {secrets:"Secret", keys:"Key", certificates:"Certificate"};

export function checkResourceName(name, kind = "Secret") {
    // Reject invalid identifiers without transforming the supplied name.
    if (!isSlug(name)) throw new TypeError(`${kind} name is required and must use lowercase ASCII letters or digits separated by single hyphens.`);
}

export function checkResourceOptions(method, args) {
    // Validate before document cloning and independently before worker admission.
    if (!Object.hasOwn(resourceOptionSpecs, method)) return;
    const [index, fields = []] = resourceOptionSpecs[method];
    if (args.length < index || args.length > index + 1) throw new TypeError("Invalid Vault request arguments.");
    const [collection, operation] = method.split(".");
    if (operation !== "list") checkResourceName(args[0], resourceKinds[collection]);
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
    // Bind conditional operations to an immutable UUID and descriptive revision, or to authoritative absence.
    const expected = Object.hasOwn(options, "expectedId") || Object.hasOwn(options, "expectedRevision");
    const createOnly = Object.hasOwn(options, "createOnly");
    if ((createOnly && (options.createOnly !== true || expected)) ||
        (expected && (!validIdentityId(options.expectedId) || !validRevision(options.expectedRevision)))) {
        throw new TypeError("Invalid Vault record preconditions.");
    }
    return {identityId, ownerScope:identityId ?? "", all, interactive,
        ...(createOnly && {createOnly:true}), ...(expected && {expectedId:options.expectedId, expectedRevision:options.expectedRevision})};
}

export function scopedOperationOwner(method, args, scope) {
    // Only explicit, independently owned resource operations support scoped authentication and cancellation.
    if (method === "connections.fetch") return args[1].identityId;
    if (method === "connections.test") return args[0]?.identityId;
    if (Object.hasOwn(resourceOptionSpecs, method) ||
        ["connections.create", "connections.has", "connections.getInfo", "connections.list", "connections.update", "connections.remove"].includes(method)) {
        return scope?.identityId;
    }
}

const orphanCollections = ["secrets", "keys", "certificates", "connections"];
export function checkOrphanOptions(method, args) {
    // Administration never accepts owner-wide or name-based deletion.
    const listing = method === "orphans.list";
    const [options = listing ? {} : undefined] = args;
    const fields = listing ? [] : ["collection", "id", "identityId", "expectedRevision"];
    if (args.length > 1 || !record(options, fields, listing ? ["collection"] : []) || !isJsonValue(options)) {
        throw new TypeError("Invalid Vault orphan administration options.");
    }
    if (Object.hasOwn(options, "collection") && !orphanCollections.includes(options.collection)) {
        throw new TypeError("Unsupported Vault orphan collection.");
    }
    if (!listing && (!validIdentityId(options.id) || !validIdentityId(options.identityId) ||
        !Number.isSafeInteger(options.expectedRevision) || options.expectedRevision < 1)) {
        throw new TypeError("Vault orphan removal requires the resource UUID, original owner UUID, and a positive revision.");
    }
    return options;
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
    if (Object.hasOwn(storageMessages, error?.code)) return {name:"Error", message:String(error.message).slice(0, 1000), code:error.code};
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
    if (Object.hasOwn(storageMessages, value.code)) return storageError(value.code, value.message);
    return new errorTypes[value.name](value.message);
}

export function timeout(callback, ms) {
    const timer = setTimeout(callback, ms);
    timer?.unref?.();
    return timer;
}
