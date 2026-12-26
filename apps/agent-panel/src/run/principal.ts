// SPDX-License-Identifier: AGPL-3.0-only
// Who started a run, from what the panel already holds: the principal on its approvals, the outside agent's session event, or a
// schedule event. (The replay plan carries it directly.)
import type { PrincipalLike } from '../ui/PrincipalChip'
import type { RunView } from '../state/runs'

export function principalOfRun(run: RunView): PrincipalLike | undefined {
  for (const id of run.approvalOrder) {
    const p = run.approvals[id]?.request.principal
    if (p && p.kind !== 'agent') return p.kind === 'mcp' ? { kind: 'mcp', client: p.client } : { kind: 'schedule', scheduleId: p.scheduleId }
  }
  for (const t of run.timeline) {
    if (t.kind !== 'event') continue
    const e = t.event
    if (e.type === 'external.session') return { kind: 'mcp', client: e.client }
    if (e.type === 'schedule.fired' && !e.attended /* RULED 25 Dec 2026 (R1): "Run now" is the person's own run */) return { kind: 'schedule', scheduleId: e.scheduleId }
  }
  return undefined
}
