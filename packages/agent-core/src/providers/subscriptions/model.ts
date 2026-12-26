// SPDX-License-Identifier: AGPL-3.0-or-later
// Builds the AI SDK model for a subscription provider. The official provider packages are used unchanged; the
// subscription's fetch (fetch.ts) supplies the credential and adapts each request, so the agent loop, the investigator
// and every tool run exactly as they do with an API key. The SDK gets a placeholder key that the fetch replaces.

import { createAnthropic } from '@ai-sdk/anthropic'
import { createGoogleGenerativeAI } from '@ai-sdk/google'
import { createOpenAI } from '@ai-sdk/openai'
import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import { type LanguageModel, wrapLanguageModel } from 'ai'
import type { ResolvedProvider } from '../../contracts'
import { type Endpoints, isSubscriptionId, type SubscriptionDef, type SubscriptionId, SUBSCRIPTIONS } from './defs'
import { type AuthSource, createSubscriptionFetch, type ProviderFailure } from './fetch'
import type { FetchLike } from './oauth-util'

/** Never sent: the subscription fetch sets the real Authorization header. */
export const SUBSCRIPTION_PLACEHOLDER_KEY = 'acira-subscription-signed-in'

export interface SubscriptionRuntime {
  /** The credential source of a signed-in subscription, or undefined when it is signed out / turned off. */
  auth(id: SubscriptionId): AuthSource | undefined
  /** Endpoints in effect (defaults + test overrides). */
  endpoints(id: SubscriptionId): Endpoints
  /** The non-secret facts of a failed model request (status, the provider's error code / type): the service logs them as `step=chat`. */
  onFailure?(id: SubscriptionId, failure: ProviderFailure): void
}

let runtime: SubscriptionRuntime | undefined

/** Registered by the subscription service (one per process). Tests may register their own. */
export function setSubscriptionRuntime(r: SubscriptionRuntime | undefined): void {
  runtime = r
}

export class SubscriptionModelError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ProviderConfigError'
  }
}

/** Store-less reasoning: the Codex backend rejects stored items, and nothing the agent reads is kept on the provider's side. */
const noStore = {
  specificationVersion: 'v4' as const,
  transformParams: async ({ params }: { params: Record<string, unknown> }) => {
    const po = (params.providerOptions ?? {}) as Record<string, Record<string, unknown> | undefined>
    return { ...params, providerOptions: { ...po, openai: { ...(po.openai ?? {}), store: false } } }
  },
}

export function createSubscriptionModel(p: ResolvedProvider, opts: { fetch?: typeof fetch } = {}): LanguageModel {
  const id = p.subscription?.id
  if (!isSubscriptionId(id)) throw new SubscriptionModelError('This subscription is not supported in this version of Acira.')
  const def: SubscriptionDef = SUBSCRIPTIONS[id]
  const auth = runtime?.auth(id)
  if (!auth) throw new SubscriptionModelError(`Sign in to ${def.name} again in Settings > Model.`)
  const ep = runtime?.endpoints(id) ?? def.endpoints
  const api = def.apiOf(p.model)
  const f = createSubscriptionFetch({ def, ep, api, auth, onFailure: (failure) => runtime?.onFailure?.(id, failure), ...(opts.fetch ? { base: opts.fetch as FetchLike } : {}) }) as typeof fetch
  const apiKey = SUBSCRIPTION_PLACEHOLDER_KEY
  switch (api) {
    case 'openai-responses': {
      const model = createOpenAI({ apiKey, baseURL: ep.api, fetch: f })(p.model)
      return wrapLanguageModel({ model, middleware: noStore as never })
    }
    case 'anthropic':
      // Copilot serves Claude's Messages API under /v1 of the account's base.
      return createAnthropic({ apiKey, baseURL: id === 'copilot' ? `${ep.api}/v1` : ep.api, fetch: f })(p.model)
    case 'google':
      return createGoogleGenerativeAI({ apiKey, baseURL: ep.api, fetch: f })(p.model)
    default:
      return createOpenAICompatible({ name: `subscription.${id}`, baseURL: ep.api, apiKey, includeUsage: true, fetch: f })(p.model)
  }
}
