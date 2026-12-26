// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Schedules (F25): recurring tasks that run while Acira is open. Saved rules apply, posture is capped at
// Ask first, Asks wait for you (desktop and phone). Missed runs are flagged with Run now. Optional start at login.
import { Ellipsis } from '@/ui/icons'
import { HowItWorks } from '../../settings/HowItWorks'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ipc } from '../../ipc/client'
import { planLimitFailure } from '../../run/planNotice'
import { useUnread } from '../../ui/DateTimeField'
import { call } from '../agents/model'
import { runsStore } from '../../state/runs'
import { useStore } from '../../state/store'
import './schedules.css'
import { MissedSentence } from './MissedSentence'
import { ScheduleProblem } from './ScheduleProblem'
import { ScheduleHistory } from './ScheduleHistory'
import { WhenFields } from './ScheduleForm'
import { BackgroundNote } from './BackgroundNote'
import { goToChat } from '../../state/goToChat'
import { cadenceOf, refreshSchedules as refreshShared, whenWords } from './chatSchedules'
import { emptyForm, formFromRrule, groupMissed, isUnconfirmed, needsLine, normalizeSchedules, overWord, ranAt, RUN_TEXT, specFromForm, tooLong, type MissedGroup, type ScheduleForm, type ScheduleItem, type SchedulesAnswer } from './model'

import { tr, trRich } from '../../ui/tr'
import { EmptyNote } from '../../ui/EmptyNote'
import { PageGlyph } from '../audit/glyphs'
import { ListLoading, useListMotion, useSkeletonGate } from '../../ui/motion/a-list'
interface SkillOption { id: string; name: string }

const sayProblem = (problem: string | undefined, limit: ReturnType<typeof planLimitFailure>) => <ScheduleProblem problem={problem} limit={limit} className="ap-sched__problem" />

