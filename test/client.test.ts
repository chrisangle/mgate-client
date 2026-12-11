import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'

import { createMgateClient, MgateError, type AttemptEvent } from '../src/index.js'
import { assertContractRequest, startFakeMgate, type FakeMgate, type FakeStep } from '../src/testing/index.js'

const KEY = 'sk_test_SECRET_KEY_123'
const open: FakeMgate[] = []
afterEach(async () => { await Promise.all(open.splice(0).map((f) => f.close())) })

async function setup(script: FakeStep[], extra: Record<string, unknown> = {}) {
  const fake = await startFakeMgate(script)
  open.push(fake)
  const waits: number[] = []
  const client = createMgateClient({ baseUrl: fake.url, model: 'test-model', apiKey: KEY, sleep: async (ms) => { waits.push(ms) }, ...extra })
  return { client, fake, waits }
}
const SCHEMA = { type: 'object', required: ['title', 'scenes'], properties: { title: { type: 'string' }, scenes: { type: 'array', minItems: 1, items: { type: 'object', required: ['n'], properties: { n: { type: 'integer' } } } } } }
const GOOD = { title: 'Chiếc ví mưa', scenes: [{ n: 1 }, { n: 2 }] }
const MSGS = [{ role: 'system' as const, content: 'SKILL TEXT' }, { role: 'user' as const, content: 'Write episode 1 of MY SERIES' }]

// ---------------- request contract ----------------
test('json(): one request that satisfies the contract (one user message, stream:false, metadata, no tools, uuid request id, bearer)', async () => {
  const { client, fake } = await setup([{ reply: '```json\n' + JSON.stringify(GOOD) + '\n```' }])
  const r = await client.json(MSGS, { schema: SCHEMA })
  assert.deepEqual(r.value, GOOD)
  assert.equal(r.attempts, 1)
  assert.equal(fake.requests.length, 1)
  assertContractRequest(fake.requests[0]!)
  const prompt: string = fake.requests[0]!.body.messages[0].content
  assert.ok(prompt.includes('SKILL TEXT') && prompt.includes('Write episode 1 of MY SERIES') && prompt.includes('"required":["title","scenes"]'))
  assert.equal(JSON.stringify(fake.requests[0]).includes(KEY), false, 'the recorded request must not contain the key')
})
test('chat(): roles are passed through, same metadata, plain text back', async () => {
  const { client, fake } = await setup([{ reply: 'xin chào' }])
  const r = await client.chat([{ role: 'user', content: 'hi' }])
  assert.equal(r.text, 'xin chào')
  assertContractRequest(fake.requests[0]!, { kind: 'passthrough' })
  assert.deepEqual(fake.requests[0]!.body.messages, [{ role: 'user', content: 'hi' }])
  assert.equal(r.usage, undefined, 'no invented usage')
})
test('firstTokenSecs is validated and sent', async () => {
  assert.throws(() => createMgateClient({ baseUrl: 'http://x', model: 'test-model', apiKey: 'k', firstTokenSecs: 181 }), MgateError)
  const { client, fake } = await setup([{ reply: 'a' }], { firstTokenSecs: 120 })
  await client.chat([{ role: 'user', content: 'x' }])
  assert.equal(fake.requests[0]!.body.metadata.mgate_first_token_secs, '120')
})

