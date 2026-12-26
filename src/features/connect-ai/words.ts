// SPDX-License-Identifier: AGPL-3.0-only
// R101 UI-2: what a failed check says, in plain words (one copy for every host). The provider's own sentence ("invalid x-api-key", "Incorrect API key provided: sk-...")
// is a header name or a developer string; the person reads one sentence that names the AI and then what to do. Moved here from the panel's keyError.ts (which re-exports it).
import { ct } from './strings'
import type { ConnectOutcome, ProviderEntry } from './types'

export interface KeyErrorInput { /** Who is asked, as a person names them: "Anthropic", "OpenAI", "Google". */ who: string; code?: string; detail?: string; local?: boolean; name?: string; baseUrl?: string }
export interface KeyErrorWords { text: string; key: boolean }

export function keyErrorWords({ who, code, detail, local, name, baseUrl }: KeyErrorInput): KeyErrorWords {
  const d = (detail ?? '').toLowerCase()
  if (local) return { key: false, text: baseUrl ? ct('err.local', { name: name ?? ct('fb.server'), address: baseUrl }) : ct('err.localShort', { name: name ?? ct('fb.server') }) }
  if (code === 'auth_failed' || ((!code || code === 'unknown') && /invalid|x-api-key|api key|api-key|unauthori|authenticat|\b40[13]\b|incorrect|not valid|permission denied/.test(d))) {
    return { key: true, text: ct('err.auth', { who }) }
  }
  if (/quota|credit|billing|insufficient|exceeded/.test(d)) return { key: false, text: ct('err.quota', { who }) }
  if (code === 'rate_limited' || /\b429\b|rate.?limit|limiting requests/.test(d)) return { key: false, text: ct('err.rate', { who }) }
  if (code === 'provider_unavailable' || /\b5\d\d\b|unavailable|overloaded|server error/.test(d)) return { key: false, text: ct('err.down', { who }) }
  if (code === 'timeout' || code === 'connection_failed' || /fetch failed|econn|enotfound|network|timed? ?out|unreachable|could not be reached/.test(d)) return { key: false, text: ct('err.reach', { who }) }
  return { key: false, text: ct('err.key', { who }) }
}

/** The first sentence is the reason (danger ink), the rest is what to do (second line). */
export function splitReason(text: string): { reason: string; next?: string } {
  const m = /^(.+?(?:[.!?؟।]\s+|[。！？]\s*))(.+)$/s.exec(text.trim())
  return m ? { reason: m[1]!.trim(), next: m[2]!.trim() } : { reason: text.trim() }
}

export const failure = (text: string, keyBad = false): Extract<ConnectOutcome, { ok: false }> => ({ ok: false, ...splitReason(text), ...(keyBad ? { keyBad: true } : {}) })

/** The plain-words outcome of a failed provider check (`providers.test` answered `{ ok:false, code, error }`). */
export function explainFailure(entry: Pick<ProviderEntry, 'name' | 'recipient' | 'local' | 'other'>, tested: { code?: string; error?: string } | undefined, address?: string): Extract<ConnectOutcome, { ok: false }> {
  if (!tested) return failure(ct('err.noNet'))
  if (tested.code === 'no_tools') return failure(tested.error ?? ct('err.noTools'))
  if (tested.code === 'provider_config') return failure(tested.error ?? ct('err.settings'))
  const who = entry.recipient.split(/ \(| and /)[0]!.trim() || ct('fb.provider')
  const words = keyErrorWords({ who, ...(tested.code ? { code: tested.code } : {}), ...(tested.error ? { detail: tested.error } : {}), local: !!entry.local, name: entry.other ? ct('fb.server') : entry.name, ...(address ? { baseUrl: address } : {}) })
  return failure(words.text, words.key)
}
