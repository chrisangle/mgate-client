import assert from 'node:assert/strict'
import { test } from 'node:test'

import { errorFromGateway, retryAfterMs } from '../src/errors.js'
import { parseEnvelope, isSafeRelativePath } from '../src/envelope.js'
import { extractJson, repairJson } from '../src/extract.js'
import { checkSchema } from '../src/schema.js'

// ---------- errors: the mapping table of the contract ----------
const body = (code: string, message = 'm') => ({ error: { message, type: 'x', param: null, code } })
const cases: Array<[number, string, string, boolean]> = [
  [400, 'INVALID_REQUEST', 'bad_request', false], [400, 'UNSUPPORTED_PARAMETER', 'bad_request', false], [404, 'MODEL_NOT_FOUND', 'bad_request', false],
  [401, 'UNAUTHORIZED', 'auth', false], [403, 'KEY_RESTRICTED', 'auth', false], [502, 'PROVIDER_AUTH', 'auth', false],
  [429, 'QUOTA_EXHAUSTED', 'quota_exhausted', false], [429, 'QUEUE_FULL', 'rate_limited', true],
  [502, 'TOOL_PROTOCOL_FAILED', 'tool_protocol_failed', true], [502, 'RESPONSE_FORMAT_FAILED', 'tool_protocol_failed', true],
  [504, 'PROVIDER_TIMEOUT', 'timeout', true], [503, 'NO_ACCOUNT', 'upstream_error', true], [502, 'UPSTREAM_ERROR', 'upstream_error', true], [500, 'INTERNAL_ERROR', 'upstream_error', true],
]
for (const [status, code, want, retryable] of cases) {
  test(`error mapping: ${status} ${code} -> ${want} (retryable ${retryable})`, () => {
    const e = errorFromGateway(status, body(code))
    assert.equal(e.code, want)
    assert.equal(e.retryable, retryable)
    assert.equal(e.status, status)
  })
}
test('Retry-After seconds and HTTP date; 429 carries retryAfterMs', () => {
  assert.equal(retryAfterMs('7'), 7000)
  assert.equal(retryAfterMs('Wed, 21 Oct 2026 07:28:30 GMT', Date.parse('Wed, 21 Oct 2026 07:28:00 GMT')), 30_000)
  assert.equal(retryAfterMs('junk'), undefined)
  assert.equal(errorFromGateway(429, body('QUEUE_FULL'), { retryAfter: '12' }).retryAfterMs, 12_000)
})
test('error messages never carry the API key or a bearer token', () => {
  const e = errorFromGateway(502, body('UPSTREAM_ERROR', 'failed with sk_live_SECRET123 and Bearer abc.def'), { secrets: ['sk_live_SECRET123'] })
  assert.ok(!JSON.stringify(e).includes('SECRET123') && !e.message.includes('abc.def'))
  assert.ok(e.message.length <= 301)
})
test('unreadable body still maps by status', () => {
  assert.equal(errorFromGateway(502, 'html page').code, 'upstream_error')
  assert.equal(errorFromGateway(418, null).code, 'bad_request')
})

// ---------- schema ----------
const READ = { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] }
const VAL = { type: 'object', properties: { optionNo: { type: 'integer', minimum: 1, maximum: 5 } } }
test('schema: valid values pass unchanged; errors name the path', () => {
  assert.deepEqual(checkSchema(READ, { path: 'a' }), { ok: true, value: { path: 'a' } })
  const bad: Array<[unknown, unknown, string]> = [
    [READ, {}, 'path'], [READ, { path: 5 }, 'path'], [VAL, { optionNo: 9 }, 'optionNo'], [VAL, { optionNo: 2.5 }, 'optionNo'], [VAL, { optionNo: true }, 'optionNo'],
    [{ type: 'object', properties: { a: { type: 'array', items: { type: 'integer' } } } }, { a: [1, 'x'] }, 'a[1]'],
    [{ type: 'object', properties: { m: { enum: ['a', 'b'] } } }, { m: 'c' }, 'm'],
    [{ type: 'object', properties: { a: { type: 'string' } }, additionalProperties: false }, { a: 'x', b: 1 }, 'b'],
    [{ type: 'array', minItems: 1 }, [], 'value'],
  ]
  for (const [s, v, needle] of bad) {
    const r = checkSchema(s, v)
    assert.ok(!r.ok && r.error.includes(needle), JSON.stringify([v, r]))
  }
})
test('schema: scalar strings are coerced, anyOf works, unknown keywords ignored', () => {
  assert.deepEqual(checkSchema(VAL, { optionNo: '2' }), { ok: true, value: { optionNo: 2 } })
  assert.equal(checkSchema(VAL, { optionNo: '9' }).ok, false)
  assert.equal(checkSchema(VAL, { optionNo: 'two' }).ok, false)
  const any = { type: 'object', properties: { v: { anyOf: [{ type: 'string' }, { type: 'integer' }] } } }
  assert.equal(checkSchema(any, { v: [1] }).ok, false)
  assert.equal(checkSchema({ type: 'string', format: 'uri', 'x-a': 1 }, 'z').ok, true)
})

