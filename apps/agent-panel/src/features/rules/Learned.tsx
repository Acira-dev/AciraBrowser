// SPDX-License-Identifier: AGPL-3.0-only
// R101 LEARN: what Acira learned from the person's own answers (packages/agent-core/src/runtime/learned-answers.ts): one row per record in the sheet's own row anatomy (a sentence and
// one link button), Forget for one, Forget all, and the switch "Learn from my answers" (the checkbox anatomy of ReviewSettings). Payments, passwords, sending, deleting and sharing
// are never learned, and the help line says so. The core re-validates every call (panel only); a synthetic click does nothing (ui/trusted.ts).
import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react'
import { Switch } from '@browser/features/agent-ui/Parts'
import { ipc } from '../../ipc/client'
import { realInput } from '../../ui/trusted'
import { useTr, type MessageId, currentLocale } from '../../ui/tr'

export interface LearnedRow {
  id: string
  site: string
  scheme: string
  actionClass: string
  shape: { kind: 'nav' | 'control' | 'field' | 'form' }
  learnedAt: number
  lastUsed?: number
}

interface LearnedList { records: LearnedRow[]; enabled: boolean; managedOff: boolean }

export async function listLearned(): Promise<LearnedList> {
  const r = await ipc().invoke<Partial<LearnedList> | undefined>('learned.list', {})
  const records = (r?.records ?? []).filter((x) => !!x && typeof x.id === 'string' && typeof x.site === 'string' && !!x.shape)
  return { records, enabled: r?.enabled !== false, managedOff: r?.managedOff === true }
}

export const forgetLearned = (id: string): Promise<unknown> => ipc().invoke('learned.forget', { id })

const WHAT: Record<LearnedRow['shape']['kind'], MessageId> = { form: 'rs.learned.what.form', control: 'rs.learned.what.control', field: 'rs.learned.what.field', nav: 'rs.learned.what.nav' }
const day = (at: number): string => new Date(at).toLocaleDateString(currentLocale())

/** `houseSwitch`: the Rules sheet's own look (24 Dec): the learning switch is the house's switch row, not the system's checkbox. */
export function LearnedRows({ houseSwitch = false }: { houseSwitch?: boolean } = {}) {
  const t = useTr()
  const [list, setList] = useState<LearnedList>({ records: [], enabled: true, managedOff: false })
  const [loaded, setLoaded] = useState(false)
  const [note, setNote] = useState<'removed' | 'failed' | undefined>()
  const alive = useRef(true)
  const load = useCallback(async () => {
    try {
      const next = await listLearned()
      if (alive.current) (setList(next), setLoaded(true))
    } catch {
      if (alive.current) setLoaded(true)
    }
  }, [])
  useEffect(() => {
    alive.current = true
    void load()
    return () => { alive.current = false }
  }, [load])

  const run = async (event: MouseEvent, f: () => Promise<unknown>) => {
    if (!realInput(event)) return
    try {
      await f()
      if (alive.current) setNote('removed')
    } catch {
      if (alive.current) setNote('failed')
    }
    await load()
  }
  const toggle = async (on: boolean) => {
    try {
      await ipc().invoke('learned.setEnabled', { enabled: on })
    } catch {
      if (alive.current) setNote('failed')
    }
    await load()
  }

  return (
    <div id={houseSwitch ? undefined : 'settings-section-rules-learn'} className="rs-block" data-testid="learned">
      <p className="rs-label">{t('rs.learned.head')}</p>
      {houseSwitch
        ? <button type="button" role="switch" className="rs-switchrow" aria-checked={list.enabled && !list.managedOff} disabled={!loaded || list.managedOff} onClick={() => void toggle(!(list.enabled && !list.managedOff))} data-testid="learned-switch"><span>{t('rs.learned.switch')}</span><Switch on={list.enabled && !list.managedOff} /></button>
        : <label className="ap-check">
          <input type="checkbox" checked={list.enabled && !list.managedOff} disabled={!loaded || list.managedOff} onChange={(e) => void toggle(e.currentTarget.checked)} data-testid="learned-switch" />
          <span>{t('rs.learned.switch')}</span>
        </label>}
      <p className="ap-muted rl-review__help">{t(list.managedOff ? 'rs.learned.managedOff' : 'rs.learned.help')}</p>
      {list.records.length > 0 ? (
        <ul className="rl-list" data-testid="learned-rows">
          {list.records.map((row) => {
            const what = t(WHAT[row.shape.kind] ?? 'rs.learned.what.control')
            return (
              <li key={row.id} className="rl-item rs-row rs-row--limit" data-testid="learned-row" data-site={row.site}>
                <span className="rs-row__name">
                  {t('rs.learned.row', { what, site: row.site })}
                  <span className="ap-muted">{row.lastUsed ? t('rs.learned.when', { learned: day(row.learnedAt), used: day(row.lastUsed) }) : t('rs.learned.whenNew', { learned: day(row.learnedAt) })}</span>
                </span>
                <button type="button" className="ap-link-btn" aria-label={t('rs.learned.forgetLabel', { what, site: row.site })} onClick={(e) => void run(e, () => forgetLearned(row.id))}>{t('rs.learned.forget')}</button>
              </li>
            )
          })}
        </ul>
      ) : (
        loaded && <p className="ap-muted rs-none" data-testid="learned-none">{t('rs.learned.none')}</p>
      )}
      {list.records.length > 1 && <button type="button" className="ap-link-btn" data-testid="learned-forget-all" onClick={(e) => void run(e, () => ipc().invoke('learned.forgetAll', {}))}>{t('rs.learned.forgetAll')}</button>}
      {note && <p className="ap-muted rs-none" role="status" data-testid="learned-note" data-tone={note}>{t(note === 'removed' ? 'rs.learned.removed' : 'rs.content.failed')}</p>}
    </div>
  )
}

/** The chat's one quiet line at the moment of learning, with Undo (a Forget of that record). */
export function LearnedNotice({ id, site, text, plain }: { id: string; site: string; text: string; /** in the receipt: the receipt's own text, not the step list's */ plain?: boolean }) {
  const t = useTr()
  const [state, setState] = useState<'shown' | 'undone' | 'failed'>('shown')
  const undo = async (event: MouseEvent) => {
    if (!realInput(event)) return
    try {
      await forgetLearned(id)
      setState('undone')
    } catch {
      setState('failed')
    }
  }
  // the same line can be shown twice (the step list and the receipt) and the record can be forgotten on the Rules page: ask the store, so no line says "will not ask" after a Forget
  useEffect(() => {
    let alive = true
    listLearned().then((l) => { if (alive && !l.records.some((x) => x.id === id)) setState((s) => (s === 'shown' ? 'undone' : s)) }).catch(() => {})
    return () => { alive = false }
  }, [id])
  const cls = plain ? undefined : 'ap-step__text'
  if (state === 'undone') return <span className={cls} data-testid="learned-undone">{t('rs.learned.undone', { site })}</span>
  return (
    <>
      <span className={cls}>{text}</span>{plain ? ' ' : null}
      <button type="button" className="ap-link-btn" data-testid="learned-undo" onClick={(e) => void undo(e)}>{t('rs.learned.undo')}</button>
      {state === 'failed' && <span className="ap-muted" role="status">{t('rs.content.failed')}</span>}
    </>
  )
}
