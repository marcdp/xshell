function isSlug(value) {
    // Match the exact lowercase slug used by the Account contract.
    return typeof value === "string" && /^[a-z0-9]+(?:-[a-z0-9]+)*$(?![\s\S])/u.test(value);
}

const editable = ["label", "description", "issuer", "subject", "claims"];
const creation = ["name", ...editable];
const fields = ["id", ...creation, "provider", "createdAt", "modifiedAt", "lastUsedAt", "revision"];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const utc = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;

export function hasOnlyAccountFields(value, allowed) {
    // Validate descriptors before reading properties, including hidden and symbol keys.
    return value !== null && typeof value === "object" && [Object.prototype, null].includes(Object.getPrototypeOf(value)) &&
        Reflect.ownKeys(value).every(key => allowed.includes(key) && dataField(value, key));
}

function dataField(value, key) {
    // Read only own enumerable data properties.
    const field = Object.getOwnPropertyDescriptor(value, key);
    return field?.enumerable && Object.hasOwn(field, "value");
}

export function validAccountId(id) { return typeof id === "string" && id.length === 36 && uuid.test(id); }
export function validRevision(value) { return Number.isSafeInteger(value) && value > 0; }

export function checkAccountName(name) {
    // Validate the exact slug rather than rewriting the supplied identifier.
    if (!isSlug(name)) {
        throw new TypeError("Account name is required and must use lowercase ASCII letters or digits separated by single hyphens.");
    }
    return name;
}

export function checkAccountProvider(id) {
    // Keep ownership bound to a validated provider identifier.
    if (!isSlug(id)) throw new TypeError("Invalid Account Provider identifier.");
    return id;
}

export function accountRevisionPreconditions(options) {
    // Copy an exact conditional revision before crossing the worker boundary.
    if (options === undefined) return;
    if (!hasOnlyAccountFields(options, ["expectedRevision"]) || !Object.hasOwn(options, "expectedRevision") ||
        !validRevision(options.expectedRevision)) throw new TypeError("Account preconditions must specify a positive safe integer expectedRevision.");
    return {expectedRevision:options.expectedRevision};
}

export function accountRemovalOptions(options = {}) {
    // Authorize cascade only with an explicit Boolean and validate the optional revision independently.
    if (!hasOnlyAccountFields(options, ["cascade", "expectedRevision"]) ||
        (Object.hasOwn(options, "cascade") && typeof options.cascade !== "boolean")) {
        throw new TypeError("Invalid Account removal options. Cascade must be a Boolean.");
    }
    const cascade = Object.hasOwn(options, "cascade") && options.cascade;
    const expectedRevision = Object.hasOwn(options, "expectedRevision") ? options.expectedRevision : undefined;
    if (Object.hasOwn(options, "expectedRevision") && !validRevision(expectedRevision)) {
        throw new TypeError("Account expectedRevision must be a positive safe integer.");
    }
    return {cascade, ...(expectedRevision !== undefined && {expectedRevision})};
}

export function accountMetadata(value, creating) {
    // Admit the immutable name only at creation; validate descriptors before reading any field.
    if (!hasOnlyAccountFields(value, creating ? creation : editable)) throw new TypeError("Invalid Account metadata or unknown fields.");
    const result = creating ? {name:checkAccountName(Object.hasOwn(value, "name") ? value.name : undefined),
        description:"", issuer:null, subject:null, claims:[], label:""} : {};
    for (const key of editable) {
        if (!Object.hasOwn(value, key)) continue;
        const field = value[key];
        switch (key) {
            case "label":
                if (typeof field !== "string") throw new TypeError("Account label must be a string.");
                result.label = field.trim();
                break;
            case "description":
                if (typeof field !== "string") throw new TypeError("Account description must be text.");
                result.description = field;
                break;
            case "issuer":
            case "subject":
                if (field !== null && (typeof field !== "string" || !field.length)) {
                    throw new TypeError(`Account ${key} must be a nonempty string or null.`);
                }
                result[key] = field;
                break;
            case "claims": result.claims = accountClaims(field); break;
        }
    }
    return result;
}

function accountClaims(value) {
    // Copy dense, ordered entries while preserving repeated types and the supplied strings.
    if (!Array.isArray(value) || Reflect.ownKeys(value).length !== value.length + 1) throw new TypeError("Account claims must be an array.");
    return Array.from({length:value.length}, (_, index) => {
        const field = Object.getOwnPropertyDescriptor(value, index);
        const claim = field?.enumerable && Object.hasOwn(field, "value") ? field.value : undefined;
        if (!hasOnlyAccountFields(claim, ["type", "value"]) ||
            !Object.hasOwn(claim, "type") || !Object.hasOwn(claim, "value")) {
            throw new TypeError("Invalid Account claim. Supply a nonblank type and a text value.");
        }
        const {type, value: text} = claim;
        if (typeof type !== "string" || !type.trim() || typeof text !== "string") throw new TypeError("Invalid Account claim type or value.");
        return {type, value:text};
    });
}

function validTimestamp(value) {
    // Require the exact UTC instant representation used in stored records.
    if (typeof value !== "string" || !utc.test(value)) return false;
    const instant = new Date(value);
    return Number.isFinite(instant.getTime()) && instant.toISOString() === value;
}

export function accountSnapshot(record) {
    // Project the whole record, rejecting corruption rather than defaulting or repairing persisted data.
    try {
        if (!hasOnlyAccountFields(record, fields) || !fields.every(key => Object.hasOwn(record, key))) throw new Error();
        const {id, name, label, description, issuer, subject, claims, provider, createdAt, modifiedAt, lastUsedAt, revision} = record;
        const metadata = accountMetadata({name, label, description, issuer, subject, claims}, true);
        if (!validAccountId(id) || !isSlug(provider) || label !== metadata.label || !validRevision(revision) ||
            !validTimestamp(createdAt) || !validTimestamp(modifiedAt) || modifiedAt < createdAt ||
            (lastUsedAt !== null && (!validTimestamp(lastUsedAt) || lastUsedAt < createdAt))) throw new Error();
        return {id, ...metadata, provider, createdAt, modifiedAt, lastUsedAt, revision};
    } catch {
        throw Object.assign(new Error("The Account registry contains an invalid record."), {code:"account-record-invalid"});
    }
}