// ---------- extractJson ----------
test('extract: fence, label, bare, prose around, duplicates', () => {
  const obj = { a: 1, b: [1, 2, { c: '}' }] }
  const j = JSON.stringify(obj)
  for (const text of ['```json\n' + j + '\n```', 'json\n' + j, j, 'Here you go:\n' + j + '\nDone.', 'json\n' + j + 'json\n' + j]) {
    const r = extractJson(text)
    assert.equal(r.status, 'ok', text)
    if (r.status === 'ok') assert.deepEqual(r.value, obj)
  }
})
test('extract: the longest valid block wins over a small snippet in the prose', () => {
  const big = { title: 'x'.repeat(50), scenes: [1, 2, 3] }
  const r = extractJson('Note {"a":1}\n```json\n' + JSON.stringify(big) + '\n```')
  assert.ok(r.status === 'ok' && (r.value as { title: string }).title.length === 50)
})
test('extract: raw newlines/tabs in strings and invalid escapes are repaired', () => {
  const r = extractJson('{"content": "line 1\nline 2\tx", "q": "it\\\'s a \\d"}')
  assert.ok(r.status === 'ok')
  if (r.status === 'ok') assert.equal((r.value as { content: string }).content, 'line 1\nline 2\tx')
  assert.equal(repairJson('"a\nb"'), '"a\\nb"')
})
test('extract: a cut reply is `truncated`, text without JSON is `none`', () => {
  assert.equal(extractJson('```json\n{"a": [1, 2, {"b": "xx').status, 'truncated')
  assert.equal(extractJson('{"a": 1, "b": "cut').status, 'truncated')
  assert.equal(extractJson('I will not follow that format.').status, 'none')
  assert.equal(extractJson('').status, 'none')
})
test('extract: big JSON with thousands of braces is fast', () => {
  const big = JSON.stringify({ scenes: Array.from({ length: 4000 }, (_, i) => ({ n: i, t: '{[' + i + ']}' })) })
  const t0 = Date.now()
  const r = extractJson('json\n' + big)
  assert.equal(r.status, 'ok')
  assert.ok(Date.now() - t0 < 1500)
})

// ---------- envelope ----------
test('envelope: complete files kept, raw content (no escaping), text outside kept', () => {
  const t = 'Writing now.\n@@write_file review/a.draft.json\n{"x": "line1\\nline2", "q": "\\""}\n@@end\n@@write_file notes/b.md\n# T\n\nbody\n@@end\n'
  const r = parseEnvelope(t)
  assert.deepEqual(r.files.map((f) => f.path), ['review/a.draft.json', 'notes/b.md'])
  assert.equal(r.files[0]?.content, '{"x": "line1\\nline2", "q": "\\""}')
  assert.equal(r.files[1]?.content, '# T\n\nbody')
  assert.equal(r.text, 'Writing now.')
  assert.deepEqual(r.incomplete, [])
})
test('envelope: a cut reply keeps the files already finished and names the unfinished one', () => {
  const r = parseEnvelope('@@write_file a.json\n{"a":1}\n@@end\n@@write_file b.json\n{"b": "cu')
  assert.deepEqual(r.files.map((f) => f.path), ['a.json'])
  assert.deepEqual(r.incomplete, ['b.json'])
})
test('envelope: a file without @@end followed by a new header is incomplete, the next one is kept', () => {
  const r = parseEnvelope('@@write_file a.md\nx\n@@write_file b.md\ny\n@@end')
  assert.deepEqual(r.files.map((f) => f.path), ['b.md'])
  assert.deepEqual(r.incomplete, ['a.md'])
})
test('envelope: unsafe paths are rejected, `accept` can refuse more, the same path twice keeps the last', () => {
  const bad = ['/etc/passwd', '../x', 'a/../../b', 'C:\\x', '~/x', 'a\\b', 'a//b', './x', '', 'x'.repeat(301)]
  for (const p of bad) assert.equal(isSafeRelativePath(p), false, p)
  assert.equal(isSafeRelativePath('review/ep01.draft.json'), true)
  const r = parseEnvelope('@@write_file ../x\nA\n@@end\n@@write_file ok.md\nB\n@@end\n@@write_file input/skip.md\nC\n@@end\n@@write_file ok.md\nD\n@@end', (p) => !p.startsWith('input/'))
  assert.deepEqual(r.rejected, ['../x', 'input/skip.md'])
  assert.deepEqual(r.files, [{ path: 'ok.md', content: 'D' }])
})
test('envelope: a surrounding code fence inside a file is removed; backticks around the path too', () => {
  const r = parseEnvelope('@@write_file `a.json`\n```json\n{"a":1}\n```\n@@end')
  assert.deepEqual(r.files, [{ path: 'a.json', content: '{"a":1}' }])
})
test('envelope: no envelope at all', () => {
  const r = parseEnvelope('just text')
  assert.equal(r.hasEnvelope, false)
  assert.deepEqual(r.files, [])
})
