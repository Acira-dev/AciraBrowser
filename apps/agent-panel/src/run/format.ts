// SPDX-License-Identifier: AGPL-3.0-only
import type { Receipt, RunEstimate, Say } from '@contracts'
import { stripInvisible } from '../ui/safeText'
import { tr, currentLocale, sayText, listFacts } from '../ui/tr'
import { unitWords } from '../ui/units'
import { controlLabelText } from '../ui/labelText'

export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const m = Math.floor(total / 60)
  const s = total % 60
  return `${m}:${String(s).padStart(2, '0')}`
}

/** The time a finished task took, in the person's own words: "23 seconds", "2 minutes" (the exact clock is in its details). */
export function spokenDuration(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000)), [value, unit] = s < 60 ? [s, 'second'] : s < 5400 ? [Math.round(s / 60), 'minute'] : [Math.round(s / 1800) / 2, 'hour']
  try { return new Intl.NumberFormat(currentLocale(), { style: 'unit', unit: unit as string, unitDisplay: 'long' }).format(value as number) } catch { return formatDuration(ms) }
}


/** D13: a step's words for the person. The engine's summary names the control by its accessibility role ("Typed into textbox “Full name”");
 *  here that reads as the plain thing ("Typed into the “Full name” field"). Display only: the ledger keeps the engine's own sentence. */
const ROLE_NOUN: Record<string, string> = {
  textbox: 'field', searchbox: 'search box', textarea: 'field', spinbutton: 'field', combobox: 'list', listbox: 'list', button: 'button', link: 'link',
  checkbox: 'checkbox', radio: 'option', switch: 'switch', menuitem: 'menu item', option: 'option', tab: 'tab', slider: 'slider', element: '',
}
const ROLES = Object.keys(ROLE_NOUN).join('|')
export function plainStep(summary: string): string {
  const s = stripInvisible(summary)
  if (s.includes('“')) return s.replace(new RegExp(String.raw`\b(${ROLES}) “([^”]{1,80})”`, 'g'), (_m, role: string, raw: string) => {
    // DSNB11 3: the control's name as it is SHOWN: no icon-font glyph or stray control character, an immediately doubled name said once (ui/labelText.ts; display only)
    const name = controlLabelText(raw)
    if (!name) return ROLE_NOUN[role] ? `the ${ROLE_NOUN[role]}` : 'the element'
    return ROLE_NOUN[role] ? `the “${name}” ${ROLE_NOUN[role]}` : `“${name}”`
  })
  // a control with no name: only the bare role is left ("Typed into textbox"): say the plain thing
  return s.replace(new RegExp(String.raw`^(Clicked|Typed into|Filled|Hovered|Focused|Ticked|Unticked|Chose an option in) (${ROLES})$`), (m, verb: string, role: string) => (ROLE_NOUN[role] ? `${verb} the ${ROLE_NOUN[role]}` : m))
}

/** A step's line in the person's language: the sentence the core sent (an id and parameters, agent-core src/say.ts) through the catalogs; English keeps `plainStep`'s own plain nouns, and a step stored
 *  without a sentence id shows its English summary. */
export function stepWords(s: { summary: string; say?: Say }): string {
  const english = plainStep(s.summary)
  return currentLocale() === 'en' ? english : sayText(s.say, english)
}

/** 12-hour clock with AM / PM ("2:41 PM"): how the person reads the time. */
export function formatClock(at: number): string {
  const d = new Date(at)
  const h = d.getHours()
  return `${h % 12 === 0 ? 12 : h % 12}:${String(d.getMinutes()).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`
}

export interface ReceiptLine {
  /** "Done in 1:12", "14 steps", "1 approval", "1 blocked" ... */
  parts: string[]
  /** What each part is (same length as `parts`): ended, steps, approvals, waited, blocked, cleared, trackers, used. */
  kinds: string[]
  /** Reassurances, shown only when the receipt numbers back them. */
  clauses: string[]
  /** Anything that needs the user's eye (coral/amber). */
  warnings: string[]
}

/** Shared separator for compact meta lines ("Working on x · 0:12", "Done in 1:12 · 3 steps"). */
export const SEP = ' · '

/** Q-UX: a run that did not finish must not read "Done in": a stopped / failed / interrupted run says so. Audit 99 ERR-5: one word for a failure
 *  everywhere ("Didn't finish"), and a finished run says "Worked for" (the time it worked, not the time you took to answer). */
