// SPDX-License-Identifier: AGPL-3.0-only
// VENDOR2: the thin adapter between OUR step record (contracts.ts StepEvent: written by the dispatcher from the engine's own facts, never from model words) and the loop-guard and
// verification-debt code that is placed as FILES under vendor/nanobrowser-agent (Nanobrowser src/agent/guards.ts and completion.ts, Apache-2.0; see vendor/nanobrowser-agent/README.md).
// Those files read a tool `Result` (ok, error.delivered, receipt.effect.verdict, receipt.postcondition, receipt.dispatched, pageError, pending, page.rev, data.met). The step record has no
// such object, so this file builds one from the facts the engine already has:
//   effect word (act-evidence)        -> receipt.effect.verdict   no_change = none, unclear = unattributable, page_changed / navigated / new_tab / dialog = changed
//   expect (act's own check)          -> receipt.postcondition    met / not_met = unmet / not_checked
//   delivery done / unknown / not_sent-> receipt.dispatched and error.delivered (true / 'unknown' / false)
//   errorCode (the call failed)       -> ok false + error.code
//   dialogPending / effect 'dialog'   -> pending [dialog]
//   pageError (the page after the action could not be read) -> pageError
//   waitMet (a wait that ended on its condition, not on time) -> data.met
//   a step that showed the page react -> page { tabId, rev, changed: 'diff' } (rev = the step's place in the run: later is newer)
// Nothing here allows, grants or runs anything, and nothing here asks the person anything.

import type { RunEvent, StepEvent } from '../contracts'
import type { DebtEntry } from '../../../../vendor/nanobrowser-agent/src/agent/completion'
import { clearsDebt, createsDebt, unverifiedLines } from '../../../../vendor/nanobrowser-agent/src/agent/completion'
import { ERROR_STOP, Guards, NO_EFFECT_NUDGE, NO_EFFECT_STOP, REPEAT_LIMIT, REPEAT_WINDOW } from '../../../../vendor/nanobrowser-agent/src/agent/guards'
import type { Result } from '../../../../vendor/nanobrowser-agent/acira-shim/browser-control'

export { ERROR_STOP, NO_EFFECT_NUDGE, NO_EFFECT_STOP, REPEAT_LIMIT, REPEAT_WINDOW }

/** The effect words (tools/act-evidence.ts) that mean the page showed its reaction to the step. */
const SHOWS_PAGE = new Set(['page_changed', 'navigated', 'new_tab'])
/** Our step kinds that look at a tab (the vendored code's snapshot / find / read / screenshot). */
const READ_TOOL: Record<string, string> = { snapshot: 'snapshot', read: 'read', grep: 'find', screenshot: 'screenshot', diff: 'snapshot' }
/** Our step kinds as the vendored code names the tool (its PAGE_ACTIONS: click, set, fill_form, type, press, hover, scroll, navigate, handle_dialog, upload). */
const ACT_TOOL: Record<string, string> = {
  click: 'click', drag: 'click', type: 'type', fill: 'fill_form', vault_fill: 'fill_form', select: 'set', check: 'set', uncheck: 'set', press: 'press', upload: 'upload',
  hover: 'hover', scroll: 'scroll', navigate: 'navigate',
}

/** The facts of one finished step the adapter reads (a StepEvent has them all; the guards get them from the dispatcher before the step is written). */
export interface StepFacts {
  tool: string
  kind: string
  ok: boolean
  /** error code when !ok */
  errorCode?: string
  delivery?: StepEvent['delivery']
  effect?: string
  expect?: 'met' | 'not_met' | 'not_checked'
  dialogPending?: boolean
  pageError?: boolean
  waitMet?: string
}

