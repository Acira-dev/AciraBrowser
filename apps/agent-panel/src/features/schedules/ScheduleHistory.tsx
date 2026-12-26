// SPDX-License-Identifier: AGPL-3.0-only
// The last runs of one schedule: when, how it ended, a receipt line (steps, approvals, blocked), and the way back into that run
// (its chat, or the replay). A missed run can be run now or dismissed here too. The lines are made in main from numbers and
// states; nothing here shows page text.
import { Key, TextButton } from '../../../../../src/features/agent-ui/Parts'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { RunEnding } from '@contracts'
import { openReplay } from '../../state/app'
import { goToChat } from '../../state/goToChat'
import { call } from '../agents/model'
import './schedules.css'
import { runScheduleNow, whenWords } from './chatSchedules'
import { RUN_TEXT, needsLine, ranAt, type RunNeeds, type ScheduleRunItem } from './model'
import { limitTitle } from '../../run/endState'
import { ScheduleProblem } from './ScheduleProblem'

import { capital, tr } from '../../ui/tr'
export interface RunHistoryItem {
  id: string
  runId?: string
  chatId?: string
  dueAt: number
  startedAt?: number
  status: ScheduleRunItem['status']
  /** RULED 25 Dec 2026 (R3): the step a 'needs_you' run stopped at, the limit a 'limit' run reached, and a run cut off by closing Acira: said here in the person's language. */
  needs?: RunNeeds
  limit?: RunEnding['limit']
  /** 'away' (review round, finding 11): it stopped before a step the safety server could not check; 'overlap_waiting' (small a): skipped, the run before it was waiting for the person */
  note?: 'closed' | 'away' | 'overlap_waiting'
  line: string
}
const LIMIT_LINE = { plan: () => tr('pn.run.end.pausedCredits'), cost: () => limitTitle('max_cost'), long: () => limitTitle('max_steps'), stuck: () => tr('pn.schedules.limit.stuck') }
const lineOf = (r: RunHistoryItem): string => r.status === 'needs_you' ? needsLine(r.needs) : r.status === 'limit' ? LIMIT_LINE[r.limit ?? 'long']() : r.note === 'closed' ? tr('pn.schedules.run.closedLine') : r.note === 'away' ? tr('pn.schedules.run.awayLine') : r.note === 'overlap_waiting' ? tr('pn.schedules.run.waitedLine') : r.line
/** RULED 25 Dec 2026 (review round, small f): the one entry with "Run with me": the task's newest run that started, when that is the one that needs the person (a run that never started settles nothing). Later runs settle the older ones. */
const stillNeeds = (rows: RunHistoryItem[]): string | undefined => { const last = rows.find((r) => r.status !== 'missed' && r.status !== 'pending'); return last?.status === 'needs_you' ? last.id : undefined }

export function normalizeHistory(raw: unknown): RunHistoryItem[] {
  const h = raw && typeof raw === 'object' ? (raw as { history?: unknown }).history : undefined
  return Array.isArray(h) ? (h as RunHistoryItem[]).filter((r) => r && typeof r.id === 'string' && typeof r.line === 'string') : []
}

export function ScheduleHistory({ scheduleId, unconfirmed = false, now, limit = 8, version, onChanged }: { scheduleId: string; /** The task's text was written by the agent and never confirmed: its missed runs cannot be run now. */ unconfirmed?: boolean; now: number; limit?: number; /** Bumps when the list should reload (a Run now just happened). */ version?: number; onChanged?: () => void }) {
  const [rows, setRows] = useState<RunHistoryItem[] | undefined>()
  const [problem, setProblem] = useState<string | undefined>()
  const [at, setAt] = useState<string | undefined>() // RULED 25 Dec 2026 (review round, finding 5): the run whose key was pressed: a refusal is said in its row
  const [busy, setBusy] = useState(false)
  const mounted = useRef(true)

  const load = useCallback(async () => {
    const out = await call('schedules.list', { history: { scheduleId, limit } })
    if (!mounted.current) return
    if (out.ok) setRows(normalizeHistory(out))
    else setProblem(out.message)
  }, [scheduleId, limit])

  useEffect(() => {
    mounted.current = true
    void load()
    return () => {
      mounted.current = false
    }
  }, [load, version])

  const missed = async (id: string, action: 'run_now' | 'dismiss') => {
    setBusy(true)
    setAt(id)
    setProblem(undefined)
    const out = await call('schedules.answer', { kind: 'missed', scheduleRunId: id, action })
    if (mounted.current) setBusy(false)
    if (!out.ok) setProblem(out.message)
    await load()
    onChanged?.()
  }

  // RULED 25 Dec 2026 (R1, R3): the one key of a run that needs the person: the same task again, with them there to answer
  const withMe = async (id: string) => {
    setBusy(true)
    setAt(id)
    setProblem(undefined)
    const out = await runScheduleNow(scheduleId, true)
    if (mounted.current) setBusy(false)
    if (!out.ok) setProblem(out.message)
    else if (out.chatId) goToChat(out.chatId)
    onChanged?.()
  }

  if (!rows) return <p className="ap-sched__small ap-muted">{problem ?? 'Loading...'}</p>
  if (rows.length === 0) return <p className="ap-sched__small ap-muted" data-testid="history-empty">{tr("pn.schedules.ScheduleHistory.itHasNotRunYet")}</p>
  const needs = stillNeeds(rows)
  return (
    <div className="ap-sched__history" data-testid="schedule-history">
      {problem && !rows.some((r) => r.id === at) && <p className="ap-sched__problem" role="alert">{problem}</p>}
      <ul aria-label={tr("pn.schedules.ScheduleHistory.recentRuns")} className="ap-sched__runs">
        {rows.map((r) => (
          <li key={r.id} className="ap-sched__run" data-status={r.status}>
            <span className="ap-sched__runwhen">
              <strong>{capital(RUN_TEXT[r.status] ?? r.status)}</strong> {/* RULED 25 Dec 2026 (review round, small g): an entry starts with a capital letter */}{whenWords(ranAt(r), now)}
            </span>
            <span className="ap-sched__small ap-muted">{lineOf(r)}</span>
            <span className="ap-row">
              {r.id === needs && !unconfirmed && <Key disabled={busy} onClick={() => void withMe(r.id)} kind="main">{tr('pn.schedules.run.withMe')}</Key>}
              {r.chatId && <TextButton onClick={() => goToChat(r.chatId!)}>{tr("al.openChat")}</TextButton>}
              {r.runId && r.status !== 'running' && <TextButton onClick={() => openReplay(r.runId!)}>{tr("pn.app.replay")}</TextButton>}
              {r.status === 'missed' && !r.runId && (
                <>
                  {!unconfirmed && <Key disabled={busy} onClick={() => void missed(r.id, 'run_now')} kind="main">{tr("pn.chats.ScheduledList.runNow")}</Key>}
                  <TextButton disabled={busy} onClick={() => void missed(r.id, 'dismiss')}>{tr("toast.dismiss")}</TextButton>
                </>
              )}
            </span>
            {at === r.id && <ScheduleProblem problem={problem} className="ap-sched__problem" />}
          </li>
        ))}
      </ul>
    </div>
  )
}
