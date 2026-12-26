// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Account access (21 section 2.8): active and past grants with Revoke, plus the note about two accounts in
// one profile. Everything shown comes from main (`grants.list`); Revoke is an IPC invoke that main checks and applies at once.
import { TextButton } from '../../../../../src/features/agent-ui/Parts'
import { useCallback, useEffect, useState } from 'react'
import { ipc } from '../../ipc/client'
import './accounts.css'
import { grantRow, type GrantList, type GrantRowModel } from './model'
import { ProfileBadge } from './ProfileBadge'

import { tr, trRich } from '../../ui/tr'
const TICK_MS = 30_000

export function GrantRow({ row, onRevoke, busy }: { row: GrantRowModel; onRevoke?: (id: string) => void; busy?: boolean }) {
  return (
    <li className="ap-grants__row" data-state={row.state} data-grant={row.id}>
      <div className="ap-grants__head">
        <ProfileBadge profile={row.target} size="md" />
        {row.canRevoke && onRevoke ? (
          <TextButton disabled={busy} onClick={() => onRevoke(row.id)} aria-label={tr("pn.accounts.GrantsList.revokeAccessTo", { name: row.target.name })}>
            {tr("pn.accounts.GrantsList.revoke")}
          </TextButton>
        ) : (
          <span className="ap-pill" data-decision={row.state === 'revoked' ? 'block' : undefined}>
            {row.state === 'revoked' ? tr("pn.accounts.GrantsList.turnedOff") : row.state === 'expired' ? tr("insider.invites.expired") : tr("pn.accounts.GrantsList.active")}
          </span>
        )}
      </div>
      <div className="ap-grants__meta ap-grants__who">{row.who} on {row.sites}.</div>
      <div className="ap-grants__meta">{row.scopeText}</div>
      <div className="ap-grants__meta">{row.ops}</div>
      {row.flows.map(f => (
        <div key={f} className="ap-grants__meta">
          {f}
        </div>
      ))}
      <div className="ap-grants__meta">{row.expires}</div>
    </li>
  )
}

/**
 * `list` + `onChanged`: the Settings container owns loading (profiles, rules and forms share the listing). Without them the
 * component loads and refreshes `grants.list` itself.
 */
export function GrantsList({ list: given, onChanged }: { list?: GrantList; onChanged?: () => void } = {}) {
  const [own, setList] = useState<GrantList | undefined>()
  const list = given ?? own
  const [error, setError] = useState<string | undefined>()
  const [busy, setBusy] = useState<string | undefined>()
  const [now, setNow] = useState(() => Date.now())

  const load = useCallback(async () => {
    try {
      const res = await ipc().invoke<GrantList | undefined>('grants.list')
      setList(res ?? { pending: [], grants: [] })
      setError(undefined)
    } catch {
      setError(tr("pn.accounts.AccountsSettings.accountAccessCouldNotBe"))
    }
  }, [])

  useEffect(() => {
    if (given) return
    void load()
    const off = ipc().onEvent(e => {
      if (e.type === 'grant.changed' || e.type === 'grant.requested') void load()
    })
    const tick = setInterval(() => setNow(Date.now()), TICK_MS)
    return () => {
      off()
      clearInterval(tick)
    }
  }, [load, given])

  // XP-10: the screenshots Acira recorded of that account stay in the chat history unless the person says they should go with the access
  const [deleteRecordings, setDeleteRecordings] = useState(false)
  const revoke = async (grantId: string) => {
    setBusy(grantId)
    try {
      await ipc().invoke('grants.revoke', { grantId, ...(deleteRecordings ? { deleteRecordings: true } : {}) })
      if (given) onChanged?.()
      else await load()
    } catch {
      setError(tr("pn.accounts.GrantsList.thatAccessCouldNotBe"))
    } finally {
      setBusy(undefined)
    }
  }

  const rows = (list?.grants ?? []).map(g => grantRow(g, now))
  const active = rows.filter(r => r.state === 'active')
  const past = rows.filter(r => r.state !== 'active')
  const waiting = list?.pending?.length ?? 0

  return (
    <div className="ap-grants" data-testid="grants-list">
      {given ? null : (
        <p className="ap-muted">
          {tr("pn.accounts.GrantsList.aciraCanUseAnotherProfile")}
        </p>
      )}
      {error ? (
        <p className="ap-consent__error" role="alert">
          {error}
        </p>
      ) : null}
      {waiting > 0 ? (
        <p className="ap-muted" data-testid="grants-waiting">
          {waiting === 1 ? tr("pn.accounts.GrantsList.1RequestIsWaitingFor") : tr('pn.n.waiting', { count: waiting })}
        </p>
      ) : null}
      <label className="ap-check" data-testid="revoke-delete-recordings">
        <input type="checkbox" checked={deleteRecordings} onChange={e => setDeleteRecordings(e.target.checked)} />
        <span>{tr("pn.accounts.GrantsList.whenIRevokeAlsoDelete")}</span>
      </label>
      <div className="ap-grants__group">
        <h4>{tr("pn.accounts.GrantsList.active")}</h4>
        {active.length === 0 ? (
          <p className="ap-muted">{tr("pn.accounts.GrantsList.noOtherAccountIsIn")}</p>
        ) : (
          <ul>
            {active.map(r => (
              <GrantRow key={r.id} row={r} onRevoke={revoke} busy={busy === r.id} />
            ))}
          </ul>
        )}
      </div>
      {past.length > 0 ? (
        <details className="ap-grants__group">
          <summary>{trRich("pn.accounts.GrantsList.pastAccess", { count: past.length })}</summary>
          <ul>
            {past.map(r => (
              <GrantRow key={r.id} row={r} />
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  )
}
