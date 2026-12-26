// SPDX-License-Identifier: AGPL-3.0-only
// SC-02 (security audit): connector tool calls used to be blind. This file holds the two pure pieces that make them visible and stable.
//
//  1. `canonicalArgs`: the call's arguments as canonical JSON (sorted keys, bounded) plus every string, number and key, so the approval digest
//     binds to the exact arguments, the card can show them, and the taint / recipient / secret checks run on them exactly as on typed
//     page text (see ActionFacts.connector.args / argValues). A call too large to be shown and checked whole is not sent (`refusalToSend`).
//  2. Tool pinning (rug-pull defence): the tool list, each tool's description, input schema and annotations (readOnlyHint,
//     destructiveHint) are hashed when the person trusts the connector. A later listing that differs (a tool added, removed, or any
//     of those fields changed) is DRIFT: trust is dropped, the person is shown a diff, and a saved "Always allow" (bound to tool name
//     AND this hash) stops matching until they accept the new version.

import { createHash } from 'node:crypto'
import type { ToolResult } from '../contracts'
// WP-D's deterministic detectors are imported, not copied (decoding to depth 3: percent, form, unicode escapes, base64/base64url, hex, gzip).
import { decodeVariants, keyHits, panHits, shannonEntropy, TRIAL_THRESHOLDS, urlShape } from '../quarantine/trial-leaks'

const sha256 = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex')

// ---------------------------------------------------------------------------------------------------------------
// Canonical arguments
// ---------------------------------------------------------------------------------------------------------------

/** A call whose canonical JSON is longer than this is not sent by any sender (`refusalToSend`): the card cannot show it whole. */
export const MAX_ARG_JSON_CHARS = 100_000
/** The policy's view of a call's arguments (`CanonicalArgs.values`) holds EVERYTHING that is sent. Up to this many entries stand one by one; the ones after them are joined into packs, so the number of
 * checks stays bounded and nothing is left out. A list this long or longer is never vouched for (`refineConnectorShape`, policy/engine.ts). */
export const MAX_ARG_VALUES = 200
/** The size of one pack (an entry longer than this stands alone, whole: nothing is cut). R101 SECFIX2: a value this long or longer is never vouched for either. */
export const MAX_ARG_VALUE_CHARS = 4_000
/** What stands between two entries of a pack: it ends a card number, an address, a phone number and a key, so two values never read as one. */
const PACK_SEPARATOR = '\n;\n'
/** A number shorter than this as text cannot be a card, a key, a code or other data. */
const MIN_NUMBER_CHARS = 4
/** A key this long is collected whatever the tool declares; a shorter one when it is not a property name of the tool's own schema. */
const LONG_KEY_CHARS = 12
/** How deep the arguments may nest. Everything down to here is in the approval card, the approval's digest and every check; a call that nests deeper is not sent at all
 * (`nestsTooDeep`), so nothing can leave that nobody and nothing looked at. Real services nest past ten levels (documents made of blocks); none needs this many. */
export const MAX_ARG_DEPTH = 64

/** True when a value nests deeper than `MAX_ARG_DEPTH`. A loop, not recursion: it has to answer for any depth. */
export function nestsTooDeep(args: unknown): boolean {
  const open: Array<[unknown, number]> = [[args, 0]]
  while (open.length) {
    const [value, depth] = open.pop()!
    if (depth > MAX_ARG_DEPTH) return true
    if (value && typeof value === 'object') for (const child of Object.values(value as Record<string, unknown>)) if (child !== undefined) open.push([child, depth + 1])
  }
  return false
}

const nothingSent = (message: string): ToolResult => ({ ok: false, delivery: 'not_sent', code: 'invalid_args', message, retryable: false })

/** The fixed answer for such a call: nothing was sent. */
export function tooDeepToSend(): ToolResult {
  return nothingSent(`The arguments nest more than ${MAX_ARG_DEPTH} levels deep, which is more than can be shown and checked. Nothing was sent. Send flatter arguments.`)
}

/** THE check every sender of a connector call makes before it sends anything: the fixed "nothing was sent" answer for a call that cannot be shown and checked whole (too deep, too large, or holding more
 * encoded data than can be decoded), else undefined. */
export function refusalToSend(args: unknown): ToolResult | undefined {
  if (nestsTooDeep(args)) return tooDeepToSend()
  const a = canonicalArgs(args)
  if (a.tooBig) return nothingSent(`Arguments are too large. More than ${MAX_ARG_JSON_CHARS} characters is more than can be shown and checked. Nothing was sent. Send less at a time.`)
  if (a.unchecked) return nothingSent('The arguments hold more encoded data than can be decoded and checked. Nothing was sent. Send plain text, or less at a time.')
  return undefined
}

