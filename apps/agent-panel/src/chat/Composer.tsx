// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from BrowserOS apps/app/screens/sidepanel/index/ChatInput.tsx @ a7e536e
// (Copyright 2025 BrowserOS, AGPL-3.0-or-later). Modified for Acira: plain CSS, queue-while-running, "/" skills,
// Esc leaves handling to the panel (the open menu first, then Esc twice stops), draft kept in the app store so it survives the approval card collapsing it.
// The message box (the founder's design of 21 Dec 2026): what is attached, the words, then ONE row: + · the AI's own logo · how far it may go · the one key (Send, or Stop while a task runs and the box is
// empty). Pressing +, the logo or the mode opens a sheet INSIDE the box, over the words, never a pop-up over the page. The words and the row are the same elements before, during and after a sheet
// (MOTION rule 4): a sheet is a sibling that comes and goes above them, so what is typed and where the caret is survive everything. The box itself (glass, height, morph) is Box.tsx.
import { useCloseOnQuestion } from '../ui/useCloseOnQuestion'
import { useMenuKeys } from '../ui/useMenuKeys'
import { IconButton, Item, SendKey } from '@browser/features/agent-ui/Parts'
import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from 'react'
import type { AttachmentRef, TabsListItem } from '../ipc/types'
import { disarmEsc, useEscArmed } from '../app/keyboard'
import { onComposerSheetRequest } from './sheetRequest'
import { clickWasPressed, pressActed } from '../ui/pressOpens'
import { siteOf, type ComposerTag, type SkillTag } from '../state/app'
import { Chip, PendingFiles } from './AttachmentChips'
import { typedEdit } from './typedInput'
import { markCoachSeen } from '../state/guide'
import { ATTACH_ACCEPT, ATTACH_HINT, type PendingFile } from './attachments'


import { tr, trRich } from '../ui/tr'
import { rectOf, type Rect, before, boxOf, closed, moves, opened, type Before } from '@browser/features/agent-ui/motion'
import { forgetSend, noteSend } from './sendFly'
import './composer.css'
import '../ui/motion/a-motion.css'
import { useOutsideDismiss } from '../ui/dismiss'
/** A skill in the "/" menu: one of My skills, or a ready-made task (`library`, with its card) that opens a form. */
export interface SkillItem { id: string; name: string; description?: string; library?: boolean; card?: unknown; /** "/teach": starts Teach by showing on the current tab. */ teach?: boolean }

export interface ComposerHandle {
  focus(): void
  toggleTabMention(): void
}

