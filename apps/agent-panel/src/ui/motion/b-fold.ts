// SPDX-License-Identifier: AGPL-3.0-only
// MOTION-B row 6: after the person answers, the approval card folds into the record of the step it answered (Allow: the step's log row; Deny: one quiet line,
// the same record). This is DECORATION on a state that already changed: the card is only drawn here once main reported approval.resolved (the answer was sent
// and recorded long before), the real card is already gone, and what moves is an inert picture of it (aria-hidden, inert, no pointer, no ids, no test ids).
//   - nothing here sends, waits for, or delays a decision, a Stop or a key; the same events happen in the same order with motion on or off;
//   - the picture is never made when another question is waiting (that card shows at once), and is removed the moment one arrives or the run ends (Stop);
//   - it never takes focus; focus goes where it goes today (approvals/focus.ts);
//   - when the record row is not there (yet) the picture only fades: no jump across the panel;
//   - the screenshot fades first, then the buttons, then the box folds on the browser's own island.collapse spring (springs.ts / motionTokens.ts: the browser's
//     Premium / Fast / Off setting scales it; Off and reduced motion draw nothing).
import { springEasing } from '@browser/ui/springs'
import { motionAllowed, motionScale } from '../usePresence'
import { appStore } from '../../state/app'
import { isTerminal, pendingApprovalIds, runsStore, type ApprovalView, type RunView } from '../../state/runs'
import './b-fold.css'

let forced: boolean | undefined
/** Tests only: play the fold in jsdom (which cannot animate) or forbid it. */
export function setFoldForTests(on: boolean | undefined): void { forced = on }
const allowed = (): boolean => forced ?? (motionAllowed() && motionScale() > 0)
/** The same test for the other MOTION-B pieces (the screenshot's large view). */
export const foldAllowed = allowed

/** island.collapse (S class, 0.21 s, no bounce) from the browser's token table, stretched by the browser's motion setting. */
const COLLAPSE = { duration: .21, bounce: 0 }
/** The longest the picture may stay, whatever the animation does. */
export const FOLD_CAP_MS = 400

const findApproval = (id: string): { run: RunView; view: ApprovalView } | undefined => {
  for (const run of Object.values(runsStore.get().runs)) { const view = run.approvals[id]; if (view) return { run, view } }
  return undefined
}
const waitingIn = (chatId: string): boolean => Object.values(runsStore.get().runs).some(r => r.chatId === chatId && !isTerminal(r.state) && pendingApprovalIds(r).length > 0)

/** The slot of the card as a picture: no ids (nothing duplicates an aria reference), no test ids, nothing focusable or answerable. */
function pictureOf(slot: HTMLElement): HTMLElement {
  const ghost = slot.cloneNode(true) as HTMLElement
  for (const el of [ghost, ...Array.from(ghost.querySelectorAll<HTMLElement>('*'))]) {
    el.removeAttribute('id'); el.removeAttribute('data-testid'); el.removeAttribute('data-approval-id'); el.removeAttribute('data-coach'); el.removeAttribute('data-waiting')
    el.removeAttribute('tabindex'); el.removeAttribute('role'); el.removeAttribute('aria-labelledby'); el.removeAttribute('aria-describedby')
    if (el instanceof HTMLButtonElement || el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) el.disabled = true
  }
  ghost.setAttribute('inert', ''); ghost.setAttribute('aria-hidden', 'true'); ghost.className = `${ghost.className} b-fold-ghost`.trim()
  ghost.setAttribute('data-fold-ghost', '')
  return ghost
}

/**
 * Called when an ApprovalCard unmounts (its layout-effect cleanup: the card is still in the page, so it can be measured and copied). It does nothing unless the approval
 * was answered by the person and nothing else is waiting; then it draws the folding picture on the next microtask, after the same commit has put the record row in place.
 */
/** SMOOTH 4: why no picture was drawn, readable from outside (`document.documentElement.dataset.foldSkip`): the real panel showed none and a test run cannot say which guard ended it. */
const skip = (why: string): void => { try { document.documentElement.dataset.foldSkip = why } catch { /* no document */ } }
export function foldAway(card: HTMLElement | null, approvalId: string): void {
  if (!card) return skip('no_card')
  if (card.closest('.au-box')) return skip('in_the_box') // there it leaves by the box's own motion (approvals/boxMove.tsx)
  if (!allowed()) return skip('motion_off')
  const found = findApproval(approvalId)
  const res = found?.view.resolved
  if (!found || !res || !['panel', 'phone', 'tab'].includes(res.via) || ['expired', 'cancelled_by_stop', 'stale', 'withdrawn'].includes(res.choice)) return skip(!found ? 'no_approval' : !res ? 'not_resolved_when_card_left' : 'not_answered_by_person') // not answered by the person (stepped to another question, the run ended): nothing folds
  if (isTerminal(found.run.state) || waitingIn(found.run.chatId)) return skip('run_over_or_next_question') // Stop, or another question is up: it shows at once, nothing is drawn over it
  const slot = card.closest<HTMLElement>('.ap-ask') ?? card
  const rect = slot.getBoundingClientRect()
  if (rect.width < 2 || rect.height < 2) return skip('no_size')
  const ghost = pictureOf(slot)
  const { runId, chatId } = { runId: found.run.runId, chatId: found.run.chatId }
  queueMicrotask(() => play(ghost, rect, approvalId, runId, chatId))
}

