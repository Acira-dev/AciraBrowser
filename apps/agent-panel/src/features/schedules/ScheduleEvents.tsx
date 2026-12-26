// SPDX-License-Identifier: AGPL-3.0-only
// Registry renderers for `schedule.proposed` (the Save / Cancel card: nothing is scheduled until you press Save),
// `schedule.fired` and `schedule.missed` (one line each; a missed run offers Run now).
import { AskCard } from '../../approvals/AskCard'
import { Key, TextButton } from '../../../../../src/features/agent-ui/Parts'
import { useEffect, useState } from 'react'
import type { EventRendererProps } from '../../app/registry'
import { PlanLimitNotice, planLimitFailure } from '../../run/planNotice'
import { useUnread } from '../../ui/DateTimeField'
import { call } from '../agents/model'
import './schedules.css'
import { MissedSentence } from './MissedSentence'
import { WhenFields } from './ScheduleForm'
import { emptyForm, formFromRrule, normalizeSchedules, specFromForm, type ScheduleForm } from './model'
import { cadenceOfForm, dayTimeWords, refreshSchedules, whenWords } from './chatSchedules'
import { goToChat } from '../../state/goToChat'


import { tr } from '../../ui/tr'
type Phase = 'open' | 'saved' | 'cancelled' | 'closed'

export function ScheduleProposalEvent({ event, pinned }: EventRendererProps<'schedule.proposed'>) {
  const s = event.schedule
  const initial = formFromRrule(s.rrule, { title: s.title, prompt: s.prompt, skillId: s.skillId ?? '' }) ?? { ...emptyForm(), title: s.title, prompt: s.prompt }
  const [form, setForm] = useState<ScheduleForm>(initial)
  const [changing, setChanging] = useState(false)
  const [unread, onBad] = useUnread() // RULED 25 Dec 2026 (F6)
  const [phase, setPhase] = useState<Phase>('open')
  const [error, setError] = useState<string | undefined>()
  const [planLimit, setPlanLimit] = useState<ReturnType<typeof planLimitFailure>>()
  const [busy, setBusy] = useState(false)
  // S3 / SC-12: a task the AGENT wrote is run later as the person's own words. They confirm the exact text; one proposed after the agent read
  // web pages needs an explicit tick, because the text may have come from a page.
  const fromWeb = s.provenance === 'untrusted'
  const [read, setRead] = useState(false)

  // A card from an earlier session may no longer be open: ask main once.
  useEffect(() => {
    let alive = true
    void call('schedules.list', {}).then((out) => {
      if (!alive || !out.ok) return
      const open = normalizeSchedules(out).proposals.some((p) => p.id === s.id)
      if (!open) setPhase((p) => (p === 'open' ? 'closed' : p))
    })
    return () => {
      alive = false
    }
  }, [s.id])

  const answer = async (save: boolean) => {
    setBusy(true)
    setError(undefined)
    setPlanLimit(undefined)
    let edits: Record<string, unknown> | undefined
    if (save && changing) {
      const spec = specFromForm(form)
      if (typeof spec === 'string') {
        setBusy(false)
        return setError(spec)
      }
      edits = { spec }
    }
    const out = await call('schedules.answer', { kind: 'proposal', proposalId: s.id, save, ...(save ? { confirmPrompt: s.prompt } : {}), ...(edits ? { edits } : {}) })
    setBusy(false)
    if (!out.ok) {
      const pl = planLimitFailure(out)
      if (pl) return setPlanLimit(pl)
      // RULED 25 Dec 2026 (review round, N6): there is nothing left to cancel: the card closes, it is never stuck
      if (!save && out.code === 'not_found') return setPhase('closed')
      return setError(out.code === 'not_found' ? tr("pn.memory.MemoryCards.thisSuggestionIsNoLonger") : out.message)
    }
    setPhase(save ? 'saved' : 'cancelled')
    void refreshSchedules()
  }

  if (phase !== 'open') {
    return (
      <div className="ap-sched__record" data-status={phase} data-testid="schedule-record">
        {phase === 'saved' ? tr("pn.schedules.ScheduleEvents.savedTheSchedule", { title: s.title }) : phase === 'cancelled' ? tr("pn.schedules.ScheduleEvents.youDidNotSaveThe", { title: s.title }) : tr("pn.schedules.ScheduleEvents.theScheduleSuggestionIsClosed", { title: s.title })}
      </div>
    )
  }

  return (
    <AskCard role="alertdialog" aria-label={tr("pn.schedules.ScheduleEvents.saveThisScheduledTask")} data-testid="schedule-card" title={tr("pn.schedules.ScheduleEvents.saveThisScheduledTask")} line={tr("pn.schedules.ScheduleEvents.aciraSuggestedThisItIs")}
      keys={<>
        <Key disabled={busy} onClick={() => void answer(false)}>{tr("dialog.cancel")}</Key>
        <Key kind="main" disabled={busy || unread || (fromWeb && !read)} busy={busy} autoFocus={!!pinned} onClick={() => void answer(true)}>{tr("acirasidebar.save")}</Key>
      </>}
      foot={fromWeb ? (
        <label className="ap-check">
          <input type="checkbox" checked={read} onChange={(e) => setRead(e.target.checked)} />
          <span>{tr("pn.schedules.ScheduleEvents.iReadTheTaskAnd")}</span>
        </label>
      ) : undefined}>
      {fromWeb && <p className="ac-warn" role="note" data-testid="schedule-from-web">{tr("pn.schedules.ScheduleEvents.thisTaskWasSuggestedAfter")}</p>}
      <dl className="ap-sched__grid">
        <dt>{tr("acirasidebar.name")}</dt>
        <dd>{s.title}</dd>
        <dt>{tr("pn.activity.ActivityFilters.task")}</dt>
        <dd className="ap-sched__quote">{s.prompt}</dd>
        <dt>{tr("pn.schedules.ScheduleEvents.when")}</dt>
        <dd>
          {changing ? (
            <WhenFields value={form} onBad={onBad} onChange={(patch) => { setError(undefined) /* RULED 25 Dec 2026 (review round, small e) */; setForm((f) => ({ ...f, ...patch })) }} />
          ) : (
            <>
              {cadenceOfForm(form)}{' '}
              <TextButton onClick={() => setChanging(true)}>{tr("downloads.change")}</TextButton>
              {/* its own line under it, so it starts like one: "Next: tomorrow at 8:00 AM" */}
              <span className="ap-muted">{tr("pn.schedules.clarity.next", { when: whenWords(s.nextRunAt) })}</span>
            </>
          )}
        </dd>
        <dt>{tr("pn.schedules.ScheduleEvents.asks")}</dt>
        <dd>{tr("pn.schedules.ScheduleEvents.itAsksYouFirstLike")}</dd>
      </dl>
      {error && <p className="ac-error" role="alert">{error}</p>}
      {planLimit && <PlanLimitNotice limit={planLimit.limit} max={planLimit.max} message={planLimit.message} />}
    </AskCard>
  )
}