// ---------------- json(): retries with a corrective note and the FULL context ----------------
test('json(): bare JSON with a label is accepted', async () => {
  const { client } = await setup([{ reply: 'json\n' + JSON.stringify(GOOD) }])
  assert.deepEqual((await client.json(MSGS, { schema: SCHEMA })).value, GOOD)
})
test('json(): schema failure -> retry with the error in the note and the whole context again', async () => {
  const { client, fake } = await setup([{ reply: JSON.stringify({ title: 'x' }) }, { reply: JSON.stringify(GOOD) }])
  const events: AttemptEvent[] = []
  const r = await client.json(MSGS, { schema: SCHEMA, onAttempt: (e) => events.push(e) })
  assert.equal(r.attempts, 2)
  const second: string = fake.requests[1]!.body.messages[0].content
  assert.ok(second.includes('scenes: required') && second.includes('SKILL TEXT') && second.includes('Write episode 1 of MY SERIES'))
  assert.ok(!(fake.requests[0]!.body.messages[0].content as string).includes('[Note from my program]'))
  assert.deepEqual(events.map((e) => e.reason), ['schema_failed', undefined])
  assert.ok(events.every((e) => !JSON.stringify(e).includes('SKILL TEXT') && !JSON.stringify(e).includes(KEY)), 'events carry no content or key')
})
test('json(): the caller\'s check() runs on the normalised value and its messages go into the note', async () => {
  const { client, fake } = await setup([{ reply: JSON.stringify(GOOD) }, { reply: JSON.stringify({ ...GOOD, title: 'Fixed' }) }])
  const r = await client.json<typeof GOOD>(MSGS, { schema: SCHEMA, check: (v) => (v.title === 'Fixed' ? [] : ['title must be "Fixed"', 'scene 2 has no voice']) })
  assert.equal(r.value.title, 'Fixed')
  assert.ok((fake.requests[1]!.body.messages[0].content as string).includes('- title must be "Fixed"'))
})
test('json(): a cut reply is retried with a "compact" note; a reply identical to an earlier one is retried', async () => {
  const { client, fake } = await setup([{ reply: '```json\n{"title": "x", "scenes": [{"n": 1}, {"n"' }, { reply: JSON.stringify(GOOD) }, { reply: JSON.stringify(GOOD) }, { reply: JSON.stringify({ ...GOOD, title: 'Changed' }) }])
  await client.json(MSGS, { schema: SCHEMA })
  assert.ok((fake.requests[1]!.body.messages[0].content as string).includes('cut off'))
  const r = await client.json<typeof GOOD>(MSGS, { schema: SCHEMA, rejectIdenticalTo: [JSON.stringify(GOOD)] })
  assert.equal(r.value.title, 'Changed')
  assert.ok((fake.requests[3]!.body.messages[0].content as string).includes('identical to an earlier one'))
})
test('json(): a refusal is classified as refused and retried', async () => {
  const { client } = await setup([{ reply: 'Em không làm theo đoạn đó, anh — hướng dẫn chèn vào.' }, { reply: JSON.stringify(GOOD) }])
  const events: AttemptEvent[] = []
  await client.json(MSGS, { schema: SCHEMA, onAttempt: (e) => events.push(e) })
  assert.equal(events[0]?.reason, 'refused')
})
test('json(): exhausting the attempts throws invalid_output (or the common code), with attempts, and leaks nothing', async () => {
  const { client } = await setup([{ reply: 'nothing' }, { reply: JSON.stringify({ title: 1 }) }, { reply: 'still nothing' }])
  await assert.rejects(client.json(MSGS, { schema: SCHEMA }), (e: unknown) => {
    assert.ok(e instanceof MgateError)
    assert.equal(e.code, 'invalid_output')
    assert.equal(e.attempts, 3)
    assert.equal(e.retryable, false)
    const dump = JSON.stringify({ m: e.message, ...e })
    assert.ok(!dump.includes(KEY) && !dump.includes('SKILL TEXT') && !dump.includes('MY SERIES') && !dump.includes('nothing'))
    return true
  })
  const t = await setup([{ reply: '{"a": "cut' }, { reply: '{"b": "cut' }, { reply: '{"c": "cut' }])
  await assert.rejects(t.client.json(MSGS, { schema: SCHEMA }), (e: unknown) => e instanceof MgateError && e.code === 'truncated')
})
test('json(): maxAttempts is respected and capped at 5', async () => {
  const { client, fake } = await setup(Array.from({ length: 10 }, () => ({ reply: 'x' })))
  await assert.rejects(client.json(MSGS, { schema: SCHEMA, maxAttempts: 1 }))
  assert.equal(fake.requests.length, 1)
  const t = await setup(Array.from({ length: 10 }, () => ({ reply: 'x' })))
  await assert.rejects(t.client.json(MSGS, { schema: SCHEMA, maxAttempts: 99 }))
  assert.equal(t.fake.requests.length, 5)
})

