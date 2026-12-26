// SPDX-License-Identifier: AGPL-3.0-or-later
// "Connected" is shown only after the subscription's own model service has answered one real request with the signed-in token.
// The check goes through the SAME fetch the chat uses (headers, body adaptation, refresh, limit wording), so a request the chat could
// not make cannot pass here. It reads only the HTTP status (the streamed answer is cancelled at once, so it costs next to nothing).
//
//   200            -> connected
//   429            -> connected, with the limit notice up front ("Your ChatGPT plan's usage limit is reached ...")
//   400 about the model -> the next model of the catalog (the catalog is a guess; the plan decides which models exist)
//   401 / 403 / other -> the sign-in is NOT saved; the person reads what the provider answered
//
// Request shape: pi-mono packages/ai/src/api/openai-codex-responses.ts (MIT, Copyright (c) 2025 Mario Zechner) and BrowserOS
// apps/server/src/lib/clients/oauth/codex-fetch.ts (AGPL-3.0-or-later, Copyright 2025 BrowserOS). Modified for Acira.

import { type Endpoints, type SubscriptionCredential, type SubscriptionId, SUBSCRIPTIONS } from './defs'
import { createSubscriptionFetch, failureWords, type ProviderFailure, providerFailure } from './fetch'
import { type FetchLike, SubscriptionError } from './oauth-util'

export interface VerifyIO {
  fetch: FetchLike
  ep: Endpoints
  signal?: AbortSignal
  /** The account's own model list when the provider gave one: those models are tried first. */
  models?: string[]
  /** The non-secret facts of every failed answer (the service logs them as `step=verify`). */
  onFailure?: (f: ProviderFailure) => void
}

export interface VerifyOutcome {
  /** The model that answered (or, for a limit, the one that was asked). */
  model: string
  /** Set when the answer was a usage limit: the person is connected, but is told this first. */
  notice?: string
}

/**
 * Subscriptions whose chat backend can be asked without a person's data. The others are checked by their own sign-in steps: Copilot by the
 * token exchange (a plan-less account is refused there) and the model list, Gemini by Code Assist's own setup, OpenRouter by its key.
 */
export const verifiable = (id: SubscriptionId): boolean => id === 'chatgpt' || id === 'chatgpt-codex' || id === 'claude' || id === 'xai' || id === 'kimi' || id === 'qwen' || id === 'meta'

const PROBE = 'Reply with the single word OK.'
const MAX_MODELS_TRIED = 4

/** The model service says the credential is only for the vendor's own app (Claude Code, Kimi CLI, ...): a plan that does not allow other apps. */
const OWN_APP_ONLY = /only (authorized|available|allowed|supported) (for|in|with|to)|third[- ]party|other (apps|applications|clients)|coding agents? such as/i

interface Probe {
  url: string
  body: Record<string, unknown>
  headers: Record<string, string>
}

/** The smallest real request of this model's own API (the same paths the chat uses; the answer is cancelled after the status line). */
function probeFor(id: SubscriptionId, ep: Endpoints, model: string): Probe | undefined {
  const api = SUBSCRIPTIONS[id].apiOf(model)
  switch (api) {
    case 'openai-responses':
      return {
        url: `${ep.api}/responses`,
        headers: {},
        body: id === 'chatgpt-codex' ? { model, input: [{ role: 'user', content: [{ type: 'input_text', text: PROBE }] }], stream: true } : { model, input: PROBE, stream: true, store: false, max_output_tokens: 16 },
      }
    case 'anthropic':
      return { url: `${ep.api}/messages`, headers: { 'anthropic-version': '2023-06-01' }, body: { model, max_tokens: 16, stream: true, messages: [{ role: 'user', content: PROBE }] } }
    case 'openai-chat':
      return { url: `${ep.api}/chat/completions`, headers: {}, body: { model, max_tokens: 16, stream: true, messages: [{ role: 'user', content: PROBE }] } }
    default:
      return undefined
  }
}

