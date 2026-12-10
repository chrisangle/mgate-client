import type { AttemptReason } from './errors.js';
export interface MgateClientOptions {
    baseUrl: string;
    /** gateway API key; never goes into logs, errors or attempt events */
    apiKey: string;
    fetch?: typeof fetch;
    /** model name as the gateway lists it (GET /v1/models); required */
    model: string;
    /** per attempt; default 600_000 (the gateway budget of a text/tools turn is 600 s) */
    timeoutMs?: number;
    /** all attempts together; default maxAttempts x timeoutMs */
    totalTimeoutMs?: number;
    /** `metadata.mgate_first_token_secs`, 10..180; default 180 */
    firstTokenSecs?: number;
    /** test hook for the waits between attempts (Retry-After) */
    sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}
export interface Msg {
    role: 'system' | 'user' | 'assistant';
    content: string;
}
export interface AttemptEvent {
    attempt: number;
    maxAttempts: number;
    /** absent = the attempt succeeded */
    reason?: AttemptReason;
    ms: number;
    requestId?: string;
}
export interface CallOptions {
    signal?: AbortSignal;
    /** one event per attempt (real quota is spent per attempt); never carries the prompt or the reply */
    onAttempt?: (e: AttemptEvent) => void;
}
export interface JsonOptions<T> extends CallOptions {
    /** JSON Schema (subset, see schema.ts) the value must satisfy */
    schema: object;
    /** business rules of the caller (e.g. the skill's validator): an empty array = accepted */
    check?: (v: T) => string[];
    maxAttempts?: number;
    /** earlier replies (full text): an identical reply means "not applied" and is retried */
    rejectIdenticalTo?: string[];
}
export interface FilesOptions extends CallOptions {
    maxAttempts?: number;
    /** refuse more paths than the built-in safety check does (they are listed in `rejected`) */
    accept?: (path: string) => boolean;
    /** earlier file CONTENTS: a reply whose files are all identical to them is retried */
    rejectIdenticalTo?: string[];
    /**
     * A reply WITHOUT any envelope is a valid answer (a question, a closing sentence): `files` is empty and `text` holds the reply.
     * Still retried: a broken envelope (cut, missing @@end, every path refused), a stray @@write_file/@@end line, a reply that declines the format (an empty reply is already a retryable upstream_error).
     */
    allowText?: boolean;
}
export interface ChatResult {
    text: string;
    requestId: string;
    usage?: {
        input: number;
        output: number;
        estimated: true;
    };
}
export interface JsonResult<T> {
    value: T;
    text: string;
    attempts: number;
}
export interface FilesResult {
    files: Array<{
        path: string;
        content: string;
    }>;
    rejected: string[];
    text: string;
    attempts: number;
    truncated: boolean;
}
