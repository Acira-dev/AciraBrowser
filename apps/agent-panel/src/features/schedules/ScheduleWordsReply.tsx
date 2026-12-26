// SPDX-License-Identifier: AGPL-3.0-only
// 14.11 Insider 2 (founder, 20 Dec 2026: "stop the hourly thing qasap" got a plan card). The core answers the person's words about a schedule at once (notice.schedule_words, no model): this is that
// answer in the chat. One schedule switched: the line and an Undo. Several, or vague words: the schedules with their switches, as in Settings, and nothing changed until the person picks. Deleting
// asks once, here. None: said, with the way to Settings › Your AI › Schedules. The rows and switches are Settings' own (schedules.css), read live (schedules.list), so an old answer shows today's state.
import { Key, TextButton } from '../../../../../src/features/agent-ui/Parts'
import { useEffect, useRef, useState } from 'react'
import { call } from '../agents/model'
import { openSettings } from '../../state/app'
import { tr } from '../../ui/tr'
import { planLimitFailure } from '../../run/planNotice'
import { normalizeSchedules, overWord, twelveHour, type ScheduleItem } from './model'
import { ScheduleProblem } from './ScheduleProblem'
import './schedules.css'

type Values = Record<string, string | number | boolean> | undefined

const str = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '')

/** The line of the answer, in the person's language (also the work log's and the announcer's words for the notice). */
export function scheduleWordsLine(v: Values): string {
  const title = str(v?.title)
  const when = twelveHour(str(v?.when)) // 14.12 clarity: one clock everywhere ("8:00 AM", as the chat's schedule line and Settings say it)
  switch (str(v?.act)) {
    case 'off': return Number(v?.stopped ?? 0) > 0 ? tr('rn.schedOffStopped', { title, when }) : tr('rn.schedOff', { title, when })
    case 'already_off': return tr('rn.schedAlreadyOff', { title, when })
    case 'on': return tr('rn.schedOn', { title, when })
    case 'already_on': return tr('rn.schedAlreadyOn', { title, when })
    case 'on_failed': return tr('rn.schedOnFailed', { title, reason: str(v?.reason) })
    case 'off_failed': return tr('rn.schedOffFailed', { title })
    case 'pick': return str(v?.want) === 'on' ? tr('rn.schedPickOn') : str(v?.want) === 'delete' ? tr('rn.schedPickDelete') : tr('rn.schedPickOff')
    case 'delete_ask': return tr('rn.schedDeleteAsk', { title, when })
    case 'stopped_running': return Number(v?.count ?? 1) > 1 ? tr('rn.schedStoppedRunningMany', { count: Number(v?.count) }) : tr('rn.schedStoppedRunning', { title })
    case 'nothing_running': return tr('rn.schedNothingRunning')
    default: return tr('rn.schedNone')
  }
}