/** Asks the model service one question. Undefined when this subscription has no such check. Throws a plain SubscriptionError when it refuses. */
export async function verifyConnection(id: SubscriptionId, cred: SubscriptionCredential, io: VerifyIO): Promise<VerifyOutcome | undefined> {
  if (!verifiable(id)) return undefined
  const def = SUBSCRIPTIONS[id]
  const listed = new Set(io.models ?? [])
  const catalog = def.models.map((m) => m.id)
  // What the account itself lists comes first (our preferred ones among them first, then any other the account offers, in its own order), then the rest of the catalog: a catalog
  // that has gone stale (a model the account no longer has, a newer one it does) must not be what decides whether the sign-in "works".
  const own = (io.models ?? []).filter((m) => !catalog.includes(m))
  const candidates = [...new Set([...catalog.filter((m) => listed.has(m)), ...own.slice(0, 3), ...catalog.filter((m) => !listed.has(m))])].slice(0, MAX_MODELS_TRIED)
  const seen: { last?: ProviderFailure } = {}
  const f = createSubscriptionFetch({
    def,
    ep: io.ep,
    api: def.apiOf(def.defaultModel),
    auth: { get: async () => cred },
    base: io.fetch,
    onFailure: (x) => {
      seen.last = x
      io.onFailure?.(x)
    },
  })
  const diag = (status?: number): { step: 'verify'; status?: number; code?: string; type?: string } => ({ step: 'verify', ...(status !== undefined ? { status } : {}), ...(seen.last?.code ? { code: seen.last.code } : {}), ...(seen.last?.type ? { type: seen.last.type } : {}) })
  /** ChatGPT's catalog is checked against the account's own list; for the others the catalog is a guess, so "no model matched" is not a refusal of the sign-in. */
  const strictModels = id === 'chatgpt' || id === 'chatgpt-codex' || listed.size > 0
  for (const model of candidates) {
    seen.last = undefined
    const probe = probeFor(id, io.ep, model)
    if (!probe) return undefined
    let res: Response
    try {
      const timeout = AbortSignal.timeout(25_000)
      res = await f(probe.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...probe.headers },
        body: JSON.stringify(probe.body),
        signal: io.signal ? AbortSignal.any([io.signal, timeout]) : timeout,
      })
    } catch (error) {
      if (io.signal?.aborted) throw new SubscriptionError('cancelled', 'Sign-in was canceled.')
      throw new SubscriptionError('network', `${def.name} signed you in, but Acira could not reach its model service to confirm it works${error instanceof Error && error.name === 'TimeoutError' ? ' (timed out)' : ''}. Check your connection and try again.`, { step: 'verify' })
    }
    if (res.ok) {
      await res.body?.cancel().catch(() => undefined)
      return { model }
    }
    const text = await res.text().catch(() => '')
    const failure = seen.last ?? providerFailure(res.status, text)
    if (res.status === 429) {
      // the fetch already turned the provider's answer into one plain sentence (plan, reset time, "switch model")
      const notice = providerFailure(res.status, text).message ?? `${def.name} says this account has reached its limit.`
      return { model, notice }
    }
    if ((res.status === 400 || res.status === 404 || res.status === 422) && /model/i.test(failure.message ?? '') && !OWN_APP_ONLY.test(failure.message ?? '')) continue
    const why = failureWords(failure)
    if (OWN_APP_ONLY.test(failure.message ?? '')) throw new SubscriptionError('not_eligible', `${def.name} signed you in, but its model service only accepts its own app on this plan (${why}). Use an API key for this provider instead.`, diag(res.status))
    if (res.status === 401 || res.status === 403) throw new SubscriptionError('not_eligible', `${def.name} signed you in, but its model service did not accept the sign-in (${why}). Try signing in again; if it keeps happening, this plan may not allow other apps.`, diag(res.status))
    throw new SubscriptionError('unknown', `${def.name} signed you in, but Acira could not confirm it works (${why}). Try again in a moment.`, diag(res.status))
  }
  const why = seen.last ? failureWords(seen.last) : 'HTTP 400'
  if (!strictModels) {
    // signed in and the service answered, only none of the guessed model names is on this plan: connected, and the person picks the model
    return { model: def.defaultModel, notice: `Signed in to ${def.name}, but Acira could not tell which models your plan offers. Pick one in Settings > Model.` }
  }
  throw new SubscriptionError('not_eligible', `${def.name} signed you in, but none of the models Acira tried is available on this plan (${why}).`, diag(seen.last?.status))
}
