// SPDX-License-Identifier: AGPL-3.0-only
// PENCIL2 (the real-AI tester, live62 / REAL52: pencil, new words, Enter about 1.2 s after the card came: the words were lost and the OLD task ran). The plan card's pencil edit belongs to the RUN, not to the card id:
// every revision of the open card (the model's own check of the sites arrives a moment after the engine's first card) is a NEW card with a new id, the old one becomes 'superseded' and draws nothing, and an edit that lived in
// that card's component went with it: the field, the words and the focus, without a trace. Here the edit lives in a small store keyed by run. Whichever card of the run is on screen draws the field, with the person's words, their
// cursor and the focus; a save counts for the run (a revision that arrives after it is not a card to run); a run with an open field or an unsent save cannot be started from any card of it.
// The key guard below keeps a key press that started in the field out of every other element (its repeats, its key-up) and keeps Enter / Space off the card's buttons while the field is open or was a moment ago.
import { createStore, useStore } from '../state/store'

export interface TitleEdit {
  /** the field is open (the person is typing the task's words) */
  open: boolean
  /** the words in the field */
  draft: string
  /** the words the field was opened with (a save that changes nothing does nothing) */
  from: string
  selStart: number
  selEnd: number
  /** the field has the focus (false after the person clicked elsewhere: a card drawn later does not take it back) */
  focused: boolean
  /** the edit of the original message loses something (a file the core did not keep): said under the field */
  lost: boolean
  /** the words were sent as the new task: this run's proposal is over, nothing on any card of it can run, edit or leave it again */
  saved: boolean
  /** the save did not go through (the old run did not end): the field is back with the words, and says so */
  failed: boolean
  /** agent review (17 Dec 2026): every edit in the field was the person typing (chat/typedInput.ts): no paste, drop or outside fill since it opened with the task's own words */
  typedOnly: boolean
}

const store = createStore<Record<string, TitleEdit>>({})
/** When a key was last pressed, released or the field was last opened or closed (for the guard below). */
let lastFieldAt = 0
/** How long after the field's last key or close the card's buttons stay out of reach of Enter and Space. */
export const FIELD_KEYS_QUIET_MS = 900

export const titleEditOf = (runId: string): TitleEdit | undefined => store.get()[runId]
export const useTitleEdit = (runId: string): TitleEdit | undefined => useStore(store, s => s[runId])
/** The run has an open field or a save in flight: nothing on any of its cards may start it. */
/** The runs that have a field open now. */
const openEditRuns = (): string[] => Object.entries(store.get()).filter(([, e]) => e.open).map(([id]) => id)
export const runEditBusy = (runId: string): boolean => { const e = store.get()[runId]; return !!e && (e.open || e.saved) }

const put = (runId: string, next: TitleEdit | undefined): void => {
  store.set(s => {
    const rest = { ...s }
    if (next) rest[runId] = next
    else delete rest[runId]
    return rest
  })
}

