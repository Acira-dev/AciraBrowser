// SPDX-License-Identifier: AGPL-3.0-only
// FIX3 (item 2): Acira's default rows for the Rules page in a cut build, asked of the server BEFORE any task has run.
//
// Why SIMPLE1's first try did not work in the app: it asked for a task permit with no task. A remote decision client answers a permit only for a task it has a connection for (guard/remote-decision-client.ts
// `permit`: no task id = `no_task`, nothing is sent), and a limits-only permit carries no grid anyway. The test used a fake client that answered a taskless permit with a grid, which no real client does.
//
// What works taskless is the app-level call that already exists for the Websites tab: `explain_site` (the effective rules of a site, decided on the server from a content-free record, no task, nothing
// counted against a task, signed-in account only). Here it is asked for no site at all, with the person's own
// saved rules left OUT of the record, for every kind of action the page lists, in batches of the wire's row limit. The answer is display data only (guard/delivered-view.ts); nothing is decided or applied by it.
import { explainVia } from './calls'
import type { DecisionClient, ExplainRecord, SiteGrid } from './decision-client'
import { adoptCleanGrid, adoptDeliveredGrid } from './delivered-view'
import { cardEvalArgs } from '../policy/card'
import { evalRecordOf } from '../policy/eval-collect'
import { GENERAL_ROW_LABELS } from '../policy/row-labels'

/** The wire's limit of rows in one explain record (guard/record-schemas.ts MAX_EXPLAIN_ROWS). */
const BATCH = 24

/**
 * The record of one batch: the SAME per-kind rows the task permit's "everywhere" grid is made of (policy/permit-record.ts gridRecordOf: `cardEvalArgs` at no site, the first posture), with no saved rule in
 * it, so the answer is Acira's own default for the kind of action: not the person's rule, and not the explain view's own facts (it has no picked upload path, so it would show an upload as blocked).
 */
function recordOf(classes: readonly (typeof GENERAL_ROW_LABELS)[number]['actionClass'][]): ExplainRecord {
  const tokens: string[] = []
  const rows = classes.map((cls) => { const a = cardEvalArgs(cls, undefined, 'ask_first', [], 'home', []); return evalRecordOf(a.cls, a.input, [], {}, tokens) })
  return { v: 1, rules: [], saved: [], rows }
}

/**
 * Asks the server for Acira's default rows and keeps them as display data. All or nothing: an answer that is missing a batch delivers no row (a half-filled page would read as "these are the defaults").
 * Never throws; a failed call leaves the page saying the defaults are not available (the next open tries again).
 */
export async function loadDefaultsGrid(c: DecisionClient, timeoutMs = 4_000): Promise<void> {
  const classes = GENERAL_ROW_LABELS.map((l) => l.actionClass)
  const cells: Record<string, { verdict: SiteGrid['rows'][number]['verdict']; locked: boolean }> = {}
  for (let i = 0; i < classes.length; i += BATCH) {
    const grid = await explainVia(c, recordOf(classes.slice(i, i + BATCH)), timeoutMs)
    if (!grid) return
    for (const r of grid.rows) cells[r.actionClass] = { verdict: r.verdict, locked: r.locked }
  }
  adoptCleanGrid(cells) // RULES8
  adoptDeliveredGrid({ grid: { '*': cells } as never })
}
