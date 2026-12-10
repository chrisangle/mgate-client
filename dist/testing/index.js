/**
 * A fake m-Gate for the gate of any consumer: `POST /v1/chat/completions` in the gateway's shape, scripted per call. No quota, no real model.
 *   const fake = await startFakeMgate([{ reply: '```json\n{"a":1}\n```' }, { http: 502, code: 'TOOL_PROTOCOL_FAILED' }])
 *   … point the client at fake.url … assertContractRequest(fake.requests[0]) … await fake.close()
 * Recorded requests never contain the API key (only `hasBearer`).
 */
import { createServer } from 'node:http';
const STATUS_CODE = { 400: 'INVALID_REQUEST', 401: 'UNAUTHORIZED', 403: 'KEY_RESTRICTED', 404: 'MODEL_NOT_FOUND', 429: 'QUEUE_FULL', 500: 'INTERNAL_ERROR', 502: 'UPSTREAM_ERROR', 503: 'NO_ACCOUNT', 504: 'PROVIDER_TIMEOUT' };
export async function startFakeMgate(script) {
    const requests = [];
    const sockets = new Set();
    const server = createServer((req, res) => {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
            let body;
            try {
                body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            }
            catch {
                body = undefined;
            }
            const headers = {};
            for (const [k, v] of Object.entries(req.headers))
                if (k !== 'authorization')
                    headers[k] = Array.isArray(v) ? v.join(',') : String(v ?? '');
            const rec = { n: requests.length + 1, method: req.method ?? '', path: req.url ?? '', headers, hasBearer: /^Bearer\s+\S+/.test(String(req.headers.authorization ?? '')), body };
            requests.push(rec);
            const step = typeof script === 'function' ? script(rec, rec.n) : script[rec.n - 1];
            const send = (fn, delayMs) => (delayMs ? setTimeout(fn, delayMs) : fn());
            if (!step) {
                res.writeHead(500, { 'content-type': 'application/json' });
                res.end(JSON.stringify({ error: { message: 'fake: script exhausted', type: 'server_error', param: null, code: 'FAKE_SCRIPT_EXHAUSTED' } }));
                return;
            }
            if ('hang' in step)
                return;
            if ('sseError' in step) {
                res.writeHead(200, { 'content-type': 'text/event-stream' });
                res.write('data: {"id":"c","object":"chat.completion.chunk","created":1,"model":"test-model","choices":[{"index":0,"delta":{"role":"assistant"},"finish_reason":null}]}\n\n');
                res.write(': keepalive\n\n');
                res.end(`data: ${JSON.stringify({ error: { message: step.sseError.message, type: 'server_error', param: null, code: step.sseError.code } })}\n\n`);
                return;
            }
            if ('http' in step) {
                send(() => {
                    res.writeHead(step.http, { 'content-type': 'application/json', ...(step.headers ?? {}) });
                    res.end(JSON.stringify({ error: { message: step.message ?? `fake ${step.http}`, type: 'invalid_request_error', param: null, code: step.code ?? STATUS_CODE[step.http] ?? 'UPSTREAM_ERROR' } }));
                }, step.delayMs);
                return;
            }
            send(() => {
                res.writeHead(200, { 'content-type': 'application/json' });
                res.end(JSON.stringify({ id: 'chatcmpl-fake', object: 'chat.completion', created: 1, model: 'test-model', choices: [{ index: 0, finish_reason: 'stop', logprobs: null, message: { role: 'assistant', content: step.reply } }] }));
            }, step.delayMs);
        });
    });
    server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    return {
        url: `http://127.0.0.1:${port}`,
        requests,
        close: () => new Promise((resolve) => { for (const s of sockets)
            s.destroy(); server.close(() => resolve()); }),
    };
}
/** The request contract of mgate-client (spec 2026-12-10-mgate-client-design.md): throws when a recorded request breaks it. */
export function assertContractRequest(req, expect = { kind: 'one-user-message' }) {
    const fail = (m) => { throw new Error(`mgate-client contract: ${m}`); };
    if (req.method !== 'POST' || req.path !== '/v1/chat/completions')
        fail(`POST /v1/chat/completions expected, got ${req.method} ${req.path}`);
    if (!req.hasBearer)
        fail('Authorization: Bearer <key> is missing');
    if (!/^[0-9a-f-]{36}$/.test(req.headers['x-request-id'] ?? ''))
        fail('X-Request-Id (uuid) is missing');
    const b = req.body;
    if (!b || typeof b !== 'object')
        fail('body is not JSON');
    if (b.stream !== false)
        fail('stream must be false');
    if ('tools' in b || 'tool_choice' in b || 'response_format' in b)
        fail('tools / tool_choice / response_format must not be sent');
    const m = b.metadata;
    if (!m || m.mgate_fresh_thread !== 'true' || !/^\d+$/.test(String(m.mgate_first_token_secs)))
        fail('metadata.mgate_fresh_thread="true" and mgate_first_token_secs are required');
    const secs = Number(m.mgate_first_token_secs);
    if (secs < 10 || secs > 180)
        fail('mgate_first_token_secs must be 10..180');
    const extra = Object.keys(b).filter((k) => !['model', 'stream', 'messages', 'metadata'].includes(k));
    if (extra.length)
        fail(`unexpected fields: ${extra.join(', ')}`);
    if (!Array.isArray(b.messages) || b.messages.length === 0)
        fail('messages is empty');
    if (expect.kind !== 'passthrough' && (b.messages.length !== 1 || b.messages[0].role !== 'user' || typeof b.messages[0].content !== 'string'))
        fail('exactly ONE user message is required');
}
