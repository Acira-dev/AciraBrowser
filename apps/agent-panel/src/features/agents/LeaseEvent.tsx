// SPDX-License-Identifier: AGPL-3.0-only
// Registry renderers for `lease.requested` (the consent card, pinned above the composer while pending) and
// `external.session` (the "External - <client>" chip line).
import { useEffect, useState } from 'react'
import type { EventRendererProps } from '../../app/registry'
import { LeaseCard } from './LeaseCard'
import { call, normalizeStatus, type McpStatusView } from './model'

import { tr } from '../../ui/tr'
const POLL_MS = 2000

export function LeaseEvent({ event, pinned }: EventRendererProps<'lease.requested'>) {
  const [status, setStatus] = useState<McpStatusView | undefined>()

  useEffect(() => {
    let alive = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const tick = async () => {
      const out = await call('mcp.status', {})
      if (!alive) return
      // 14.10 (architecture review): one failed read is no answer. It used to stand for "nothing pending": polling stopped and the card said closed while the core
      // still waited for the person. A failed read keeps the last status (none yet: the card stays usable) and asks again.
      if (!out.ok) { timer = setTimeout(() => void tick(), POLL_MS); return }
      const s = normalizeStatus(out)
      setStatus(s)
      const stillPending = s.pendingLeases.some((l) => l.pairingId === event.pairingId)
      if (stillPending) timer = setTimeout(() => void tick(), POLL_MS)
    }
    void tick()
    return () => {
      alive = false
      if (timer) clearTimeout(timer)
    }
  }, [event.pairingId, event.seq])

  // Until the first answer arrives assume pending: the card must be usable at once.
  // Q-SEC (board #1): a raise card for the same pairing is its own request: an earlier card is pending only while ITS request is open
  const pending = status ? status.pendingLeases.some((l) => l.pairingId === event.pairingId && (event.requestId ? l.requestId === event.requestId : !l.runId || l.runId === event.runId)) : true
  const lease = status?.leases.find((l) => l.pairingId === event.pairingId)
  return (
    <LeaseCard
      client={event.client}
      pairingId={event.pairingId}
      {...(event.requestId ? { requestId: event.requestId } : {})}
      origins={event.origins}
      wantsActions={event.allowActions}
      suggestActions={!!event.suggestActions}
      pending={pending}
      granted={lease ? { origins: lease.origins, allowActions: lease.allowActions, expiresAt: lease.expiresAt, ...(lease.askPerSite ? { askPerSite: true } : {}) } : undefined}
      autoFocus={!!pinned}
      delegatesTask={!!event.delegatesTask}
      {...(event.askSite ? { askSite: event.askSite } : {})}
    />
  )
}

export function ExternalSessionLine({ event }: EventRendererProps<'external.session'>) {
  return (
    <div className="ap-lease__record" data-testid="external-session" data-state={event.state}>
      {event.state === 'started' ? tr("pn.agents.LeaseEvent.externalAgentStartedASession", { client: event.client }) : tr("pn.agents.LeaseEvent.externalAgentEndedItsSession", { client: event.client })}
    </div>
  )
}