/** The vendored `Result` for a step, and the tool name the vendored code knows it by. `rev` is the step's place in the run (a later step is a newer page state). */
export function resultOfStep(s: StepFacts, rev: number, tabNum: number): { tool: string; result: Result } {
  const readTool = READ_TOOL[s.kind]
  const tool = s.tool === 'handle_dialog' ? 'handle_dialog' : (readTool ?? ACT_TOOL[s.kind] ?? s.kind)
  const delivered: boolean | 'unknown' = s.delivery === 'done' ? true : s.delivery === 'unknown' ? 'unknown' : false
  // a look that did not complete shows nothing (JOB0 T3): it is a failed result for the vendored clearing rule
  const ok = s.ok && (!readTool || s.delivery === 'done')
  if (!ok) {
    return { tool, result: { ok: false, text: '', error: { code: s.errorCode ?? (readTool ? 'look_incomplete' : 'failed'), message: '', delivered, hint: '' } } }
  }
  const result: Result = { ok: true, text: '' }
  if (s.effect !== undefined || delivered === 'unknown') {
    const verdict = s.effect === 'no_change' ? 'none' : s.effect === 'unclear' || s.effect === undefined ? 'unattributable' : 'changed'
    result.receipt = {
      action: s.kind,
      mechanism: 'pointer',
      dispatched: delivered === 'unknown' ? 'unknown' : delivered,
      effect: { verdict, signals: [] },
      ...(s.expect ? { postcondition: { status: s.expect === 'met' ? ('met' as const) : s.expect === 'not_met' ? ('unmet' as const) : ('not_checked' as const) } } : {}),
    }
  }
  if (s.dialogPending || s.effect === 'dialog') result.pending = [{ kind: 'dialog', detail: '' }]
  if (s.pageError) result.pageError = { code: 'page_state_unreadable', message: '', delivered: false, hint: '' }
  if (s.effect && SHOWS_PAGE.has(s.effect)) result.page = { tabId: tabNum, url: '', title: '', rev, changed: 'diff' }
  else if (readTool) result.page = { tabId: tabNum, url: '', title: '', rev, changed: 'full' }
  if (tool === 'wait') result.data = { met: s.waitMet ?? 'time' }
  return { tool, result }
}

/** Our label of a debt: the step's kind and tab, never a page's words (the vendored `debtLabel` prints the target's name; engine notes carry none). */
const labelOf = (s: StepEvent): string => `${s.kind}${s.tabId ? ` on tab ${s.tabId}` : ''}`

export type TimelineItem = { step: StepEvent } | { closedTab: string }

/** The timeline of a run's record that matters for debt: its steps and the tabs the browser reported closed, in order. */
export function timelineOf(events: ReadonlyArray<RunEvent>): TimelineItem[] {
  const out: TimelineItem[] = []
  for (const e of events) {
    if (e.type === 'step') out.push({ step: e.step })
    else if (e.type === 'tab.released' && e.closed) out.push({ closedTab: String(e.tabId) })
  }
  return out
}

export interface DebtView {
  /** the labels of the debts still open, oldest first */
  open: string[]
  /** the labels of the debts on a tab that closed before anyone looked: they can never be cleared */
  lost: string[]
  /** vendored `unverifiedLines`: "<step> on tab <id>: not verified, the tab closed." */
  lostLines: string[]
  /** the tabs (by id) with a debt still open */
  openTabs: string[]
}

/**
 * The verification debt of the lead's steps, by the vendored rules (completion.ts `createsDebt` opens it, `clearsDebt` clears it; a debt on a tab that closed becomes unverifiable).
 * Only the lead's own steps count (a helper's tab is not the lead's debt, as before).
 */
