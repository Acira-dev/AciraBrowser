// SPDX-License-Identifier: AGPL-3.0-only
// The Chats popover's "Scheduled" tab (90-target-design.md §10). 14.12 clarity (founder 23 Dec: "copy how people actually do it"): every schedule as one 44 px row, grouped On and
// Paused as the scheduled tasks people know list theirs: its mark, its name, "Every weekday at 8:00 AM · Next: tomorrow at 8:00 AM". Pressing the row opens the schedule's chat (its
// answers are there); its "…" is the same menu as the chat's schedule line (Open chat, Run now, Pause or Resume, Edit schedule…, Delete schedule…); a paused row shows Resume.
// New schedule, a row without a chat yet, and the row menu's Edit and Delete turn the list into the schedule's form in place (24 Dec: no second window over the chat; ChatsPopover holds
// the form); Settings › Your AI › Schedules stays one press away.
import { CalendarClock, Pause, Plus, RefreshCw as Repeat, Settings } from '@/ui/icons'
import { EmptyNote } from '../ui/EmptyNote'
import { TextButton } from '@browser/features/agent-ui/Parts'
import { cadenceOf, openScheduleSheet, setPaused, useSchedules, whenWords } from '../features/schedules/chatSchedules'
import { useEffect, useRef } from 'react'
import { NeedsYouRow, ScheduleMenu } from '../features/schedules/ScheduleLine'
import { ScheduleRefused } from '../features/schedules/ScheduleProblem'
import { overWord, ranAt, type ScheduleItem } from '../features/schedules/model'
import { goToChat } from '../state/goToChat'
import { openSettings } from '../state/app'

import { tr } from '../ui/tr'
import { ListLoading, useSkeletonGate } from '../ui/motion/a-list'

/** What the list asks its menu to show instead of itself: the form, for a new schedule or for this one (on its delete question). */
export interface FormAsk { id?: string; askDelete?: boolean }

function Row({ s, onClose, onForm, fresh }: { s: ScheduleItem; onClose: () => void; onForm: (ask: FormAsk) => void; fresh: boolean }) {
  const paused = !s.enabled && !s.over
  const row = useRef<HTMLDivElement>(null)
  useEffect(() => { if (fresh) row.current?.scrollIntoView?.({ block: 'nearest' }) }, [fresh]) // the schedule just saved is in view when the list comes back
  const open = () => { if (s.chatId) { onClose(); goToChat(s.chatId) } else onForm({ id: s.id }) }
  // H32 (review): the time is what the list is for, so it is never cut: the cadence on one line, "Next: …" (or "Paused") on its own line under it (each wraps rather than ending in "…")
  // RULED 25 Dec 2026 (F5): a one-time task whose time has passed says how it ended and when, with nothing to resume
  const last = s.over && s.lastRun ? ` · ${whenWords(ranAt(s.lastRun))}` : ''
  return (<div data-testid="scheduled-item">
    <div ref={row} className="ap-chatrow ap-schedrow" data-off={paused ? '' : undefined} data-fresh={fresh || undefined} data-testid="scheduled-row">
      <button type="button" className="ap-chatrow__main" onClick={open}>
        <span className="ap-chatrow__glyph" aria-hidden="true">{s.over ? <CalendarClock size={14} /> : paused ? <Pause size={14} /> : <Repeat size={14} />}</span>
        <span className="ap-chatrow__title">{s.title}</span>
        <span className="ap-chatrow__meta ap-muted">{cadenceOf(s)}</span>
        <span className="ap-chatrow__meta ap-muted ap-schedrow__next" data-testid="scheduled-row-next">{s.over ? `${overWord(s)}${last}` : paused ? tr('pn.schedules.clarity.paused') : tr('pn.schedules.clarity.next', { when: whenWords(s.nextRunAt) })}</span>
      </button>
      {paused && <TextButton className="ap-schedline__resume" data-testid="scheduled-row-resume" onClick={() => void setPaused(s.id, false)}>{tr('pn.schedules.clarity.resume')}</TextButton>}
      <ScheduleMenu schedule={s} label={tr('pn.chats.ChatsPopover.moreFor', { title: s.title })} openChat={s.chatId ? () => { onClose(); goToChat(s.chatId!) } : undefined} onAct={() => undefined} onEdit={(askDelete) => onForm({ id: s.id, askDelete })} />
    </div>
    <NeedsYouRow s={s} onRan={(chatId) => { onClose(); goToChat(chatId) }} />
    <ScheduleRefused id={s.id} />
  </div>)
}

