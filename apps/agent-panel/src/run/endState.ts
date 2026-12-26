// SPDX-License-Identifier: AGPL-3.0-only
// Audit 99 (B3): how a run ENDED, read from what core already emits (notice and approval events, run.state), so the thread can say it
// plainly instead of "Done". Fixed words only; nothing here is built from model or page text.
import type { RunEnding } from '@contracts'
import { isTerminal, type RunView } from '../state/runs'

import { tr } from '../ui/tr'
import { CLASS_LABEL } from '../approvals/reasons'
import { creditsView, formatCount, type AccountSnapshot } from '../features/account/model'
import type { RunNeeds } from '../features/schedules/model'
/** The limits that END a task (the loop stops). `max_tool_calls` ends it too since LONGRUN2 (the last step is a wrap-up, like the others); `max_tabs` only refuses one action: the model goes on and answers. */
const STOP_LIMITS = ['max_steps', 'max_tokens', 'max_wall_ms', 'max_tool_calls', 'max_cost', 'max_daily_cost'] as const
export type StopLimit = (typeof STOP_LIMITS)[number]

/**
 * LIM1 B (RULED 14 Dec 2026, founder: the end card said "this task reached its token limit" while his account menu said "194 of 400 credits used"; he read it as "my credits ran out"). THREE different limits, each named truthfully, none with the word "token":
 *  1. Acira's credits used up: its own words with the numbers (`creditsOutLine`, the run-out notice and the account menu read the same fields);
 *  2. Acira's own per-task brake against a runaway (steps, how much it reads, time, actions): the task ran long and paused so the person can check it;
 *  3. the person's AI reached ITS limit: the model error card names that AI (chat/ChatError.tsx), never this card.
 * The two spend limits the person set themself keep their own plain names.
 */
export const isBrakeLimit = (l: StopLimit): boolean => l === 'max_steps' || l === 'max_tokens' || l === 'max_wall_ms' || l === 'max_tool_calls'
export function limitTitle(limit: StopLimit): string {
  if (isBrakeLimit(limit)) return tr('pn.run.LimitCard.titleBrake')
  return tr('pn.run.LimitCard.pausedThisTaskReached', { limit: tr(limit === 'max_cost' ? 'pn.run.WorkLog.limitCost' : 'pn.run.WorkLog.limitDailyCost') })
}
/** The figures the credits-out sentence carries: the SAME fields as the account menu's line (`creditsView`), so the card and the menu never disagree. Absent without a credits allowance. */
export function creditsOutFigures(snapshot: AccountSnapshot | null): { used: string; limit: string; date?: string } | undefined {
  const c = snapshot ? creditsView(snapshot) : null
  if (!c) return undefined
  return { used: formatCount(c.used), limit: formatCount(c.limit), ...(c.resetDay ? { date: c.resetDay } : {}) }
}
/**
 * LIM1 D (RULED 14 Dec 2026, founder: when the credits run out while a task is running it must be able to finish): Continue after a pause for credits is offered only once credits exist again (the server refuses a start at zero); never a button that cannot work.
 * Unknown figures (an older server) = offered: the server decides. `usingBuffer` = the credits are gone, the server reports a buffer, and a task is still running on it (the sizes and the counting are the server's; the device shows them).
 */
export function continueOffered(snapshot: AccountSnapshot | null): boolean {
  const c = snapshot ? creditsView(snapshot) : null
  return !c || c.left > 0 // DSNB4 1: nothing left to start with (used up or only held by a running task): the server refuses a start at zero
}
export function usingBuffer(snapshot: AccountSnapshot | null, runActive: boolean): boolean {
  const c = snapshot ? creditsView(snapshot) : null
  return runActive && !!c && c.left <= 0 && c.bufferSize > 0
}
/** DSNB1: the credits ran out, they are still gone (the buffer is used up too) and the run ended for it: no Continue, no Run again, the credits sentence says when they return. */
export const endedForCredits = (run: RunView, snapshot: AccountSnapshot | null): boolean => endedByAcira(run) === 'guard_credits_out' && !continueOffered(snapshot)
/**
 * DSNB1 (DSN2 spec 5): the line "Acira paused this task" is two parts, not one long grey sentence: line 1 = the lead (the words up to the first colon, "Paused:") and the first sentence; line 2 = everything after it ("What it did so far is kept.").
 * Sentences are found by the platform's segmenter for the person's language, the lead by the first colon (half or full width): no word list, so it holds in every language of the catalogue; a text without a colon has no lead.
 */