export interface ComposerProps {
  value: string
  onChange: (v: string) => void
  /** A run is active: Enter queues the message and the button becomes Stop when the draft is empty. */
  busy: boolean
  /** The permission card is open: typed text refines its rules (placeholder says so). */
  discussRules?: boolean
  stopping?: boolean
  disabled?: boolean
  /** An approval card is pinned above: the composer shrinks to one line (the draft is kept). */
  collapsed?: boolean
  /** `typed`: every character of the message came from the person's keyboard (see `typedOnly` below): the core reads such a message whole as their instruction, whatever its length. */
  onSubmit: (text: string, meta?: { typed?: true }) => void | Promise<void>
  onStop: () => void
  tabs: TabsListItem[]
  attached: AttachmentRef[]
  onToggleTab: (tab: TabsListItem) => void
  skills: SkillItem[]
  onPickSkill: (skill: SkillItem) => void
  tag?: ComposerTag
  skill?: SkillTag
  onClearTag: () => void
  onClearSkill: () => void
  onMentionOpenChange?: (open: boolean) => void
  /** Files waiting to be sent, and how to add (paperclip, paste) and remove them. Without these the paperclip is hidden. */
  files?: PendingFile[]
  onAddFiles?: (files: File[]) => void
  onRemoveFile?: (id: string) => void
  /** A file is being dragged over the panel. */
  dropping?: boolean
  /** The + sheet's last rows (memory, rules). */
  menuEnd?: ReactNode
  /** The buttons between + and the key, each with the sheet it opens: which AI, how far it may go. */
  aiButton?: (p: SheetButton) => ReactNode
  aiSheet?: (p: { onBack: () => void; onClose: () => void }) => ReactNode
  modeButton?: (p: SheetButton) => ReactNode
  modeSheet?: (p: { onDone: () => void }) => ReactNode
  /** UX audit (22 Dec 2026): 14.11's Rules button was one press; a right-click on + opens this chat's rules at once (the + sheet keeps its Rules row). */
  onRules?: () => void
  /** The page a task works on: a chip over the words and its sheet. */
  pageButton?: (p: SheetButton) => ReactNode
  pageSheet?: (p: { onBack: () => void }) => ReactNode
  /** What stands on top of the box while a task works (its progress), and at the end of the row (Take over). */
  top?: ReactNode
  rowEnd?: ReactNode
  /** Which sheet is open: the chat behind it dims and takes no press (Dock, Box). */
  onSheet?: (open: boolean) => void
  /** The chat has messages: the empty box asks for something else. */
  followUp?: boolean
  /** The status line above already has this run's Stop: one Stop per surface (UX-3), so the button stays Send/Queue. */
  stopElsewhere?: boolean
  /** Attached pages and tabs, shown inside the composer above the words (90 §2). */
  context?: ReactNode
  /** A card waits on the person: the words reply to Acira. */
  waiting?: boolean
  /** review CL-1 (23 Dec 2026): the live run is a schedule's: a message waits for it and then goes as the person's own task, and the empty box says so. */
  scheduled?: boolean
  /** The question is about paying: the field says that something can still be changed. */
  paying?: boolean
  /** CMP-2: the live run has taken no step yet (a plain question's answer is streaming): the words are a follow-up, not an addition to a task. */
  answering?: boolean
  /** R101 E6: the queue tray, tucked under the box's top edge (QueueTray). */
  queue?: ReactNode
  /** + menu rows before "Attach a file" (Attach a tab) and after "Use a ready-made task" (Teach by showing). */
  menuTop?: ReactNode
  menuMid?: ReactNode
  /** Premium pass: the chat, so the words can name its connected AI ("Ask Claude"). */
  chatId?: string
}

/** What opens inside the box. */
export type Sheet = 'plus' | 'mode' | 'ai' | 'page'
/** These two stand in the place of the words; the others above them. */
const whole = (s: Sheet | null): boolean => s === 'ai' || s === 'page'
/** A second press on the same spot this soon after the one that opened a sheet is the same double click, not a choice in it (the box needs 460 ms to open). */
const SAME_PRESS_MS = 600
/** The key of a sheet a press landed on: the first button of a [data-opens] slot (a chip's own remove × is not it). */
function sheetKey(t: EventTarget | null): { el: HTMLElement; which: Sheet } | null {
  const slot = t instanceof Element ? t.closest<HTMLElement>('[data-opens]') : null
  const el = slot?.querySelector<HTMLElement>('button')
  return slot && el && el.contains(t as Node) ? { el, which: slot.dataset.opens as Sheet } : null
}
export interface SheetButton { open: boolean; onToggle: (open?: boolean) => void }

interface Mention { kind: '@' | '/'; filter: string; start: number }

/** ATT-2: the host and the path of a tab (never the query), so three tabs of one site can be told apart. */
function siteAndPath(url: string): string | undefined {
  const host = siteOf(url)
  if (!host) return undefined
  try { const path = new URL(url).pathname.replace(/\/$/, ''); return path ? `${host}${path.length > 40 ? `${path.slice(0, 38)}...` : path}` : host } catch { return host }
}