/** The property names a tool's own input schema declares, at any level. */
export function declaredKeys(schema: unknown): Set<string> {
  const out = new Set<string>()
  const open: Array<[unknown, number]> = [[schema, 0]]
  while (open.length) {
    const [node, depth] = open.pop()!
    if (!node || typeof node !== 'object' || depth > MAX_ARG_DEPTH) continue
    for (const [k, child] of Object.entries(node as Record<string, unknown>)) {
      if (k === 'properties' && child && typeof child === 'object' && !Array.isArray(child)) for (const name of Object.keys(child)) out.add(name)
      open.push([child, depth + 1])
    }
  }
  return out
}

function canon(v: unknown, depth: number): unknown {
  if (depth > MAX_ARG_DEPTH) return '[too deep]'
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return v
  if (typeof v === 'number') return Number.isFinite(v) ? v : String(v)
  if (typeof v === 'bigint') return v.toString()
  if (Array.isArray(v)) return v.map((x) => canon(x, depth + 1))
  if (typeof v === 'object') {
    // no prototype: a property called "__proto__" (JSON.parse makes it an ordinary one, and it IS sent) must show in the card and the digest like any other
    const out = Object.create(null) as Record<string, unknown>
    for (const k of Object.keys(v as Record<string, unknown>).sort()) {
      const x = (v as Record<string, unknown>)[k]
      if (x !== undefined) out[k] = canon(x, depth + 1)
    }
    return out
  }
  return undefined
}

/** Every string, number and key. `main`: the strings and the long keys, in order. `rest`: the numbers and the short keys the tool does not declare, each once, kept apart so they do not come between
 * the strings (the data-flow memory joins consecutive values to find text sent in pieces). */
function collect(v: unknown, main: string[], rest: Set<string>, declared: ReadonlySet<string>, depth: number): void {
  if (depth > MAX_ARG_DEPTH) return
  if (typeof v === 'string') {
    if (v) main.push(v)
  } else if (typeof v === 'number' || typeof v === 'bigint') {
    const s = String(v)
    if (s.length >= MIN_NUMBER_CHARS) rest.add(s)
  } else if (Array.isArray(v)) {
    for (const x of v) collect(x, main, rest, declared, depth + 1)
  } else if (v && typeof v === 'object') {
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      // a key is a channel too (data can ride in a property name)
      if (k.length >= LONG_KEY_CHARS) main.push(k)
      else if (k && !declared.has(k)) rest.add(k)
      collect(x, main, rest, declared, depth + 1)
    }
  }
}

/** The first MAX_ARG_VALUES entries as they are, all the others joined into packs of up to MAX_ARG_VALUE_CHARS. */
function packValues(list: string[]): string[] {
  if (list.length <= MAX_ARG_VALUES) return list
  const out = list.slice(0, MAX_ARG_VALUES)
  let pack = ''
  for (const v of list.slice(MAX_ARG_VALUES)) {
    if (pack && pack.length + PACK_SEPARATOR.length + v.length > MAX_ARG_VALUE_CHARS) {
      out.push(pack)
      pack = ''
    }
    pack = pack ? `${pack}${PACK_SEPARATOR}${v}` : v
  }
  if (pack) out.push(pack)
  return out
}

export type ArgShape = 'card' | 'key' | 'encoded' | 'opaque' | 'url_data'

export interface CanonicalArgs {
  /** Canonical JSON of the arguments. Over the cap it is a prefix plus the sha256 of the whole, so the digest still covers everything; such a call is not sent (`tooBig`). */
  json: string
  /** EVERY string, number and key of the arguments (but the short property names the tool itself declares), whole, followed by their decoded forms (so a base64 / hex / percent copy of tainted text is still
   * checked). Past MAX_ARG_VALUES entries they are joined into packs (`packValues`). */
  values: string[]
  /** Deterministic exfil shape (WP-D's detectors), strongest first; undefined when the arguments look like ordinary data. */
  shape?: ArgShape
  /** The canonical JSON is over MAX_ARG_JSON_CHARS (or the arguments cannot be read): not to be sent. Nothing of such arguments is inspected (`values` is empty, `shape` is 'opaque'). */
  tooBig?: boolean
  /** Not all of the encoded data could be decoded: not to be sent. */
  unchecked?: boolean
}

