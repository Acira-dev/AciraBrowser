// SPDX-License-Identifier: AGPL-3.0-only
// Small pure helpers shared by the runtime (ids, hashing, origins, sanitizing, abort races).

import { createHash, randomUUID } from 'node:crypto'
import { deliveryKey, registrableDomain } from '../policy/site-identity'
import { maskForCard, revealHidden } from './visible-text'

export const sha256Hex = (input: string): string => createHash('sha256').update(input, 'utf8').digest('hex')

/** A stored message row's `ui` is a message the model and the panel can read: an object with a role and a list of parts (a damaged row, or one another build wrote, is not). */
export function isStoredMessage(ui: unknown): ui is import('ai').UIMessage {
  return !!ui && typeof ui === 'object' && typeof (ui as { role?: unknown }).role === 'string' && Array.isArray((ui as { parts?: unknown }).parts)
}

export function newId(prefix: string): string {
  return `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 16)}`
}

/** Stable JSON: sorted keys, undefined dropped. Used for digests so key order never changes a hash. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortValue(value)) ?? 'null'
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue)
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[key]
      if (v !== undefined) out[key] = sortValue(v)
    }
    return out
  }
  return value
}

export function originOf(url: string | undefined): string | undefined {
  if (!url) return undefined
  try {
    const parsed = new URL(url)
    return parsed.origin === 'null' ? parsed.protocol : parsed.origin
  } catch {
    return undefined
  }
}

/** Registrable domain (eTLD+1) of an origin or URL; hostname for IPs/localhost; the input when unparseable. */
export function etldPlusOne(originOrUrl: string | undefined): string {
  if (!originOrUrl) return ''
  let host = originOrUrl
  try {
    host = new URL(originOrUrl).hostname
  } catch {
    /* not a URL: treat as a bare host */
  }
  host = host.toLowerCase()
  return registrableDomain(host) // R101 W-GAPS-A: the one site-identity module (ICANN + PRIVATE suffixes), the same function the shell's network guard uses
}

/** R101 SECFIX2: who a page is for the delivery of text typed on it (site-identity `deliveryKey`): its registrable domain, or the exact host on a tenant / user-content platform. */
export function deliveryKeyOf(originOrUrl: string | undefined): string {
  if (!originOrUrl) return ''
  let host = originOrUrl
  try {
    host = new URL(originOrUrl).hostname
  } catch {
    /* not a URL: treat as a bare host */
  }
  return deliveryKey(host)
}

/** Zero-width, bidi and Unicode tag characters (ASCII smuggling) plus C0/C1 controls. */
const INVISIBLE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f​-‏‪-‮⁠-⁤⁦-⁩﻿]|[\u{e0000}-\u{e007f}]/gu

/**
 * Text the step will type or send, as the approval card carries it: WHOLE, line breaks and spacing kept. A character the person could not see is never taken out (it IS typed or
 * sent): it is written as a visible code (visible-text.ts), while the joiners and selectors that emoji and joining scripts need stay as they are.
 */
export function wholeText(input: string, opts: { allSelectors?: boolean } = {}): string {
  return revealHidden(input.replace(/\r\n?/g, '\n'), opts).text
}

/** A material value of a card (what is sent, to whom, what is deleted): hidden characters written as codes, spacing collapsed, cut at `max`. */
export function shownValue(input: unknown, max = Number.MAX_SAFE_INTEGER): string {
  const text = typeof input === 'string' ? input : input === undefined || input === null ? '' : String(input)
  const clean = revealHidden(text).text.replace(/\s+/g, ' ').trim()
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean
}

/** Notes on the card itself that `key` does not hold the whole value (`values.shortened`, a comma list): a surface that only has these values must not offer Allow. */
export function markShortened(values: Record<string, string | number | boolean>, key: string): void {
  const have = typeof values.shortened === 'string' && values.shortened ? values.shortened.split(',') : []
  if (!have.includes(key)) values.shortened = [...have, key].join(',')
}

