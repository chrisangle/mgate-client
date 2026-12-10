/**
 * JSON Schema subset check: the same subset the m-Gate gateway applies: type (one or several), enum, const,
 * minimum/maximum, minLength/maxLength, minItems/maxItems, items, properties, required, additionalProperties:false, anyOf/oneOf.
 * Other keywords are ignored. Lenient on READ (the string "2" for an integer, "true" for a boolean are coerced), strict on what it RETURNS.
 */
export type SchemaResult = { ok: true; value: unknown } | { ok: false; error: string }

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

function isType(v: unknown, t: string): boolean {
  switch (t) {
    case 'string': return typeof v === 'string'
    case 'integer': return typeof v === 'number' && Number.isInteger(v)
    case 'number': return typeof v === 'number' && Number.isFinite(v)
    case 'boolean': return typeof v === 'boolean'
    case 'array': return Array.isArray(v)
    case 'object': return isObj(v)
    case 'null': return v === null
    default: return true
  }
}

function coerce(v: string, types: string[]): unknown {
  if (types.includes('string')) return v
  const s = v.trim()
  if ((types.includes('integer') || types.includes('number')) && /^[+-]?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(s)) {
    const n = Number(s)
    if (types.includes('integer') && Number.isInteger(n) && /^[+-]?\d+$/.test(s)) return n
    if (types.includes('number')) return n
  }
  if (types.includes('boolean') && (s === 'true' || s === 'false')) return s === 'true'
  return v
}

const join = (base: string, key: string) => (base ? `${base}.${key}` : key)
const at = (p: string) => p || 'value'

function walk(schema: unknown, v: unknown, path: string): { v: unknown; err?: string } {
  if (!isObj(schema) || Object.keys(schema).length === 0) return { v }
  for (const key of ['anyOf', 'oneOf'] as const) {
    const alts = schema[key]
    if (Array.isArray(alts)) {
      for (const sub of alts) {
        const r = walk(sub, v, path)
        if (!r.err) return { v: r.v }
      }
      return { v, err: `${at(path)}: matches none of the allowed shapes (${key})` }
    }
  }
  const t = schema.type
  const types = typeof t === 'string' ? [t] : Array.isArray(t) ? t.filter((x): x is string => typeof x === 'string') : []
  if (types.length) {
    if (typeof v === 'string' && !types.some((x) => isType(v, x))) v = coerce(v, types)
    if (!types.some((x) => isType(v, x))) return { v, err: `${at(path)}: must be ${types.join('/')}` }
  }
  if ('const' in schema && JSON.stringify(v) !== JSON.stringify(schema.const)) return { v, err: `${at(path)}: must equal ${JSON.stringify(schema.const)}` }
  if (Array.isArray(schema.enum) && !schema.enum.some((x) => JSON.stringify(x) === JSON.stringify(v))) {
    return { v, err: `${at(path)}: must be one of ${JSON.stringify(schema.enum)}` }
  }
  if (typeof v === 'number') {
    if (typeof schema.minimum === 'number' && v < schema.minimum) return { v, err: `${at(path)}: below the minimum ${schema.minimum}` }
    if (typeof schema.maximum === 'number' && v > schema.maximum) return { v, err: `${at(path)}: above the maximum ${schema.maximum}` }
  }
  if (typeof v === 'string') {
    if (typeof schema.minLength === 'number' && v.length < schema.minLength) return { v, err: `${at(path)}: shorter than ${schema.minLength} characters` }
    if (typeof schema.maxLength === 'number' && v.length > schema.maxLength) return { v, err: `${at(path)}: longer than ${schema.maxLength} characters` }
  }
  if (Array.isArray(v)) {
    if (typeof schema.minItems === 'number' && v.length < schema.minItems) return { v, err: `${at(path)}: needs at least ${schema.minItems} items` }
    if (typeof schema.maxItems === 'number' && v.length > schema.maxItems) return { v, err: `${at(path)}: at most ${schema.maxItems} items` }
    if (isObj(schema.items)) {
      const out: unknown[] = []
      for (const [i, item] of v.entries()) {
        const r = walk(schema.items, item, `${path}[${i}]`)
        if (r.err) return { v, err: r.err }
        out.push(r.v)
      }
      v = out
    }
  }
  if (isObj(v)) {
    const props = isObj(schema.properties) ? schema.properties : {}
    for (const k of Array.isArray(schema.required) ? schema.required : []) {
      if (typeof k === 'string' && !(k in v)) return { v, err: `${join(path, k)}: required` }
    }
    if (schema.additionalProperties === false) {
      for (const k of Object.keys(v)) if (!(k in props)) return { v, err: `${join(path, k)}: property not declared` }
    }
    const out: Record<string, unknown> = { ...v }
    for (const [k, sub] of Object.entries(props)) {
      if (k in v) {
        const r = walk(sub, v[k], join(path, k))
        if (r.err) return { v, err: r.err }
        out[k] = r.v
      }
    }
    v = out
  }
  return { v }
}

export function checkSchema(schema: unknown, value: unknown): SchemaResult {
  const r = walk(schema, value, '')
  return r.err ? { ok: false, error: r.err } : { ok: true, value: r.v }
}
