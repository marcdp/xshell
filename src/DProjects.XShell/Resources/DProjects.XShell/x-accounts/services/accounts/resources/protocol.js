import {hasOnlyAccountFields, validAccountId, validRevision} from "../metadata.js";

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

export const expectedRecordFields = Object.freeze(["expectedId", "expectedRevision"]);

// Scoped record operations share the option position, allowed fields, and management requirement.
export const resourceOptionSpecs = Object.freeze({
    "secrets.set":[2, ["label", "description", "createOnly", ...expectedRecordFields], true],
    "secrets.get":[1, expectedRecordFields], "secrets.has":[1], "secrets.getInfo":[1], "secrets.list":[0],
    "secrets.remove":[1, expectedRecordFields, true],
    "keys.create":[1, ["label", "description", "algorithm", "namedCurve", "modulusLength", "hash"], true],
    "keys.has":[1], "keys.getInfo":[1], "keys.list":[0], "keys.update":[2, expectedRecordFields, true],
    "keys.remove":[1, expectedRecordFields, true], "keys.sign":[2], "keys.verify":[3],
    "certificates.import":[2, ["label", "description", "type", "format", "fileName"], true],
    "certificates.has":[1], "certificates.getInfo":[1], "certificates.list":[0],
    "certificates.update":[2, expectedRecordFields, true], "certificates.remove":[1, expectedRecordFields, true],
    "connections.create":[1, ["realm", "authType", "authInfo", "label", "description"], true],
    "connections.has":[1], "connections.getInfo":[1], "connections.list":[0],
    "connections.update":[2, expectedRecordFields, true], "connections.remove":[1, expectedRecordFields, true]
});
for (const spec of Object.values(resourceOptionSpecs)) {
    if (spec[1]) Object.freeze(spec[1]);
    Object.freeze(spec);
}

export function checkResourceName(name, kind = "Secret") {
    // Reject invalid identifiers without transforming the supplied name.
    if (!(typeof name === "string" && /^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(name))) throw new TypeError(`${kind} name is required and must use lowercase ASCII letters or digits separated by single hyphens.`);
}

export function checkExpectedRecord(options, message) {
    // Bind conditional operations to an immutable UUID and a positive descriptive revision.
    const hasId = Object.hasOwn(options, "expectedId"), hasRevision = Object.hasOwn(options, "expectedRevision");
    if (!hasId && !hasRevision) return;
    const {expectedId, expectedRevision} = options;
    if (!hasId || !hasRevision || !validAccountId(expectedId) || !validRevision(expectedRevision)) throw new TypeError(message);
    return {expectedId, expectedRevision};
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

export function resourceArguments(method, args) {
    // Validate the caller's original options before structured clone can normalize them.
    const [index, fields = []] = resourceOptionSpecs[method];
    if (args.length < index || args.length > index + 1) throw new TypeError("Invalid resource request arguments.");
    if (!method.endsWith(".list")) checkResourceName(args[0], "Resource");
    const options = args[index] === undefined ? {} : args[index];
    if (!hasOnlyAccountFields(options, [...fields, "interactive", "signal"]) ||
        (Object.hasOwn(options, "interactive") && typeof options.interactive !== "boolean") ||
        (Object.hasOwn(options, "signal") && !(options.signal instanceof AbortSignal))) throw new TypeError("Invalid resource options.");
    const {signal, interactive, ...values} = options;
    if (!isJsonValue(values)) throw new TypeError("Invalid resource options.");
    const expected = checkExpectedRecord(values, "Invalid resource record preconditions.");
    if (Object.hasOwn(values, "createOnly") && (values.createOnly !== true || expected)) throw new TypeError("Invalid Secret creation precondition.");
    const {expectedId, expectedRevision, createOnly, ...metadata} = values;
    return {signal, interactive, args:[...args.slice(0, index), values], metadata, scope:{...expected, createOnly}};
}

const routingMessages = Object.freeze({
    "vault-resource-conflict":"The selected Vault resource changed. Refresh its metadata.",
    "connection-not-found":"No Connection matches this request in the selected Account.",
    "connection-realm-mismatch":"Request destination is outside the selected Connection's realm.",
    "connection-ambiguous":"Multiple Connections match this destination equally.",
    "connection-authentication-required":"Valid Connection credentials are required.",
    "connection-refresh-unavailable":"Credential renewal is temporarily unavailable.",
    "connection-refresh-timeout":"Credential renewal timed out.",
    "connection-refresh-invalid":"The renewal endpoint did not return valid credentials."
});

export function routingError(code) {
    return Object.assign(new Error(routingMessages[code]), {code});
}
