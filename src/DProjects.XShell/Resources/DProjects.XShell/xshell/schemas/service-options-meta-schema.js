// Draft 2020-12 keyword shapes, bundled for offline startup. Local $refs make nested schema checks work
// with the runtime validator without requiring dynamic reference support in the meta-schema itself.
const schema = { $ref: "#" };
const schemaMap = { type: "object", additionalProperties: schema };
const schemaArray = { type: "array", minItems: 1, items: schema };
const string = { type: "string" };
const boolean = { type: "boolean" };
const number = { type: "number" };
const count = { type: "integer", minimum: 0 };
const names = { type: "array", uniqueItems: true, items: string };
const uri = { type: "string", format: "uri" };
const uriReference = { type: "string", format: "uri-reference" };
const anchor = { type: "string", pattern: "^[A-Za-z_][-A-Za-z0-9._]*$" };
const regex = { type: "string", format: "regex" };
const simpleType = { enum: ["array", "boolean", "integer", "null", "number", "object", "string"] };

export default {
    type: ["object", "boolean"],
    properties: {
        // Core vocabulary and reusable schemas.
        $id: { ...uriReference, pattern: "^[^#]*#?$" },
        $schema: uri,
        $ref: uriReference,
        $anchor: anchor,
        $dynamicRef: uriReference,
        $dynamicAnchor: anchor,
        $vocabulary: { type: "object", propertyNames: uri, additionalProperties: boolean },
        $comment: string,
        $defs: schemaMap,

        // Applicator and unevaluated vocabularies.
        prefixItems: schemaArray,
        items: schema,
        contains: schema,
        additionalProperties: schema,
        properties: schemaMap,
        patternProperties: { ...schemaMap, propertyNames: regex },
        dependentSchemas: schemaMap,
        propertyNames: schema,
        if: schema,
        then: schema,
        else: schema,
        allOf: schemaArray,
        anyOf: schemaArray,
        oneOf: schemaArray,
        not: schema,
        unevaluatedItems: schema,
        unevaluatedProperties: schema,

        // Validation vocabulary.
        type: { anyOf: [simpleType, { type: "array", minItems: 1, uniqueItems: true, items: simpleType }] },
        const: true,
        enum: { type: "array" },
        multipleOf: { type: "number", exclusiveMinimum: 0 },
        maximum: number,
        exclusiveMaximum: number,
        minimum: number,
        exclusiveMinimum: number,
        maxLength: count,
        minLength: count,
        pattern: regex,
        maxItems: count,
        minItems: count,
        uniqueItems: boolean,
        maxContains: count,
        minContains: count,
        maxProperties: count,
        minProperties: count,
        required: names,
        dependentRequired: { type: "object", additionalProperties: names },

        // Annotation vocabularies.
        title: string,
        description: string,
        default: true,
        deprecated: boolean,
        readOnly: boolean,
        writeOnly: boolean,
        examples: { type: "array" },
        format: string,
        contentEncoding: string,
        contentMediaType: string,
        contentSchema: schema,

        // Legacy keywords retained by the Draft 2020-12 meta-schema.
        definitions: schemaMap,
        dependencies: { type: "object", additionalProperties: { anyOf: [schema, names] } },
        $recursiveAnchor: anchor,
        $recursiveRef: uriReference
    }
};