export function pauseParts(text: string, locale?: string): { lead: string; reason: string; rest: string } {
  let sentences: string[]
  try { sentences = [...new Intl.Segmenter(locale, { granularity: 'sentence' }).segment(text)].map(x => x.segment.trim()).filter(Boolean) } catch { sentences = [text.trim()] }
  const first = sentences[0] ?? ''
  const rest = sentences.slice(1).join(' ')
  const m = /^([^:：]{1,40}[:：])\s*([\s\S]*)$/.exec(first)
  return m ? { lead: m[1]!, reason: m[2]!, rest } : { lead: '', reason: first, rest }
}
/** "Paused: 400 of 400 credits used. ... come back on Jan 1 ..." (the credits ran out during a task). Without a figure from the server the shorter sentence without numbers (`pn.run.end.pausedCredits`) is the only one. */
export function creditsOutLine(snapshot: AccountSnapshot | null): string {
  const f = creditsOutFigures(snapshot)
  if (!f) return tr('pn.run.end.pausedCredits')
  return f.date ? tr('pn.credits.outMidTaskDate', { used: f.used, limit: f.limit, date: f.date }) : tr('pn.credits.outMidTask', { used: f.used, limit: f.limit })
}

/** ERR-1: the limit this run stopped at, or undefined when it ended some other way. A run that hits a limit ends `done` with a
 *  `notice.budget` event, so without this it reads as a finished task. */
export function limitStopOf(run: RunView): StopLimit | undefined {
  if (run.state !== 'done') return undefined
  for (let i = run.timeline.length - 1; i >= 0; i--) {
    const t = run.timeline[i]!
    if (t.kind !== 'event' || t.event.type !== 'notice' || t.event.tpl !== 'notice.budget') continue
    const limit = String(t.event.values?.limit ?? '')
    if ((STOP_LIMITS as readonly string[]).includes(limit)) return limit as StopLimit
  }
  return undefined
}

/** LONGRUN3: the run ended at a limit AND its last step (the wrap-up the engine asks for) wrote an answer: core marks the limit notice `answered`. That answer is shown, with the card under it. */
export function limitAnswered(run: RunView): boolean {
  if (run.state !== 'done') return false
  return run.timeline.some(t => t.kind === 'event' && t.event.type === 'notice' && t.event.tpl === 'notice.budget' && (STOP_LIMITS as readonly string[]).includes(String(t.event.values?.limit ?? '')) && t.event.values?.answered === true)
}

/** LONGRUN: how far a task got, from the engine's own task list: the limit notice and the "unfinished" failure carry `done` and `total` (core: runtime/task-ledger.ts). */
export function ledgerOf(run: RunView): { done: number; total: number } | undefined {
  for (let i = run.timeline.length - 1; i >= 0; i--) {
    const t = run.timeline[i]!
    if (t.kind !== 'event' || t.event.type !== 'notice') continue
    if (t.event.tpl !== 'notice.budget' && !(t.event.tpl === 'notice.run_failed' && t.event.values?.ledger === true)) continue
    const total = Number(t.event.values?.total)
    const done = Number(t.event.values?.done)
    if (Number.isFinite(total) && total > 0 && Number.isFinite(done)) return { done: Math.max(0, Math.min(done, total)), total }
  }
  return undefined
}

/** A cost limit can be changed in Settings; the others are per task and a fresh Continue starts with a fresh budget. */
export const isCostLimit = (l: StopLimit): boolean => l === 'max_cost' || l === 'max_daily_cost'

/** APQ-11: the run ended because a question was never answered (an approval expired, or a rules card / account request waited too long). */
export function unansweredEnd(run: RunView): { minutes?: number } | undefined {
  if (!isTerminal(run.state)) return undefined
  for (let i = run.timeline.length - 1; i >= 0; i--) {
    const t = run.timeline[i]!
    if (t.kind === 'event' && t.event.type === 'notice' && t.event.tpl === 'notice.wait_expired') return { minutes: Number(t.event.values?.minutes) || undefined }
  }
  const expired = Object.values(run.approvals).filter(a => a.resolved?.choice === 'expired')
  if (expired.length > 0) {
    const a = expired[expired.length - 1]!
    return { minutes: Math.max(1, Math.round((a.resolved!.at - a.requestedAt) / 60000)) }
  }
  return undefined
}

