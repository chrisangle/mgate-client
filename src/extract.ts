/** Pull ONE JSON value out of a model reply that may carry a "json" label, a code fence, prose around it, raw control characters or bad escapes. */
export type Extracted =
  | { status: 'ok'; value: unknown; text: string }
  | { status: 'truncated' }
  | { status: 'none' }

/** Escape raw control characters and fix invalid backslash escapes INSIDE strings; leaves everything else alone. */
export function repairJson(s: string): string {
  let out = ''
  let inStr = false
  for (let i = 0; i < s.length; i++) {
    const c = s[i] as string
    if (!inStr) {
      out += c
      if (c === '"') inStr = true
      continue
    }
    if (c === '"') { out += c; inStr = false; continue }
    if (c === '\\') {
      const n = s[i + 1]
      if (n !== undefined && '"\\/bfnrt'.includes(n)) { out += c + n; i++; continue }
      if (n === 'u' && /^[0-9a-fA-F]{4}$/.test(s.slice(i + 2, i + 6))) { out += s.slice(i, i + 6); i += 5; continue }
      out += '\\\\'
      continue
    }
    const code = c.charCodeAt(0)
    if (code < 0x20) {
      out += c === '\n' ? '\\n' : c === '\r' ? '\\r' : c === '\t' ? '\\t' : '\\u' + code.toString(16).padStart(4, '0')
      continue
    }
    out += c
  }
  return out
}

function parseLenient(s: string): { ok: true; value: unknown } | { ok: false } {
  try { return { ok: true, value: JSON.parse(s) } } catch { /* repair below */ }
  try { return { ok: true, value: JSON.parse(repairJson(s)) } } catch { return { ok: false } }
}

/** Balanced top-level spans starting at `{` or `[`; the last one may be unterminated (cut reply). */
function spans(text: string): Array<{ start: number; end: number | null }> {
  const found: Array<{ start: number; end: number | null }> = []
  let i = 0
  while (i < text.length) {
    const c = text[i]
    if (c !== '{' && c !== '[') { i++; continue }
    const start = i
    let depth = 0
    let inStr = false
    let closed: number | null = null
    for (; i < text.length; i++) {
      const ch = text[i] as string
      if (inStr) {
        if (ch === '\\') i++
        else if (ch === '"') inStr = false
        continue
      }
      if (ch === '"') inStr = true
      else if (ch === '{' || ch === '[') depth++
      else if (ch === '}' || ch === ']') {
        depth--
        if (depth === 0) { closed = i + 1; i++; break }
      }
    }
    found.push({ start, end: closed })
    if (closed === null) break
  }
  return found
}

export function extractJson(text: string): Extracted {
  const t = text ?? ''
  // 1) closed code fences: the longest block that parses
  let best: { value: unknown; text: string } | null = null
  for (const m of t.matchAll(/```(?:json|JSON)?[ \t]*\r?\n?([\s\S]*?)```/g)) {
    const body = (m[1] ?? '').trim()
    if (!body) continue
    const r = parseLenient(body)
    if (r.ok && (!best || body.length > best.text.length)) best = { value: r.value, text: body }
  }
  if (best) return { status: 'ok', ...best }
  // 2) bare JSON (with or without a "json" label, with prose around it): the longest balanced span that parses
  let truncated = false
  for (const sp of spans(t)) {
    if (sp.end === null) { truncated = true; continue }
    const body = t.slice(sp.start, sp.end)
    const r = parseLenient(body)
    if (r.ok && (!best || body.length > best.text.length)) best = { value: r.value, text: body }
  }
  if (best) return { status: 'ok', ...best }
  return truncated ? { status: 'truncated' } : { status: 'none' }
}
