// SPDX-License-Identifier: AGPL-3.0-only
// Keyboard map (11-ux section 10; audit 99 STP-1). Esc NEVER approves anything: no approval code path listens for Esc.
// Esc is the key people press to close menus, so it closes what is open FIRST and does nothing else. With nothing open it stops
// the running task only on the second press within ESC_ARM_MS ("Press Esc again to stop", shown in the composer row), and the
// setting "Esc stops the task" (Press once / Press twice / Off) changes only that. The composer's Stop button, the pill's Stop and
// Mod+Shift+. always stop at once. Popovers, menus and the screenshot viewer consume Esc in the capture phase before this runs.
import { getBehaviour } from '../features/behaviour/useBehaviour'
import { useStore, createStore } from '../state/store'
import { stopAllChats, stopChat } from '../chat/useAgentChat'
import { appStore, closeActivity, closeHelper, closeReplay, closeSettings } from '../state/app'
import { activeRunOfChat, isTerminal, runsStore } from '../state/runs'

/** Timing values of audit 99 (one block, easy to change). */
export const ESC_ARM_MS = 2000 // the second Esc must come within this
export const STOP_TOAST_MS = 6000 // "Task stopped · Resume" stays this long

/** The agent setting "Esc stops the task" (Settings > Acira > Behaviour, SET-1; B8's key). Absent or unknown reads as Press twice. */
export const ESC_SETTING_KEY = 'behaviour.escStops'
export type EscMode = 'once' | 'twice' | 'off'
export function escMode(): EscMode {
  return getBehaviour(ESC_SETTING_KEY)
}

/** When set, a second Esc before this time stops the task (the composer row shows the hint while it is set). */
const armed = createStore<number | null>(null)
let armTimer: ReturnType<typeof setTimeout> | undefined
function disarm(): void {
  if (armTimer) clearTimeout(armTimer)
  armTimer = undefined
  armed.set(null)
}
function arm(): void {
  disarm()
  armed.set(Date.now() + ESC_ARM_MS)
  armTimer = setTimeout(disarm, ESC_ARM_MS)
}
/** True for ESC_ARM_MS after the first Esc of a running task: the composer says "Press Esc again to stop". */
export function useEscArmed(): boolean {
  return useStore(armed, v => v !== null)
}
export function resetEscForTests(): void { disarm() }
/** STOP HIDDEN: an Esc that closed something (a sheet of the box) is not the first of the two that stop a task. */
export function disarmEsc(): void { disarm() }

/** Anything that is a menu, popover or list the person opened: Esc closes it and nothing else. Most close themselves in the capture
 *  phase; this is the net for one that does not, so a stray Esc can never stop a task. */
/** a menu that plays its leave is inert: it is no longer open, so Esc goes on to arm Stop (STOP HIDDEN, A1: it swallowed Esc for ~0.7 s) */
const OPEN_LAYER = '[data-popover-open], .ap-hmore__menu[data-open]:not([inert]), .ap-composer [data-sheet]:not([hidden]), .ap-chatrow__menu[data-open], .rl-menu[data-open], .ap-ctxmenu, .ap-mention, .ac[data-sheet]' /* a question's own sheet ("Why am I asked?", "For how long?"): Esc closes it, never arms Stop */
function closeOpenLayer(): boolean {
  // a question's own sheet ("Why am I asked?", "For how long?") goes back to the question, wherever the focus is (14.11 closed its pop-over the same way)
  const back = document.querySelector<HTMLElement>('.ac[data-sheet] [data-back]')
  if (back) { back.click(); return true }
  const trigger = document.querySelector<HTMLElement>('[aria-haspopup][aria-expanded="true"]')
  if (trigger) { trigger.click(); trigger.focus({ preventScroll: true }); return true }
  return document.querySelector(OPEN_LAYER) !== null
}

/** An inline editor (a card's text field, a rename box, a search field) has focus: Esc leaves it for the composer and does nothing else. */
function leaveEditor(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const editing = target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)
  if (!editing || target.classList.contains('ap-composer__input')) return false
  target.blur()
  document.querySelector<HTMLTextAreaElement>('.ap-composer__input')?.focus({ preventScroll: true })
  return true
}

/** A card in the chat is waiting for the person's answer (the question card and its sheets). */
const ASKING_CARD = '.ap-ask[data-asking]:not([data-notice]), .ap-ask[data-asking][data-notice="handover"], [data-testid="confirm-actions"], .au-plan__view[data-changing]'
function cardAsks(): boolean { return !!document.querySelector(ASKING_CARD) }
/** Esc leaves the card: focus goes back to the message box; with focus elsewhere nothing happens. */
function leaveCard(): void {
  const at = document.activeElement
  if (at instanceof HTMLElement && at.closest(ASKING_CARD)) { at.blur(); document.querySelector<HTMLTextAreaElement>('.ap-composer__input')?.focus({ preventScroll: true }) }
}

export function handleKeyDown(e: KeyboardEvent): void {
  const s = appStore.get()
  if (e.key === 'Escape') {
    if (e.defaultPrevented) { disarm(); return }
    if (closeOpenLayer() || leaveEditor(e.target)) { e.preventDefault(); disarm(); return }
    // a sheet over the chat (replay, activity, Settings) is something the person opened: it closes first
    if (s.viewHelper) { closeHelper(); return } // PAR-U3: a helper's transcript is a sheet the person opened: Esc is its Back, never the Stop of the whole task
    if (s.replayRunId) { closeReplay(); return }
    if (s.activityRunId) { closeActivity(); return }
    // BUILD 36 (the question card): while a card asks (a question, a confirm, a plan), Esc is the person leaving the card and nothing more: it never arms Stop and a second one never stops the task
    // (it stopped it by surprise: the first Esc armed, the second stopped). Stop stays on its key and on the composer's "Press Esc again to stop" line when no card is open.
    if (cardAsks()) { e.preventDefault(); disarm(); leaveCard(); return }
    const run = activeRunOfChat(runsStore.get(), s.chatId)
    if (run && !isTerminal(run.state) && run.state !== 'stopping') {
      const mode = escMode()
      if (mode === 'off') return
      e.preventDefault()
      if (e.repeat) return // holding the key down is not a second press
      if (mode === 'once' || (armed.get() ?? 0) > Date.now()) { disarm(); void stopChat(s.chatId); return }
      arm()
    } else if (s.view === 'settings') closeSettings()
    return
  }
  // Mod+/ or ? (outside a text field) lists the shortcuts.
  const typing = e.target instanceof HTMLElement && (e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName))
  if (((e.ctrlKey || e.metaKey) && e.key === '/') || (e.key === '?' && !typing && !e.ctrlKey && !e.metaKey)) {
    e.preventDefault()
    appStore.set(x => ({ ...x, shortcutsOpen: !x.shortcutsOpen }))
    return
  }
  // Mod+Shift+. stops every task.
  if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === '.' || e.key === '>' || e.code === 'Period')) {
    e.preventDefault()
    void stopAllChats()
  }
}

export function installKeyboard(target: Window = window): () => void {
  target.addEventListener('keydown', handleKeyDown)
  return () => target.removeEventListener('keydown', handleKeyDown)
}
