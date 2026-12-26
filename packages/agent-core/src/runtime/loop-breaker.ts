// SPDX-License-Identifier: AGPL-3.0-only
// R101 RA-3 (real run t20, Gemini Flash-Lite): the model cycled "navigate home, look, click next" six times over 223 s and 27 steps and then gave a wrong answer; nothing stopped it
// before the 60-step cap. This is the engine's own loop breaker: deterministic, from what the run did (never the model's words), and it only ever ENDS the repeating:
//   - repeat: the same action (kind + target + destination) is carried out in the same page state (the last thing the run read or navigated to on that tab is the same)
//     LIMITS.repeatAction times, each time after the model looked at the page again in between;
//   - stall: LIMITS.redundantLooks looks at a page (a read, or a navigation) in a row that show a page state this run has already seen: nothing new is arriving.
// A legitimate pagination or a long form never trips either: every page of a pagination is a new page state (a new address or new text), a click on a different element is a
// different action, and typing into a long form is neither a look nor a repeat. Counters of a helper are its own (a helper repeating itself ends THAT helper).
// What a trip does is decided by the caller (runtime/dispatcher.ts): the same pause the older repeat guard uses, plus one plain sentence for the person.
// Nothing here allows, grants or runs anything.

import type { ActionFacts, ToolResult } from '../contracts'
import { sha256Hex } from './util'

/** Thresholds, in one place (tests and the settings can override them). */
export const LOOP_LIMITS = { repeatAction: 4, redundantLooks: 8 } as const
export type LoopLimits = { repeatAction: number; redundantLooks: number }

const LOOK_KINDS = new Set(['snapshot', 'read', 'diff', 'screenshot'])
const NAV_KINDS = new Set(['navigate', 'tab_open'])
const ACT_KINDS = new Set(['click', 'press', 'type', 'fill', 'select', 'check', 'uncheck', 'hover', 'focus', 'drag', 'scroll'])

export interface LoopTrip {
  rule: 'repeat' | 'stall'
  /** The page the run was on when it started going round (host, for the sentence to the person). */
  site: string
}

interface WorkerLoop {
  seen: Set<string>
  /** consecutive looks at an already-seen page state */
  redundant: number
  /** a look happened since the last action (an action repeated without a look in between is not counted: "+" pressed four times in a row is not a loop) */
  looks: number
  /** per tab: the key of what the run last read or navigated to there */
  state: Map<string, string>
  actions: Map<string, { count: number; looksAt: number }>
  /** how many times a tab's looked-at / navigated-to page state changed (the first look is not a change) */
  changes: number
}

const clean = (s: string | undefined): string => String(s ?? '').replace(/\s+/g, ' ').trim().toLowerCase().slice(0, 120)
const pageKey = (url: string | undefined): string => {
  try {
    const u = new URL(String(url))
    return `${u.origin}${u.pathname}${u.search}`
  } catch {
    return String(url ?? '').slice(0, 200)
  }
}
const hostOf = (url: string | undefined): string => {
  try {
    return new URL(String(url)).host.replace(/^www\./, '')
  } catch {
    return 'this site'
  }
}
const textOf = (data: unknown): string | undefined => (typeof data === 'string' ? data : data && typeof data === 'object' && typeof (data as { text?: unknown }).text === 'string' ? (data as { text: string }).text : undefined)

export class LoopBreaker {
  private readonly workers = new WeakMap<object, Map<string, WorkerLoop>>()
  constructor(private readonly limits: LoopLimits = LOOP_LIMITS) {}

  private of(run: object, workerId: string): WorkerLoop {
    let map = this.workers.get(run)
    if (!map) this.workers.set(run, (map = new Map()))
    let w = map.get(workerId)
    if (!w) map.set(workerId, (w = { seen: new Set(), redundant: 0, looks: 0, state: new Map(), actions: new Map(), changes: 0 }))
    return w
  }

