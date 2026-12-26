// SPDX-License-Identifier: AGPL-3.0-only
// The authenticated HTTP client the native Google / Microsoft tools use. It adds `Authorization: Bearer <fresh token>` to requests for ONE
// allowed API host list only (a token is never sent anywhere else, and a redirect is followed only to a download host WITHOUT the token),
// bounds every request, and maps failures to fixed codes: nothing a vendor says is passed on as a message.

import { IntegrationError, isSafeApiUrl, type FetchFn } from '../util'

export interface ApiClient {
  /** GET and parse JSON. */
  get(url: string, o?: { headers?: Record<string, string>; signal?: AbortSignal }): Promise<unknown>
  /** POST/PATCH/DELETE with a JSON body. Returns the parsed JSON (or undefined for an empty answer). */
  send(method: 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, body?: unknown, o?: { headers?: Record<string, string>; signal?: AbortSignal }): Promise<unknown>
  /** GET raw text, at most `maxChars`. Follows ONE redirect to an https download address without sending the token there. */
  text(url: string, o?: { maxChars?: number; headers?: Record<string, string>; signal?: AbortSignal }): Promise<string>
}

export interface ApiClientDeps {
  token(): Promise<string>
  /** Hosts the bearer token may be sent to (exact match). */
  hosts: string[]
  fetch?: FetchFn
  timeoutMs?: number
}

function mapStatus(status: number): IntegrationError {
  if (status === 401) return new IntegrationError('needs_reauth', 'Sign in again.')
  if (status === 403) return new IntegrationError('forbidden', 'That account is not allowed to do this (or the permission was not granted).')
  if (status === 404) return new IntegrationError('not_found', 'That item was not found.')
  if (status === 429) return new IntegrationError('rate_limited', 'The service is busy. Try again in a moment.')
  if (status === 400 || status === 422) return new IntegrationError('invalid', 'The service did not accept that request.')
  return new IntegrationError('vendor_error', 'The service could not do that right now.')
}

export function createApiClient(d: ApiClientDeps): ApiClient {
  const f: FetchFn = d.fetch ?? ((u, i) => fetch(u, i))
  const timeoutMs = d.timeoutMs ?? 25_000

  const allowed = (url: string): boolean => {
    if (!isSafeApiUrl(url)) return false
    try {
      return d.hosts.includes(new URL(url).host)
    } catch {
      return false
    }
  }

  async function request(method: string, url: string, o: { body?: unknown; headers?: Record<string, string>; signal?: AbortSignal; manualRedirect?: boolean; auth?: boolean }): Promise<Response> {
    if (o.auth !== false && !allowed(url)) throw new IntegrationError('blocked_url', 'That address is not allowed.')
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    timer.unref?.()
    const onAbort = (): void => controller.abort()
    o.signal?.addEventListener('abort', onAbort, { once: true })
    try {
      const headers: Record<string, string> = { accept: 'application/json', ...(o.headers ?? {}) }
      if (o.auth !== false) headers.authorization = `Bearer ${await d.token()}`
      let body: string | undefined
      if (o.body !== undefined) {
        body = JSON.stringify(o.body)
        headers['content-type'] = 'application/json'
      }
      return await f(url, { method, headers, ...(body !== undefined ? { body } : {}), signal: controller.signal, redirect: o.manualRedirect ? 'manual' : 'error' })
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

  async function readJson(res: Response): Promise<unknown> {
    const buf = await res.arrayBuffer()
    if (buf.byteLength > 8_000_000) throw new IntegrationError('too_large', 'The service answered with too much data.')
    const text = new TextDecoder().decode(buf)
    if (!text.trim()) return undefined
    try {
      return JSON.parse(text)
    } catch {
      return undefined
    }
  }

  return {
    async get(url, o = {}) {
      const res = await request('GET', url, o)
      if (!res.ok) throw mapStatus(res.status)
      return readJson(res)
    },
    async send(method, url, body, o = {}) {
      const res = await request(method, url, { body, ...o })
      if (!res.ok) throw mapStatus(res.status)
      return readJson(res)
    },
    async text(url, o = {}) {
      const max = o.maxChars ?? 200_000
      let res = await request('GET', url, { ...o, headers: { accept: '*/*', ...(o.headers ?? {}) }, manualRedirect: true })
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location') ?? ''
        // A pre-authenticated download address on another host: https only, and the bearer token stays behind.
        if (!loc.startsWith('https://') || !isSafeApiUrl(loc)) throw new IntegrationError('blocked_url', 'That address is not allowed.')
        res = await request('GET', loc, { auth: false, headers: { accept: '*/*' }, ...(o.signal ? { signal: o.signal } : {}) })
      }
      if (!res.ok) throw mapStatus(res.status)
      const buf = new Uint8Array(await res.arrayBuffer())
      const slice = buf.byteLength > max * 4 ? buf.subarray(0, max * 4) : buf
      const text = new TextDecoder().decode(slice)
      return text.length > max ? `${text.slice(0, max)}\n[truncated]` : text
    },
  }
}
