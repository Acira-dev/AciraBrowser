// SPDX-License-Identifier: AGPL-3.0-only
// 14.12 clarity (founder 23 Dec: "it should be very visible that you have a schedule on inside of that chat"): the chat's schedule, under its name, always there while the chat has one,
// as the scheduled tasks people know show theirs: "Every weekday at 8:00 AM · Next: tomorrow at 8:00 AM" with one "…" menu (Run now, Pause or Resume, Edit schedule…, Delete
// schedule…). Paused: "Paused · Every weekday at 8:00 AM" with Resume. Pause and Resume are the schedule's own on/off switch. A missed run of this schedule is said here too.
import { Item, TextButton } from '@browser/features/agent-ui/Parts'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { layer, useNestedIn } from '../../ui/Popover'
import { CalendarClock, Ellipsis, Pause, Pencil, Play, RefreshCw as Repeat, Trash2, MessageSquare } from '../../ui/icons'
import { goToChat } from '../../state/goToChat'
import { useApp } from '../../state/app'
import { tr } from '../../ui/tr'
import { LEAVE_MS, growFrom, placeTop, shrinkInto } from '../../ui/topMenu'
import { useHeadMenu, useSteppedBack } from '../../ui/stepBack'
import { useMenuKeys } from '../../ui/useMenuKeys'
import { usePresence } from '../../ui/usePresence'
import { call } from '../agents/model'
import { cadenceOf, openScheduleSheet, refreshSchedules, runMissedNow, runScheduleNow, setPaused, useChatSchedule, useSchedules, whenWords } from './chatSchedules'
import { groupMissed, isUnconfirmed, needsLine, overWord, type ScheduleItem } from './model'
import { ScheduleRefused } from './ScheduleProblem'
import './scheduleLine.css'

/** What the sheet grows out of and goes back into: the schedule's line in the chat (else the button that was pressed). */
const lineOf = (n: Element | null): HTMLElement | null => n?.closest<HTMLElement>('.ap-schedline') ?? (n as HTMLElement | null)

