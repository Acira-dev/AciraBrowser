// SPDX-License-Identifier: AGPL-3.0-only
// Who started a run, as a small chip: "External - Claude Code" for an outside agent (MCP), "Scheduled" for a schedule. A run the
// person started in the panel (principal "agent") shows no chip: that is the default. The client name is the outside agent's own
// label: plain text, cleaned and short, never markup and never a pairing id.
import { Bot, CalendarClock } from '@/ui/icons'
import { stripInvisible } from './safeText'

import { tr } from './tr'
export type PrincipalLike =
  | { kind: 'agent' }
  | { kind: 'mcp'; client?: string; pairingId?: string }
  | { kind: 'schedule'; scheduleId?: string }

const cleanClient = (s: string | undefined): string => stripInvisible(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60)

/** The chip text, or undefined when the run needs none. */
export function principalLabel(p: PrincipalLike | undefined): string | undefined {
  if (!p) return undefined
  if (p.kind === 'mcp') return `External - ${cleanClient(p.client) || 'another agent'}`
  if (p.kind === 'schedule') return 'Scheduled'
  return undefined
}

export function PrincipalChip({ principal }: { principal: PrincipalLike | undefined }) {
  const label = principalLabel(principal)
  if (!label || !principal) return null
  const Icon = principal.kind === 'schedule' ? CalendarClock : Bot
  const title = principal.kind === 'schedule' ? tr("pn.ui.PrincipalChip.thisTaskWasStartedBy2") : tr("pn.ui.PrincipalChip.thisTaskWasStartedBy")
  return (
    <span className="ap-principal" data-principal={principal.kind} title={title} data-testid="principal-chip">
      <Icon size={12} aria-hidden="true" />{label}
    </span>
  )
}
