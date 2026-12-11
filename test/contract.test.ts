import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { createMgateClient, MgateError } from '../src/index.js'
import { errorFromGateway } from '../src/errors.js'
import { assertContractRequest, startFakeMgate } from '../src/testing/index.js'

// contract/chat-options.json is a snapshot of m-Gate's docs/contracts/chat-options.json (`pnpm run sync:contract`).
const C = JSON.parse(readFileSync(new URL('../contract/chat-options.json', import.meta.url), 'utf8'))

test('the metadata keys and the first-token range the client sends are the contract\'s', async () => {
  assert.deepEqual(C.metadata_keys, { fresh_thread: 'mgate_fresh_thread', first_token_secs: 'mgate_first_token_secs' })
  const fake = await startFakeMgate([{ reply: 'a' }])
  try {
    await createMgateClient({ baseUrl: fake.url, model: 'test-model', apiKey: 'k' }).chat([{ role: 'user', content: 'x' }])
    const md = fake.requests[0]!.body.metadata
    assert.deepEqual(Object.keys(md).sort(), Object.values(C.metadata_keys as Record<string, string>).sort())
    assert.equal(md[C.metadata_keys.first_token_secs], '180')
    assert.ok(Number(md[C.metadata_keys.first_token_secs]) <= C.first_token_secs.max && Number(md[C.metadata_keys.first_token_secs]) >= C.first_token_secs.min)
    assertContractRequest(fake.requests[0]!, { kind: 'passthrough' })
  } finally { await fake.close() }
  for (const bad of [C.first_token_secs.min - 1, C.first_token_secs.max + 1]) {
    assert.throws(() => createMgateClient({ baseUrl: 'http://x', model: 'test-model', apiKey: 'k', firstTokenSecs: bad }), MgateError)
  }
  for (const ok of [C.first_token_secs.min, C.first_token_secs.max]) createMgateClient({ baseUrl: 'http://x', model: 'test-model', apiKey: 'k', firstTokenSecs: ok })
})

test('the gateway failure codes of the contract map to the retryable protocol error', () => {
  for (const code of [C.tools_turn.gateway_failure_code, C.response_format.gateway_failure_code]) {
    const e = errorFromGateway(C.tools_turn.gateway_failure_status, { error: { code, message: 'm' } })
    assert.equal(e.code, 'tool_protocol_failed')
    assert.equal(e.retryable, true)
  }
})

test('the per-attempt default timeout is not above the gateway budget plus its margin', () => {
  // client timeoutMs default 600 000 ms = the gateway's tools/response_format budget (total_budget_s)
  assert.equal(600_000 / 1000, C.tools_turn.total_budget_s)
  assert.ok(C.tools_turn.total_budget_s + 60 <= C.gateway_chat_total_timeout_s)
})

test('the client never sends response_format or tools (the client-side loop owns validation and retries)', async () => {
  const fake = await startFakeMgate([{ reply: '```json\n{"a":1}\n```' }])
  try {
    await createMgateClient({ baseUrl: fake.url, model: 'test-model', apiKey: 'k' }).json([{ role: 'user', content: 'x' }], { schema: { type: 'object' } })
    assert.ok(!('response_format' in fake.requests[0]!.body) && !('tools' in fake.requests[0]!.body))
  } finally { await fake.close() }
})

test('the attachment limits and the file part the client sends are the contract\'s', async () => {
  const { MAX_ATTACHMENT_BYTES } = await import('../src/client.js')
  assert.equal(MAX_ATTACHMENT_BYTES, C.context_files.max_file_bytes)
  assert.equal(C.context_files.max_files >= 1, true)
  assert.ok(C.context_files.mime_types.includes('text/markdown'))
  const fake = await startFakeMgate([{ reply: '@@write_file a\nx\n@@end' }])
  try {
    await createMgateClient({ baseUrl: fake.url, model: 'test-model', apiKey: 'k' }).files([{ role: 'system', content: 'S' }, { role: 'user', content: 'U' }], { attach: true })
    const part = fake.requests[0]!.body.messages[0].content[1]
    assert.equal(part.type, 'file')
    assert.ok(C.context_files.mime_types.includes(String(part.file.file_data).slice(5, String(part.file.file_data).indexOf(';'))))
  } finally { await fake.close() }
})
