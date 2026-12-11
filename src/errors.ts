export type MgateErrorCode =
  | 'tool_protocol_failed' | 'upstream_error' | 'truncated' | 'refused' | 'timeout' | 'network'
  | 'auth' | 'rate_limited' | 'quota_exhausted' | 'bad_request' | 'invalid_output'
  /** `previous` points at a thread the gateway can no longer continue (unknown/foreign id, the account lost the thread): start again with the full context */
  | 'thread_lost'

export type AttemptReason = MgateErrorCode | 'schema_failed' | 'check_failed' | 'identical_to_previous'

export interface MgateErrorInit { retryable?: boolean; status?: number; requestId?: string; retryAfterMs?: number; attempts?: number }

/** Never carries the API key, the prompt or the model's reply: `message` is m-Gate's own sentence or a fixed sentence of this package. */
export class MgateError extends Error {
  readonly code: MgateErrorCode
  readonly retryable: boolean
  readonly status?: number
  readonly requestId?: string
  readonly retryAfterMs?: number
  attempts?: number
  constructor(code: MgateErrorCode, message: string, init: MgateErrorInit = {}) {
    super(message)
    this.name = 'MgateError'
    this.code = code
    this.retryable = init.retryable ?? false
    if (init.status !== undefined) this.status = init.status
    if (init.requestId !== undefined) this.requestId = init.requestId
    if (init.retryAfterMs !== undefined) this.retryAfterMs = init.retryAfterMs
    if (init.attempts !== undefined) this.attempts = init.attempts
  }
}

const MAX_MESSAGE = 300

/** Retry-After as seconds or an HTTP date -> milliseconds (capped at one hour); undefined when absent or unreadable. */
export function retryAfterMs(h: string | null | undefined, now = Date.now()): number | undefined {
  if (!h) return undefined
  const s = h.trim()
  if (/^\d{1,6}$/.test(s)) return Math.min(Number(s) * 1000, 3_600_000)
  const t = Date.parse(s)
  return Number.isNaN(t) ? undefined : Math.min(Math.max(t - now, 0), 3_600_000)
}

function cleanMessage(raw: unknown, secrets: string[]): string {
  let m = typeof raw === 'string' && raw.trim() ? raw.trim() : ''
  for (const s of secrets) if (s) m = m.split(s).join('[redacted]')
  m = m.replace(/Bearer\s+\S+/gi, 'Bearer [redacted]')
  return m.length > MAX_MESSAGE ? m.slice(0, MAX_MESSAGE) + '…' : m
}

/** Gateway HTTP error (or an in-band SSE error frame body) -> MgateError. The mapping table below is part of the package contract.*/
export function errorFromGateway(status: number, body: unknown, opts: { retryAfter?: string | null; requestId?: string; secrets?: string[] } = {}): MgateError {
  const e = (body && typeof body === 'object' ? (body as { error?: unknown }).error : undefined) as { message?: unknown; code?: unknown } | undefined
  const gwCode = typeof e?.code === 'string' ? e.code.toUpperCase() : ''
  const msg = cleanMessage(e?.message, opts.secrets ?? [])
  const base = { status, ...(opts.requestId ? { requestId: opts.requestId } : {}) }
  const ra = retryAfterMs(opts.retryAfter)
  const withRa = ra !== undefined ? { retryAfterMs: ra } : {}
  if (status === 401 || status === 403 || gwCode === 'PROVIDER_AUTH' || gwCode === 'KEY_RESTRICTED') {
    return new MgateError('auth', msg || 'm-Gate refused the credentials (check the API key and its restrictions).', { ...base, retryable: false })
  }
  if (status === 429) {
    if (gwCode === 'QUOTA_EXHAUSTED') return new MgateError('quota_exhausted', msg || 'The provider quota is exhausted.', { ...base, retryable: false })
    return new MgateError('rate_limited', msg || 'm-Gate is busy; retry later.', { ...base, retryable: true, ...withRa })
  }
  if (status === 404 && (gwCode === 'PREVIOUS_RESPONSE_NOT_FOUND' || gwCode === 'NOT_FOUND')) {
    return new MgateError('thread_lost', msg || 'The earlier thread cannot be continued; start again with the full context.', { ...base, retryable: false })
  }
  if (gwCode === 'TOOL_PROTOCOL_FAILED' || gwCode === 'RESPONSE_FORMAT_FAILED') {
    return new MgateError('tool_protocol_failed', msg || 'The model did not follow the protocol after every attempt.', { ...base, retryable: true })
  }
  if (status === 504 || gwCode === 'PROVIDER_TIMEOUT' || gwCode === 'GENERATION_TIMEOUT') {
    return new MgateError('timeout', msg || 'The provider did not answer in time.', { ...base, retryable: true })
  }
  if (status >= 500) return new MgateError('upstream_error', msg || 'm-Gate or its provider failed.', { ...base, retryable: true, ...withRa })
  return new MgateError('bad_request', msg || 'm-Gate rejected the request.', { ...base, retryable: false })
}
