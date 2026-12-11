/**
 * A fake m-Gate for the gate of any consumer: `POST /v1/chat/completions` in the gateway's shape, scripted per call. No quota, no real model.
 *   const fake = await startFakeMgate([{ reply: '```json\n{"a":1}\n```' }, { http: 502, code: 'TOOL_PROTOCOL_FAILED' }])
 *   … point the client at fake.url … assertContractRequest(fake.requests[0]) … await fake.close()
 * Recorded requests never contain the API key (only `hasBearer`).
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

export type FakeStep =
  | { reply: string; delayMs?: number }                                            // 200 chat.completion with this text
  | { http: number; code?: string; message?: string; headers?: Record<string, string>; delayMs?: number }   // gateway-shaped error
  | { hang: true }                                                                  // accepts the request and never answers (timeout tests)
  | { sseTruncated: true }                                                           // POST /v1/responses stream:true: the connection ends after response.created (no completed)
  | { sseError: { code: string; message: string } }                                 // 200 text/event-stream: role chunk, keepalive, then {"error":…} and close (what a streaming client sees)

export interface RecordedRequest {
  n: number
  method: string
  path: string
  headers: Record<string, string>
  hasBearer: boolean
  body: any
}

export interface FakeMgate {
  url: string
  requests: RecordedRequest[]
  close(): Promise<void>
}

const STATUS_CODE: Record<number, string> = { 400: 'INVALID_REQUEST', 401: 'UNAUTHORIZED', 403: 'KEY_RESTRICTED', 404: 'MODEL_NOT_FOUND', 429: 'QUEUE_FULL', 500: 'INTERNAL_ERROR', 502: 'UPSTREAM_ERROR', 503: 'NO_ACCOUNT', 504: 'PROVIDER_TIMEOUT' }

export async function startFakeMgate(script: FakeStep[] | ((req: RecordedRequest, n: number) => FakeStep)): Promise<FakeMgate> {
  const requests: RecordedRequest[] = []
  const sockets = new Set<import('node:net').Socket>()
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      let body: any
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { body = undefined }
      const headers: Record<string, string> = {}
      for (const [k, v] of Object.entries(req.headers)) if (k !== 'authorization') headers[k] = Array.isArray(v) ? v.join(',') : String(v ?? '')
      const rec: RecordedRequest = { n: requests.length + 1, method: req.method ?? '', path: req.url ?? '', headers, hasBearer: /^Bearer\s+\S+/.test(String(req.headers.authorization ?? '')), body }
      requests.push(rec)
      const step: FakeStep | undefined = typeof script === 'function' ? script(rec, rec.n) : script[rec.n - 1]
      const send = (fn: () => void, delayMs?: number) => (delayMs ? setTimeout(fn, delayMs) : fn())
      if (!step) {
        res.writeHead(500, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'fake: script exhausted', type: 'server_error', param: null, code: 'FAKE_SCRIPT_EXHAUSTED' } }))
        return
      }
      if ('hang' in step) return
      const isResponsesStream = (req.url ?? '') === '/v1/responses' && body?.stream === true
      if ('sseTruncated' in step) {
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        res.end('event: response.created\ndata: {"type":"response.created","response":{"id":"resp_pending_x","status":"in_progress"},"sequence_number":0}\n\n')
        return
      }
      if ('sseError' in step && isResponsesStream) {
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        res.write('event: response.created\ndata: {"type":"response.created","response":{"id":"resp_pending_x","status":"in_progress"},"sequence_number":0}\n\n')
        res.write(': keepalive\n\n')
        res.write(`event: error\ndata: ${JSON.stringify({ type: 'error', code: step.sseError.code, message: step.sseError.message, param: null, sequence_number: 1 })}\n\n`)
        res.end(`event: response.failed\ndata: ${JSON.stringify({ type: 'response.failed', response: { id: 'resp_pending_x', status: 'failed' }, sequence_number: 2 })}\n\n`)
        return
      }
      if ('sseError' in step) {
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        res.write('data: {"id":"c","object":"chat.completion.chunk","created":1,"model":"test-model","choices":[{"index":0,"delta":{"role":"assistant"},"finish_reason":null}]}\n\n')
        res.write(': keepalive\n\n')
        res.end(`data: ${JSON.stringify({ error: { message: step.sseError.message, type: 'server_error', param: null, code: step.sseError.code } })}\n\n`)
        return
      }
      if ('http' in step) {
        send(() => {
          res.writeHead(step.http, { 'content-type': 'application/json', ...(step.headers ?? {}) })
          res.end(JSON.stringify({ error: { message: step.message ?? `fake ${step.http}`, type: 'invalid_request_error', param: null, code: step.code ?? STATUS_CODE[step.http] ?? 'UPSTREAM_ERROR' } }))
        }, step.delayMs)
        return
      }
      send(() => {
        if (!isResponsesStream) res.writeHead(200, { 'content-type': 'application/json' })
        if (isResponsesStream) {
          const resp = { id: `resp_fake_${rec.n}`, object: 'response', created_at: 1, status: 'completed', model: 'test-model', output: [{ id: `msg_fake_${rec.n}`, type: 'message', status: 'completed', role: 'assistant', content: [{ type: 'output_text', text: step.reply, annotations: [] }] }] }
          res.writeHead(200, { 'content-type': 'text/event-stream' })
          res.write('event: response.created\ndata: {"type":"response.created","response":{"id":"resp_pending_x","status":"in_progress"},"sequence_number":0}\n\n')
          res.write(': keepalive\n\n')
          res.end(`event: response.completed\ndata: ${JSON.stringify({ type: 'response.completed', response: resp, sequence_number: 1 })}\n\n`)
          return
        }
        if ((req.url ?? '') === '/v1/responses') {
          res.end(JSON.stringify({ id: `resp_fake_${rec.n}`, object: 'response', created_at: 1, status: 'completed', model: 'test-model', output: [{ id: `msg_fake_${rec.n}`, type: 'message', status: 'completed', role: 'assistant', content: [{ type: 'output_text', text: step.reply, annotations: [] }] }] }))
          return
        }
        res.end(JSON.stringify({ id: 'chatcmpl-fake', object: 'chat.completion', created: 1, model: 'test-model', choices: [{ index: 0, finish_reason: 'stop', logprobs: null, message: { role: 'assistant', content: step.reply } }] }))
      }, step.delayMs)
    })
  })
  server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)) })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    close: () => new Promise<void>((resolve) => { for (const s of sockets) s.destroy(); server.close(() => resolve()) }),
  }
}

/**
 * The request contract of mgate-client (spec 2026-12-10-mgate-client-design.md + 2026-12-11-responses-thread-design.md): throws when a recorded request breaks it.
 * kind: 'one-user-message' (default; pasted, fresh thread), 'attached' (one user message = text + ONE `file` part), 'responses' (POST /v1/responses: input_text [+ input_file],
 * optional previous_response_id), 'passthrough' (chat() with the caller's messages).
 */
