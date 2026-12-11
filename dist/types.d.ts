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
/** How the material reaches the model (files() and json()). Default: ONE pasted user message on a fresh thread (v0.3 behaviour). */
export interface DeliveryOptions {
    /**
     * Send the material (system messages + earlier turns) as an ATTACHED markdown file; the message keeps only the request and the format instructions.
     * Measured: long pasted material is refused or cut far more often than the same text attached. Max 5 MiB (`bad_request` above that); ignored when there is no material.
     */
    attach?: boolean;
    /** Make the result continuable: the answer carries `responseId` (uses `/v1/responses`). Implied by `previous`. */
    thread?: boolean;
    /**
     * `responseId` of an earlier result: continue THAT thread. Only the last user message (the new request) is sent; system messages and history already live
     * in the thread, so they are ignored. A thread the gateway cannot continue ⇒ `MgateError` code `thread_lost` (start again with the full context).
     */
    previous?: string;
}
export interface JsonOptions<T> extends CallOptions, DeliveryOptions {
    /** JSON Schema (subset, see schema.ts) the value must satisfy */
    schema: object;
    /** business rules of the caller (e.g. the skill's validator): an empty array = accepted */
    check?: (v: T) => string[];
    maxAttempts?: number;
    /** earlier replies (full text): an identical reply means "not applied" and is retried */
    rejectIdenticalTo?: string[];
}
export interface FilesOptions extends CallOptions, DeliveryOptions {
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
    responseId?: string;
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
    responseId?: string;
}
