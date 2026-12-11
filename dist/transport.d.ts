/**
 * Default transport. Node's global `fetch` (undici) gives up after 300 s without response HEADERS, which a long non-streamed answer can legitimately exceed:
 * the call then fails as a "network error" and is retried, resending the whole prompt. node:http has no such limit; the client applies its own timeouts
 * (`timeoutMs`, `totalTimeoutMs`) through `signal`. Returns a real `Response`, so callers read it like any fetch result. Only what the client needs: POST with a string body.
 */
export declare function nodeFetch(url: string | URL, init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
}): Promise<Response>;
