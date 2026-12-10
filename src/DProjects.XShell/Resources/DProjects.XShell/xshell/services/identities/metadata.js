import {isSlug} from "../../utils/slugs.js";

const editable = ["label", "description", "issuer", "subject", "claims"];
const creation = ["name", ...editable];
export const MANUAL_PROVIDER = "manual";
const fields = ["id", ...creation, "provider", "createdAt", "modifiedAt", "lastUsedAt", "revision"];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const utc = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;

export function hasOnlyIdentityFields(value, allowed) {
    // Validate descriptors before reading properties, including hidden and symbol keys.
    return value !== null && typeof value === "object" && [Object.prototype, null].includes(Object.getPrototypeOf(value)) &&
        Reflect.ownKeys(value).every(key => allowed.includes(key) && dataField(value, key));
}

function dataField(value, key) {
    const field = Object.getOwnPropertyDescriptor(value, key);
    return field?.enumerable && Object.hasOwn(field, "value");
}

export function validIdentityId(id) { return typeof id === "string" && id.length === 36 && uuid.test(id); }
export function validRevision(value) { return Number.isSafeInteger(value) && value > 0; }

export function checkIdentityName(name) {
    // Validate the exact slug rather than rewriting the supplied identifier.
    if (!isSlug(name)) {
        throw new TypeError("Identity name is required and must use lowercase ASCII letters or digits separated by single hyphens.");
    }
    return name;
}

export function identityRemovalOptions(options = {}) {
    // Authorize cascade only with an explicit Boolean and validate the optional revision independently.
    if (!hasOnlyIdentityFields(options, ["cascade", "expectedRevision"]) ||
        (Object.hasOwn(options, "cascade") && typeof options.cascade !== "boolean")) {
        throw new TypeError("Invalid Identity removal options. Cascade must be a Boolean.");
    }
    const cascade = Object.hasOwn(options, "cascade") && options.cascade;
    const expectedRevision = Object.hasOwn(options, "expectedRevision") ? options.expectedRevision : undefined;
    if (Object.hasOwn(options, "expectedRevision") && !validRevision(expectedRevision)) {
        throw new TypeError("Identity expectedRevision must be a positive safe integer.");
    }
    return {cascade, ...(expectedRevision !== undefined && {expectedRevision})};
}

export function identityMetadata(value, creating) {
    // Admit the immutable name only at creation; validate descriptors before reading any field.
    if (!hasOnlyIdentityFields(value, creating ? creation : editable)) throw new TypeError("Invalid Identity metadata or unknown fields.");
    const result = creating ? {name:checkIdentityName(Object.hasOwn(value, "name") ? value.name : undefined),
        description:"", issuer:null, subject:null, claims:[], label:""} : {};
    for (const key of editable) {
        if (!Object.hasOwn(value, key)) continue;
        const field = value[key];
        switch (key) {
            case "label":
                if (typeof field !== "string") throw new TypeError("Identity label must be a string.");
                result.label = field.trim();
                break;
            case "description":
                if (typeof field !== "string") throw new TypeError("Identity description must be text.");
                result.description = field;
                break;
            case "issuer":
            case "subject":
                if (field !== null && (typeof field !== "string" || !field.length)) {
                    throw new TypeError(`Identity ${key} must be a nonempty string or null.`);
                }
                result[key] = field;
                break;
            case "claims": result.claims = identityClaims(field); break;
        }
    }
    return result;
}

function identityClaims(value) {
    // Copy dense, ordered entries while preserving repeated types and the supplied strings.
    if (!Array.isArray(value) || Reflect.ownKeys(value).length !== value.length + 1) throw new TypeError("Identity claims must be an array.");
    return Array.from({length:value.length}, (_, index) => {
        const field = Object.getOwnPropertyDescriptor(value, index);
        const claim = field?.enumerable && Object.hasOwn(field, "value") ? field.value : undefined;
        if (!hasOnlyIdentityFields(claim, ["type", "value"]) ||
            !Object.hasOwn(claim, "type") || !Object.hasOwn(claim, "value")) {
            throw new TypeError("Invalid Identity claim. Supply a nonblank type and a text value.");
        }
        const {type, value: text} = claim;
        if (typeof type !== "string" || !type.trim() || typeof text !== "string") throw new TypeError("Invalid Identity claim type or value.");
        return {type, value:text};
    });
}

function validTimestamp(value) {
    if (typeof value !== "string" || !utc.test(value)) return false;
    const instant = new Date(value);
    return Number.isFinite(instant.getTime()) && instant.toISOString() === value;
}

export function identitySnapshot(record) {
    // Project the whole record, rejecting corruption rather than defaulting or repairing persisted data.
    try {
        if (!hasOnlyIdentityFields(record, fields) || !fields.every(key => Object.hasOwn(record, key))) throw new Error();
        const {id, name, label, description, issuer, subject, claims, provider, createdAt, modifiedAt, lastUsedAt, revision} = record;
        const metadata = identityMetadata({name, label, description, issuer, subject, claims}, true);
        if (!validIdentityId(id) || !isSlug(provider) || label !== metadata.label || !validRevision(revision) ||
            !validTimestamp(createdAt) || !validTimestamp(modifiedAt) || modifiedAt < createdAt ||
            (lastUsedAt !== null && (!validTimestamp(lastUsedAt) || lastUsedAt < createdAt))) throw new Error();
        return {id, ...metadata, provider, createdAt, modifiedAt, lastUsedAt, revision};
    } catch {
        throw Object.assign(new Error("The Identity registry contains an invalid record."), {code:"identity-record-invalid"});
    }
}

export function identityInventorySnapshot(records) {
    // Copy dense input before maintenance can yield; do not invoke array accessors or inherited indexes.
    if (!Array.isArray(records) || Reflect.ownKeys(records).length !== records.length + 1) {
        throw new TypeError("Invalid Identity inventory. Supply a dense array of complete records.");
    }
    const ids = new Set(), names = new Set();
    return Array.from({length:records.length}, (_, index) => {
        const field = Object.getOwnPropertyDescriptor(records, index);
        if (!field?.enumerable || !Object.hasOwn(field, "value")) throw new TypeError("Invalid Identity inventory entry.");
        const record = identitySnapshot(field.value);
        if (ids.has(record.id)) throw new TypeError("Duplicate UUID in the Identity inventory.");
        if (names.has(record.name)) throw new TypeError("Duplicate name in the Identity inventory.");
        ids.add(record.id);
        names.add(record.name);
        return record;
    });
}