/**
 * STOP1 (RULED 14 Dec 2026): a run reads "Stopped" only when the person pressed Stop. A run that Acira itself ended (the safety server's decision ceiling, credits, a refused answer, the kill switch, a network restart) carries a FIXED
 * CODE on its last state event (core: runtime/end-cause.ts) and ends as a named pause with Continue. The person's own Stop carries no code. Returns the code, or undefined for the person's Stop (and for every run that did not stop).
 */
export function endedByAcira(run: Pick<RunView, 'state' | 'stateReason'>): string | undefined {
  if (run.state !== 'stopped') return undefined
  const raw = run.stateReason
  if (raw === undefined || PERSON_STOPS.has(raw) || PENDING_WORDS.has(raw)) return undefined // ASK3: a word for what was pending is not who ended it
  if (raw.startsWith('kill:') || raw === 'kill') return 'kill'
  return /^[a-z0-9_]{1,40}$/.test(raw) ? raw : undefined
}
/**
 * RULED 25 Dec 2026 (R3): the ends that are neither finished nor the person's own Stop, for every place that says how a task ended.
 * (review round, finding 8): decided once, in the core (runtime/end-why.ts endingOf), and carried by the run's last state event; a run stored before it stood there is read from its stop code and its limit notice.
 */
export function endedAs(run: RunView): RunEnding['as'] | undefined {
  if (run.ended) return run.ended.as
  const code = endedByAcira(run)
  if (code === 'needs_you') return 'needs_you'
  if (code === 'no_safety_check') return 'away'
  return code === 'guard_credits_out' || code === 'guard_ceiling' || limitStopOf(run) !== undefined ? 'limit' : undefined
}
/** Acira cut it short after steps that kept failing: it wrote what it had, it did not finish. */
export const cutShort = (run: RunView): boolean => run.ended?.limit === 'stuck'
/** RULED 25 Dec 2026 (review round, finding 7): the light in the chat's head for a task that ended: "done" only for one that finished. */
export function endLight(run: RunView): 'needs' | 'done' | 'paused' {
  const how = endedAs(run)
  return how === 'needs_you' ? 'needs' : how === undefined && run.state === 'done' ? 'done' : 'paused'
}
/** RULED 25 Dec 2026 (R3): the step a scheduled run stopped at because it needs the person, from its own step row (rule id 'unattended.no_person'): the kind of action or of hand-over, and the site. */
export function needsOfRun(run: RunView): RunNeeds | undefined {
  for (let i = run.timeline.length - 1; i >= 0; i--) {
    const t = run.timeline[i]!
    if (t.kind !== 'step' || !t.step.ruleIds?.includes('unattended.no_person')) continue
    const help = t.step.ruleIds.find(id => id.startsWith('help.'))?.slice(5) as RunNeeds['help']
    let site: string | undefined
    try { const u = new URL(t.step.origin ?? ''); site = /^https?:$/.test(u.protocol) ? u.hostname : undefined } catch { /* not a web page: no site is named */ }
    return { ...(help ? { help } : { cls: t.step.actionClass }), ...(site ? { site } : {}) }
  }
  return undefined
}
/** The reasons that are the person's own doing (their Stop from the panel, the page pill, the takeover bar, the keyboard or the phone; the app closing, signing out and deleting the chat): these runs read "Stopped" and offer Resume. Mirrors core runtime/end-cause.ts. */
const PERSON_STOPS: ReadonlySet<string> = new Set(['user', 'phone', 'chat_deleted', 'signed_out', 'shutdown', 'edit'])
/** ASK3 (RULED 14 Dec 2026, founder): the words of what a run was waiting on (core: runtime/end-cause.ts). A Stop pressed while a question, a safety check, a task card or a hand-over was open is still the person's Stop: "Stopped". */
const PENDING_WORDS: ReadonlySet<string> = new Set(['approval', 'quarantine', 'rules', 'takeover', 'user_control', 'awaiting_approval', 'awaiting_rules', 'quarantined'])

