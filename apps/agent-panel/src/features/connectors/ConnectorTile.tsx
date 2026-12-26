// SPDX-License-Identifier: AGPL-3.0-only
// A row of the ready-made apps and of Browse all. The row itself is the button that opens the details (its plate and its press reach over the whole row); Connect is a second button beside it, never inside it,
// so each has its own place for the keyboard. What cannot be connected yet says so in plain quiet words and opens its details all the same.
import { useId, type ReactNode } from 'react'
import { tr } from '../../ui/tr'

export function ConnectorTile({ logo, name, badge, line, detailsLabel, onOpen, busy, notYet, action, ...li }: {
  logo: ReactNode; name: string; badge?: ReactNode; line: ReactNode; detailsLabel: string
  /** opens the details; without it (an app that is connected already) the row is plain and `action` is its one control */
  onOpen?: () => void; busy?: boolean; notYet?: boolean; action?: ReactNode
  title?: string; 'data-added'?: string; 'data-tier'?: string
}) {
  const id = useId()
  const body = <>
    {logo}
    <span className="ap-conn__tilebody"><strong>{name}{badge}</strong><span id={id} className="ap-conn__small ap-muted" data-testid="ready-line" dir="auto">{line}</span></span>
    {notYet && <span id={`${id}n`} className="ap-conn__notyet" data-testid="not-available">{tr('pn.connectors.ReadyMade.notAvailable')}</span>}
  </>
  return (
    <li className="ap-conn__tile" {...li}>
      {onOpen ? <button type="button" className="ap-conn__open" aria-label={detailsLabel} aria-describedby={notYet ? `${id} ${id}n` : id} disabled={busy} onClick={onOpen}>{body}</button> : <div className="ap-conn__open">{body}</div>}
      {action}
    </li>
  )
}

/** The row's own Connect key. */
export const ConnectKey = ({ name, busy, onConnect }: { name: string; busy: boolean; onConnect: () => void }) => (
  <button type="button" className="ap-btn acira-button acira-button-secondary ap-conn__key" disabled={busy} aria-label={tr('pn.agents.AgentsSection.connect', { name })} onClick={onConnect}>{tr('vpn.control.connect')}</button>
)
