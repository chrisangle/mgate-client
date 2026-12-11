export type MgateErrorCode = 'tool_protocol_failed' | 'upstream_error' | 'truncated' | 'refused' | 'timeout' | 'network' | 'auth' | 'rate_limited' | 'quota_exhausted' | 'bad_request' | 'invalid_output'
/** `previous` points at a thread the gateway can no longer continue (unknown/foreign id, the account lost the thread): start again with the full context */
 | 'thread_lost';
export type AttemptReason = MgateErrorCode | 'schema_failed' | 'check_failed' | 'identical_to_previous';
export interface MgateErrorInit {
    retryable?: boolean;
    status?: number;
    requestId?: string;
    retryAfterMs?: number;
    attempts?: number;
}
/** Never carries the API key, the prompt or the model's reply: `message` is m-Gate's own sentence or a fixed sentence of this package. */
export declare class MgateError extends Error {
    readonly code: MgateErrorCode;
    readonly retryable: boolean;
    readonly status?: number;
    readonly requestId?: string;
    readonly retryAfterMs?: number;
    attempts?: number;
    constructor(code: MgateErrorCode, message: string, init?: MgateErrorInit);
}
/** Retry-After as seconds or an HTTP date -> milliseconds (capped at one hour); undefined when absent or unreadable. */
export declare function retryAfterMs(h: string | null | undefined, now?: number): number | undefined;
/** Gateway HTTP error (or an in-band SSE error frame body) -> MgateError. The mapping table below is part of the package contract.*/
export declare function errorFromGateway(status: number, body: unknown, opts?: {
    retryAfter?: string | null;
    requestId?: string;
    secrets?: string[];
}): MgateError;