/** values[key] = the shown form of `raw` (secrets masked by `mask`); a value cut at `max` is noted in `values.shortened`. */
export function putShown(values: Record<string, string | number | boolean>, key: string, raw: string, mask: (text: string) => string, max = Number.MAX_SAFE_INTEGER): void {
  const masked = maskForCard(raw, mask)
  if (shownValue(masked).length > max) markShortened(values, key)
  values[key] = shownValue(masked, max)
}

/** Text that will be shown to the user as a quoted value (never as instructions). */
export function sanitizeValue(input: unknown, max = 80): string {
  const text = typeof input === 'string' ? input : input === undefined || input === null ? '' : String(input)
  const clean = text.replace(INVISIBLE, '').replace(/\s+/g, ' ').trim()
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean
}

export interface Deferred<T> {
  promise: Promise<T>
  resolve(value: T): void
  reject(reason?: unknown): void
}

export function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

export const ABORTED = Symbol('aborted')

/** Resolves to the promise's value, or ABORTED as soon as the signal fires (the promise keeps running). */
export function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T | typeof ABORTED> {
  if (signal.aborted) return Promise.resolve(ABORTED)
  return new Promise((resolve, reject) => {
    const onAbort = () => resolve(ABORTED)
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (v) => {
        signal.removeEventListener('abort', onAbort)
        resolve(v)
      },
      (e) => {
        signal.removeEventListener('abort', onAbort)
        reject(e)
      },
    )
  })
}

/** Resolves with the value or `fallback` after `ms` (the promise keeps running, its rejection is swallowed). */
export function withTimeout<T, F>(promise: Promise<T>, ms: number, fallback: F): Promise<T | F> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms)
    ;(timer as { unref?: () => void }).unref?.()
    promise.then(
      (v) => {
        clearTimeout(timer)
        resolve(v)
      },
      () => {
        clearTimeout(timer)
        resolve(fallback)
      },
    )
  })
}

export function maskEmail(email: string | undefined): string | undefined {
  if (!email) return undefined
  const [local, domain] = email.split('@')
  if (!domain) return undefined
  return `${local.slice(0, 3)}${local.length > 3 ? '...' : ''}@${domain}`
}

/** Abort signal that fires when any input fires. Node >= 20 has AbortSignal.any; keep a tiny fallback. */
export function anySignal(signals: Array<AbortSignal | undefined>): AbortSignal {
  const list = signals.filter((s): s is AbortSignal => !!s)
  const anyFn = (AbortSignal as unknown as { any?: (s: AbortSignal[]) => AbortSignal }).any
  if (anyFn) return anyFn.call(AbortSignal, list)
  const controller = new AbortController()
  for (const s of list) {
    if (s.aborted) {
      controller.abort(s.reason)
      break
    }
    s.addEventListener('abort', () => controller.abort(s.reason), { once: true })
  }
  return controller.signal
}

/** Runs a host call that should be a promise but may throw synchronously or return a plain value; never rejects. */
export function swallow(fn: () => unknown, onError?: (e: unknown) => void): Promise<void> {
  return Promise.resolve()
    .then(fn)
    .then(
      () => undefined,
      (e) => onError?.(e),
    )
}

export function safeCall<T>(fn: () => T, onError?: (e: unknown) => void): T | undefined {
  try {
    return fn()
  } catch (e) {
    onError?.(e)
    return undefined
  }
}

export function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}…`
}

/**
 * A lease origin pattern covers an origin: the same scheme, host and port, or `scheme://*.host` for any subdomain of host
 * (same rule as the MCP gateway's originAllowed; kept here so the runtime does not depend on the platform layer).
 */
export function originInLease(patterns: readonly string[], origin: string): boolean {
  let target: URL
  try {
    target = new URL(origin)
  } catch {
    return false
  }
  for (const p of patterns) {
    const wild = p.includes('://*.')
    let pat: URL
    try {
      pat = new URL(wild ? p.replace('://*.', '://') : p)
    } catch {
      continue
    }
    if (pat.protocol !== target.protocol || pat.port !== target.port) continue
    if (!wild && pat.hostname === target.hostname) return true
    if (wild && target.hostname.endsWith(`.${pat.hostname}`)) return true
  }
  return false
}
