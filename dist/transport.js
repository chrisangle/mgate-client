import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
/**
 * Default transport. Node's global `fetch` (undici) gives up after 300 s without response HEADERS, which a long non-streamed answer can legitimately exceed:
 * the call then fails as a "network error" and is retried, resending the whole prompt. node:http has no such limit; the client applies its own timeouts
 * (`timeoutMs`, `totalTimeoutMs`) through `signal`. Returns a real `Response`, so callers read it like any fetch result. Only what the client needs: POST with a string body.
 */
export async function nodeFetch(url, init = {}) {
    const u = new URL(String(url));
    const doRequest = u.protocol === 'https:' ? httpsRequest : httpRequest;
    const body = init.body ?? '';
    return await new Promise((resolve, reject) => {
        const signal = init.signal;
        if (signal?.aborted) {
            reject(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }));
            return;
        }
        const req = doRequest(u, { method: init.method ?? 'GET', headers: { ...(init.headers ?? {}), 'content-length': String(Buffer.byteLength(body)) } }, (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('error', reject);
            res.on('end', () => {
                signal?.removeEventListener('abort', onAbort);
                const status = res.statusCode ?? 502;
                const headers = new Headers();
                for (const [k, v] of Object.entries(res.headers))
                    if (v !== undefined)
                        headers.set(k, Array.isArray(v) ? v.join(', ') : String(v));
                const noBody = status === 204 || status === 205 || status === 304;
                resolve(new Response(noBody ? null : Buffer.concat(chunks), { status, headers }));
            });
        });
        const onAbort = () => req.destroy(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }));
        signal?.addEventListener('abort', onAbort, { once: true });
        req.on('error', (e) => { signal?.removeEventListener('abort', onAbort); reject(e); });
        req.end(body);
    });
}
