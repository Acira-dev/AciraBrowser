// SPDX-License-Identifier: AGPL-3.0-only
// Secrets the MODEL typed (an OTP, a card number, a password it was told in a page) must not survive in the chat:
// the streamed tool-call chunks and the stored messages carry the call's input, so they are scrubbed here before they
// are forwarded to the panel or persisted. Events and the audit trail are already clean (they hold summaries only).
//
// Two layers:
//  1. exact: the dispatcher classifies every call from CDP facts (the target field is a credential / payment / OTP
//     field, or the action class is credential_entry / payment_entry). Such a call's typed values are replaced.
//  2. generic: everything else still passes registered secrets (guard.scrub), card numbers (Luhn), values under
//     secret-looking keys and 4-8 digit codes typed as text. This also covers calls that failed before they had facts.
// The chunk of a call is held back until the dispatcher has classified it (a few milliseconds), never forwarded raw.

import type { UIMessage, UIMessageChunk } from 'ai'
import type { ActionFacts } from '../contracts'
import { canonicalJson } from './util'
import { stripEnvelopeMarkers } from './envelope-strip'

export const HIDDEN = '[hidden]'
const MAX_DEPTH = 8
/** Keys that identify a target rather than carry a typed value; kept even for secret calls. */
const SAFE_KEYS = new Set(['ref', 'tab', 'tabid', 'kind', 'action', 'mode', 'frame', 'direction', 'id', 'index', 'nth', 'type', 'timeout', 'x', 'y'])
const SECRET_KEY = /pass(word|code|phrase)?|otp|cvv|cvc|\bpin\b|secret|token|passwd|one.?time/i
const TYPED_KEY = /^(text|value|keys?|input|answer)$/i
const CLASSES = new Set(['credential_entry', 'payment_entry'])

export function inputKey(tool: string, args: unknown): string {
  let json: string
  try {
    json = canonicalJson(args)
  } catch {
    json = String(args)
  }
  return `${tool}:${json.length > 4000 ? json.slice(0, 4000) : json}`
}

/** True when the facts show the call types into a credential / payment / OTP field (or is classed as such). */
export function isSecretFacts(facts: ActionFacts, actionClass?: string): boolean {
  if (actionClass && CLASSES.has(actionClass)) return true
  const t = facts.target
  if (t && (t.isCredentialField || t.isPaymentField || t.isOtpField)) return true
  return (facts.fields ?? []).some((f) => f.target.isCredentialField || f.target.isPaymentField || f.target.isOtpField)
}

function luhn(digits: string): boolean {
  let sum = 0
  let alt = false
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = digits.charCodeAt(i) - 48
    if (alt) {
      n *= 2
      if (n > 9) n -= 9
    }
    sum += n
    alt = !alt
  }
  return sum % 10 === 0
}

/** Card-number-looking digit runs that pass the Luhn check. */
export function redactCardNumbers(text: string): string {
  return text.replace(/(?<![\d])\d(?:[ -]?\d){12,18}(?![\d])/g, (m) => {
    const digits = m.replace(/[ -]/g, '')
    return digits.length >= 13 && digits.length <= 19 && luhn(digits) ? HIDDEN : m
  })
}

export interface InputScrubber {
  scrub(text: string): string
}

/**
 * SEC-REAL-1: an element ref from the snapshot (`e12`) under a ref-named key (`passwordRef`, `numberRef`, `codeRefs`) is a target id, never
 * a typed value. Hiding it broke the stored history: the next turn re-sent the call and the tool's own schema (/^e\d+$/) refused it, so
 * every run (and every later message of the chat) failed after a vault fill. Only the exact ref shape is kept; anything else is hidden.
 */
const REF_KEY = /refs?$/i
const REF_VALUE = /^e\d{1,9}$/
/** The same for a vault item id (32 hex, handed to the model by list_saved_logins / list_saved_cards): an opaque handle, not the secret. */
const ITEM_KEY = /^itemid$/i
const ITEM_VALUE = /^[0-9a-f]{32}$/

function scrubString(value: string, key: string, secret: boolean, guard: InputScrubber): string {
  if (REF_KEY.test(key) && REF_VALUE.test(value)) return value
  if (ITEM_KEY.test(key) && ITEM_VALUE.test(value)) return value
  const k = key.toLowerCase()
  if (secret && !SAFE_KEYS.has(k)) return value ? HIDDEN : value
  if (value && SECRET_KEY.test(key)) return HIDDEN
  if (TYPED_KEY.test(key) && /^\s*\d{4,8}\s*$/.test(value)) return HIDDEN // looks like a one-time code
  let out = value
  try {
    out = guard.scrub(out)
  } catch {
    /* the guard never blocks display */
  }
  return redactCardNumbers(out)
}