/** How long the "Delete this schedule?" step waits before it goes back to the plain row. */
const CONFIRM_MS = 6000
export function SchedulesSection() {
  const [menuFor, setMenuFor] = useState<string | undefined>()
  // a schedule cannot be brought back once deleted, so the button asks once first (UX pass FC, U3-21)
  const [confirmDelete, setConfirmDelete] = useState<string | undefined>()
  const [data, setData] = useState<SchedulesAnswer>({ schedules: [], missed: [], proposals: [], startAtLogin: false })
  const [skills, setSkills] = useState<SkillOption[]>([])
  const [loaded, setLoaded] = useState(false)
  const [editing, setEditing] = useState<{ id?: string; form: ScheduleForm } | undefined>()
  const [problem, setProblem] = useState<string | undefined>()
  // Over the plan's schedule cap: the app says so with an Upgrade action instead of a bare error.
  const [planLimit, setPlanLimit] = useState<ReturnType<typeof planLimitFailure>>()
  // RULED 25 Dec 2026 (F3): where the person pressed (the open form, a schedule's row): the message stands there, not at the top of the page
  const [at, setAt] = useState('')
  const [unread, onBad] = useUnread() // RULED 25 Dec 2026 (F6)
  const [busy, setBusy] = useState(false)
  // which schedules show their recent runs, and a counter that reloads them after a Run now
  const [openHistory, setOpenHistory] = useState<Set<string>>(new Set())
  const [historyVersion, setHistoryVersion] = useState(0)
  const [now, setNow] = useState(() => Date.now())
  const mounted = useRef(true)

  const refresh = useCallback(async () => {
    const out = await call('schedules.list', {})
    if (!mounted.current) return
    if (out.ok) setData(normalizeSchedules(out))
    setLoaded(true)
    void refreshShared() // 14.12 clarity: the chat's line and the Chats list read the same schedules
    setNow(Date.now())
  }, [])

  useEffect(() => {
    mounted.current = true
    void refresh()
    // skills.list answers a plain array (the composer's / menu reads the same shape)
    void ipc()
      .invoke<Array<{ id: string; name: string }>>('skills.list', {})
      .then((list) => {
        if (mounted.current && Array.isArray(list)) setSkills(list.map((k) => ({ id: k.id, name: k.name })))
      })
      .catch(() => undefined)
    return () => {
      mounted.current = false
    }
  }, [refresh])

  // a schedule fires and finishes while this page is on screen: the row says so (it used to keep "Next: today at 1:36 AM" until the person left the page and came back)
  // RULED 25 Dec 2026 (F9): an open History is read again with it, and once more when the run's record (its time and steps) arrives
  const runsKey = useStore(runsStore, s => `${s.order.length}:${s.order.filter(id => ['done', 'error', 'stopped', 'interrupted'].includes(s.runs[id]?.state ?? '')).length}:${s.order.filter(id => s.runs[id]?.receipt).length}`)
  useEffect(() => { if (loaded) { void refresh(); setHistoryVersion((v) => v + 1) } }, [runsKey]) // eslint-disable-line react-hooks/exhaustive-deps

  const act = async (fn: () => Promise<void>, where = '') => {
    setBusy(true)
    setAt(where)
    setProblem(undefined)
    setPlanLimit(undefined)
    try {
      await fn()
    } finally {
      if (mounted.current) setBusy(false)
    }
  }

  const fail = (out: Parameters<typeof planLimitFailure>[0] & { message: string }) => {
    const pl = planLimitFailure(out)
    if (pl) setPlanLimit(pl)
    else setProblem(out.message)
  }

  const save = () =>
    act(async () => {
      if (!editing) return
      const f = editing.form
      const spec = specFromForm(f)
      if (typeof spec === 'string') return setProblem(spec)
      const out = await call('schedules.upsert', { schedule: { ...(editing.id ? { id: editing.id } : {}), title: f.title, prompt: f.prompt, spec, ...(f.skillId ? { skillId: f.skillId } : {}) } })
      if (!out.ok) return fail(out)
      setEditing(undefined)
      await refresh()
    }, 'form')

  const simple = (payload: Record<string, unknown>, name: 'schedules.upsert' | 'schedules.delete' | 'schedules.answer' = 'schedules.upsert', where = '') =>
    act(async () => {
      const out = await call(name, payload)
      if (!out.ok) fail(out)
      await refresh()
    }, where)

  // One line per schedule (a schedule that stayed closed for days leaves a row per due time): Run now runs it ONCE (the newest) and clears the rest, Dismiss clears them all.
  const groups = groupMissed(data.missed)
  const answerMissed = async (id: string, action: 'run_now' | 'dismiss') => {
    const out = await call<{ chatId?: string }>('schedules.answer', { kind: 'missed', scheduleRunId: id, action })
    if (!out.ok) fail(out)
    return out
  }
  const dismissMissed = (ids: string[]) =>
    act(async () => {
      for (const id of ids) await answerMissed(id, 'dismiss')
      await refresh()
    })
  const runMissed = (g: MissedGroup) =>
    act(async () => {
      const out = await answerMissed(g.ids[0]!, 'run_now')
      if (out.ok) for (const id of g.ids.slice(1)) await answerMissed(id, 'dismiss')
      await refresh()
      if (out.ok && out.chatId) goToChat(out.chatId)
    }, `missed:${g.scheduleId}`) // RULED 25 Dec 2026 (review round, finding 5): a start that could not happen is said at this line, not at the top of the page

  const runScheduleNow = (id: string) =>
    act(async () => {
      const out = await call<{ chatId?: string }>('schedules.upsert', { runNow: id })
      if (!out.ok) fail(out)
      await refresh()
      setHistoryVersion((v) => v + 1)
      if (out.ok && out.chatId) goToChat(out.chatId)
    }, id)

  // RULED 25 Dec 2026 (review round, small e): what was said about the last Save ("That time has already passed.") goes once the form is changed
  const patchForm = (patch: Partial<ScheduleForm>) => { if (at === 'form') setProblem(undefined); if (editing) setEditing({ ...editing, form: { ...editing.form, ...patch } }) }
  const openForm = (next:{ id?: string; form: ScheduleForm }) => { setAt(''); setPlanLimit(undefined); setProblem(undefined); setEditing(next) }
  const edit = (s: ScheduleItem) => {
    const form = formFromRrule(s.rrule, { title: s.title, prompt: s.prompt, skillId: s.skillId ?? '' })
    if (form) return openForm({ id: s.id, form })
    setAt(s.id)
    setPlanLimit(undefined)
    setProblem(tr("pn.schedules.SchedulesSection.thatScheduleUsesARepeat"))
  }

  // NIGHT2-A row 4 + F-A3 (13 Dec ruling): Delete is a visible two-step IN THE ROW (never a collapsed one) and there is NO Undo: a re-created schedule would lose its origin label, enabled state and rule scope.
  // The first press shows "Delete this schedule?" with Delete / Cancel, focus on Cancel, Esc cancels, and it falls back after a few seconds; the second press deletes at once.
  const cancelRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!confirmDelete) return
    cancelRef.current?.focus()
    const t = setTimeout(() => setConfirmDelete(undefined), CONFIRM_MS)
    return () => clearTimeout(t)
  }, [confirmDelete])
  const gate = useSkeletonGate(loaded)
  const listRef = useRef<HTMLUListElement>(null)
  const said = useListMotion(listRef, data.schedules.map(x => x.id), id => data.schedules.find(x => x.id === id)?.title.slice(0, 60) ?? '')
  if (!loaded) return <ListLoading text={tr("pn.schedules.SchedulesSection.loadingSchedules")} gate={gate} />
  const titleOf = (id: string) => data.schedules.find((s) => s.id === id)?.title ?? tr("pn.accounts.ConsentCard.aScheduledTask")

  // with no task yet the button belongs to the note that says so; with tasks it stands under them
  const newTask = <button type="button" className="ap-btn acira-button acira-button-secondary ap-btn--primary" onClick={() => openForm({ form: emptyForm() })}>{tr("pn.chats.ScheduledList.newScheduledTask")}</button>
  return (
    <div className="ap-sched" data-testid="schedules-section">
      <HowItWorks>
      <p className="ap-sched__lead">
        {tr("pn.schedules.SchedulesSection.scheduledTasksRunWhileAcira")}
      </p>
      </HowItWorks>
      {at !== 'form' && !data.schedules.some((s) => s.id === at) && !groups.some((g) => at === `missed:${g.scheduleId}`) && sayProblem(problem, planLimit)}

      {groups.map((g) => (
        <div key={g.scheduleId} className="ap-sched__missed" role="status" data-testid="missed-run">
          <span>
            {g.why !== 'closed'
              ? <>{MissedSentence({ why: g.why, title: <strong>{titleOf(g.scheduleId)}</strong> })} <span className="ap-muted">{whenWords(g.lastDueAt, now)}</span>{g.count > 1 && <> {tr("pn.schedules.MissedSentence.more", { count: g.count - 1 })}</>}{g.why === 'unconfirmed' && <> {tr("pn.schedules.MissedSentence.confirmHow")}</>}</>
              : g.count === 1
                ? trRich("pn.schedules.SchedulesSection.missedWhileAciraWasClosed", { strong: <strong>{titleOf(g.scheduleId)}</strong>, now: whenWords(g.lastDueAt, now) })
                : trRich("pn.schedules.SchedulesSection.missedGrouped", { strong: <strong>{titleOf(g.scheduleId)}</strong>, count: g.count, when: whenWords(g.lastDueAt, now) })}</span>
          <span className="ap-row">
            {g.why !== 'unconfirmed' && <button type="button" className="ap-btn acira-button acira-button-secondary ap-btn--sm ap-btn--primary" disabled={busy} onClick={() => void runMissed(g)}>{tr("pn.chats.ScheduledList.runNow")}</button>}
            <button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm" disabled={busy} onClick={() => void dismissMissed(g.ids)}>{tr("toast.dismiss")}</button>
          </span>
          {at === `missed:${g.scheduleId}` && sayProblem(problem, planLimit)}
        </div>
      ))}
      {groups.length > 1 && (
        <div className="ap-sched__missedall">
          <button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm" disabled={busy} onClick={() => void dismissMissed(groups.flatMap((g) => g.ids))}>{tr("pn.schedules.SchedulesSection.dismissAllMissed")}</button>
        </div>
      )}

      {!editing && data.schedules.some((s) => s.enabled) && <BackgroundNote />}
      {data.schedules.length === 0 && !editing && (
        <EmptyNote glyph={<PageGlyph name="CalendarDays" />} title={tr("pn.schedules.SchedulesSection.noScheduledTasksYet")}>{newTask}</EmptyNote>
      )}
      <span className="ap-sr-only" aria-live="polite" data-testid="list-removed">{said}</span>
      <ul ref={(el) => { listRef.current = el; gate.revealRef(el) }} className="ap-sched__list" aria-label={tr("pn.chats.ScheduledList.scheduledTasks")}>
        {data.schedules.map((s) => (
          <li key={s.id} data-row={s.id} className="ap-sched__item" data-enabled={s.enabled ? '' : undefined}>
            <div className="ap-sched__head">
              <div className="ap-sched__who">
                <strong>{s.title}</strong>
                <span className="ap-muted">{cadenceOf(s)}{s.skillId ? tr("pn.schedules.SchedulesSection.runsASkill") : ''}</span>
                {/* 14.12 clarity: who wrote the text is said only when it matters (not confirmed yet, or it runs read-only), never "Proposed by the agent. You confirmed the exact text." */}
                {s.provenance && s.provenance !== 'user' && s.provenanceLine && (isUnconfirmed(s) || s.provenance === 'untrusted') && (
                  <span className="ap-muted" data-testid="schedule-provenance" data-provenance={s.provenance}>{s.provenanceLine}{isUnconfirmed(s) && <> {tr("pn.schedules.MissedSentence.confirmHow")}</>}</span>
                )}
                <span className="ap-muted">
                  {s.over ? overWord(s) : s.enabled ? tr('pn.schedules.clarity.next', { when: whenWords(s.nextRunAt, now) }) : tr('pn.schedules.clarity.paused')}
                  {s.lastRun ? ` · ${s.over ? whenWords(ranAt(s.lastRun), now) /* RULED 25 Dec 2026 (F5): the word is said once */ : tr('pn.schedules.run.last', { state: RUN_TEXT[s.lastRun.status], when: whenWords(ranAt(s.lastRun), now) })}` : ''}
                </span>
              </div>
              {/* RULED 25 Dec 2026 (F5): a one-time task whose time has passed has nothing to switch */}
              {!s.over && <label className="ap-check">
                <input type="checkbox" aria-label={`On: ${s.title}`} checked={s.enabled} disabled={busy} onChange={(e) => void simple({ enable: { id: s.id, enabled: e.target.checked } }, 'schedules.upsert', s.id)} />
                <span className="ap-sr-only">{tr("usage.on")}</span>
              </label>}
              <button type="button" className="ap-icon-btn ap-sched__more" aria-label={tr("pn.chats.ChatsPopover.moreFor", { title: s.title })} title={tr("pn.app.more")} aria-expanded={menuFor === s.id} onClick={() => setMenuFor((m) => (m === s.id ? undefined : s.id))}><Ellipsis size={16} /></button>
            </div>
            {/* RULED 25 Dec 2026 (R3): the last run stopped at a step that needs the person: which one, and the one key that runs the task with them */}
            {s.lastRun?.status === 'needs_you' && (
              <div className="ap-sched__missed" role="status" data-testid="needs-you-run">
                <span>{needsLine(s.lastRun.needs)}</span>
                {!isUnconfirmed(s) && <button type="button" className="ap-btn acira-button acira-button-secondary ap-btn--sm ap-btn--primary" disabled={busy} onClick={() => void runScheduleNow(s.id)}>{tr('pn.schedules.run.withMe')}</button>}
              </div>
            )}
            {at === s.id && sayProblem(problem, planLimit)}
            <div className="ap-row ap-sched__tools" onKeyDown={(e) => { if (e.key === 'Escape' && confirmDelete === s.id) { e.stopPropagation(); setConfirmDelete(undefined) } }} data-open={menuFor === s.id || openHistory.has(s.id) || confirmDelete === s.id || undefined}>
              {confirmDelete !== s.id && <>
              {!isUnconfirmed(s) && <button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm" disabled={busy} onClick={() => void runScheduleNow(s.id)}>{tr("pn.chats.ScheduledList.runNow")}</button>}
              <button
                type="button"
                className="ap-btn acira-button acira-button-quiet ap-btn--sm"
                aria-expanded={openHistory.has(s.id)}
                onClick={() =>
                  setOpenHistory((o) => {
                    const n = new Set(o)
                    if (n.has(s.id)) n.delete(s.id)
                    else n.add(s.id)
                    return n
                  })
                }
              >
                {tr("browsermenu.history")}
              </button>
              <button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm" disabled={busy} onClick={() => edit(s)}>{tr("main.edit")}</button>
              </>}
              {confirmDelete === s.id
                ? (
                  <div className="ap-sched__confirm" data-testid="sched-confirm">
                    <span className="ap-muted ap-sched__small">{trRich("pn.schedules.SchedulesSection.deleteThisCannotBeUndone", { title: s.title })}</span>
                    <button type="button" ref={cancelRef} className="ap-btn acira-button acira-button-quiet ap-btn--sm" onClick={() => setConfirmDelete(undefined)}>{tr("main.cancel")}</button>
                    <button type="button" className="ap-btn acira-button acira-button-danger acira-button-primary ap-btn--sm ap-btn--danger ap-sched__delete-now" disabled={busy} onClick={() => { setConfirmDelete(undefined); void simple({ id: s.id }, 'schedules.delete', s.id) }}>{tr("workspaces.deleteShort")}</button>
                  </div>
                )
                : <button type="button" className="ap-btn acira-button acira-button-quiet acira-button-danger ap-btn--sm ap-btn--stop" disabled={busy} onClick={() => setConfirmDelete(s.id)}>{tr("workspaces.deleteShort")}</button>}
            </div>
            {openHistory.has(s.id) && <ScheduleHistory scheduleId={s.id} unconfirmed={isUnconfirmed(s)} now={now} version={historyVersion} onChanged={() => void refresh()} />}
          </li>
        ))}
      </ul>

      {editing ? (
        <section className="ap-sched__form" aria-label={editing.id ? tr("pn.schedules.SchedulesSection.editScheduledTask") : tr("pn.chats.ScheduledList.newScheduledTask")}>
          <h4 className="ap-sched__formhead">{editing.id ? tr("pn.schedules.SchedulesSection.editScheduledTask") : tr("pn.chats.ScheduledList.newScheduledTask")}</h4>
          <label className="ap-field">
            <span>{tr("acirasidebar.name")}</span>
            <input aria-label={tr("acirasidebar.name")} placeholder={tr("pn.schedules.SchedulesSection.morningHeadlines")} value={editing.form.title} onChange={(e) => patchForm({ title: e.target.value })} />
          </label>
          <label className="ap-field">
            <span>{editing.form.skillId ? tr("pn.schedules.SchedulesSection.extraNoteTheSkillS") : tr("pn.activity.ActivityFilters.task")}</span>
            <textarea aria-label={tr("pn.activity.ActivityFilters.task")} rows={3} placeholder={tr("pn.schedules.SchedulesSection.openExampleComAndTell")} value={editing.form.prompt} onChange={(e) => patchForm({ prompt: e.target.value })} />
            <small className="ap-muted">{tr("pn.schedules.SchedulesSection.yourAiReadsThisText")}</small>
          </label>
          {skills.length > 0 && (
            <label className="ap-field">
              <span>{tr("pn.schedules.SchedulesSection.runASkillInstead")}</span>
              <select aria-label={tr("pn.schedules.SchedulesSection.skill")} value={editing.form.skillId} onChange={(e) => patchForm({ skillId: e.target.value })}>
                <option value="">{tr("pn.schedules.SchedulesSection.noSkill")}</option>
                {skills.map((k) => (
                  <option key={k.id} value={k.id}>{k.name}</option>
                ))}
              </select>
            </label>
          )}
          <WhenFields value={editing.form} onBad={onBad} onChange={patchForm} />
          <p className="ap-sched__small ap-muted">{tr("pn.schedules.SchedulesSection.itWillAskBeforeAnything")}</p>
          <BackgroundNote />
          {sayProblem(tooLong(editing.form) ?? (at === 'form' ? problem : undefined), at === 'form' && !tooLong(editing.form) ? planLimit : undefined)}
          <div className="ap-sched__foot">
            <button type="button" className="ap-btn acira-button acira-button-quiet" onClick={() => setEditing(undefined)}>{tr("dialog.cancel")}</button>
            <button type="button" className="ap-btn acira-button acira-button-primary ap-btn--primary" disabled={busy || unread || !!tooLong(editing.form) || !editing.form.title.trim() || (!editing.form.prompt.trim() && !editing.form.skillId)} onClick={() => void save()}>{tr("acirasidebar.save")}</button>
          </div>
        </section>
      ) : data.schedules.length > 0 && <div className="ap-row ap-sched__new">{newTask}</div>}

      <label className="ap-check ap-check--block">
        <input type="checkbox" checked={data.startAtLogin} disabled={busy} onChange={(e) => void simple({ startAtLogin: e.target.checked })} />
        <span>
          {trRich("pn.schedules.SchedulesSection.startAciraWhenISign", { span: <span className="ap-muted">{tr("pn.schedules.SchedulesSection.soSchedulesCanRunOnly")}</span> })}</span>
      </label>
    </div>
  )
}
