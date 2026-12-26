// SPDX-License-Identifier: AGPL-3.0-only
// SEAM5 part 3: the permit of a task start that shows NO card (read only, act freely, an outside agent, a card already applied, no card machinery): a permit without a task record (no word is
// read), requested on that start path like on the card path (runtime/run-manager.ts preRunCard), so every task holds one and its limit numbers are adopted through the bounded installer
// (guard/sync-tables.ts `adoptPermitLimits`). A run that already holds a permit keeps it. A failed answer is the strictest permit, as everywhere (the question model then clears nothing for the run).
import { DECISION_TIMEOUT_MS } from './call'
import type { DecisionClient, Permit, TaskRecord } from './decision-client'
import { adoptRunLimits } from './sync-tables'
import { taskPermitVia } from './task-permit'
import { adoptDeliveredGrid } from './delivered-view' // CUT2A

export async function startPermitVia(
  c: DecisionClient,
  run: { id?: string; permit?: Permit; posture: string; intent?: { kind: 'chat' | 'read' | 'act' }; principal: { kind: string }; isLive(): boolean },
  timeoutMs = DECISION_TIMEOUT_MS,
  of?: object, // FIX5 (item 4, 1e): the client whose state this task's numbers belong to (absent = the process-level state)
  task?: TaskRecord,
  signal?: AbortSignal, // SKILL2: Stop during the wait ends it at once (the run is then not live and keeps no permit)
 // SKILL1: the record of the person's words (the sites they typed), when the start reads them: the permit then names those sites, like a chat send's does
): Promise<Permit | undefined> {
  if (run.permit) return run.permit
  const principal = run.principal.kind === 'agent' ? 'agent' : run.principal.kind === 'schedule' ? 'schedule' : 'mcp'
  const ask = taskPermitVia(c, { intentKind: run.intent?.kind ?? task?.kind ?? 'act', posture: run.posture, principal, ...(task ? { task } : {}) }, timeoutMs)
  const p = signal ? await Promise.race([ask, new Promise<undefined>((r) => { if (signal.aborted) r(undefined); else signal.addEventListener('abort', () => r(undefined), { once: true }) })]) : await ask
  if (!p) { void ask.catch(() => undefined); return run.permit }
  if (!run.permit && run.isLive()) {
    run.permit = p
    adoptRunLimits(run.id, p, of) // FIX3 (item 1d): this task's own numbers (they used to be installed for the whole process)
    adoptDeliveredGrid(p, run.posture) // CUT2A: the server's "everywhere" cells, display data for the rules page of a cut build
  }
  return run.permit
}