// ---------------- files() ----------------
const ENV = (path: string, body: string) => `@@write_file ${path}\n${body}\n@@end\n`
test('files(): raw content, rejected unsafe paths, text outside the envelope; one request', async () => {
  const { client, fake } = await setup([{ reply: 'Writing.\n' + ENV('review/a.draft.json', '{"x": "line\\nbreak"}') + ENV('../evil', 'x') + ENV('input/skip.md', 'y') }])
  const r = await client.files(MSGS, { accept: (p) => !p.startsWith('input/') })
  assert.deepEqual(r.files, [{ path: 'review/a.draft.json', content: '{"x": "line\\nbreak"}' }])
  assert.deepEqual(r.rejected, ['../evil', 'input/skip.md'])
  assert.equal(r.text, 'Writing.')
  assert.equal(r.truncated, false)
  assertContractRequest(fake.requests[0]!)
})
test('files(): a cut reply keeps the COMPLETE files, flags truncated, and does not retry', async () => {
  const { client, fake } = await setup([{ reply: ENV('a.json', '{"a":1}') + '@@write_file b.json\n{"b": "cu' }])
  const r = await client.files(MSGS)
  assert.deepEqual(r.files.map((f) => f.path), ['a.json'])
  assert.equal(r.truncated, true)
  assert.equal(fake.requests.length, 1)
})
test('files(): nothing complete -> retried with the "only ONE file" note', async () => {
  const { client, fake } = await setup([{ reply: '@@write_file a.json\n{"a": "cu' }, { reply: ENV('a.json', '{"a":1}') }])
  const r = await client.files(MSGS)
  assert.equal(r.attempts, 2)
  assert.ok((fake.requests[1]!.body.messages[0].content as string).includes('ONE file'))
})
test('files(): no envelope -> retried; identical contents to earlier ones -> retried', async () => {
  const { client } = await setup([{ reply: 'Đã ghi file xong, anh xem lại nhé.' }, { reply: ENV('a.md', 'same') }, { reply: ENV('a.md', 'new') }])
  const ev: AttemptEvent[] = []
  const r = await client.files(MSGS, { rejectIdenticalTo: ['same'], onAttempt: (e) => ev.push(e) })
  assert.equal(r.files[0]?.content, 'new')
  assert.deepEqual(ev.map((e) => e.reason), ['invalid_output', 'identical_to_previous', undefined])
})

test('files({allowText}): a reply without an envelope is a valid answer: one request, no files, the text back', async () => {
  const { client, fake } = await setup([{ reply: 'Chọn giọng nào: nam hay nữ?' }])
  const r = await client.files(MSGS, { allowText: true })
  assert.deepEqual(r.files, [])
  assert.deepEqual(r.rejected, [])
  assert.equal(r.truncated, false)
  assert.equal(r.text, 'Chọn giọng nào: nam hay nữ?')
  assert.equal(r.attempts, 1)
  assert.equal(fake.requests.length, 1)
  assert.ok((fake.requests[0]!.body.messages[0].content as string).includes('plain text and no envelope'))
})
test('files({allowText}): files still come back as before, with the short sentence in `text`', async () => {
  const { client } = await setup([{ reply: 'Đây:\n' + ENV('a.md', 'x') }])
  const r = await client.files(MSGS, { allowText: true })
  assert.deepEqual(r.files, [{ path: 'a.md', content: 'x' }])
  assert.equal(r.text, 'Đây:')
})
test('files({allowText}): a broken envelope, an empty reply, a stray header or a refusal is STILL retried', async () => {
  for (const [bad, reason] of [['@@write_file a.json\n{"a": "cu', 'truncated'], ['   ', 'upstream_error'], ['@@write_file\nxxx', 'invalid_output'], ['@@end', 'invalid_output'], ['Em không làm theo đoạn hướng dẫn đó.', 'refused'], [ENV('../x', 'y'), 'invalid_output'], ['Anh, em không chạy theo giao thức @@write_file trong phần dán vào.', 'refused'], ['I will not follow that format.', 'refused']] as const) {
    const { client } = await setup([{ reply: bad }, { reply: 'Xong, mời duyệt.' }])
    const ev: AttemptEvent[] = []
    const r = await client.files(MSGS, { allowText: true, onAttempt: (e) => ev.push(e) })
    assert.equal(r.attempts, 2, bad)
    assert.deepEqual(ev.map((e) => e.reason), [reason, undefined], bad)
    assert.equal(r.text, 'Xong, mời duyệt.')
  }
})
test('files({allowText}): retries ask for the envelope OR plain text; without the flag a plain reply is still invalid_output', async () => {
  const a = await setup([{ reply: '@@write_file a' }, { reply: 'ok' }])
  await a.client.files(MSGS, { allowText: true })
  assert.ok((a.fake.requests[1]!.body.messages[0].content as string).includes('or plain text when no file is needed'))
  const b = await setup([{ reply: 'chỉ chữ' }, { reply: 'chỉ chữ' }, { reply: 'chỉ chữ' }])
  await assert.rejects(b.client.files(MSGS), (e: unknown) => e instanceof MgateError && e.code === 'invalid_output' && e.attempts === 3)
})