/** A deep copy of a tool input with typed secrets replaced. `secret` = classified as credential / payment / OTP entry. */
export function scrubInput(value: unknown, secret: boolean, guard: InputScrubber, key = '', depth = 0): unknown {
  if (typeof value === 'string') return scrubString(value, key, secret, guard)
  if (value === null || typeof value !== 'object') {
    // numbers typed as a value (a PIN, a card number as a number) under a typed key of a secret call
    if (secret && typeof value === 'number' && !SAFE_KEYS.has(key.toLowerCase())) return HIDDEN
    return value
  }
  if (depth >= MAX_DEPTH) return HIDDEN
  if (Array.isArray(value)) return value.map((v) => scrubInput(v, secret, guard, key, depth + 1))
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = scrubInput(v, secret, guard, k, depth + 1)
  return out
}

type InputChunk = Extract<UIMessageChunk, { type: 'tool-input-available' }>

/** Holds each tool call's input chunk until the dispatcher has classified the call, then forwards it scrubbed. */
export class InputGate {
  private readonly held = new Map<string, { key: string; chunk: InputChunk }>()
  /** key -> secret, set by the dispatcher as soon as facts exist (sticky). */
  private readonly noted = new Map<string, boolean>()
  /** Final classifications that arrived before their chunk did (consumer lag). */
  private readonly early = new Map<string, boolean[]>()
  /** Tool call ids whose typed values were hidden (stored messages hide them the same way). */
  readonly secretCalls = new Set<string>()

  constructor(
    private readonly guard: InputScrubber,
    private readonly append: (chunk: UIMessageChunk) => void,
  ) {}

  /** The dispatcher knows the target of the call (before any refusal): remembered, does not release. */
  note(tool: string, args: unknown, secret: boolean): void {
    const key = inputKey(tool, args)
    this.noted.set(key, this.noted.get(key) === true || secret)
  }

  /** The dispatcher classified the call: release its held chunk (or remember the answer if the chunk is still on its way). */
  classify(tool: string, args: unknown, secret: boolean): void {
    const key = inputKey(tool, args)
    const sticky = this.noted.get(key) === true || secret
    this.noted.set(key, sticky)
    for (const [id, h] of this.held) {
      if (h.key !== key) continue
      this.held.delete(id)
      this.emit(h.chunk, sticky)
      return
    }
    const q = this.early.get(key) ?? []
    q.push(sticky)
    this.early.set(key, q.slice(-8))
  }

  hold(chunk: InputChunk): void {
    const key = inputKey(chunk.toolName, chunk.input)
    const q = this.early.get(key)
    if (q && q.length > 0) {
      const secret = q.shift() === true
      if (q.length === 0) this.early.delete(key)
      this.emit(chunk, secret)
      return
    }
    this.held.set(chunk.toolCallId, { key, chunk })
  }

  /** The call finished (output, error, denial) or its input was rejected: nothing may stay held behind it. */
  release(toolCallId: string): void {
    const h = this.held.get(toolCallId)
    if (!h) return
    this.held.delete(toolCallId)
    this.emit(h.chunk, this.noted.get(h.key) === true)
  }

  flush(): void {
    for (const id of [...this.held.keys()]) this.release(id)
    this.early.clear()
  }

  /** Scrub an input chunk that is not held (tool-input-error). */
  scrubChunk(chunk: UIMessageChunk): UIMessageChunk {
    const c = chunk as { type: string; toolName?: string; input?: unknown }
    if (c.type !== 'tool-input-error' || c.input === undefined) return chunk
    const secret = this.noted.get(inputKey(c.toolName ?? '', c.input)) === true
    return { ...(chunk as object), input: scrubInput(c.input, secret, this.guard) } as UIMessageChunk
  }

  private emit(chunk: InputChunk, secret: boolean): void {
    if (secret) this.secretCalls.add(chunk.toolCallId)
    this.append({ ...chunk, input: scrubInput(chunk.input, secret, this.guard) } as UIMessageChunk)
  }
}

/** Stored messages: every tool part's input is scrubbed the same way (secret calls fully, the rest generically). */
export function scrubMessages(messages: UIMessage[], secretCalls: ReadonlySet<string>, guard: InputScrubber): UIMessage[] {
  return messages.map((m) => {
    let changed = false
    const parts = m.parts.map((p) => {
      const part = p as { type?: string; toolCallId?: string; input?: unknown; rawInput?: unknown; text?: string }
      // LEAK1: the record of the model's words (stored message, history, replay) carries no copy of our own untrusted-content markers
      if ((part.type === 'text' || part.type === 'reasoning') && m.role === 'assistant' && typeof part.text === 'string') {
        const clean = stripEnvelopeMarkers(part.text)
        if (clean === part.text) return p
        changed = true
        return { ...(p as object), text: clean } as unknown as typeof p
      }
      if (typeof part.type !== 'string' || !(part.type.startsWith('tool-') || part.type === 'dynamic-tool')) return p
      if (part.input === undefined && part.rawInput === undefined) return p
      const secret = part.toolCallId !== undefined && secretCalls.has(part.toolCallId)
      const next: Record<string, unknown> = { ...(p as object) }
      if (part.input !== undefined) next.input = scrubInput(part.input, secret, guard)
      if (part.rawInput !== undefined) next.rawInput = scrubInput(part.rawInput, secret, guard)
      changed = true
      return next as unknown as typeof p
    })
    return changed ? ({ ...m, parts } as UIMessage) : m
  })
}
