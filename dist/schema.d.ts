/**
 * JSON Schema subset check: the same subset the m-Gate gateway applies: type (one or several), enum, const,
 * minimum/maximum, minLength/maxLength, minItems/maxItems, items, properties, required, additionalProperties:false, anyOf/oneOf.
 * Other keywords are ignored. Lenient on READ (the string "2" for an integer, "true" for a boolean are coerced), strict on what it RETURNS.
 */
export type SchemaResult = {
    ok: true;
    value: unknown;
} | {
    ok: false;
    error: string;
};
export declare function checkSchema(schema: unknown, value: unknown): SchemaResult;
