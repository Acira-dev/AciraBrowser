// SPDX-License-Identifier: AGPL-3.0-only
// GUARD CUT (CUT2A): what a cut bundle carries INSTEAD of policy/defaults.ts (scripts/guard-cut.mjs CUT_SWAPS). Acira's default rows, their posture columns and their rule ids are not on
// the device. Same exports the device reads:
//   - display text and vocabulary (labels, posture names) and the device's hard floor classes: the same values (../../policy/row-labels, ../../policy/floor-classes);
//   - the rows the rules page shows (`defaultRowsShown`): the server-delivered display cells (guard/delivered-view.ts: kind of action -> verdict + locked, the same verdict in every
//     column), or undefined when none was delivered (the page says the defaults are not available);
//   - `defaultRowFor` / `defaultRulesFor` (the plan card's display rows, the rules service's "cannot be set to Allow" check, the audit list): the delivered cell, else the STRICT row: a
//     plain read (read / navigate / tab_open) allowed, a floor class blocked, every other kind asked and locked. Never looser than Acira's rows (test/guard/cut2a.test.ts).
import type { ActionClass, Decision, Posture, Rule } from '../contracts'
import { FLOOR_CLASSES } from './floor-classes'
import { GENERAL_ROW_LABELS, POSTURES } from './row-labels'
import { deliveredGrid, pageGrid } from '../guard/delivered-view'

export { FLOOR_CLASSES, GENERAL_ROW_LABELS, POSTURES }

/** The one rule id the gate still tests by name (runtime/dispatcher.ts, the download event: an executable held for the person's OK only when the floor is its only reason). Goes with
 *  guard/reasons.ts when the gate reads reason codes (CUT2A.md). In a cut bundle no strict answer carries it, so the stricter branch (cancel) is taken. */
export const FLOOR_EXECUTABLE_DOWNLOAD_ID = 'floor.file_download.executable'

export interface DefaultRow {
  actionClass: ActionClass
  ask_first: Decision
  read_only: Decision
  skip_confirmations: Decision
  locked: boolean
  floor: boolean
  note?: string
}

const PLAIN: ReadonlySet<string> = new Set(['read', 'navigate', 'tab_open'])
const CLASSES: readonly ActionClass[] = GENERAL_ROW_LABELS.map((l) => l.actionClass)

/** No Acira rows on this device. */
export const DEFAULT_ROWS: readonly DefaultRow[] = Object.freeze([])
export const DEFAULT_BY_CLASS: ReadonlyMap<ActionClass, DefaultRow> = new Map()

function strictRow(c: ActionClass): DefaultRow {
  if (FLOOR_CLASSES.has(c)) return { actionClass: c, ask_first: 'block', read_only: 'block', skip_confirmations: 'block', locked: true, floor: true }
  if (PLAIN.has(c)) return { actionClass: c, ask_first: 'allow', read_only: 'allow', skip_confirmations: 'allow', locked: false, floor: false }
  return { actionClass: c, ask_first: 'ask', read_only: 'block', skip_confirmations: 'ask', locked: true, floor: false }
}

function deliveredRow(c: ActionClass, g: ReadonlyMap<string, { verdict: Decision; locked: boolean }> | undefined = deliveredGrid()): DefaultRow | undefined {
  const cell = g?.get(c)
  if (!cell) return undefined
  // a delivered cell may only be stricter than the device's hard floor
  if (FLOOR_CLASSES.has(c)) return strictRow(c)
  return { actionClass: c, ask_first: cell.verdict, read_only: cell.verdict, skip_confirmations: cell.verdict, locked: cell.locked, floor: false }
}

export function defaultRowFor(c: ActionClass): DefaultRow {
  return deliveredRow(c) ?? strictRow(c)
}

/** The rows the rules page shows: the delivered ones (display order), or undefined (not available). */
export function defaultRowsShown(): readonly DefaultRow[] | undefined {
  const g = pageGrid() // RULES8 / RULES11: Acira's own cells, the stricter of the clean and the delivered one
  if (!g) return undefined
  return CLASSES.filter((c) => g.has(c)).map((c) => deliveredRow(c, g) as DefaultRow)
}

export function defaultRuleId(posture: Posture, c: ActionClass): string {
  return FLOOR_CLASSES.has(c) ? `floor.${c}` : `default.${posture}.${c}`
}

/** The display rows of a posture as Rule rows (the plan card): delivered or strict. */
export function defaultRulesFor(posture: Posture): Rule[] {
  return CLASSES.map((c) => {
    const r = defaultRowFor(c)
    return { id: defaultRuleId(posture, c), revision: 1, layer: r.floor ? 'floor' : 'default', scope: 'general', actionClass: c, decision: r[posture], locked: r.locked, source: 'acira_default', createdAt: 0 } as Rule
  })
}

export function extraFloorRules(): Rule[] {
  return []
}

export function allDefaultRules(): Rule[] {
  return defaultRulesFor('ask_first')
}