function play(ghost: HTMLElement, rect: DOMRect, approvalId: string, runId: string, chatId: string): void {
  // anything that happened since the card went (a new question, Stop, the run ending) cancels it before it is drawn
  const stop = (): boolean => { const r = runsStore.get().runs[runId]; return !r || isTerminal(r.state) || waitingIn(chatId) }
  if (stop()) return skip('stopped_before_drawn')
  if (document.visibilityState === 'hidden') return skip('hidden') // a picture drawn in a hidden document could keep an animation that never ends
  skip('drawn')
  const host = document.querySelector('.app') ?? document.body
  // SMOOTH 4 (real build founder18): a `[data-waiting]` card style moved the picture to y 1258+, off screen. The attribute is gone (pictureOf) and the place is forced inline, so no card style can move it
  for (const [k, v] of [['position', 'fixed'], ['left', `${rect.left}px`], ['top', `${rect.top}px`], ['width', `${rect.width}px`], ['height', `${rect.height}px`], ['margin', '0'], ['inset-block-end', 'auto'], ['inset-inline-end', 'auto']] as const) ghost.style.setProperty(k, v, 'important')
  host.appendChild(ghost)
  // the whole fold (screenshot, buttons, box) fits in 400 ms even at Premium: it is a short decoration, never a wait
  const sc = Math.min(forced ? 1 : motionScale(), 1)
  const animations: Animation[] = []
  const go = (el: Element, keyframes: Keyframe[], options: KeyframeAnimationOptions): Animation | undefined => {
    if (typeof el.animate !== 'function') return undefined
    const a = el.animate(keyframes, { fill: 'forwards', ...options }); animations.push(a); return a
  }
  // 1. the screenshot fades first, 2. the buttons fade (0.15 s), 3. the box folds into its record on island.collapse
  ghost.querySelectorAll('.ap-frame').forEach(el => go(el, [{ opacity: 1 }, { opacity: 0 }], { duration: 120 * sc, easing: 'cubic-bezier(.2, 0, 0, 1)' }))
  ghost.querySelectorAll('button').forEach(el => go(el, [{ opacity: 1 }, { opacity: 0 }], { duration: 150 * sc, delay: 60 * sc, easing: 'cubic-bezier(.2, 0, 0, 1)' }))
  const target = document.querySelector<HTMLElement>(`[data-approval-record="${CSS.escape(approvalId)}"]`)
  const to = target?.getBoundingClientRect()
  const spring = springEasing(COLLAPSE, sc)
  const delay = 60 * sc
  const main = to && to.width > 0 && to.height > 0 && to.bottom > 0 && to.top < window.innerHeight
    ? go(ghost, [{ transform: 'none', opacity: 1 }, { transform: `translate(${to.left - rect.left}px, ${to.top - rect.top}px) scale(${to.width / rect.width}, ${to.height / rect.height})`, opacity: 0 }], { duration: spring.duration, delay, easing: spring.easing })
    // no record row to fold into (yet): the card only fades, it never jumps across the panel
    : go(ghost, [{ opacity: 1 }, { opacity: 0 }], { duration: 150 * sc, delay, easing: 'cubic-bezier(.2, 0, 0, 1)' })
  let done = false
  const end = () => { if (done) return; done = true; off(); offApp(); document.removeEventListener('visibilitychange', hidden); window.removeEventListener('pagehide', end); window.clearTimeout(timer); animations.forEach(a => { try { a.cancel() } catch { /* already finished */ } }); ghost.remove() }
  const off = runsStore.subscribe(() => { if (stop()) end() })
  // MOTION-B2: the picture belongs to THIS chat and THIS view: another chat, Settings or another page, or the panel being hidden, ends it at once, so it can never sit over
  // another chat's question; and a stalled animation (a background panel) never keeps it longer than 400 ms
  const where = appStore.get()
  const offApp = appStore.subscribe(() => { const a = appStore.get(); if (a.chatId !== where.chatId || a.view !== where.view || a.surface !== where.surface || a.settingsSection !== where.settingsSection || a.surfaceSection !== where.surfaceSection) end() })
  const hidden = () => { if (document.visibilityState === 'hidden') end() }
  document.addEventListener('visibilitychange', hidden); window.addEventListener('pagehide', end)
  const timer = window.setTimeout(end, FOLD_CAP_MS)
  if (main) void main.finished.then(end, end); else end()
}
