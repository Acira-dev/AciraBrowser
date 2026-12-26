// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Privacy > "Limits and sensitive data" (ENTERPRISE controls 2, 3, 4): the kill switch (pause everything / resume), the circuit-breaker limits, which sensitive values are masked before a cloud model sees them, and
// what the organisation set (shown locked, with one plain line). The words come from the catalog; the numbers and switches use the panel's own rows. Channels: enterprise.status / enterprise.set / enterprise.pause / enterprise.resume.
import { useCallback, useEffect, useState } from 'react'
import { ipc } from '../../ipc/client'
import { useTr } from '../../ui/tr'
import { ENT_CHANGED } from './PausedBar'
import { ManagedRows } from './ManagedRows'
import './enterprise.css'

export const LIMIT_IDS = ['actionsPerMinute', 'actionsPerTask', 'sitesPerTask', 'allowsInARow', 'spendApprovalsPerDay', 'runMinutes'] as const
export const MASK_IDS = ['cards', 'ibans', 'national', 'keys', 'emails', 'phones'] as const
export type LimitId = (typeof LIMIT_IDS)[number]
export type MaskId = (typeof MASK_IDS)[number]

export interface EnterpriseStatusView {
  managed: { state: 'none' | 'ok' | 'invalid' | 'untrusted'; failClosed: boolean; message: string | null; weakLocation: boolean; signed: boolean; locked: { limits: Partial<Record<LimitId, number>>; masking: Partial<Record<MaskId, boolean>>; recording: string | null; mode: string | null } }
  kill: { paused: boolean; at?: number; source?: string }
  limits: Array<{ name: LimitId; limit: number; source: 'managed' | 'user'; user: number | null; managed: number | null }>
  masking: { categories: Array<{ id: MaskId; on: boolean; locked: boolean }>; custom: number; masked: Record<string, number> }
  audit: { folder: string | null; writing: boolean }
}

export const loadEnterprise = (): Promise<EnterpriseStatusView> => ipc().invoke<EnterpriseStatusView>('enterprise.status', {})

export function EnterpriseSettings() {
  const tr = useTr()
  const [s, setS] = useState<EnterpriseStatusView | null>(null)
  const [error, setError] = useState('')
  const act = useCallback(async (channel: 'enterprise.set' | 'enterprise.pause' | 'enterprise.resume', payload: unknown = {}) => {
    setError('')
    try { setS(await ipc().invoke<EnterpriseStatusView>(channel, payload)); window.dispatchEvent(new Event(ENT_CHANGED)) } catch { setError(tr('ent.error')) }
  }, [tr])
  useEffect(() => { let alive = true; loadEnterprise().then((v) => alive && setS(v), () => alive && setError(tr('ent.error'))); return () => { alive = false } }, [tr])
  if (!s) return <p className="ap-muted ent-note" role="status">{error || tr('ent.loading')}</p>
  const m = s.managed
  return (
    <div className="ent" data-testid="enterprise-settings">
      {m.state !== 'none' && (
        <p className={m.failClosed ? "ap-muted ent-note ent-note--warn" : "ap-muted ent-note"} data-testid="ent-managed" role={m.failClosed ? 'alert' : 'status'}>
          {m.state === 'ok' ? tr('ent.managed.some') : (m.message ?? tr('ent.managed.some'))}
          {m.weakLocation ? ` ${tr('ent.managed.weak')}` : ''}
        </p>
      )}

      <ManagedRows />
      <h4 className="ap-sub">{tr('ent.kill.title')}</h4>
      <p className="ap-muted ent-note" data-testid="ent-kill-state">{s.kill.paused ? tr('ent.kill.paused') : tr('ent.kill.running')}</p>
      <div className="ap-row">
        {s.kill.paused
          ? <button type="button" className="ap-btn acira-button acira-button-secondary" data-testid="ent-resume" onClick={() => void act('enterprise.resume', { source: 'settings' })}>{tr('ent.kill.resume')}</button>
          : <button type="button" className="ap-btn acira-button acira-button-danger ap-btn--danger" data-testid="ent-pause" onClick={() => void act('enterprise.pause', { source: 'settings' })}>{tr('ent.kill.pause')}</button>}
      </div>

      <h4 className="ap-sub">{tr('ent.limits.title')}</h4>
      <p className="ap-muted ent-note">{tr('ent.limits.lede')}</p>
      {s.limits.map((l) => {
        const locked = l.managed !== null
        return (
          <label key={l.name} className="ap-field ent-limit" data-locked={locked || undefined}>
            <span>{tr(`ent.limit.${l.name}`)}</span>
            <input
              className="ent-limit__input" type="number" min={1} max={100000} inputMode="numeric" data-testid={`ent-limit-${l.name}`}
              value={l.user ?? ''} placeholder={String(l.limit)}
              onChange={(e) => { const v = e.currentTarget.value === '' ? null : Math.max(1, Math.round(Number(e.currentTarget.value))); if (v === null || Number.isFinite(v)) void act('enterprise.set', { limits: { [l.name]: v } }) }}
            />
            {locked && <small className="ent-locked" data-testid={`ent-locked-${l.name}`}>{tr('ent.setByOrg')} ({l.managed})</small>}
          </label>
        )
      })}

      <h4 className="ap-sub">{tr('ent.mask.title')}</h4>
      <p className="ap-muted ent-note">{tr('ent.mask.lede')}</p>
      {s.masking.categories.map((c) => (
        <label key={c.id} className="ap-check" data-locked={c.locked || undefined}>
          <input type="checkbox" checked={c.on} disabled={c.locked} data-testid={`ent-mask-${c.id}`} onChange={(e) => void act('enterprise.set', { masking: { [c.id]: e.currentTarget.checked } })} />
          <span>{tr(`ent.mask.${c.id}`)}</span>
          {c.locked && <small className="ent-locked">{tr('ent.setByOrg')}</small>}
        </label>
      ))}
      {s.masking.custom > 0 && <p className="ap-muted ent-note">{tr('ent.mask.custom', { n: s.masking.custom })}</p>}
      {(m.locked.recording || m.locked.mode) && <p className="ap-muted ent-note" data-testid="ent-locked-misc">{tr('ent.managed.other')}</p>}
      {error && <p role="alert" className="ap-muted ent-note ent-note--warn">{error}</p>}
    </div>
  )
}
