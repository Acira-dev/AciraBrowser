// SPDX-License-Identifier: AGPL-3.0-only
// The schedule's form out of the chat's own schedule line (its "…" › Edit schedule… / Delete schedule…, or the "Scheduled" card's Edit). 24 Dec (founder: "it opens a weird pop-up ... it looks
// cheap"; the menus he likes grow out of what was pressed): there is no list here to turn into the form, so the LINE becomes it: the form grows out of the line, as wide as the line, on the
// same glass as the top line's menus, and goes back into it on the same curve. No dark layer over the chat; Escape, the close key, Cancel and a press outside leave it. The form itself is
// ScheduleEditor (the Chats list's Scheduled tab shows the same one in place). Settings › Your AI › Schedules keeps its own list and form; both save through the same schedules.upsert.
import { useEffect, useLayoutEffect, useRef } from 'react'
import { moves, pace } from '@browser/features/agent-ui/motion'
import { X } from '../../ui/icons'
import { useStore } from '../../state/store'
import { tr } from '../../ui/tr'
import { LEAVE_MS, growFrom, halt, shrinkInto } from '../../ui/topMenu'
import { focusBack, useHeadMenu } from '../../ui/stepBack'
import { usePresence } from '../../ui/usePresence'
import { useSheetFocus } from '../../ui/useSheetFocus'
import { closeScheduleSheet, scheduleSheetStore, useSchedules, type SheetState } from './chatSchedules'
import { ScheduleEditor, editorTitle } from './ScheduleEditor'
import type { ScheduleItem } from './model'
import './scheduleLine.css'

type Ask = NonNullable<SheetState['open']>

/** Mounted in the panel; there while open and while it goes back into its line. */
export function ScheduleSheet() {
  const open = useStore(scheduleSheetStore, (s) => s.open)
  const { schedules } = useSchedules()
  const shown = usePresence(!!open, LEAVE_MS)
  const last = useRef<{ ask: Ask; s?: ScheduleItem } | undefined>(undefined)
  const s = open?.id ? schedules.find((x) => x.id === open.id) : undefined
  useHeadMenu('menu', !!open && (!open.id || !!s)) // as the Rules sheet: under the open form the chat, its box and the schedule line go to nothing and are not live, and come back while it goes into its line
  if (open && (!open.id || s)) last.current = { ask: open, s }
  if (!shown.mounted || !last.current) return null
  if (open?.id && !s) return null // deleted meanwhile, or not read yet
  // while it leaves, the schedule it showed stays in it (a deleted one too), so its words never change on the way out
  return <SheetView key={last.current.ask.id ?? 'new'} schedule={open ? s : last.current.s} ask={last.current.ask} open={!!open} closing={shown.closing} />
}

function SheetView({ schedule, ask, open, closing }: { schedule?: ScheduleItem; ask: Ask; open: boolean; closing: boolean }) {
  const el = useRef<HTMLDivElement>(null)
  const line = (): HTMLElement | null => (ask.from?.isConnected ? ask.from : document.querySelector<HTMLElement>('.ap-schedline'))
  // beside a page the line is the form's width; on the full chat page (a wide line) the form keeps the New schedule form's width and grows out of the line's "…" on its right
  const from = (): HTMLElement | null => { const l = line(); return l && wideLine(l) ? l.querySelector<HTMLElement>('[data-testid=schedule-menu], [data-testid=schedule-saved-edit]') ?? l : l }
  useSheetFocus(el) // Tab and Shift+Tab stay in it while it is open (review D9: nothing behind it is reachable)
  // focus goes back to the line's "…" it came from (the menu item that opened it is gone), when it leaves (also at once, with reduced motion), unless the person already put it elsewhere
  const giveBack = () => { const at = document.activeElement; if (at && at !== document.body && !el.current?.contains(at)) return; const l = line(), to = l?.querySelector<HTMLElement>('[data-testid=schedule-menu]') ?? l; if (to) focusBack(to) /* the line may not be live yet: it is waited for */ }
  useEffect(() => () => giveBack(), []) // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const node = el.current
    if (!node) return
    if (open) { halt(node); place(node, line()); growFrom(node, from()); return }
    const into = from()
    giveBack()
    if (into && into.getBoundingClientRect().width > 0) shrinkInto(node, into)
    else if (moves()) node.animate([{ opacity: 1 }, { opacity: 0 }], { duration: LEAVE_MS * pace(), easing: 'ease-out', fill: 'forwards' }) // its line is gone (the schedule was deleted): it fades where it is
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!open) return
    const again = () => place(el.current, line())
    // a press outside leaves it; the day and hours menus are drawn in the top layer, a press on them is inside
    const onDown = (e: PointerEvent) => { const t = e.target as Element | null; if (el.current?.contains(t) || t?.closest?.('.ap-menusel__pop')) return; closeScheduleSheet() }
    window.addEventListener('resize', again)
    document.addEventListener('pointerdown', onDown)
    return () => { window.removeEventListener('resize', again); document.removeEventListener('pointerdown', onDown) }
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps
  const title = editorTitle(schedule)
  return (
    <div ref={el} className="au-top ap-schedsheet" role="dialog" aria-modal="false" aria-label={title} tabIndex={-1} data-testid="schedule-sheet" inert={closing || undefined}>
      <div className="au-top__in ap-schedsheet__in">
        <header className="ap-schedsheet__head">
          <h3>{title}</h3>
          <button type="button" className="ap-icon-btn" aria-label={tr('pn.schedules.clarity.close')} onClick={() => closeScheduleSheet()}><X size={16} /></button>
        </header>
        <ScheduleEditor schedule={schedule} askDelete={ask.askDelete === true} onDone={() => closeScheduleSheet()} onBack={() => closeScheduleSheet()} />
      </div>
    </div>
  )
}

/** A line wider than the side chat's (the full chat page): the form there is the New schedule form's width, not the line's. */
const FORM_W = 420
const wideLine = (line: HTMLElement): boolean => line.getBoundingClientRect().width > 560
/** Where the line stands, down from its top (the line becomes the form): as wide as the line beside a page; on the full chat page FORM_W wide, its right edge on the line's
 *  (under the "…" it grows out of). Kept inside the pane. */
function place(node: HTMLElement | null, line: HTMLElement | null): void {
  if (!node) return
  const vw = document.documentElement.clientWidth || window.innerWidth, vh = document.documentElement.clientHeight || window.innerHeight
  const r = line?.getBoundingClientRect(), usable = !!r && r.width >= 200, w = !usable ? vw - 24 : line && wideLine(line) ? Math.min(FORM_W, r!.width) : r!.width
  const left = !usable ? 12 : line && wideLine(line) ? r!.right - w : r!.left
  Object.assign(node.style, { left: `${Math.round(left)}px`, width: `${Math.round(w)}px`, right: 'auto', bottom: 'auto' })
  const top = Math.max(8, Math.min(r ? r.top : 8, vh - node.offsetHeight - 8))
  node.style.top = `${Math.round(top)}px`
}