/** The one "…" menu of a schedule: the chat's line and every Scheduled row carry the same one. */
export function ScheduleMenu({ schedule: s, openChat, label, onAct, onEdit, onShown }: { schedule: ScheduleItem; /** the list's rows open the schedule's chat from here too */ openChat?: () => void; label?: string; onAct?: () => void
  /** the Chats list: Edit and Delete turn the list into the form there (true: on its delete question); without it they open the sheet out of the chat's schedule line */ onEdit?: (askDelete: boolean) => void
  /** the chat's schedule line: whether its own menu is open (the line stays under it while everything else steps back) */ onShown?: (open: boolean) => void }) {
  const [open, setOpen] = useState(false)
  // a choice that opens the sheet closes the menu at once (no shrink back into the button): the film showed the closing menu drawn over the opening sheet
  const [gone, setGone] = useState(false)
  const root = useRef<HTMLSpanElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const shown = usePresence(open, LEAVE_MS)
  const inList = !!onEdit // a row of the Scheduled list; without it the chat's schedule line
  useMenuKeys(menu, open, trigger)
  useNestedIn(menu, open)
  // the line's menu is glass over the chat, as the header's: the chat steps back under it (ui/stepBack.ts), else the greeting reads through its rows. A list row's menu lies on the Chats list, which says so itself
  useHeadMenu('menu', open && !inList)
  useLayoutEffect(() => { if (!open) return; onShown?.(true); return () => onShown?.(false) }, [open]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => { if (!root.current?.contains(e.target as Node) && !menu.current?.contains(e.target as Node)) setOpen(false) }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); setOpen(false); trigger.current?.focus() } }
    // what holds its button moved: it stays at its row. Only then: placing it ends a movement that is under way, and the thread scrolls by itself while an answer is written
    const onScroll = (e: Event) => { if (e.target instanceof Node && e.target.contains(trigger.current)) placeTop(menu.current, trigger.current, true) }
    document.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('scroll', onScroll, true)
    return () => { document.removeEventListener('mousedown', onDown); window.removeEventListener('keydown', onKey, true); window.removeEventListener('scroll', onScroll, true) }
  }, [open])
  // it grows out of its button and goes back into it, as the header's menu (ui/topMenu.ts)
  useLayoutEffect(() => { if (open) { placeTop(menu.current, trigger.current, true); growFrom(menu.current, trigger.current) } else if (shown.closing && !gone) shrinkInto(menu.current, trigger.current) }, [open]) // eslint-disable-line react-hooks/exhaustive-deps
  const pick = (run: () => void) => () => { setOpen(false); onAct?.(); run() }
  const toSheet = (run: () => void) => () => { setGone(true); setOpen(false); onAct?.(); run() }
  const paused = !s.enabled
  const up = shown.mounted && !(gone && !open)
  const plate = (
    <div ref={menu} className="au-top ap-schedmenu__menu" data-in-list={inList ? '' : undefined} data-open={up || undefined} inert={shown.closing || undefined} role="menu" aria-label={label ?? tr('pn.schedules.clarity.menu')}><div className="au-top__in">
      {openChat && <Item role="menuitem" onClick={pick(openChat)} icon={<MessageSquare size={16} />}>{tr('al.openChat')}</Item>}
      {!isUnconfirmed(s) && <Item role="menuitem" data-testid="schedule-run-now" onClick={pick(() => { void runScheduleNow(s.id).then((o) => { if (o.ok && o.chatId && openChat) goToChat(o.chatId) }) })} icon={<Play size={16} />}>{tr('pn.chats.ScheduledList.runNow')}</Item>}
      {/* RULED 25 Dec 2026 (F5): a one-time task whose time has passed has nothing to pause or resume */}
      {!s.over && <Item role="menuitem" data-testid={paused ? 'schedule-resume' : 'schedule-pause'} onClick={pick(() => void setPaused(s.id, !paused))} icon={paused ? <Play size={16} /> : <Pause size={16} />}>{paused ? tr('pn.schedules.clarity.resume') : tr('pn.schedules.clarity.pause')}</Item>}
      <Item role="menuitem" data-testid="schedule-edit" onClick={toSheet(() => (onEdit ? onEdit(false) : openScheduleSheet({ id: s.id, from: lineOf(root.current) })))} icon={<Pencil size={16} />}>{tr('pn.schedules.clarity.edit')}</Item>
      <div className="au-top__sep" role="separator" />
      <Item role="menuitem" data-danger="" data-testid="schedule-delete" onClick={toSheet(() => (onEdit ? onEdit(true) : openScheduleSheet({ id: s.id, askDelete: true, from: lineOf(root.current) })))} icon={<Trash2 size={16} />}>{tr('pn.schedules.clarity.delete')}</Item>
    </div></div>
  )
  return (
    <span ref={root} className="ap-chip-wrap ap-schedmenu">
      <button ref={trigger} type="button" className="ap-icon-btn ap-schedmenu__btn" aria-label={label ?? tr('pn.schedules.clarity.menu')} title={tr('pn.app.more')} aria-haspopup="menu" aria-expanded={open} data-testid="schedule-menu" onClick={(e) => { e.stopPropagation(); setGone(false); setOpen((o) => !o) }}><Ellipsis size={16} /></button>
      {/* RULED 25 Dec 2026 (review round, N5): a list row's menu is drawn over the pane (as a chat row's menu, ui/Popover.tsx), never inside the row: the Chats list's glass and the centring of this holder are the frame of anything fixed inside them, so the menu stood outside the window.
          It hangs there only while it shows: that is how ui/holeUnder.ts hears of it and cuts the list under it. The chat's line has no such frame: its menu stays in its place, where that helper and the glass beside the chats column know it */}
      {inList ? up && createPortal(plate, layer()) : plate}
    </span>
  )
}