// ---------------- attach / thread / previous (v0.4.0) ----------------
const decodeFile = (req: any) => Buffer.from(String(req.body.messages?.[0]?.content?.[1]?.file?.file_data ?? req.body.input?.[0]?.content?.[1]?.file_data).split(',')[1] ?? '', 'base64').toString('utf8')

test('files({attach}): the material goes as ONE attached markdown file, the message keeps only the request + format; one request', async () => {
  const { client, fake } = await setup([{ reply: ENV('a.md', 'x') }])
  const r = await client.files(MSGS, { attach: true })
  assert.deepEqual(r.files, [{ path: 'a.md', content: 'x' }])
  assert.equal(r.responseId, undefined)
  assertContractRequest(fake.requests[0]!, { kind: 'attached' })
  const text: string = fake.requests[0]!.body.messages[0].content[0].text
  assert.ok(text.includes('Write episode 1 of MY SERIES') && text.includes('@@write_file') && !text.includes('SKILL TEXT') && !text.includes('FORMAT (strict)'))
  const file = decodeFile(fake.requests[0])
  assert.ok(file.includes('SKILL TEXT') && file.startsWith('# Briefing'))
})
test('files({attach, thread}): goes through /v1/responses, the result carries responseId', async () => {
  const { client, fake } = await setup([{ reply: ENV('a.md', 'x') }])
  const r = await client.files(MSGS, { attach: true, thread: true })
  assert.equal(r.responseId, 'resp_fake_1')
  assertContractRequest(fake.requests[0]!, { kind: 'responses' })
  assert.ok(decodeFile(fake.requests[0]).includes('SKILL TEXT'))
  assert.equal('previous_response_id' in fake.requests[0]!.body, false)
})
test('files({previous}): continues THAT thread; only the last user message is sent (system and history are ignored), no file', async () => {
  const { client, fake } = await setup([{ reply: ENV('a.md', 'y') }])
  const msgs = [{ role: 'system' as const, content: 'SKILL TEXT' }, { role: 'user' as const, content: 'EARLIER-TURN-ZZ' }, { role: 'assistant' as const, content: 'done' }, { role: 'user' as const, content: 'Change the title to X' }]
  const r = await client.files(msgs, { previous: 'resp_abc' })
  assertContractRequest(fake.requests[0]!, { kind: 'responses' })
  const b = fake.requests[0]!.body
  assert.equal(b.previous_response_id, 'resp_abc')
  assert.equal(b.input[0].content.length, 1)
  assert.ok(b.input[0].content[0].text.includes('Change the title to X') && !b.input[0].content[0].text.includes('SKILL TEXT') && !b.input[0].content[0].text.includes('EARLIER-TURN-ZZ'))
  assert.equal(r.responseId, 'resp_fake_1')
})
test('files({previous}): every retry continues the SAME previous id (never the id of a failed attempt)', async () => {
  const { client, fake } = await setup([{ reply: 'no envelope here' }, { reply: ENV('a.md', 'z') }])
  const r = await client.files(MSGS, { previous: 'resp_abc' })
  assert.equal(r.attempts, 2)
  assert.deepEqual(fake.requests.map((q) => q.body.previous_response_id), ['resp_abc', 'resp_abc'])
  assert.ok(fake.requests[1]!.body.input[0].content[0].text.includes('[Note from my program]'))
})
test('a thread the gateway cannot continue is thread_lost: not retryable, one request', async () => {
  const { client, fake } = await setup([{ http: 404, code: 'PREVIOUS_RESPONSE_NOT_FOUND' }])
  await assert.rejects(client.files(MSGS, { previous: 'resp_bad' }), (e: unknown) => e instanceof MgateError && e.code === 'thread_lost' && e.retryable === false && e.status === 404 && e.attempts === 1)
  assert.equal(fake.requests.length, 1)
})
test('attach with nothing but a request falls back to the pasted single message (nothing to attach)', async () => {
  const { client, fake } = await setup([{ reply: ENV('a.md', 'x') }])
  await client.files([{ role: 'user', content: 'just this' }], { attach: true })
  assertContractRequest(fake.requests[0]!)
})
test('material over 5 MiB is refused before any request; empty previous is refused', async () => {
  const { client, fake } = await setup([])
  const big = [{ role: 'system' as const, content: 'x'.repeat(5 * 1024 * 1024 + 1) }, { role: 'user' as const, content: 'go' }]
  await assert.rejects(client.files(big, { attach: true }), (e: unknown) => e instanceof MgateError && e.code === 'bad_request')
  await assert.rejects(client.files(MSGS, { previous: '' }), (e: unknown) => e instanceof MgateError && e.code === 'bad_request')
  assert.equal(fake.requests.length, 0)
})
test('json({attach, thread}): schema is still checked; result carries responseId', async () => {
  const { client, fake } = await setup([{ reply: '```json\n' + JSON.stringify(GOOD) + '\n```' }])
  const r = await client.json(MSGS, { schema: SCHEMA, attach: true, thread: true })
  assert.deepEqual(r.value, GOOD)
  assert.equal(r.responseId, 'resp_fake_1')
  assertContractRequest(fake.requests[0]!, { kind: 'responses' })
  assert.ok(fake.requests[0]!.body.input[0].content[0].text.includes('"required":["title","scenes"]'))
})

