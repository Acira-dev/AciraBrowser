// SPDX-License-Identifier: AGPL-3.0-only
// TELEM6: WHY a run ended, as ONE closed word (guard/telemetry/vocab.ts END_WHYS), and whether the person got a final answer text. Pure and content-free: it reads the run's end state, the stop's code, the budget limit
// that ended it and the provider failure's code (all fixed words the runtime already holds), never a sentence, a page or a message's words (only whether a final assistant message has any text at all).
import type { RunEnding, RunEvent, RunState } from '../contracts'
import type { EndWhy } from '../guard/telemetry/vocab'
import { systemEndCode } from './end-cause'
import { NEEDS_YOU, NO_CHECK } from './unattended'

export interface EndWhyInput {
  /** the end state of the run (done / stopped / error; anything else reads as `other`) */
  state: RunState
  /** the stop's own code (`user`, `phone`, `kill:managed`, `network_restart`, `guard_ceiling`, ...) */
  stopReason?: string
  /** the budget limit that ended the run (`max_steps`, `max_tokens`, `max_wall_ms`, `max_tool_calls`, `max_cost`, `max_daily_cost`, `guard_<word>` of a salvage) */
  budgetStop?: string
  /** the provider failure's code (the chat error code) of a failed run */
  failureCode?: string
  /** a tag the runtime set where it ended the run itself (a refused start, an unfinished loop, the safety server away, ...) */
  tag?: EndWhy
}

const LIMIT_OF: Readonly<Record<string, EndWhy>> = { max_steps: 'limit_steps', max_tokens: 'limit_tokens', max_wall_ms: 'limit_time', max_tool_calls: 'limit_tools', max_cost: 'limit_cost', max_daily_cost: 'limit_cost' }
const STOP_OF: Readonly<Record<string, EndWhy>> = {
  guard_credits_out: 'plan_limit', guard_ceiling: 'limit_server', guard_signed_out: 'account_sign_in', network_restart: 'app_closed', shutdown: 'app_closed',
  needs_you: 'unfinished', // RULED 25 Dec 2026: a scheduled run that stopped at a step needing the person: not finished, and nobody pressed Stop
  no_safety_check: 'server_away', // RULED 25 Dec 2026 (review round, finding 11)
  user: 'person_stop', phone: 'person_stop', chat_deleted: 'person_stop', signed_out: 'person_stop',
}

/**
 * TELEM9 (B): why the model could not be had at all (the resolver's own answer: a closed `code` and its reason). The reason text is READ here to choose a word and never kept or sent. Order matters: a sign-in the
 * provider lost before a program that is missing before the network before a provider that said no; with no model chosen at all it is `no_model`.
 */
export function modelFailureWhy(code: string, reason: string): EndWhy {
  if (code === 'no_provider') return 'no_model'
  const r = String(reason ?? '')
  if (/sign.?in|log.?in|logged out|expired|unauthori[sz]ed|\b401\b|auth/i.test(r)) return 'model_sign_in'
  if (/ENOENT|not found|not installed|spawn|could not be started|did not answer|started and stopped|too old|executable/i.test(r)) return 'agent_missing'
  if (/ENOTFOUND|ECONNREFUSED|ECONNRESET|EAI_AGAIN|ETIMEDOUT|fetch failed|network|offline|timed out/i.test(r)) return 'network'
  if (/quota|usage limit|plan limit|credits?|rate.?limit|429/i.test(r)) return 'provider_refused'
  return code === 'provider_config' ? 'provider_refused' : 'internal'
}

export function endWhyOf(i: EndWhyInput): EndWhy {
  if (i.state === 'stopped' || i.state === 'stopping') {
    const r = i.stopReason
    if (r === undefined || r === '') return 'person_stop'
    if (r.startsWith('kill:') || r === 'kill') return r === 'kill:managed' ? 'organisation' : r === 'kill:phone' || r === 'kill:tray' ? 'person_stop' : 'system_stop'
    if (/phone|tray/i.test(r) && !r.startsWith('guard')) return 'person_stop'
    return STOP_OF[r] ?? (/^guard/.test(r) ? 'system_stop' : 'person_stop')
  }
  // a run that ended on one of the limits Acira (or the organisation) set is "stopped by us", whatever state it settled in (a salvage turn writes a partial answer and settles `done`)
  const b = i.budgetStop
  if (b !== undefined) {
    const lim = LIMIT_OF[b]
    if (lim) return lim
    if (b.startsWith('guard_')) return 'limit_server'
  }
  if (i.state === 'done') return i.tag ?? 'finished'
  if (i.state === 'error') {
    if (i.tag) return i.tag
    const c = i.failureCode
    if (c === 'auth_failed') return 'model_sign_in'
    if (c !== undefined) return 'model_error'
    return 'internal' // TELEM9: an error with no word of its own is our fault until a path names it ('other' stays for what is neither ours nor anybody's)
  }
  if (i.state === 'interrupted') return 'app_closed'
  return 'other'
}