  /**
   * LONGRUN5: how many times the page this worker looks at (or navigates to) has CHANGED so far (a token; 0 until a second, different page). The "same call three turns in a row" guard (dispatcher `isRepeat`) adds it to its
   * signature: clicking "next" after each page, with a look at the new page in between, is a paging loop that makes progress (a different page every turn), not the same call again. The same call
   * with NO new look in between has the same token and is still caught.
   */
  stateToken(run: object, workerId: string): string {
    return String(this.workers.get(run)?.get(workerId)?.changes ?? 0)
  }

  /** Start over for a helper / the lead (the person said go on after a pause). */
  reset(run: object, workerId?: string): void {
    const map = this.workers.get(run)
    if (!map) return
    if (workerId) map.delete(workerId)
    else map.clear()
  }

  /** A finished, successful step. Returns the trip when this step shows the run going round in circles. */
  observe(run: object, workerId: string, facts: ActionFacts, result: Extract<ToolResult, { ok: true }>): LoopTrip | undefined {
    const kind = facts.kind
    const w = this.of(run, workerId)
    const tab = String(facts.tabId ?? '')
    if (LOOK_KINDS.has(kind) || NAV_KINDS.has(kind)) {
      const text = textOf(result.data)
      const key = NAV_KINDS.has(kind) ? `nav:${pageKey(facts.destinationUrl ?? facts.url)}` : text ? `look:${sha256Hex(text)}` : `look:${pageKey(facts.url)}`
      w.looks++
      const before = w.state.get(tab)
      if (before !== undefined && before !== key) w.changes++
      w.state.set(tab, key)
      if (w.seen.has(key)) w.redundant++
      else {
        w.seen.add(key)
        w.redundant = 0
      }
      return w.redundant >= this.limits.redundantLooks ? this.trip(run, workerId, 'stall', facts) : undefined
    }
    if (!ACT_KINDS.has(kind)) return undefined
    const sig = [kind, clean(facts.target?.role), clean(facts.target?.name), facts.text ? sha256Hex(facts.text).slice(0, 12) : '', pageKey(facts.destinationUrl)].join('|')
    const at = `${sig}@${w.state.get(tab) ?? pageKey(facts.url)}`
    const seen = w.actions.get(at)
    // the same action again counts only when the page was looked at since the last time (otherwise it is a deliberate run of identical presses)
    if (!seen) {
      w.actions.set(at, { count: 1, looksAt: w.looks })
      w.redundant = 0 // an action not yet tried in this page state is progress (trying nine different buttons, looking after each, is not going round in circles)
    }
    else if (w.looks > seen.looksAt) {
      seen.count++
      seen.looksAt = w.looks
    }
    return (w.actions.get(at)?.count ?? 0) >= this.limits.repeatAction ? this.trip(run, workerId, 'repeat', facts) : undefined
  }

  /**
   * An action that was tried but did not go through (asked and refused, blocked): a different action is still an attempt at something new, so it ends a run of redundant looks
   * (the person said no to one button, the agent tries the next: not going round in circles). It never counts as a repeat.
   */
  attempted(run: object, workerId: string, facts: ActionFacts): void {
    if (!ACT_KINDS.has(facts.kind)) return
    const w = this.of(run, workerId)
    const sig = [facts.kind, clean(facts.target?.role), clean(facts.target?.name), facts.text ? sha256Hex(facts.text).slice(0, 12) : '', pageKey(facts.destinationUrl)].join('|')
    const at = `${sig}@${w.state.get(String(facts.tabId ?? '')) ?? pageKey(facts.url)}`
    if (!w.actions.has(at)) {
      w.actions.set(at, { count: 0, looksAt: w.looks })
      w.redundant = 0
    }
  }

  private trip(run: object, workerId: string, rule: LoopTrip['rule'], facts: ActionFacts): LoopTrip {
    this.reset(run, workerId) // what comes after the pause starts clean
    return { rule, site: hostOf(facts.url ?? facts.destinationUrl ?? facts.origin) }
  }
}