// The contract declares fired|missed as ONE event variant, so its props are typed with the union.
type FiredOrMissed = EventRendererProps<'schedule.fired' | 'schedule.missed'>

/** RULED 25 Dec 2026 (F11): when this run was, above the run itself (run/RunBlock.tsx): a daily task writes all its answers into one chat. `attended` (R1): the person started it. */
export function ScheduleFiredLine({ event }: Pick<FiredOrMissed, 'event'> & Partial<FiredOrMissed>) {
  return (
    <div className="ap-sched__record" data-testid="schedule-fired">
      {tr(event.attended ? 'pn.schedules.fired.now' : 'pn.schedules.fired.at', { when: dayTimeWords(event.at) })}
    </div>
  )
}

export function ScheduleMissedLine({ event }: FiredOrMissed) {
  const [missedId, setMissedId] = useState<string | undefined>()
  const [title, setTitle] = useState<string | undefined>()
  const [chatOf, setChatOf] = useState<string | undefined>()
  const [done, setDone] = useState<'run' | 'dismissed' | undefined>()
  const [error, setError] = useState<string | undefined>()
  // the reason the core stored with the missed run (closed when it says nothing): the line names it instead of saying "while Acira was closed" for every kind
  const why = event.type === 'schedule.missed' && (event.reason === 'busy' || event.reason === 'asleep' || event.reason === 'no_window') ? (event.reason as 'busy' | 'asleep' | 'no_window') : 'closed'

  useEffect(() => {
    let alive = true
    void call('schedules.list', {}).then((out) => {
      if (!alive || !out.ok) return
      const a = normalizeSchedules(out)
      setTitle(a.schedules.find((x) => x.id === event.scheduleId)?.title)
      setChatOf(a.schedules.find((x) => x.id === event.scheduleId)?.chatId)
      setMissedId(a.missed.find((m) => m.scheduleId === event.scheduleId)?.id)
    })
    return () => {
      alive = false
    }
  }, [event.scheduleId])

  const act = async (action: 'run_now' | 'dismiss') => {
    if (!missedId) return
    const out = await call('schedules.answer', { kind: 'missed', scheduleRunId: missedId, action })
    if (!out.ok) return setError(out.message)
    setDone(action === 'run_now' ? 'run' : 'dismissed')
  }

  return (
    <div className="ap-sched__record" data-testid="schedule-missed">
      <span>{why !== 'closed' && (event.title ?? title) ? MissedSentence({ why, title: event.title ?? title }) : title ? tr("pn.schedules.ScheduleEvents.wasMissedWhileAciraWas", { title: title }) : tr("pn.schedules.ScheduleEvents.aScheduledTaskWasMissed")}</span>
      {done === 'run' && <span> {tr("pn.schedules.ScheduleEvents.itIsRunningNow")}</span>}
      {done === 'dismissed' && <span> {tr("pn.schedules.ScheduleEvents.dismissed")}</span>}
      {!done && missedId && (
        <span className="ap-row">
          <TextButton onClick={() => void act('run_now')}>{tr("pn.chats.ScheduledList.runNow")}</TextButton>
          <TextButton onClick={() => void act('dismiss')}>{tr("toast.dismiss")}</TextButton>
          {chatOf && <TextButton onClick={() => goToChat(chatOf)}>{tr("al.openChat")}</TextButton>}
        </span>
      )}
      {error && <span className="ap-sched__problem" role="alert">{error}</span>}
    </div>
  )
}