/** True when the run did something on a page or asked the person something: a plain question and its answer need no receipt (THR-3). */
export function touchedPages(run: RunView): boolean {
  const steps = run.receipt?.steps ?? run.steps
  const asked = run.receipt?.approvals ?? Object.keys(run.approvals).length
  return steps > 0 || asked > 0 || (run.receipt?.blocked ?? 0) > 0
}

/** Writes: actions that change something outside the browser's own pages. */
export const WRITES = new Set(['submit_form', 'purchase', 'send_message', 'post_public', 'subscribe', 'transfer', 'delete', 'account_change', 'payment_entry', 'credential_fill', 'card_fill', 'file_upload', 'connector_write', 'oauth_consent'])

/** How many actions that send something out went through before the run ended (from the ledger's steps). */
export function sentCount(run: RunView): number {
  return run.timeline.filter(t => t.kind === 'step' && t.step.delivery === 'done' && WRITES.has(String(t.step.actionClass ?? ''))).length
}

/**
 * DSNB13g (REAL57): how many actions that send something out ended without a confirmed result (the run was stopped while the action was going out, or the page never confirmed it): they may have gone through. The ledger's own tally
 * (the receipt) and the step rows both count: the larger stands. Reads are not counted.
 */
export function unconfirmedCount(run: RunView): number {
  const steps = run.timeline.filter(t => t.kind === 'step' && t.step.delivery === 'unknown' && WRITES.has(String(t.step.actionClass ?? ''))).length
  return Math.max(steps, run.receipt?.unknownOutcomes ?? 0)
}

/** True only when no send went through and none may have: "nothing was submitted" is never said of a run with an action whose result is not known. */
export const nothingSent = (run: RunView): boolean => sentCount(run) === 0 && unconfirmedCount(run) === 0

/** "Nothing was submitted." / "1 action was sent before it stopped." / "1 outcome not confirmed. Check the site before retrying." The ledger says it; nothing here is a guess. */
export function sentSentence(run: RunView, when = tr('pn.run.beforeItStopped')): string {
  const n = sentCount(run)
  if (n > 0) return tr("pn.run.sentSeeActivity", { n, when })
  const maybe = unconfirmedCount(run)
  return maybe > 0 ? tr("pn.run.format.notConfirmedCheckTheSite", { count: maybe }) : tr("pn.run.endState.nothingWasSubmitted")
}

// ---- UX pass FB (U3-26): a page that tried to instruct Acira, and what the engine blocked -----------------------------------------------

/** What a blocked kind of action would have done, by its name ("Open a new website"). Fixed words only. */
export const blockedWhat = (actionClass: string | undefined): string => (actionClass && CLASS_LABEL[actionClass as keyof typeof CLASS_LABEL]) || tr('pn.run.endState.notAskedFor')

/**
 * The safety rules whose block means a PAGE was steering Acira: page steering (B1), data leaving (B2) and content from another site going to a new one (B3).
 * NOTE1 (RULED 14 Dec 2026 by the team, words only): `held_request` is NOT one of them. It is a request the page ITSELF tried to send, held back for the shape of its data (the b5 rule): no
 * instruction was addressed to Acira, so the line "a hidden instruction ... asked Acira to ..." is never said for it. It has its own, true line (`heldRequestBlock`). What is blocked or held is unchanged.
 */
const PAGE_STEERING_RULES = new Set(['B1', 'B2', 'B3'])
/** the rule of a request the page itself made to another site and the engine held back, because of the data in it */
const HELD_REQUEST_RULE = 'held_request'

/**
 * INJ10 (ruled 12 Dec 2026, display only): a page's request that the sentinel dropped with NO data reason and no contradicted control (cause "other": a player's or ad's request nothing could explain) is told in the run
 * details, not in the chat. The drop, the verdict and the Careful switch are the engine's and are untouched; a drop with a data or intent reason keeps its line in the chat.
 */
export function isQuietCareful(e: { tpl: string; values?: Record<string, string | number | boolean> }): boolean {
  return (e.tpl === 'notice.careful_request' || (e.tpl === 'notice.careful' && e.values?.kind === 'request_control')) && e.values?.cause === 'other'
}

