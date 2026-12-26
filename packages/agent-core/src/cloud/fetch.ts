// SPDX-License-Identifier: AGPL-3.0-only
// A fetch that signs requests to Acira Cloud with the CURRENT session token, and leaves every other address alone.
//   - the token is read per request, so a refresh mid-run is picked up (the provider's apiKey is only a placeholder)
//   - requests to anything outside `functionsUrl` pass through untouched: the session is never sent to another host
//   - a 401 triggers one forced refresh and one retry (string/empty bodies only)
//   - every POST carries a fresh Idempotency-Key, which the proxy's ledger uses so a request is never charged twice
//   - non-OK answers are reported through `onError` (typed) and still returned unchanged for the AI SDK to read
import { CloudError, errorFromResponse } from './errors'
import type { SessionManager } from './session'

export type CloudFetch = typeof fetch

export interface CloudFetchOptions {
  functionsUrl: string
  /** PAY15: with `current`, a request is sent as the person who was signed in when it started, or not at all: never, and above all never a second time, as somebody who signed in meanwhile. */
  session: Pick<SessionManager, 'getAccessToken'> & Partial<Pick<SessionManager, 'current'>>
  fetch?: typeof fetch
  /** Called (and awaited) for every non-OK answer from the cloud, and for sign-in failures, before the response is returned / the error thrown. */
  onError?: (e: CloudError) => void
  /** Called after a successful answer from the cloud, with the URL called (the account service refreshes the credit meter after AI calls). */
  onSuccess?: (url: string) => void
  randomId?: () => string
  /** test seam (default ACCOUNTS_CALL_MS) */
  deadlineMs?: number
}

/**
 * O5 (ruled 17 Dec 2026 by the team): the longest an accounts-service call (the plan, consent, devices, billing ...) may take to START answering. Not the model calls through the Acira AI proxy (`/ai-proxy/`: the
 * providers' stall guard watches those), and never the body once it has started: a stream is not cut.
 */
export const ACCOUNTS_CALL_MS = 15_000
const SLOW_CLOUD = "Acira Cloud didn't answer in time. Try again in a moment."

function urlOf(input: RequestInfo | URL): string {
  return typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url
}

export function createCloudFetch(opts: CloudFetchOptions): CloudFetch {
  const base: typeof fetch = opts.fetch ?? ((...a) => fetch(...a))
  const rootUrl = opts.functionsUrl.replace(/\/+$/, '') + '/'
  const randomId = opts.randomId ?? (() => crypto.randomUUID())

  const send = async (url: string, init: RequestInit, token: string): Promise<Response> => {
    const headers = new Headers(init.headers)
    headers.set('authorization', `Bearer ${token}`)
    if ((init.method ?? 'GET').toUpperCase() === 'POST' && !headers.has('idempotency-key')) headers.set('idempotency-key', randomId())
    const ac = url.includes('/ai-proxy/') ? null : new AbortController() // O5
    let late = false
    const timer = ac ? setTimeout(() => { late = true; ac.abort() }, opts.deadlineMs ?? ACCOUNTS_CALL_MS) : null
    ;(timer as { unref?: () => void } | null)?.unref?.()
    try {
      return await base(url, { ...init, headers, ...(ac ? { signal: init.signal ? AbortSignal.any([init.signal, ac.signal]) : ac.signal } : {}) })
    } catch (e) {
      if (late) throw new CloudError('network', SLOW_CLOUD)
      if ((e as { name?: string })?.name === 'AbortError') throw e
      throw new CloudError('network')
    } finally { if (timer) clearTimeout(timer) }
  }

  const cloudFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = urlOf(input)
    if (!(url + '/').startsWith(rootUrl) && !url.startsWith(rootUrl)) return base(input as RequestInfo, init)
    const { asUser: _as, ...plain } = (init ?? {}) as RequestInit & { asUser?: string }
    const request: RequestInit = init ? plain : (typeof input === 'object' && 'method' in input ? { method: input.method, headers: input.headers, body: input.body as BodyInit | null, signal: input.signal } : {})
    // security review SP-1/SP-3: a caller may name the person the request is for (`asUser`, taken at the press): it then goes as that person or not at all
    const asUser = (init as { asUser?: string } | undefined)?.asUser
    const userId = asUser ?? (await opts.session.current?.())?.userId
    let token: string
    try {
      token = await (userId ? opts.session.getAccessToken({ userId }) : opts.session.getAccessToken())
    } catch (e) {
      if (e instanceof CloudError) await opts.onError?.(e)
      throw e
    }
    let res = await send(url, request, token)
    if (res.status === 401 && (request.body === undefined || request.body === null || typeof request.body === 'string')) {
      try {
        token = await opts.session.getAccessToken({ forceRefresh: true, stale: token, ...(userId ? { userId } : {}) }) // GUARD U8: names the token the service refused: when another request already renewed it, nothing more is spent
        res = await send(url, request, token)
      } catch (e) {
        if (e instanceof CloudError) await opts.onError?.(e)
        throw e
      }
    }
    if (res.ok) opts.onSuccess?.(url)
    else await opts.onError?.(await errorFromResponse(res))
    return res
  }
  return cloudFetch as CloudFetch
}