/** "Missed today at 8:00 AM: the computer was asleep." for this schedule's newest missed run, with Run now and Dismiss (one press clears them all, as Settings does). */
function MissedRow({ s }: { s: ScheduleItem }) {
  const { missed } = useSchedules()
  const [busy, setBusy] = useState(false)
  const g = groupMissed(missed).find((x) => x.scheduleId === s.id)
  if (!g) return null
  const when = whenWords(g.lastDueAt)
  const words = g.why === 'asleep' ? tr('pn.schedules.clarity.missedAsleep', { when }) : g.why === 'closed' ? tr('pn.schedules.clarity.missedClosed', { when }) : tr('pn.schedules.clarity.missedOther', { when })
  const answer = async (action: 'run_now' | 'dismiss') => {
    setBusy(true)
    try {
      if (action === 'run_now') await runMissedNow(s.id, g.ids)
      else {
        for (const id of g.ids) await call('schedules.answer', { kind: 'missed', scheduleRunId: id, action: 'dismiss' })
      }
    } finally {
      setBusy(false)
      void refreshSchedules()
    }
  }
  return (
    <div className="ap-schedline__missed" role="status" data-testid="schedule-line-missed">
      <span className="ap-schedline__missedtext">{words}{g.count > 1 ? <> {tr('pn.schedules.MissedSentence.more', { count: g.count - 1 })}</> : null}</span>
      {g.why !== 'unconfirmed' && <TextButton disabled={busy} onClick={() => void answer('run_now')}>{tr('pn.chats.ScheduledList.runNow')}</TextButton>}
      <TextButton disabled={busy} onClick={() => void answer('dismiss')}>{tr('toast.dismiss')}</TextButton>
    </div>
  )
}

/** RULED 25 Dec 2026 (R3): the last run stopped at a step that needs the person: which one, and the one key that runs the task again with them there (nothing for a run that ended another way). */
export function NeedsYouRow({ s, onRan }: { s: ScheduleItem; /** its chat, where the run now asks */ onRan: (chatId: string) => void }) {
  const [busy, setBusy] = useState(false)
  if (s.lastRun?.status !== 'needs_you') return null
  const run = () => { setBusy(true); void runScheduleNow(s.id).then((o) => { setBusy(false); if (o.ok && o.chatId) onRan(o.chatId) }) }
  return (
    <div className="ap-schedline__missed" role="status" data-testid="scheduled-needs-you">
      <span className="ap-schedline__missedtext">{needsLine(s.lastRun.needs)}</span>
      {!isUnconfirmed(s) && <TextButton className="ap-schedline__resume" disabled={busy} onClick={run}>{tr('pn.schedules.run.withMe')}</TextButton>}
    </div>
  )
}

/** RULED 25 Dec 2026 (R1, R3): "Run with me" at the end of a scheduled run that stopped at a step that needs the person (run/RunBlock.tsx): the same task again in this chat, asking like any task. Nothing when that
 *  schedule is gone or its text was never confirmed. */
export function RunWithMe({ scheduleId }: { scheduleId: string }) {
  const { schedules } = useSchedules()
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | undefined>()
  const s = schedules.find((x) => x.id === scheduleId)
  if (!s || isUnconfirmed(s)) return null
  const run = () => { setBusy(true); setProblem(undefined); void runScheduleNow(s.id, true).then((o) => { setBusy(false); setProblem(o.ok ? undefined : o.message) }) }
  return (
    <>
      <button type="button" className="acira-btn ap-endline__continue" data-testid="run-with-me" disabled={busy} onClick={run}>{tr('pn.schedules.run.withMe')}</button>
      {problem && <p className="ap-schedsheet__problem" role="alert">{problem}</p>}
    </>
  )
}

/** The line under the chat's name (nothing when the chat has no schedule). */
export function ScheduleLine() {
  const chatId = useApp((s) => s.chatId)
  const s = useChatSchedule(chatId)
  if (!s) return null
  return <ScheduleLineOf s={s} />
}

