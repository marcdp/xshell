const rootKeys = new Set(["type", "properties", "required", "additionalProperties"]);
const fieldKeys = new Set(["type", "title", "description", "minLength", "maxLength", "writeOnly", "autocomplete"]);
const confidentialAutocomplete = new Set(["current-password", "new-password", "one-time-code"]);
const maxFields = 8;
const maxInputLength = 512;
const maxSchemaLength = 2048;

function isRecord(value) {
    // Admission accepts records from parsed JSON.
    return value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;
}

function isDisplayText(value, limit) {
    // Keep template punctuation, control characters, and invisible formatting out of remote labels.
    return typeof value === "string" && value.trim().length > 0 && value.length <= limit && !/[<>&"'\x60{}\p{Cc}\p{Cf}]/u.test(value);
}

function isStringField(field) {
    // Admit the constraints used by the existing single-line text and password controls.
    if (!isRecord(field) || !Object.keys(field).every(key => fieldKeys.has(key))) return false;
    const {type, title, description, minLength, maxLength, writeOnly, autocomplete} = field;
    return type === "string" &&
        Number.isInteger(maxLength) && maxLength >= 1 && maxLength <= maxInputLength &&
        (!Object.hasOwn(field, "minLength") || Number.isInteger(minLength) && minLength >= 0 && minLength <= maxLength) &&
        (!Object.hasOwn(field, "title") || isDisplayText(title, 80)) &&
        (!Object.hasOwn(field, "description") || isDisplayText(description, 240)) &&
        (!Object.hasOwn(field, "writeOnly") || typeof writeOnly === "boolean") &&
        (!Object.hasOwn(field, "autocomplete") || autocomplete === "off" ||
            (writeOnly ? confidentialAutocomplete.has(autocomplete) : autocomplete === "username"));
}

export function admitAuthenticationChallengeSchema(schema) {
    // Check the flat challenge shape before processing individual fields.
    if (!isRecord(schema) || !Object.keys(schema).every(key => rootKeys.has(key)) ||
        schema.type !== "object" || schema.additionalProperties !== false || !isRecord(schema.properties)) {
        throw new Error("Unsupported authentication form schema.");
    }

    // Keep all property names inside the renderer's quoted model path and bound the field count.
    const names = Object.keys(schema.properties);
    if (names.length === 0 || names.length > maxFields) throw new Error("Unsupported authentication form field count.");
    const properties = {};
    for (const name of names) {
        if (!/^[A-Za-z][A-Za-z0-9_]{0,47}$/.test(name) || name === "prototype" || Object.hasOwn(Object.prototype, name) ||
            !isStringField(schema.properties[name])) {
            throw new Error("Unsupported authentication form field.");
        }
        properties[name] = {...schema.properties[name]};
    }

    // Return a detached schema with the same constraints and no references to the received data.
    const admitted = {type: "object", properties, additionalProperties: false};
    if (Object.hasOwn(schema, "required")) {
        const {required} = schema;
        if (!Array.isArray(required) || required.length > names.length ||
            !Array.from(required).every(name => typeof name === "string" && Object.hasOwn(properties, name)) ||
            new Set(required).size !== required.length) {
            throw new Error("Unsupported authentication form required fields.");
        }
        admitted.required = [...required];
    }
    if (JSON.stringify(admitted).length > maxSchemaLength) throw new Error("Authentication form schema is too large.");
    return admitted;
}
