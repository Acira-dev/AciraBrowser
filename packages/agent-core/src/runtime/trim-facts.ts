// SPDX-License-Identifier: AGPL-3.0-only
// BU8: the facts the engine already holds, in the shape the note that replaces trimmed turns takes (agent/trim-summary.ts). Read only when turns were trimmed.
// Nothing new is stored: the person's messages, the task list and the tally are the run's own records. Rows and items written from pages that stay on
// the user's computer are left out exactly as the per-step blocks leave them out (`mayShow`).

import type { TrimFacts } from '../agent/trim-summary'
import type { RunTally } from '../agent/tally'
import type { TaskLedger, LedgerItem } from './task-ledger'

export interface TrimFactsSource {
  userMessages: readonly string[]
  ledger: TaskLedger
  tally: RunTally
}

const one = (i: LedgerItem, withResult: boolean): string => {
  const base = `#${i.id} ${i.text}`
  if (withResult && i.status === 'done' && i.result) return `${base} -> ${i.result.length > 120 ? `${i.result.slice(0, 120)}...` : i.result}`
  if (i.status === 'failed') return `${base} -> ${i.reason ?? 'could not be done'}`
  return base
}

export function trimFactsOf(run: TrimFactsSource, mayShow?: (sites: readonly string[]) => boolean): TrimFacts {
  // (no budget line: it changes every step and would rewrite the note each time; the 75 % / 90 % notices carry the budget)
  const items = run.ledger.items.filter((i) => !i.sites?.length || !mayShow || mayShow(i.sites))
  const by = (s: LedgerItem['status']): string[] => items.filter((i) => i.status === s).map((i) => one(i, true))
  return {
    personMessages: run.userMessages,
    parts: { done: by('done'), doing: by('doing'), todo: by('todo'), failed: by('failed') },
    ...(run.tally.digestLines(mayShow) ? { collected: run.tally.digestLines(mayShow)! } : {}),
  }
}