export function ScheduleLineOf({ s }: { s: ScheduleItem }) {
  const paused = !s.enabled && !s.over
  const cadence = cadenceOf(s)
  const [menu, setMenu] = useState(false), steppedBack = useSteppedBack() // under every other menu of the top line, the Chats list and an open sheet the line steps back with the chat
  let words: ReactNode
  if (s.over) words = <><b>{overWord(s)}</b><span className="ap-schedline__more"> · {cadence}</span></> // RULED 25 Dec 2026 (F5)
  else if (paused) words = <><b>{tr('pn.schedules.clarity.paused')}</b><span className="ap-schedline__more"> · {cadence}</span></>
  else words = <><b>{cadence}</b><span className="ap-schedline__more"> · {tr('pn.schedules.clarity.next', { when: whenWords(s.nextRunAt) })}</span></>
  return (
    <section className="ap-schedline" data-paused={paused || undefined} data-menu={menu || undefined} inert={menu ? undefined : steppedBack} data-testid="schedule-line" aria-label={tr('pn.schedules.clarity.lineLabel')}>
      <div className="ap-schedline__row">
        {s.over ? <CalendarClock size={16} className="ap-schedline__icon" /> : paused ? <Pause size={16} className="ap-schedline__icon" /> : <Repeat size={16} className="ap-schedline__icon" />}
        <span className="ap-schedline__words" title={s.title}>{words}</span>
        {paused && <TextButton className="ap-schedline__resume" data-testid="schedule-line-resume" onClick={() => void setPaused(s.id, false)}>{tr('pn.schedules.clarity.resume')}</TextButton>}
        <ScheduleMenu schedule={s} onShown={setMenu} />
      </div>
      <MissedRow s={s} />
      <ScheduleRefused id={s.id} />
    </section>
  )
}

/**
 * 14.12 clarity: what the chat says once the schedule card is answered, in place of "You answered the request for a schedule": saved, a "Scheduled" card (how often, when first,
 * where the answers go, the true line about being away, Edit and Pause); not saved, one line. Read live, so a schedule paused since reads "Paused".
 */
/** `saved` / `scheduleId` (FIX 4): the answer the core recorded for this card. Without them (a chat from before), the chat's live schedule of that title says it. */
export function ScheduleAnswered({ chatId, title, saved, scheduleId }: { chatId: string; title: string; saved?: boolean; scheduleId?: string }) {
  const { schedules, loaded } = useSchedules()
  const s = saved === false ? undefined : (scheduleId ? schedules.find((x) => x.id === scheduleId) : undefined) ?? schedules.find((x) => x.chatId === chatId && x.title === title) ?? (saved === true ? schedules.find((x) => x.chatId === chatId) : undefined)
  if (!loaded) return null
  if (!s) return <p className="ap-cardline" data-card-state="answered" data-testid="schedule-not-saved">{tr('pn.schedules.clarity.notSaved', { title })}</p>
  const cadence = cadenceOf(s)
  return (
    <div className="ap-schedsaved" data-testid="schedule-saved">
      <div className="ap-schedsaved__title">{s.enabled ? <Repeat size={16} /> : s.over ? <CalendarClock size={16} /> : <Pause size={16} />}{s.enabled ? tr('pn.schedules.clarity.scheduled') : s.over ? overWord(s) : tr('pn.schedules.clarity.paused')} · {s.title}</div>
      <div className="ap-schedsaved__line">{tr('pn.schedules.clarity.savedLine', { when: s.enabled ? `${cadence} · ${tr('pn.schedules.clarity.next', { when: whenWords(s.nextRunAt) })}` : cadence })}</div>
      <ScheduleRefused id={s.id} />
      <div className="ap-schedsaved__truth">{tr('pn.schedules.clarity.truth')}</div>
      <div className="ap-schedsaved__keys">
        <button type="button" data-testid="schedule-saved-edit" onClick={(e) => openScheduleSheet({ id: s.id, from: e.currentTarget.closest<HTMLElement>('.ap-schedsaved') ?? e.currentTarget })}>{tr('main.edit')}</button>
        {!s.over && <button type="button" data-testid="schedule-saved-pause" onClick={() => void setPaused(s.id, s.enabled)}>{s.enabled ? tr('pn.schedules.clarity.pause') : tr('pn.schedules.clarity.resume')}</button>}
      </div>
    </div>
  )
}