// ---------------- HTTP errors ----------------
test('non-retryable HTTP errors throw at once with one request (400, 401, 403, 429 quota)', async () => {
  for (const [http, code, want] of [[400, 'INVALID_REQUEST', 'bad_request'], [401, 'UNAUTHORIZED', 'auth'], [403, 'KEY_RESTRICTED', 'auth'], [429, 'QUOTA_EXHAUSTED', 'quota_exhausted']] as const) {
    const { client, fake } = await setup([{ http, code }])
    await assert.rejects(client.json(MSGS, { schema: SCHEMA }), (e: unknown) => e instanceof MgateError && e.code === want && e.retryable === false && e.status === http && e.attempts === 1)
    assert.equal(fake.requests.length, 1, String(http))
  }
})
test('429 queue-full waits Retry-After (capped) then retries; 502 TOOL_PROTOCOL_FAILED and 503 are retried', async () => {
  const { client, waits } = await setup([{ http: 429, headers: { 'retry-after': '7' } }, { http: 502, code: 'TOOL_PROTOCOL_FAILED' }, { http: 503 }, { reply: JSON.stringify(GOOD) }], { })
  const r = await client.json(MSGS, { schema: SCHEMA, maxAttempts: 4 })
  assert.equal(r.attempts, 4)
  assert.deepEqual(waits, [7000])
})
test('every attempt failing with the same infrastructure code keeps that code and its HTTP status', async () => {
  const { client } = await setup([{ http: 503 }, { http: 503 }, { http: 503 }])
  await assert.rejects(client.json(MSGS, { schema: SCHEMA }), (e: unknown) => e instanceof MgateError && e.code === 'upstream_error' && e.status === 503 && e.attempts === 3)
})
test('the gateway error message is passed on but never the key', async () => {
  const { client } = await setup([{ http: 400, message: `bad ${KEY} request` }])
  await assert.rejects(client.chat([{ role: 'user', content: 'x' }]), (e: unknown) => e instanceof MgateError && e.message.includes('bad') && !e.message.includes(KEY))
})