export function openTitleEdit(runId: string, from: string, lost: boolean): void {
  installFieldKeys()
  lastFieldAt = Date.now()
  put(runId, { open: true, draft: from, from, selStart: from.length, selEnd: from.length, focused: true, lost, saved: false, failed: false, typedOnly: true })
}
export function patchTitleEdit(runId: string, patch: Partial<Pick<TitleEdit, 'draft' | 'selStart' | 'selEnd' | 'focused' | 'typedOnly'>>): void {
  const e = store.get()[runId]
  if (!e || !e.open) return
  lastFieldAt = Date.now()
  if ((Object.keys(patch) as (keyof typeof patch)[]).every(k => e[k] === patch[k])) return
  put(runId, { ...e, ...patch })
}
/** The field is closed without a send (Esc, Not now, an unchanged or emptied save, the card's end). */
export function closeTitleEdit(runId: string): void {
  const e = store.get()[runId]
  if (!e) return
  lastFieldAt = Date.now()
  if (e.saved) put(runId, { ...e, open: false })
  else put(runId, undefined)
}
/** The words are being sent as the new task: from here no card of this run can be run, edited or left. */
export function markTitleSaved(runId: string): void {
  const e = store.get()[runId]
  if (!e) return
  lastFieldAt = Date.now()
  put(runId, { ...e, open: false, saved: true, failed: false })
}
/** The send did not go through: the field comes back, on whichever card of the run is shown, with the words the person wrote. */
export function reopenTitleEdit(runId: string, words: string, failed: boolean): void {
  installFieldKeys()
  lastFieldAt = Date.now()
  const e = store.get()[runId]
  put(runId, { open: true, draft: words, from: e?.from ?? words, selStart: words.length, selEnd: words.length, focused: true, lost: e?.lost ?? false, saved: false, failed, typedOnly: e?.typedOnly ?? false })
}
/** The cards of a run that are on screen (an older revision stays mounted and draws nothing). The edit ends with the last of them (the thread went away); a revision never gets there: its successor is mounted beside it. */
const mounted = new Map<string, number>()
export function attachTitleEdit(runId: string): () => void {
  mounted.set(runId, (mounted.get(runId) ?? 0) + 1)
  return () => {
    const n = (mounted.get(runId) ?? 1) - 1
    if (n > 0) { mounted.set(runId, n); return }
    mounted.delete(runId)
    closeTitleEdit(runId)
  }
}
export function resetTitleEditsForTests(): void { store.set({}); mounted.clear(); lastFieldAt = 0; startedIn.clear() }

/** Is the field open anywhere, or was a key pressed in it or was it closed within the last moment. */
const fieldQuiet = (): boolean => Object.values(store.get()).some(e => e.open) || Date.now() - lastFieldAt < FIELD_KEYS_QUIET_MS

// ── the key guard ──
const FIELD = '.au-plan textarea.au-plan__input'
const startedIn = new Set<string>()
let installed = false
const inField = (t: EventTarget | null): boolean => t instanceof Element && t.closest(FIELD) !== null
const onRun = (t: EventTarget | null): boolean => t instanceof Element && t.closest('[data-pc-run]') !== null
const keyOf = (e: KeyboardEvent): string => e.code || e.key
const swallow = (e: Event): void => { e.preventDefault(); e.stopImmediatePropagation() }

/**
 * A key press belongs to the element where it started. A press that began in the field never goes on in another element: its repeats (a held Enter) and its key-up are swallowed there, whatever took the focus when the
 * field went away (a revision of the card, the save). Enter and Space never reach RUN while the field is open or within a moment of its last key or close: Run is never pressed by a key the person meant for
 * the words. A mouse click, and a key press a moment later, are untouched.
 */
export function installFieldKeys(): void {
  if (installed || typeof window === 'undefined') return
  installed = true
  window.addEventListener('keydown', e => {
    const k = keyOf(e)
    if (inField(e.target)) { startedIn.add(k); lastFieldAt = Date.now(); return }
    // REAL53: Esc closes an open field wherever the focus is (the person clicked elsewhere and the field stayed open with their words); that Esc is not also the first press of Esc-to-stop
    if (e.key === 'Escape' && !e.isComposing) { const open = openEditRuns(); if (open.length > 0) { for (const id of open) closeTitleEdit(id); swallow(e); return } }
    if (startedIn.has(k)) {
      if (e.repeat) { swallow(e); return }
      startedIn.delete(k) // a new press: the earlier one ended without a key-up we saw
    }
    if ((e.key === 'Enter' || e.key === ' ') && onRun(e.target) && fieldQuiet()) swallow(e)
  }, true)
  window.addEventListener('keyup', e => {
    const k = keyOf(e)
    if (startedIn.has(k)) {
      startedIn.delete(k)
      lastFieldAt = Date.now()
      if (!inField(e.target)) swallow(e)
      return
    }
    if ((e.key === 'Enter' || e.key === ' ') && onRun(e.target) && fieldQuiet()) swallow(e)
  }, true)
  window.addEventListener('blur', () => startedIn.clear())
}