export function ScheduleWordsReply({ values }: { values: Values }) {
  const act = str(values?.act)
  const ids = str(values?.ids).split(',').filter(Boolean)
  const [rows, setRows] = useState<ScheduleItem[] | undefined>()
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState<string | undefined>()
  // RULED 25 Dec 2026 (F3): a switch that was refused says why under its row (the plan's limit, or one sentence)
  const [refused, setRefused] = useState<{ id: string; limit?: ReturnType<typeof planLimitFailure>; message?: string } | undefined>()
  const [asking, setAsking] = useState<string | undefined>(act === 'delete_ask' ? ids[0] : undefined)
  const live = useRef(true)
  const refresh = async (): Promise<void> => {
    const out = await call('schedules.list', {})
    if (live.current && out.ok) setRows(normalizeSchedules(out).schedules)
  }
  useEffect(() => {
    live.current = true
    void refresh()
    return () => { live.current = false }
  }, [])
  const mine = (rows ?? []).filter((s) => ids.includes(s.id))
  const switchTo = async (id: string, enabled: boolean): Promise<boolean> => {
    setBusy(true)
    try {
      const out = await call('schedules.upsert', { enable: { id, enabled } })
      const limit = out.ok ? undefined : planLimitFailure(out)
      if (live.current) setRefused(out.ok ? undefined : { id, ...(limit ? { limit } : { message: out.message }) })
      await refresh()
      return out.ok
    } finally {
      if (live.current) setBusy(false)
    }
  }
  const remove = async (s: ScheduleItem): Promise<void> => {
    setBusy(true)
    try {
      const out = await call('schedules.delete', { id: s.id })
      if (out.ok && live.current) setSaid(tr('rn.schedDeleted', { title: s.title }))
      await refresh()
    } finally {
      if (live.current) { setBusy(false); setAsking(undefined) }
    }
  }
  // Undo: only while the schedule is still as this answer left it (an old answer opened later offers nothing that would undo a later change)
  const one = ids.length === 1 ? mine[0] : undefined
  const undo = one && !said && ((act === 'off' && !one.enabled) || (act === 'on' && one.enabled)) ? one : undefined
  const showRows = act === 'pick' || act === 'already_off' || act === 'already_on' || act === 'stopped_running' || act === 'off_failed' || act === 'on_failed'
  return (
    <div className="ap-schedwords" data-testid="schedule-words" data-act={act}>
      <p className="ap-acira-line ap-endline" data-testid="schedule-words-line">
        <span>{said ?? scheduleWordsLine(values)}</span>
        {undo && (
          <TextButton data-testid="schedule-words-undo" disabled={busy}
            onClick={() => void switchTo(undo.id, act !== 'on').then((ok) => { if (ok && live.current) setSaid(act === 'on' ? tr('rn.schedUndoneOff', { title: undo.title }) : tr('rn.schedUndoneOn', { title: undo.title })) })}>
            {tr('rn.schedUndo')}
          </TextButton>
        )}
        {act === 'none' && <TextButton data-testid="schedule-words-settings" onClick={() => openSettings('schedules')}>{tr('rn.schedOpenSettings')}</TextButton>}
      </p>
      {(showRows || (act === 'delete_ask' && !said)) && mine.length > 0 && (
        <ul className="ap-sched__list ap-schedwords__list" aria-label={tr('pn.chats.ScheduledList.scheduledTasks')}>
          {mine.map((s) => (
            <li key={s.id} className="ap-sched__item" data-row={s.id} data-enabled={s.enabled ? '' : undefined}>
              <div className="ap-sched__head">
                <div className="ap-sched__who">
                  <strong>{s.title}</strong>
                  <span className="ap-muted">{s.description}</span>
                </div>
                {asking === s.id
                  ? (
                    <div className="ap-sched__confirm" data-testid="schedule-words-confirm">
                      {act !== 'delete_ask' && <span className="ap-muted ap-sched__small">{tr('rn.schedDeleteAsk', { title: s.title, when: s.description })}</span>}
                      <TextButton disabled={busy} onClick={() => { setAsking(undefined); setSaid(tr('rn.schedKept', { title: s.title })) }}>{tr('rn.schedKeep')}</TextButton>
                      <Key data-testid="schedule-words-delete" disabled={busy} onClick={() => void remove(s)} kind="main">{tr('workspaces.deleteShort')}</Key>
                    </div>
                  )
                  : str(values?.want) === 'delete'
                    ? <TextButton disabled={busy} onClick={() => setAsking(s.id)}>{tr('workspaces.deleteShort')}</TextButton>
                    : s.over ? <span className="ap-muted">{overWord(s)}</span> /* RULED 25 Dec 2026 (F5): nothing to switch on a one-time task whose time has passed */ : (
                      <label className="ap-check">
                        <input type="checkbox" aria-label={tr('rn.schedSwitch', { title: s.title })} checked={s.enabled} disabled={busy} onChange={(e) => void switchTo(s.id, e.target.checked)} />
                        <span className="ap-sr-only">{tr('usage.on')}</span>
                      </label>
                    )}
              </div>
              {refused?.id === s.id && <ScheduleProblem problem={refused.message} limit={refused.limit} className="ap-sched__problem" />}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