/** The list's foot: "+ New schedule" as a row (as Chats' "+ New chat"), and Settings › Your AI › Schedules one press away. The empty list has it too (H27). */
function Foot({ onClose, onForm }: { onClose: () => void; onForm: (ask: FormAsk) => void }) {
  return (
    <div className="ap-schedfoot">
      <button type="button" className="ap-schedfoot__row" data-testid="scheduled-new" onClick={() => onForm({})}><Plus size={16} /><span>{tr('pn.schedules.clarity.newSchedule')}</span></button>
      <button type="button" className="ap-icon-btn" aria-label={tr("pn.chats.ScheduledList.editInSettings")} title={tr("pn.chats.ScheduledList.editInSettings")} onClick={() => { onClose(); openSettings('schedules') }}><Settings size={16} /></button>
    </div>
  )
}

export function ScheduledList({ onClose, onForm: inList, fresh }: { onClose: () => void; /** the Chats menu: the form shows in place of the list (All chats has no menu to turn: the sheet opens) */ onForm?: (ask: FormAsk) => void; /** the schedule just saved: brought into view */ fresh?: string }) {
  const onForm = inList ?? ((ask: FormAsk) => { onClose(); openScheduleSheet(ask) })
  const { loaded, schedules } = useSchedules()
  const gate = useSkeletonGate(loaded)
  if (!loaded) return <ListLoading text={tr("pn.chats.ScheduledList.loading")} gate={gate} shape="chats" />
  if (schedules.length === 0) {
    return (
      // H27 (review): nothing scheduled still offers "+ New schedule" as the same row the filled list ends with, not a bare word
      <div data-testid="scheduled-empty">
        <EmptyNote icon={CalendarClock} title={tr("pn.chats.ScheduledList.nothingScheduled")} line={tr("pn.chats.ScheduledList.askAciraToDoSomething")} />
        <Foot onClose={onClose} onForm={onForm} />
      </div>
    )
  }
  const on = schedules.filter((s) => s.enabled)
  const off = schedules.filter((s) => !s.enabled && !s.over)
  const past = schedules.filter((s) => !s.enabled && s.over)
  return (
    <div role="group" aria-label={tr("pn.chats.ScheduledList.scheduledTasks")} data-testid="scheduled-list">
      {on.length > 0 && <div className="ap-schedgroup" role="presentation">{tr('pn.schedules.clarity.groupOn', { count: on.length })}</div>}
      {on.map((s) => <Row key={s.id} s={s} onClose={onClose} onForm={onForm} fresh={s.id === fresh} />)}
      {off.length > 0 && <div className="ap-schedgroup" role="presentation">{tr('pn.schedules.clarity.groupPaused', { count: off.length })}</div>}
      {off.map((s) => <Row key={s.id} s={s} onClose={onClose} onForm={onForm} fresh={s.id === fresh} />)}
      {past.length > 0 && <div className="ap-schedgroup" role="presentation">{tr('pn.schedules.clarity.groupPast', { count: past.length })}</div>}
      {past.map((s) => <Row key={s.id} s={s} onClose={onClose} onForm={onForm} fresh={s.id === fresh} />)}
      <Foot onClose={onClose} onForm={onForm} />
    </div>
  )
}