export function endedLabel(state: string | undefined, byAcira = false): string {
  if (state === 'stopped' && byAcira) return tr('pn.run.format.pausedAfter') // STOP1: "Stopped" is the person's own Stop only
  if (state === 'stopped' || state === 'interrupted') return tr("pn.run.format.stoppedAfter")
  if (state === 'error') return tr("pn.run.format.didnTFinishAfter")
  return tr("pn.run.format.workedFor")
}

/** The control receipt, computed from the ledger summary only (never fixed strings about what happened). `steps` (DSNB10) = the ONE count of steps of the run (run/stepCount.ts stepCountOf): the engine's own tally counts the agent's bookkeeping too.
 *  `clock` (THR-2): the working time and the time spent waiting for the person; without it the whole run length is the time. */
export function receiptLine(r: Receipt, state?: string, clock?: { workedMs: number; waitedMs: number }, steps?: number): ReceiptLine {
  const worked = clock ? clock.workedMs : r.durationMs
  // `kinds` names each part, so a reader asks what a part IS (RunBlock), never what English words it holds
  const parts = [`${endedLabel(state)} ${formatDuration(worked)}`, tr('al.n.step', { count: steps ?? r.steps }), tr('pn.run.format.approvals', { count: r.approvals })]
  const kinds = ['ended', 'steps', 'approvals']
  const add = (kind: string, text: string): void => { kinds.push(kind); parts.push(text) }
  if (clock && clock.waitedMs >= 1000) add('waited', tr('pn.run.format.waitedForYou', { time: formatDuration(clock.waitedMs) }))
  if (r.blocked > 0) add('blocked', tr('pn.run.format.blockedCount', { count: r.blocked }))
  if (r.autoCleared > 0) add('cleared', tr('pn.run.format.checkedCleared', { count: r.autoCleared }))
  if (r.trackersDropped && r.trackersDropped.count > 0) add('trackers', tr('pn.run.format.trackersBlocked', { count: r.trackersDropped.count }))
  const others = r.profilesUsed.filter(p => !p.home)
  if (others.length > 0) add('used', tr('pn.run.format.usedAccounts', { names: listFacts(others.map(p => `${p.name} (${p.label})`)) }))
  const clauses: string[] = []
  const warnings: string[] = []
  // Q-UX: with a "What left this computer" line (r.leaves) the measured "0 secrets reached the AI" is said there; not twice
  if (r.secretsToAi === 0) { if (!r.leaves) clauses.push(tr("pn.run.format.noPasswordsOrCardNumbers")) }
  else warnings.push(tr("pn.run.format.checkThisRunASecret"))
  if (r.sentWithoutOk === 0) clauses.push(tr("pn.run.format.nothingSentWithoutYourOk"))
  else warnings.push(tr("pn.run.format.checkThisRunSomethingWas"))
  if (r.unknownOutcomes > 0) warnings.push(tr("pn.run.format.notConfirmedCheckTheSite", { count: r.unknownOutcomes }))
  return { parts, kinds, clauses, warnings }
}

/** "about $0.04": a cost ESTIMATE from the run's budget events, never a precise charge. */
export function formatCost(usd: number): string {
  if (!Number.isFinite(usd) || usd < 0) return ''
  if (usd < 0.01) return tr("pn.run.format.lessThan001")
  return tr("pn.run.format.aboutCost", { amount: `$${usd < 1 ? usd.toFixed(2) : usd.toFixed(usd < 10 ? 2 : 1)}` })
}

export interface RunCost { usd?: number; /** The model has no known price: no dollar figure, and no dollar limit is enforced (tokens are limited instead). */ unknown?: boolean; tokensIn?: number; tokensOut?: number; cachedInputTokens?: number; /** I1: the person’s AI subscription pays ("ChatGPT plan"): shown instead of a dollar figure. */ includedIn?: string }