export const Composer = forwardRef<ComposerHandle, ComposerProps>(function Composer(props, ref) {
  const { value, onChange, busy, discussRules, stopping, disabled, collapsed, onSubmit, onStop, tabs, attached, onToggleTab, skills, onPickSkill, tag, skill, onClearTag, onClearSkill, onMentionOpenChange, files = [], onAddFiles, onRemoveFile, dropping } = props
  const area = useRef<HTMLTextAreaElement>(null)
  const [mention, setMention] = useState<Mention | null>(null)
  const [pick, setPick] = useState(0)
  const [error, setError] = useState<string | undefined>()
  const picker = useRef<HTMLInputElement>(null)
  const [sheet, setSheetNow] = useState<Sheet | null>(null)
  const form = useRef<HTMLFormElement>(null)
  const main = useRef<HTMLDivElement>(null)
  const sheetNow = useRef<Sheet | null>(null)
  /** Every change of the sheet goes through here: what goes is copied before the change (agent-ui/motion.ts), focus goes back to the button that opened it when it closes. */
  const held = useRef<(Before & { from?: Rect }) | null>(null)
  const setSheet = useCallback((next: Sheet | null, focus = true) => {
    const was = sheetNow.current
    if (was === next) return
    const at = form.current
    const glass = boxOf(at)
    held.current = glass && moves() ? before(glass, [was && at?.querySelector<HTMLElement>(`[data-sheet="${was}"]`), whole(next) ? main.current : null].map(n => n || null)) : null
    // where it comes out of, measured now: a sheet that takes the whole box hides its own button
    const button = next && at?.querySelector(`[data-opens="${next}"] button`); if (held.current && button) held.current.from = rectOf(button)
    sheetNow.current = next
    setSheetNow(next)
    if (!next && was && focus) requestAnimationFrame(() => { const now = document.activeElement; if (!now || now === document.body || !document.contains(now) || at?.querySelector(`[data-sheet="${was}"]`)?.contains(now)) at?.querySelector<HTMLElement>(`[data-opens="${was}"] button`)?.focus({ preventScroll: true }) })
  }, [])
  useCloseOnQuestion(sheet !== null, () => setSheet(null)) // ASK7
  // STOP HIDDEN (C10): "Choose another AI" and the like open a sheet here, without pressing a key by script or stopping the task
  // security review (24 Dec): the focus moves into the sheet it opened, so the next Esc closes it (from outside the box an Esc could not reach it)
  useEffect(() => onComposerSheetRequest(next => {
    setSheet(next)
    requestAnimationFrame(() => form.current?.querySelector<HTMLElement>(`[data-sheet="${next}"] :is(button, [href], input, select, textarea, [tabindex]):not([disabled]):not([tabindex="-1"])`)?.focus({ preventScroll: true }))
  }), [setSheet])
  const escArmed = useEscArmed()

  useEffect(() => onMentionOpenChange?.(mention?.kind === '@'), [mention?.kind, onMentionOpenChange])

  // Auto-grow; the stylesheet caps it (200px beside a page, 36vh on the chat page: 98 §C.3) and the words scroll beyond that.
  useLayoutEffect(() => {
    const el = area.current
    if (!el) return
    // The new height is set at once; the box round it moves there (Box.tsx). 14.10: setting 'auto' takes the overflow away for a moment and the field jumps back to its top: the place is kept, and typing at the
    // end keeps the end in view.
    const top = el.scrollTop
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
    el.scrollTop = document.activeElement === el && el.selectionEnd === el.value.length ? el.scrollHeight : top
  }, [value, collapsed])
  // 14.10: a field whose WIDTH changes fits its words again (a reply typed under a decision, kept when the decision ended: the field went from the decision's row beside the plus to the
  // composer's full row and stayed two lines taller than its words, German at 320 px). Height only; nothing moves while a growth runs, the place in the words is kept.
  useEffect(() => {
    const el = area.current
    if (!el || typeof ResizeObserver === 'undefined') return
    let width = el.clientWidth
    const watch = new ResizeObserver(() => {
      if (el.clientWidth === width || el.clientWidth === 0) return // (put away while the AI is chosen: it has no width, and its words still fit when it is back)
      width = el.clientWidth
      const top = el.scrollTop
      el.style.height = 'auto'
      el.style.height = `${el.scrollHeight}px`
      el.scrollTop = top
    })
    watch.observe(el)
    return () => watch.disconnect()
  }, [])

  const items: Array<{ id: string; label: string; sub?: string; on: boolean }> = !mention ? [] : mention.kind === '@'
    ? tabs.filter(t => !t.claim && `${t.title} ${t.url}`.toLowerCase().includes(mention.filter.toLowerCase())).slice(0, 8)
        .map(t => ({ id: t.tabId, label: t.title || t.url, sub: siteAndPath(t.url), on: attached.some(a => a.tabId === t.tabId) }))
    : skills.filter(s => s.name.toLowerCase().includes(mention.filter.toLowerCase())).slice(0, 8).map(s => ({ id: s.id, label: s.name, sub: s.description, on: false }))

  const closeMention = useCallback((stripTrigger: boolean) => {
    setMention(m => {
      if (m && stripTrigger) {
        const next = value.slice(0, m.start) + value.slice(m.start + 1 + m.filter.length)
        onChange(next)
        requestAnimationFrame(() => { area.current?.focus(); area.current?.setSelectionRange(m.start, m.start) })
      }
      return null
    })
    setPick(0)
  }, [onChange, value])

  useImperativeHandle(ref, () => ({
    focus: () => area.current?.focus(),
    toggleTabMention: () => {
      setSheet(null, false) // ATT-1: the + sheet makes way for the list of tabs
      if (mention?.kind === '@') return closeMention(true)
      const el = area.current
      if (!el) return
      el.focus()
      const at = el.selectionStart ?? value.length
      onChange(`${value.slice(0, at)}@${value.slice(at)}`)
      setMention({ kind: '@', filter: '', start: at })
      requestAnimationFrame(() => el.setSelectionRange(at + 1, at + 1))
    },
  }), [closeMention, mention, onChange, setSheet, value])

  const handleChange = (next: string) => {
    const el = area.current
    const cursor = el?.selectionStart ?? next.length
    if (mention) {
      const after = next.slice(mention.start + 1)
      const space = after.search(/\s/)
      const filter = space === -1 ? after : after.slice(0, space)
      if (cursor <= mention.start || next[mention.start] !== mention.kind) setMention(null)
      else setMention({ ...mention, filter })
    } else {
      const ch = next[cursor - 1]
      const boundary = /(?:^|\s)$/.test(next.slice(0, cursor - 1))
      if (ch === '@' && boundary) setMention({ kind: '@', filter: '', start: cursor - 1 })
      else if (ch === '/' && cursor === 1 && skills.length > 0) setMention({ kind: '/', filter: '', start: 0 })
    }
    setPick(0)
    onChange(next)
  }

  const choose = (index: number) => {
    const it = items[index]
    if (!it || !mention) return
    if (mention.kind === '@') {
      const tab = tabs.find(t => t.tabId === it.id)
      if (tab) onToggleTab(tab)
      closeMention(true)
    } else {
      const skillItem = skills.find(s => s.id === it.id)
      onChange(value.slice(mention.start + 1 + mention.filter.length).trimStart())
      setMention(null)
      if (skillItem) onPickSkill(skillItem)
    }
  }

  // Agent review (17 Dec 2026, the founder's own 823-character task was read as a paste by its length alone): did the person TYPE this message? A structural fact, never read from the words: every edit
  // since the box was last empty was a keyboard / input-method / spell-check edit (no paste, no drop, no undo that can bring pasted text back), and nothing filled the box from outside (a restored draft,
  // a ready-made task, the @ and / pickers): the box holds exactly what the last such edit left. Anything else is not "typed" and the core reads the words by their length, as before.
  const typedValue = useRef('')
  const foreignInput = useRef(false)
  useEffect(() => { if (!value.trim()) { foreignInput.current = false; typedValue.current = value } }, [value])
  const noteInput = (next: string, ev: { inputType?: string; data?: string | null } | undefined) => {
    if (!typedEdit(value, next, ev) || value !== typedValue.current) foreignInput.current = true // not typing (chat/typedInput.ts), or the box held words no tracked edit put there
    typedValue.current = next
    if (!next.trim()) foreignInput.current = false
  }
  const typedOnly = () => !foreignInput.current && typedValue.current === value

  const submit = async () => {
    const text = value.trim()
    if (!text || disabled) return
    setError(undefined)
    setSheet(null, false)
    noteSend(area.current, props.chatId ?? '', text)
    try {
      await (typedOnly() ? onSubmit(text, { typed: true }) : onSubmit(text))
    } catch (e) {
      forgetSend()
      setError(e instanceof Error ? e.message : tr("pn.chat.Composer.couldNotSendThat"))
    }
  }

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (mention) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setPick(p => Math.min(p + 1, Math.max(items.length - 1, 0))); return }
      if (e.key === 'ArrowUp') { e.preventDefault(); setPick(p => Math.max(p - 1, 0)); return }
      if (e.key === 'Enter' && !e.shiftKey && items.length > 0) { e.preventDefault(); choose(pick); return }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeMention(mention.kind === '@'); return }
      if (e.key === 'Tab') { e.preventDefault(); closeMention(mention.kind === '@'); return }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      void submit()
    }
  }

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    if (e.clipboardData?.getData('text')) foreignInput.current = true // agent review: pasted words are material, never "typed" (the input event says so too)
    const pasted = Array.from(e.clipboardData?.files ?? [])
    if (pasted.length === 0 || !onAddFiles) return
    e.preventDefault()
    onAddFiles(pasted)
  }

  const draftEmpty = !value.trim()
  // U2-10: ONE glyph in the send slot: Stop while the box is empty, Send / Queue once there are words (Stop stays on Esc Esc, the status line, the pill and the menus)
  const showStop = busy && draftEmpty && !props.stopElsewhere
  const keepStop = busy && !props.stopElsewhere && whole(sheet)

  // the empty chat's "Type / for all ready-made tasks" goes away after the first use of /
  useEffect(() => { if (mention?.kind === '/') markCoachSeen('slash-hint') }, [mention?.kind])
  // The + sheet's rows stay mounted (hidden until + opens it), so a row that reads its state first (memory) is there in the sheet's first frame.
  const plusSheet = useRef<HTMLDivElement>(null)
  useMenuKeys(plusSheet, sheet === 'plus') // the first row takes the keyboard, Up / Down walk
  const modeSheet = useRef<HTMLDivElement>(null)
  useMenuKeys(modeSheet, sheet === 'mode')
  // 25 Dec 2026 (audit A1-07): "Your AI" takes the keyboard: opened with a key, on the model in use; opened with the pointer, itself, so that no row wears the ring. The arrows walk its rows, Tab stays in the box while it is open (Stop, when it stands under it, is one of its stops)
  const aiSheet = useRef<HTMLDivElement>(null), keyed = useRef(false)
  useEffect(() => {
    if (sheet !== 'ai') return
    const id = requestAnimationFrame(() => { const at = aiSheet.current; if (at && !at.contains(document.activeElement)) (keyed.current ? ['.au-models__list [aria-checked="true"]', '.au-three__pick[aria-checked="true"]', '.au-ring__ai[aria-checked="true"]'].map(s => at.querySelector<HTMLElement>(s)).find(Boolean) : at)?.focus({ preventScroll: true }) })
    return () => cancelAnimationFrame(id)
  }, [sheet])
  const aiKeys = (e: KeyboardEvent<HTMLElement>) => {
    const tab = e.key === 'Tab', step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
    if (sheet !== 'ai' || (!tab && !step) || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return // the list of models and the row of AIs have walked by themselves already (AiPicker.tsx)
    const all = [...e.currentTarget.querySelectorAll<HTMLElement>('button, input, a[href], [tabindex]')].filter(n => n.tabIndex >= 0 && !(n as HTMLButtonElement).disabled && !n.closest('[hidden], [inert], [data-away]')), on = all.indexOf(document.activeElement as HTMLElement)
    if (step) { const next = on < 0 ? all.find(n => n.matches('[aria-checked="true"]')) ?? all[0] : all[on + step]; e.preventDefault(); next?.focus(); return }
    if (all.length === 0 || (e.shiftKey ? on > 0 : on >= 0 && on < all.length - 1)) return
    e.preventDefault(); all[e.shiftKey ? all.length - 1 : 0]!.focus()
  }
  // 25 Dec 2026 (audit A1-09, A2-05): a sheet that takes the whole box puts a row where its key was, right under the pointer that opened it: the second press of a double click threw the person into Settings. A second press on that very
  // spot while the sheet still comes closes it, as it does on the two other keys; and no row is lit before the pointer has moved.
  const openedBy = useRef<{ x: number; y: number; at: number } | null>(null), again = useRef(0)
  const stillThere = (e: { clientX: number; clientY: number }) => !!openedBy.current && Math.hypot(e.clientX - openedBy.current.x, e.clientY - openedBy.current.y) < 3
  useLayoutEffect(() => {
    const at = whole(sheet) && openedBy.current ? form.current?.querySelector<HTMLElement>(`[data-sheet="${sheet}"]`) : null
    if (!at) { openedBy.current = null; return }
    at.dataset.still = ''
    const moved = (e: globalThis.PointerEvent) => { if (stillThere(e)) return; delete at.dataset.still; openedBy.current = null; window.removeEventListener('pointermove', moved, true) }
    window.addEventListener('pointermove', moved, true)
    return () => window.removeEventListener('pointermove', moved, true)
  }, [sheet])
  const pressed = (e: PointerEvent<HTMLElement>) => {
    keyed.current = false
    if (whole(sheet) && e.button === 0 && stillThere(e) && e.timeStamp - openedBy.current!.at < SAME_PRESS_MS) { e.preventDefault(); e.stopPropagation(); openedBy.current = null; again.current = e.timeStamp; setSheet(null); return }
    const key = sheetKey(e.target); if (!key || !pressActed(key.el, e)) return
    openedBy.current = { x: e.clientX, y: e.clientY, at: e.timeStamp }; button(key.which).onToggle() // LAG-CHAT: a sheet key opens on the press (ui/pressOpens.ts)
  }
  const clicked = (e: MouseEvent<HTMLElement>) => {
    if (again.current && e.detail > 0 && e.timeStamp - again.current < SAME_PRESS_MS) { again.current = 0; e.preventDefault(); e.stopPropagation(); return } // the click of the press that closed it
    const key = sheetKey(e.target); if (key && clickWasPressed(key.el, e)) e.stopPropagation() // the click after that press does nothing more
  }
  const onSheet = props.onSheet
  const shown = useRef<Sheet | null>(null)
  const listed = !!mention && (items.length > 0 || mention.kind === '@')
  useLayoutEffect(() => {
    onSheet?.(sheet !== null || listed)
    const was = shown.current, kept = held.current, glass = boxOf(form.current); shown.current = sheet; held.current = null
    if (!kept || !glass || was === sheet) return
    const at = form.current, opener = (which: Sheet | null) => at?.querySelector<HTMLElement>(`[data-opens="${which}"] button`), back = whole(was) ? main.current : null
    if (sheet) opened(glass, kept, whole(sheet) ? kept.from : opener(sheet), [at?.querySelector<HTMLElement>(`[data-sheet="${sheet}"]`), back]); else closed(glass, kept, opener(was), [back])
  }, [sheet, onSheet, listed])
  // the list of @ or / comes out of the words being typed, and goes back into them
  const list = useRef<HTMLUListElement | null>(null)
  const mentions = useCallback((n: HTMLUListElement | null) => {
    const glass = boxOf(n ?? list.current), old = list.current; list.current = n
    if (!glass || !moves()) return
    if (n) opened(glass, before(glass, []), area.current, [n]); else if (old) { const kept = before(glass, [old]); requestAnimationFrame(() => closed(glass, kept, area.current, [])) }
  }, [])
  // Esc closes the sheet (one step in, the sheet takes Esc itself and goes back); so does a press outside the box, on the dimmed chat
  useEffect(() => {
    if (!sheet) return
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape' || document.querySelector('.ap-pop[data-popover-open]')) return
      const inner = form.current?.querySelector('[data-escape-back]')
      if (inner?.contains(document.activeElement)) return
      e.stopPropagation(); e.preventDefault(); disarmEsc(); setSheet(null) // STOP HIDDEN: the Esc that closes a sheet is never one of the two that stop a task
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [sheet, setSheet])
  // B15: a press outside the box closes the sheet (a mouse at its press, a touch or a pen only when it ends as a tap: it may be the start of a scroll)
  useOutsideDismiss(!!sheet, null, () => setSheet(null, false), { keep: '.au-box, .ap-pop' })
  // a question took the box: a sheet that was open is gone, and so is a list of tabs
  useEffect(() => { if (collapsed) setSheet(null, false) }, [collapsed, setSheet])
  const hasPage = !!props.pageSheet
  useEffect(() => { if (!hasPage && sheetNow.current === 'page') setSheet(null, false) }, [hasPage, setSheet])
  const button = (which: Sheet): SheetButton => ({ open: sheet === which, onToggle: open => setSheet(open === undefined ? (sheetNow.current === which ? null : which) : open ? which : null) })
  const plus = button('plus')
  // the hint says what a message does right now, in a few words; under a decision it names the AI (one wording with the card's own button)
  const placeholder = disabled ? tr("pn.chat.Composer.connectAModelToStart") : discussRules && !tag ? tr("pn.keys.changePlan") : props.paying && props.waiting ? tr("pn.ac.orChange") : props.waiting ? tr('pn.ac.orInstead') /* 22 Dec 2026 (the drawing): the box's line under a question, in the panel's own voice */ : busy && props.scheduled ? tr('pn.keys.clarity.scheduledWorking') : busy ? tr("pn.keys.addSomething") : tag ? tr("pn.chat.Composer.sayWhatToChangeAbout") : files.length > 0 ? tr("pn.chat.Composer.sayWhatToDoWith") : props.followUp ? tr("pn.keys.askElse") : tr("pn.keys.ask")

  return (
    <form ref={form} className="ap-composer" data-collapsed={collapsed || undefined} data-dropping={dropping || undefined} onSubmit={e => { e.preventDefault(); void submit() }} onKeyDownCapture={() => { keyed.current = true }} onKeyDown={aiKeys}
      onPointerDownCapture={pressed} onClickCapture={clicked}>
      {/* what opens in the box, above the words */}
      <div ref={plusSheet} className="au-sheet" data-sheet="plus" hidden={sheet !== 'plus'} role="group" aria-label={tr("pn.chat.Composer.messageOptions")} onClickCapture={e => { if ((e.target as Element).closest('[data-tab-mention-trigger], [data-closes-menu]')) setTimeout(() => setSheet(null, false), 0) }}>
        {props.menuTop}
        {onAddFiles && (
          <>
            <Item icon="file" className="ap-attach" aria-label={tr("pn.chat.Composer.attachFiles")} title={tr("pn.chat.Composer.attach", { ATTACH_HINT: ATTACH_HINT })} disabled={disabled} onClick={() => { setSheet(null); picker.current?.click() }}>{tr("pn.keys.addFile")}</Item>
            <input ref={picker} type="file" multiple hidden tabIndex={-1} accept={ATTACH_ACCEPT} aria-label={tr("pn.chat.Composer.chooseFilesToAttach")} aria-hidden="true" data-testid="file-input" onChange={e => { const picked = Array.from(e.target.files ?? []); e.target.value = ''; if (picked.length > 0) onAddFiles(picked) }} />
          </>
        )}
        {skills.length > 0 && <Item icon="receipt" value="/" onClick={() => { setSheet(null, false); handleChange(`${value}${value && !/\s$/.test(value) ? ' ' : ''}/`); area.current?.focus() }}>{tr("pn.skills.SkillsGallery.readyMadeTasks")}</Item>}
        {props.menuMid}
        {props.menuEnd}
      </div>
      {sheet === 'mode' && <div ref={modeSheet} className="au-sheet" data-sheet="mode">{props.modeSheet?.({ onDone: () => setSheet(null) })}</div>}
      {sheet === 'ai' && <div ref={aiSheet} tabIndex={-1} data-sheet="ai" data-keep={keepStop || undefined}>{props.aiSheet?.({ onBack: () => setSheet(null), onClose: () => setSheet(null) })}</div>}
      {sheet === 'page' && <div data-sheet="page">{props.pageSheet?.({ onBack: () => setSheet(null) })}</div>}
      {mention && listed && (
        <ul ref={mentions} className="ap-mention au-sheet au-sheet--list" role="listbox" aria-label={mention.kind === '@' ? tr("pn.chat.Composer.attachATab") : tr("aciraSettings.skills")}>
          {/* ATT-1: the picker never opens empty and silent: it says there is nothing to attach (a New Tab and Acira's own pages are never offered) */}
          {items.length === 0 && <li role="presentation" className="ap-mention__none">{mention.filter ? tr("pn.chat.Composer.noOpenTabMatchesThat") : tr("pn.chat.Composer.noOtherPageIsOpen")}</li>}
          {items.map((it, i) => (
            <li key={it.id} role="option" aria-selected={i === pick} data-active={i === pick || undefined}>
              <Item data-cursor={i === pick ? '' : undefined} onMouseDown={e => e.preventDefault()} onClick={() => choose(i)} icon={mention.kind === '@' ? 'tab' : 'receipt'} note={it.sub && <span className="ap-mention__sub">{it.sub}</span>} value={it.on ? tr("pn.chat.Composer.alreadyAttached") : undefined}><span className="ap-mention__label">{it.label}</span></Item>
            </li>
          ))}
        </ul>
      )}
      {/* the words and their row: never mounted again. Order in the DOM is the visual order, so Tab walks it top to bottom. */}
      <div ref={main} className="ap-composer__main" hidden={whole(sheet)}>
        {props.top}
        {props.queue}
        {dropping && <p className="ap-composer__drop" role="status">{trRich("pn.chat.Composer.dropToAttach", { ATTACH_HINT: ATTACH_HINT })}</p>}
        <div className="ap-composer__context au-chips">
          {props.pageButton && <span className="ap-composer__opens" data-opens="page">{props.pageButton(button('page'))}</span>}
          {props.context}
          {tag && <Chip onRemove={onClearTag} removeLabel={tr("pn.chat.Composer.removeRuleTag")}>{trRich("pn.chat.Composer.rule", { label: tag.label, button: '' })}</Chip>}
          {skill && <Chip onRemove={onClearSkill} removeLabel={tr("pn.chat.Composer.removeSkill")}>{trRich("pn.chat.Composer.skill", { name: skill.name, button: '' })}</Chip>}
          {onRemoveFile && <PendingFiles files={files} onRemove={onRemoveFile} />}
        </div>
        <textarea
          ref={area}
          className="ap-composer__input au-field"
          dir="auto"
          value={value}
          rows={1}
          disabled={disabled}
          placeholder={placeholder}
          aria-label={tr("pn.chat.Composer.messageToAcira")}
          onChange={e => { noteInput(e.target.value, e.nativeEvent as InputEvent); handleChange(e.target.value) }}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
        />
        <div className="au-row ap-composer__row" data-busy={props.rowEnd ? "" : undefined}>
          <span className="ap-composer__opens" data-opens="plus"><IconButton icon="plus" className="ap-plus__btn" aria-label={tr("pn.chat.Composer.addFilesTabsOrChange")} title={tr("pn.chat.Composer.attachFilesAndTabsReady")} aria-expanded={plus.open} onClick={() => plus.onToggle()} onContextMenu={props.onRules ? e => { e.preventDefault(); props.onRules!() } : undefined} /></span>
          <span className="ap-composer__opens" data-opens="ai">{props.aiButton?.(button('ai'))}</span>
          <span className="ap-composer__opens" data-opens="mode">{props.modeButton?.(button('mode'))}</span>
          <span className="au-row__gap" />
          {!keepStop && props.rowEnd}
          {escArmed && <span className="ap-composer__hint" role="status">{tr("pn.chat.Composer.pressEscAgainToStop")}</span>}
          {/* RULED 12 Dec 2026 by the founder: Stop is never absent while a task runs or waits; with a draft, Send takes the key's place and Stop stays beside it, flat */}
          {!showStop && busy && !props.stopElsewhere && <IconButton icon="stop" className="ap-stop" onClick={onStop} disabled={stopping} aria-label={tr("app.stop")} title={tr("agent.tip.stop")} />}
          {/* ONE key that changes (Send <-> Stop): the same node, the same place; its type, name and handler follow the state at once. Talk gets the same place (mode 'talk') when it is built. */}
          <SendKey mode={showStop ? 'stop' : 'send'} type={showStop ? 'button' : 'submit'} onClick={showStop ? onStop : undefined}
            disabled={showStop ? stopping : (disabled || draftEmpty)}
            aria-label={showStop ? tr("app.stop") : busy ? tr("pn.chat.Composer.queueMessage") : tr("report.send")}
            title={showStop ? tr("agent.tip.stop") : discussRules && !tag ? tr("pn.chat.Composer.changeTheRulesEnter") : busy ? tr("pn.chat.Composer.queueMessageEnter") : tr("pn.chat.Composer.sendEnter")} />
        </div>
        {error && <p className="ap-composer__error" role="alert">{error}</p>}
      </div>
      {/* STOP HIDDEN (ruled 12 Dec 2026: Stop is never absent while a task runs): a sheet that takes the whole box ("Your AI", "This page") keeps the row's end, Take over and Stop, under it */}
      {keepStop && (
        <div className="au-row ap-composer__row ap-composer__keep" data-busy={props.rowEnd ? '' : undefined}>
          <span className="au-row__gap" />
          {props.rowEnd}
          {escArmed && <span className="ap-composer__hint" role="status">{tr("pn.chat.Composer.pressEscAgainToStop")}</span>}
          <SendKey mode="stop" type="button" onClick={onStop} disabled={stopping} aria-label={tr("app.stop")} title={tr("agent.tip.stop")} />
        </div>
      )}
    </form>
  )
})
