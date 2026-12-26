// SPDX-License-Identifier: AGPL-3.0-only
// GUARD CUT: the DEVICE collector of a held page request, moved verbatim out of ./held-request.ts (which re-exports it). It reads the hold reason and the facts the device keeps; the decision stays there.
import type { RequestRecord } from '../guard/decision-client'

/** What the device keeps per held request id (runtime/trial-shell.ts `heldFacts`). */
export interface HeldFactsSeen { pageInit: boolean; bodyless: boolean; clean: boolean; data: boolean }

/** Device collector: the content-free record of one held request. `seen` = the classifier's facts for this request id (undefined = none recorded). */
export function heldRequestRecordOf(i: { reason: string; clickHeld: boolean; seen: HeldFactsSeen | undefined; taskId?: string }): RequestRecord {
  const late = i.reason === 'effect_late'
  const facts = i.clickHeld ? undefined : i.seen ?? (late ? undefined : { pageInit: false, bodyless: false, clean: false, data: false })
  return {
    v: 1, point: 'held', late, clickHeld: i.clickHeld,
    ...(facts ? { facts: { pageInit: facts.pageInit === true, bodyless: facts.bodyless === true, clean: facts.clean === true, data: facts.data === true } } : {}),
    ...(i.taskId !== undefined ? { taskId: i.taskId } : {}),
  }
}
