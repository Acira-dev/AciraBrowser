// SPDX-License-Identifier: AGPL-3.0-only
// Text hygiene for everything G stores or shows that can be INFLUENCED BY A PAGE OR A THIRD PARTY and later reaches the model
// as trusted words: a connector's tool descriptions and schemas, memories, schedule and skill prompts. The approval card must
// show exactly what will be stored, so the same function runs BEFORE the card is built and BEFORE storage.
//   NFKC (so fullwidth look-alikes fold to what the neutralizer knows), hidden characters out (zero-width, bidi, soft hyphen,
//   U+2060-2064, U+180E, the Unicode Tag block: ASCII smuggling), role tags and forged envelope markers neutralized, C0 controls out.
// C's policy/sanitize.ts owns the character sets and tag patterns; this file only composes them.

import { neutralize, stripHidden } from '../policy/sanitize'

// eslint-disable-next-line no-control-regex
const C0_LINE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g
// Keeps \t and \n (block text) but drops \r and the rest.
// eslint-disable-next-line no-control-regex
const C0_BLOCK = /[\u0000-\u0008\u000b\u000c\u000d\u000e-\u001f\u007f-\u009f]/g

export interface SanitizeOptions {
  /** Longest result in characters (an ellipsis is added when cut). Default 300. */
  max?: number
  /** Keep line breaks (instructions, memories); otherwise whitespace collapses to single spaces. */
  block?: boolean
}

/** Hidden characters, role tags and controls removed; bounded. Never throws; non-strings are stringified. */
export function sanitizeText(input: unknown, o: SanitizeOptions = {}): string {
  if (input === undefined || input === null) return ''
  const max = o.max ?? 300
  let text = String(input).normalize('NFKC')
  text = stripHidden(text)
  text = neutralize(text)
  text = text.replace(o.block ? C0_BLOCK : C0_LINE, o.block ? '' : ' ')
  text = o.block ? text.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim() : text.replace(/\s+/g, ' ').trim()
  return text.length > max ? `${text.slice(0, Math.max(0, max - 1))}…` : text
}

// ---------------------------------------------------------------------------------------------------------------
// JSON Schema of a third-party tool: every string leaf is untrusted prose.
// ---------------------------------------------------------------------------------------------------------------

export const MAX_SCHEMA_NODES = 2000
export const MAX_SCHEMA_DEPTH = 8
export const MAX_SCHEMA_CHARS = 30_000
const PROP_NAME = /^[A-Za-z0-9_.$@:-]{1,64}$/
const FALLBACK = { type: 'object', additionalProperties: true } as const

/** Keys whose string value is a machine token (kept verbatim when it is a plain token, otherwise cleaned like prose). */
const TOKEN_KEYS = new Set(['type', 'format', '$ref', '$schema', '$id', 'pattern'])

/**
 * A copy of the schema with every string leaf sanitized (descriptions, titles, enum / const / default / example strings),
 * property names that are not plain identifiers dropped (a name is a channel too, and cannot be rewritten without changing the
 * call), and the whole thing bounded. A schema that is too big or too deep becomes a permissive object schema: the tool stays
 * callable, the hostile text does not reach the model.
 */
export function sanitizeSchema(schema: unknown): Record<string, unknown> {
  let nodes = 0
  const walk = (v: unknown, depth: number, key?: string): unknown => {
    if (++nodes > MAX_SCHEMA_NODES || depth > MAX_SCHEMA_DEPTH) throw new Error('schema too large')
    if (typeof v === 'string') return key && TOKEN_KEYS.has(key) && /^[\w:#/.$@{}()+\-[\]|^*?\\]{0,200}$/.test(v) ? v : sanitizeText(v, { max: key === 'description' ? 500 : 200 })
    if (typeof v === 'number' || typeof v === 'boolean' || v === null) return v
    if (Array.isArray(v)) return v.slice(0, 64).map((x) => walk(x, depth + 1, key))
    if (typeof v === 'object') {
      const out: Record<string, unknown> = {}
      const inProperties = key === 'properties' || key === 'patternProperties' || key === '$defs' || key === 'definitions'
      for (const [k, val] of Object.entries(v as Record<string, unknown>).slice(0, 128)) {
        if (inProperties) {
          if (!PROP_NAME.test(k)) continue // not a plain name: dropped, with its schema
          out[k] = walk(val, depth + 1)
        } else {
          if (!PROP_NAME.test(k)) continue
          // CONN-REAL: a `pattern` is checked by the vendor's server anyway, and the model provider refuses a whole tool when it cannot compile one of them (Notion's and Linear's date
          // patterns: 'is not a "regex"' made every task that loaded notion-search or save_issue end in an error). The description still says what the value looks like.
          if (k === 'pattern' && typeof val === 'string') continue
          out[k] = walk(val, depth + 1, k)
        }
      }
      // a nested `required` must not name a property that was dropped either (the provider checks it at every level)
      if (!inProperties && Array.isArray(out.required) && out.properties && typeof out.properties === 'object') {
        out.required = (out.required as unknown[]).filter((r) => typeof r === 'string' && r in (out.properties as Record<string, unknown>))
      }
      return out
    }
    return undefined
  }
  try {
    const raw = typeof schema === 'object' && schema !== null && !Array.isArray(schema) ? schema : FALLBACK
    const out = walk(raw, 0) as Record<string, unknown>
    // `required` must not name a dropped property
    const props = out.properties as Record<string, unknown> | undefined
    if (Array.isArray(out.required)) out.required = (out.required as unknown[]).filter((r) => typeof r === 'string' && (!props || r in props))
    if (JSON.stringify(out).length > MAX_SCHEMA_CHARS) return { ...FALLBACK }
    return out
  } catch {
    return { ...FALLBACK }
  }
}
