# mgate-client

TypeScript client for the **m-Gate** LLM gateway (an OpenAI-compatible `POST /v1/chat/completions`). It is for models that cannot call tools reliably: **one call, one answer, the caller does the I/O**. The model returns JSON or files as text; this package checks the answer, retries with a corrective note, and turns every gateway failure into one typed error.

- Zero runtime dependencies, no install scripts (Node >= 20, global `fetch`).
- Each attempt is ONE non-streamed request with ONE user message and a fresh thread; every retry sends the full context again.
- Never logs or throws the API key, the prompt or the model's reply.

## Install

Pinned by git tag (the tag's commit contains the built `dist/`; no build runs on install):

```
pnpm add "mgate-client@git+https://github.com/chrisangle/mgate-client.git#v0.5.0"
```

## Use

```ts
import { createMgateClient, MgateError } from 'mgate-client'

const mgate = createMgateClient({ baseUrl: 'http://127.0.0.1:48653', apiKey: process.env.MGATE_KEY!, model: 'your-model' })

// one JSON value that must satisfy a JSON Schema (and your own rules)
const { value, attempts } = await mgate.json<{ title: string }>(
  [{ role: 'system', content: 'You write episode outlines.' }, { role: 'user', content: 'Outline episode 1.' }],
  { schema: { type: 'object', required: ['title'], properties: { title: { type: 'string' } } }, check: (v) => (v.title ? [] : ['title is empty']) },
)

// files, each in a raw envelope: @@write_file <relative path> ... @@end
const { files, rejected, truncated } = await mgate.files(messages, { accept: (p) => p.startsWith('review/') })

try { await mgate.chat(messages) } catch (e) { if (e instanceof MgateError && e.retryable) { /* try again later */ } }
```

### API

| Call | Result |
|---|---|
| `chat(messages, opts?)` | `{ text, requestId }`: roles passed through, no retries. |
| `json<T>(messages, { schema, check?, maxAttempts = 3, rejectIdenticalTo?, attach?, thread?, previous? })` | `{ value, text, attempts, responseId? }`. Retried when the reply is cut, refused, not JSON, fails the schema, fails `check`, or is identical to an earlier reply. |
| `files(messages, { maxAttempts = 3, accept?, rejectIdenticalTo?, allowText?, attach?, thread?, previous? })` | `{ files, rejected, text, attempts, truncated }`. A file counts as COMPLETE only with its own `@@end`; complete files survive a cut reply (`truncated: true`). Unsafe paths (absolute, `..`, backslashes, control characters, > 300 chars) and paths refused by `accept` land in `rejected`. With `allowText: true` a reply with NO envelope is a valid answer (a question, a closing sentence): `files` is `[]` and `text` is the reply; a broken envelope (cut, missing `@@end`, every path refused), a stray `@@write_file`/`@@end` line, a plain reply that talks about the `@@write_file` protocol, or a refusal is still retried (an empty reply is a retryable `upstream_error`). Without the flag a reply without an envelope is `invalid_output`. |

Options: `baseUrl`, `apiKey`, `model` (all required), `fetch?`, `timeoutMs` (per attempt, default 600 000), `totalTimeoutMs` (all attempts, default `maxAttempts x timeoutMs`), `firstTokenSecs` (10..180, default 180). Per call: `signal?`, `onAttempt?` (one event per attempt with `attempt`, `maxAttempts`, `ms`, `reason?`, `requestId?`; never any content: use it to count real usage).

`messages` are `{ role: 'system' | 'user' | 'assistant', content }`. For `json` and `files` the package merges them into one user message: system messages as a briefing "written by me", earlier turns as a transcript, the last user message as the request, plus the format instructions.

### Long material: `attach`, `thread`, `previous` (v0.4.0)

By default the whole prompt is ONE pasted user message on a fresh thread. For long material (a skill, a bible, earlier drafts) pass `attach: true`: the system messages and earlier turns travel as ONE attached markdown file (≤ 5 MiB, content part `file`, OpenAI chat format) and the message keeps only the request and the format instructions. Measured on the gateway's model: the same ~200 KB material pasted was followed 0/4 and 2/4, attached 3/4, with no refusals, and a 330 KB file is read in ~10 s.

To avoid resending the material on every turn, make the result continuable and continue it:

```ts
const first = await mgate.files(messages, { attach: true, thread: true })            // first.responseId
const edit  = await mgate.files([{ role: 'user', content: 'Set the title to X, return the whole file' }], { previous: first.responseId })
```
`thread: true` (and `previous`) use the gateway's `POST /v1/responses` (called with `stream:true` and read as SSE: headers and `response.created` arrive at once and keepalive comments follow, so a proxy that cuts silent requests, e.g. Cloudflare at ~125 s, does not kill a long answer; an `error` event after the stream opened maps like any gateway error, a stream cut early is a retryable `network` error): `responseId` is the OpenAI `response.id`, `previous` is `previous_response_id`. With `previous` only the LAST user message is sent (system messages and history already live in the thread) and every retry continues the same thread. The thread belongs to one provider account: when the gateway cannot continue it (unknown or foreign id, the account lost it) the call throws `MgateError` code `thread_lost` (not retryable): start again with the full context. The request shape is tested in `mgate-client/testing` (`assertContractRequest(req, { kind: 'attached' | 'responses' })`).

### Errors

`MgateError { code, retryable, status?, requestId?, retryAfterMs?, attempts? }`

| Gateway answer | `code` | `retryable` |
|---|---|---|
| 400, 404 | `bad_request` | no |
| 401, 403, 502 `PROVIDER_AUTH` | `auth` | no |
| 429 `QUOTA_EXHAUSTED` | `quota_exhausted` | no |
| 429 (queue full) | `rate_limited` (`retryAfterMs` from `Retry-After`) | yes |
| 502 `TOOL_PROTOCOL_FAILED` / `RESPONSE_FORMAT_FAILED` | `tool_protocol_failed` | yes |
| 504, `timeoutMs` / `totalTimeoutMs` reached | `timeout` | yes (no after `totalTimeoutMs`) |
| other 5xx | `upstream_error` | yes |
| network failure | `network` | yes |
| 404 `PREVIOUS_RESPONSE_NOT_FOUND` / `NOT_FOUND` (a `previous` thread that cannot be continued) | `thread_lost` | no |
| reply cut / refused / not parsable (client side) | `truncated` / `refused` / `invalid_output` | no after the attempts are used |

If every attempt fails with the same code that code is thrown, otherwise `invalid_output`. The message is the gateway's own sentence or a fixed sentence of this package, with the key and any bearer token redacted.

### What a request looks like

`POST {baseUrl}/v1/chat/completions` with `Authorization: Bearer <apiKey>`, `X-Request-Id: <uuid>` and the body `{ model, stream: false, messages: [<one user message>], metadata: { mgate_fresh_thread: "true", mgate_first_token_secs: "180" } }`. Nothing else is sent (no `tools`, no `response_format`).

## Testing without a gateway

```ts
import { startFakeMgate, assertContractRequest } from 'mgate-client/testing'
const fake = await startFakeMgate([{ reply: '@@write_file a.json\n{"a":1}\n@@end' }, { http: 502, code: 'TOOL_PROTOCOL_FAILED' }])
// point createMgateClient({ baseUrl: fake.url, ... }) at it; fake.requests holds what was sent (never the key); assertContractRequest(fake.requests[0])
await fake.close()
```
Steps: `{ reply, delayMs? }`, `{ http, code?, message?, headers?, delayMs? }`, `{ hang: true }`, `{ sseError }` (what a streaming client would see).

## Development

`pnpm run check` (typecheck + tests), `pnpm run build`. `contract/chat-options.json` is the part of the gateway contract this client depends on (limits, metadata keys, failure codes); `pnpm run sync:contract` refreshes it and the gateway's own tests fail when it drifts. Release: set `version`, `scripts/release.sh vX.Y.Z` (checks, build, tag on a commit that contains `dist/`), `git push origin main vX.Y.Z`.

## License

All rights reserved (see `LICENSE`): the source is public for reference; no permission to use or redistribute it is granted without the owner's written permission.
