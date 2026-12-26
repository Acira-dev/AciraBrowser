// SPDX-License-Identifier: AGPL-3.0-only
// R101 UI-2: which AI plan sign-ins the Connect component lists, in which order, with which words, and where "Use an API key" leads. Pure data, no React.
import { ct } from './strings'
import type { PlanView } from './types'

/** The hidden dynamic-agent ChatGPT flow (its token exchange is refused, BE-1): ChatGPT appears ONCE, as the Codex route. */
const HIDDEN = new Set(['chatgpt'])

/** The order a person looks for them; the rest keep the service's order after these. */
const ORDER = ['chatgpt-codex', 'claude', 'gemini', 'copilot']

/** Plain short words per plan (the service's own `plans` text is a long sentence). */
const SHORT: Record<string, string> = {
  'chatgpt-codex': 'Plus, Pro, Business, Edu, Enterprise',
  claude: 'Claude Pro or Max',
  copilot: 'Copilot Free, Pro, Business, Enterprise',
}
/** The words that are sentences (translated per call, never at import). */
const SHORT_T: Record<string, () => string> = {
  gemini: () => ct('plan.keyInstead'),
  openrouter: () => ct('plan.yourCredits', { name: 'OpenRouter' }),
  xai: () => ct('plan.yourPlan', { name: 'SuperGrok' }),
  kimi: () => ct('plan.yourPlan', { name: 'Kimi Code' }),
  qwen: () => ct('plan.yourPlan', { name: 'Qwen Code' }),
  meta: () => ct('plan.yourPlan', { name: 'Meta AI' }),
}

/** The provider (entry id of the key list) whose API key stands in for a plan that cannot sign in or failed. */
export const KEY_FOR_PLAN: Record<string, string> = {
  'chatgpt-codex': 'openai',
  claude: 'anthropic',
  gemini: 'google',
  openrouter: 'openrouter',
  xai: 'xai',
  kimi: 'moonshot',
  qwen: 'qwen',
}

/** Google refuses the sign-in other apps used for a personal account: the row leads to the key form, never to a sign-in that cannot work. A sign-in that already exists keeps its row. */
export const keyInstead = (p: PlanView): boolean => p.id === 'gemini' && (p.status === 'none' || p.status === 'error')

export function planName(p: Pick<PlanView, 'id' | 'name'>): string {
  return p.id === 'chatgpt-codex' ? 'ChatGPT' : p.name.replace(/\s*\(Codex\)$/i, '')
}

export function planSub(p: PlanView): string {
  if (p.status === 'connected') return p.keyOnly ? ct('plan.keySaved') : `${p.account ? ct('plan.connectedAs', { account: p.account }) : ct('plan.connected')}${p.plan ? ` · ${p.plan}` : ''}`
  if (p.status === 'expired') return ct('plan.expired')
  if (p.status === 'pending') return ct('plan.pending')
  const short = SHORT_T[p.id]?.() ?? SHORT[p.id]
  if (short) return short
  return p.plans.length > 44 ? `${p.plans.slice(0, 43).trimEnd()}…` : p.plans
}

/** The plans listed: the hidden flow dropped, ChatGPT once, in a person's order. */
export function visiblePlans(list: PlanView[]): PlanView[] {
  const shown = list.filter(p => !HIDDEN.has(p.id))
  const rank = (p: PlanView) => { const i = ORDER.indexOf(p.id); return i < 0 ? ORDER.length : i }
  return shown.map((p, i) => ({ p, i })).sort((a, b) => rank(a.p) - rank(b.p) || a.i - b.i).map(x => x.p)
}

/** What the tile under "Sign in with a plan" lists (2 columns: the first three). */
export const PLAN_TILE = { full: 'ChatGPT, Claude, Gemini, Copilot', short: 'ChatGPT, Claude, Gemini' }

/** A sign-in that ended without anyone refusing it: the person closed its page, or its time is over. It leaves nothing behind; a real refusal has its own code (or none) and its reason. */
const QUIET_END = new Set(['cancelled', 'timeout', 'expired'])
export const endedQuietly = (p: PlanView): boolean => p.status === 'none' || (p.status === 'expired' && !p.error) || ((p.status === 'error' || p.status === 'expired') && !!p.errorCode && QUIET_END.has(p.errorCode))
