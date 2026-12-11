/** Pull ONE JSON value out of a model reply that may carry a "json" label, a code fence, prose around it, raw control characters or bad escapes. */
export type Extracted = {
    status: 'ok';
    value: unknown;
    text: string;
} | {
    status: 'truncated';
} | {
    status: 'none';
};
/** Escape raw control characters and fix invalid backslash escapes INSIDE strings; leaves everything else alone. */
export declare function repairJson(s: string): string;
export declare function extractJson(text: string): Extracted;
