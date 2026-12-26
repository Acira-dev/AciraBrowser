// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Vault: "Sites where the vault may sign in for the agent" (the person's sign-in list: Ask each time / Allow / Never, an end date, one click to remove, last used) and
// "Where Acira's vault signed in for the agent" (every use: what kind, which site, which task, when, how it was approved; never the secret). Both are views over the rules and the
// activity log; changes go through the same rules.upsert / rules.delete the Rules sheet uses, so Never wins here exactly as it does there.
import { useCallback, useEffect, useState } from 'react'
import { ipc } from '../../ipc/client'
import { tr, currentLocale } from '../../ui/tr'
import { buildRows, DAYS_CHOICES, normalizeUses, originFromInput, SIGNIN_CLASSES, writesFor, type SignInChoice, type SignInRow, type VaultUse } from './signins-model'

const WHAT = { password: 'pn.vault.Uses.password', authenticator: 'pn.vault.Uses.authenticator', card: 'pn.vault.Uses.card', mailcode: 'pn.vault.Uses.mailcode', link: 'pn.vault.Uses.link' } as const
const HOW = { question: 'pn.vault.Uses.howQuestion', saved_rule: 'pn.vault.Uses.howRule', task_rule: 'pn.vault.Uses.howTask', default: 'pn.vault.Uses.howDefault' } as const
const DAYS_LABEL: Record<number, string> = { 30: 'pn.vault.SignIns.days30', 90: 'pn.vault.SignIns.days90', 365: 'pn.vault.SignIns.days365', 0: 'pn.vault.SignIns.daysNone' }
const dateText = (ms: number): string => new Date(ms).toLocaleDateString(currentLocale())
const whenText = (ms: number): string => new Date(ms).toLocaleString(currentLocale())

