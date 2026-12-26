// SPDX-License-Identifier: AGPL-3.0-only
// The 'acira' provider: included AI through Acira Cloud's metered proxy. B's `createLanguageModel` handles kind 'acira'
// as an OpenAI-compatible endpoint; this module supplies what it needs:
//   - the provider config (baseUrl = <functions>/ai-proxy/v1, model default 'acira/auto')
//   - a PLACEHOLDER apiKey (the SDK requires one): the real session token is attached to every request by `cloud.fetch`,
//     so a token refresh mid-run is picked up and the token never appears in provider config, logs or the renderer
//   - the fetch to pass as `createLanguageModel(p, { fetch })`, `listModels(p, { fetch })`, `testConnection(p, { fetch })`
import type { ProviderConfig, ResolvedProvider } from '../contracts'
import { CloudError } from './errors'
import type { AccountService } from './account'
import type { CloudConfig } from './types'

export const ACIRA_PROVIDER_ID = 'acira-cloud'
export const ACIRA_AUTO_MODEL = 'acira/auto'
/** Not a credential. Overwritten by the cloud fetch on every request. */
export const ACIRA_KEY_PLACEHOLDER = 'acira-session'

export function aciraBaseUrl(config: CloudConfig): string {
  return `${config.functionsUrl}/ai-proxy/v1`
}

export function aciraProviderConfig(config: CloudConfig, model: string = ACIRA_AUTO_MODEL): ProviderConfig {
  return { id: ACIRA_PROVIDER_ID, kind: 'acira', model, baseUrl: aciraBaseUrl(config), label: 'Acira (included AI)' }
}

export interface AciraBinding {
  provider: ResolvedProvider
  /** Pass as the `fetch` option of createLanguageModel / listModels / testConnection. */
  fetch: typeof fetch
}

/**
 * The provider + fetch to use for included AI, or a typed refusal when the person cannot use it right now
 * (offline mode, signed out, a plan without included AI, credits used up). The proxy enforces the same rules on the server;
 * this check only gives a clear message before a request is made.
 */
export function aciraBinding(account: AccountService, config: CloudConfig | null, model: string = ACIRA_AUTO_MODEL): AciraBinding {
  if (!config || !account.configured) throw new CloudError('offline_mode')
  const snap = account.snapshot()
  if (!snap.account.signedIn) throw new CloudError('not_signed_in')
  if (!snap.entitlements.includedAi) throw new CloudError('plan_required')
  if (snap.credits && snap.credits.remainingMicro <= 0) {
    throw new CloudError('credits_exhausted', undefined, { extra: { resetsAt: snap.credits.periodEnd } })
  }
  return { provider: { ...aciraProviderConfig(config, model), apiKey: ACIRA_KEY_PLACEHOLDER }, fetch: account.fetch }
}

/** What `providers.list` returns for the panel (same shape as a stored provider, with no key material). */
export interface AciraProviderInfo {
  id: string
  kind: 'acira'
  model: string
  label: string
  baseUrl: string
  hasKey: true
  local: false
}

/**
 * The entry main appends to `providers.list` while included AI is usable (signed in, plan with included AI, credits left),
 * so the composer enables without a key. Null otherwise: a stale entry would let a run start that the proxy then refuses.
 */
export function aciraProviderInfo(account: AccountService, config: CloudConfig | null, model: string = ACIRA_AUTO_MODEL): AciraProviderInfo | null {
  if (!config || !aciraAvailability(account).available) return null
  return { id: ACIRA_PROVIDER_ID, kind: 'acira', model, label: 'Acira (included AI)', baseUrl: aciraBaseUrl(config), hasKey: true, local: false }
}

/** Plain-words status for the model picker: why "Acira (included)" is or is not selectable. */
export function aciraAvailability(account: AccountService): { available: boolean; reason?: CloudError['code'] } {
  const snap = account.snapshot()
  if (!account.configured) return { available: false, reason: 'offline_mode' }
  if (!snap.account.signedIn) return { available: false, reason: 'not_signed_in' }
  if (!snap.entitlements.includedAi) return { available: false, reason: 'plan_required' }
  if (snap.credits && snap.credits.remainingMicro <= 0) return { available: false, reason: 'credits_exhausted' }
  return { available: true }
}