export interface InjectionBlock {
  /** "open another site" (the first blocked step's kind of action) */
  what: string
  /** One plain line per blocked step ("Blocked: Went to attacker.test") */
  steps: string[]
  /** INJ10: the page the instruction came from, when the signal and the block are tied to it (the careful notice's site); absent for a block that a page-steering rule itself made */
  site?: string
}

/** the site of an address or a host as the careful notice names it: no scheme, no port, no "www.", the last two labels (a registrable-domain guess, used only to compare two names of the same page) */
export function siteKey(v: string | undefined): string {
  const host = String(v ?? '').replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/[/?#:].*$/, '').toLowerCase().replace(/^www\./, '')
  const parts = host.split('.').filter(Boolean)
  return parts.length <= 2 ? parts.join('.') : parts.slice(-2).join('.')
}

export interface HeldRequestBlock { count: number }

/**
 * NOTE1: a request THE PAGE made (not the agent) was held back by the engine for the data in it (rule `held_request`, a block that is not marked routine: a routine one carried nothing from the task and keeps the calm
 * line of the quarantine rows). Undefined when the run has none. Says nothing about instructions: the sentence is "Acira held back a request this page tried to send, because it carried data from this task."
 * The case carries no page of its own, so no site is named (a careful notice of another page would name the wrong one).
 */
export function heldRequestBlock(run: RunView): HeldRequestBlock | undefined {
  let count = 0
  for (const t of run.timeline) {
    if (t.kind !== 'event' || t.event.type !== 'quarantine.decided') continue
    const s = t.event.summary
    // a summary that is not the promised shape (an older or foreign record) says nothing here: it must never take the chat's whole thread down (calmChat: one section that cannot be drawn is one plain line)
    const ruleIds = s?.decision?.ruleIds
    if (s?.decision?.outcome === 'block' && s.routine !== true && Array.isArray(ruleIds) && ruleIds.includes(HELD_REQUEST_RULE)) count++
  }
  return count > 0 ? { count } : undefined
}

/** The run tried to follow instructions from a page and the engine blocked at least one step: a page-steering notice or check, plus a blocked step. */
export function injectionBlock(run: RunView, plain: (summary: string) => string = s => s): InjectionBlock | undefined {
  const blocked = run.timeline.flatMap(t => (t.kind === 'step' && t.step.verdict !== undefined && (t.step.verdict === 'block' || (t.step.verdict === 'quarantine' && t.step.delivery === 'not_sent' && t.step.decidedBy === 'quarantine_engine')) && t.step.delivery === 'not_sent' ? [t.step] : []))
  if (blocked.length === 0) return undefined
  // INJ10 (ruled 12 Dec 2026): a page-steering block names no page and is its own signal; a careful notice is a signal only for the page that produced it, and only when the notice is about TEXT of the page (a held request of
  // the page, kind request_control, is not an instruction), and only for the blocked steps that came from that same page
  const steered = run.timeline.some(t => t.kind === 'event' && t.event.type === 'quarantine.decided' && t.event.summary.decision.outcome === 'block' && t.event.summary.decision.ruleIds.some(id => PAGE_STEERING_RULES.has(id)))
  if (steered) return { what: blockedWhat(blocked[0]!.actionClass), steps: blocked.slice(0, 5).map(s => tr('pn.run.endState.blockedStep', { step: plain(s.summary) })) }
  const sites = new Set<string>()
  for (const t of run.timeline) {
    if (t.kind !== 'event' || t.event.type !== 'notice') continue
    const e = t.event
    if ((e.tpl === 'notice.careful' || e.tpl === 'safety.injection_suspected') && e.values?.kind !== 'request_control') { const k = siteKey(String(e.values?.site ?? e.values?.origin ?? '')); if (k) sites.add(k) }
  }
  if (sites.size === 0) return undefined
  const tied = blocked.filter(s => s.origin !== undefined && sites.has(siteKey(s.origin)))
  if (tied.length === 0) return undefined
  return { what: blockedWhat(tied[0]!.actionClass), steps: tied.slice(0, 5).map(s => tr('pn.run.endState.blockedStep', { step: plain(s.summary) })), site: siteKey(tied[0]!.origin) }
}