export function VaultSignIns() {
  const [rows, setRows] = useState<SignInRow[]>([])
  const [uses, setUses] = useState<VaultUse[]>([])
  const [days, setDays] = useState<number>(30)
  const [site, setSite] = useState('')
  const [error, setError] = useState('')
  const [loaded, setLoaded] = useState(false)

  const load = useCallback(async () => {
    try {
      const [rules, log, d] = await Promise.all([
        ipc().invoke<unknown>('rules.list', {}),
        ipc().invoke<unknown>('activity.list', { filters: { kind: [...SIGNIN_CLASSES, 'card_fill'] }, includeQuiet: true, limit: 100 }),
        ipc().invoke<unknown>('settings.get', { key: 'vaultGrantDays' }),
      ])
      const list = normalizeUses(log)
      setUses(list)
      setRows(buildRows(rules, list, Date.now()))
      if (typeof d === 'number' && (DAYS_CHOICES as readonly number[]).includes(d)) setDays(d)
    } catch {
      /* an older shell: the lists stay empty */
    }
    setLoaded(true)
  }, [])
  useEffect(() => { void load() }, [load])

  const fail = () => setError(tr('pn.vault.SignIns.failed'))
  const write = async (origin: string, existing: Record<string, string>, choice: SignInChoice, forDays: number) => {
    setError('')
    try {
      for (const w of writesFor(origin, existing, choice, forDays, Date.now())) await ipc().invoke('rules.upsert', w)
      await load()
    } catch { fail() }
  }
  const remove = async (row: SignInRow) => {
    setError('')
    try {
      for (const id of Object.values(row.rules)) await ipc().invoke('rules.delete', { id })
      await load()
    } catch { fail() }
  }
  const setDefaultDays = (next: number) => {
    setDays(next)
    setError('')
    ipc().invoke('settings.set', { key: 'vaultGrantDays', value: next }).catch(fail)
  }
  const add = async () => {
    const origin = originFromInput(site)
    if (!origin) { setError(tr('pn.vault.SignIns.badSite')); return }
    await write(origin, {}, 'ask', days)
    setSite('')
  }

  return (
    <div className="ap-field ap-vault__signins" data-testid="vault-signins">
      <strong>{tr('pn.vault.SignIns.title')}</strong>
      <p className="ap-vault__small">{tr('pn.vault.SignIns.about')}</p>
      {loaded && rows.length === 0 && <p className="ap-vault__small" data-testid="signins-empty">{tr('pn.vault.SignIns.empty')}</p>}
      <ul className="ap-vault__list" aria-label={tr('pn.vault.SignIns.title')}>
        {rows.map((row) => (
          <li key={row.origin} className="ap-vault__row" data-host={row.host}>
            <div className="ap-vault__who">
              <span className="ap-vault__host">{row.host}</span>
              <span className="ap-muted">
                {row.choice === 'allow' && row.ended ? tr('pn.vault.SignIns.ended', { date: dateText(row.expiresAt ?? 0) }) : row.choice === 'allow' && row.expiresAt ? tr('pn.vault.SignIns.until', { date: dateText(row.expiresAt) }) : row.choice === 'allow' ? tr('pn.vault.SignIns.noEnd') : ''}
                {row.lastUsed ? ` ${tr('pn.vault.SignIns.lastUsed', { when: whenText(row.lastUsed) })}` : ` ${tr('pn.vault.SignIns.notUsed')}`}
              </span>
            </div>
            <select aria-label={tr('pn.vault.SignIns.choiceFor', { site: row.host })} value={row.choice} onChange={(e) => void write(row.origin, row.rules, e.currentTarget.value as SignInChoice, days)}>
              <option value="ask">{tr('pn.vault.SignIns.ask')}</option>
              <option value="allow">{tr('pn.vault.SignIns.allow')}</option>
              <option value="never">{tr('pn.vault.SignIns.never')}</option>
            </select>
            {row.choice === 'allow' && (
              <select aria-label={tr('pn.vault.SignIns.endsFor', { site: row.host })} value="" onChange={(e) => { if (e.currentTarget.value !== '') void write(row.origin, row.rules, 'allow', Number(e.currentTarget.value)) }}>
                <option value="">{tr('pn.vault.SignIns.changeEnd')}</option>
                {DAYS_CHOICES.map((d) => <option key={d} value={d}>{tr(DAYS_LABEL[d] as never)}</option>)}
              </select>
            )}
            <button type="button" className="ap-btn" aria-label={tr('pn.vault.SignIns.removeFor', { site: row.host })} onClick={() => void remove(row)}>{tr('pn.vault.SignIns.remove')}</button>
          </li>
        ))}
      </ul>
      <div className="ap-vault__add">
        <input type="text" value={site} placeholder={tr('pn.vault.SignIns.addPlaceholder')} aria-label={tr('pn.vault.SignIns.addPlaceholder')} onChange={(e) => setSite(e.currentTarget.value)} onKeyDown={(e) => { if (e.key === 'Enter') void add() }} />
        <button type="button" className="ap-btn" onClick={() => void add()}>{tr('pn.vault.SignIns.add')}</button>
      </div>
      <label className="ap-vault__small">
        {tr('pn.vault.SignIns.defaultEnd')}{' '}
        <select aria-label={tr('pn.vault.SignIns.defaultEnd')} value={days} onChange={(e) => setDefaultDays(Number(e.currentTarget.value))}>
          {DAYS_CHOICES.map((d) => <option key={d} value={d}>{tr(DAYS_LABEL[d] as never)}</option>)}
        </select>
      </label>
      {error && <p role="alert" className="ap-vault__problem">{error}</p>}

      <strong>{tr('pn.vault.Uses.title')}</strong>
      <p className="ap-vault__small">{tr('pn.vault.Uses.about')}</p>
      {loaded && uses.length === 0 && <p className="ap-vault__small" data-testid="uses-empty">{tr('pn.vault.Uses.empty')}</p>}
      <ul className="ap-vault__list" aria-label={tr('pn.vault.Uses.title')} data-testid="vault-uses">
        {uses.slice(0, 50).map((u) => (
          <li key={u.id} className="ap-vault__row">
            <div className="ap-vault__who">
              <span className="ap-vault__host">{tr(WHAT[u.what] as never)} · {u.site}</span>
              <span className="ap-muted">{[u.detail, u.task, whenText(u.at), tr(HOW[u.how] as never)].filter(Boolean).join(' · ')}</span>
            </div>
          </li>
        ))}
      </ul>
    </div>
  )
}