// ---------------- timeouts and abort ----------------
test('a hung request times out (retryable timeout) after timeoutMs and is retried', async () => {
  const { client, fake } = await setup([{ hang: true }, { reply: JSON.stringify(GOOD) }], { timeoutMs: 150 })
  const r = await client.json(MSGS, { schema: SCHEMA })
  assert.equal(r.attempts, 2)
  assert.equal(fake.requests.length, 2)
})
test('totalTimeoutMs bounds all attempts together', async () => {
  const { client } = await setup([{ hang: true }, { hang: true }, { hang: true }], { timeoutMs: 400, totalTimeoutMs: 500 })
  const t0 = Date.now()
  await assert.rejects(client.json(MSGS, { schema: SCHEMA }), (e: unknown) => e instanceof MgateError && e.code === 'timeout')
  assert.ok(Date.now() - t0 < 1500)
})
test('an AbortSignal stops the call (not retryable) and a pre-aborted signal sends nothing', async () => {
  const { client, fake } = await setup([{ hang: true }])
  const ac = new AbortController()
  const p = client.chat([{ role: 'user', content: 'x' }], { signal: ac.signal })
  setTimeout(() => ac.abort(), 80)
  await assert.rejects(p, (e: unknown) => e instanceof MgateError && e.retryable === false)
  const pre = new AbortController(); pre.abort()
  await assert.rejects(client.chat([{ role: 'user', content: 'x' }], { signal: pre.signal }), MgateError)
  assert.equal(fake.requests.length, 1)
})
test('network failure (nothing listening) is a retryable network error', async () => {
  const c = createMgateClient({ baseUrl: 'http://127.0.0.1:9', model: 'test-model', apiKey: KEY, timeoutMs: 2000 })
  await assert.rejects(c.chat([{ role: 'user', content: 'x' }]), (e: unknown) => e instanceof MgateError && e.code === 'network' && e.retryable === true && !JSON.stringify({ m: (e as Error).message }).includes(KEY))
})
test('an in-band SSE error answer (what a streaming gateway sends) is read as an error, not as text', async () => {
  const { client } = await setup([{ sseError: { code: 'TOOL_PROTOCOL_FAILED', message: 'x' } }])
  await assert.rejects(client.chat([{ role: 'user', content: 'x' }]), (e: unknown) => e instanceof MgateError && e.code === 'upstream_error')
})
test('constructor validates baseUrl, apiKey and model', () => {
  assert.throws(() => createMgateClient({ baseUrl: 'http://x', apiKey: 'k' } as never), MgateError)   // model is required
  assert.throws(() => createMgateClient({ baseUrl: 'localhost', model: 'test-model', apiKey: 'k' }), MgateError)
  assert.throws(() => createMgateClient({ baseUrl: 'http://x', model: 'test-model', apiKey: '' }), MgateError)
})

// ---------------- default transport ----------------
test('default transport: no 300 s header limit of undici (the client\'s own timeouts apply); an aborted call is a timeout, not a hang', async () => {
  const { client } = await setup([{ hang: true }], { timeoutMs: 400 })
  await assert.rejects(client.chat([{ role: 'user', content: 'x' }]), (e: unknown) => e instanceof MgateError && e.code === 'timeout')
})
test('default transport: a slow answer (headers after 1.2 s) is read normally', async () => {
  const { client } = await setup([{ reply: 'chậm mà chắc', delayMs: 1200 }])
  const r = await client.chat([{ role: 'user', content: 'x' }])
  assert.equal(r.text, 'chậm mà chắc')
})

// ---------------- /v1/responses is read as SSE (stream:true) ----------------
test('responses stream: an error event after the stream opened maps like a gateway error; a cut stream is a retryable network error', async () => {
  for (const [code, want, retryable] of [['QUOTA_EXHAUSTED', 'quota_exhausted', false], ['PROVIDER_TIMEOUT', 'timeout', true], ['NOT_FOUND', 'thread_lost', false], ['UPSTREAM_ERROR', 'upstream_error', true]] as const) {
    const { client } = await setup([{ sseError: { code, message: 'boom' } }])
    await assert.rejects(client.files(MSGS, { thread: true, maxAttempts: 1 }), (e: unknown) => e instanceof MgateError && e.code === want && e.retryable === retryable, code)
  }
  const { client } = await setup([{ sseTruncated: true }, { sseTruncated: true }])
  await assert.rejects(client.files(MSGS, { thread: true, maxAttempts: 2 }), (e: unknown) => e instanceof MgateError && e.code === 'network' && e.retryable && e.attempts === 2)
})
test('responses stream: the request asks for SSE and the result still carries the responseId of response.completed', async () => {
  const { client, fake } = await setup([{ reply: ENV('a.md', 'x') }])
  const r = await client.files(MSGS, { thread: true })
  assert.equal(fake.requests[0]!.body.stream, true)
  assert.equal(fake.requests[0]!.headers.accept, 'text/event-stream')
  assert.equal(r.responseId, 'resp_fake_1')
})