export function debtOfTimeline(items: ReadonlyArray<TimelineItem>): DebtView {
  const nums = new Map<string, number>()
  const num = (t: string | undefined): number => {
    const k = t ?? ''
    let n = nums.get(k)
    if (n === undefined) nums.set(k, (n = nums.size + 1))
    return n
  }
  let entries: Array<DebtEntry> = []
  const tabOf = new Map<number, string>()
  let rev = 0
  const closed = new Set<number>() // a tab can close while the step is still running: its closure is then recorded BEFORE the step, and the debt is unverifiable all the same
  for (const it of items) {
    if ('closedTab' in it) {
      const n = num(it.closedTab)
      closed.add(n)
      for (const d of entries) if (d.state === 'open' && d.tabId === n) d.state = 'unverifiable'
      continue
    }
    const s = it.step
    if (s.workerId !== 'root' || s.kind === 'meta' || s.delivery === 'not_sent') continue
    rev++
    const tabNum = num(s.tabId === undefined ? undefined : String(s.tabId))
    tabOf.set(tabNum, s.tabId === undefined ? '' : String(s.tabId))
    const { tool, result } = resultOfStep(
      { tool: s.tool, kind: s.kind, ok: !s.errorCode, ...(s.errorCode ? { errorCode: s.errorCode } : {}), delivery: s.delivery, ...(s.effect !== undefined ? { effect: s.effect } : {}), ...(s.expect ? { expect: s.expect } : {}), ...(s.dialogPending ? { dialogPending: true } : {}), ...(s.pageError ? { pageError: true } : {}), ...(s.waitMet ? { waitMet: s.waitMet } : {}) },
      rev,
      tabNum,
    )
    entries = entries.filter((d) => d.state !== 'open' || !clearsDebt(tool, result, d))
    if (createsDebt(tool, result)) entries.push({ toolCallId: `s${rev}`, tabId: tabNum, state: closed.has(tabNum) ? 'unverifiable' : 'open', label: labelOf(s), rev })
  }
  const open = entries.filter((d) => d.state === 'open')
  return {
    open: open.map((d) => d.label),
    lost: entries.filter((d) => d.state === 'unverifiable').map((d) => d.label),
    lostLines: unverifiedLines(entries),
    openTabs: [...new Set(open.map((d) => tabOf.get(d.tabId) ?? ''))],
  }
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------
// loop guards: one vendored `Guards` per worker of a run; the verdict is read from its state (what it counted) and its return value (what it decided)
// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------

export interface GuardFacts extends StepFacts {
  /** the no-effect key: tab + kind + role + name (survives a re-snapshot); undefined for a kind the no-effect rule does not cover */
  noEffectKey?: string
  /** the page-aware signature of the call, built before the call (tool, arguments without the stated reason, page state); absent: the call can never repeat */
  signature?: string
}

/** What the vendored guards decided for one call, in our words (the sentences stay ours: fixed engine text, no page words). */
export interface GuardOutcome {
  /** `Guards.record` ended the run: 5 failed calls in a row, or 3 no-effect steps on one target */
  stop?: 'errors' | 'no_effect'
  /** the no-effect count of this step's target reached the nudge level (and the step was counted) */
  noEffectNudge?: boolean
  /** the same call and outcome REPEAT_LIMIT times within the last REPEAT_WINDOW calls (the vendored verdict's nudge) */
  repeatWindowNudge?: boolean
  /** this step failed for a reason that is a fault of the step (the safety layer answering is never one) */
  fault: boolean
}

export class WorkerGuard {
  readonly guards = new Guards()
  private seq = 0

  /**
   * One finished call, through the vendored `Guards.record`. Ours around it: the safety layer answering (a rule, the person, a limit, Stop) is not a fault and leaves the failure streak
   * as it was; the target key is stable across snapshots; a step the page reacted to starts that target's count over.
   */
  record(f: GuardFacts, notAFault: boolean): GuardOutcome {
    const s = this.guards.state
    this.seq++
    const tool = READ_TOOL[f.kind] ?? ACT_TOOL[f.kind] ?? f.tool
    const target = f.noEffectKey && ACT_TOOL[f.kind] ? f.noEffectKey : undefined
    const args: Record<string, unknown> = { sig: f.signature ?? `#${this.seq}`, ...(target ? { target } : {}) }
    const { result } = resultOfStep(f.ok ? { ...f, delivery: 'done' } : f, this.seq, 0) // a finished tool call is what the signature and the no-effect rule see; the debt rules read the ledger's own delivery word
    const faultFail = !f.ok && !notAFault
    const streakBefore = s.errorsInRow
    const countBefore = target ? (s.noEffect[JSON.stringify(target)] ?? 0) : 0
    const verdict = this.guards.record(tool, args, result, faultFail)
    if (!f.ok && notAFault) s.errorsInRow = streakBefore // not a fault: neither counted nor reset
    const countAfter = target ? (s.noEffect[JSON.stringify(target)] ?? 0) : 0
    const out: GuardOutcome = { fault: faultFail }
    if (verdict.stop) out.stop = verdict.guard === 'errors' ? 'errors' : 'no_effect'
    else if (target && countAfter > countBefore && countAfter >= NO_EFFECT_NUDGE) out.noEffectNudge = true
    else if (verdict.nudge) out.repeatWindowNudge = true
    // OURS (kept): a page that reacted starts the count of this target over (our key is stable across snapshots, the original's is a ref that a new snapshot renews)
    if (target && f.ok && f.effect && f.effect !== 'no_change' && f.effect !== 'unclear') delete s.noEffect[JSON.stringify(target)]
    return out
  }
}