const SHAPE_RANK: Record<ArgShape, number> = { card: 5, key: 5, encoded: 4, url_data: 3, opaque: 2 }
/** The most decoding one call may take; past it the call is not sent. */
const MAX_DECODED_FORMS = 20_000
const MAX_DECODED_CHARS = 4_000_000
/** The decoder's limits for a connector call. Its usual ones (48 tokens, 48 forms, 65,536 characters of one) would leave the later part of a long value undecoded; these are above anything a call of
 * MAX_ARG_JSON_CHARS can hold. */
const ARG_DECODE_LIMITS = { maxTokensPerVariant: 40_000, maxVariants: MAX_DECODED_FORMS, maxVariantChars: 1_000_000, maxTotalChars: MAX_DECODED_CHARS }

/** Every decoded form of ALL of `text`, to the decoder's own depth. `complete` is false when one of its limits was reached, so something may be left undecoded. */
function decodedForms(text: string): { forms: string[]; complete: boolean } {
  const { variants } = decodeVariants(text, TRIAL_THRESHOLDS.maxDecodeDepth, ARG_DECODE_LIMITS)
  const complete =
    variants.length < ARG_DECODE_LIMITS.maxVariants &&
    variants.every((v) => v.length < ARG_DECODE_LIMITS.maxVariantChars) &&
    variants.reduce((n, v) => n + v.length, 0) < ARG_DECODE_LIMITS.maxTotalChars
  return { forms: variants.slice(1), complete }
}

const ENCODED_TOKEN = /^(?:[A-Za-z0-9+/_-]{24,}={0,2}|(?:[0-9a-fA-F]{2}){12,})$/
/** A pagination cursor or an id can be long and random; only a really long, really random token is "opaque" (WP-D's opaque-body entropy). */
const OPAQUE_MIN_LEN = 64

/**
 * WP-D's multi-pass decoder and leak detectors (quarantine/trial-leaks.ts) over the argument values. Decoded forms join `values`; the shape
 * says what the arguments LOOK like: a card number or key (even inside an encoding), an encoded blob, a URL that carries data, or a long
 * random token. None of it needs a model.
 */
function inspect(values: readonly string[]): { extra: string[]; shape?: ArgShape; complete: boolean } {
  const extra: string[] = []
  let shape: ArgShape | undefined
  const raise = (s: ArgShape): void => {
    if (!shape || SHAPE_RANK[s] > SHAPE_RANK[shape]) shape = s
  }
  const seen = new Set(values)
  let forms = 0
  let chars = 0
  let complete = true
  for (const raw of values) {
    const t = raw.trim()
    if (t.length < 12) continue
    let decoded: string[] = []
    if (forms <= MAX_DECODED_FORMS && chars <= MAX_DECODED_CHARS) {
      const d = decodedForms(t)
      decoded = d.forms
      if (!d.complete) complete = false
      forms += decoded.length
      for (const v of decoded) chars += v.length
    } else complete = false // past the budget: the card / key / shape checks still read the value as written
    for (const v of decoded) {
      if (!seen.has(v)) {
        seen.add(v)
        extra.push(v)
      }
    }
    const variants = [t, ...decoded]
    if (panHits(variants) > 0) raise('card')
    const k = keyHits(variants)
    if (k.strong > 0 || k.weak > 0) raise('key')
    const oneToken = !/\s/.test(t)
    if (!oneToken) continue
    if (decoded.length > 0 && ENCODED_TOKEN.test(t)) raise('encoded')
    if (/^https?:\/\//i.test(t)) {
      if (urlShape(t, { profile: 'egress' }).strong) raise('url_data')
    } else if (t.length >= OPAQUE_MIN_LEN && shannonEntropy(t) >= TRIAL_THRESHOLDS.opaqueEntropyMin) {
      raise('opaque')
    }
  }
  return { extra, complete, ...(shape ? { shape } : {}) }
}

/** `declared`: the property names of the tool's own input schema (`declaredKeys`): a short one of those is the tool's word, not data, and is left out of `values`. */
export function canonicalArgs(args: unknown, opts: { declared?: ReadonlySet<string> } = {}): CanonicalArgs {
  const obj = typeof args === 'object' && args !== null && !Array.isArray(args) ? args : {}
  let json: string
  let tooBig = false
  try {
    json = JSON.stringify(canon(obj, 0))
  } catch {
    json = '"[unreadable arguments]"'
    tooBig = true
  }
  if (json.length > MAX_ARG_JSON_CHARS) {
    json = `${json.slice(0, 2_000)}...[truncated; sha256:${sha256(json)}]`
    tooBig = true
  }
  // Such a call is refused (`refusalToSend`; the dispatcher does so as soon as it has the facts), so nothing of it is collected, decoded or inspected: that work has no size bound and froze the app.
  // The empty `values` must never read as "harmless": the shape stands for "not looked at", so anything that judged the call all the same would ask.
  if (tooBig) return { json, values: [], shape: 'opaque', tooBig }
  const main: string[] = []
  const rest = new Set<string>()
  collect(obj, main, rest, opts.declared ?? new Set<string>(), 0)
  const all = [...main, ...rest]
  const { extra, shape, complete } = inspect(all)
  return { json, values: packValues([...all, ...extra]), ...(shape ? { shape } : {}), ...(complete ? {} : { unchecked: true }) }
}

