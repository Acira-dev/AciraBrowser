// SPDX-License-Identifier: AGPL-3.0-only
// Small shared helpers of the integrations layer (connector platforms, Google / Microsoft accounts, remote channels).
//   - IntegrationError: an expected failure with a stable code and a sentence that is safe to show (never a vendor's own words).
//   - httpJson: one bounded request (timeout, size cap, https-or-loopback only) that never throws on a non-2xx status and never
//     lets a credential reach an error message.
// Nothing here talks to a network by itself: callers pass `fetch` (a test seam) or the global one.

import { redactSecrets } from '../oauth'
import { isLoopbackHost } from '../loopback'

export class IntegrationError extends Error {
  /** `extra`: plain fields the panel may use next to the message (e.g. a daily limit's plan, cap and retry time); never a secret. */
  constructor(readonly code: string, message: string, readonly extra?: Record<string, string | number | boolean>) {
    super(message)
    this.name = 'IntegrationError'
  }
}

export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>

export const defaultFetch: FetchFn = (url, init) => fetch(url, init)

export interface HttpJsonResult {
  status: number
  ok: boolean
  /** Parsed JSON body, or undefined when the body was empty or not JSON. */
  json: unknown
  text: string
}

export interface HttpJsonOptions {
  fetch?: FetchFn
  method?: string
  headers?: Record<string, string>
  body?: unknown
  /** Sent as is (form encoding etc.); wins over `body`. */
  rawBody?: string | Uint8Array | FormData
  timeoutMs?: number
  /** Largest body accepted, in bytes. Default 5 MB. */
  maxBytes?: number
  signal?: AbortSignal
}

/** An address a credential may be sent to: https anywhere, plain http only to this computer. */
export function isSafeApiUrl(raw: string): boolean {
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    return false
  }
  if (u.username || u.password) return false
  if (u.protocol === 'https:') return true
  return u.protocol === 'http:' && isLoopbackHost(u.hostname)
}

export async function httpJson(url: string, o: HttpJsonOptions = {}): Promise<HttpJsonResult> {
  if (!isSafeApiUrl(url)) throw new IntegrationError('blocked_url', 'That address is not allowed (https only).')
  const f = o.fetch ?? defaultFetch
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), o.timeoutMs ?? 20_000)
  timer.unref?.()
  const onAbort = (): void => controller.abort()
  o.signal?.addEventListener('abort', onAbort, { once: true })
  try {
    const headers: Record<string, string> = { accept: 'application/json', ...(o.headers ?? {}) }
    let body: BodyInit | undefined
    if (o.rawBody !== undefined) body = o.rawBody as BodyInit
    else if (o.body !== undefined) {
      body = JSON.stringify(o.body)
      if (!Object.keys(headers).some((h) => h.toLowerCase() === 'content-type')) headers['content-type'] = 'application/json'
    }
    const res = await f(url, { method: o.method ?? (body === undefined ? 'GET' : 'POST'), headers, ...(body !== undefined ? { body } : {}), signal: controller.signal, redirect: 'error' })
    const buf = new Uint8Array(await res.arrayBuffer())
    if (buf.byteLength > (o.maxBytes ?? 5_000_000)) throw new IntegrationError('too_large', 'The service answered with too much data.')
    const text = new TextDecoder().decode(buf)
    let json: unknown
    try {
      json = text.trim() ? JSON.parse(text) : undefined
    } catch {
      json = undefined
    }
    return { status: res.status, ok: res.ok, json, text }
  } catch (e) {
    if (e instanceof IntegrationError) throw e
    if (o.signal?.aborted) throw new IntegrationError('cancelled', 'Stopped.')
    if (controller.signal.aborted) throw new IntegrationError('timeout', 'The service did not answer in time.')
    throw new IntegrationError('network', 'Could not reach the service.')
  } finally {
    clearTimeout(timer)
    o.signal?.removeEventListener('abort', onAbort)
  }
}

export const clip = (s: unknown, n: number): string => {
  const t = typeof s === 'string' ? s : s === undefined || s === null ? '' : String(s)
  return t.length > n ? `${t.slice(0, Math.max(0, n - 1))}…` : t
}

/** A string from untrusted JSON, bounded; anything else is ''. */
export const str = (v: unknown, max = 500): string => (typeof v === 'string' ? clip(v, max) : '')

export const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})
export const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])

/** A vendor's error text, cleaned of credential-shaped strings and bounded (for logs and `lastError`, never for the model). */
export function safeMessage(e: unknown, fallback = 'Something went wrong.'): string {
  if (e instanceof IntegrationError) return clip(redactSecrets(e.message), 200)
  return fallback
}

export const sleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    const t = setTimeout(resolve, ms)
    t.unref?.()
    signal?.addEventListener('abort', () => {
      clearTimeout(t)
      resolve()
    }, { once: true })
  })