/** Latest budget event of a run: costUsd (estimate) or the older costMicroUsd, plus token counts. */
export function runCost(budget: unknown): RunCost | undefined {
  if (!budget || typeof budget !== 'object') return undefined
  const b = budget as { costUsd?: unknown; costMicroUsd?: unknown; costUnknown?: unknown; tokensIn?: unknown; tokensOut?: unknown; cachedInputTokens?: unknown; includedIn?: unknown }
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
  const usd = num(b.costUsd) ?? (num(b.costMicroUsd) !== undefined ? num(b.costMicroUsd)! / 1_000_000 : undefined)
  const includedIn = typeof b.includedIn === 'string' && b.includedIn ? b.includedIn.slice(0, 60) : undefined
  return { usd, ...(b.costUnknown === true && usd === undefined ? { unknown: true } : {}), tokensIn: num(b.tokensIn), tokensOut: num(b.tokensOut), cachedInputTokens: num(b.cachedInputTokens), ...(includedIn ? { includedIn } : {}) }
}

/** I1: "Included in your ChatGPT plan" for a subscription model, else the dollar estimate. */
export function costText(cost: RunCost): string {
  if (cost.includedIn) return tr("pn.run.StatusLine.includedInYour", { includedIn: cost.includedIn })
  return cost.usd !== undefined ? formatCost(cost.usd) : tr("pn.run.format.notEstimated")
}

// ---------------------------------------------------------------------------------------------
// Before-you-start estimate (competitor report item 6): always a RANGE and the word "estimate"; no price = "cost unknown"
// ---------------------------------------------------------------------------------------------

/** $0.12, $1.40, $12.5; a range end under a cent reads "<$0.01". */
export function formatUsdShort(usd: number): string {
  if (!Number.isFinite(usd) || usd < 0) return ''
  if (usd < 0.01) return '<$0.01'
  return `$${usd < 10 ? usd.toFixed(2) : usd.toFixed(1)}`
}

/** "8 to 25 steps", or "about 25 steps" when both ends are the same; `end` is the last figure with its unit, in the person's language. */
const joinRange = (a: string, b: string, end = b): string => (a === b ? tr('pn.run.format.aboutCost', { amount: end }) : tr('pn.n.range', { a, b: end }))

/** "8 to 25 steps" / "about 12 steps". */
export const stepsRange = (r: { low: number; high: number }): string => {
  const lo = Math.max(1, Math.round(r.low))
  const hi = Math.max(lo, Math.round(r.high))
  return joinRange(String(lo), String(hi), tr('al.n.step', { count: hi }))
}

/** "40 to 90 sec" under a minute and a half, else "2 to 5 min". */
export const timeRange = (r: { low: number; high: number }): string => {
  const unit = r.high < 90 ? 'second' : 'minute'
  const whole = (v: number): number => Math.max(1, Math.round(unit === 'second' ? v : v / 60))
  return joinRange(String(whole(r.low)), String(whole(r.high)), unitWords(whole(r.high), unit, 'short'))
}

export const costRange = (r: { low: number; high: number }): string => joinRange(formatUsdShort(r.low), formatUsdShort(r.high))

export interface EstimateText {
  /** "Estimate: 8 to 25 steps, 1 to 3 min, $0.12 to $0.60 with claude-sonnet-5-5" */
  line: string
  /** Where the numbers come from: "From 2 similar earlier runs." / "A rough guess: no similar earlier run yet." */
  basis: string
}

export function formatEstimate(e: RunEstimate): EstimateText {
  const model = e.model.includes('/') ? e.model.slice(e.model.indexOf('/') + 1) : e.model
  const cost = e.includedIn
    ? tr('pn.run.format.includedIn', { plan: e.includedIn })
    : e.costUnknown || !e.costUsd
    ? tr('pn.run.format.costUnknown', { cap: e.capTokens ? tr("pn.run.format.cappedAtAboutTokens", { count: Math.round(e.capTokens).toLocaleString(currentLocale()) }) : '' })
    : e.capUsd ? tr('pn.run.format.costLimit', { cost: costRange(e.costUsd), amount: formatUsdShort(e.capUsd) }) : costRange(e.costUsd)
  const what = listFacts([stepsRange(e.steps), timeRange(e.seconds), cost])
  const line = model && model !== 'unknown' ? tr('pn.run.format.estimateWith', { what, model }) : tr('pn.run.format.estimate', { what })
  const basis = e.basis === 'history' ? tr('pn.run.format.fromRuns', { count: e.basedOn ?? 1 }) : tr("pn.run.format.aRoughGuessNoSimilar")
  return { line, basis }
}