export function assertContractRequest(req: RecordedRequest, expect: { kind?: 'one-user-message' | 'passthrough' | 'attached' | 'responses' } = { kind: 'one-user-message' }): void {
  const fail = (m: string): never => { throw new Error(`mgate-client contract: ${m}`) }
  const kind = expect.kind ?? 'one-user-message'
  const wantPath = kind === 'responses' ? '/v1/responses' : '/v1/chat/completions'
  if (req.method !== 'POST' || req.path !== wantPath) fail(`POST ${wantPath} expected, got ${req.method} ${req.path}`)
  if (!req.hasBearer) fail('Authorization: Bearer <key> is missing')
  if (!/^[0-9a-f-]{36}$/.test(req.headers['x-request-id'] ?? '')) fail('X-Request-Id (uuid) is missing')
  const b = req.body
  if (!b || typeof b !== 'object') fail('body is not JSON')
  if ('tools' in b || 'tool_choice' in b || 'response_format' in b) fail('tools / tool_choice / response_format must not be sent')
  const m = b.metadata
  if (kind === 'responses') {
    if (!m || !/^\d+$/.test(String(m.mgate_first_token_secs))) fail('metadata.mgate_first_token_secs is required')
    if (b.stream !== true) fail('/v1/responses must be called with stream:true (SSE keeps the connection alive behind proxies that cut silent requests)')
    const extraR = Object.keys(b).filter((k) => !['model', 'input', 'previous_response_id', 'store', 'stream', 'metadata'].includes(k))
    if (extraR.length) fail(`unexpected fields: ${extraR.join(', ')}`)
    if (!Array.isArray(b.input) || b.input.length !== 1 || b.input[0].role !== 'user' || !Array.isArray(b.input[0].content)) fail('input must be ONE user message with a content array')
    const parts = b.input[0].content as Array<{ type: string; file_data?: string; text?: unknown }>
    if (parts[0]?.type !== 'input_text' || typeof parts[0].text !== 'string') fail('the first content part must be input_text')
    if (parts.slice(1).some((p) => p.type !== 'input_file' || !/^data:text\/markdown;base64,/.test(p.file_data ?? ''))) fail('further parts must be input_file with a text/markdown data URL')
    if (parts.length > 2) fail('at most ONE attached file')
  } else {
    if (b.stream !== false) fail('stream must be false')
    if (!m || m.mgate_fresh_thread !== 'true' || !/^\d+$/.test(String(m.mgate_first_token_secs))) fail('metadata.mgate_fresh_thread="true" and mgate_first_token_secs are required')
    const extra = Object.keys(b).filter((k) => !['model', 'stream', 'messages', 'metadata'].includes(k))
    if (extra.length) fail(`unexpected fields: ${extra.join(', ')}`)
    if (!Array.isArray(b.messages) || b.messages.length === 0) fail('messages is empty')
    if (kind === 'one-user-message' && (b.messages.length !== 1 || b.messages[0].role !== 'user' || typeof b.messages[0].content !== 'string')) fail('exactly ONE user message is required')
    if (kind === 'attached') {
      const c = b.messages[0]?.content
      if (b.messages.length !== 1 || b.messages[0].role !== 'user' || !Array.isArray(c) || c.length !== 2 || c[0].type !== 'text' || c[1].type !== 'file') fail('attached: ONE user message = [text, file]')
      if (!/^data:text\/markdown;base64,/.test(c[1].file?.file_data ?? '')) fail('attached: file_data must be a text/markdown data URL')
    }
  }
  const secs = Number(m.mgate_first_token_secs)
  if (secs < 10 || secs > 180) fail('mgate_first_token_secs must be 10..180')
}
