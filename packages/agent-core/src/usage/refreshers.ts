// SPDX-License-Identifier: AGPL-3.0-only
// USAGE refreshers: the cheap OFFICIAL read of a connection's usage, made with the person's own existing credential for that same provider, and only for providers whose own
// clients read the same thing (Codex CLI /status -> wham/usage; Claude Code /usage -> api/oauth/usage; Gemini CLI /stats -> retrieveUserQuota; OpenRouter's documented
// GET /api/v1/key and /credits). One GET each, no task text, not a model request (so not a model call site: runtime/model-call-sites.ts counts only the model entry points).
// Called only by UsageService.refresh (throttled, on demand). Never logs a token or a response body.

import { CLAUDE_CODE_VERSION, CODEX_ORIGINATOR, type Endpoints, type SubscriptionCredential } from '../providers/subscriptions/defs'
import type { ResolvedProvider } from '../contracts'
import { parseClaudeOauthUsage, parseGeminiQuota, parseOpenRouter, parseWhamUsage } from './parsers'
import type { UsageReading } from './service'

export interface RefresherDeps {
  fetch?: typeof fetch
  now?: () => number
  /** A fresh credential of a signed-in subscription (refreshes it when it is about to expire). */
  credential(id: string): Promise<SubscriptionCredential>
  endpoints(id: string): Endpoints
  /** A connection by its provider id (the key), with its API key when it has one. */
  provider(key: string): ResolvedProvider | undefined
}

const SUB_PREFIX = 'sub-'
const TIMEOUT_MS = 8000

type Run = (signal?: AbortSignal) => Promise<UsageReading | undefined>

/** The refresher of a connection, or undefined when its provider exposes no cheap official usage read. */
export function createRefresherFor(d: RefresherDeps): (key: string) => Run | undefined {
  const f: typeof fetch = d.fetch ?? ((input, init) => fetch(input, init))
  const now = d.now ?? Date.now
  const signalOf = (s?: AbortSignal): AbortSignal => (s ? AbortSignal.any([s, AbortSignal.timeout(TIMEOUT_MS)]) : AbortSignal.timeout(TIMEOUT_MS))
  const json = async (res: Response): Promise<unknown> => {
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined)
      return undefined
    }
    return res.json().catch(() => undefined)
  }

  const chatgpt = (): Run => async (signal) => {
    const cred = await d.credential('chatgpt-codex')
    const api = d.endpoints('chatgpt-codex').api ?? 'https://chatgpt.com/backend-api/codex'
    const base = api.replace(/\/codex\/?$/, '')
    const headers: Record<string, string> = { Authorization: `Bearer ${cred.access}`, accept: 'application/json', originator: CODEX_ORIGINATOR }
    if (cred.accountId) headers['chatgpt-account-id'] = cred.accountId
    const body = (await json(await f(`${base}/wham/usage`, { method: 'GET', headers, signal: signalOf(signal) }))) as unknown
    if (!body) return undefined
    const r = parseWhamUsage(body, now())
    return r.windows.length ? r : undefined
  }

  const claude = (): Run => async (signal) => {
    const cred = await d.credential('claude')
    const origin = new URL(d.endpoints('claude').api ?? 'https://api.anthropic.com/v1').origin
    const headers = { Authorization: `Bearer ${cred.access}`, accept: 'application/json', 'anthropic-beta': 'oauth-2025-04-20', 'user-agent': `claude-cli/${CLAUDE_CODE_VERSION} (external, cli)` }
    const body = await json(await f(`${origin}/api/oauth/usage`, { method: 'GET', headers, signal: signalOf(signal) }))
    if (!body) return undefined
    const windows = parseClaudeOauthUsage(body, now())
    return windows.length ? { windows } : undefined
  }

  const gemini = (): Run => async (signal) => {
    const cred = await d.credential('gemini')
    if (!cred.projectId) return undefined
    const base = d.endpoints('gemini').codeAssist ?? 'https://cloudcode-pa.googleapis.com/v1internal'
    const res = await f(`${base}:retrieveUserQuota`, { method: 'POST', headers: { Authorization: `Bearer ${cred.access}`, 'content-type': 'application/json' }, body: JSON.stringify({ project: cred.projectId }), signal: signalOf(signal) })
    const body = await json(res)
    if (!body) return undefined
    const windows = parseGeminiQuota(body, now())
    return windows.length ? { windows } : undefined
  }

  const openrouter = (apiKey: string, baseUrl?: string): Run => async (signal) => {
    const origin = (() => {
      try {
        return baseUrl ? new URL(baseUrl).origin : 'https://openrouter.ai'
      } catch {
        return 'https://openrouter.ai'
      }
    })()
    // only OpenRouter itself answers these paths; a custom proxy is not asked
    if (origin !== 'https://openrouter.ai') return undefined
    const headers = { Authorization: `Bearer ${apiKey}`, accept: 'application/json' }
    const s = signalOf(signal)
    const [key, credits] = await Promise.all([f(`${origin}/api/v1/key`, { headers, signal: s }).then(json, () => undefined), f(`${origin}/api/v1/credits`, { headers, signal: s }).then(json, () => undefined)])
    const windows = parseOpenRouter(key, credits, now())
    return windows.length ? { windows } : undefined
  }

  return (key) => {
    if (key.startsWith(SUB_PREFIX)) {
      const id = key.slice(SUB_PREFIX.length)
      if (id === 'chatgpt-codex') return chatgpt()
      if (id === 'claude') return claude()
      if (id === 'gemini') return gemini()
      return undefined
    }
    const p = d.provider(key)
    if (p?.kind === 'openrouter' && p.apiKey && !p.subscription && !p.preset) return openrouter(p.apiKey, p.baseUrl)
    return undefined
  }
}