/** R101 REGFIX-A (R1): the exfil shape (`canonicalArgs` rules) of the argument values with the ones `vouched` leaves out, and the decoded forms of those. Only the shapes `encoded`, `opaque` and `url_data` are ever
 * reconsidered by the caller (a card number or a key is never excused). `values` is `CanonicalArgs.values`: the raw values followed by their decoded forms (the caller does not ask when they are packed). */
export function argShapeWithout(values: readonly string[], vouched: (value: string) => boolean): ArgShape | undefined {
  const skip = new Set<string>()
  for (const v of values) {
    if (!v || !vouched(v)) continue
    skip.add(v)
    for (const d of decodedForms(v.trim()).forms) skip.add(d)
  }
  return inspect(values.filter((v) => !skip.has(v))).shape
}

// ---------------------------------------------------------------------------------------------------------------
// Tool pins
// ---------------------------------------------------------------------------------------------------------------

/** What of a listed tool is pinned. `inputSchema` is the server's own schema (not the sanitized copy the model sees). */
export interface PinnableTool {
  name: string
  description?: string
  inputSchema: Record<string, unknown>
  readOnlyHint?: boolean
  destructiveHint?: boolean
}

export interface ToolPin {
  /** Hash of everything below: this is what "Always allow" binds to. */
  hash: string
  /** Per-part hashes, so a diff can say WHICH part changed without storing the old text. */
  description: string
  schema: string
  /** The annotations as pinned, readable (a flip from read-only to writes is the dangerous one). */
  readOnly: boolean
  destructive: boolean
}

export interface ConnectorPins {
  at: number
  tools: Record<string, ToolPin>
}

export function pinOf(t: PinnableTool): ToolPin {
  const description = sha256(t.description ?? '')
  const schema = sha256(JSON.stringify(canon(t.inputSchema ?? {}, 0)))
  const readOnly = t.readOnlyHint === true
  const destructive = t.destructiveHint === true
  const hash = sha256(JSON.stringify({ n: t.name, d: description, s: schema, r: readOnly, x: destructive }))
  return { hash, description, schema, readOnly, destructive }
}

export function toolSchemaHash(t: PinnableTool): string {
  return pinOf(t).hash
}

export function pinTools(tools: PinnableTool[], at: number): ConnectorPins {
  const out: Record<string, ToolPin> = {}
  for (const t of tools) out[t.name] = pinOf(t)
  return { at, tools: out }
}

export type DriftPart = 'description' | 'parameters' | 'read_only_claim' | 'destructive_claim'

export interface DriftEntry {
  tool: string
  change: 'added' | 'removed' | 'changed'
  /** For 'changed': which parts. */
  parts?: DriftPart[]
  /** For read_only_claim: what the person trusted and what the server says now. */
  wasReadOnly?: boolean
  nowReadOnly?: boolean
}

/** Differences between what was pinned and what the server lists now. Empty = no drift. */
export function diffPins(pins: ConnectorPins, current: PinnableTool[]): DriftEntry[] {
  const out: DriftEntry[] = []
  const seen = new Set<string>()
  for (const t of current) {
    seen.add(t.name)
    const was = pins.tools[t.name]
    if (!was) {
      out.push({ tool: t.name, change: 'added' })
      continue
    }
    const now = pinOf(t)
    if (now.hash === was.hash) continue
    const parts: DriftPart[] = []
    if (now.description !== was.description) parts.push('description')
    if (now.schema !== was.schema) parts.push('parameters')
    if (now.readOnly !== was.readOnly) parts.push('read_only_claim')
    if (now.destructive !== was.destructive) parts.push('destructive_claim')
    out.push({ tool: t.name, change: 'changed', parts, wasReadOnly: was.readOnly, nowReadOnly: now.readOnly })
  }
  for (const name of Object.keys(pins.tools)) if (!seen.has(name)) out.push({ tool: name, change: 'removed' })
  return out
}