/** The limits that END a run ('max_tabs' only refuses one page), and the stops of Acira's safety server that are a limit (guard/task-lifecycle.ts). */
const LIMIT_KIND: Readonly<Record<string, NonNullable<RunEnding['limit']>>> = { max_steps: 'long', max_tokens: 'long', max_wall_ms: 'long', max_tool_calls: 'long', max_cost: 'cost', max_daily_cost: 'cost' }
const LIMIT_STOP: Readonly<Record<string, NonNullable<RunEnding['limit']>>> = { guard_credits_out: 'plan', guard_ceiling: 'long' }
const own = <T>(o: Readonly<Record<string, T>>, k: string | undefined): T | undefined => (k !== undefined && Object.hasOwn(o, k) ? o[k] : undefined)

/**
 * RULED 25 Dec 2026 (R3; review round, findings 4, 7, 8, 11): THE one decision whether a run that ended neither finished nor was stopped by the person, and how: it needs the person, it reached a limit (which kind;
 * 'stuck' = Acira cut it short after steps that kept failing), or a step could not be checked because the safety server was away. The run manager puts the answer on the run's last state event and on its stored row;
 * the schedule's History, the notices (desktop/agent/waits.cjs), the Audit log, the replay and the panel read it from there. Nobody keeps a list of their own.
 */
export function endingOf(i: Pick<EndWhyInput, 'state' | 'stopReason' | 'budgetStop'>): RunEnding | undefined {
  if (i.state === 'stopped') {
    if (i.stopReason === NEEDS_YOU) return { as: 'needs_you' }
    if (i.stopReason === NO_CHECK) return { as: 'away' }
    const limit = own(LIMIT_STOP, i.stopReason)
    return limit ? { as: 'limit', limit } : undefined
  }
  if (i.state !== 'done') return undefined
  const limit = own(LIMIT_KIND, i.budgetStop) ?? (i.budgetStop?.startsWith('guard_') ? 'stuck' : undefined)
  return limit ? { as: 'limit', limit } : undefined
}
/** The same decision as one word, kept on the run's row so a list of chats can say it. */
export type EndedAs = RunEnding['as']
export const endedAs = (i: Pick<EndWhyInput, 'state' | 'stopReason' | 'budgetStop'>): EndedAs | undefined => endingOf(i)?.as

/**
 * The same decision for whoever reads a run's stored events in their order (the Audit log, the replay): what its last state says, else (a run stored before the answer stood there) what its limit notice and the reason on
 * its `stopping` event come to. `acira`: a stop that was not the person's (runtime/end-cause.ts): nobody "pressed" Stop.
 */
export function endReader(): (e: RunEvent) => { ending?: RunEnding; acira?: true } {
  let stopReason: string | undefined
  let budgetStop: string | undefined
  return (e) => {
    if (e.type === 'notice' && e.tpl === 'notice.budget' && typeof e.values?.limit === 'string' && e.values.limit !== 'max_tabs') budgetStop = e.values.limit
    if (e.type !== 'run.state') return {}
    if ((e.state === 'stopping' || e.state === 'stopped') && e.reason) stopReason = e.reason
    const ending = e.ended ?? endingOf({ state: e.state, ...(stopReason !== undefined ? { stopReason } : {}), ...(budgetStop !== undefined ? { budgetStop } : {}) })
    const code = systemEndCode(stopReason)
    const byPerson = code === undefined || (code === 'kill' && stopReason !== 'kill:managed') // the emergency Stop (tray, shortcut, menu, phone) is a person's press; the organisation's is not
    return { ...(ending ? { ending } : {}), ...((e.state === 'stopping' || e.state === 'stopped') && !byPerson ? { acira: true as const } : {}) }
  }
}

/** did the person get a final answer text: the LAST assistant message after the last user message holds a non-empty text part */
export function answeredOf(messages: ReadonlyArray<{ role?: unknown; parts?: ReadonlyArray<{ type?: unknown; text?: unknown }> }>): boolean {
  try {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i]!
      if (m.role === 'user') return false
      if (m.role === 'assistant') return (m.parts ?? []).some((p) => p.type === 'text' && typeof p.text === 'string' && p.text.trim().length > 0)
    }
  } catch { /* an unreadable list is "no answer", never a failure */ }
  return false
}
